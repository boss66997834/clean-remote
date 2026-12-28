/** DSH transport adapter. Paired devices receive their own scoped Peer.
 * Resolve resources through the Host, never by opening a device-supplied path
 * on disk, sharing local cookies, or forwarding to a second HTTP origin.
 */
import type { StreamFailure } from '../protocol/tunnel.ts'

export interface Peer { dispose(): Promise<void> }
export interface DshServices {
  readonly webServer: { readResource(request: Request, peer: Peer): Promise<Response> }
  readonly connection: {
    createPeer(options: { principal: { kind: 'owner' }; interactions: 'answer' }): Peer
    createSharedFetchHandler(channel: '/api'): { fetch(request: Request, peer: Peer): Promise<Response> }
  }
  readonly typertGateway: {
    readonly wireStream: {
      open(endpoint: string, payload: unknown, uplink: AsyncIterable<unknown>, peer: Peer, signal: AbortSignal): Promise<AsyncIterable<unknown>>
      failure(error: unknown): StreamFailure
    }
  }
}

export interface HostAdapter {
  createPeer(): Peer
  page(request: Request, peer: Peer): Promise<Response>
  api(request: Request, peer: Peer): Promise<Response>
  openStream(endpoint: string, payload: unknown, uplink: AsyncIterable<unknown>, peer: Peer, signal: AbortSignal): AsyncIterable<unknown>
  streamFailure(error: unknown): StreamFailure
}

const ROOT_FILES = new Set([
  '/', '/index.html', '/manifest.webmanifest', '/favicon.svg', '/favicon-dark.svg',
  '/apple-touch-icon.png', '/icon-192.png', '/icon-512.png', '/icon-maskable-512.png',
])
const PUBLIC_HEADERS = ['content-type', 'content-encoding', 'etag', 'last-modified']

// DSH hands scrolling from the navigation to a capped list. Its wheel handler
// can do this mid-gesture, but a finger can stay latched to the first scroller.
// Let ordinary rows size the outer scrollport. Search still has an explicit
// height and needs its own scrolling list for loading the next page.
const TOUCH_SIDEBAR = Buffer.from(`<style data-clean-remote-sidebar>
@media (pointer: coarse), (hover: none) {
  html [data-sidebar-scrollport] [data-sidebar-workspace-header] + [data-sidebar-list-area] {
    overflow-y: auto;
  }
  html [data-sidebar-scrollport] :has(> [data-sidebar-workspace-header] + [data-sidebar-list-area]) {
    max-height: none;
  }
}
</style>`)

/** Only the paired device's copy of the DSH document, before tunnel compression. */
async function remoteDocument(resource: Response, headers: Headers): Promise<Response> {
  const page = Buffer.from(await resource.arrayBuffer())
  const at = page.indexOf('</head>')
  if (at < 0 || !page.includes('__DSH_REMOTE_ACCESS__') || page.includes(TOUCH_SIDEBAR)) return new Response(page, { headers })
  headers.delete('etag')
  headers.delete('last-modified')
  return new Response(Buffer.concat([page.subarray(0, at), TOUCH_SIDEBAR, page.subarray(at)]), { headers })
}

export function createHostAdapter(dsh: DshServices): HostAdapter {
  // A newer Host can pass the version floor but lack the scoped transport.
  // Stop before relay registration; never fall back to the local browser Peer.
  const stream = dsh.typertGateway.wireStream
  const api = dsh.connection.createSharedFetchHandler?.('/api')
  if (typeof api?.fetch !== 'function' || typeof dsh.connection.createPeer !== 'function'
    || typeof dsh.webServer.readResource !== 'function' || typeof stream?.open !== 'function'
    || typeof stream.failure !== 'function') throw new Error('Missing DSH peer transport')
  return {
    createPeer: () => dsh.connection.createPeer({ principal: { kind: 'owner' }, interactions: 'answer' }),
    async page(request, peer) {
      if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 })
      const { pathname } = new URL(request.url)
      if (!ROOT_FILES.has(pathname) && !pathname.startsWith('/assets/') && !pathname.startsWith('/plugins/')) {
        return new Response(null, { status: 404 })
      }
      if (/%(?:00|25|2e|2f|5c)/i.test(pathname)) return new Response(null, { status: 404 })
      const input = new Request(request.url, { method: request.method, signal: request.signal })
      const resource = await dsh.webServer.readResource(input, peer)
      if (resource.status >= 300 && resource.status < 400) {
        await resource.body?.cancel()
        return new Response(null, { status: 404 })
      }
      const headers = new Headers({ 'cache-control': 'no-store' })
      for (const key of PUBLIC_HEADERS) {
        const value = resource.headers.get(key)
        if (value !== null) headers.set(key, value)
      }
      if ((pathname === '/' || pathname === '/index.html') && request.method === 'GET' && resource.status === 200
        && resource.body && !headers.has('content-encoding') && /^text\/html(?:\s*;|$)/i.test(headers.get('content-type') ?? '')) {
        return remoteDocument(resource, headers)
      }
      if (pathname.startsWith('/assets/') && resource.headers.get('cache-control')?.includes('immutable')) {
        headers.set('cache-control', 'public, max-age=31536000, immutable')
      }
      return new Response(resource.body, { status: resource.status, headers })
    },
    api: (request, peer) => api.fetch(request, peer),
    async *openStream(endpoint, payload, uplink, peer, signal) {
      yield* await dsh.typertGateway.wireStream.open(endpoint, payload, uplink, peer, signal)
    },
    streamFailure: error => dsh.typertGateway.wireStream.failure(error),
  }
}
