import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol'
import { HostStore } from '../src/devices/store.ts'
import { RelayLink, type LinkState } from '../src/relay-link/link.ts'
import { ACCESS_KEY_REF, descriptors } from '../src/typert.ts'
import { ACCESS_KEY, startRelay, until, withKey } from './loopback.ts'

type Plugin = typeof import('../src/plugin.ts')
const { default: Devices } = await import(new URL('../lib/index.js', import.meta.url).href) as Plugin

async function setup(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), 'selfhost-test-'))
  const old = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const relay = await startRelay(t)
  const root = new Context()
  t.after(async () => {
    await root.fiber.dispose()
    if (old === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = old
    await rm(home, { recursive: true, force: true })
  })
  let secret: string | undefined
  let reads = 0
  const transaction = new AsyncLocalStorage<boolean>()
  const services = {
    webServer: { readResource: () => assert.fail('No request expected') },
    connection: { createPeer: () => assert.fail('No devices'), createSharedFetchHandler: () => ({ fetch: () => assert.fail('No RPC') }) },
    typertGateway: { wireStream: { open: () => assert.fail('No stream'), failure: () => assert.fail('No stream failure') } },
    hmr: { executing: transaction },
    credentials: { async resolve(ref: string) {
      reads++
      assert.equal(ref, ACCESS_KEY_REF)
      assert.equal(transaction.getStore(), undefined)
      return secret ? { value: secret } : undefined
    } },
  }
  for (const [name, value] of Object.entries(services)) root.provide(name, value)
  return {
    home, relay,
    path: join(home, 'plugins', 'clean-remote', createHash('sha256').update(relay).digest('hex'), 'state.json'),
    get reads() { return reads },
    update(value?: string) {
      secret = value
      transaction.run(true, () => root.emit('credentials/reference-updated', ACCESS_KEY_REF))
    },
    async load(enabled?: boolean, url = relay, settings: Record<string, unknown> = {}) {
      const fiber = await transaction.run(true, () => root.plugin(Devices, { enabled, relay: url, hostName: 'Test computer', ...settings }))
      const service = root.get('cleanRemoteDevices') as InstanceType<Plugin['default']>
      assert.ok(service)
      return { fiber, service }
    },
  }
}

test('opening settings stays offline, concurrent manual checks share a lookup and unloading cancels it', async t => {
  const env = await setup(t)
  let count = 0
  t.mock.method(globalThis, 'fetch', async (_url: string, { signal }: RequestInit) => {
    count++
    return new Promise<Response>((_, reject) => signal!.addEventListener('abort', () => reject(new TypeError()), { once: true }))
  })
  const { fiber, service } = await env.load()
  assert.equal((await service.status()).state, 'off')
  assert.equal(count, 0)
  const before = env.reads
  const checks = [service.checkUpdate(), service.checkUpdate()]
  assert.equal(count, 1)
  assert.equal(env.reads, before)
  await fiber.dispose()
  for (const result of await Promise.all(checks)) assert.deepEqual(result, { state: 'error', reason: 'timeout' })
})

test('local management: disabled by default, no identity until needed', async t => {
  const { home, load } = await setup(t)
  const { service } = await load()
  assert.deepEqual(remoteMethods(service).map(m => m.method).sort(), descriptors.map(m => m.method).sort())
  assert.deepEqual(await service.status(), { state: 'off' })
  assert.deepEqual(await service.test(), { state: 'unconfigured' })
  await assert.rejects(service.createInvite(), /not running/)
  assert.deepEqual(await readdir(home), [])
})

async function seeded(path: string) {
  const store = await HostStore.open(path)
  for (const key of ['one', 'two']) await store.add({ key, name: 'Phone', pairedAt: new Date().toISOString() })
  return store
}

function interruptOwner({ home, path }: Awaited<ReturnType<typeof setup>>, action: 'start' | 'pair' | 'revoke' | 'pending' = 'start') {
  const entry = fileURLToPath(new URL('./fixtures/owner.ts', import.meta.url))
  // Do not pass the test runner's environment or flags to the independent owner.
  const child = spawnSync(process.execPath, [entry, path, action], {
    cwd: home, env: { DSH_HOME: home }, stdio: 'inherit', timeout: 10_000, windowsHide: true,
  })
  assert.ifError(child.error)
  assert.equal(child.status, 0, 'the owner must finish writing before the Host restarts')
}

