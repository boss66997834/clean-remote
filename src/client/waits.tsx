import { useEffect, useState } from 'react'
import type { RelayTest, CheckProgress } from '../plugin.ts'
import { Close } from '../protocol/close-codes.ts'
import { DEFAULT_TIMING, MAX_WAIT, MIN_TIMEOUT, type Timing } from '../protocol/timing.ts'
import { invalidWait, waitFields, type WaitFields } from './drafts.ts'
import type { Key } from './locale.ts'
import type { Translate } from './index.tsx'

interface Props {
  saved: Timing; revision?: number; disabled: boolean; saving: boolean; t: Translate
  save(values: Timing, revision?: number): Promise<boolean>
}

/** Separate draft: tuning waits does not require disconnecting or re-entering a key. */
export function WaitSettings({ saved, revision, disabled, saving, save, t }: Props) {
  const [draft, setDraft] = useState<{ values: WaitFields; revision?: number }>()
  const [message, setMessage] = useState<'waitSaved' | 'saveFailed'>()
  const fields = draft?.values ?? waitFields(saved)
  const { auto } = fields
  const changed = draft !== undefined && draft.revision !== revision
  const edit = (part: Partial<WaitFields>) => {
    setMessage(undefined)
    setDraft({ values: { ...fields, ...part }, revision: draft ? draft.revision : revision })
  }
  const invalid = (key: keyof Timing) => invalidWait(fields, key)
  const bad = invalid('relayTimeoutSec') || invalid('authTimeoutSec') || invalid('retrySec')
  const apply = async () => {
    if (!draft || bad || changed || disabled) return
    const ok = await save({ relayTimeoutSec: Number(fields.relayTimeoutSec), authTimeoutSec: Number(fields.authTimeoutSec),
      retrySec: auto ? 0 : Number(fields.retrySec) }, draft.revision)
    if (ok) setDraft(undefined)
    setMessage(ok ? 'waitSaved' : 'saveFailed')
  }
  const seconds = (key: keyof Timing, label: Key) => (
    <div className="wait-input">
      <input type="number" inputMode="numeric" min={key === 'retrySec' ? 1 : MIN_TIMEOUT} max={MAX_WAIT} step={1}
        aria-label={t(label)} aria-invalid={invalid(key)} disabled={disabled} value={fields[key]}
        onChange={event => edit({ [key]: event.currentTarget.value })} />
      <span>{t('seconds')}</span>
    </div>
  )
  return <section aria-label={t('waitTitle')}>
    <h3>{t('waitTitle')}</h3>
    <div className="card waits">
      <div className="row">
        <div className="grow">{t('relayWait')}<p>{t('relayWaitHint')}</p></div>
        {seconds('relayTimeoutSec', 'relayWait')}
      </div>
      <div className="row">
        <div className="grow">{t('authWait')}<p>{t('authWaitHint')}</p></div>
        {seconds('authTimeoutSec', 'authWait')}
      </div>
      <div className="row">
        <div className="grow">{t('retryWait')}<p>{t(auto ? 'autoHint' : 'fixedHint')}</p></div>
        <div className="actions">
          <div role="group" className="actions" aria-label={t('retryWait')}>
            <button type="button" disabled={disabled} aria-pressed={auto} onClick={() => edit({ auto: true })}>{t('auto')}</button>
            <button type="button" disabled={disabled} aria-pressed={!auto} onClick={() => edit({ auto: false })}>{t('fixed')}</button>
          </div>
          {!auto && seconds('retrySec', 'retryWait')}
        </div>
      </div>
      <div className="stack">
        <div className="actions">
          <button type="button" disabled={disabled} onClick={() => edit({ relayTimeoutSec: '30', authTimeoutSec: '60' })}>{t('slowPreset')}</button>
          <button type="button" disabled={disabled} onClick={() => edit(waitFields(DEFAULT_TIMING))}>{t('restore')}</button>
        </div>
        <p>{t('waitHint')}</p>
        {bad && <p role="alert">{t('waitRange')}</p>}
        {changed && !saving && <p role="alert">{t('changed')}</p>}
        {draft && <div className="actions">
          <button type="button" disabled={disabled || changed || bad} className="primary" onClick={() => void apply()}>{t(saving ? 'saving' : 'saveWait')}</button>
          <button type="button" disabled={saving} onClick={() => { setDraft(undefined); setMessage(undefined) }}>{t('cancel')}</button>
        </div>}
        {message && <p role={message === 'waitSaved' ? 'status' : 'alert'}>{t(message)}</p>}
      </div>
    </div>
  </section>
}

/** A deadline comes from the Host. Never start a pretend countdown on render. */
export function Countdown({ deadline, label, t }: { deadline: number; label: Key; t: Translate }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    let timer: number | undefined
    const tick = () => {
      const time = Date.now()
      setNow(time)
      if (deadline > time) timer = window.setTimeout(tick, Math.min(1000, deadline - time))
    }
    tick()
    return () => window.clearTimeout(timer)
  }, [deadline])
  return <span role="timer">{t(label, { seconds: String(Math.max(0, Math.ceil((deadline - now) / 1000))) })}</span>
}

export function Checks({ result, progress, t }: { result?: RelayTest; progress?: CheckProgress; t: Translate }) {
  const link = result?.state === 'reached' ? result.link : undefined
  const http = progress?.stage === 'socket' || !!link
  const failure: Key = result?.state === 'unreachable' && result.reason === 'timeout' ? 'timedOut'
    : result?.state === 'unreachable' && result.reason === 'http' ? 'badHealth' : 'testUnreachable'
  const auth: Key = link?.state === 'online' ? 'admitted'
    : link?.state === 'refused' ? (link.code === Close.upgradeRequired ? 'linkUpgrade' : 'linkRefused')
      : link?.state === 'offline' ? (link.reason === 'registration timed out' ? 'timedOut' : 'testNoConnection')
        : link?.state === 'replaced' ? 'linkReplaced' : link?.state === 'connecting' ? 'linkConnecting'
          : link?.state === 'stopped' ? 'testFailed' : 'skipped'
  return <div className="checks" role="status">
    <p><strong>{t('healthStep')}</strong> {progress?.stage === 'http' ? <Countdown deadline={progress.deadline} label="checking" t={t} />
      : http ? <span className="notice">{t('reachable')}</span> : result?.state === 'unreachable' ? t(failure) : t('skipped')}</p>
    <p><strong>{t('registerStep')}</strong> {progress?.stage === 'socket' ? <Countdown deadline={progress.deadline} label="checking" t={t} />
      : <span className={link?.state === 'online' ? 'notice' : undefined}>{t(auth)}</span>}</p>
  </div>
}
