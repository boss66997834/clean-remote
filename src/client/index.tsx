/** Desktop settings. The Host independently denies management calls from paired browsers. */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { PanelStatus, RelayTest } from '../plugin.ts'
import { validAccessKey, type AccessSettings } from '../protocol/access.ts'
import { base64url, randomBytes } from '../protocol/bytes.ts'
import { Close } from '../protocol/close-codes.ts'
import { relayBase } from '../protocol/relay.ts'
import { timing, type Timing } from '../protocol/timing.ts'
import TYPERT, { ACCESS_KEY_REF } from '../typert.ts'
import { Devices } from './devices.tsx'
import { canSaveKey, canStart, deviceListVersion, readAccessDraft, retainRemoval, reviewedList, type KeyDraft, type Operation } from './drafts.ts'
import { dictionaries, NS, type Key } from './locale.ts'
import { styles } from './styles.ts'
import { UpdateCard } from './updates.tsx'
import { Checks, Countdown, WaitSettings } from './waits.tsx'

export const inject = ['slots', 'locale', 'remote', 'configForms']
const ENTRY = 'clean-remote'

interface Settings extends Partial<Timing> { enabled: boolean; relay: string; hostName: string }
interface Snapshot {
  status: 'loading' | 'ready' | 'unavailable'
  value?: Settings
  revision?: number
  writable: boolean
}
interface ConfigForm {
  getSnapshot(): Snapshot
  subscribe(listener: () => void): () => void
  mutate(ops: { op: 'set'; path: [keyof Settings]; value: string | boolean | number }[], revision?: number): Promise<boolean>
}

export type Result<T = PanelStatus> = Promise<{ ok: true; value: T } | { ok: false }>
export interface Service {
  checkUpdate(): Result<import('../host/updates.ts').UpdateCheck>
  status(): Result
  retry(): Result
  test(): Result<RelayTest>
  createInvite(): Result
  cancelInvite(): Result
  decide(key: string, approved: boolean): Result
  revoke(key: string, hostId: string): Result
  recover(hostId: string): Result
  resume(hostId: string, reviewToken: string): Result
}
interface KeyInfo { configured: boolean; writable: boolean }
interface Credentials {
  describe(refs: string[]): Result<Record<string, KeyInfo>>
  set(ref: string, value: string): Result<void>
}
export type Translate = (key: Key, values?: Record<string, string>) => string
interface Props { form: ConfigForm; service: Service; credentials: Credentials; t: Translate }
interface Surface {
  get(name: string): unknown
  locale: { register(ns: string, dictionary: object): () => void; bind(ns: string): Translate }
  remote: {
    $host: { isLoopback: boolean }
    $mount(remote: object): Promise<() => Promise<void>>
    cleanRemoteDevices: Service
    credentials: Credentials
  }
  configForms: { get(entry: string): ConfigForm }
  slots: {
    inject(name: string, register: () => () => void): void
    register<P>(entry: object, component: (props: P) => ReactNode): () => void
  }
  effect(execute: () => () => void, label: string): () => Promise<void>
  inject(deps: string[], callback: (surface: Surface) => void): { dispose(): Promise<void> }
}

// Show localized failures, never raw transport errors, URLs or credential previews.
async function unwrap<T>(result: Result<T>): Promise<T> {
  const response = await result
  if (!response.ok) throw new Error('Request failed')
  return response.value
}

async function keyInfo(credentials: Credentials): Promise<KeyInfo> {
  const info = (await unwrap(credentials.describe([ACCESS_KEY_REF])))[ACCESS_KEY_REF]
  if (!info) throw new Error('Missing credential status')
  return { configured: info.configured, writable: info.writable }
}

