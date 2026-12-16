/** A private, versioned transfer file. Never serve it as part of the relay site. */
import { relayBase } from './relay.ts'

const FORMAT = 'clean-remote/v1'
export const MAX_ACCESS_BYTES = 4096
export interface AccessSettings { readonly relay: string; readonly accessKey: string }
export const validAccessKey = (key: unknown): key is string =>
  typeof key === 'string' && /^[\x21-\x2b\x2d-\x7e]{32,}$/.test(key)

/** Parse data, not environment variables, commands, or arbitrary plugin settings. */
export function parseAccessFile(text: string): AccessSettings | undefined {
  if (text.length > MAX_ACCESS_BYTES || new TextEncoder().encode(text).length > MAX_ACCESS_BYTES) return undefined
  let value: unknown
  try { value = JSON.parse(text) } catch { return undefined }
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 3
    || !('format' in value) || value.format !== FORMAT || !('relay' in value) || typeof value.relay !== 'string'
    || !('accessKey' in value) || !validAccessKey(value.accessKey)) return undefined
  const relay = relayBase(value.relay)
  if (!relay || relay !== value.relay) return undefined
  return { relay, accessKey: value.accessKey }
}

export function encodeAccessFile(relay: string, accessKey: string): string {
  const text = JSON.stringify({ format: FORMAT, relay: relayBase(relay), accessKey }, null, 2) + '\n'
  if (!parseAccessFile(text)) throw new TypeError('Invalid clean-remote access configuration')
  return text
}
