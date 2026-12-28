/** Run inside DSH Node. No profile or real credentials. Only --check-github opts into public requests. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire, registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseEnv } from 'node:util'
import { gunzipSync } from 'node:zlib'

const root = process.argv[2] ? resolve(process.argv[2]) : fileURLToPath(new URL('../', import.meta.url))
const install = process.env.DSH_INSTALL_DIR
if (!install) throw new Error('Set DSH_INSTALL_DIR to the installed @deepseek-ai/dsh package directory')
const dsh = createRequire(resolve(install, 'package.json'))
const runtime = dsh('./package.json')
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
assert.equal(pkg.name, '@ff-workcli/clean-remote')
assert.equal(pkg.private, true)
assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
assert.equal(pkg.exports['.'], './lib/index.js')
assert.equal(pkg.exports['./typert'], './lib/typert.js')
const patch = await readFile(join(root, pkg.dsh.bundle.patch), 'utf8')
assert.match(patch, /id: clean-remote\n/)
assert.ok(patch.includes(`name: '${pkg.name}'`))
assert.match(patch, /enabled: false\s*$/)
assert.equal(runtime.name, '@deepseek-ai/dsh')
const { evaluatePluginCompatibility } = dsh('@deepseek-ai/dsh-app-boot')
// Exercise both DSH admission paths, without a profile or exemptions.
const { engines, ...peersOnly } = pkg
assert.equal(engines.dsh, '>=0.3.0-rc.2')
for (const manifest of [pkg, peersOnly]) {
  for (const version of [runtime.version, '0.3.0-rc.2', '0.3.0-rc.3', '0.3.0-rc.4', '0.3.0', '0.3.1-rc.1', '0.4.0-alpha.1', '0.4.0', '1.0.0']) {
    assert.equal(evaluatePluginCompatibility(manifest, {}, version), undefined, version)
  }
  for (const version of ['0.2.9', '0.3.0-alpha.1', '0.3.0-rc.1']) {
    assert.equal(evaluatePluginCompatibility(manifest, {}, version)?.exempted, false, version)
  }
}
console.log(`PASS DSH ${runtime.version}: compatibility gate for ${pkg.engines.dsh}, including prerelease boundaries`)
const home = await mkdtemp(join(tmpdir(), 'selfhost-smoke-'))
process.env.DSH_HOME = home
const timeLimit = setTimeout(() => { console.error('DSH smoke deadline'); process.exit(1) }, 30_000)
const { Context } = dsh('@deepseek-ai/cordis')
const ctx = new Context()
const server = createServer()
let relay, phone, socket, hooks, detachEvents
const until = async check => {
  for (let i = 0; i < 250; i++) { if (await check()) return; await wait(20) }
  throw new Error('Local integration step timed out')
}

try {
  // Resolve peer modules from the tested Host, never from an old installed plugin.
  hooks = registerHooks({ resolve(specifier, context, next) {
    if (specifier.startsWith('@deepseek-ai/') && context.parentURL?.startsWith(pathToFileURL(join(root, 'lib')).href)) {
      return { shortCircuit: true, url: pathToFileURL(dsh.resolve(specifier)).href }
    }
    return next(specifier, context)
  } })
  const { default: Plugin } = await import(pathToFileURL(join(root, pkg.exports['.'])))
  const { TYPERT } = await import(pathToFileURL(join(root, pkg.exports['./typert'])))
  const { Relay } = await import('../src/relay/relay.ts')
  const { webClient } = await import('../src/relay/web.ts')
  const auth = await import('../src/protocol/auth.ts')
  const { Channel } = await import('../src/protocol/channel.ts')
  const { prologue } = await import('../src/protocol/noise.ts')
  const { RELAY_PATHS } = await import('../src/protocol/relay.ts')
  const { TunnelClient } = await import('../src/protocol/tunnel.ts')
  await new Promise((done, fail) => server.once('error', fail).listen(0, '127.0.0.1', done))
  const url = `http://127.0.0.1:${server.address().port}/smoke/`
  const privateDir = join(home, 'relay')
  const initialized = spawnSync(process.execPath, [join(root, 'lib/relay.js'), 'init', '--url', url, '--dir', privateDir, '--no-start'], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, timeout: 8000, encoding: 'utf8',
  })
  assert.equal(initialized.status, 0, 'packaged relay init failed')
  const { parseAccessFile } = await import('../src/protocol/access.ts')
  const { relayConfig } = await import('../src/relay/config.ts')
  const transfer = parseAccessFile(await readFile(join(privateDir, 'clean-remote.access.json'), 'utf8'))
  assert.ok(transfer && transfer.relay === url)
  assert.ok(!(initialized.stdout + initialized.stderr).includes(transfer.accessKey))
  // Server reads its environment, Host reads the separately exported credential.
  relay = new Relay(relayConfig(parseEnv(await readFile(join(privateDir, 'relay.env'), 'utf8'))).relay)
  const serve = webClient(join(root, 'lib/web'), url)
  server.on('request', (req, res) => void serve(req, res))
  server.on('upgrade', (req, connection, head) => relay.upgrade(req, connection, head) || connection.destroy())
  const sample = await fetch(url)
  assert.equal(sample.status, 200)
  assert.match(await sample.text(), /<base href="\/smoke\/">/)
  for (const name of ['sw.js', 'loader.js', 'preamble.js', 'licenses.txt', 'manifest.webmanifest', 'icon.svg', 'loader.css']) {
    const response = await fetch(url + name)
    assert.equal(response.status, 200, name)
    const text = await response.text()
    assert.ok(text.length > 50)
    if (name === 'licenses.txt') assert.match(text, /East China Normal University/)
  }
  console.log('PASS relay: packaged resources, attribution, prefixed base')
  const mount = async (name, cfg) => {
    const mod = dsh(`@deepseek-ai/${name}`)
    await ctx.plugin(mod.default ?? mod, cfg)
  }
  await mount('dsh-host-webserver', { host: '127.0.0.1', port: 0 })
  await mount('dsh-client-connection')
  await mount('dsh-typert-registry')
  await mount('dsh-api-remote-access')
  await mount('dsh-api-gateway')
  const distIndex = join(dirname(dsh.resolve('@deepseek-ai/dsh-web-frontend/package.json')), 'dist', 'index.html')
  await mount('dsh-host-frontend-static', { distIndex })
  ctx.provide('credentials', { resolve: async ref => {
    assert.equal(ref, 'FF_CLEAN_REMOTE_KEY')
    return { value: JSON.stringify(transfer) }
  } })
  // Real DSH settings controller with a deliberately offline model catalogue.
  ctx.provide('llm', { listProviders: () => [{ id: 'fixture', name: 'Local test' }],
    listModels: async () => [{ id: 'demo', name: 'Demo only' }], resolveModelInfo: async () => ({}) })
  ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'fixture', model: 'demo' }),
    saveSelection: () => assert.fail('default model write') })
  ctx.typert.register(dsh('@deepseek-ai/dsh-api-settings-controller/typert').TYPERT)
  await ctx.plugin(dsh('@deepseek-ai/dsh-api-settings-controller').ModelController)
  ctx.typert.register(dsh('@deepseek-ai/dsh-api-remote-access/typert').TYPERT)
  const sampleId = 'synthetic-session'
  const header = { id: sampleId, createdAt: 1, cwd: home }
  // Keep the session whose history we open at the very end of a long list.
  const records = Array.from({ length: 100 }, (_, i) => ({
    header: i === 0 ? header : { ...header, id: `${sampleId}-${i}`, createdAt: i + 1 },
  }))
  ctx.provide('sessions', { get: () => undefined })
  ctx.provide('agents', { get: () => undefined })
  ctx.provide('sessionQuery', {
    listSessions: async () => records,
    observeSession: async id => {
      assert.equal(id, sampleId)
      return { header, cursor: 0, inheritedEventCount: 0, events: [{ type: 'turn/start', seq: 0 }], [Symbol.dispose]() {} }
    },
  })
  ctx.provide('sessionProjections', {
    onEventChanged: () => () => {}, summaryKeys: () => [], getProjectionsFromCache: () => undefined, register: async () => ({}),
  })
  ctx.provide('workspaceRegistry', { get: () => undefined })
  ctx.provide('attachments', {})
  ctx.provide('fileUploads', { registerAgentResolver: () => () => {} })
  ctx.typert.register(dsh('@deepseek-ai/dsh-api-session-controller/typert').TYPERT)
  await mount('dsh-api-session-controller')
  const pendingAction = Promise.withResolvers()
  const issue = Promise.withResolvers()
  const agent = { id: sampleId }
  detachEvents = ctx.typertGateway.registerRemoteEvents(async function* (signal) {
    const end = new Promise(done => signal.addEventListener('abort', done, { once: true }))
    await Promise.race([issue.promise, end])
    if (signal.aborted) return
    yield {
      event: 'test/confirmation', context: { value: ctx, subject: agent, agentId: sampleId },
      request: { agent, label: 'synthetic decision only' }, resolve: pendingAction.resolve, reject: pendingAction.reject,
    }
    await end
  }, { home })
  ctx.typert.register(TYPERT)
  const prefs = { authTimeoutSec: 60, retrySec: 0 }
  const fiber = await ctx.plugin(Plugin, { enabled: true, relay: url, relayTimeoutSec: 30, ...prefs })
  const devices = ctx.get('cleanRemoteDevices')
  assert.ok(devices)
  await until(async () => (await devices.status()).link?.state === 'online')
  const api = ctx.connection.createSharedFetchHandler('/api')
  let id = 0
  const request = (method, args = {}) => ({ method: 'POST', url: '/api/' + method,
    headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(JSON.stringify({
      type: 'client-request', method, payload: { args }, rpcId: 'local-' + ++id,
    })) })
  const local = async (action, args) => {
    const req = request('cleanRemoteDevices/' + action, args)
    const res = await api.fetch(new Request('http://localhost' + req.url, req), ctx.connection.browserPeer)
    const result = (await res.json()).result
    assert.equal(result.ok, true, action + ': ' + result.error?.code)
    return result.value
  }
  if (process.argv[3] === '--check-github') {
    const release = await local('checkUpdate')
    console.log(`GitHub: running ${pkg.version}; stable ${release.latest ?? 'unknown'}; ${release.state}; compatible ${release.compatible ?? 'unknown'}`)
    assert.notEqual(release.state, 'error', release.reason)
    assert.equal(typeof release.compatible, 'boolean')
  }
  async function connectDevice(paired, device, withInvite) {
    socket = new WebSocket(url.replace('http:', 'ws:') + RELAY_PATHS.connect + paired.hostId)
    await new Promise((done, fail) => {
      socket.addEventListener('message', e => JSON.parse(e.data).t === 'open' ? done() : fail(new Error('not paired')), { once: true })
      socket.addEventListener('close', () => fail(new Error('closed')), { once: true })
    })
    phone = await Channel.connect(socket, paired.hostKey, prologue('relay', paired.hostId), AbortSignal.timeout(3000))
    phone.send(await auth.deviceAuth(device, phone.hash, withInvite ? { invite: paired.invite, name: 'Loopback' } : undefined))
    return (await phone.receive()).header
  }
  async function pairDevice(expected) {
    const { invite } = await local('createInvite')
    const paired = auth.parsePairingLink(new URL(invite.link).hash)
    assert.equal(new URL(invite.link).hash.split('.').length, 3)
    assert.equal(paired.timing, undefined)
    const device = await auth.generateDeviceKey()
    assert.equal((await connectDevice(paired, device, true)).t, 'pending')
    await until(async () => (await local('status')).pending.length === 1)
    const pending = (await local('status')).pending[0]
    assert.equal(pending.code, await auth.pairingCode(phone.hash))
    await local('decide', { key: pending.key, approved: true })
    const admitted = (await phone.receive()).header
    assert.equal(admitted.t, 'ready')
    assert.equal(admitted.host, 'DSH', 'a blank alias must not expose the system hostname')
    assert.deepEqual(admitted.timing, expected)
    return { paired, device, key: pending.key }
  }
  const first = await pairDevice(prefs)
  console.log('PASS DSH ' + runtime.version + ': packaged init, access-file parsing, local approval and encrypted device preferences')
  const revoked = Promise.withResolvers()
  const client = new TunnelClient(phone, revoked.resolve)
  const { createVolatile, updateVolatile } = dsh('@deepseek-ai/cosmokit')
  updateVolatile(fiber.effectiveConfig.retrySec, createVolatile(8))
  updateVolatile(fiber.effectiveConfig.authTimeoutSec, createVolatile(20))
  ctx.emit('loader/volatile-update')
  const refreshed = await local('createInvite')
  assert.equal(new URL(refreshed.invite.link).hash.split('.').length, 3)
  assert.equal(auth.parsePairingLink(new URL(refreshed.invite.link).hash).timing, undefined)
  assert.equal(refreshed.devices[0].connections, 1)
  await local('cancelInvite')
  await client.ping()
  console.log('PASS timing-only configuration update preserves the established encrypted connection')
  const page = await client.fetch({ method: 'GET', url: '/', headers: { 'accept-encoding': 'gzip' } })
  assert.equal(page.status, 200)
  const shell = gunzipSync(await page.arrayBuffer()).toString()
  assert.ok(shell.includes('__DSH_REMOTE_ACCESS__'), 'missing DSH page peer')
  assert.equal(shell.split('<style data-clean-remote-sidebar>').length, 2, 'expected a single touch sidebar style')
  assert.match(shell, /<style data-clean-remote-sidebar>[^<]*\[data-sidebar-list-area\][^<]*<\/style><\/head>/)
  console.log('PASS remote DSH document includes touch sidebar styles after encrypted gzip transfer')
  const asset = shell.match(/(?:src|href)="(?:\.\/|\/)?(assets\/[^"?]+\.js)"/)
  assert.ok(asset, 'no browser asset')
  const response = await client.fetch({ method: 'GET', url: '/' + asset[1] })
  assert.equal(response.status, 200)
  assert.ok((await response.arrayBuffer()).byteLength > 0)
  const invoke = async (name, args) => (await (await client.fetch(request(name, args))).json()).result
  const catalog = await invoke('models/catalog')
  assert.equal(catalog.ok, true, catalog.error?.code)
  assert.equal(catalog.value.groups[0].models[0].id, 'demo')
  const wrongMethod = { ...request('credentials/set'), url: '/api/models/catalog' }
  assert.equal((await (await client.fetch(wrongMethod)).json()).result.error.code, 'gateway/bad-request')
  for (const denied of ['workspace/updateEnvironment', 'models/initializeDefaultModel', 'credentials/describe', 'terminal/create', 'cleanRemoteDevices/status',
    'cleanRemoteDevices/revoke', 'cleanRemoteDevices/recover', 'cleanRemoteDevices/resume', 'cleanRemoteDevices/retry',
    'cleanRemoteDevices/checkUpdate', 'pluginManager/installBundle', 'permissionPresets/set']) {
    assert.equal((await invoke(denied)).error.code, 'remote-access/forbidden')
  }
  console.log('PASS encrypted DSH resource load + real ModelController; mutations and device administration denied')
  const sessions = await invoke('session/list', { _request: {} })
  assert.equal(sessions.ok, true, sessions.error?.code)
  assert.deepEqual(sessions.value.items.map(row => row.sessionId), records.map(row => row.header.id).reverse())
  assert.equal(sessions.value.items.at(-1).sessionId, sampleId)
  const historyArgs = { request: { address: { kind: 'session', sessionId: sampleId } } }
  const history = await invoke('session/events', historyArgs)
  assert.equal(history.ok, true, history.error?.code)
  assert.equal(history.value.cursor, 0)
  assert.equal(history.value.hasMore, false)
  assert.deepEqual(history.value.records.map(record => record.event.seq), [0])
  console.log('PASS session/list: all 100 synthetic sessions in order, last session history retrieved')
  assert.deepEqual(await invoke('session/page', historyArgs), history)
  console.log('PASS session/events: encrypted history read with cursor; legacy client obtains the same page')
  const events = new AbortController()
  const snapshot = client.openStream('remoteAccess/follow', { args: {} }, events.signal)
  assert.equal((await snapshot.next()).value.type, 'baseline')
  const stream = client.openStream('$events', { args: {} }, events.signal)
  const ready = (await stream.next()).value
  assert.equal(ready.type, 'ready')
  issue.resolve()
  const prompt = (await stream.next()).value
  assert.equal(prompt.type, 'waterfall')
  assert.equal(prompt.event, 'test/confirmation')
  const outcome = { kind: 'result', value: 'declined' }
  const reply = await invoke('$events/result', { clientId: ready.clientId, eventId: prompt.eventId, outcome })
  assert.equal(reply.ok, true, reply.error?.code)
  assert.deepEqual(await pendingAction.promise, outcome)
  events.abort()
  console.log('PASS real SessionController + synthetic record, permission snapshot and synthetic approval rejection over the real events channel')
  await local('revoke', { key: first.key, hostId: first.paired.hostId })
  assert.equal((await revoked.promise).t, 'revoked')
  assert.deepEqual((await local('status')).devices, [])
  const second = await pairDevice({ authTimeoutSec: 20, retrySec: 8 })
  updateVolatile(fiber.effectiveConfig.enabled, createVolatile(false))
  ctx.emit('loader/volatile-update')
  const offline = await local('status')
  assert.equal(offline.state, 'off')
  assert.equal(offline.devices.length, 1)
  assert.equal(offline.devices[0].key, second.key)
  const removed = await local('revoke', { key: second.key, hostId: offline.hostId })
  assert.equal(removed.state, 'off')
  assert.deepEqual(removed.devices, [])
  await until(() => phone.signal.aborted)
  updateVolatile(fiber.effectiveConfig.enabled, createVolatile(true))
  ctx.emit('loader/volatile-update')
  await until(async () => (await local('status')).link?.state === 'online')
  const former = await connectDevice(second.paired, second.device, false)
  assert.equal(former.t, 'rejected')
  assert.equal(former.reason, 'unknown-device')
  console.log('PASS local revocation while switched off; after re-enabling, prior authorization is rejected')
  const trusted = await pairDevice({ authTimeoutSec: 20, retrySec: 8 })
  await fiber.dispose()
  assert.equal(ctx.get('cleanRemoteDevices'), undefined)
  console.log('PASS active device revocation, service disposal')

  const store = join(home, 'plugins', 'clean-remote', createHash('sha256').update(url).digest('hex'), 'state.json')
  const owner = fileURLToPath(new URL('../test/fixtures/owner.ts', import.meta.url))
  const interrupted = spawnSync(process.execPath, [owner, store, 'start'], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'inherit', timeout: 8000, windowsHide: true,
  })
  assert.equal(interrupted.status, 0, 'interrupted owner fixture')
  const settings = { enabled: true, relay: url, ...prefs }
  const automatic = await ctx.plugin(Plugin, settings)
  await until(async () => (await local('status')).link?.state === 'online')
  assert.equal((await local('status')).restored, true)
  assert.equal((await connectDevice(trusted.paired, trusted.device, false)).t, 'ready')
  phone.close()
  assert.equal((await connectDevice(second.paired, second.device, false)).reason, 'unknown-device')
  await automatic.dispose()
  console.log('PASS automatic recovery reconnects the paired device without restoring revoked access')

  await writeFile(`${store}.guard`, JSON.stringify({ hostId: trusted.paired.hostId, review: true }), { flag: 'wx', mode: 0o600 })
  const legacy = await ctx.plugin(Plugin, settings)
  const review = await local('status')
  assert.equal(review.state, 'paused')
  assert.equal(review.reason, 'review')
  assert.equal((await local('retry')).state, 'paused')
  assert.equal((await local('resume', { hostId: review.hostId, reviewToken: review.reviewToken })).state, 'on')
  await until(async () => (await local('status')).link?.state === 'online')
  await legacy.dispose()
  console.log('PASS legacy review requires only one local confirmation and no settings toggle')
} finally {
  phone?.close()
  socket?.close()
  await detachEvents?.()
  await ctx.fiber.dispose()
  relay?.close()
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
  hooks?.deregister()
  await rm(home, { recursive: true, force: true })
  clearTimeout(timeLimit)
}