type Running = Extract<PanelStatus, { state: 'on' }>
const pauseMessage = { busy: 'instanceBusy', review: 'legacyReview', changed: 'devicesChanged', removal: 'removeFailed' } as const
function linkMessage({ link, restored }: Running): Key {
  switch (link.state) {
    case 'online': return restored ? 'linkRestored' : 'linkOnline'
    case 'offline': return link.reason === 'registration timed out' ? 'linkTimeout'
      : link.reason === 'relay did not answer' ? 'linkHeartbeat' : 'linkOffline'
    case 'refused': return link.code === Close.upgradeRequired ? 'linkUpgrade' : 'linkRefused'
    case 'replaced': return 'linkReplaced'
    case 'stopped': return 'failed'
    default: return 'linkConnecting'
  }
}

function RemoteSettings(props: Props) {
  const { form, t } = props
  const subscribe = useCallback((listen: () => void) => form.subscribe(listen), [form])
  const snapshot = useSyncExternalStore(subscribe, () => form.getSnapshot())
  return (
    <div className="ff-selfhost">
      <style>{styles}</style>
      <UpdateCard service={props.service} t={t} heading={<h2><SectionIcon size={19} />{t('title')}</h2>} />
      {snapshot.status === 'loading' ? <p role="status">{t('loading')}</p>
        : snapshot.status !== 'ready' || !snapshot.value ? <p role="alert">{t('unavailable')}</p>
          : <Panel {...props} snapshot={snapshot} settings={snapshot.value} />}
    </div>
  )
}