async function legacySession(path: string) {
  const { hostId } = (await seeded(path)).identity
  await writeFile(`${path}.guard`, JSON.stringify({ hostId, review: true }), { flag: 'wx' })
  return hostId
}

test('offline revocation needs no relay key or registration, targets one Host and survives reload', async t => {
  const env = await setup(t)
  const store = await seeded(env.path)
  const { hostId } = store.identity
  const { service, fiber } = await env.load(false)
  const off = await service.status()
  assert.equal(off.state, 'off')
  assert.equal(off.hostId, hostId)
  assert.deepEqual(off.devices?.map(d => d.connections), [0, 0])
  assert.doesNotMatch(JSON.stringify(off), /privateKey|signing|noise|accessKey/)
  await assert.rejects(service.revoke('one', 'different-host'), /Refresh/)
  await assert.rejects(service.revoke('missing', hostId), /Refresh/)
  const next = await service.revoke('one', hostId)
  assert.equal(next.state, 'off')
  assert.deepEqual(next.devices?.map(d => d.key), ['two'])
  await fiber.dispose()
  const reopened = await env.load(false)
  assert.deepEqual((await reopened.service.status()).devices?.map(d => d.key), ['two'])
  assert.equal(env.reads, 0)
  assert.equal((await HostStore.existing(env.path))?.recovery, undefined)
})

for (const [action, keys] of [
  ['start', ['one', 'two']],
  ['pair', ['one', 'two', 'three']],
  ['revoke', ['two']],
] as const) {
  test(`automatic recovery registers the same Host with the last committed devices after ${action}`, async t => {
    const env = await setup(t)
    const { hostId } = (await seeded(env.path)).identity
    interruptOwner(env, action)
    env.update(JSON.stringify({ relay: env.relay, accessKey: ACCESS_KEY }))
    const { service, fiber } = await env.load(true)
    const status = await service.status()
    assert.equal(status.state, 'on')
    assert.equal(status.restored, true)
    assert.equal(status.hostId, hostId)
    assert.deepEqual(status.devices.map(d => d.key), keys)
    await until(async () => {
      const current = await service.status()
      return current.state === 'on' && current.link.state === 'online'
    }, 'registration after recovery')
    await fiber.dispose()
    assert.equal((await HostStore.existing(env.path))?.recovery, undefined)
  })
}

test('an interrupted Host stays off without reading credentials when disabled', async t => {
  const env = await setup(t)
  const { hostId } = (await seeded(env.path)).identity
  interruptOwner(env)
  env.update(JSON.stringify({ relay: env.relay, accessKey: ACCESS_KEY }))
  const { service } = await env.load(false)
  const status = await service.status()
  assert.equal(status.state, 'off')
  assert.equal(status.hostId, hostId)
  assert.deepEqual(status.devices?.map(d => d.key), ['one', 'two'])
  assert.equal((await service.retry()).state, 'off')
  assert.equal(env.reads, 0)
})

test('exit immediately after blocking a live device cannot restore it on restart', async t => {
  const env = await setup(t)
  const { hostId } = (await seeded(env.path)).identity
  interruptOwner(env, 'pending')
  env.update(JSON.stringify({ relay: env.relay, accessKey: ACCESS_KEY }))
  const first = await env.load(true)
  const paused = await first.service.status()
  assert.equal(paused.state, 'paused')
  assert.equal(paused.reason, 'removal')
  assert.equal(paused.pendingRemoval, 'one')
  assert.equal(paused.reviewToken, undefined)
  assert.equal((await first.service.retry()).state, 'paused')
  assert.equal(env.reads, 0)
  await first.fiber.dispose()
  const off = await env.load(false)
  assert.equal((await off.service.recover(hostId)).state, 'off')
  await off.fiber.dispose()
  const resumed = await env.load(true)
  assert.deepEqual((await resumed.service.status()).devices?.map(d => d.key), ['two'])
})

test('a device list changed during a run cannot bypass review through a normal shutdown', async t => {
  const env = await setup(t)
  const owner = await seeded(env.path)
  await owner.arm()
  const stored = JSON.parse(await readFile(env.path, 'utf8'))
  stored.devices.pop()
  await writeFile(env.path, JSON.stringify(stored))
  await owner.disarm()
  env.update(JSON.stringify({ relay: env.relay, accessKey: ACCESS_KEY }))
  const { service } = await env.load(true)
  const review = await service.status()
  assert.equal(review.state, 'paused')
  assert.ok(review.reviewToken)
  assert.deepEqual(review.devices.map(d => d.key), ['one'])
  assert.equal(env.reads, 0)
})

