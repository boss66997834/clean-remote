// The whole Host side without DSH: a real relay on loopback, a Host with a
// stand-in adapter, and devices speaking the protocol over real WebSockets.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { FORBIDDEN } from '../src/connections/handler.ts'
import { HostStore } from '../src/devices/store.ts'
import type { HostAdapter } from '../src/host/adapter.ts'
import { deviceAuth, generateDeviceKey, pairingCode, parsePairingLink, type PairingLink } from '../src/protocol/auth.ts'
import { Channel, ChannelClosed, type Header } from '../src/protocol/channel.ts'
import { Close } from '../src/protocol/close-codes.ts'
import { prologue } from '../src/protocol/noise.ts'
import { RELAY_PATHS } from '../src/protocol/relay.ts'
import { TunnelClient } from '../src/protocol/tunnel.ts'
import { RemoteAccess, type RemoteAccessOptions } from '../src/remote-access.ts'
import { startRelay, until, withKey } from './loopback.ts'

/** A stand-in for DSH that records what reached it. */
function fakeAdapter() {
  const seen = { api: [] as string[], bodies: [] as string[], peers: 0, disposed: 0 }
  const adapter: HostAdapter = {
    createPeer: () => {
      seen.peers++
      return { dispose: async () => { seen.disposed++ } }
    },
    page: async () => new Response('<!doctype html>'),
    api: async request => {
      seen.api.push(new URL(request.url).pathname)
      seen.bodies.push(await request.text())
      return Response.json({ type: 'server-response', rpcId: 'r', result: { ok: true, value: [] } })
    },
    async *openStream() { yield 'event' },
    streamFailure: error => ({ code: 'internal', message: String(error), details: {} }),
  }
  return { adapter, seen }
}

async function startHost(t: TestContext, relay: string, overrides: Partial<RemoteAccessOptions> = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'remote-access-'))
  const store = await HostStore.open(join(dir, 'state.json'))
  await store.arm()
  const { adapter, seen } = fakeAdapter()
  const access = new RemoteAccess({ adapter, store, relay, credential: withKey(), hostName: 'Lab PC', warn: () => {}, ...overrides })
  access.start()
  t.after(async () => {
    access.stop()
    await store.disarm()
    await rm(dir, { recursive: true, force: true })
  })
  return { access, seen, store }
}

/** Connect a device to the Host behind `link` and authenticate; resolves with the Host's first reply. */
async function connectDevice(relay: string, link: PairingLink, key: CryptoKeyPair, invite?: string) {
  const socket = new WebSocket(`${relay.replace('http', 'ws')}${RELAY_PATHS.connect}${link.hostId}`)
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener('message', ({ data }) => data === '{"t":"open"}' ? resolve() : reject(new Error(String(data))), { once: true })
    socket.addEventListener('close', ({ code }) => reject(new Error(`closed ${code}`)), { once: true })
  })
  const channel = await Channel.connect(socket, link.hostKey, prologue('relay', link.hostId), AbortSignal.timeout(5000))
  channel.send(await deviceAuth(key, channel.hash, invite === undefined ? undefined : { invite, name: 'Test phone' }))
  return { channel, code: await pairingCode(channel.hash), reply: (await channel.receive()).header }
}

