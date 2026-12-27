/**
 * Remote access for one Host, independent of DSH itself: the relay link brings
 * in device sockets; each is handshaken, admitted by pairing and then served
 * by the connection manager through the Host adapter.
 */
import { compressPages } from './connections/compression.ts'
import { Connections } from './connections/connections.ts'
import { Pairing, type PairingOptions, type PendingDevice } from './devices/pairing.ts'
import type { Device, HostStore } from './devices/store.ts'
import type { HostAdapter } from './host/adapter.ts'
import { formatPairingLink } from './protocol/auth.ts'
import { Channel, type SocketLike } from './protocol/channel.ts'
import { Close } from './protocol/close-codes.ts'
import { prologue } from './protocol/noise.ts'
import { relayBase } from './protocol/relay.ts'
import type { Timing } from './protocol/timing.ts'
import { RelayLink, type Admission, type LinkState } from './relay-link/link.ts'

export interface RemoteAccessOptions {
  readonly adapter: HostAdapter
  readonly store: HostStore
  /** The operator's relay, e.g. `https://relay.example.org/remote/`. */
  readonly relay: string
  /** What admits this Host to the relay, asked before every registration. */
  credential(): Promise<Admission>
  /** Shown to devices while pairing and once connected. */
  readonly hostName: string
  readonly warn: (message: string) => void
  /** The link, the invite, the pending list, the devices or their connections changed. */
  readonly onChange?: () => void
  readonly pairing?: PairingOptions
  /** Read at the beginning of each wait, never used to replay a request. */
  readonly timing?: () => Timing
}

export interface RemoteAccessStatus {
  readonly hostId: string
  readonly link: LinkState
  /** The open invite; only the local panel can read this. */
  readonly invite?: { readonly link: string; readonly expiresAt: number }
  readonly pending: readonly PendingDevice[]
  readonly devices: readonly (Device & { readonly connections: number })[]
}

const HANDSHAKE_MS = 10_000

export class RemoteAccess {
  readonly #options: RemoteAccessOptions
  readonly #relay: string
  readonly #pairing: Pairing
  readonly #connections: Connections
  readonly #link: RelayLink
  /** Every channel past the handshake, admitted or not; stopping closes them all. */
  readonly #channels = new Set<Channel>()
  #stopped = false
  #state: LinkState = { state: 'stopped' }
  #inviteLink: string | undefined

  constructor(options: RemoteAccessOptions) {
    this.#options = options
    const relay = relayBase(options.relay)
    if (relay === undefined) throw new Error('Invalid relay address')
    this.#relay = relay
    this.#pairing = new Pairing(options.store, () => this.#changed(), options.pairing)
    this.#connections = new Connections(compressPages(options.adapter), options.warn)
    this.#link = new RelayLink({
      relay,
      credential: () => options.credential(),
      identity: options.store.identity,
      timing: options.timing,
      accept: socket => void this.#serve(socket).catch(() => options.warn('Device connection ended unexpectedly')),
      onState: state => {
        // The settings page says what to do; why stays in the log.
        if (state.state === 'offline' || state.state === 'refused') options.warn(`relay ${state.state}: ${state.reason}`)
        this.#state = state
        this.#changed()
      },
    })
  }

  start(): void {
    if (this.#stopped || this.#options.store.recovery) throw new Error('Remote access suspended')
    this.#link.start()
  }

  /** Do not discard an active device or a pending approval while reconnecting. */
  retryRegistration(): void {
    if (this.#stopped || this.#state.state === 'online' || this.#state.state === 'connecting') return
    this.#link.stop()
    this.#link.start()
  }

  /** Final: the link goes down and every device is disconnected, including those still pairing. */
  stop(): void {
    this.#stopped = true
    this.#link.stop()
    for (const channel of this.#channels) channel.close(Close.normal, 'remote access stopped')
  }

  status(): RemoteAccessStatus {
    const expiresAt = this.#pairing.inviteExpiresAt
    return {
      hostId: this.#options.store.identity.hostId,
      link: this.#state,
      ...expiresAt !== undefined && this.#inviteLink !== undefined && { invite: { link: this.#inviteLink, expiresAt } },
      pending: this.#pairing.pending,
      devices: this.#options.store.devices.map(device => ({ ...device, connections: this.#connections.count(device.key) })),
    }
  }

  /** A new single-use pairing link; any earlier one stops working. */
  createInvite(): string {
    const { identity } = this.#options.store
    const { secret } = this.#pairing.invite()
    this.#inviteLink = formatPairingLink(this.#relay, {
      hostId: identity.hostId, hostKey: identity.noise.publicKey, invite: secret,
    })
    this.#changed()
    return this.#inviteLink
  }

  cancelInvite(): void {
    this.#inviteLink = undefined
    this.#pairing.cancelInvite()
  }

  /** The owner's answer for a device waiting to pair; false when it is no longer waiting. */
  decide(key: string, approved: boolean): boolean {
    return this.#pairing.decide(key, approved)
  }

  /** Block re-entry and reserve the removal before notifying the phone. Close
   * every channel for this key before waiting for the full device-list write. */
  async revoke(key: string): Promise<void> {
    try {
      this.#options.store.beginRemoval(key)
      this.#connections.revoke(key)
      await this.#options.store.remove(key)
    } catch (error) {
      this.stop()
      throw error
    } finally { this.#changed() }
  }

  async #serve(socket: SocketLike): Promise<void> {
    const { identity } = this.#options.store
    let channel: Channel
    try {
      channel = await Channel.accept(socket, identity.noise, prologue('relay', identity.hostId), AbortSignal.timeout(HANDSHAKE_MS))
    } catch {
      return
    }
    if (this.#stopped) return channel.close(Close.normal, 'remote access stopped')
    this.#channels.add(channel)
    channel.signal.addEventListener('abort', () => this.#channels.delete(channel), { once: true })
    try {
      const device = await this.#pairing.admit(channel, this.#options.hostName, this.#options.timing)
      if (device === undefined || channel.signal.aborted) return
      if (this.#stopped || !this.#options.store.device(device.key)) return channel.close(Close.forbidden, 'unavailable')
      this.#options.store.seen(device.key, new Date().toISOString()).catch(() => this.#options.warn('Could not persist device activity'))
      const served = this.#connections.serve(channel, device.key)
      this.#changed()
      await served
      this.#changed()
    } catch (error) {
      channel.close(Close.unavailable, 'host error')
      throw error
    }
  }

  #changed(): void {
    this.#options.onChange?.()
  }
}
