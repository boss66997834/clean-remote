import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { setImmediate as turn } from 'node:timers/promises'
import { generateDeviceKey, newInvite, pairingCode, verifyAuth } from '../../src/protocol/auth.ts'
import { Channel } from '../../src/protocol/channel.ts'
import { Close } from '../../src/protocol/close-codes.ts'
import { prologue } from '../../src/protocol/noise.ts'
import { HostLink, pair, type HostLinkState } from '../../src/web/connection.ts'
import { hostKeys, socketPair, type TestSocket } from '../harness.ts'

const hostId = 'A'.repeat(43)
const hostKey = hostKeys.publicKey

/** No server: exercise the actual encrypted browser transport against an in-memory peer. */
async function fixture(t: TestContext) {
  const sockets: [TestSocket, TestSocket][] = []
  const firstSocket = Promise.withResolvers<void>()
  const browser = {
    document: { baseURI: 'https://relay.invalid/remote/' },
    location: { origin: 'https://relay.invalid' },
    WebSocket: class {
      constructor(url: URL) {
        assert.equal(url.href, `wss://relay.invalid/remote/v1/connect/${hostId}`)
        const pair = socketPair()
        sockets.push(pair)
        firstSocket.resolve()
        return pair[0]
      }
    },
  }
  for (const [key, value] of Object.entries(browser)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'] })
  const tick = async (ms: number): Promise<void> => { t.mock.timers.tick(ms); await turn() }
  const states: HostLinkState[] = []
  const link = new HostLink({ hostId, hostKey, name: 'Host', pairedAt: '', device: await generateDeviceKey() }, state => states.push(state))
  t.after(() => link.stop())
  const accept = async () => {
    const [, socket] = sockets.at(-1)!
    socket.send('{"t":"open"}')
    const channel = await Channel.accept(socket, hostKeys, prologue('relay', hostId), new AbortController().signal)
    const auth = await verifyAuth((await channel.receive()).header, channel.hash)
    assert.ok(auth)
    return { channel, auth }
  }
  const connect = async () => {
    const { channel, auth } = await accept()
    assert.equal(auth.invite, undefined)
    channel.send({ t: 'ready', host: 'Host' })
    await turn()
    assert.equal(states.at(-1)?.state, 'connected')
    return channel
  }
  return { link, tick, accept, connect, sockets, states, opened: firstSocket.promise }
}

test('lost first auth response closes one attempt and a fresh connection is authenticated', async t => {
  const { link, tick, accept, connect, sockets, states } = await fixture(t)
  link.start()
  link.start()
  await accept()
  link.check()
  assert.equal(sockets.length, 1)
  await tick(20_000)
  assert.equal(sockets[0]![0].closed?.code, Close.timeout)
  assert.equal(states.at(-1)?.state, 'waiting')
  await tick(1000)
  assert.equal(sockets.length, 2)
  await connect()
  link.stop()
  await tick(120_000)
  assert.equal(link.tunnel, undefined)
  assert.equal(sockets.length, 2)
})

test('resume probes coalesce, tolerate a minute and never replay a pending POST', async t => {
  const { link, tick, connect, sockets, states } = await fixture(t)
  link.start()
  const host = await connect()
  link.check()
  link.check()
  assert.equal((await host.receive()).header.t, 'ping')
  const pending = assert.rejects(link.tunnel!.fetch({ url: '/api/action', method: 'POST' }))
  assert.equal((await host.receive()).header.t, 'req')
  await tick(59_999)
  assert.ok(link.tunnel)
  await tick(1)
  await pending
  assert.equal(states.at(-1)?.state, 'waiting')
  link.check()
  link.check()
  await turn()
  assert.equal(sockets.length, 2)
  const next = await connect()
  link.check()
  assert.equal((await next.receive()).header.t, 'ping')
  next.send({ t: 'pong' })
  await turn()
  await tick(20_000)
  assert.ok(link.tunnel)
})

test('retries stop after the bounded sequence; only an explicit retry starts another attempt', async t => {
  const { link, tick, sockets, states } = await fixture(t)
  link.start()
  for (const delay of [1000, 2000, 5000, 10_000, 30_000]) {
    await tick(15_000)
    assert.deepEqual(states.at(-1), { state: 'waiting', offline: false, retryAt: Date.now() + delay })
    await tick(delay)
  }
  await tick(15_000)
  assert.equal(states.at(-1)?.state, 'paused')
  link.check()
  await tick(90_000)
  assert.equal(sockets.length, 6)
  link.retry()
  await turn()
  assert.equal(sockets.length, 7)
  link.stop()
  await turn()
  assert.ok(sockets.at(-1)![0].closed)
})

for (const reason of ['unknown-device', 'revoked', 'relay-denied'] as const) {
  test(`${reason} is terminal; a bare relay closure cannot delete a pairing`, async t => {
    const { link, tick, connect, accept, states, sockets } = await fixture(t)
    link.start()
    if (reason === 'relay-denied') {
      sockets[0]![1].close(Close.forbidden)
      await turn()
    } else if (reason === 'revoked') {
      const channel = await connect()
      channel.send({ t: 'revoked' })
    } else {
      const { channel } = await accept()
      channel.send({ t: 'rejected', reason })
    }
    await turn()
    assert.deepEqual(states.at(-1), reason === 'relay-denied' ? { state: 'denied' } : { state: 'unpaired', reason })
    link.check()
    link.retry()
    link.start()
    await tick(90_000)
    assert.equal(sockets.length, 1)
  })
}

test('a long suspended page retires the stale channel before reconnecting', async t => {
  const { link, connect, sockets, states } = await fixture(t)
  link.start()
  await connect()
  t.mock.timers.setTime(Date.now() + 120_000)
  link.check()
  await turn()
  assert.equal(sockets[0]![0].closed?.code, Close.timeout)
  assert.equal(states.at(-1)?.state, 'waiting')
  link.stop()
  await turn()
  assert.equal(sockets.length, 1)
})

test('cancelling a pending confirmation closes the channel without submitting another invite', async t => {
  const { accept, sockets, tick, opened } = await fixture(t)
  const controller = new AbortController()
  const invite = newInvite()
  const code = Promise.withResolvers<string>()
  const result = pair({ hostId, hostKey, invite }, 'Phone', code.resolve, controller.signal)
  await opened
  const { channel, auth } = await accept()
  assert.equal(auth.invite, invite)
  channel.send({ t: 'pending', host: 'Host' })
  assert.equal(await code.promise, await pairingCode(channel.hash))
  controller.abort()
  await assert.rejects(result)
  await tick(600_000)
  assert.equal(sockets.length, 1)
  assert.ok(sockets[0]![0].closed)
})

test('the owner has a separate approval window; only ready returns the browser key', async t => {
  const { accept, opened, tick, sockets } = await fixture(t)
  const invite = newInvite()
  const code = Promise.withResolvers<string>()
  const result = pair({ hostId, hostKey, invite }, 'Phone', code.resolve, new AbortController().signal)
  await opened
  const { channel, auth } = await accept()
  assert.equal(auth.name, 'Phone')
  channel.send({ t: 'pending', host: 'Host' })
  assert.equal(await code.promise, await pairingCode(channel.hash))
  await tick(90_000)
  assert.equal(sockets[0]![0].closed, undefined)
  channel.send({ t: 'ready', host: 'Host' })
  const host = await result
  assert.equal(host.name, 'Host')
  assert.equal(host.device.privateKey.extractable, false)
  assert.equal('invite' in host, false)
  assert.ok(sockets[0]![0].closed)
})
