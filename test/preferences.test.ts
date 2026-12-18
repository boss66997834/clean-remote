import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { parseEnv } from 'node:util'
import { ACCESS_EXAMPLE, canSaveKey, canStart, invalidWait, readAccessDraft, waitFields } from '../src/client/drafts.ts'
import { ConfigurationError, relayConfig } from '../src/relay/config.ts'
import { encodeAccessFile, MAX_ACCESS_BYTES, parseAccessFile, validAccessKey } from '../src/protocol/access.ts'
import { formatPairingLink, newInvite, parsePairingLink } from '../src/protocol/auth.ts'
import { base64url, randomBytes } from '../src/protocol/bytes.ts'
import { DEFAULT_TIMING, deviceTiming, timing } from '../src/protocol/timing.ts'

const url = 'https://relay.example/remote/'
const key = base64url(randomBytes(32))

test('public templates require both replacements and map to the same relay and key', async () => {
  const desktop = readFileSync(new URL('../docs/access.example.json', import.meta.url), 'utf8')
  const server = readFileSync(new URL('../.env.example', import.meta.url), 'utf8')
  assert.ok(desktop === ACCESS_EXAMPLE)
  const fill = (text: string, address: string, secret: string) => text
    .replace('https://<your-domain>/remote/', address).replace('<your-relay-key>', secret)
  for (const [address, secret] of [['https://<your-domain>/remote/', '<your-relay-key>'],
    [url, '<your-relay-key>'], ['https://<your-domain>/remote/', key]] as const) {
    assert.ok(!parseAccessFile(fill(desktop, address, secret)))
    assert.throws(() => relayConfig(parseEnv(fill(server, address, secret))), ConfigurationError)
  }
  const draft = await readAccessDraft(new Blob([fill(desktop, url, key)]), () => {})
  const { relay } = relayConfig(parseEnv(fill(server, url, key)))
  assert.ok(draft && draft.relay === url && draft.accessKey === key && relay.url === url && relay.accessKeys[0] === key)
})

test('a cleared replacement never falls back to the stored key, even at the same address', () => {
  for (const requiresKey of [true, false]) {
    assert.equal(canSaveKey('reenter', requiresKey, true), false)
    assert.equal(canSaveKey('invalid', requiresKey, true), false)
    assert.equal(canSaveKey('empty', requiresKey, false), !requiresKey)
    for (const replacement of ['valid', 'generated', 'imported'] as const) {
      assert.equal(canSaveKey(replacement, requiresKey, true), true)
      assert.equal(canSaveKey(replacement, requiresKey, false), false)
    }
  }
})

test('the private transfer file can only propose a canonical relay and a single valid key', () => {
  const good = encodeAccessFile(url.slice(0, -1), key)
  assert.deepEqual(parseAccessFile(good), { relay: url, accessKey: key })
  for (const value of ['', 'x'.repeat(31), `${key} `, key + ',', key + '\n', '你'.repeat(32), 42]) {
    assert.equal(validAccessKey(value), false)
  }
  for (const invalid of ['null', '[]', '{', 'RELAY_ACCESS_KEYS=unused', ' '.repeat(MAX_ACCESS_BYTES) + good,
    ...[{ format: 'other' }, { accessKey: 'short' }, { enabled: true }, { retrySec: 5 }, { relay: 'https://user@relay.example/' },
      { relay: 'https://relay.example/../' }, { relay: 'http://relay.example/' }, { relay: 'https://relay.example/?key=x' },
    ].map(fields => JSON.stringify({ ...JSON.parse(good), ...fields }))]) {
    assert.equal(parseAccessFile(invalid), undefined)
  }
  assert.throws(() => encodeAccessFile('https://bad.example/?key=redact', key), /^TypeError: Invalid clean-remote access configuration$/)
})

test('a failed second file selection cannot commit a previously imported key', async () => {
  let staged: unknown
  const clear = () => { staged = undefined }
  for (const bad of [new Blob(['invalid json']), { size: MAX_ACCESS_BYTES + 1, text: () => assert.fail('oversized read') },
    { size: 3, text: async () => { throw new Error('lost file') } }]) {
    staged = await readAccessDraft(new Blob([encodeAccessFile(url, key)]), clear)
    assert.ok(staged)
    const result = readAccessDraft(bad, clear)
    assert.equal(staged, undefined, 'clear synchronously, before the read finishes')
    assert.equal(await result.catch(() => undefined), undefined)
  }
})

test('turn-off and device actions take precedence over slow diagnostics, not over other writes', () => {
  assert.equal(canStart('test', 'switch', true), true)
  assert.equal(canStart('test', 'device', true), true)
  assert.equal(canStart('test', 'device', false), true)
  assert.equal(canStart('test', 'switch', false), false)
  assert.equal(canStart('test', 'test', true), false)
  assert.equal(canStart('save', 'switch', true), false)
})

test('default and fixed waits are independent of partial number input', () => {
  assert.deepEqual(timing({}), { relayTimeoutSec: 10, authTimeoutSec: 20, retrySec: 0 })
  const defaults = waitFields(DEFAULT_TIMING)
  assert.equal(defaults.auto, true)
  for (const value of ['0', '121', '-1', '', '1.5', '5e1']) {
    assert.equal(invalidWait({ ...defaults, retrySec: value, auto: false }, 'retrySec'), true)
  }
  for (const name of ['authTimeoutSec', 'relayTimeoutSec'] as const) {
    for (const n of [2, 3, 4, 120, 121]) assert.equal(invalidWait({ ...defaults, [name]: `${n}` }, name), n < 3 || n > 120)
  }
  assert.deepEqual(deviceTiming({ authTimeoutSec: NaN, retrySec: '10' }), { authTimeoutSec: 20, retrySec: 0 })
})

test('invitations always keep the three fields understood by older relay pages', () => {
  const link = { hostId: base64url(randomBytes(32)), hostKey: randomBytes(32), invite: newInvite() }
  const normal = formatPairingLink(url, link)
  assert.equal(normal, `${url}#${link.hostId}.${base64url(link.hostKey)}.${link.invite}`)
  for (const [authTimeoutSec, retrySec] of [[20, 0], [60, 0], [20, 8], [120, 120], [3, 1]] as const) {
    const previous = { ...link, timing: { authTimeoutSec, retrySec } }
    assert.equal(formatPairingLink(url, previous), normal)
    assert.deepEqual(parsePairingLink(new URL(normal).hash), link)
  }
})

test('existing four-field invitations remain readable, but cannot inject extra fields', () => {
  const link = { hostId: base64url(randomBytes(32)), hostKey: randomBytes(32), invite: newInvite() }
  const normal = formatPairingLink(url, link)
  for (const [authTimeoutSec, retrySec] of [[60, 0], [120, 90]] as const) {
    const previous = new URL(`${normal}.w${authTimeoutSec}-${retrySec}`)
    assert.deepEqual(parsePairingLink(previous.hash), { ...link, timing: { authTimeoutSec, retrySec } })
  }
  for (const suffix of ['.', '.w2-0', '.w20-121', '.w100-5.extra', '.w1.5-0', '.w10--2']) {
    assert.equal(parsePairingLink(new URL(normal + suffix).hash), undefined)
  }
})
