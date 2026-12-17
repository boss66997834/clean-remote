import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import {
  chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync,
  rmSync, statSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parseAccessFile } from '../../src/protocol/access.ts'
import { PROTOCOL } from '../../src/protocol/constants.ts'
import { hostIdOf, RELAY_PATHS, signRegistration } from '../../src/protocol/relay.ts'
import { ConfigurationError } from '../../src/relay/config.ts'
import { prepareRelay } from '../../src/relay/init.ts'

const entry = fileURLToPath(new URL('../../src/relay/main.ts', import.meta.url))
const relay = 'https://relay.test/remote/'
const allow = '--allow-non-loopback'
const start = (dir: string, url = relay) => ['init', '--url', url, '--dir', dir]
const init = (dir: string, url = relay) => [...start(dir, url), '--no-start']
const issue = (dir: string) => ['export', '--dir', dir]
const read = (path: string) => readFileSync(path, 'utf8')
const cli = (args: string[]) => spawnSync(process.execPath, [entry, ...args], { env: {}, encoding: 'utf8', timeout: 5000 })

function fixture(t: TestContext) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'clean-remote-init-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'private files'), web = join(root, 'web')
  mkdirSync(web, { mode: 0o700 })
  const run = (args: string[], env: NodeJS.ProcessEnv = {}) => prepareRelay(args, env, web)
  return { root, dir, web, run, envPath: join(dir, 'relay.env'), accessPath: join(dir, 'clean-remote.access.json') }
}

test('foreground init defaults to loopback, honors PORT and ignores inherited proxy trust', t => {
  const { dir, run } = fixture(t)
  const first = run(start(dir), { RELAY_CLIENT_IP_HEADER: 'X-Real-IP' }).config!
  assert.equal(first.host, '127.0.0.1')
  assert.equal(first.port, 8787)
  assert.equal(first.relay.address, undefined)
  for (const HOST of ['127.0.0.2', '::1', '::ffff:127.0.0.1', ' LocalHost ']) {
    const config = run(start(dir), { HOST, PORT: '0', RELAY_CLIENT_IP_HEADER: 'bad header' }).config!
    assert.equal(config.host, HOST === ' LocalHost ' ? '127.0.0.1' : HOST)
    assert.equal(config.port, 0)
    assert.equal(config.relay.address, undefined)
  }
})

test('foreground init rejects inherited non-loopback HOST before creating files; HTTPS opt-in is per start', t => {
  const { dir, envPath, run } = fixture(t)
  for (const HOST of ['0.0.0.0', '::', '192.0.2.10', '::ffff:192.0.2.10']) {
    assert.throws(() => run(start(dir), { HOST }), error => {
      assert.ok(error instanceof ConfigurationError)
      // Require a fixed diagnostic with no operator-controlled address or credentials.
      assert.ok(error.message === 'init requires a loopback HOST. Unset HOST or explicitly use --allow-non-loopback with an HTTPS --url.')
      return true
    })
  }
  const env = { HOST: '0.0.0.0', PORT: '9001', RELAY_CLIENT_IP_HEADER: 'X-Real-IP' }
  assert.throws(() => run([...start(dir, 'http://127.0.0.1:8787/'), allow], env), /HTTPS/)
  assert.ok(!existsSync(dir))

  const args = [...start(dir), allow]
  const config = run(args, env).config!
  assert.equal(config.host, env.HOST)
  assert.equal(config.port, 9001)
  assert.equal(config.relay.address, undefined)
  assert.ok(read(envPath) === `RELAY_URL=${relay}\nRELAY_ACCESS_KEYS=${config.relay.accessKeys[0]}\n`)
  assert.throws(() => run(start(dir), env), /--allow-non-loopback/)
  assert.equal(run(args).config?.host, '127.0.0.1')
})

test('init --no-start and export ignore listener settings without granting future permission', t => {
  const { dir, accessPath, run } = fixture(t)
  const env = { HOST: '::', PORT: 'invalid', RELAY_CLIENT_IP_HEADER: 'bad header' }
  assert.equal(run(init(dir), env).config, undefined)
  const original = read(accessPath)
  unlinkSync(accessPath)
  assert.equal(run(issue(dir), env).config, undefined)
  assert.ok(read(accessPath) === original)
  assert.throws(() => run(start(dir), env), /--allow-non-loopback/)
})

