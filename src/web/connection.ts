/** One authenticated channel per attempt. A retry never inherits an exchange or an invitation. */
import { deviceAuth, generateDeviceKey, pairingCode, type AuthReply, type PairingLink } from '../protocol/auth.ts'
import { Channel, ChannelClosed } from '../protocol/channel.ts'
import { Close } from '../protocol/close-codes.ts'
import { prologue } from '../protocol/noise.ts'
import { RELAY_PATHS } from '../protocol/relay.ts'
import { deviceTiming, type DeviceTiming } from '../protocol/timing.ts'
import { TunnelClient } from '../protocol/tunnel.ts'
import type { PairedHost } from './hosts.ts'

const HANDSHAKE_MS = 15_000
const APPROVAL_MS = 5 * 60_000 + 20_000 // Owner's decision window plus the original delivery grace.
const PING_MS = 20_000
const PONG_MS = 60_000
const BACKOFF_MS = [1000, 2000, 5000, 10_000, 30_000]

type Rejection = Extract<AuthReply, { t: 'rejected' }>['reason'] | 'revoked'

/** Only an authenticated answer can invalidate a stored pairing. */
export class Refused extends Error {
  readonly reason: Rejection
  constructor(reason: Rejection) {
    super(reason)
    this.reason = reason
  }
}

/** A WebSocket close handshake may itself stall. Reject locally at the deadline. */
async function relay(socket: WebSocket, signal: AbortSignal): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>()
  const message = ({ data }: MessageEvent): void => data === '{"t":"open"}'
    ? resolve() : reject(new ChannelClosed(Close.protocolError, 'unexpected relay message'))
  const closed = ({ code, reason }: CloseEvent): void => reject(new ChannelClosed(code, reason))
  const cancel = (): void => reject(signal.reason)
  const timer = setTimeout(() => reject(new ChannelClosed(Close.timeout, 'relay timed out')), HANDSHAKE_MS)
  socket.addEventListener('message', message)
  socket.addEventListener('close', closed)
  signal.addEventListener('abort', cancel)
  try {
    await promise
  } finally {
    clearTimeout(timer)
    socket.removeEventListener('message', message)
    socket.removeEventListener('close', closed)
    signal.removeEventListener('abort', cancel)
  }
}

async function answer(channel: Channel, timeout: number, onWait?: (until: number) => void): Promise<Extract<AuthReply, { t: 'ready' | 'pending' }>> {
  const timer = setTimeout(() => channel.close(Close.timeout, 'no authentication reply'), timeout)
  try {
    onWait?.(Date.now() + timeout)
    const reply = (await channel.receive()).header as AuthReply
    if (reply.t === 'revoked') throw new Refused('revoked')
    if (reply.t === 'rejected') throw new Refused(reply.reason)
    if ((reply.t !== 'ready' && reply.t !== 'pending') || typeof reply.host !== 'string') {
      throw new ChannelClosed(Close.protocolError, 'unexpected authentication reply')
    }
    return reply
  } finally {
    clearTimeout(timer)
  }
}

interface Attempt {
  device: CryptoKeyPair
  signal: AbortSignal
  timing: DeviceTiming
  onAuth?: (until: number) => void
  pairing?: { invite: string; name: string; onCode(code: string): void }
}

/** Own the socket from creation to teardown, including aborts at any stage. */
async function withHost<T>(host: Pick<PairedHost, 'hostId' | 'hostKey'>, { device, signal, timing, onAuth, pairing }: Attempt,
  use: (channel: Channel, name: string, timing: DeviceTiming) => Promise<T>): Promise<T> {
  signal.throwIfAborted()
  const url = new URL(RELAY_PATHS.connect + host.hostId, document.baseURI)
  if (url.origin !== location.origin) throw new Error('unexpected relay origin')
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  const socket = new WebSocket(url)
  let channel: Channel | undefined
  const handshake = new AbortController()
  const cancel = (): void => {
    handshake.abort()
    channel?.close()
  }
  signal.addEventListener('abort', cancel)
  try {
    await relay(socket, signal)
    signal.throwIfAborted()
    const timer = setTimeout(() => handshake.abort(), HANDSHAKE_MS)
    try {
      channel = await Channel.connect(socket, host.hostKey, prologue('relay', host.hostId), handshake.signal)
    } finally {
      clearTimeout(timer)
    }
    signal.throwIfAborted()
    const invite = pairing && { invite: pairing.invite, name: pairing.name }
    const auth = await deviceAuth(device, channel.hash, invite)
    signal.throwIfAborted()
    channel.send(auth)
    let reply = await answer(channel, timing.authTimeoutSec * 1000, onAuth)
    if (reply.t === 'pending' && pairing) {
      const code = await pairingCode(channel.hash)
      signal.throwIfAborted()
      pairing.onCode(code)
      reply = await answer(channel, APPROVAL_MS)
    }
    signal.throwIfAborted()
    if (reply.t !== 'ready') throw new ChannelClosed(Close.protocolError, 'expected ready')
    return await use(channel, reply.host, deviceTiming(reply.timing))
  } finally {
    signal.removeEventListener('abort', cancel)
    if (channel) channel.close()
    else socket.close()
  }
}

/** A one-use invite must never be automatically submitted again after a network failure. */
export async function pair(link: PairingLink, name: string, onCode: (code: string) => void, signal: AbortSignal,
  onAuth?: (until: number) => void): Promise<PairedHost> {
  signal.throwIfAborted()
  const device = await generateDeviceKey()
  return withHost(link, { device, signal, timing: deviceTiming(link.timing), onAuth, pairing: { invite: link.invite, name, onCode } },
    async (_, hostName, timing) => ({ hostId: link.hostId, hostKey: link.hostKey, name: hostName, device, timing, pairedAt: new Date().toISOString() }))
}