test('a stale review cannot clear a newer revocation for the same device list', async t => {
  const env = await setup(t)
  const hostId = await legacySession(env.path)
  const { service } = await env.load(true)
  const review = await service.status()
  assert.equal(review.state, 'paused')
  assert.ok(review.reviewToken)
  const guard = `${env.path}.guard`
  const pending = JSON.stringify({ hostId, review: false, key: 'one' })
  await writeFile(guard, pending)
  await assert.rejects(service.resume(hostId, review.reviewToken))
  assert.equal(await readFile(guard, 'utf8'), pending)
  assert.equal(env.reads, 0)
})

test('two contenders for one interrupted run cannot both register', async t => {
  const env = await setup(t)
  await seeded(env.path)
  interruptOwner(env)
  const stores = await Promise.all([HostStore.open(env.path), HostStore.open(env.path)])
  const outcomes = await Promise.allSettled(stores.map(store => store.arm()))
  assert.equal(outcomes.filter(o => o.status === 'fulfilled' && o.value).length, 1)
  assert.equal((await HostStore.open(env.path)).occupied, true)
  await Promise.all(stores.map(store => store.disarm()))
  assert.equal((await HostStore.open(env.path)).recovery, undefined)
})

test('an offline diagnostic never displaces a Host started after settings were opened', async t => {
  const env = await setup(t)
  const owner = await seeded(env.path)
  env.update(JSON.stringify({ relay: env.relay, accessKey: ACCESS_KEY }))
  const { service } = await env.load(false)
  assert.equal((await service.status()).state, 'off')
  const events: LinkState[] = []
  const active = new RelayLink({ relay: env.relay, identity: owner.identity, credential: withKey(),
    accept: () => assert.fail(), onState: state => events.push(state) })
  await owner.arm()
  try {
    active.start()
    await until(() => events.at(-1)?.state === 'online', 'other owner registered')
    assert.deepEqual(await service.test(), { state: 'reached', link: { state: 'online' } })
    assert.equal((await HostStore.open(env.path)).occupied, true)
    assert.equal(events.at(-1)?.state, 'online')
  } finally { active.stop(); await owner.disarm() }
})

test('a live owner blocks takeover until retry observes its clean release', async t => {
  const env = await setup(t)
  const owner = await seeded(env.path)
  await owner.arm()
  env.update(JSON.stringify({ relay: env.relay, accessKey: ACCESS_KEY }))
  const { service } = await env.load(true)
  const busy = await service.status()
  assert.equal(busy.state, 'paused')
  assert.equal(busy.reason, 'busy')
  assert.equal(busy.reviewToken, undefined)
  await assert.rejects(service.resume(owner.identity.hostId, 'invalid'))
  await assert.rejects(service.revoke('two', owner.identity.hostId))
  assert.equal((await service.retry()).state, 'paused')
  assert.equal(env.reads, 0)
  await owner.remove('one')
  await owner.disarm()
  const released = await service.retry()
  assert.equal(released.state, 'on')
  assert.equal(released.hostId, owner.identity.hostId)
  assert.deepEqual(released.devices.map(d => d.key), ['two'])
  assert.notEqual(released.restored, true)
})

test('a truncated recovery record reports a storage failure before reading credentials', async t => {
  const env = await setup(t)
  await seeded(env.path)
  const guard = `${env.path}.guard`
  await writeFile(guard, '{', { flag: 'wx' })
  env.update(JSON.stringify({ relay: env.relay, accessKey: ACCESS_KEY }))
  const { service } = await env.load(true)
  const status = await service.status()
  assert.equal(status.state, 'failed')
  assert.equal(status.reason, 'storage')
  assert.equal((await service.retry()).state, 'failed')
  assert.equal(env.reads, 0)
  assert.equal(await readFile(guard, 'utf8'), '{')
})

