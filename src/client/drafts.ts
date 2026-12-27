import type { PanelStatus } from '../plugin.ts'
import { MAX_ACCESS_BYTES, parseAccessFile, type AccessSettings } from '../protocol/access.ts'
import { MIN_TIMEOUT, validSeconds, type Timing } from '../protocol/timing.ts'

export type KeyDraft = 'empty' | 'invalid' | 'valid' | 'imported' | 'generated' | 'reenter'

// Losing a proposed replacement is not permission to silently reuse a saved key.
export function canSaveKey(draft: KeyDraft, requiresKey: boolean, writable: boolean) {
  if (draft === 'empty') return !requiresKey
  return writable && draft !== 'invalid' && draft !== 'reenter'
}

/** Called only after a file is actually picked. A failed second selection must
 * never leave a previous key available for confirmation. */
export async function readAccessDraft(file: Pick<File, 'size' | 'text'>, clear: () => void): Promise<AccessSettings | undefined> {
  clear()
  if (!file.size || file.size > MAX_ACCESS_BYTES) return undefined
  return parseAccessFile(await file.text())
}

export type WaitFields = Record<keyof Timing, string> & { auto: boolean }

export function waitFields(value: Timing): WaitFields {
  return {
    relayTimeoutSec: String(value.relayTimeoutSec), authTimeoutSec: String(value.authTimeoutSec),
    auto: value.retrySec === 0, retrySec: String(value.retrySec || 10),
  }
}

export function invalidWait(fields: WaitFields, key: keyof Timing): boolean {
  if (key === 'retrySec' && fields.auto) return false
  return !/^\d{1,3}$/.test(fields[key]) || !validSeconds(Number(fields[key]), key === 'retrySec' ? 1 : MIN_TIMEOUT)
}

export type Operation = 'save' | 'test' | 'switch' | 'device' | 'import' | 'waits'
export function canStart(busy: Operation | undefined, next: Operation, enabled: boolean): boolean {
  return !busy || (busy === 'test' && (next === 'device' || (enabled && next === 'switch')))
}

type Pause = Pick<Extract<PanelStatus, { state: 'paused' }>, 'reason' | 'pendingRemoval' | 'reviewToken'>

// A missing reply is not confirmation. Keep the warning, but never keep an
// old invite, pending pairing or review action on a failed poll.
export function retainRemoval(previous?: PanelStatus) {
  return previous?.state === 'paused' && previous.reason === 'removal' ? previous : undefined
}

export function pauseAction({ reason, pendingRemoval, reviewToken }: Pause, enabled: boolean) {
  if (reason === 'busy') return { kind: 'recheck' } as const
  if (reason === 'removal' || pendingRemoval) return { kind: enabled ? 'turnOffFirst' : 'retryRemoval' } as const
  if (reason === 'review' || reason === 'changed') {
    if (!enabled) return { kind: 'confirmReview' } as const
    if (reviewToken) return { kind: 'confirmResume', reviewToken } as const
  }
  return { kind: 'turnOffFirst' } as const
}

export function deviceListVersion(status: PanelStatus) {
  if (!status.hostId || !status.devices?.length) return
  return JSON.stringify([status.hostId, ...status.devices.map(d => [d.key, d.name, d.pairedAt, d.lastSeen])])
}

// Only an explicit offline review covers the next switch-on. Retrying a removal never does.
export function reviewedList(before: PanelStatus | undefined, after: PanelStatus) {
  if (before?.state !== 'paused' || pauseAction(before, false).kind !== 'confirmReview' || after.state !== 'off') return
  const list = deviceListVersion(before)
  return list === deviceListVersion(after) ? list : undefined
}
