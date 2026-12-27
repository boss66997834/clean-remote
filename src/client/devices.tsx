import { useMemo, useState } from 'react'
import { encode } from 'uqr'
import type { PanelStatus } from '../plugin.ts'
import { hostPath } from '../web/bridge.ts'
import { pauseAction } from './drafts.ts'
import type { Result, Service, Translate } from './index.tsx'
import type { Key } from './locale.ts'

type Running = Extract<PanelStatus, { state: 'on' }>
interface Props {
  status?: PanelStatus
  relay?: string
  enabled: boolean
  service: Service
  confirmEnable?: () => void
  cancelEnable(): void
  act(action: () => Result, success?: Key, failure?: Key): void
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

function Reconnect({ address, t }: { address: string; t: Translate }) {
  const [copied, setCopied] = useState<boolean>()
  const copy = async () => {
    try { await navigator.clipboard.writeText(address); setCopied(true) }
    catch { setCopied(false) }
  }
  return <div className="row">
    <QrCode text={address} label={t('returnQr')} />
    <div className="stack grow">
      <p>{t('returnHint')}</p>
      <button type="button" onClick={copy}>{t(copied ? 'returnCopied' : 'copyReturn')}</button>
      {copied === false && <input aria-label={t('copyReturn')} readOnly value={address} onFocus={event => event.currentTarget.select()} />}
    </div>
  </div>
}

export function Devices({ status, relay, enabled, service, act, busy, t, confirmEnable, cancelEnable }: Props) {
  const [revoking, setRevoking] = useState<string>()
  const [showReturn, setShowReturn] = useState(false)
  const running = enabled && status?.state === 'on' ? status : undefined
  const online = running?.link.state === 'online'
  const invite = running?.invite
  const hostId = status?.hostId
  // This URL is only a locator. It contains no invitation, key or query string.
  const reconnect = running?.devices.length && relay ? relay + hostPath(running.hostId) : undefined
  const paused = status?.state === 'paused'
  const action = paused ? pauseAction(status, enabled) : undefined
  if (action?.kind === 'recheck') return null
  const pendingRemoval = paused ? status.pendingRemoval : undefined
  const removal = paused && (status.reason === 'removal' || !!pendingRemoval)
  const confirming = !removal && status?.devices?.some(device => device.key === revoking)
  return (
    <>
      {enabled && !paused && <section aria-label={t('pairing')}>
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
                  <button type="button" disabled={busy} aria-label={`${t('decline')} · ${device.name || t('unnamed')} · ${device.code}`}
                    onClick={() => act(() => service.decide(device.key, false))}>{t('decline')}</button>
                  <button type="button" className="primary" disabled={busy || !/^\d{6}$/.test(device.code)}
                    aria-label={`${t('approve')} · ${device.name || t('unnamed')} · ${device.code}`}
                    onClick={() => act(() => service.decide(device.key, true))}>{t('approve')}</button>
                </div>
              </div>
            </div>
          ))}
          {invite ? <Invitation key={invite.expiresAt} invite={invite} busy={busy} t={t} cancel={() => act(() => service.cancelInvite())} />
            : !running?.pending.length && <>
              <div className="row">
                {online && reconnect ? <button type="button" className="primary" aria-expanded={showReturn}
                  onClick={() => setShowReturn(value => !value)}>{t(showReturn ? 'hideCode' : 'returnCode')}</button>
                  : <p className="grow">{t(online ? 'addDeviceHint' : 'addDeviceOffline')}</p>}
                <button type="button" disabled={!online || busy} className={online && !reconnect ? 'primary' : undefined}
                  onClick={() => { setShowReturn(false); act(() => service.createInvite()) }}>{t('addDevice')}</button>
              </div>
              {online && reconnect && showReturn && <Reconnect key={reconnect} address={reconnect} t={t} />}
            </>}
        </div>
      </section>}
      {hostId && status?.devices && (paused || status.devices.length > 0) && <section aria-label={t('devices')}>
        <h3>{t('devices')}</h3>
        <div className="card">
          {action ? <p role="alert">{action.kind === 'turnOffFirst' && <>{t('turnOffFirst')} </>}
            {t(removal ? 'removalHint' : 'reviewDevices')}{!enabled && <> {t('keepOff')}</>}</p>
            : !running && <p>{t('offlineDevices')}</p>}
          {!removal && !status.devices.length && <p>{t('noDevices')}</p>}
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
              {!removal && (revoking === device.key ? <div className="actions">
                <button type="button" disabled={busy} onClick={() => setRevoking(undefined)}>{t('cancel')}</button>
                <button type="button" className="danger" disabled={busy}
                  aria-label={`${t('confirmRevoke')} · ${device.name || t('unnamed')} · ${time(device.pairedAt, t)}`} onClick={() => {
                  setRevoking(undefined)
                  act(() => service.revoke(device.key, hostId), 'revoked')
                }}>{t('confirmRevoke')}</button>
              </div> : <button type="button" className="danger" disabled={busy}
                aria-label={`${t('revoke')} · ${device.name || t('unnamed')} · ${time(device.pairedAt, t)}`}
                onClick={() => setRevoking(device.key)}>{t('revoke')}</button>)}
            </div>
          ))}
          {action && action.kind !== 'turnOffFirst' && <div className="actions">
            <button type="button" className="primary" disabled={busy || confirming}
              onClick={() => action.kind === 'confirmResume'
                ? act(() => service.resume(hostId, action.reviewToken), undefined, 'resumeFailed')
                : action.kind === 'retryRemoval' ? act(() => service.recover(hostId), 'revoked', 'retryRemovalFailed')
                : act(() => service.recover(hostId), 'recovered', 'recoveryFailed')}>{t(action.kind)}</button>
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
