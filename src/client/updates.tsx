import { useRef, useState, type ReactNode } from 'react'
import type { UpdateCheck } from '../host/updates.ts'
import type { Service, Translate } from './index.tsx'

const problems = { network: 'updateNetwork', timeout: 'updateTimeout', rate: 'updateRate', invalid: 'updateInvalid', local: 'updateLocal' } as const
const outcomes = { current: 'updateCurrent', ahead: 'updateAhead', available: 'updateAvailable' } as const

/** Both desktop entry points use the same explicit check. Opening a panel sends no requests. */
export function UpdateCard({ service, t, heading }: { service: Pick<Service, 'checkUpdate'>; t: Translate; heading?: ReactNode }) {
  const [result, setResult] = useState<UpdateCheck | { state: 'error'; reason: 'local' }>()
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState<'ok' | 'failed'>()
  const inFlight = useRef(false)
  const check = async () => {
    if (inFlight.current) return
    inFlight.current = true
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
        {(busy || release || !heading) && <p role="status">{busy ? t('updateBusy') : release ? t(outcomes[release.state], { version: release.latest }) : t('updateSource')}</p>}
        {busy && <progress aria-label={t('updateBusy')} />}
      </div>
      <button type="button" disabled={busy} title={t('updateSource')} onClick={check}>{t(busy ? 'updateBusy' : 'checkUpdate')}</button>
    </div>
    {result?.state === 'error' && <p role="alert">{t(problems[result.reason])}</p>}
    {release && <div className="stack">
      <div className="actions">
        <p className="grow">{t(release.compatible === null ? 'updateUnknown' : release.compatible ? 'updateCompatible' : 'updateIncompatible', { range: release.requirement })}</p>
        <a className="release" href={release.page} target="_blank" rel="noopener noreferrer">{t('updateNotes')}</a>
        {release.state === 'available' && release.compatible && <button type="button" className="primary" onClick={copy}>{t('copyUpdate')}</button>}
      </div>
      {release.state === 'available' && release.compatible && <p role="status">{t(copied === 'ok' ? 'updateCopied' : copied === 'failed' ? 'updateCopyFailed' : 'updateManual')}</p>}
    </div>}
  </section>
}
