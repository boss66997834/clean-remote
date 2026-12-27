import { useRef, useState, type ReactNode } from 'react'
import type { UpdateCheck } from '../host/updates.ts'
import type { Service, Translate } from './index.tsx'
import type { Key } from './locale.ts'
import { relayExample, relayGuides, setupLinks } from './setup.ts'

const problems = { network: 'updateNetwork', timeout: 'updateTimeout', rate: 'updateRate', invalid: 'updateInvalid', local: 'updateLocal' } as const
const outcomes = { current: 'updateCurrent', ahead: 'updateAhead', available: 'updateAvailable' } as const

function PublicLink({ href, children }: { href: string; children: ReactNode }) {
  return <a className="release" href={href} target="_blank" rel="noopener noreferrer">{children}</a>
}

function SetupAssistant({ t, result, busy, failure, check }: {
  t: Translate; result?: UpdateCheck; busy: boolean; failure?: Key; check(): void
}) {
  const links = relayGuides(result)
  return <details>
    <summary>{t('setupAssistant')}</summary>
    <div className="card">
      <div className="stack">
        <strong>{t('setupServer')}</strong>
        <p>{t('setupPackages')}</p>
        <div className="actions">
          <PublicLink href={t('locale') === 'zh-CN' ? setupLinks.nodeZh : setupLinks.node}>{t('setupNode')}</PublicLink>
          <PublicLink href={setupLinks.tar}>{t('setupTar')}</PublicLink>
        </div>
        <p>{t('setupProxy')}</p>
        <div className="actions">
          <PublicLink href={setupLinks.nginx}>{t('setupNginx')}</PublicLink>
          <PublicLink href={setupLinks.websocket}>{t('setupWebSocket')}</PublicLink>
        </div>
        <div className="actions">
          {links ? <>
            <PublicLink href={links.page}>{t('setupRelease', { version: links.version })}</PublicLink>
            <PublicLink href={links.signatures}>{t('setupVerify')}</PublicLink>
            <PublicLink href={links.guide}>{t('setupGuide')}</PublicLink>
          </> : <button type="button" disabled={busy} onClick={check}>{t(busy ? 'updateBusy' : 'setupFind')}</button>}
        </div>
        {busy && <progress aria-label={t('setupFind')} />}
        {failure && <p role="alert">{t(failure)} {t('setupOffline')}</p>}
      </div>
      <div className="stack">
        <strong>{t('setupAddress')}</strong>
        <p>{t('setupUrl')}</p>
        <code dir="ltr">{relayExample}</code>
        <p>{t('setupConnect')}</p>
      </div>
    </div>
  </details>
}

/** Both desktop entry points use the same explicit check. Opening a panel sends no requests. */
export function UpdateCard({ service, t, heading }: { service: Pick<Service, 'checkUpdate'>; t: Translate; heading?: ReactNode }) {
  const [result, setResult] = useState<UpdateCheck | { state: 'error'; reason: 'local' }>()
  const [busy, setBusy] = useState(false)
  const [forSetup, setForSetup] = useState(false)
  const [copied, setCopied] = useState<'ok' | 'failed'>()
  const inFlight = useRef(false)
  const check = async (setup: boolean) => {
    if (inFlight.current) return
    inFlight.current = true
    setForSetup(setup)
    setBusy(true)
    setResult(undefined)
    setCopied(undefined)
    try {
      const response = await service.checkUpdate()
      if (!response.ok) throw new Error('Request failed')
      setResult(response.value)
    } catch { setResult({ state: 'error', reason: 'local' }) }
    finally { setBusy(false); inFlight.current = false }
  }
  const release = result && result.state !== 'error' ? result : undefined
  const failure = result?.state === 'error' ? problems[result.reason] : undefined
  const copy = async () => {
    if (release?.state !== 'available' || !release.compatible) return
    try { await navigator.clipboard.writeText(release.download); setCopied('ok') }
    catch { setCopied('failed') }
  }
  return <section className={heading ? 'stack' : 'card'} aria-label={t('version')}>
    <div className="row">
      <div className="grow">
        {heading ? <div className="actions">{heading}<p>v{__CLEAN_REMOTE_VERSION__}</p></div>
          : <strong>{t('version')} {__CLEAN_REMOTE_VERSION__}</strong>}
        {!forSetup && (busy || release || !heading) && <p role="status">{busy ? t('updateBusy') : release ? t(outcomes[release.state], { version: release.latest }) : t('updateSource')}</p>}
        {busy && !forSetup && <progress aria-label={t('updateBusy')} />}
      </div>
      <button type="button" disabled={busy} title={t('updateSource')} onClick={() => check(false)}>{t(busy && !forSetup ? 'updateBusy' : 'checkUpdate')}</button>
    </div>
    {!forSetup && failure && <p role="alert">{t(failure)}</p>}
    {!forSetup && release && <div className="stack">
      <div className="actions">
        <p className="grow">{t(release.compatible === null ? 'updateUnknown' : release.compatible ? 'updateCompatible' : 'updateIncompatible', { range: release.requirement })}</p>
        <PublicLink href={release.page}>{t('updateNotes')}</PublicLink>
        {release.state === 'available' && release.compatible && <button type="button" className="primary" onClick={copy}>{t('copyUpdate')}</button>}
      </div>
      {release.state === 'available' && release.compatible && <p role="status">{t(copied === 'ok' ? 'updateCopied' : copied === 'failed' ? 'updateCopyFailed' : 'updateManual')}</p>}
    </div>}
    {heading && <SetupAssistant t={t} result={release} busy={busy} failure={forSetup ? failure : undefined} check={() => check(true)} />}
  </section>
}
