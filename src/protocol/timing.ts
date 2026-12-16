/** User preferences are in whole seconds. They never extend an invitation or an approval. */
export interface DeviceTiming { readonly authTimeoutSec: number; readonly retrySec: number }
export interface Timing extends DeviceTiming { readonly relayTimeoutSec: number }
export const DEFAULT_TIMING: Timing = Object.freeze({ relayTimeoutSec: 10, authTimeoutSec: 20, retrySec: 0 })
export const MIN_TIMEOUT = 3
export const MAX_WAIT = 120

export function validSeconds(value: unknown, min: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= MAX_WAIT
}

/** Validate the fragment, a saved browser preference or an authenticated Host reply. */
export function deviceTiming(input?: unknown): DeviceTiming {
  const value = input && typeof input === 'object' ? input as Partial<DeviceTiming> : {}
  return {
    authTimeoutSec: validSeconds(value.authTimeoutSec, MIN_TIMEOUT) ? value.authTimeoutSec : DEFAULT_TIMING.authTimeoutSec,
    retrySec: validSeconds(value.retrySec, 0) ? value.retrySec : DEFAULT_TIMING.retrySec,
  }
}

export function timing(input: Partial<Timing>): Timing {
  return {
    relayTimeoutSec: validSeconds(input.relayTimeoutSec, MIN_TIMEOUT) ? input.relayTimeoutSec : DEFAULT_TIMING.relayTimeoutSec,
    ...deviceTiming(input),
  }
}