interface Draft { relay: string; hostName: string; revision?: number }
function Panel({ form, service, credentials, t, settings, snapshot }: Props & { snapshot: Snapshot; settings: Settings }) {
  const [status, setStatus] = useState<PanelStatus>()
  const [statusFailed, setStatusFailed] = useState(false)
  const [key, setKey] = useState<KeyInfo | null>()
  const [refresh, setRefresh] = useState(0)
  const [busy, setBusy] = useState<Operation>()
  const generation = useRef(0)
  const [next, setNext] = useState<'testNext' | 'enableNext'>()
  const [error, setError] = useState<Key>()
  const [notice, setNotice] = useState<Key>()
  const [draft, setDraft] = useState<Draft>()
  const [enableReview, setEnableReview] = useState<{ list: string; confirmed: boolean }>()
  const [result, setResult] = useState<RelayTest>()
  const selectFile = useRef<HTMLInputElement>(null)
  const pending = useRef<AccessSettings | undefined>(undefined)
  const password = useRef<HTMLInputElement>(null)
  const [keyDraft, setKeyDraft] = useState<KeyDraft>('empty')
  const { enabled } = settings
  const savedRelay = relayBase(settings.relay)
  const paused = status?.state === 'paused'
  const fields = draft ?? { relay: savedRelay ? settings.relay : '', hostName: settings.hostName, revision: snapshot.revision }
  const relay = relayBase(fields.relay.trim())
  const changedRelay = savedRelay !== relay
  const dirty = !!draft || keyDraft !== 'empty'
  const listVersion = !enabled && !dirty && status?.state === 'off' ? deviceListVersion(status) : undefined
  const review = enableReview?.list === listVersion ? enableReview : undefined
  const confirmingEnable = !!review && !review.confirmed
  const conflict = dirty && fields.revision !== snapshot.revision
  const configured = !!savedRelay && key?.configured === true
  const locked = !!busy || !snapshot.writable || !status || paused
  const showFields = !paused && !confirmingEnable && (!!status || dirty)
  const requiresKey = changedRelay || !configured
  const canSave = !!relay && !!key && !locked && !conflict && dirty && canSaveKey(keyDraft, requiresKey, key.writable)
  const canGenerate = !enabled && !locked && !!key?.writable && !!relay && !conflict && requiresKey &&
    (keyDraft === 'empty' || keyDraft === 'reenter')
  const staged = keyDraft === 'imported' || keyDraft === 'generated'
  const retained = !requiresKey && keyDraft === 'empty'

  useEffect(() => {
    if (enableReview && !review) setEnableReview(undefined)
  }, [enableReview, review])

  useEffect(() => {
    let live = true
    void keyInfo(credentials).then(info => { if (live) setKey(info) }, () => { if (live) setKey(null) })
    return () => { live = false }
  }, [credentials, refresh])

  // The Host only publishes snapshots. Allow one read at a time and retire it on mutation or unmount.
  useEffect(() => {
    if (busy && busy !== 'test') return
    let live = true
    let timer: number | undefined
    const poll = async () => {
      try {
        const next = await unwrap(service.status())
        if (live) { setStatus(next); setStatusFailed(false) }
      } catch {
        if (live) { setStatus(retainRemoval); setStatusFailed(true) }
      }
      if (live) timer = window.setTimeout(poll, busy === 'test' ? 500 : enabled ? 1000 : 3000)
    }
    void poll()
    return () => { live = false; window.clearTimeout(timer) }
  }, [enabled, busy, service, savedRelay])

  const clearPassword = (reenter = false) => {
    pending.current = undefined
    if (password.current) password.current.value = ''
    setKeyDraft(reenter ? 'reenter' : 'empty')
  }
  const reset = () => { clearPassword(); setDraft(undefined); setError(undefined); setNotice(undefined); setResult(undefined); setNext(undefined); setEnableReview(undefined) }
  const edit = (change: Partial<Draft>) => {
    setEnableReview(undefined)
    setNext(undefined)
    setResult(undefined)
    setNotice(undefined)
    setError(undefined)
    setDraft({ ...fields, ...change })
  }
  const run = (operation: Operation, failure: Key, action: (current: () => boolean) => Promise<void>) => {
    if (!canStart(busy, operation, enabled)) return
    const id = ++generation.current
    const current = () => id === generation.current
    setBusy(operation)
    setError(undefined)
    setNotice(undefined)
    setResult(undefined)
    void action(current).catch(() => { if (current()) setError(failure) }).finally(() => { if (current()) setBusy(undefined) })
  }
  // File contents never enter React state, the URL, logs, or the config form.
  // Selecting a file only prepares a draft. Saving is a separate user action.
  const stage = (access: AccessSettings, kind: 'imported' | 'generated') => {
    const current = form.getSnapshot()
    if (!current.writable || current.value?.enabled !== false || current.revision !== fields.revision) return setError('changed')
    clearPassword()
    pending.current = access
    setKeyDraft(kind)
    edit({ relay: access.relay })
  }
  const loadFile = (file: File) => run('import', 'badFile', async () => {
    if (enabled || !key?.writable) return
    const access = await readAccessDraft(file, reset)
    if (!access) return setError('badFile')
    stage(access, 'imported')
  })
  const generate = () => run('import', 'copyKeyFailed', async () => {
    if (!canGenerate || !relay) return
    const accessKey = base64url(randomBytes(32))
    await navigator.clipboard.writeText(accessKey)
    stage({ relay, accessKey }, 'generated')
  })
  const save = () => {
    if (!canSave || !relay || enabled) return
    if (pending.current && pending.current.relay !== relay) return setError('keyChanged')
    const accessKey = pending.current?.accessKey ?? password.current?.value ?? ''
    if ((accessKey || requiresKey || keyDraft !== 'empty') && (!key?.writable || !validAccessKey(accessKey))) return setError('keyHint')
    clearPassword(!!accessKey)
    run('save', 'saveFailed', async () => {
      const hostName = fields.hostName.trim()
      if (form.getSnapshot().revision !== fields.revision) return setError('changed')
      if ((changedRelay || hostName !== settings.hostName) && !await form.mutate([
        { op: 'set', path: ['relay'], value: relay },
        { op: 'set', path: ['hostName'], value: hostName },
      ], fields.revision)) return setError('saveFailed')
      if (accessKey) {
        const current = form.getSnapshot().value
        if (!current || current.enabled || relayBase(current.relay) !== relay) return setError('changed')
        try {
          await unwrap(credentials.set(ACCESS_KEY_REF, JSON.stringify({ relay, accessKey })))
          setKey({ configured: true, writable: true })
        } catch {
          // The previous credential may still exist, but it cannot establish a new binding.
          setKey({ configured: false, writable: true })
          setDraft(undefined)
          return setError('keyFailed')
        }
      }
      setKeyDraft('empty')
      setDraft(undefined)
      if (changedRelay) setStatus(undefined)
      setNotice('saved')
      if (accessKey || changedRelay) setNext('testNext')
    })
  }
  const toggle = () => run('switch', 'saveFailed', async () => {
    setEnableReview(undefined)
    if (!await form.mutate([{ op: 'set', path: ['enabled'], value: !enabled }], snapshot.revision)) return setError('saveFailed')
    setStatus(retainRemoval)
    setStatusFailed(false)
    reset()
  })
  const test = () => run('test', 'testFailed', async current => {
    setNext(undefined)
    const outcome = await unwrap(service.test())
    if (!current() || snapshot.revision !== form.getSnapshot().revision) return
    if (outcome.state === 'unconfigured') {
      setKey(info => info && { ...info, configured: false })
      return setError('unconfigured')
    }
    setResult(outcome)
    if (!enabled && outcome.state === 'reached' && outcome.link.state === 'online') setNext('enableNext')
  })
  const saveTiming = async (values: Timing, revision?: number): Promise<boolean> => {
    if (busy || dirty || !snapshot.writable || form.getSnapshot().revision !== revision) return false
    setBusy('waits')
    try {
      return await form.mutate([
        { op: 'set', path: ['relayTimeoutSec'], value: values.relayTimeoutSec },
        { op: 'set', path: ['authTimeoutSec'], value: values.authTimeoutSec },
        { op: 'set', path: ['retrySec'], value: values.retrySec },
      ], revision)
    } catch { return false } finally { setBusy(undefined) }
  }
  const act = (action: () => Result, success?: Key, failure: Key = 'actionFailed') => run('device', failure, async () => {
    setEnableReview(undefined)
    const updated = await unwrap(action())
    setStatus(updated)
    if (success === 'recovered' && updated.state === 'off') {
      const list = reviewedList(status, updated)
      if (list) setEnableReview({ list, confirmed: true })
      if (list || !updated.devices?.length) setNotice('recovered')
    } else if (success === 'revoked') {
      if (updated.state === 'off' || updated.state === 'on') setNotice('revoked')
      else if (updated.state === 'paused' && (updated.reason === 'review' || updated.reason === 'changed')) setNotice('revokedReview')
    }
    setStatusFailed(false)
  })
  const running = enabled && status?.state === 'on' ? status : undefined
  const summary: Key = paused ? pauseMessage[status.reason] : statusFailed ? 'statusFailed' : !status ? 'loading'
    : status?.state === 'failed' ? (!enabled || status.reason === 'storage' ? 'localFailed' : 'failed')
    : !enabled ? next ?? (configured && !dirty ? 'disabled' : 'setup')
    : running ? linkMessage(running) : status?.state === 'off' ? 'unconfigured' : 'linkConnecting'
  const occupied = paused && status.reason === 'busy'
  const retry = occupied || status?.state === 'failed' || (running && ['offline', 'refused', 'replaced'].includes(running.link.state))
  return (
    <>
      <section className="card" aria-label={t('enabled')}>
        <div className="row">
          <div className="grow">
            {t('enabled')}
            <p role="status" className={running?.link.state === 'online' ? 'notice' : undefined}>
              {paused && enabled && <>{t('paused')} </>}{t(summary)}{' '}
              {paused && statusFailed && t('statusFailed')}
              {running?.link.state === 'offline' && <Countdown deadline={running.link.retryAt} label="retryIn" t={t} />}
              {running?.link.state === 'connecting' && <Countdown deadline={running.link.deadline} label="checking" t={t} />}
            </p>
          </div>
          {retry && <button type="button" disabled={!!busy} onClick={() => act(() => service.retry())}>{t(occupied ? 'recheck' : 'retry')}</button>}
          <button type="button" role="switch" aria-checked={enabled} aria-label={t('enabled')}
            disabled={!snapshot.writable || !canStart(busy, 'switch', enabled) || (!enabled && (dirty || !configured || !status || status.state !== 'off'))}
            onClick={() => listVersion && !review?.confirmed
              ? setEnableReview(confirmingEnable ? undefined : { list: listVersion, confirmed: false }) : toggle()} />
        </div>
        {confirmingEnable && <p role="alert">{t('reviewBeforeEnable')}</p>}
        {(showFields || !snapshot.writable || notice || (error && error !== 'actionFailed')) && <div className="stack">
          {showFields && <>
            <div className="relay-input">
              <label className="field">{t('relay')}
                <input type="url" autoComplete="off" spellCheck={false} placeholder={t('relayExample')}
                  disabled={locked || enabled} value={fields.relay} aria-invalid={!!fields.relay && !relay}
                  onChange={event => { clearPassword(keyDraft !== 'empty'); edit({ relay: event.currentTarget.value }) }} />
              </label>
              {!enabled && <>
                <input hidden type="file" ref={selectFile} accept=".json,application/json" onChange={event => {
                  const file = event.currentTarget.files?.[0]
                  event.currentTarget.value = ''
                  if (file) loadFile(file)
                }} />
                <button type="button" title={t('importHint')} disabled={locked || !key?.writable || conflict}
                  onClick={() => selectFile.current?.click()}>{t('import')}</button>
              </>}
            </div>
            {fields.relay && !relay && <p role="alert">{t('invalidRelay')}</p>}
            <label className="field">{t('accessKey')}
              <input type="password" autoComplete="new-password" spellCheck={false} ref={password}
                placeholder={t(staged ? 'keyStaged' : retained ? enabled ? 'keySaved' : 'keySet' : 'keyPlaceholder')}
                disabled={locked || enabled || !key?.writable} aria-invalid={keyDraft === 'invalid'}
                onChange={event => {
                  pending.current = undefined
                  const value = event.currentTarget.value
                  setKeyDraft(!value ? 'empty' : validAccessKey(value) ? 'valid' : 'invalid')
                  edit({})
                }} />
              {keyDraft === 'invalid' && <span>{t('keyHint')}</span>}
              {keyDraft === 'reenter' && !busy && <span role="status">{t('keyReenter')}</span>}
              {keyDraft === 'empty' && changedRelay && key?.configured && <span>{t('keyChanged')}</span>}
              {!enabled && key && !key.writable && <span>{t('keyReadOnly')}</span>}
            </label>
            {staged && <p role="status" className="notice">{t(keyDraft === 'imported' ? 'imported' : 'generated')} {key?.configured && t('replace')}</p>}
            {enabled ? <p>{settings.hostName && <><bdi>{settings.hostName}</bdi> · </>}{t('editHint')}</p>
              : <details>
                <summary>{t('moreOptions')}</summary>
                <label className="field">{t('hostName')}
                  <input type="text" autoComplete="off" maxLength={64} placeholder={t('hostPlaceholder')}
                    disabled={locked} value={fields.hostName} onChange={event => edit({ hostName: event.currentTarget.value })} />
                </label>
                {canGenerate && <div className="actions">
                  <button type="button" onClick={generate}>{t('generate')}</button>
                  <p className="grow">{t('advancedHint')}</p>
                </div>}
              </details>}
          </>}
          {!snapshot.writable && <p>{t('readOnly')}</p>}
          {showFields && key === null && <div className="actions">
            <p role="alert">{t('keyUnavailable')}</p>
            <button type="button" onClick={() => { setKey(undefined); setRefresh(value => value + 1) }}>{t('retry')}</button>
          </div>}
          {!busy && conflict && error !== 'changed' && <p role="alert">{t('changed')}</p>}
          {showFields && relay?.startsWith('http:') && <p>{t('loopback')}</p>}
          {showFields && <div className="actions">
            {!enabled && <button type="button" className={canSave ? 'primary' : undefined} disabled={!canSave} onClick={save}>{t(busy === 'save' ? 'saving' : staged ? 'confirmSave' : 'save')}</button>}
            <button type="button" className={next === 'testNext' ? 'primary' : undefined} disabled={!!busy || dirty || !configured || !status || (status.state === 'failed' && status.reason === 'storage')} onClick={test}>{t(busy === 'test' ? 'testing' : 'test')}</button>
            {dirty && <button type="button" disabled={!!busy} onClick={reset}>{t('cancel')}</button>}
          </div>}
          {busy === 'test' && <progress aria-label={t('testing')} />}
          {!paused && (result || (busy === 'test' && status?.check)) && <Checks result={result} progress={busy === 'test' ? status?.check : undefined} t={t} />}
          {notice && <p role="status" className="notice">{t(notice)}</p>}
          {error && error !== 'actionFailed' && <p role="alert">{t(error)}</p>}
        </div>}
      </section>
      {error === 'actionFailed' && <p role="alert">{t(error)}</p>}
      {status && <Devices key={status.hostId} status={status} relay={savedRelay} enabled={enabled} service={service} act={act}
        confirmEnable={confirmingEnable && configured && !locked ? toggle : undefined} cancelEnable={() => setEnableReview(undefined)}
        busy={statusFailed || !canStart(busy, 'device', enabled) || (changedRelay && !paused)} t={t} />}
      {status && !paused && <details><summary>{t('waitTitle')}</summary>
        <WaitSettings saved={timing(settings)} revision={snapshot.revision} disabled={locked || dirty} saving={busy === 'waits'} save={saveTiming} t={t} />
      </details>}
    </>
  )
}

