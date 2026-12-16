import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { createServer } from 'node:http'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol'
import { ACCESS_KEY_REF, descriptors } from '../src/typert.ts'
import { ACCESS_KEY, startRelay, until } from './loopback.ts'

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
  const transaction = new AsyncLocalStorage<boolean>()
  const services = {
    webServer: { readResource: () => assert.fail('No request expected') },
    connection: { createPeer: () => assert.fail('No devices'), createSharedFetchHandler: () => ({}) },
    typertGateway: { wireStream: {} }, hmr: { executing: transaction },
    credentials: { async resolve(ref: string) {
      assert.equal(ref, ACCESS_KEY_REF)
      assert.equal(transaction.getStore(), undefined)
      return secret ? { value: secret } : undefined
    } },
  }
  for (const [name, value] of Object.entries(services)) root.provide(name, value)
  return {
    home, relay,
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

test('local management: seven methods, disabled by default, no identity until needed', async t => {
  const { home, load } = await setup(t)
  const { service } = await load()
  assert.deepEqual(remoteMethods(service).map(m => m.method).sort(), descriptors.map(m => m.method).sort())
  assert.deepEqual(await service.status(), { state: 'off' })
  assert.deepEqual(await service.test(), { state: 'unconfigured' })
  await assert.rejects(service.createInvite(), /not running/)
  assert.deepEqual(await readdir(home), [])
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
  const { load, relay, update } = await setup(t)
  const { service } = await load(false)
  update(JSON.stringify({ relay, accessKey: ACCESS_KEY + 'invalid' }))
  const result = await service.test()
  assert.ok(result.state === 'reached' && result.link.state === 'refused')
  update(JSON.stringify({ relay, accessKey: ACCESS_KEY }))
  const both = await Promise.all([service.test(), service.test()])
  for (const r of both) assert.deepEqual(r, { state: 'reached', link: { state: 'online' } })
  assert.equal((await service.status()).state, 'off')
})