test('init --no-start creates a private pair once; only export reissues a removed transfer file', t => {
  const { dir, run, envPath, accessPath } = fixture(t)
  const first = cli(init(dir, 'HTTPS://RELAY.test:443/remote'))
  assert.equal(first.status, 0)
  if (process.platform === 'win32') assert.match(first.stderr, /ACL/)
  assert.deepEqual(readdirSync(dir).sort(), ['clean-remote.access.json', 'relay.env'])
  const text = read(accessPath), env = read(envPath)
  const access = parseAccessFile(text)
  assert.ok(access && access.relay === relay)
  assert.ok(/^[A-Za-z0-9_-]{43}$/.test(access.accessKey) && Buffer.from(access.accessKey, 'base64url').length === 32)
  assert.ok(env === `RELAY_URL=${relay}\nRELAY_ACCESS_KEYS=${access.accessKey}\n`)
  assert.ok(!(first.stdout + first.stderr).includes(access.accessKey))
  if (process.platform !== 'win32') {
    assert.equal(statSync(dir).mode & 0o777, 0o700)
    for (const path of [envPath, accessPath]) assert.equal(statSync(path).mode & 0o777, 0o600)
  }

  const versions = () => [envPath, accessPath].map(path => statSync(path, { bigint: true }).mtimeNs)
  const before = versions()
  assert.equal(run(init(dir)).config, undefined)
  assert.throws(() => run(init(dir, 'https://other.test/')), /do not match/)
  assert.throws(() => run(issue(dir)), /already exists/)
  assert.deepEqual(versions(), before)
  assert.ok(read(envPath) === env && read(accessPath) === text)

  unlinkSync(accessPath)
  const reused = run(start(dir), { PORT: '0' }).config
  assert.ok(reused?.port === 0 && reused.relay.accessKeys[0] === access.accessKey)
  assert.ok(!existsSync(accessPath))
  const exported = cli(issue(dir))
  assert.equal(exported.status, 0)
  assert.ok(!(exported.stdout + exported.stderr).includes(access.accessKey))
  assert.ok(read(envPath) === env && read(accessPath) === text)
})

test('competing initializations publish one complete, consistent pair without overwrites', async t => {
  const { dir, envPath, accessPath } = fixture(t)
  const urls = [relay, 'https://other.test/']
  const statuses = await Promise.all(urls.map(async url => {
    const child = spawn(process.execPath, [entry, ...init(dir, url)], { env: {}, stdio: 'ignore', timeout: 5000 })
    const [code] = await once(child, 'close')
    return code
  }))
  assert.deepEqual(statuses.toSorted(), [0, 2])
  const access = parseAccessFile(read(accessPath))!
  assert.equal(access.relay, urls[statuses.indexOf(0)])
  assert.ok(read(envPath) === `RELAY_URL=${access.relay}\nRELAY_ACCESS_KEYS=${access.accessKey}\n`)
  assert.deepEqual(readdirSync(dir).sort(), ['clean-remote.access.json', 'relay.env'])
})

test('unknown, repeated and unsafe arguments fail without echoing values or creating credentials', t => {
  const { dir, run } = fixture(t)
  const marker = 'example-input-not-for-diagnostics'
  for (const args of [
    ['start'], ['init', '--dir', dir], [...init(dir), '--no-start'], [...init(dir), '--dir', dir],
    [...start(dir), allow, allow], [...init(dir), allow], [...issue(dir), allow],
    [...issue(dir), '--url', relay], [...issue(dir), '--no-start'], init(dir, `https://relay.test/?token=${marker}`),
    init(dir, 'http://remote.test/'), [...init(dir), `--${marker}`],
  ]) assert.throws(() => run(args), ConfigurationError)
  assert.throws(() => run(init(dir), { RELAY_ACCESS_KEYS: marker }), ConfigurationError)
  assert.throws(() => run(issue(dir)), ConfigurationError)
  const failed = cli([...init(dir), `--${marker}`])
  assert.equal(failed.status, 2)
  assert.ok(!(failed.stdout + failed.stderr).includes(marker))
  assert.ok(!existsSync(dir))
})

test('missing, malformed, conflicting and multi-key configurations never trigger a replacement key or an arbitrary export', t => {
  const { dir, envPath, accessPath, run } = fixture(t)
  run(init(dir))
  const original = read(envPath), originalAccess = read(accessPath)
  unlinkSync(envPath)
  assert.throws(() => run(init(dir)), ConfigurationError)
  assert.ok(!existsSync(envPath) && read(accessPath) === originalAccess)
  writeFileSync(envPath, original, { mode: 0o600 })
  writeFileSync(accessPath, 'broken')
  assert.throws(() => run(init(dir)), ConfigurationError)
  assert.equal(read(accessPath), 'broken')
  unlinkSync(accessPath)
  for (const text of ['', 'x'.repeat(4097), original + 'PORT=1234\n', original + original, `RELAY_URL=${relay}\nRELAY_ACCESS_KEYS=short\n`]) {
    writeFileSync(envPath, text)
    for (const args of [init(dir), issue(dir)]) assert.throws(() => run(args), ConfigurationError)
    assert.ok(read(envPath) === text && !existsSync(accessPath))
  }
  const multiple = `${original.trimEnd()},${'b'.repeat(43)}\n`
  writeFileSync(envPath, multiple)
  assert.equal(run(start(dir)).config?.relay.accessKeys.length, 2)
  assert.throws(() => run(issue(dir)), /exactly one/)
  assert.ok(read(envPath) === multiple && !existsSync(accessPath))
})

