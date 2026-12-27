/**
 * The Host's persistent remote-access state: its two long-term keys and the
 * devices its owner approved. Devices are known by public key only; nothing a
 * device could reuse elsewhere is stored. Replace the file atomically. On
 * Windows, rely on the ACL of the user's DSH home, not just POSIX mode bits.
 */
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, writeSync } from 'node:fs'
import { link, mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { dirname } from 'node:path'
import { withFileLock } from '@deepseek-ai/dsh-atomic-write'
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

// Legacy readers still see review:true. Only an intact running record can be
// reclaimed automatically. A pending revocation never has a running record.
interface Run { readonly pid: number; readonly id: string; readonly snapshot: string }
interface Guard { readonly hostId: string; readonly review: boolean; readonly key?: string; readonly run?: Run }

// Last-seen timestamps are activity, not a change in which devices are trusted.
function snapshot(path: string, state: Stored): string {
  const devices = state.devices.map(({ key, name, pairedAt }) => [key, name, pairedAt])
  return createHash('sha256').update(JSON.stringify([path, state.signing.publicKey, state.noise, devices])).digest('hex')
}

function exited(pid: number): boolean {
  if (pid === process.pid) return false
  try { process.kill(pid, 0); return false } // Signal zero only asks whether a process exists.
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH' }
}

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
  #record?: Guard
  #hold?: Guard
  #occupied = false
  #reviewToken = randomUUID()

  /** No creation, network or relay credential lookup when managing devices offline. */
  static async existing(path: string): Promise<HostStore | undefined> {
    const [state, guard] = await Promise.all([load<Stored>(path), load<Guard>(`${path}.guard`)])
    if (state === undefined && guard === undefined) return undefined
    if (state?.version !== 1 || !Array.isArray(state.devices) || !state.devices.every(d => d && typeof d.key === 'string'
      && d.key && typeof d.name === 'string' && typeof d.pairedAt === 'string' && (d.lastSeen === undefined || typeof d.lastSeen === 'string'))) {
      throw new Error('Invalid device storage')
    }
    const run = guard?.run
    if (guard !== undefined && (!guard || guard.hostId !== state.signing.publicKey || typeof guard.review !== 'boolean'
      || Object.keys(guard).some(k => !['hostId', 'review', 'key', 'run'].includes(k))
      || (guard.key !== undefined && (typeof guard.key !== 'string' || !guard.key)) || (!guard.review && !guard.key)
      || (run !== undefined && (!run || !guard.review || guard.key !== undefined || Object.keys(run).length !== 3
        || !Number.isSafeInteger(run.pid) || run.pid < 1 || run.pid > 0x7fffffff
        || typeof run.id !== 'string' || !/^[\da-f-]{36}$/.test(run.id)
        || typeof run.snapshot !== 'string' || !/^[\da-f]{64}$/.test(run.snapshot))))) {
      throw new Error('Invalid recovery record')
    }
    const signingKey = await crypto.subtle.importKey('pkcs8', fromBase64url(state.signing.privateKey), 'Ed25519', false, ['sign'])
    const store = new HostStore(path, state, { hostId: state.signing.publicKey, signingKey, noise: generateKeyPair(fromBase64url(state.noise)) })
    store.#record = guard
    store.#occupied = !!run && !exited(run.pid)
    if (!run || store.#occupied || run.snapshot !== snapshot(path, state)) store.#hold = guard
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
  get occupied(): boolean { return this.#occupied }
  get reviewToken(): string | undefined {
    return this.#hold && !this.#hold.key && !this.#occupied ? this.#reviewToken : undefined
  }

  #running(state: Stored): Guard {
    return { hostId: this.identity.hostId, review: true, run: { pid: process.pid, id: randomUUID(), snapshot: snapshot(this.#path, state) } }
  }

  // Every writer rechecks the exact observed record under the Host's writer
  // lock. A stale settings panel must not release another process's new lease.
  async #checkRecord(): Promise<void> {
    const current = await load<Guard>(`${this.#path}.guard`)
    if (JSON.stringify(current) !== JSON.stringify(this.#record)) throw new Error('Device recovery record changed')
  }

  async #setRecord(next: Guard | undefined): Promise<void> {
    if (next) await persist(`${this.#path}.guard`, next, this.#record === undefined)
    else await unlink(`${this.#path}.guard`)
    this.#record = next
  }

  // Only the live owner can change its reserved record. Keep this tiny write
  // synchronous: no device callback or queued activity can overtake a revocation.
  // A partial record fails validation on reload. No spare disk space is required.
  #replaceRun(next: Guard): void {
    const path = `${this.#path}.guard`
    if (!this.#armed || !this.#record?.run || !lstatSync(path).isFile()) throw new Error('Not the active owner')
    const fd = openSync(path, constants.O_RDWR | (constants.O_NOFOLLOW ?? 0))
    try {
      const stat = fstatSync(fd)
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024 ||
        JSON.stringify(JSON.parse(readFileSync(fd, 'utf8'))) !== JSON.stringify(this.#record)) throw new Error('Run changed')
      const bytes = Buffer.from(JSON.stringify(next).padEnd(stat.size))
      if (bytes.length !== stat.size || writeSync(fd, bytes, 0, bytes.length, 0) !== bytes.length) throw new Error('Incomplete run record')
      fsyncSync(fd)
      this.#record = next
    } finally { closeSync(fd) }
  }

  /** Return true only after taking over a matching, interrupted run. */
  async arm(): Promise<boolean> {
    return withFileLock(this.#path, async () => {
      if (this.#hold || this.#armed) throw new Error('Review paired devices before starting')
      await this.#verify(this.#state)
      const prior = this.#record?.run
      if (prior) {
        await this.#checkRecord()
        if (!exited(prior.pid) || prior.snapshot !== snapshot(this.#path, this.#state)) throw new Error('Cannot resume this run')
      }
      await this.#setRecord(this.#running(this.#state))
      this.#armed = true
      return !!prior
    })
  }

  async disarm(): Promise<'reload' | undefined> {
    await this.flush()
    if (!this.#armed) return
    this.#armed = false
    if (this.#hold) {
      // If the reserved write failed, try an atomic replacement before leaving.
      const hold = this.#hold
      if (hold.key && this.#record?.run) await withFileLock(this.#path, async () => {
        await this.#checkRecord()
        await this.#setRecord(hold)
      }).catch(() => {})
      return
    }
    try {
      return await withFileLock(this.#path, async () => {
        await this.#checkRecord()
        try { await this.#verify(this.#state) }
        catch {
          this.#hold = { hostId: this.identity.hostId, review: true }
          await this.#setRecord(this.#hold)
          return 'reload' as const
        }
        await this.#setRecord(undefined)
        return undefined
      })
    }
    catch { this.#hold = { hostId: this.identity.hostId, review: true } }
  }

  /** The local owner must review the same store and recovery record they saw. */
  async recover(): Promise<void> {
    if (!this.#hold || this.#armed || this.#occupied) throw new Error('No offline recovery pending')
    if (this.#hold.key) return this.remove(this.#hold.key)
    await withFileLock(this.#path, async () => {
      await this.#verify(this.#state)
      await this.#checkRecord()
      await this.#setRecord(undefined)
      this.#hold = undefined
    })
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
    if (this.#occupied || !key || (this.#hold?.key && this.#hold.key !== key)) throw new Error('Invalid revocation')
    if (this.#hold?.key === key) return this.#hold
    this.#reviewToken = randomUUID()
    return this.#hold = { hostId: this.identity.hostId, key, review: this.#hold?.review ?? false }
  }

  /** Invalidate automatic takeover before sending a revocation to a live device. */
  beginRemoval(key: string): void {
    const hold = this.holdRemoval(key)
    if (this.#armed && this.#record?.run) this.#replaceRun(hold)
  }

  remove(key: string): Promise<void> {
    const firstOfflineWrite = !this.#armed && !this.#hold
    if (this.#armed && !this.#hold) this.beginRemoval(key)
    const hold = this.holdRemoval(key)
    return this.#queue(async () => {
      await this.#checkRecord()
      const state = { ...this.#state, devices: this.#state.devices.filter(d => d.key !== key) }
      // Never replace a newer list or a changed identity from a stale in-memory copy.
      // A prior attempt may have committed the removal before verification failed.
      const current = JSON.stringify(await load<Stored>(this.#path))
      if (current !== JSON.stringify(this.#state) && (firstOfflineWrite || current !== JSON.stringify(state))) {
        throw new Error('Device storage verification failed')
      }
      if (this.#record?.key !== key) await this.#setRecord(hold)
      if (current !== JSON.stringify(state)) await persist(this.#path, state)
      await this.#verify(state)
      this.#state = state
      const review = { hostId: this.identity.hostId, review: true }
      await this.#setRecord(this.#armed ? this.#running(state) : hold.review ? review : undefined)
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
      if (this.#hold || (!this.#armed && this.#record)) throw new Error('Device store is suspended')
      await this.#checkRecord()
      await this.#verify(this.#state)
      const state = { ...this.#state, devices: change(this.#state.devices) }
      if (this.#hold) throw new Error('Device store is suspended')
      if (this.#armed && this.#record?.run?.snapshot !== snapshot(this.#path, state)) this.#replaceRun(this.#running(state))
      await persist(this.#path, state)
      this.#state = state
    })
  }

  #queue(action: () => Promise<void>): Promise<void> {
    const write = this.#writing.then(() => withFileLock(this.#path, action))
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