export type HostLinkState =
  | { readonly state: 'connecting' }
  | { readonly state: 'authenticating'; readonly until: number }
  | { readonly state: 'connected'; readonly host: string; readonly timing: DeviceTiming }
  | { readonly state: 'waiting'; readonly offline: boolean; readonly retryAt: number }
  | { readonly state: 'paused'; readonly offline: boolean }
  | { readonly state: 'denied' }
  | { readonly state: 'unpaired'; readonly reason: Rejection }

/** One loop owns both automatic and user-initiated reconnects for this page. */
export class HostLink {
  readonly #host: PairedHost
  readonly #onState: (state: HostLinkState) => void
  readonly #stop = new AbortController()
  #timing: DeviceTiming
  #started = false
  #tunnel: TunnelClient | undefined
  #probe: (() => void) | undefined
  #wake: ((manual: boolean) => void) | undefined

  constructor(host: PairedHost, onState: (state: HostLinkState) => void) {
    this.#host = host
    this.#timing = deviceTiming(host.timing)
    this.#onState = onState
  }

  get tunnel(): TunnelClient | undefined { return this.#tunnel }

  start(): void {
    if (this.#started) return
    this.#started = true
    void this.#run()
  }

  stop(): void {
    this.#stop.abort()
    this.#wake?.(true)
    this.#tunnel = undefined
  }

  /** Browser resume signals may shorten default backoff, never a fixed wait or the retry budget. */
  check(): void {
    this.#wake?.(false)
    this.#probe?.()
  }

  retry(): void { this.#wake?.(true) }

  async #run(): Promise<void> {
    const { signal } = this.#stop
    let failures = 0
    while (!signal.aborted) {
      this.#onState({ state: 'connecting' })
      let offline = false
      try {
        await withHost(this.#host, {
          device: this.#host.device, signal, timing: this.#timing,
          onAuth: until => this.#onState({ state: 'authenticating', until }),
        }, (channel, name, timing) => {
          this.#timing = timing
          return this.#serve(channel, name, () => { failures = 0 })
        })
      } catch (error) {
        if (signal.aborted) return
        if (error instanceof Refused) return this.#onState({ state: 'unpaired', reason: error.reason })
        if (error instanceof ChannelClosed) {
          // A relay close code is not proof of revocation: stop, but keep the device key.
          if (error.code === Close.forbidden || error.code === Close.unauthorized) return this.#onState({ state: 'denied' })
          offline = error.code === Close.hostOffline
        }
      }
      if (signal.aborted) return
      const fallback = BACKOFF_MS[failures++]
      const { retrySec } = this.#timing
      const delay = fallback === undefined || retrySec === 0 ? fallback : retrySec * 1000
      const retryAt = delay === undefined ? undefined : Date.now() + delay
      await new Promise<void>(resolve => {
        const timer = delay === undefined ? undefined : setTimeout(resolve, delay)
        this.#wake = manual => {
          if (!manual && (retryAt === undefined || (retrySec > 0 && Date.now() < retryAt))) return
          if (manual) failures = 0
          clearTimeout(timer)
          resolve()
        }
        this.#onState(retryAt === undefined ? { state: 'paused', offline } : { state: 'waiting', offline, retryAt })
      })
      this.#wake = undefined
    }
  }

  /** Only a completed round trip resets the budget; rapid ready/close cycles still back off. */
  async #serve(channel: Channel, host: string, healthy: () => void): Promise<void> {
    let revoked = false
    const tunnel = new TunnelClient(channel, header => {
      if (header.t !== 'revoked') return channel.close(Close.protocolError, 'unexpected control frame')
      revoked = true
      channel.close()
    })
    let lastReply = Date.now()
    let pendingUntil: number | undefined
    let deadline: ReturnType<typeof setTimeout> | undefined
    const timeout = (): void => channel.close(Close.timeout, 'the Host stopped answering')
    const probe = (): void => {
      if (channel.signal.aborted) return
      if (pendingUntil !== undefined) {
        if (Date.now() >= pendingUntil) timeout() // mobile timers can be suspended
        return
      }
      // No probe ran during a long suspension. Do not spend another full
      // minute testing a carrier beyond its normal heartbeat window.
      if (Date.now() - lastReply >= PING_MS + PONG_MS) return timeout()
      pendingUntil = Date.now() + PONG_MS
      deadline = setTimeout(timeout, PONG_MS)
      void tunnel.ping().then(() => {
        if (channel.signal.aborted) return
        clearTimeout(deadline)
        pendingUntil = undefined
        lastReply = Date.now()
        healthy()
      }, timeout)
    }
    this.#probe = probe
    this.#tunnel = tunnel
    const interval = setInterval(probe, PING_MS)
    try {
      channel.signal.throwIfAborted()
      this.#onState({ state: 'connected', host, timing: this.#timing })
      if (!channel.signal.aborted) await new Promise<void>(resolve => channel.signal.addEventListener('abort', () => resolve(), { once: true }))
      if (revoked) throw new Refused('revoked')
      throw channel.signal.reason
    } finally {
      clearInterval(interval)
      clearTimeout(deadline)
      this.#probe = undefined
      this.#tunnel = undefined
    }
  }
}
