/** One self-hosted endpoint per installation. No implicit relay or cloud login. */
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import z from '@deepseek-ai/schemastery'
import { HostStore } from './devices/store.ts'
import { validAccessKey } from './protocol/access.ts'
import { DEFAULT_HOST_LABEL } from './protocol/constants.ts'
import { DEFAULT_TIMING, MAX_WAIT, MIN_TIMEOUT, timing, type Timing } from './protocol/timing.ts'
import { createHostAdapter, type DshServices } from './host/adapter.ts'
import { checkRelease, type UpdateCheck } from './host/updates.ts'
import { relayBase } from './protocol/relay.ts'
import { probe, type Admission, type LinkState } from './relay-link/link.ts'
import { RemoteAccess, type RemoteAccessStatus } from './remote-access.ts'
import { ACCESS_KEY_REF } from './typert.ts'

declare module '@deepseek-ai/cordis' {
  interface Context extends DshServices {
    credentials: { resolve(ref: string): Promise<{ readonly value: string } | undefined> }
    settings: { configure(options: { auto: false }, fiber: Context['fiber']): () => void }
    hmr: { readonly executing: AsyncLocalStorage<unknown> }
  }
  interface Events {
    'loader/volatile-update'(): void
    'credentials/reference-updated'(ref: string): void
  }
}

interface Route { readonly relay: string; credential(): Promise<Admission> }
export type RelayTest =
  | { readonly state: 'unconfigured' }
  | { readonly state: 'unreachable'; readonly reason: 'timeout' | 'network' | 'http' }
  | { readonly state: 'reached'; readonly link: LinkState }
export interface CheckProgress { readonly stage: 'http' | 'socket'; readonly deadline: number }
type LocalDevices = Pick<RemoteAccessStatus, 'hostId' | 'devices'>
export type PanelStatus = { readonly check?: CheckProgress } & (
  | ({ readonly state: 'off' | 'failed'; readonly reason?: 'storage' } & Partial<LocalDevices>)
  | ({ readonly state: 'paused'; readonly reason: 'busy' | 'review' | 'changed' | 'removal'
       readonly pendingRemoval?: string; readonly reviewToken?: string } & LocalDevices)
  | ({ readonly state: 'on'; readonly restored?: boolean } & RemoteAccessStatus))

const Config = z.object({
  enabled: z.boolean().default(false).volatile(),
  relay: z.string().default('').volatile(),
  hostName: z.string().default('').volatile(),
  relayTimeoutSec: z.natural().min(MIN_TIMEOUT).max(MAX_WAIT).default(DEFAULT_TIMING.relayTimeoutSec).volatile(),
  authTimeoutSec: z.natural().min(MIN_TIMEOUT).max(MAX_WAIT).default(DEFAULT_TIMING.authTimeoutSec).volatile(),
  retrySec: z.natural().min(0).max(MAX_WAIT).default(DEFAULT_TIMING.retrySec).volatile(),
})

// The key is bound to the complete relay URL, including a reverse proxy's path.
// Changing only the URL must never send a stored key to the new endpoint.
function routeFor(address: string, secret: string | undefined): Route | undefined {
  const relay = relayBase(address)
  if (!relay || !secret) return undefined
  let record: unknown
  try { record = JSON.parse(secret) } catch { return undefined }
  if (!record || typeof record !== 'object' || !('relay' in record) || record.relay !== relay || !('accessKey' in record)) return undefined
  const { accessKey } = record
  if (!validAccessKey(accessKey)) return undefined
  return { relay, credential: async () => ({ credential: { accessKey } }) }
}

// Configuration writes must finish outside the request that caused them.
const loadContext = AsyncLocalStorage.snapshot()

export default class CleanRemoteDevices extends TypertRemoteService {
  static inject = ['webServer', 'connection', 'typertGateway', 'credentials']
  static Config = Config
  private readonly config: Schemastery.TypeT<typeof Config>
  private readonly dsh: Context
  private readonly logger
  private settled = Promise.resolve()
  private readonly restartLater: () => void
  private disposed = false
  private failed = false
  private storageFailed = false
  private restored = false
  private store?: { relay: string; value: HostStore }
  // Keep an unresolved request even if storage was unable to write the first
  // offline marker and the owner temporarily selected a different address.
  private readonly suspended = new Map<string, HostStore>()
  private testing: Promise<RelayTest> | undefined
  private readonly updateLifetime = new AbortController()
  private checkingUpdate?: Promise<UpdateCheck>
  private probeController: AbortController | undefined
  private check: CheckProgress | undefined
  private active: { relay: string; hostName: string } | undefined
  private access: RemoteAccess | undefined

