import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { setImmediate as turn } from 'node:timers/promises'
import { generateDeviceKey, newInvite, pairingCode, verifyAuth } from '../../src/protocol/auth.ts'
import { Channel } from '../../src/protocol/channel.ts'
import { Close } from '../../src/protocol/close-codes.ts'
import { prologue } from '../../src/protocol/noise.ts'
import type { DeviceTiming } from '../../src/protocol/timing.ts'
import { HostLink, pair, type HostLinkState } from '../../src/web/connection.ts'
import type { PairedHost } from '../../src/web/hosts.ts'
import { fillWait, textFor } from '../../src/web/text.ts'
import { hostKeys, socketPair, type TestSocket } from '../harness.ts'

const hostId = 'A'.repeat(43)
const hostKey = hostKeys.publicKey

function browserGlobal(t: TestContext, key: string, value: unknown): void {
  const original = Object.getOwnPropertyDescriptor(globalThis, key)
  Object.defineProperty(globalThis, key, { configurable: true, value })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, key, original)
    else Reflect.deleteProperty(globalThis, key)
  })
}

/** No server: exercise the actual encrypted browser transport against an in-memory peer. */
async function fixture(t: TestContext, timing?: DeviceTiming) {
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
  for (const [key, value] of Object.entries(browser)) browserGlobal(t, key, value)
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'] })
  const tick = async (ms: number): Promise<void> => { t.mock.timers.tick(ms); await turn() }
  const states: HostLinkState[] = []
  const host = { hostId, hostKey, name: 'Host', pairedAt: '', device: await generateDeviceKey(), timing }
  const link = new HostLink(host, state => states.push(state))
  t.after(() => link.stop())
  const accept = async () => {
    const [, socket] = sockets.at(-1)!
    socket.send('{"t":"open"}')
    const channel = await Channel.accept(socket, hostKeys, prologue('relay', hostId), new AbortController().signal)
    const auth = await verifyAuth((await channel.receive()).header, channel.hash)
    assert.ok(auth)
    return { channel, auth }
  }
  const connect = async (timing?: unknown) => {
    const { channel, auth } = await accept()
    assert.equal(auth.invite, undefined)
    channel.send({ t: 'ready', host: 'Host', timing })
    await turn()
    assert.equal(states.at(-1)?.state, 'connected')
    return channel
  }
  return { host, link, tick, accept, connect, sockets, states, opened: firstSocket.promise }
}

test('both locales show whole remaining seconds after skipped ticks, never negative time', t => {
  t.mock.timers.enable({ apis: ['Date'] })
  const until = Date.now() + 20_000
  const zh = textFor('zh-CN'), en = textFor('en-US')
  assert.match(fillWait(zh.authenticating, until), /20 秒/)
  assert.match(fillWait(en.authenticating, until), /20 s/)
  t.mock.timers.setTime(until - 1001)
  assert.match(fillWait(zh.waitingOffline, until, 'Host'), /Host.*2 秒/)
  assert.match(fillWait(en.waitingLost, until), /2 s/)
  t.mock.timers.setTime(until + 5000)
  assert.match(fillWait(zh.waitingLost, until), /，0 秒/)
  assert.match(fillWait(en.waitingOffline, until, 'Host'), /Host.* 0 s/)
})

