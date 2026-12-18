import { MAX_ACCESS_BYTES, parseAccessFile, type AccessSettings } from '../protocol/access.ts'
import { MIN_TIMEOUT, validSeconds, type Timing } from '../protocol/timing.ts'

// Public sample only. Do not serialize the form, the user's import or a stored credential.
export const ACCESS_EXAMPLE = JSON.stringify({
  format: 'clean-remote/v1', relay: 'https://<your-domain>/remote/', accessKey: '<your-relay-key>',
}, null, 2) + '\n'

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