test('a manual device change requires confirmation of the exact list shown', async t => {
  const env = await setup(t)
  const { hostId } = (await seeded(env.path)).identity
  interruptOwner(env)
  const state = JSON.parse(await readFile(env.path, 'utf8'))
  state.devices[0].key = 'three'
  await writeFile(env.path, JSON.stringify(state))
  env.update(JSON.stringify({ relay: env.relay, accessKey: ACCESS_KEY }))
  const first = await env.load(true)
  const changed = await first.service.status()
  assert.equal(changed.state, 'paused')
  assert.equal(changed.reason, 'changed')
  assert.ok(changed.reviewToken)
  assert.deepEqual(changed.devices.map(d => d.key), ['three', 'two'])
  assert.equal((await first.service.retry()).state, 'paused')

  // Replace a key without changing the device count while the review is open.
  state.devices[0].key = 'four'
  await writeFile(env.path, JSON.stringify(state))
  await assert.rejects(first.service.resume(hostId, changed.reviewToken))
  assert.equal(env.reads, 0)
  await first.fiber.dispose()
  const { service } = await env.load(true)
  const current = await service.status()
  assert.equal(current.state, 'paused')
  assert.equal(current.reason, 'changed')
  assert.ok(current.reviewToken)
  await assert.rejects(service.resume(hostId, changed.reviewToken))
  const confirmed = await service.resume(hostId, current.reviewToken)
  assert.equal(confirmed.state, 'on')
  assert.deepEqual(confirmed.devices.map(d => d.key), ['four', 'two'])
})

test('a legacy session needs one local confirmation for the correct Host and review token', async t => {
  const env = await setup(t)
  const hostId = await legacySession(env.path)
  env.update(JSON.stringify({ relay: env.relay, accessKey: ACCESS_KEY }))
  const { service, fiber } = await env.load(true)
  const paused = await service.status()
  assert.equal(paused.state, 'paused')
  assert.equal(paused.reason, 'review')
  assert.ok(paused.reviewToken)
  await assert.rejects(service.resume('stale-host', paused.reviewToken))
  await assert.rejects(service.resume(hostId, ''))
  await assert.rejects(service.resume(hostId, 'invalid'))
  assert.equal(env.reads, 0)
  assert.equal((await service.resume(hostId, paused.reviewToken)).state, 'on')
  await assert.rejects(service.resume(hostId, paused.reviewToken))
  await fiber.dispose()
  const next = await env.load(true)
  const clean = await next.service.status()
  assert.equal(clean.state, 'on')
  assert.notEqual(clean.restored, true)
})

test('interrupted legacy sessions stay paused across credential changes until the owner reviews devices offline', async t => {
  const env = await setup(t)
  const hostId = await legacySession(env.path)
  const original = await env.load(true)
  env.update(JSON.stringify({ relay: env.relay, accessKey: ACCESS_KEY }))
  assert.equal((await original.service.retry()).state, 'paused')
  assert.equal((await original.service.test()).state, 'unconfigured')
  await assert.rejects(original.service.recover(hostId), /Turn remote access off/)
  await original.fiber.dispose()
  assert.equal(env.reads, 0)
  const off = await env.load(false)
  const review = await off.service.status()
  assert.equal(review.state, 'paused')
  assert.equal(review.reason, 'review')
  await assert.rejects(off.service.resume(hostId, review.reviewToken ?? 'invalid'))
  assert.equal((await off.service.revoke('one', hostId)).state, 'paused')
  await assert.rejects(off.service.recover('stale-host'), /Refresh/)
  assert.equal((await off.service.recover(hostId)).state, 'off')
  assert.equal(env.reads, 0)
  await off.fiber.dispose()
  const resumed = await env.load(true)
  const snapshot = await resumed.service.status()
  assert.equal(snapshot.state, 'on')
  assert.deepEqual(snapshot.devices?.map(d => d.key), ['two'])
  await resumed.fiber.dispose()
  assert.equal((await HostStore.existing(env.path))?.recovery, undefined)
})

test('arming never overwrites a pre-existing recovery record and can retry after a clean release', async t => {
  const env = await setup(t)
  const first = await seeded(env.path)
  const next = (await HostStore.existing(env.path))!
  await first.arm()
  const marker = await readFile(`${env.path}.guard`, 'utf8')
  assert.doesNotMatch(marker, /privateKey|noise|accessKey/)
  await assert.rejects(next.arm(), { code: 'EEXIST' })
  assert.ok((await readFile(`${env.path}.guard`, 'utf8')) === marker)
  await first.disarm()
  await next.arm()
  await next.disarm()
  assert.equal((await HostStore.existing(env.path))?.recovery, undefined)
})

