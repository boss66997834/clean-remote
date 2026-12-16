import type { IncomingMessage } from 'node:http'
import { isIP } from 'node:net'
import { validAccessKey } from '../protocol/access.ts'
import { relayBase } from '../protocol/relay.ts'
import type { RelayOptions } from './relay.ts'

export class ConfigurationError extends Error {}

const loopback = (host: string): boolean => host === 'localhost' || host === '::1' || (isIP(host) !== 0 && /^(?:::ffff:)?127\./i.test(host))

/** Only an explicitly configured, local reverse proxy may supply the client's address. */
function proxyAddress(header: string): (request: IncomingMessage) => string {
  return request => {
    const peer = request.socket.remoteAddress ?? ''
    const value = request.headers[header]
    // Do not pick a client-controlled entry out of a forwarded address chain.
    return loopback(peer) && typeof value === 'string' && isIP(value) ? value : peer
  }
}

/** Parse configuration before opening any sockets. Errors never include supplied values. */
export function relayConfig(env: NodeJS.ProcessEnv): { relay: RelayOptions; host: string; port: number } {
  const url = relayBase(env.RELAY_URL ?? '')
  if (!url) throw new ConfigurationError('RELAY_URL must be a public HTTPS or loopback HTTP base URL.')
  const accessKeys = (env.RELAY_ACCESS_KEYS ?? '').split(',').map(key => key.trim())
  if (!accessKeys.every(validAccessKey)) {
    throw new ConfigurationError('RELAY_ACCESS_KEYS requires comma-separated keys of at least 32 printable ASCII characters without spaces.')
  }
  const host = env.HOST?.trim().toLowerCase() ?? '127.0.0.1'
  const port = env.PORT ?? '8787'
  if (!isIP(host) && host !== 'localhost') throw new ConfigurationError('HOST must be an IP address or localhost.')
  if (url.startsWith('http:') && !loopback(host)) throw new ConfigurationError('A loopback HTTP relay requires a loopback HOST.')
  if (!/^\d{1,5}$/.test(port) || Number(port) > 65535) throw new ConfigurationError('PORT must be an integer from 0 to 65535.')
  const header = env.RELAY_CLIENT_IP_HEADER?.trim().toLowerCase()
  if (header && !/^[a-z0-9-]+$/.test(header)) throw new ConfigurationError('Invalid RELAY_CLIENT_IP_HEADER name.')
  return { host, port: Number(port), relay: { url, accessKeys, ...header && { address: proxyAddress(header) } } }
}
