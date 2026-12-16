/**
 * The Host's persistent remote-access state: its two long-term keys and the
 * devices its owner approved. Devices are known by public key only; nothing a
 * device could reuse elsewhere is stored. Replace the file atomically. On
 * Windows, rely on the ACL of the user's DSH home, not just POSIX mode bits.
 */
import { randomUUID } from 'node:crypto'
import { link, mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { dirname } from 'node:path'
import { base64url, fromBase64url } from '../protocol/bytes.ts'
import { generateKeyPair, type KeyPair } from '../protocol/noise.ts'
import { hostIdOf } from '../protocol/relay.ts'

export interface Device {
  /** The device's P-256 public key from `auth`. */
  readonly key: string
  readonly name: string
  readonly pairedAt: string
  readonly lastSeen?: string
}

export interface HostIdentity {
  /** Base64url Ed25519 public key; the relay routes devices by it. */
  readonly hostId: string
  /** Signs relay registrations. */
  readonly signingKey: CryptoKey
  /** Noise static key pinned by pairing links. */
  readonly noise: KeyPair
}

interface Stored {
  readonly version: 1
  /** PKCS#8 Ed25519 private key and the raw public key, base64url. */
  readonly signing: { readonly privateKey: string; readonly publicKey: string }
  readonly noise: string
  readonly devices: readonly Device[]
}

// Written before a live session, so even a completely unwritable disk during
// revocation cannot silently restore access after a crash. No private keys here.
interface Guard { readonly hostId: string; readonly review: boolean; readonly key?: string }

async function load<T>(path: string): Promise<T | undefined> {
  try { return JSON.parse(await readFile(path, 'utf8')) as T }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

export class HostStore {
  readonly identity: HostIdentity
  readonly #path: string
  #state: Stored
  #writing = Promise.resolve()
  #armed = false
  #hold?: Guard

  /** No creation, network or relay credential lookup when managing devices offline. */
  static async existing(path: string): Promise<HostStore | undefined> {
    const [state, guard] = await Promise.all([load<Stored>(path), load<Guard>(`${path}.guard`)])
    if (state === undefined && guard === undefined) return undefined
    if (state?.version !== 1 || !Array.isArray(state.devices) || !state.devices.every(d => d && typeof d.key === 'string'
      && d.key && typeof d.name === 'string' && typeof d.pairedAt === 'string' && (d.lastSeen === undefined || typeof d.lastSeen === 'string'))) {
      throw new Error('Invalid device storage')
    }
    if (guard !== undefined && (!guard || guard.hostId !== state.signing.publicKey || typeof guard.review !== 'boolean'
      || (guard.key !== undefined && (typeof guard.key !== 'string' || !guard.key)) || (!guard.review && !guard.key))) {
      throw new Error('Invalid recovery record')
    }
    const signingKey = await crypto.subtle.importKey('pkcs8', fromBase64url(state.signing.privateKey), 'Ed25519', false, ['sign'])
    const store = new HostStore(path, state, { hostId: state.signing.publicKey, signingKey, noise: generateKeyPair(fromBase64url(state.noise)) })
    store.#hold = guard
    return store
  }

  static async open(path: string): Promise<HostStore> {
    const existing = await HostStore.existing(path)
    if (existing) return existing
    const signing = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']) as CryptoKeyPair
    const state: Stored = {
      version: 1,
      signing: {
        privateKey: base64url(new Uint8Array(await crypto.subtle.exportKey('pkcs8', signing.privateKey))),
        publicKey: await hostIdOf(signing.publicKey),
      },
      noise: base64url(generateKeyPair().secretKey),
      devices: [],
    }
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    await persist(path, state, true)
    const created = await HostStore.existing(path)
    if (!created) throw new Error('Could not verify the new device store')
    return created
  }

  private constructor(path: string, state: Stored, identity: HostIdentity) {
    this.#path = path
    this.#state = state
    this.identity = identity
  }

  get devices(): readonly Device[] { return this.#state.devices }
  get recovery(): Readonly<Guard> | undefined { return this.#hold }

  /** A leftover guard requires an explicit local decision before registration. */
  async arm(): Promise<void> {
    if (this.#hold || this.#armed) throw new Error('Review paired devices before starting')
    await this.#verify(this.#state)
    await persist(`${this.#path}.guard`, { hostId: this.identity.hostId, review: true }, true)
    this.#armed = true
  }

  async disarm(): Promise<void> {
    await this.flush()
    if (!this.#armed) return
    this.#armed = false
    if (this.#hold) return
    try { await unlink(`${this.#path}.guard`) }
    catch { this.#hold = { hostId: this.identity.hostId, review: true } }
  }

  /** Called only from the local settings page with remote access disabled. */
  async recover(): Promise<void> {
    if (!this.#hold || this.#armed) throw new Error('No offline recovery pending')
    if (this.#hold.key) return this.remove(this.#hold.key)
    await this.#verify(this.#state)
    await unlink(`${this.#path}.guard`)
    this.#hold = undefined
  }

  /** Drain outstanding writes before a lifecycle transition. */
  flush(): Promise<void> { return this.#writing }

  device(key: string): Device | undefined {
    if (this.#hold?.key === key) return undefined
    return this.#state.devices.find(device => device.key === key)
  }

  add(device: Device): Promise<void> {
    if (this.#hold?.key === device.key) return Promise.reject(new Error('Revocation pending'))
    return this.#update(devices => [...devices.filter(d => d.key !== device.key), device])
  }

  holdRemoval(key: string): Guard {
    if (!key || (this.#hold?.key && this.#hold.key !== key)) throw new Error('Invalid revocation')
    return this.#hold = { hostId: this.identity.hostId, key, review: this.#hold?.review ?? false }
  }

  remove(key: string): Promise<void> {
    const firstOfflineWrite = !this.#armed && !this.#hold
    const hold = this.holdRemoval(key)
    const guardPath = `${this.#path}.guard`
    return this.#queue(async () => {
      if (this.#armed) await persist(guardPath, hold)
      const state = { ...this.#state, devices: this.#state.devices.filter(d => d.key !== key) }
      // Never replace a newer list or a changed identity from a stale in-memory copy.
      // A prior attempt may have committed the removal before verification failed.
      const current = JSON.stringify(await load<Stored>(this.#path))
      if (current !== JSON.stringify(this.#state) && (firstOfflineWrite || current !== JSON.stringify(state))) {
        throw new Error('Device storage verification failed')
      }
      if (!this.#armed) {
        // On an offline retry, a different process or a restored backup may now
        // own the path. Do not replace an unrelated recovery record.
        const previous = await load<Guard>(guardPath)
        if (previous !== undefined && (firstOfflineWrite || previous?.hostId !== hold.hostId
          || (previous.key !== undefined && previous.key !== key) || previous.review !== hold.review)) {
          throw new Error('Device recovery record changed')
        }
        await persist(guardPath, hold, previous === undefined)
      }
      if (current !== JSON.stringify(state)) await persist(this.#path, state)
      await this.#verify(state)
      this.#state = state
      const review = { hostId: this.identity.hostId, review: true }
      if (this.#armed || hold.review) await persist(guardPath, review)
      else await unlink(guardPath)
      this.#hold = hold.review ? review : undefined
    })
  }

  async #verify(state: Stored): Promise<void> {
    const current = await load<Stored>(this.#path)
    if (JSON.stringify(current) !== JSON.stringify(state)) throw new Error('Device storage verification failed')
  }

  seen(key: string, at: string): Promise<void> {
    return this.#update(devices => devices.map(d => d.key === key ? { ...d, lastSeen: at } : d))
  }

  /** Apply changes in order; each write replaces the whole file. */
  #update(change: (devices: readonly Device[]) => readonly Device[]): Promise<void> {
    return this.#queue(async () => {
      const state = { ...this.#state, devices: change(this.#state.devices) }
      await persist(this.#path, state)
      this.#state = state
    })
  }

  #queue(action: () => Promise<void>): Promise<void> {
    const write = this.#writing.then(action)
    this.#writing = write.catch(() => {})
    return write
  }
}

async function persist(path: string, state: Stored | Guard, exclusive = false): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`
  const file = await open(temporary, 'wx', 0o600)
  try {
    try {
      await file.writeFile(JSON.stringify(state, null, 2) + '\n')
      await file.sync()
    } finally { await file.close() }
    if (exclusive) {
      await link(temporary, path)
      await unlink(temporary)
    } else await rename(temporary, path)
  } catch (error) {
    await unlink(temporary).catch(() => {})
    throw error
  }
}