test('pair with an invite and the owner\'s approval, work, reconnect, and lose access on revocation', async t => {
  const relay = await startRelay(t)
  const { access, seen, store: accessStore } = await startHost(t, relay)
  await until(() => access.status().link.state === 'online', 'registration')
  const link = parsePairingLink(new URL(access.createInvite()).hash)!
  const phone = await generateDeviceKey()

  const pairing = connectDevice(relay, link, phone, link.invite)
  await until(() => access.status().pending.length === 1, 'the pairing request')
  const [request] = access.status().pending
  assert.equal(request!.name, 'Test phone')
  assert.equal(access.status().invite, undefined, 'the invite was used up')
  assert.ok(access.decide(request!.key, true))
  const first = await pairing
  assert.deepEqual(first.reply, { t: 'pending', host: 'DSH' }, 'do not disclose a custom alias before approval')
  assert.equal(first.code, request!.code, 'both screens show the same code')
  assert.deepEqual((await first.channel.receive()).header, { t: 'ready', host: 'Lab PC' })

  const revoked = Promise.withResolvers<Header>()
  const client = new TunnelClient(first.channel, revoked.resolve)
  const twin = new RemoteAccess({ adapter: fakeAdapter().adapter, store: accessStore, relay, credential: withKey(), hostName: 'Twin', warn: () => {} })
  t.after(() => twin.stop())
  twin.start()
  await until(() => access.status().link.state === 'replaced', 'control loss')
  access.retryRegistration()
  await until(() => access.status().link.state === 'online', 'manual control reconnect')
  await client.ping()
  assert.equal(first.channel.signal.aborted, false, 'manual retry never destroys an established channel')
  assert.equal((await client.fetch({ method: 'POST', url: '/api/session/list', body: new TextEncoder().encode('{}') })).status, 200)
  const rpc = async (url: string, body: unknown) => client.fetch({ method: 'POST', url, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(JSON.stringify(body)) })
  const refused = await (await rpc('/api/credentials/set', { rpcId: 'x' })).json()
  assert.equal(refused.result.error.code, FORBIDDEN)
  const acknowledge = { rpcId: 'n', method: 'settings/mutate', payload: { args: { ns: 'ui-settings-general', ops: [{ op: 'set', path: ['welcomeNoticeVersion'], value: 'v2' }] } } }
  assert.equal((await rpc('/api/settings/mutate', acknowledge)).status, 200)
  const theme = { rpcId: 't', payload: { args: { ns: 'ui-settings-general', ops: [{ op: 'set', path: ['theme'], value: 'dark' }] } } }
  assert.equal((await (await rpc('/api/settings/mutate', theme)).json()).result.error.code, FORBIDDEN)
  assert.deepEqual(seen.api, ['/api/session/list', '/api/settings/mutate'])
  assert.deepEqual(JSON.parse(seen.bodies[1]!), acknowledge, 'the checked call reaches DSH unchanged')

  const fresh = parsePairingLink(new URL(access.createInvite()).hash)!
  const again = await connectDevice(relay, fresh, phone)
  assert.deepEqual(again.reply, { t: 'ready', host: 'Lab PC' }, 'a paired device reconnects without an invite')
  await until(() => access.status().devices[0]?.connections === 2, 'both connections')
  assert.equal(access.status().devices.length, 1)
  assert.equal(access.status().pending.length, 0)
  assert.ok(access.status().invite, 'reconnecting must not consume the new-device invitation')
  const stranger = await connectDevice(relay, fresh, await generateDeviceKey())
  assert.deepEqual(stranger.reply, { t: 'rejected', reason: 'unknown-device' })
  access.cancelInvite()

  await access.revoke(request!.key)
  assert.deepEqual(await revoked.promise, { t: 'revoked' })
  assert.deepEqual((await again.channel.receive()).header, { t: 'revoked' }, 'told before the channel closes')
  await assert.rejects(again.channel.receive(), (error: ChannelClosed) => error.code === Close.forbidden)
  await until(() => seen.disposed === 2, 'both Peers disposed')
  const after = await connectDevice(relay, link, phone)
  assert.deepEqual(after.reply, { t: 'rejected', reason: 'unknown-device' })
})

test('custom waits reach a new phone and reset on the next authenticated reconnect without interrupting a live Peer', async t => {
  const relay = await startRelay(t)
  const values = { relayTimeoutSec: 30, authTimeoutSec: 60, retrySec: 0 }
  const { access } = await startHost(t, relay, { timing: () => values })
  await until(() => access.status().link.state === 'online', 'registration')
  const url = new URL(access.createInvite())
  assert.equal(url.hash.split('.').length, 3)
  assert.equal(url.search, '')
  assert.equal(access.status().invite?.link, url.href)
  const link = parsePairingLink(url.hash)!
  const device = await generateDeviceKey()
  assert.equal(link.timing, undefined)
  const first = await connectDevice(relay, link, device, link.invite)
  await until(() => access.status().pending.length === 1, 'confirmation')
  assert.equal(first.reply.timing, undefined)
  values.retrySec = 7
  access.decide(access.status().pending[0]!.key, true)
  assert.deepEqual((await first.channel.receive()).header.timing, { authTimeoutSec: 60, retrySec: 7 })
  values.authTimeoutSec = 20
  values.retrySec = 0
  const again = await connectDevice(relay, link, device)
  assert.deepEqual(again.reply.timing, { authTimeoutSec: 20, retrySec: 0 })
  assert.ok(!first.channel.signal.aborted)
  assert.equal(access.status().devices[0]?.connections, 2)
})

test('fixed retry does not change the QR format or let a replaced invite through', async t => {
  const relay = await startRelay(t)
  const { access } = await startHost(t, relay, { timing: () => ({ relayTimeoutSec: 10, authTimeoutSec: 20, retrySec: 8 }) })
  await until(() => access.status().link.state === 'online', 'registration')
  const previous = parsePairingLink(new URL(access.createInvite()).hash)!
  const fresh = new URL(access.createInvite())
  assert.equal(fresh.hash.split('.').length, 3)
  const rejected = await connectDevice(relay, previous, await generateDeviceKey(), previous.invite)
  assert.equal(rejected.reply.reason, 'invalid-invite')
  assert.equal(access.status().invite?.link, fresh.href)
  assert.equal(access.status().pending.length, 0)
})