test('stale device snapshots cannot restore a removed device or replace a different identity', async t => {
  const env = await setup(t)
  const current = await seeded(env.path)
  const stale = (await HostStore.existing(env.path))!
  await current.remove('two')
  await assert.rejects(stale.arm(), /verification failed/)
  await assert.rejects(stale.remove('one'), /verification failed/)
  const saved = (await HostStore.existing(env.path))!
  assert.deepEqual(saved.devices.map(d => d.key), ['one'])
  assert.equal(saved.recovery, undefined)
  const other = await seeded(join(env.home, 'other', 'state.json'))
  assert.ok(env.path.startsWith(join(env.home, 'plugins', 'clean-remote')))
  await rename(env.path, `${env.path}.previous`)
  await rename(join(env.home, 'other', 'state.json'), env.path)
  await assert.rejects(saved.remove('two'), /verification failed/)
  await assert.rejects(saved.recover(), /verification failed/)
  assert.equal((await HostStore.existing(env.path))?.identity.hostId, other.identity.hostId)
})

test('an unavailable offline marker keeps access suspended and can be retried without credentials', async t => {
  const env = await setup(t)
  const { hostId } = (await seeded(env.path)).identity
  const { service } = await env.load(false)
  assert.equal((await service.status()).state, 'off')
  const guard = `${env.path}.guard`
  assert.ok(guard.startsWith(join(env.home, 'plugins', 'clean-remote')))
  await mkdir(guard)
  try {
    const blocked = await service.revoke('one', hostId)
    assert.equal(blocked.state, 'paused')
    assert.equal(blocked.reason, 'removal')
    assert.equal(blocked.pendingRemoval, 'one')
    await assert.rejects(service.recover(hostId), /Could not verify/)
    assert.equal((await service.retry()).state, 'paused')
  } finally { await rmdir(guard) }
  assert.equal((await service.recover(hostId)).state, 'off')
  assert.deepEqual((await HostStore.existing(env.path))!.devices.map(d => d.key), ['two'])
  assert.equal(env.reads, 0)
})

test('a failed device write stops service, survives reload and can be retried only while off', async t => {
  const env = await setup(t)
  const { hostId } = (await seeded(env.path)).identity
  env.update(JSON.stringify({ relay: env.relay, accessKey: ACCESS_KEY }))
  const active = await env.load(true)
  assert.equal((await active.service.status()).state, 'on')
  // Only obstruct the state destination within the disposable test home.
  assert.ok(env.path.startsWith(join(env.home, 'plugins', 'clean-remote')))
  const saved = `${env.path}.saved`
  await rename(env.path, saved)
  await mkdir(env.path)
  try {
    const status = await active.service.revoke('one', hostId)
    assert.equal(status.state, 'paused')
    assert.equal(status.reason, 'removal')
    assert.equal(status.pendingRemoval, 'one')
    assert.equal((await active.service.retry()).state, 'paused')
    await assert.rejects(active.service.resume(hostId, 'invalid'))
    await assert.rejects(active.service.createInvite(), /not running/)
    await assert.rejects(active.service.recover(hostId), /Turn remote access off/)
  } finally {
    await rmdir(env.path)
    await rename(saved, env.path)
  }
  await active.fiber.dispose()
  const before = env.reads
  const restart = await env.load(true)
  const paused = await restart.service.status()
  assert.equal(paused.state, 'paused')
  assert.equal(paused.reason, 'removal')
  assert.equal(paused.pendingRemoval, 'one')
  assert.equal(paused.reviewToken, undefined)
  // @ts-expect-error A missing argument must never match the absent removal token.
  await assert.rejects(restart.service.resume(hostId))
  await assert.rejects(restart.service.resume(hostId, 'invalid'))
  assert.equal((await restart.service.retry()).state, 'paused')
  assert.equal(env.reads, before)
  await restart.fiber.dispose()
  const off = await env.load(false)
  const done = await off.service.recover(hostId)
  assert.equal(done.state, 'off')
  assert.deepEqual(done.devices?.map(d => d.key), ['two'])
  assert.equal(env.reads, before)
  await off.fiber.dispose()
  assert.deepEqual((await HostStore.existing(env.path))?.devices.map(d => d.key), ['two'])
})

