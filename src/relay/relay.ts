/**
 * Relay server. It verifies Host registrations, pairs every device socket with
 * a fresh Host socket, and forwards the pair's binary messages without being
 * able to decrypt them. Pairs are independent sockets, so TCP backpressure
 * works end to end and one slow device never delays another.
 *
 * A Host needs both an operator-issued access key and a fresh signature.
 * Losing the control socket does not interrupt established pairs. Limits
 * bound refused registrations by address and device connections by Host.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocket, WebSocketServer, type RawData } from 'ws'
import { base64url } from '../protocol/bytes.ts'
import { Close } from '../protocol/close-codes.ts'
import { MAX_MESSAGE, PROTOCOL } from '../protocol/constants.ts'
import { parseControl, relayBase, RELAY_PATHS, verifyRegistration, type ControlMessage } from '../protocol/relay.ts'
import { RateLimit } from './limits.ts'

export interface RelayOptions {
  /** Public base URL, bound into every registration signature. */
  readonly url: string
  /** Credentials the operator issued to Host owners. */
  readonly accessKeys: readonly string[]
  /** Refused registrations from one address per minute; past that it is refused without a check. */
  readonly refusalsPerMinute?: number
  /** Device connections one Host is asked to accept per minute. */
  readonly connectsPerMinute?: number
  /** The client's address; behind a reverse proxy, the header it sets. */
  readonly address?: (request: IncomingMessage) => string
  /** Deadline for registering, accepting and the Host answering a device. */
  readonly timeoutMs?: number
  /** Ping interval; a socket that missed the previous ping is dropped. */
  readonly heartbeatMs?: number
  /** Device connections per Host, waiting or paired. */
  readonly maxConnectionsPerHost?: number
}

/** A paired destination holding more than this unsent stops the relay reading from its source. */
const HIGH_WATER = 1024 * 1024

export class Relay {
  readonly #options: Required<Omit<RelayOptions, 'accessKeys'>>
  readonly #keys: Buffer[]
  readonly #server = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE })
  readonly #hosts = new Map<string, WebSocket>()
  readonly #refusals: RateLimit
  readonly #connects: RateLimit
  readonly #connections = new Map<string, number>()
  readonly #waiting = new Map<string, { device: WebSocket; hostId: string; timer: NodeJS.Timeout }>()
  readonly #alive = new WeakSet<WebSocket>()
  readonly #heartbeat: NodeJS.Timeout
  readonly #base: URL

