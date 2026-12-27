/** Outbound control link. Never fall back to a different relay or retry a refused identity. */
import type { HostIdentity } from '../devices/store.ts'
import type { SocketLike } from '../protocol/channel.ts'
import { Close } from '../protocol/close-codes.ts'
import { PROTOCOL } from '../protocol/constants.ts'
import type { Timing } from '../protocol/timing.ts'
import { hostIdOf, parseControl, relayBase, RELAY_PATHS, signRegistration, type RelayCredential } from '../protocol/relay.ts'

export type LinkState =
  | { readonly state: 'connecting'; readonly deadline: number }
  | { readonly state: 'online' }
  | { readonly state: 'offline'; readonly reason: string; readonly retryAt: number }
  | { readonly state: 'refused'; readonly code: number; readonly reason: string }
  | { readonly state: 'replaced' }
  | { readonly state: 'stopped' }

export interface Admission { readonly credential: RelayCredential }
export interface RelayLinkOptions {
  readonly relay: string
  credential(): Promise<Admission>
  readonly identity: Pick<HostIdentity, 'hostId' | 'signingKey'>
  accept(socket: SocketLike): void
  onState(state: LinkState): void
  readonly pingMs?: number
  readonly pongMs?: number
  readonly backoffMs?: readonly number[]
  readonly registerMs?: number
  readonly timing?: () => Timing
}

export class RelayLink {
  readonly #options: Required<Omit<RelayLinkOptions, 'timing'>> & Pick<RelayLinkOptions, 'timing'>
  #control?: WebSocket
  readonly #opening = new Set<WebSocket>()
  #timer?: ReturnType<typeof setTimeout>
  #failures = 0
  #stopped = true

  constructor(options: RelayLinkOptions) {
    const relay = relayBase(options.relay)
    if (!relay) throw new Error('Invalid relay address')
    this.#options = {
      pingMs: 25_000, pongMs: 10_000, registerMs: 15_000,
      backoffMs: [1000, 2000, 5000, 10_000, 30_000, 60_000], ...options, relay,
    }
  }

  start(): void {
    if (!this.#stopped) return
    this.#stopped = false
    this.#connect()
  }

  stop(): void { this.#halt({ state: 'stopped' }) }

  #connect(): void {
    if (this.#stopped) return
    const timing = this.#options.timing?.()
    const timeout = timing ? timing.relayTimeoutSec * 1000 : this.#options.registerMs
    this.#options.onState({ state: 'connecting', deadline: Date.now() + timeout })
    const control = this.#control = new WebSocket(this.#url(RELAY_PATHS.host))
    let phase: 'new' | 'signing' | 'sent' | 'online' | 'ping' = 'new'
    this.#timer = setTimeout(() => this.#retry('registration timed out'), timeout)
    const heartbeat = (): void => {
      clearTimeout(this.#timer)
      phase = 'online'
      this.#timer = setTimeout(() => {
        if (control !== this.#control || control.readyState !== WebSocket.OPEN) return
        phase = 'ping'
        control.send(JSON.stringify({ t: 'ping' }))
        this.#timer = setTimeout(() => this.#retry('relay did not answer'), this.#options.pongMs)
      }, this.#options.pingMs)
    }
    control.addEventListener('message', ({ data }) => {
      if (control !== this.#control) return
      const message = typeof data === 'string' && data.length < 4096 ? parseControl(data) : undefined
      if (phase === 'new' && message?.t === 'challenge' && typeof message.nonce === 'string') {
        phase = 'signing'
        const { identity, relay } = this.#options
        void Promise.all([this.#options.credential(), signRegistration(identity.signingKey, relay, message.nonce)])
          .then(([{ credential }, sig]) => {
            if (this.#control !== control || control.readyState !== WebSocket.OPEN) return
            phase = 'sent'
            control.send(JSON.stringify({ t: 'register', protocol: PROTOCOL, hostId: identity.hostId, sig, accessKey: credential.accessKey }))
          }).catch(() => { if (control === this.#control) this.#retry('registration failed') })
      } else if (phase === 'sent' && message?.t === 'registered') {
        this.#failures = 0
        heartbeat()
        this.#options.onState({ state: 'online' })
      } else if (phase === 'ping' && message?.t === 'pong') {
        heartbeat()
      } else if ((phase === 'online' || phase === 'ping') && message?.t === 'connect' && typeof message.id === 'string') {
        this.#open(message.id)
      } else {
        control.close(Close.protocolError, 'unexpected relay message')
      }
    })
    control.addEventListener('close', ({ code }) => {
      if (control !== this.#control) return
      // Never echo the server's free-form close reason into logs or status.
      if (code === Close.unauthorized || code === Close.upgradeRequired) this.#halt({ state: 'refused', code, reason: `refused (${code})` })
      else if (code === Close.replaced) this.#halt({ state: 'replaced' })
      else this.#retry(`closed (${code})`)
    })
  }

  #open(id: string): void {
    if (this.#opening.size >= 16) return
    const socket = new WebSocket(this.#url(RELAY_PATHS.accept))
    this.#opening.add(socket)
    const timer = setTimeout(() => socket.close(), 10_000)
    socket.addEventListener('close', () => { clearTimeout(timer); this.#opening.delete(socket) }, { once: true })
    socket.addEventListener('open', () => {
      clearTimeout(timer)
      if (!this.#opening.delete(socket) || this.#stopped) return socket.close()
      socket.send(JSON.stringify({ t: 'accept', id }))
      this.#options.accept(socket)
    }, { once: true })
  }

  #retry(reason: string): void {
    this.#drop()
    if (this.#stopped) return
    const delays = this.#options.backoffMs
    const fixed = this.#options.timing?.().retrySec
    const delay = fixed ? fixed * 1000 : delays[Math.min(this.#failures++, delays.length - 1)]!
    this.#timer = setTimeout(() => this.#connect(), delay)
    this.#options.onState({ state: 'offline', reason, retryAt: Date.now() + delay })
  }

  #halt(state: LinkState): void {
    this.#stopped = true
    this.#drop()
    this.#options.onState(state)
  }

  #drop(): void {
    clearTimeout(this.#timer)
    const old = this.#control
    this.#control = undefined
    old?.close()
    for (const socket of this.#opening) socket.close()
    this.#opening.clear()
  }

  #url(path: string): string {
    const url = new URL(path, this.#options.relay)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    return url.href
  }
}

/** A throwaway registration checks the access key without replacing a live Host,
 * even if the settings panel predates that Host. No identity is stored. */
export async function probe(options: Pick<RelayLinkOptions, 'relay' | 'credential'>, signal: AbortSignal, timeoutMs = 10_000): Promise<LinkState> {
  if (signal.aborted) return { state: 'stopped' }
  const pair = await crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify']) as CryptoKeyPair
  const identity = { hostId: await hostIdOf(pair.publicKey), signingKey: pair.privateKey }
  if (signal.aborted) return { state: 'stopped' }
  return new Promise(resolve => {
    const stop = (): void => { link.stop(); resolve({ state: 'stopped' }) }
    const link = new RelayLink({
      ...options, identity, registerMs: timeoutMs, accept: socket => socket.close(),
      onState(state) {
        if (state.state === 'connecting' || state.state === 'stopped') return
        signal.removeEventListener('abort', stop)
        link.stop()
        resolve(state)
      },
    })
    signal.addEventListener('abort', stop, { once: true })
    link.start()
  })
}
