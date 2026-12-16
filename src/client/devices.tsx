import { useMemo, useState } from 'react'
import { encode } from 'uqr'
import type { PanelStatus } from '../plugin.ts'
import type { Result, Service, Translate } from './index.tsx'
import type { Key } from './locale.ts'

type Running = Extract<PanelStatus, { state: 'on' }>
interface Props {
  status?: PanelStatus
  enabled: boolean
  service: Service
  confirmEnable?: () => void
  cancelEnable(): void
  act(action: () => Result, success?: Key): void
  busy: boolean
  t: Translate
}

function time(value: string | number, t: Translate): string {
  return new Date(value).toLocaleString(t('locale'), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

/** Keep the invitation local. The QR artwork needs a white quiet zone in both themes. */
function QrCode({ text, label }: { text: string; label: string }) {
  const image = useMemo(() => {
    try {
      const { size, data } = encode(text, { ecc: 'M', border: 4 })
      const path = data.flatMap((row, y) => row.flatMap((dark, x) => dark ? [`M${x} ${y}h1v1h-1z`] : [])).join('')
      return { size, path }
    } catch {
      // Very long relay paths may exceed QR capacity. Copying the link still works.
      return undefined
    }
  }, [text])
  if (!image) return null
  return (
    <svg viewBox={`0 0 ${image.size} ${image.size}`} width={196} height={196} shapeRendering="crispEdges" role="img" aria-label={label}>
      <rect width={image.size} height={image.size} fill="white" />
      <path d={image.path} fill="black" />
    </svg>
  )
}

function Invitation({ invite, cancel, busy, t }: {
  invite: NonNullable<Running['invite']>; cancel(): void; busy: boolean; t: Translate
}) {
  const [copyState, setCopyState] = useState<'copy' | 'copied' | 'copyFailed'>('copy')
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(invite.link)
      setCopyState('copied')
    } catch { setCopyState('copyFailed') }
  }
  return (
    <div className="row">
      <QrCode text={invite.link} label={t('qr')} />
      <div className="stack grow">
        <p>{t('inviteHint', { time: time(invite.expiresAt, t) })}</p>
        <div className="actions">
          <button type="button" disabled={busy} onClick={() => void copy()}>{t(copyState === 'copied' ? 'copied' : 'copy')}</button>
          <button type="button" disabled={busy} onClick={cancel}>{t('cancelInvite')}</button>
        </div>
        {copyState === 'copyFailed' && <label className="field">
          <span role="alert">{t('copyFailed')}</span>
          <input readOnly value={invite.link} onFocus={event => event.currentTarget.select()} />
        </label>}
      </div>
    </div>
  )
}

export function Devices({ status, enabled, service, act, busy, t, confirmEnable, cancelEnable }: Props) {
  const [revoking, setRevoking] = useState<string>()
  const running = enabled && status?.state === 'on' ? status : undefined
  const online = running?.link.state === 'online'
  const invite = running?.invite
  const hostId = status?.hostId
  const paused = status?.state === 'paused'
  const pendingRemoval = paused ? status.pendingRemoval : undefined
  const confirming = !pendingRemoval && status?.devices?.some(device => device.key === revoking)
  return (
    <>
      {!paused && <section aria-label={t('pairing')}>
        <h3>{t('pairing')}</h3>
        <div className="card">
          {running?.pending.map(device => (
            <div key={device.key} className="stack" role="status">
              <div>
                <strong><bdi>{t('pending', { name: device.name || t('unnamed') })}</bdi></strong>
                <p>{t('pendingHint')}</p>
              </div>
              <div className="row">
                <bdi dir="ltr" className="code">{device.code.slice(0, 3)} {device.code.slice(3)}</bdi>
                <div className="actions">
                  <button type="button" disabled={busy} onClick={() => act(() => service.decide(device.key, false))}>{t('decline')}</button>
                  <button type="button" className="primary" disabled={busy || !/^\d{6}$/.test(device.code)}
                    onClick={() => act(() => service.decide(device.key, true))}>{t('approve')}</button>
                </div>
              </div>
            </div>
          ))}
          {invite ? <Invitation key={invite.expiresAt} invite={invite} busy={busy} t={t} cancel={() => act(() => service.cancelInvite())} />
            : !running?.pending.length && <div className="row">
              <p className="grow">{t(online ? 'addDeviceHint' : 'addDeviceOffline')}</p>
              <button type="button" disabled={!online || busy} className={online ? 'primary' : undefined}
                onClick={() => act(() => service.createInvite())}>{t('addDevice')}</button>
            </div>}
        </div>
      </section>}
      {hostId && status?.devices && <section aria-label={t('devices')}>
        <h3>{t('devices')}</h3>
        <div className="card">
          {paused ? <p role="alert">{t(pendingRemoval ? 'removeFailed' : 'reviewDevices')}</p>
            : !running && <p>{t('offlineDevices')}</p>}
          {!pendingRemoval && !status.devices.length && <p>{t('noDevices')}</p>}
          {status.devices.map(device => (
            <div key={device.key} className="row">
              <div className="grow">
                <bdi>{device.name || t('unnamed')}</bdi>
                {device.connections > 0 && <span className="notice"> · {t('deviceOnline')}</span>}
                <p>{t('pairedAt', { time: time(device.pairedAt, t) })}
                  {device.lastSeen && ` · ${t('lastSeen', { time: time(device.lastSeen, t) })}`}</p>
                {pendingRemoval === device.key && <p role="status">{t('removalPending')}</p>}
                {confirming && revoking === device.key && <p role="status">{t('revokeHint')}</p>}
              </div>
              {!pendingRemoval && (revoking === device.key ? <div className="actions">
                <button type="button" disabled={busy} onClick={() => setRevoking(undefined)}>{t('cancel')}</button>
                <button type="button" className="danger" disabled={busy} onClick={() => {
                  setRevoking(undefined)
                  act(() => service.revoke(device.key, hostId), 'revoked')
                }}>{t('confirmRevoke')}</button>
              </div> : <button type="button" className="danger" disabled={busy} onClick={() => setRevoking(device.key)}>{t('revoke')}</button>)}
            </div>
          ))}
          {paused && !enabled && <div className="actions">
            <button type="button" className="primary" disabled={busy || confirming}
              onClick={() => act(() => service.recover(hostId), 'recovered')}>{t(pendingRemoval ? 'retryRemoval' : 'confirmReview')}</button>
          </div>}
          {confirmEnable && <div className="actions">
            <button type="button" onClick={cancelEnable}>{t('cancel')}</button>
            <button type="button" className="primary" disabled={busy || confirming} onClick={confirmEnable}>{t('enableReviewed')}</button>
          </div>}
        </div>
      </section>}
    </>
  )
}
