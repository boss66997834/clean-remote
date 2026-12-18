import assert from 'node:assert/strict'
import test from 'node:test'
import { appPath, hostPath, parseHostPath, returnHost } from '../../src/web/bridge.ts'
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

test('a reconnect URL works only on its relay and carries no invitation or credentials', () => {
  const base = new URL('https://relay.example.org/prefix/')
  const id = base64url(randomBytes(32))
  const address = base.href + hostPath(id)
  assert.equal(returnHost(new URL(address), base), id)
  assert.equal(returnHost(new URL(address), new URL('https://relay.example.org/')), undefined)
  for (const bad of [address + 'app/', address + '?key=wrong', address + '#invite', address.replace('https://', 'https://user@'),
    address.replace('relay.example.org', 'other.example.org'), address.replace('prefix/', 'prefix2/'), base.href]) {
    assert.equal(returnHost(new URL(bad), base), undefined)
  }
})

test('malformed identifiers cannot become device or application paths', () => {
  const prefix = 'a'.repeat(42)
  for (const id of ['', prefix, prefix + 'ab', ...['/', '\\', ':', '.', '%', '?', '#', ' ', '\n', '<', '>', 'é'].map(c => prefix + c)]) {
    assert.throws(() => hostPath(id), TypeError)
    assert.throws(() => appPath(id), TypeError)
  }
})