  constructor(ctx: Context, config: Schemastery.TypeT<typeof Config>) {
    super(ctx, 'cleanRemoteDevices')
    this.config = config
    this.dsh = ctx
    this.logger = ctx.logger('clean-remote')
    ctx.inject(['settings'], child => {
      child.effect(() => child.settings.configure({ auto: false }, ctx.fiber))
    })
    const restart = this.restartLater = (): void => loadContext(() => {
      this.probeController?.abort()
      const start = (): void => { void this.order(() => this.restart()) }
      const hmr = ctx.get('hmr')
      if (hmr === undefined) start()
      else hmr.executing.exit(start)
    })
    ctx.on('loader/volatile-update', () => {
      // Timing-only edits apply to the next wait. Keep the current Peer,
      // in-flight operations, and outstanding invitations alive.
      if (this.active && config.enabled.get() && this.active.relay === relayBase(config.relay.get())
        && this.active.hostName === config.hostName.get()) return
      restart()
    })
    ctx.on('credentials/reference-updated', ref => ref === ACCESS_KEY_REF && restart())
    restart()
    ctx.effect(() => () => {
      this.disposed = true
      this.updateLifetime.abort()
      restart()
      return this.settled
    })
  }

  @Remote
  async checkUpdate(): Promise<UpdateCheck> {
    return this.checkingUpdate ??= checkRelease(__CLEAN_REMOTE_VERSION__, this.updateLifetime.signal)
      .finally(() => { this.checkingUpdate = undefined })
  }

  @Remote
  async status(): Promise<PanelStatus> {
    await this.settled
    const progress = this.check ? { check: this.check } : {}
    if (this.access) return { state: 'on', ...this.access.status(), ...progress, ...this.restored && { restored: true } }
    const store = this.store?.value
    const local = store && { hostId: store.identity.hostId, devices: store.devices.map(({ key, name, pairedAt, lastSeen }) =>
      ({ key, name, pairedAt, lastSeen, connections: 0 })) }
    if (local && store?.recovery) {
      const { key, run } = store.recovery
      const reason = store.occupied ? 'busy' : key ? 'removal' : run ? 'changed' : 'review'
      return { state: 'paused', ...local, reason, pendingRemoval: key, reviewToken: store.reviewToken }
    }
    return { state: this.failed ? 'failed' : 'off', ...local, ...progress, ...this.storageFailed && { reason: 'storage' as const } }
  }

  @Remote
  async retry(): Promise<PanelStatus> {
    await this.settled
    if (this.store?.value.recovery && !this.store.value.occupied) return this.status()
    // Existing peer sockets remain usable while the control connection retries.
    if (this.access) this.access.retryRegistration()
    else this.restartLater()
    return this.status()
  }

  @Remote
  async test(): Promise<RelayTest> {
    if (this.testing) return this.testing
    const controller = this.probeController = new AbortController()
    this.testing = this.testRelay(controller.signal).finally(() => {
      this.probeController = undefined
      this.check = undefined
      this.testing = undefined
    })
    return this.testing
  }

  private async testRelay(signal: AbortSignal): Promise<RelayTest> {
    await this.settled
    if (signal.aborted || this.disposed || this.storageFailed || this.store?.value.recovery) return { state: 'unconfigured' }
    const route = await this.route()
    if (!route) return { state: 'unconfigured' }
    const timeoutMs = this.timing().relayTimeoutSec * 1000
    this.check = { stage: 'http', deadline: Date.now() + timeoutMs }
    const deadline = AbortSignal.timeout(timeoutMs)
    try {
      const response = await fetch(new URL('healthz', route.relay), {
        signal: AbortSignal.any([signal, deadline]), redirect: 'error', credentials: 'omit', cache: 'no-store',
      })
      await response.body?.cancel()
      if (!response.ok) return { state: 'unreachable', reason: 'http' }
    } catch {
      return { state: 'unreachable', reason: deadline.aborted ? 'timeout' : 'network' }
    }
    if (signal.aborted || this.disposed) return { state: 'reached', link: { state: 'stopped' } }
    // A second registration would displace the running Host. Prefer its live result.
    if (this.access) return { state: 'reached', link: this.access.status().link }
    if (this.store?.value.recovery || relayBase(this.config.relay.get()) !== route.relay) return { state: 'reached', link: { state: 'stopped' } }
    this.check = { stage: 'socket', deadline: Date.now() + timeoutMs }
    return { state: 'reached', link: await probe(route, signal, timeoutMs) }
  }

  @Remote
  async createInvite(): Promise<PanelStatus> {
    const access = await this.running()
    if (access.status().link.state !== 'online') throw new Error('Connect to the relay before pairing')
    access.createInvite()
    return this.status()
  }

  @Remote
  async cancelInvite(): Promise<PanelStatus> {
    (await this.running()).cancelInvite()
    return this.status()
  }

  @Remote
  async decide(key: string, approved: boolean): Promise<PanelStatus> {
    if (!(await this.running()).decide(key, approved)) throw new Error('Pairing request expired')
    return this.status()
  }