  constructor({ accessKeys, ...options }: RelayOptions) {
    const url = relayBase(options.url)
    if (url === undefined) throw new TypeError('Invalid relay URL')
    if (!accessKeys?.length || accessKeys.some(key => !key.trim())) throw new TypeError('Relay access keys are required')
    this.#options = {
      timeoutMs: 10_000, heartbeatMs: 25_000, maxConnectionsPerHost: 16,
      refusalsPerMinute: 10, connectsPerMinute: 60, address: request => request.socket.remoteAddress ?? '', ...options, url,
    }
    this.#keys = accessKeys.map(digest)
    this.#base = new URL(url)
    this.#refusals = new RateLimit(this.#options.refusalsPerMinute)
    this.#connects = new RateLimit(this.#options.connectsPerMinute)
    this.#heartbeat = setInterval(() => {
      this.#refusals.prune()
      this.#connects.prune()
      for (const socket of this.#server.clients) {
        // A paused socket is waiting for its peer to drain; its peer's own pings decide.
        if (socket.isPaused) continue
        if (!this.#alive.has(socket)) {
          socket.terminate()
          continue
        }
        this.#alive.delete(socket)
        socket.ping()
      }
    }, this.#options.heartbeatMs)
  }

  /** Take over an HTTP upgrade; false when the path is not a relay endpoint. */
  upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    // Match the raw request target: never resolve a foreign authority or dot segments.
    const target = request.url ?? ''
    if (!target.startsWith(this.#base.pathname)) return false
    if (request.headers.origin !== undefined && request.headers.origin !== this.#base.origin) return false
    const path = target.slice(this.#base.pathname.length)
    let route: ((ws: WebSocket) => void) | undefined
    if (path === RELAY_PATHS.host) route = ws => this.#host(ws, this.#options.address(request))
    else if (path === RELAY_PATHS.accept) route = ws => this.#accept(ws)
    else if (path.startsWith(RELAY_PATHS.connect)) {
      const hostId = path.slice(RELAY_PATHS.connect.length)
      if (!/^[A-Za-z0-9_-]+$/.test(hostId)) return false
      route = ws => this.#device(ws, hostId)
    }
    if (route === undefined) return false
    this.#server.handleUpgrade(request, socket, head, ws => {
      this.#alive.add(ws)
      ws.on('pong', () => this.#alive.add(ws))
      // A malformed frame or a broken socket ends only this connection; its close handlers clean up.
      ws.on('error', () => ws.terminate())
      route(ws)
    })
    return true
  }

  /** Stop accepting and close every socket as unavailable. */
  close(): void {
    clearInterval(this.#heartbeat)
    for (const socket of this.#server.clients) socket.close(Close.unavailable, 'relay stopped')
    this.#server.close()
  }

  #host(ws: WebSocket, address: string): void {
    const nonce = base64url(randomBytes(32))
    const deadline = setTimeout(() => ws.close(Close.timeout, 'registration timed out'), this.#options.timeoutMs)
    ws.on('close', () => clearTimeout(deadline))
    send(ws, { t: 'challenge', nonce })
    ws.once('message', async (data, isBinary) => {
      clearTimeout(deadline)
      const message = control(data, isBinary)
      const hostId = message?.hostId, sig = message?.sig
      if (message?.t !== 'register' || typeof hostId !== 'string' || typeof sig !== 'string') return ws.close(Close.protocolError, 'expected register')
      if (message.protocol !== PROTOCOL) return ws.close(Close.upgradeRequired, `relay serves ${PROTOCOL}`)
      if (!this.#refusals.allows(address)) return ws.close(Close.overLimit, 'too many refused registrations')
      if (typeof message.accessKey !== 'string' || !this.#allowed(message.accessKey) || !await verifyRegistration(hostId, this.#options.url, nonce, sig)) {
        this.#refusals.take(address)
        return ws.close(Close.unauthorized, 'registration refused')
      }
      if (ws.readyState !== WebSocket.OPEN) return
      this.#hosts.get(hostId)?.close(Close.replaced, 'registered again elsewhere')
      this.#hosts.set(hostId, ws)
      // Hosts probe the control socket because their WebSocket cannot see protocol pings.
      ws.on('message', (data, isBinary) => control(data, isBinary)?.t === 'ping' ? send(ws, { t: 'pong' }) : ws.close(Close.protocolError, 'unexpected message'))
      ws.on('close', () => {
        if (this.#hosts.get(hostId) !== ws) return
        this.#hosts.delete(hostId)
        for (const waiting of this.#waiting.values()) if (waiting.hostId === hostId) waiting.device.close(Close.hostOffline, 'host offline')
      })
      send(ws, { t: 'registered' })
    })
  }

  #device(ws: WebSocket, hostId: string): void {
    const host = this.#hosts.get(hostId)
    if (host?.readyState !== WebSocket.OPEN) return ws.close(Close.hostOffline, 'host offline')
    const count = this.#connections.get(hostId) ?? 0
    if (count >= this.#options.maxConnectionsPerHost || !this.#connects.take(hostId)) return ws.close(Close.overLimit, 'too many connections')
    this.#connections.set(hostId, count + 1)
    const id = base64url(randomBytes(16))
    const timer = setTimeout(() => ws.close(Close.timeout, 'host did not answer'), this.#options.timeoutMs)
    this.#waiting.set(id, { device: ws, hostId, timer })
    ws.on('message', early)
    ws.on('close', () => {
      clearTimeout(timer)
      this.#waiting.delete(id)
      const left = this.#connections.get(hostId)! - 1
      if (left === 0) this.#connections.delete(hostId)
      else this.#connections.set(hostId, left)
    })
    send(host, { t: 'connect', id })
  }

  #accept(ws: WebSocket): void {
    const deadline = setTimeout(() => ws.close(Close.timeout, 'accept timed out'), this.#options.timeoutMs)
    ws.on('close', () => clearTimeout(deadline))
    ws.once('message', (data, isBinary) => {
      clearTimeout(deadline)
      const message = control(data, isBinary)
      const waiting = message?.t === 'accept' && typeof message.id === 'string' ? this.#waiting.get(message.id) : undefined
      if (waiting === undefined) return ws.close(Close.protocolError, 'unknown connection')
      this.#waiting.delete(message!.id as string)
      clearTimeout(waiting.timer)
      waiting.device.off('message', early)
      pipe(waiting.device, ws)
      pipe(ws, waiting.device)
      send(waiting.device, { t: 'open' })
    })
  }

  #allowed(key: string): boolean {
    const presented = digest(key)
    return this.#keys.some(known => timingSafeEqual(known, presented))
  }
}

/** Forward binary messages; pause the source while the destination is backed up; close the destination with the source. */
function pipe(from: WebSocket, to: WebSocket): void {
  from.on('message', (data, isBinary) => {
    if (!isBinary) {
      from.close(Close.protocolError, 'text after pairing')
      return
    }
    to.send(data, { binary: true }, () => {
      if (from.isPaused && to.bufferedAmount < HIGH_WATER) from.resume()
    })
    if (to.bufferedAmount >= HIGH_WATER) from.pause()
  })
  // A deliberate close (1000 or an application code) reaches the other end as is; anything else is a lost peer.
  from.on('close', (code, reason) => to.close(code === Close.normal || (code >= 4000 && code < 5000) ? code : Close.peerClosed, reason.toString()))
}

/** A device sent data before its Host accepted. */
function early(this: WebSocket): void {
  this.close(Close.protocolError, 'message before open')
}

function control(data: RawData, isBinary: boolean): ControlMessage | undefined {
  return isBinary ? undefined : parseControl(data.toString())
}

function send(ws: WebSocket, message: ControlMessage): void {
  ws.send(JSON.stringify(message))
}

const digest = (key: string): Buffer => createHash('sha256').update(key).digest()
