import assert from 'node:assert/strict'
import test from 'node:test'
import { appPath, hostPath, parseHostPath } from '../../src/web/bridge.ts'
import { base64url, randomBytes } from '../../src/protocol/bytes.ts'

test('device and application navigation stay inside the relay mount', () => {
  const base = new URL('https://relay.example.org/a/remote/')
  for (const id of [base64url(randomBytes(32)), 'A_-'.repeat(14) + 'A']) {
    const path = hostPath(id)
    assert.equal(new URL(path, base).href, `${base.href}h/${id}/`)
    assert.equal(new URL(appPath(id), base).href, `${base.href}h/${id}/app/`)
    assert.deepEqual(parseHostPath(path), { hostId: id, rest: '' })
    assert.deepEqual(parseHostPath(appPath(id)), { hostId: id, rest: 'app/' })
  }
})

test('malformed identifiers cannot become device or application paths', () => {
  const prefix = 'a'.repeat(42)
  for (const id of ['', prefix, prefix + 'ab', ...['/', '\\', ':', '.', '%', '?', '#', ' ', '\n', '<', '>', 'é'].map(c => prefix + c)]) {
    assert.throws(() => hostPath(id), TypeError)
    assert.throws(() => appPath(id), TypeError)
  }
})