  @Remote
  async revoke(key: string, hostId: string): Promise<PanelStatus> {
    this.probeController?.abort()
    await this.order(async () => {
      const store = this.localStore(hostId)
      if (store.occupied || store.recovery?.key || !store.device(key)) throw new Error('Refresh paired devices')
      try {
        if (this.access) await this.access.revoke(key)
        else await store.remove(key)
      } catch {
        store.holdRemoval(key)
        this.access?.stop()
        this.access = undefined
        this.active = undefined
        await store.disarm()
        this.logger.warn('Could not confirm device removal. Remote access is paused.')
      }
    })
    return this.status()
  }

  /** Never re-enable a relay as a side effect of repairing its local device list. */
  @Remote
  async recover(hostId: string): Promise<PanelStatus> {
    await this.order(async () => {
      const store = this.localStore(hostId)
      if (this.config.enabled.get() || this.access || !store.recovery) throw new Error('Turn remote access off before recovery')
      try { await store.recover() }
      catch { throw new Error('Could not verify the local device list') }
    })
    return this.status()
  }

  /** An explicit local review can resume an already enabled Host. Saving a
   * failed revocation is a separate, offline-only operation. */
  @Remote
  async resume(hostId: string, reviewToken: string): Promise<PanelStatus> {
    await this.order(async () => {
      const store = this.localStore(hostId)
      if (this.disposed || !this.config.enabled.get() || this.access || !reviewToken || store.reviewToken !== reviewToken) {
        throw new Error('Refresh paired devices before resuming')
      }
      await store.recover()
    })
    this.restartLater()
    return this.status()
  }

  // Serialize configuration transitions, reviews and removals.
  // A failed operation must not poison later shutdown or recovery work.
  private order<T>(task: () => Promise<T>): Promise<T> {
    const result = this.settled.then(task)
    this.settled = result.then(() => {}, () => {})
    return result
  }

  private localStore(hostId: string): HostStore {
    const local = this.store
    if (this.disposed || !local || local.relay !== relayBase(this.config.relay.get()) || local.value.identity.hostId !== hostId) {
      throw new Error('Refresh paired devices')
    }
    return local.value
  }

  private async running(): Promise<RemoteAccess> {
    await this.settled
    if (!this.access || this.disposed) throw new Error('Remote access is not running')
    return this.access
  }

  private async route(): Promise<Route | undefined> {
    const relay = this.config.relay.get()
    if (!relayBase(relay)) return undefined
    return routeFor(relay, (await this.dsh.credentials.resolve(ACCESS_KEY_REF))?.value)
  }

  private timing(): Timing {
    return timing({
      relayTimeoutSec: this.config.relayTimeoutSec.get(), authTimeoutSec: this.config.authTimeoutSec.get(),
      retrySec: this.config.retrySec.get(),
    })
  }

  private async restart(): Promise<void> {
    this.access?.stop()
    this.access = undefined
    this.active = undefined
    if (await this.store?.value.disarm() === 'reload') this.store = undefined
    this.failed = false
    this.restored = false
    this.storageFailed = false
    if (this.disposed) return
    let readingStore = true
    try {
      const relay = relayBase(this.config.relay.get())
      // A busy snapshot is never ours. Re-read after its owner may have stopped.
      if (this.store?.value.occupied) this.store = undefined
      if (this.store && this.store.relay !== relay) {
        if (this.store.value.recovery) this.suspended.set(this.store.relay, this.store.value)
        this.store = undefined
      }
      if (!relay) return
      if (!this.store) {
        const existing = this.suspended.get(relay) ?? await HostStore.existing(this.storePath(relay))
        if (existing) this.store = { relay, value: existing }
        this.suspended.delete(relay)
      }
      if (this.disposed || !this.config.enabled.get() || this.store?.value.recovery) return
      readingStore = false
      const route = await this.route()
      if (!route || route.relay !== relay || this.disposed) return
      readingStore = true
      const store = await this.openStore(route.relay)
      if (store.recovery || this.disposed) return
      this.restored = await store.arm()
      readingStore = false
      if (this.disposed || !this.config.enabled.get() || relayBase(this.config.relay.get()) !== relay) {
        await store.disarm()
        return
      }
      const access = new RemoteAccess({
        adapter: createHostAdapter(this.dsh), store, ...route,
        timing: () => this.timing(),
        hostName: this.config.hostName.get().trim().slice(0, 64) || DEFAULT_HOST_LABEL,
        warn: message => this.logger.warn(message),
      })
      this.access = access
      access.start()
      this.active = { relay: route.relay, hostName: this.config.hostName.get() }
    } catch {
      this.access?.stop()
      this.access = undefined
      await this.store?.value.disarm()
      this.storageFailed = readingStore
      if (readingStore && !this.store?.value.recovery) this.store = undefined
      this.logger.warn('Remote access could not start. Check the relay configuration and local identity storage.')
      this.failed = true
    }
  }

  private storePath(relay: string): string {
    const id = createHash('sha256').update(relay).digest('hex')
    return dshHomePath('plugins', 'clean-remote', id, 'state.json')
  }

  private async openStore(relay: string): Promise<HostStore> {
    if (this.store?.relay === relay) return this.store.value
    const value = await HostStore.open(this.storePath(relay))
    this.store = { relay, value }
    return value
  }
}