test('reject a missing directory below the physical web root before creating any parents', t => {
  const { root, web } = fixture(t)
  const alias = join(root, 'web-alias')
  symlinkSync(web, alias, 'junction')
  const parent = join(web, 'existing')
  mkdirSync(parent)
  const check = (base: string) => {
    assert.throws(() => prepareRelay(init(join(base, 'web', 'existing', 'sub', 'nested')), {}, alias), ConfigurationError)
    assert.deepEqual(readdirSync(parent), [], 'a refused location must not leave even an empty directory')
  }
  check(realpathSync.native(root))
  if (process.platform !== 'win32') return
  // Ask Windows for the short spelling without interpolating the path into a command.
  const short = spawnSync('cmd.exe', ['/d', '/u', '/c', 'for %I in (.) do @echo %~fsI'], {
    cwd: root, windowsVerbatimArguments: true, windowsHide: true, encoding: 'utf16le', timeout: 5000,
  })
  assert.equal(short.status, 0)
  const alternate = short.stdout.trim()
  assert.equal(realpathSync.native(alternate), realpathSync.native(root))
  if (alternate.toLowerCase() === realpathSync.native(root).toLowerCase()) t.diagnostic('No distinct 8.3 spelling on this volume')
  else check(alternate)
})

test('reject web roots, directory links, linked credentials and permissive POSIX modes', t => {
  const { root, web, dir, envPath, accessPath, run } = fixture(t)
  for (const path of [web, join(web, 'sub')]) assert.throws(() => run(init(path)), ConfigurationError)
  assert.deepEqual(readdirSync(web), [])
  const alias = join(root, 'alias')
  symlinkSync(web, alias, 'junction')
  assert.throws(() => run(init(join(alias, 'nested'))), ConfigurationError)
  assert.throws(() => prepareRelay(init(join(web, 'sub')), {}, alias), ConfigurationError)
  assert.deepEqual(readdirSync(web), [])
  run(init(dir))
  unlinkSync(accessPath)
  linkSync(envPath, accessPath)
  assert.throws(() => run(init(dir)), ConfigurationError)
  unlinkSync(accessPath)
  if (process.platform !== 'win32') {
    symlinkSync(envPath, accessPath)
    assert.throws(() => run(issue(dir)), ConfigurationError)
    unlinkSync(accessPath)
    chmodSync(envPath, 0o644)
    assert.throws(() => run(issue(dir)), ConfigurationError)
    chmodSync(envPath, 0o600)
    chmodSync(dir, 0o755)
    assert.throws(() => run(issue(dir)), ConfigurationError)
  }
})

test('bundled foreground init serves loopback, accepts a signed registration with the transfer file and never serves either file', async t => {
  const { dir, accessPath } = fixture(t)
  const bundle = fileURLToPath(new URL('../../lib/relay.js', import.meta.url))
  const child = spawn(process.execPath, [bundle, ...start(dir)], { env: { PORT: '0' } })
  const closed = once(child, 'close')
  t.after(async () => { child.kill(); await closed })
  let logs = ''
  child.stderr.on('data', chunk => { logs += chunk })
  child.stdout.on('data', chunk => { logs += chunk })
  const signal = AbortSignal.timeout(5000)
  const [startup] = await once(child.stdout, 'data', { signal })
  const { port } = JSON.parse(String(startup).slice(String(startup).indexOf('{')))
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65535)
  const expected = 'clean-remote: Created relay.env and clean-remote.access.json. Transfer only the JSON file over a secure channel.'
  assert.ok(String(startup).trimEnd() === `${expected} HTTP listener ready. ${JSON.stringify({ port })}`)
  const access = parseAccessFile(read(accessPath))!
  const base = `http://127.0.0.1:${port}/remote/`
  assert.equal(await (await fetch(`${base}healthz`, { signal })).text(), 'ok')
  for (const path of ['', 'loader.js', 'relay.env', 'clean-remote.access.json', 'private%20files/relay.env']) {
    const response = await fetch(base + path, { signal })
    assert.equal(response.status, path === '' || path === 'loader.js' ? 200 : 404)
    assert.ok(!JSON.stringify([...response.headers]).includes(access.accessKey))
    assert.ok(!(await response.text()).includes(access.accessKey))
  }
  const keys = await crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify']) as CryptoKeyPair
  const socket = new WebSocket(base.replace('http:', 'ws:') + RELAY_PATHS.host)
  try {
    const [challenge] = await once(socket, 'message', { signal })
    const sig = await signRegistration(keys.privateKey, access.relay, JSON.parse(challenge.data).nonce)
    const hostId = await hostIdOf(keys.publicKey)
    socket.send(JSON.stringify({ t: 'register', protocol: PROTOCOL, hostId, sig, accessKey: access.accessKey }))
    const [reply] = await once(socket, 'message', { signal })
    assert.deepEqual(JSON.parse(reply.data), { t: 'registered' })
    assert.ok(!logs.includes(access.accessKey))
  } finally {
    socket.close()
  }
})
