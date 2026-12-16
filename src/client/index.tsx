/** Desktop settings. The Host independently denies management calls from paired browsers. */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { PanelStatus, RelayTest } from '../plugin.ts'
import { Close } from '../protocol/close-codes.ts'
import { relayBase } from '../protocol/relay.ts'
import TYPERT, { ACCESS_KEY_REF } from '../typert.ts'
import { Devices } from './devices.tsx'
import { dictionaries, NS, type Key } from './locale.ts'
import { styles } from './styles.ts'

export const inject = ['slots', 'locale', 'remote', 'remote.credentials', 'configForms']
const ENTRY = 'clean-remote'
const KEY_PATTERN = /^[\x21-\x2b\x2d-\x7e]{32,}$/

interface Settings { enabled: boolean; relay: string; hostName: string }
interface Snapshot {
  status: 'loading' | 'ready' | 'unavailable'
  value?: Settings
  revision?: number
  writable: boolean
}
interface ConfigForm {
  getSnapshot(): Snapshot
  subscribe(listener: () => void): () => void
  mutate(ops: { op: 'set'; path: [keyof Settings]; value: string | boolean }[], revision?: number): Promise<boolean>
}

export type Result<T = PanelStatus> = Promise<{ ok: true; value: T } | { ok: false }>
export interface Service {
  status(): Result
  retry(): Result
  test(): Result<RelayTest>
  createInvite(): Result
  cancelInvite(): Result
  decide(key: string, approved: boolean): Result
  revoke(key: string): Result
}
interface KeyInfo { configured: boolean; writable: boolean }
interface Credentials {
  describe(refs: string[]): Result<Record<string, KeyInfo>>
  set(ref: string, value: string): Result<void>
}
export type Translate = (key: Key, values?: Record<string, string>) => string
interface Props { form: ConfigForm; service: Service; credentials: Credentials; t: Translate }
interface Surface {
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
function linkMessage(link: Running['link']): Key {
  switch (link.state) {
    case 'online': return 'linkOnline'
    case 'offline': return 'linkOffline'
    case 'refused': return link.code === Close.upgradeRequired ? 'linkUpgrade' : 'linkRefused'
    case 'replaced': return 'linkReplaced'
    case 'stopped': return 'failed'
    default: return 'linkConnecting'
  }
}

function testMessage(result: RelayTest): Key {
  if (result.state === 'unconfigured') return 'unconfigured'
  if (result.state === 'unreachable') return 'testUnreachable'
  if (result.link.state === 'online') return 'testAdmitted'
  if (result.link.state === 'offline') return 'testNoConnection'
  if (result.link.state === 'stopped') return 'testFailed'
  return linkMessage(result.link)
}

function RemoteSettings(props: Props) {
  const { form, t } = props
  const subscribe = useCallback((listen: () => void) => form.subscribe(listen), [form])
  const snapshot = useSyncExternalStore(subscribe, () => form.getSnapshot())
  return (
    <div className="ff-selfhost">
      <style>{styles}</style>
      <header><h2>{t('title')}</h2><p>{t('intro')}</p></header>
      {snapshot.status === 'loading' ? <p role="status">{t('loading')}</p>
        : snapshot.status !== 'ready' || !snapshot.value ? <p role="alert">{t('unavailable')}</p>
          : <Panel {...props} snapshot={snapshot} settings={snapshot.value} />}
    </div>
  )
}

interface Draft { relay: string; hostName: string; revision?: number }
type Operation = 'save' | 'test' | 'switch' | 'device'
function Panel({ form, service, credentials, t, settings, snapshot }: Props & { snapshot: Snapshot; settings: Settings }) {
  const [status, setStatus] = useState<PanelStatus>()
  const [statusFailed, setStatusFailed] = useState(false)
  const [key, setKey] = useState<KeyInfo | null>()
  const [refresh, setRefresh] = useState(0)
  const [busy, setBusy] = useState<Operation>()
  const [error, setError] = useState<Key>()
  const [notice, setNotice] = useState<Key>()
  const [draft, setDraft] = useState<Draft>()
  const password = useRef<HTMLInputElement>(null)
  const [keyDraft, setKeyDraft] = useState<'empty' | 'invalid' | 'valid'>('empty')
  const { enabled } = settings
  const savedRelay = relayBase(settings.relay)
  const fields = draft ?? { relay: savedRelay ? settings.relay : '', hostName: settings.hostName, revision: snapshot.revision }
  const relay = relayBase(fields.relay.trim())
  const changedRelay = savedRelay !== relay
  const dirty = !!draft || keyDraft !== 'empty'
  const conflict = dirty && fields.revision !== snapshot.revision
  const configured = !!savedRelay && key?.configured === true
  const locked = !!busy || !snapshot.writable
  const requiresKey = changedRelay || !key?.configured
  const canSave = !!relay && !!key && !locked && !conflict && dirty &&
    (keyDraft === 'valid' ? key.writable : keyDraft === 'empty' && !requiresKey)

  useEffect(() => {
    let live = true
    void keyInfo(credentials).then(info => { if (live) setKey(info) }, () => { if (live) setKey(null) })
    return () => { live = false }
  }, [credentials, refresh])

  // The Host only publishes snapshots. Allow one read at a time and retire it on mutation or unmount.
  useEffect(() => {
    if (!enabled) { setStatus(undefined); setStatusFailed(false); return }
    if (busy) return
    let live = true
    let timer: number | undefined
    const poll = async () => {
      try {
        const next = await unwrap(service.status())
        if (live) { setStatus(next); setStatusFailed(false) }
      } catch {
        if (live) { setStatus(undefined); setStatusFailed(true) }
      }
      if (live) timer = window.setTimeout(poll, 1000)
    }
    void poll()
    return () => { live = false; window.clearTimeout(timer) }
  }, [enabled, busy, service])

  const clearPassword = () => {
    if (password.current) password.current.value = ''
    setKeyDraft('empty')
  }
  const reset = () => { clearPassword(); setDraft(undefined); setError(undefined); setNotice(undefined) }
  const edit = (change: Partial<Draft>) => {
    setNotice(undefined)
    setError(undefined)
    setDraft({ ...fields, ...change })
  }
  const run = (operation: Operation, failure: Key, action: () => Promise<void>) => {
    if (busy) return
    setBusy(operation)
    setError(undefined)
    setNotice(undefined)
    void action().catch(() => setError(failure)).finally(() => setBusy(undefined))
  }
  const save = () => {
    if (!canSave || !relay || enabled) return
    const accessKey = password.current?.value ?? ''
    if ((accessKey || requiresKey) && (!key?.writable || !KEY_PATTERN.test(accessKey))) return setError('keyHint')
    clearPassword()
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
      setDraft(undefined)
      setNotice('saved')
    })
  }
  const toggle = () => run('switch', 'saveFailed', async () => {
    if (!await form.mutate([{ op: 'set', path: ['enabled'], value: !enabled }], snapshot.revision)) return setError('saveFailed')
    setStatus(undefined)
    setStatusFailed(false)
    reset()
  })
  const test = () => run('test', 'testFailed', async () => {
    const message = testMessage(await unwrap(service.test()))
    if (message === 'unconfigured') setKey(info => info && { ...info, configured: false })
    if (message === 'testAdmitted' || message === 'linkConnecting') setNotice(message)
    else setError(message)
  })
  const act = (action: () => Result) => run('device', 'actionFailed', async () => {
    setStatus(await unwrap(action()))
    setStatusFailed(false)
  })
  const running = enabled && status?.state === 'on' ? status : undefined
  const summary: Key = !enabled ? configured && !dirty ? 'disabled' : 'setup'
    : statusFailed ? 'statusFailed' : running ? linkMessage(running.link)
      : status?.state === 'failed' ? 'failed' : status?.state === 'off' ? 'unconfigured' : 'linkConnecting'
  const retry = enabled && (status?.state === 'failed' || (running && ['offline', 'refused', 'replaced'].includes(running.link.state)))
  return (
    <>
      <section className="card" aria-label={t('enabled')}>
        <div className="row">
          <div className="grow">
            {t('enabled')}
            <p role="status" className={summary === 'linkOnline' ? 'notice' : undefined}>{t(summary)}</p>
          </div>
          {retry && <button type="button" disabled={!!busy} onClick={() => act(() => service.retry())}>{t('retry')}</button>}
          <button type="button" role="switch" aria-checked={enabled} aria-label={t('enabled')}
            disabled={locked || (!enabled && (dirty || !configured))} onClick={toggle} />
        </div>
        <div className="stack">
          {enabled ? <div><bdi>{savedRelay}</bdi>{settings.hostName && <> · <bdi>{settings.hostName}</bdi></>}<p>{t('editHint')}</p></div>
            : <>
              <label className="field">{t('relay')}
                <input type="url" autoComplete="off" spellCheck={false} placeholder={t('relayExample')}
                  disabled={locked} value={fields.relay} aria-invalid={!!fields.relay && !relay}
                  onChange={event => { clearPassword(); edit({ relay: event.currentTarget.value }) }} />
                <span>{t(fields.relay && !relay ? 'invalidRelay' : 'relayHint')}</span>
              </label>
              <label className="field">{t('accessKey')}
                <input type="password" autoComplete="new-password" spellCheck={false} ref={password}
                  disabled={locked || !key?.writable} aria-invalid={keyDraft === 'invalid'}
                  onChange={event => {
                    const value = event.currentTarget.value
                    setKeyDraft(!value ? 'empty' : KEY_PATTERN.test(value) ? 'valid' : 'invalid')
                    edit({})
                  }} />
                <span>{t(key && !key.writable ? 'keyReadOnly' : keyDraft !== 'empty' ? 'keyHint'
                  : changedRelay && key?.configured ? 'keyChanged' : key?.configured ? 'keySet' : 'keyHint')}</span>
              </label>
              <label className="field">{t('hostName')}
                <input type="text" autoComplete="off" maxLength={64} placeholder={t('hostPlaceholder')}
                  disabled={locked} value={fields.hostName} onChange={event => edit({ hostName: event.currentTarget.value })} />
              </label>
            </>}
          {!snapshot.writable && <p>{t('readOnly')}</p>}
          {key === null && <div className="actions">
            <p role="alert">{t('keyUnavailable')}</p>
            <button type="button" onClick={() => { setKey(undefined); setRefresh(value => value + 1) }}>{t('retry')}</button>
          </div>}
          {!busy && conflict && error !== 'changed' && <p role="alert">{t('changed')}</p>}
          {relay?.startsWith('http:') && <p>{t('loopback')}</p>}
          <div className="actions">
            {!enabled && <button type="button" className="primary" disabled={!canSave} onClick={save}>{t(busy === 'save' ? 'saving' : 'save')}</button>}
            <button type="button" disabled={!!busy || dirty || !configured} onClick={test}>{t(busy === 'test' ? 'testing' : 'test')}</button>
            {dirty && <button type="button" disabled={!!busy} onClick={reset}>{t('cancel')}</button>}
          </div>
          {busy === 'test' && <progress aria-label={t('testing')} />}
          {notice && <p role="status" className="notice">{t(notice)}</p>}
          {error && error !== 'actionFailed' && <p role="alert">{t(error)}</p>}
        </div>
      </section>
      {error === 'actionFailed' && <p role="alert">{t(error)}</p>}
      <Devices key={running?.hostId} status={running} service={service} act={act} busy={!!busy} t={t} />
    </>
  )
}

function SectionIcon({ owner: { size } }: { owner: { size: number } }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" aria-hidden="true">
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
  const section = ctx.inject(['remote.cleanRemoteDevices'], surface => {
    const form = surface.configForms.get(ENTRY)
    const { cleanRemoteDevices: service, credentials } = surface.remote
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
