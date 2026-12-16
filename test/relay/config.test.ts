import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { IncomingMessage } from 'node:http'
import { Socket } from 'node:net'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { PROTOCOL } from '../../src/protocol/constants.ts'
import { hostIdOf, RELAY_PATHS, signRegistration } from '../../src/protocol/relay.ts'
import { ConfigurationError, relayConfig } from '../../src/relay/config.ts'

const key = 'a'.repeat(32)
const settings = { RELAY_URL: 'https://relay.test/remote', RELAY_ACCESS_KEYS: key }

test('configuration defaults to loopback and accepts a prefixed relay and multiple keys', () => {
  const second = 'b'.repeat(44)
  const config = relayConfig({ ...settings, RELAY_ACCESS_KEYS: `${key}, ${second}` })
  assert.deepEqual(config, {
    host: '127.0.0.1', port: 8787, relay: { url: 'https://relay.test/remote/', accessKeys: [key, second] },
  })
  const local = relayConfig({ ...settings, RELAY_URL: 'http://[::1]:8787/', HOST: '::1', PORT: '0' })
  assert.equal(local.host, '::1')
  assert.equal(local.port, 0)
  const proxy = relayConfig({ ...settings, HOST: '0.0.0.0', PORT: '9001' })
  assert.equal(proxy.host, '0.0.0.0')
  assert.equal(proxy.port, 9001)
})

test('invalid and unsafe configuration fails without putting supplied values into errors', () => {
  for (const change of [
    { RELAY_URL: '' }, { RELAY_URL: 'http://relay.test' }, { RELAY_URL: 'https://relay.test/?key=private' },
    { RELAY_URL: 'http://127.0.0.1:8787/', HOST: '0.0.0.0' }, { HOST: 'not-an-ip' },
    { RELAY_ACCESS_KEYS: '' }, { RELAY_ACCESS_KEYS: 'private' }, { RELAY_ACCESS_KEYS: `private ${key}` }, { RELAY_ACCESS_KEYS: `${key},` },
    { PORT: '-1' }, { PORT: '1e3' }, { PORT: '65536' }, { PORT: '' }, { RELAY_CLIENT_IP_HEADER: 'not a header' },
  ]) {
    assert.throws(() => relayConfig({ ...settings, ...change }), error => {
      assert.ok(error instanceof ConfigurationError)
      assert.ok(!error.message.includes('private') && !error.message.includes(key))
      return true
    })
  }
})

test('only a configured header from a loopback proxy may supply one client IP', () => {
  const { relay } = relayConfig({ ...settings, RELAY_CLIENT_IP_HEADER: 'X-Real-IP' })
  const address = (remoteAddress: string, value?: string) => {
    const request = new IncomingMessage(new Socket())
    Object.defineProperty(request.socket, 'remoteAddress', { value: remoteAddress })
    request.headers['x-real-ip'] = value
    return relay.address!(request)
  }
  assert.equal(address('127.0.0.1', '192.0.2.1'), '192.0.2.1')
  assert.equal(address('::1', '2001:db8::1'), '2001:db8::1')
  assert.equal(address('::ffff:127.0.0.1', '192.0.2.1'), '192.0.2.1')
  assert.equal(address('192.0.2.2', '192.0.2.1'), '192.0.2.2')
  for (const value of [undefined, 'invalid', '192.0.2.1, 192.0.2.2']) assert.equal(address('::1', value), '::1')
})

test('the bundled CLI rejects weak keys, serves health checks and registers a Host on loopback', async t => {
  const entry = fileURLToPath(new URL('../../lib/relay.js', import.meta.url))
  const env = { ...settings, PORT: '0' }
  const bad = spawnSync(process.execPath, [entry], { env: { ...env, RELAY_ACCESS_KEYS: 'weak-key' }, encoding: 'utf8', timeout: 5000 })
  assert.equal(bad.status, 2)
  assert.match(bad.stderr, /clean-remote-relay: RELAY_ACCESS_KEYS/)
  assert.doesNotMatch(bad.stderr, /weak-key/)

  const child = spawn(process.execPath, [entry], { env })
  const closed = once(child, 'close')
  t.after(async () => {
    child.kill()
    await closed
  })
  const [data] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(5000) })
  const startup = String(data)
  assert.match(startup, /^clean-remote:/)
  assert.ok(!startup.includes(key))
  const { port } = JSON.parse(startup.slice(startup.indexOf('{')))
  assert.ok(!startup.includes('127.0.0.1') && !startup.includes(settings.RELAY_URL))
  const response = await fetch(`http://127.0.0.1:${port}/remote/healthz`, { signal: AbortSignal.timeout(3000) })
  assert.equal(response.status, 200)
  assert.equal(await response.text(), 'ok')
  const licenses = await fetch(`http://127.0.0.1:${port}/remote/licenses.txt`, { signal: AbortSignal.timeout(3000) })
  assert.equal(licenses.status, 200)
  const text = await licenses.text()
  for (const credit of ['East China Normal University', 'JunieXD', 'Paraso42', 'Christophe Diederichs', 'noise-handshake', 'Apache License', 'ws 8.23.2']) {
    assert.ok(text.includes(credit), credit)
  }

  // Use the native Node WebSocket just as the Host does. Only the signed base URL names the proxy.
  const keys = await crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify']) as CryptoKeyPair
  const socket = new WebSocket(`ws://127.0.0.1:${port}/remote/${RELAY_PATHS.host}`)
  const signal = AbortSignal.timeout(3000)
  try {
    const [challenge] = await once(socket, 'message', { signal })
    const { nonce } = JSON.parse(challenge.data)
    const hostId = await hostIdOf(keys.publicKey)
    const sig = await signRegistration(keys.privateKey, `${settings.RELAY_URL}/`, nonce)
    socket.send(JSON.stringify({ t: 'register', protocol: PROTOCOL, hostId, sig, accessKey: key }))
    const [reply] = await once(socket, 'message', { signal })
    assert.deepEqual(JSON.parse(reply.data), { t: 'registered' })
  } finally {
    socket.close()
  }
})