test('lost first auth response closes one attempt and a fresh connection is authenticated', async t => {
  const { link, tick, accept, connect, sockets, states } = await fixture(t)
  link.start()
  link.start()
  await accept()
  assert.deepEqual(states.at(-1), { state: 'authenticating', until: Date.now() + 20_000 })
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

test('ready supplies only validated timing for the next retry and first auth response', async t => {
  const { link, tick, accept, sockets, states } = await fixture(t, { authTimeoutSec: 9, retrySec: 12 })
  link.start()
  const { channel } = await accept()
  assert.deepEqual(states.at(-1), { state: 'authenticating', until: Date.now() + 9000 })
  const timing = { authTimeoutSec: 3, retrySec: 4 }
  channel.send({ t: 'ready', host: 'Host', timing: { ...timing, extra: 'discard' } })
  await tick(0)
  await tick(9000)
  assert.deepEqual(states.at(-1), { state: 'connected', host: 'Host', timing })
  channel.close()
  await turn()
  await turn()
  assert.deepEqual(states.at(-1), { state: 'waiting', offline: false, retryAt: Date.now() + 4000 })
  await tick(4000)
  const { auth } = await accept()
  assert.equal(auth.invite, undefined)
  assert.deepEqual(states.at(-1), { state: 'authenticating', until: Date.now() + 3000 })
  await tick(2999)
  assert.equal(states.at(-1)?.state, 'authenticating')
  await tick(1)
  assert.equal(sockets[1]![0].closed?.code, Close.timeout)
})

test('legacy ready and malformed timing fall back to the original defaults', async t => {
  const { link, tick, connect, states } = await fixture(t, { authTimeoutSec: 121, retrySec: -1 })
  link.start()
  for (const timing of [{ authTimeoutSec: '3', retrySec: 1.5 }, undefined]) {
    const channel = await connect(timing)
    assert.deepEqual(states.at(-2), { state: 'authenticating', until: Date.now() + 20_000 })
    assert.deepEqual(states.at(-1), { state: 'connected', host: 'Host', timing: { authTimeoutSec: 20, retrySec: 0 } })
    channel.close()
    await turn()
    await turn()
    await tick(2000)
  }
})

test('foreground checks respect fixed waits and cannot reset the five-retry limit', async t => {
  const { link, tick, sockets, states } = await fixture(t, { authTimeoutSec: 20, retrySec: 7 })
  link.start()
  for (let i = 1; i <= 5; ++i) {
    await tick(15_000)
    assert.deepEqual(states.at(-1), { state: 'waiting', offline: false, retryAt: Date.now() + 7000 })
    await tick(6999)
    link.check()
    await turn()
    assert.equal(sockets.length, i)
    await tick(1)
    assert.equal(sockets.length, i + 1)
  }
  await tick(15_000)
  assert.equal(states.at(-1)?.state, 'paused')
  link.check()
  await tick(120_000)
  assert.equal(sockets.length, 6)
  link.retry()
  await turn()
  assert.equal(sockets.length, 7)
  await tick(15_000)
  assert.equal(states.at(-1)?.state, 'waiting')
  link.retry()
  await turn()
  assert.equal(sockets.length, 8)
  link.stop()
  await tick(120_000)
  assert.equal(sockets.length, 8)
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

test('an invitation times only the first authenticated reply; expiry never retries the invite', async t => {
  const { accept, opened, tick, sockets } = await fixture(t)
  const timing = { authTimeoutSec: 3, retrySec: 2 }
  const deadlines: number[] = []
  const result = pair({ hostId, hostKey, invite: newInvite(), timing }, 'Phone', assert.fail,
    new AbortController().signal, until => deadlines.push(until))
  const failed = assert.rejects(result, { code: Close.timeout })
  await opened
  await accept()
  assert.deepEqual(deadlines, [Date.now() + 3000])
  await tick(2999)
  assert.equal(sockets[0]![0].closed, undefined)
  await tick(1)
  await failed
  await tick(600_000)
  assert.equal(sockets.length, 1)
})

test('the owner has a separate approval window; only ready returns the browser key', async t => {
  const { accept, opened, tick, sockets } = await fixture(t)
  const invite = newInvite()
  const code = Promise.withResolvers<string>()
  const timing = { authTimeoutSec: 3, retrySec: 4 }
  const result = pair({ hostId, hostKey, invite, timing }, 'Phone', code.resolve, new AbortController().signal)
  await opened
  const { channel, auth } = await accept()
  assert.equal(auth.name, 'Phone')
  channel.send({ t: 'pending', host: 'Host' })
  assert.equal(await code.promise, await pairingCode(channel.hash))
  await tick(299_999)
  assert.equal(sockets[0]![0].closed, undefined)
  channel.send({ t: 'ready', host: 'Host', timing: { authTimeoutSec: 12, retrySec: -1, extra: 'discard' } })
  const host = await result
  assert.equal(host.name, 'Host')
  assert.deepEqual(host.timing, { authTimeoutSec: 12, retrySec: 0 })
  assert.equal(host.device.privateKey.extractable, false)
  assert.equal('invite' in host, false)
  assert.ok(sockets[0]![0].closed)
})

test('a delayed timing write updates only the existing pairing, never a removed or replaced key', async t => {
  const { host } = await fixture(t)
  const { rememberTiming } = await import('../../src/web/hosts.ts')
  let current: PairedHost | undefined = { ...host, name: 'Current' }
  const writes: PairedHost[] = []
  // Model a transaction that sees the record at cursor delivery, not the page's old snapshot.
  const db = {
    transaction(store: string, mode: string) {
      assert.equal(store, 'hosts')
      assert.equal(mode, 'readwrite')
      const request = {
        get result() { return current && { value: current, update: (value: PairedHost) => writes.push(value) } },
        onsuccess() {},
      }
      const tx = {
        objectStore: () => ({ openCursor: (id: string) => { assert.equal(id, hostId); return request } }),
        oncomplete() {},
      }
      queueMicrotask(() => { request.onsuccess(); tx.oncomplete() })
      return tx
    },
    close() {},
  }
  browserGlobal(t, 'indexedDB', { open() {
    const request = { result: db, onsuccess() {} }
    queueMicrotask(() => request.onsuccess())
    return request
  } })
  const timing = { authTimeoutSec: 15, retrySec: 10 }
  await rememberTiming(host, timing)
  assert.deepEqual(writes, [{ ...current, timing }])
  current = writes[0]
  await rememberTiming(host, timing)
  const late = rememberTiming(host, { authTimeoutSec: 45, retrySec: 0 })
  current = undefined
  await late
  current = { ...host, pairedAt: 'new pairing' }
  await rememberTiming(host, timing)
  assert.equal(writes.length, 1)
})