test('DSH schema exposes whole-second defaults and rejects out-of-range timing writes', () => {
  const config = Devices.Config({})
  assert.equal(config.relayTimeoutSec.get(), 10)
  assert.equal(config.authTimeoutSec.get(), 20)
  assert.equal(config.retrySec.get(), 0)
  for (const change of [{ relayTimeoutSec: 2 }, { retrySec: -1 }, { retrySec: 121 }, { authTimeoutSec: 3.9 }, { authTimeoutSec: 121 }]) {
    assert.throws(() => Devices.Config(change))
  }
})

test('diagnostics expose only the HTTP deadline, distinguish a bad response and stop when the service is disposed', async t => {
  const { load, update } = await setup(t)
  const server = createServer((_req, response) => { if (respond) response.writeHead(503).end() })
  let respond = true
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  const relay = `http://127.0.0.1:${(server.address() as { port: number }).port}/`
  update(JSON.stringify({ relay, accessKey: ACCESS_KEY }))
  const { service, fiber } = await load(false, relay, { relayTimeoutSec: 3 })
  assert.deepEqual(await service.test(), { state: 'unreachable', reason: 'http' })
  respond = false
  const start = Date.now()
  const check = service.test()
  await until(async () => !!(await service.status()).check, 'health progress')
  const progress = (await service.status()).check!
  assert.deepEqual(Object.keys(progress).sort(), ['deadline', 'stage'])
  assert.equal(progress.stage, 'http')
  assert.ok(progress.deadline >= start + 3000 && progress.deadline <= Date.now() + 3000)
  assert.deepEqual(await check, { state: 'unreachable', reason: 'timeout' })
  const interrupted = service.test()
  await until(async () => !!(await service.status()).check, 'second probe')
  await fiber.dispose()
  await interrupted
  assert.equal((await service.status()).check, undefined)
})

test('do not forward stale, unbound, malformed or short credentials; cleanly rotate and stop', async t => {
  const { load, relay, update, home } = await setup(t)
  const { fiber, service } = await load(true)
  for (const value of [ACCESS_KEY, JSON.stringify({ relay, accessKey: 'short' }), JSON.stringify({ relay: relay + 'other/', accessKey: ACCESS_KEY })]) {
    update(value)
    assert.equal((await service.status()).state, 'off')
    assert.deepEqual(await service.test(), { state: 'unconfigured' })
  }
  assert.deepEqual(await readdir(home), [])
  update(JSON.stringify({ relay, accessKey: ACCESS_KEY }))
  await until(async () => {
    const s = await service.status()
    return s.state === 'on' && s.link.state === 'online'
  }, 'registered')
  const s = await service.createInvite()
  assert.ok(s.state === 'on' && s.invite?.link.startsWith(relay + '#'))
  assert.ok(!JSON.stringify(s).includes(ACCESS_KEY))
  assert.deepEqual(await service.test(), { state: 'reached', link: { state: 'online' } })
  const cleared = await service.cancelInvite()
  assert.ok(cleared.state === 'on' && !cleared.invite)
  update(undefined)
  assert.equal((await service.status()).state, 'off')
  await fiber.dispose()
  assert.deepEqual(await readdir(join(home, 'plugins')), ['clean-remote'])
})

test('a change of relay creates a new identity, returning restores only that relay’s identity', async t => {
  const { load, update, relay } = await setup(t)
  const other = await startRelay(t)
  const idFor = async (address: string) => {
    update(JSON.stringify({ relay: address, accessKey: ACCESS_KEY }))
    const { fiber, service } = await load(true, address)
    const state = await service.status()
    assert.ok(state.state === 'on')
    await fiber.dispose()
    return state.hostId
  }
  const first = await idFor(relay)
  assert.notEqual(first, await idFor(other))
  assert.equal(first, await idFor(relay))
})

test('relay health and key admission are separate; a probe leaves the service off', async t => {
  const { load, relay, update, home } = await setup(t)
  const { service } = await load(false)
  update(JSON.stringify({ relay, accessKey: ACCESS_KEY + 'invalid' }))
  const result = await service.test()
  assert.ok(result.state === 'reached' && result.link.state === 'refused')
  update(JSON.stringify({ relay, accessKey: ACCESS_KEY }))
  const both = await Promise.all([service.test(), service.test()])
  for (const r of both) assert.deepEqual(r, { state: 'reached', link: { state: 'online' } })
  assert.equal((await service.status()).state, 'off')
  assert.deepEqual(await readdir(home), [], 'no long-term identity for a test')
})
