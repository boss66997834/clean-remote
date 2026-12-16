/** Scoped to this section: Settings and the Plugins page can both render it. */
export const styles = `
.ff-selfhost {
  display: flex; flex-direction: column; min-width: 0; gap: 20px; padding: 8px 0;
  color: var(--dsw-alias-label-primary); font-size: 14px; line-height: 22px; overflow-wrap: anywhere;
}
.ff-selfhost :is(h2, h3, p) { margin: 0 }
.ff-selfhost h2 { display: flex; gap: 8px; align-items: center; font-size: 18px; line-height: 28px; font-weight: 500 }
.ff-selfhost h3 { font-size: 13px; font-weight: 500; margin-bottom: 8px }
.ff-selfhost p { font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-secondary) }
.ff-selfhost h2 + p { margin-top: 6px }
.ff-selfhost .card {
  min-width: 0; padding: 0 16px; border-radius: 16px;
  background: var(--dsw-alias-settings-card-fill); border: .5px solid var(--dsw-alias-settings-card-stroke);
}
.ff-selfhost .card > * { padding-block: 14px }
.ff-selfhost .card > * + * { border-top: .5px solid var(--dsw-alias-border-l2) }
.ff-selfhost .row, .ff-selfhost .actions {
  display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
}
.ff-selfhost .row { justify-content: space-between; gap: 12px }
.ff-selfhost .grow { min-width: 0; flex: 1 1 180px }
.ff-selfhost .stack { display: grid; gap: 10px; grid-template-columns: minmax(0, 1fr) }
.ff-selfhost .field { display: grid; gap: 4px; grid-template-columns: minmax(0, 1fr) }
.ff-selfhost .field > span { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary) }
.ff-selfhost input {
  box-sizing: border-box; width: 100%; min-width: 0; height: 32px; padding: 0 9px;
  font: inherit; color: inherit; background: var(--dsw-alias-bg-layer-1);
  border: .5px solid var(--dsw-alias-border-l4); border-radius: 8px;
}
.ff-selfhost input::placeholder { color: var(--dsw-alias-label-tertiary) }
.ff-selfhost button {
  display: inline-flex; justify-content: center; align-items: center; box-sizing: border-box;
  min-height: 30px; padding: 4px 12px; font: inherit; font-size: 13px; line-height: 20px;
  cursor: pointer; background: transparent; color: inherit; border: .5px solid var(--dsw-alias-border-l3); border-radius: 8px;
}
.ff-selfhost button.primary { background: var(--dsw-alias-button-primary-fill); color: var(--dsw-alias-label-primary-foreground); border-color: transparent }
.ff-selfhost button[role=switch] {
  display: block; flex: none; width: 36px; height: 20px; min-height: 0; padding: 2px;
  border: none; border-radius: 999px; background: var(--dsw-alias-border-l3);
}
.ff-selfhost button[role=switch]::before {
  content: ''; display: block; width: 16px; height: 16px; border-radius: 50%; background: var(--dsw-alias-switch-thumb);
}
.ff-selfhost button[aria-checked=true] { background: var(--dsw-alias-brand-primary) }
.ff-selfhost button[aria-checked=true]::before { transform: translateX(16px); background: var(--dsw-alias-label-primary-foreground) }
.ff-selfhost :is(input, button):disabled { cursor: not-allowed; opacity: .5 }
.ff-selfhost :is(input, button):focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: 2px }
.ff-selfhost .code { font-size: 24px; line-height: 32px; font-weight: 600; letter-spacing: 3px; font-variant-numeric: tabular-nums }
.ff-selfhost .notice { color: var(--dsw-alias-state-business-primary) }
.ff-selfhost :is(.danger, [role=alert]), .ff-selfhost .field input[aria-invalid=true] + span { color: var(--dsw-alias-state-error-primary) }
.ff-selfhost progress { width: 100%; height: 4px; accent-color: var(--dsw-alias-brand-primary) }
.ff-selfhost svg { max-width: 100%; height: auto }
.ff-selfhost .setup { padding-bottom: 12px; border-bottom: .5px solid var(--dsw-alias-border-l2) }
.ff-selfhost .setup .actions span, .ff-selfhost .wait-input span { color: var(--dsw-alias-label-secondary); font-size: 13px }
.ff-selfhost summary { cursor: pointer; color: var(--dsw-alias-state-business-primary); font-size: 13px }
.ff-selfhost details > * + * { margin-top: 8px }
.ff-selfhost code { display: block; user-select: text; padding: 8px 10px; border-radius: 8px; font-size: 12px; background: var(--dsw-alias-bg-layer-1) }
.ff-selfhost .wait-input { display: flex; align-items: center; gap: 6px; font-variant-numeric: tabular-nums }
.ff-selfhost .wait-input input { width: 78px; text-align: end }
.ff-selfhost .waits button[aria-pressed=true] { color: var(--dsw-alias-state-business-primary); border-color: currentColor }
.ff-selfhost .wait-input input[aria-invalid=true] { border-color: var(--dsw-alias-state-error-primary) }
.ff-selfhost .checks { display: grid; gap: 4px }
.ff-selfhost .checks strong { color: var(--dsw-alias-label-primary); margin-inline-end: 8px; font-weight: 500 }
.ff-selfhost [role=timer] { font-variant-numeric: tabular-nums }
.ff-selfhost .about summary { color: var(--dsw-alias-label-primary); font-size: 14px; line-height: 22px }
.ff-selfhost .about summary:focus-visible, .ff-selfhost .doc-text:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: 2px }
.ff-selfhost .doc-text {
  max-height: min(45vh, 360px); overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere;
  font-size: 13px; line-height: 21px; user-select: text; color: var(--dsw-alias-label-secondary);
}
@media (hover: hover) {
  .ff-selfhost button:not([role=switch]):enabled:hover { background: var(--dsw-alias-interactive-bg-hover) }
  .ff-selfhost button.primary:enabled:hover { background: var(--dsw-alias-button-primary-hover) }
}
`
