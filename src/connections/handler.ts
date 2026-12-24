/**
 * What one remote connection may reach: the gate in front of the Host adapter,
 * bound to that connection's Peer. Refusals look like ordinary DSH failures
 * so the interface reports them instead of treating them as a lost carrier.
 */
import { allowsApiCall, allowsApiRequest, allowsEndpoint } from '../gate/gate.ts'
import type { HostAdapter, Peer } from '../host/adapter.ts'
import type { StreamFailure, TunnelHandler } from '../protocol/tunnel.ts'

export const FORBIDDEN = 'remote-access/forbidden'

class Refused extends Error {
  readonly endpoint: string
  constructor(endpoint: string) {
    super(`${endpoint} is not available to remote devices`)
    this.endpoint = endpoint
  }
}

/**
 * @param onRefused - told about each refused endpoint or route, for the Host log.
 */
export function remoteHandler(adapter: HostAdapter, peer: Peer, onRefused: (name: string) => void): TunnelHandler {
  return {
    async fetch(request) {
      const { pathname } = new URL(request.url)
      if (pathname !== '/api' && !pathname.startsWith('/api/')) return adapter.page(request, peer)
      if (allowsApiRequest(request.method, pathname)) return adapter.api(request, peer)
      const body = request.method === 'POST' ? await boundedBody(request) : ''
      const call = rpcCall(body)
      // The rc.2 client still requests page. Both Hosts expose events with the
      // same arguments. Rewrite only that exact RPC, never a stream or a mismatched method.
      if (pathname === '/api/session/page' && call?.method === 'session/page' && call.type === 'client-request'
        && typeof call.rpcId === 'string' && allowsApiRequest(request.method, '/api/session/events')) {
        return adapter.api(new Request(new URL('/api/session/events', request.url), {
          method: 'POST', signal: request.signal, headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...call, method: 'session/events' }),
        }), peer)
      }
      if (call && call.method === pathname.slice(5) && allowsApiCall(request.method, pathname, call.payload?.args)) {
        return adapter.api(new Request(request.url, { method: 'POST', body, signal: request.signal, headers: { 'content-type': 'application/json' } }), peer)
      }
      onRefused(`${request.method} ${pathname}`)
      return refusal(call?.rpcId, new Refused(pathname.slice('/api/'.length)))
    },
    openStream(endpoint, payload, uplink, signal) {
      if (allowsEndpoint(endpoint)) return adapter.openStream(endpoint, payload, uplink, peer, signal)
      onRefused(`stream ${endpoint}`)
      throw new Refused(endpoint)
    },
    streamFailure: error => error instanceof Refused ? failureOf(error) : adapter.streamFailure(error),
  }
}

const failureOf = (error: Refused): StreamFailure => ({ code: FORBIDDEN, message: error.message, details: { endpoint: error.endpoint } })

/** The fields of a DSH RPC request body the gate reads, when the body is one. */
function rpcCall(body: string): { type?: string; rpcId?: unknown; method?: string; payload?: { args?: unknown } } | undefined {
  try {
    return Object(JSON.parse(body))
  } catch {
    return undefined
  }
}

/** Read enough to correlate a rejected RPC, without buffering arbitrary uploads. */
async function boundedBody(request: Request): Promise<string> {
  const reader = request.body?.getReader()
  if (!reader) return ''
  const decoder = new TextDecoder()
  let bytes = 0, text = ''
  for (;;) {
    const part = await reader.read()
    if (part.done) return text + decoder.decode()
    bytes += part.value.byteLength
    if (bytes > 32768) { await reader.cancel(); return '' }
    text += decoder.decode(part.value, { stream: true })
  }
}

/** An RPC refusal carries DSH's response envelope for its rpcId; other routes get a plain 403. */
function refusal(rpcId: unknown, error: Refused): Response {
  // Never show a blocking banner for routine background subscriptions.
  const headers = /^(?:settings\/(?:mutate|replace|update)|session\/create|actionCards\/act|commands\/execute|desktopFiles\/open|terminal\/create|workspace\/archiveAllSessions)$/.test(error.endpoint)
    ? { 'x-selfhost-policy': 'local-only' } : undefined
  if (typeof rpcId !== 'string') return new Response(error.message, { status: 403, headers })
  return Response.json({ type: 'server-response', rpcId, result: { ok: false, error: failureOf(error) } }, { headers })
}
