/**
 * Relay protocol. Control messages are JSON text frames; once a device socket
 * and a Host socket are paired, the relay forwards binary messages verbatim
 * and never sees plaintext. Paths are below the relay's base URL, which may
 * have a path of its own (`https://relay.example.org/remote/`).
 *
 *   Host   → v1/host             relay: challenge; Host: register; relay: registered, then one `connect` per device;
 *                                 the Host may send `ping` at any time and the relay answers `pong`
 *   Host   → v1/host/accept      Host: accept { id } as the first frame, then the paired byte pipe
 *   Device → v1/connect/<hostId> relay: open once the Host accepted, then the paired byte pipe
 *
 * The Host id is the base64url Ed25519 public key that signs registrations, so
 * the relay needs no account database to know who may serve under an id.
 */
import { base64url, fromBase64url, utf8 } from './bytes.ts'
import { PROTOCOL } from './constants.ts'

export const RELAY_PATHS = { host: 'v1/host', accept: 'v1/host/accept', connect: 'v1/connect/' } as const

/**
 * The relay address is signed, embedded as a base path and used in CSP.
 * Reject ambiguous spellings before URL normalization. HTTP is for loopback tests only.
 */
export function relayBase(address: string): string | undefined {
  if (typeof address !== 'string' || address.length > 2048 || /[\s\u0000-\u001f\u007f]/.test(address)) return undefined
  if (!/^https?:\/\/[^\/\\\s@?#%,;]+(?:\/[A-Za-z0-9._~-]+)*\/?$/i.test(address) || /\/\.{1,2}(?:\/|$)/.test(address)) return undefined
  let url: URL
  try {
    url = new URL(address)
  } catch {
    return undefined
  }
  if (url.protocol === 'http:' && !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)) return undefined
  if (url.username || url.password || url.search || url.hash || url.port === '0') return undefined
  return url.origin + url.pathname.replace(/\/?$/, '/')
}

export interface ControlMessage { readonly t: string; readonly [field: string]: unknown }

export type RelayToHost =
  | { readonly t: 'challenge'; readonly nonce: string }
  | { readonly t: 'registered' }
  /** A device is waiting; open {@link RELAY_PATHS.accept} and send `accept` with this id within the accept deadline. */
  | { readonly t: 'connect'; readonly id: string }
  | { readonly t: 'pong' }
/** Relay admission is separate from device pairing. */
export type RelayCredential = { readonly accessKey: string }
export type Register = {
  readonly t: 'register'
  /** End-to-end protocol the Host speaks; the relay refuses versions its web client does not. */
  readonly protocol: string
  readonly hostId: string
  readonly sig: string
} & RelayCredential
export interface Accept { readonly t: 'accept'; readonly id: string }
export interface Open { readonly t: 'open' }

export function parseControl(text: string): ControlMessage | undefined {
  try {
    const message: unknown = JSON.parse(text)
    return typeof message === 'object' && message !== null && !Array.isArray(message) && typeof (message as ControlMessage).t === 'string'
      ? message as ControlMessage
      : undefined
  } catch {
    return undefined
  }
}

/** Bytes a Host signs to register: bound to this relay's base URL and its one-time nonce. */
const registration = (relay: string, nonce: string): Uint8Array<ArrayBuffer> => utf8(`${PROTOCOL} relay-register\0${relay}\0${nonce}`)

export const hostIdOf = async (publicKey: CryptoKey): Promise<string> => base64url(new Uint8Array(await crypto.subtle.exportKey('raw', publicKey)))

export async function signRegistration(privateKey: CryptoKey, relay: string, nonce: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.sign('Ed25519', privateKey, registration(relay, nonce))))
}

export async function verifyRegistration(hostId: string, relay: string, nonce: string, sig: string): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey('raw', fromBase64url(hostId), 'Ed25519', false, ['verify'])
    return await crypto.subtle.verify('Ed25519', key, fromBase64url(sig), registration(relay, nonce))
  } catch {
    return false
  }
}