test('revoking one phone disconnects it before storage completes and leaves the second phone online', async t => {
  const relay = await startRelay(t)
  const { access, store } = await startHost(t, relay)
  await until(() => access.status().link.state === 'online', 'registration')
  async function approved() {
    const key = await generateDeviceKey()
    const link = parsePairingLink(new URL(access.createInvite()).hash)!
    const phone = await connectDevice(relay, link, key, link.invite)
    await until(() => access.status().pending.length === 1, 'pending')
    const id = access.status().pending[0]!.key
    access.decide(id, true)
    assert.equal((await phone.channel.receive()).header.t, 'ready')
    return { id, key, link, channel: phone.channel }
  }
  const a = await approved(), b = await approved()
  await until(() => access.status().devices.every(d => d.connections === 1), 'both phones connected')
  const removal = access.revoke(a.id)
  assert.equal(store.device(a.id), undefined, 're-entry denied immediately before the first await')
  assert.ok(store.device(b.id))
  assert.equal((await a.channel.receive()).header.t, 'revoked')
  await removal
  await new TunnelClient(b.channel, () => {}).ping()
  assert.equal((await connectDevice(relay, a.link, a.key)).reply.reason, 'unknown-device')
  assert.equal((await connectDevice(relay, b.link, b.key)).reply.t, 'ready')
})

test('a storage refusal cannot skip disconnection or leave the control link retrying', async t => {
  const relay = await startRelay(t)
  const { access, store } = await startHost(t, relay)
  await until(() => access.status().link.state === 'online', 'registration')
  const link = parsePairingLink(new URL(access.createInvite()).hash)!
  const phone = await connectDevice(relay, link, await generateDeviceKey(), link.invite)
  await until(() => access.status().pending.length === 1, 'pending')
  const key = access.status().pending[0]!.key
  access.decide(key, true)
  assert.equal((await phone.channel.receive()).header.t, 'ready')
  const failure = Promise.withResolvers<void>()
  t.mock.method(store, 'remove', () => failure.promise)
  const rejected = assert.rejects(access.revoke(key), /test persistence/)
  assert.equal((await phone.channel.receive()).header.t, 'revoked')
  failure.reject(new Error('test persistence refusal'))
  await rejected
  access.retryRegistration()
  assert.equal(access.status().link.state, 'stopped')
  assert.throws(() => access.start(), /suspended/)
})

test('an invite admits one device; strangers, declined and unanswered devices are turned away', async t => {
  const relay = await startRelay(t)
  const { access } = await startHost(t, relay, { pairing: { approvalMs: 100 } })
  await until(() => access.status().link.state === 'online', 'registration')
  const link = parsePairingLink(new URL(access.createInvite()).hash)!

  const declined = connectDevice(relay, link, await generateDeviceKey(), link.invite)
  await until(() => access.status().pending.length === 1, 'the pairing request')
  access.decide(access.status().pending[0]!.key, false)
  const refusal = await declined
  assert.deepEqual((await refusal.channel.receive()).header, { t: 'rejected', reason: 'declined' })

  const reused = await connectDevice(relay, link, await generateDeviceKey(), link.invite)
  assert.deepEqual(reused.reply, { t: 'rejected', reason: 'invalid-invite' })
  const stranger = await connectDevice(relay, link, await generateDeviceKey())
  assert.deepEqual(stranger.reply, { t: 'rejected', reason: 'unknown-device' })

  const fresh = parsePairingLink(new URL(access.createInvite()).hash)!
  const unanswered = await connectDevice(relay, fresh, await generateDeviceKey(), fresh.invite)
  assert.deepEqual((await unanswered.channel.receive()).header, { t: 'rejected', reason: 'timeout' })
  assert.equal(access.status().devices.length, 0)
})

test('stopping disconnects every device, including one still waiting for approval', async t => {
  const relay = await startRelay(t)
  const { access, seen } = await startHost(t, relay)
  await until(() => access.status().link.state === 'online', 'registration')
  const link = parsePairingLink(new URL(access.createInvite()).hash)!
  const pairing = connectDevice(relay, link, await generateDeviceKey(), link.invite)
  await until(() => access.status().pending.length === 1, 'the first request')
  access.decide(access.status().pending[0]!.key, true)
  const connected = await pairing
  assert.deepEqual((await connected.channel.receive()).header, { t: 'ready', host: 'Lab PC' })

  const next = parsePairingLink(new URL(access.createInvite()).hash)!
  const waiting = await connectDevice(relay, next, await generateDeviceKey(), next.invite)
  assert.deepEqual(waiting.reply, { t: 'pending', host: 'DSH' })
  access.stop()
  for (const { channel } of [connected, waiting]) {
    await assert.rejects(channel.receive(), (error: ChannelClosed) => error.code === Close.normal)
  }
  assert.equal(access.status().pending.length, 0)
  await until(() => seen.disposed === 1, 'the Peer disposed')
})

test('a wrong access key stops the link; a second Host with the same identity replaces the first', async t => {
  const relay = await startRelay(t)
  const wrong = await startHost(t, relay, { credential: withKey('guessed') })
  await until(() => wrong.access.status().link.state === 'refused', 'refusal')

  const first = await startHost(t, relay)
  await until(() => first.access.status().link.state === 'online', 'registration')
  const twin = new RemoteAccess({ adapter: fakeAdapter().adapter, store: first.store, relay, credential: withKey(), hostName: 'Twin', warn: () => {} })
  twin.start()
  t.after(() => twin.stop())
  await until(() => first.access.status().link.state === 'replaced', 'replacement')
  await until(() => twin.status().link.state === 'online', 'the twin online')
})