// The DSH renderer spreads SettingsSectionIconOwnerProps onto the component.
function SectionIcon({ size = 16 }: { size?: number; active?: boolean }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 16H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2M9 16v4m-4 0h7" />
    <rect x="15" y="9" width="7" height="12" rx="1.5" /><path d="M18 18.5h1" />
  </svg>
}

export async function apply(ctx: Surface): Promise<(() => Promise<void>) | undefined> {
  if (document.documentElement.hasAttribute('data-eduwork-remote') || !ctx.remote.$host.isLoopback) return
  const client = window as Window & { ff_workcli_clean_remote_dispose?: () => Promise<void> }
  if (client.ff_workcli_clean_remote_dispose) await client.ff_workcli_clean_remote_dispose()
  const unloadLocale = ctx.effect(() => ctx.locale.register(NS, dictionaries), `${ENTRY}: locale`)
  const t = ctx.locale.bind(NS)
  const unmount = await ctx.remote.$mount({ package: TYPERT.package, descriptors: TYPERT.invocations }).catch(async error => {
    await unloadLocale()
    throw error
  })
  // $mount has registered our namespace. Check its key instead of relying on
  // the temporary dot alias in newer Cordis or guessing from the DSH version.
  const prefix = ctx.get('remote:cleanRemoteDevices') === undefined ? 'remote.' : 'remote:'
  const section = ctx.inject([prefix + 'cleanRemoteDevices', prefix + 'credentials'], surface => {
    const form = surface.configForms.get(ENTRY)
    const { cleanRemoteDevices: service, credentials } = surface.remote
    surface.slots.inject('plugins.bundle.config', () => surface.slots.register({
      name: 'plugins.bundle.config', key: TYPERT.package,
    }, () => <div className="ff-selfhost"><style>{styles}</style><UpdateCard service={service} t={t} /></div>))
    surface.slots.inject('settings.section', () => surface.slots.register({
      name: 'settings.section', id: ENTRY, order: 16, label: () => t('title'), locale: NS,
      inject: () => ({ form, service, credentials }),
    }, RemoteSettings))
    surface.slots.inject('settings.section.icon', () => surface.slots.register({
      name: 'settings.section.icon', id: ENTRY,
    }, SectionIcon))
  })
  const dispose = async () => {
    if (client.ff_workcli_clean_remote_dispose !== dispose) return
    delete client.ff_workcli_clean_remote_dispose
    try { await section.dispose() } finally {
      try { await unmount() } finally { await unloadLocale() }
    }
  }
  client.ff_workcli_clean_remote_dispose = dispose
  return dispose
}
