/** Local, read-only Git and package audit. Does not tag, push, install or publish. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, posix } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'
import { parseAccessFile } from '../src/protocol/access.ts'
import { archive as downloadName, guides, releasePath, syncDownload } from './project-details.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const read = path => readFileSync(join(root, path), 'utf8')
const pkg = JSON.parse(read('package.json'))
const lock = JSON.parse(read('package-lock.json'))
const digest = data => createHash('sha256').update(data).digest('hex')
const tar = process.platform === 'win32' ? 'tar.exe' : 'tar'
const expected = [
  'package.json', 'cordis.patch.yml', 'locale/en.json', 'locale/zh.json', 'LICENSE', 'README.md', 'UPSTREAM.md',
  'SECURITY.md', 'CONTRIBUTING.md', 'THIRD_PARTY_NOTICES.md', 'CHANGELOG.md',
  'docs/SELF-HOST.md', 'docs/EN.md', 'docs/TECHNICAL-HISTORY.md', 'docs/VERIFICATION.md',
  'docs/ARTIFACTS.md', 'docs/access.example.json', '.env.example', 'lib/THIRD_PARTY_LICENSES.txt',
  ...['index', 'typert', 'client', 'relay'].map(name => `lib/${name}.js`),
  ...['index.html', 'loader.js', 'loader.css', 'sw.js', 'preamble.js', 'manifest.webmanifest', 'icon.svg', 'licenses.txt'].map(name => `lib/web/${name}`),
].sort()

function run(exe, args, options = {}) {
  const result = spawnSync(exe, args, { cwd: root, windowsHide: true, timeout: 60_000, maxBuffer: 32 * 1024 * 1024, ...options })
  // Neither the input nor a failed CLI's raw diagnostics belong in a public CI log.
  if (result.status !== 0 || result.error) throw new Error(`Check failed: ${exe} (${result.status ?? result.error?.code})`)
  return result.stdout
}

const privatePath = /(?:^|\/)(?:(?:node_modules|\.dsh)(?:\/|$)|(?:.*\.access[^/]*\.json|.*\.env(?:\..+)?|state\.json(?:\.guard)?|.*\.(?:pem|key|pfx|p12|log|tgz|zip|map|tmp))$)/i
const sensitive = /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|\b(?:npm_[\w-]{34,}|gh[pous]_[\w-]{30,}|AKIA[0-9A-Z]{16})\b|\b(?:https?|wss?):\/\/[^\s/@]+:[^\s/@]+@[^\s/]+\.[^\s/]+|[A-Za-z]:[\\/]Users[\\/]|\/home\/[^/\s]+\/\.ssh\//
const forbiddenLabels = /\u5185\u90e8|\u79d8\u5bc6|\u673a\u5bc6|\u7edd\u5bc6|\u5bc6\u7ea7|\u6d89\u5bc6|\u4fdd\u5bc6/
const localPath = /\b[A-Za-z]:[\\/](?![\\/])[^\s:]+[\\/]|\/(?:Users|home)\/[^/\s]+\/|\bfile:\/\/\/|\b(?:AppData|Desktop)[\\/](?:Local|Roaming)[\\/]/i
function inspectText(path, text) {
  if (forbiddenLabels.test(path + '\n' + text) || text.startsWith('\uFEFF') || text.includes('\0')) throw new Error(`Review encoding or labels: ${path}`)
  // One historical negative-test URL deliberately contains placeholder userinfo.
  const checked = text.replaceAll('https://user:secret@example.edu/', '')
  if (sensitive.test(checked) || localPath.test(checked) || /^\s*RELAY_ACCESS_KEYS=[A-Za-z0-9_-]{32,}/m.test(text)
    || /"(?:accessKey|privateKey|noise)"\s*:\s*"[^"\r\n]{32,}"/.test(text)) throw new Error(`Possible private data: ${path}`)
  if (path !== '.env.example' && privatePath.test(path)) throw new Error('Private file in distribution or Git history')
}

function checkHistory() {
  if (!existsSync(join(root, '.git'))) {
    console.log('SKIP Git history: source archive, not a checkout')
    return
  }
  const git = (...args) => run('git', ['-c', 'core.quotepath=false', ...args]).toString('utf8')
  assert.equal(git('rev-parse', '--is-shallow-repository').trim(), 'false', 'Review history from a full clone')
  // Scope the identity rule to our own commits; keep independent contributors' credits.
  const identities = git('log', '--all', '--format=%an%x00%ae%n%cn%x00%ce').trim().split('\n')
  const maintainer = `${pkg.author}\0maintainer@users.invalid`
  if (process.env.CLEAN_REMOTE_MAINTAINER_ONLY === '1') {
    assert.ok(identities.length > 0 && identities.every(item => item === maintainer), 'Check all public author and committer fields')
  }
  for (const identity of identities) {
    const [name, email] = identity.split('\0')
    if (email === 'maintainer@users.invalid' || name === pkg.author) {
      assert.ok(name === pkg.author && email === 'maintainer@users.invalid', 'Check the maintainer public identity')
    }
  }
  const tracked = git('ls-files', '-z').split('\0').filter(Boolean)
  for (const path of tracked) {
    assert.ok(lstatSync(join(root, path)).isFile(), 'Only regular source files may be tracked')
    inspectText(path, read(path))
  }
  // Scan each reachable blob once, including content removed by later commits.
  const objects = git('rev-list', '--objects', '--all').trim().split('\n')
  const ids = []
  for (const line of objects) {
    const [oid, ...name] = line.split(' ')
    ids.push(oid)
    inspectText(name.join(' '), '')
  }
  const data = run('git', ['cat-file', '--batch'], { input: ids.join('\n') + '\n' })
  let offset = 0, count = 0
  for (const oid of ids) {
    const stop = data.indexOf(10, offset)
    const [id, type, size] = data.toString('ascii', offset, stop).split(' ')
    assert.equal(id, oid)
    const end = stop + 1 + Number(size)
    assert.ok(Number.isSafeInteger(end) && data[end] === 10, 'Invalid Git object')
    if (type !== 'tree') inspectText(`Git ${type} ${id.slice(0, 12)}`, data.toString('utf8', stop + 1, end))
    if (type === 'blob') count++
    offset = end + 1
  }
  assert.equal(offset, data.length)
  console.log(`PASS Git: ${tracked.length} tracked files, ${count} reachable blobs, ${git('rev-list', '--count', '--all').trim()} commits`)
}

assert.equal(pkg.name, '@ff-workcli/clean-remote')
assert.equal(pkg.private, true, 'No registry publishing in the demo')
assert.equal(pkg.license, 'MIT')
assert.equal(pkg.engines.dsh, '>=0.3.0-rc.2')
assert.equal(downloadName, `clean-remote-${pkg.version}.tgz`)
// Examples are public, immutable placeholders. Never ship an operator's edited copy.
const sample = { format: 'clean-remote/v1', relay: 'https://<your-domain>/remote/', accessKey: '<your-relay-key>' }
assert.ok(read('docs/access.example.json') === JSON.stringify(sample, null, 2) + '\n', 'Restore the desktop example')
assert.ok(read('.env.example') === `RELAY_URL=${sample.relay}\nRELAY_ACCESS_KEYS=${sample.accessKey}\n`, 'Restore the server example')
assert.equal(lock.packages[''].name, pkg.name)
assert.equal(lock.packages[''].version, pkg.version)
assert.equal(lock.version, pkg.version)
for (const field of ['devDependencies', 'peerDependencies', 'bin', 'engines']) assert.deepEqual(lock.packages[''][field], pkg[field])
for (const [path, entry] of Object.entries(lock.packages)) {
  if (!path) continue
  assert.ok(entry.resolved?.startsWith('https://registry.npmjs.org/') && entry.integrity?.startsWith('sha512-'), `Review source: ${path}`)
  if (entry.hasInstallScript) assert.equal(path, 'node_modules/esbuild')
}
assert.ok(!pkg.dependencies && !pkg.optionalDependencies && !pkg.publishConfig)
assert.ok(!Object.keys(pkg.scripts).some(k => /^(?:pre|post)?(?:install|publish|pack|prepare)/.test(k)))
assert.ok(read('CHANGELOG.md').includes(pkg.version) && read('README.md').includes(pkg.version))
assert.equal(pkg.author, '天下粮仓')
const mit = read('LICENSE')
assert.ok(mit.includes('Copyright (c) 2026 East China Normal University'))
assert.ok(mit.includes(`Copyright (c) 2026 ${pkg.author} (modifications and additions to clean-remote)`))
assert.ok(mit.includes('Permission is hereby granted, free of charge') && mit.includes('THE SOFTWARE IS PROVIDED "AS IS"'))
assert.ok(read('SECURITY.md').includes('Report a vulnerability'))
assert.ok(read('docs/TECHNICAL-HISTORY.md').includes('packages/dsh-remote-access'))
const upstream = read('UPSTREAM.md')
for (const ref of ['(LICENSE)', '(THIRD_PARTY_NOTICES.md)', 'East China Normal University', 'JunieXD', 'Paraso42']) {
  assert.ok(upstream.includes(ref), `Missing credit or license link: ${ref}`)
}
const longForm = {
  'UPSTREAM.md': 'a43a4d424c9d25668589dfe94a3871318ce299ff', LICENSE: 'Permission is hereby granted, free of charge',
  'THIRD_PARTY_NOTICES.md': 'Christophe Diederichs', 'CHANGELOG.md': '0.1.0-beta.1', 'CONTRIBUTING.md': 'git diff --check',
}
const client = read('lib/client.js')
for (const [file, marker] of Object.entries(longForm)) {
  assert.ok(read(file).includes(marker), `Missing project detail: ${file}`)
  assert.ok(!client.includes(marker), 'Project documents must stay out of Settings')
}
for (const { language, file, prefix, download } of guides) {
  const guide = read(file)
  const description = JSON.parse(read(`locale/${language}.json`)).meta.description
  const opening = description.split('\n')[0]
  assert.ok(guide.includes(pkg.author) && description.includes(pkg.author), 'Missing public author credit')
  assert.ok(opening && guide.startsWith(`**${opening}**\n`), `Inconsistent introduction: ${language}`)
  assert.equal(guide, syncDownload(guide, download), `Run npm run docs:sync for ${file}`)
  for (const target of ['UPSTREAM.md', 'CHANGELOG.md', 'SECURITY.md', 'CONTRIBUTING.md', releasePath]) {
    assert.equal(guide.split(`](${prefix}${target})`).length, 2, `Expected one ${target} link in ${file}`)
  }
  for (const marker of [...Object.values(longForm), 'project-details:start', 'GITHUB.md', 'ATTEST_REPOSITORY_ID']) {
    assert.ok(!guide.includes(marker), `Keep long-form and maintainer instructions out of ${file}`)
  }
}
assert.match(read('cordis.patch.yml'), /id: clean-remote\n\s+name: '@ff-workcli\/clean-remote'\n\s+config:\n\s+enabled: false\s*$/)
checkHistory()

const directory = mkdtempSync(join(realpathSync(tmpdir()), 'clean-remote-pack-'))
try {
  const npm = process.env.npm_execpath
  assert.ok(npm, 'Invoke with npm run verify:release')
  const args = [npm, 'pack', '--ignore-scripts', '--json', '--pack-destination', directory]
  const [report] = JSON.parse(run(process.execPath, args).toString('utf8'))
  // npm pack keeps the package scope. The release also offers these bytes under downloadName.
  assert.equal(report.filename, `ff-workcli-${downloadName}`)
  const archive = join(directory, report.filename)
  assert.deepEqual(report.files.map(file => file.path).sort(), expected)
  assert.deepEqual(run(tar, ['-tzf', archive]).toString().trim().split(/\r?\n/).sort(), expected.map(p => 'package/' + p))
  run(tar, ['-xzf', archive, '-C', directory])
  const base = join(directory, 'package')
  for (const path of expected) {
    const file = join(base, path)
    assert.ok(lstatSync(file).isFile(), path)
    const bytes = readFileSync(file)
    assert.ok(bytes.length && bytes.equals(readFileSync(join(root, path))), `File differs: ${path}`)
    const text = bytes.toString('utf8')
    inspectText(path, text)
    if (path.endsWith('.js')) run(process.execPath, ['--check', file])
    if (path.endsWith('.md')) {
      for (const [, href] of text.matchAll(/\]\(([^)]+)\)/g)) {
        if (href.startsWith('https:') || href.startsWith('#')) continue
        if (guides.some(g => g.file === path && href === g.prefix + releasePath)) continue
        assert.ok(expected.includes(posix.join(posix.dirname(path), href.split('#')[0])), `Broken package link in ${path}`)
      }
    }
  }
  const license = read('lib/THIRD_PARTY_LICENSES.txt')
  const web = read('lib/web/licenses.txt')
  assert.ok(web.includes(license) && web.includes(read('LICENSE')) && web.includes(read('THIRD_PARTY_NOTICES.md')))
  const components = [...license.matchAll(/^(\S+) ([\d.]+) \(/gm)]
  const reviewed = ['b4a', 'blake2b', 'blake2b-wasm', 'chacha20-universal', 'nanoassert', 'noise-handshake',
    'sha256-universal', 'sha256-wasm', 'sha512-universal', 'sha512-wasm', 'siphash24', 'sodium-javascript',
    'sodium-universal', 'uqr', 'ws', 'xsalsa20', 'zod']
  assert.deepEqual(components.map(([, name]) => name).sort(), reviewed.sort(), 'Review changed dependency licenses')
  for (const [, name, version] of components) assert.equal(lock.packages[`node_modules/${name}`]?.version, version)
  for (const language of ['zh', 'en']) assert.equal(JSON.parse(read(`locale/${language}.json`)).meta.title, 'clean-remote')
  const cli = join(base, pkg.bin['clean-remote-relay'])
  const privateDir = join(directory, 'operator')
  const init = ['init', '--url', 'https://relay.example.org/test/', '--dir', privateDir, '--no-start']
  const cleanEnv = { PATH: process.env.PATH, ...process.platform === 'win32' && { SystemRoot: process.env.SystemRoot } }
  const output = run(process.execPath, [cli, ...init], { env: cleanEnv, cwd: directory })
  const file = join(privateDir, 'clean-remote.access.json')
  const before = readFileSync(file, 'utf8')
  const access = parseAccessFile(before)
  const env = parseEnv(readFileSync(join(privateDir, 'relay.env'), 'utf8'))
  assert.ok(access && access.relay === env.RELAY_URL && access.accessKey === env.RELAY_ACCESS_KEYS && !output.includes(access.accessKey))
  run(process.execPath, [cli, ...init], { env: cleanEnv, cwd: directory })
  assert.ok(before === readFileSync(file, 'utf8'), 'Repeated initialization changed the transfer credential')
  console.log(`PASS ${report.filename}: ${expected.length} files, ${components.length} licenses, exported access and repeat init`)
  console.log(`SHA-256 ${digest(readFileSync(archive))}`)
} finally {
  rmSync(directory, { recursive: true, force: true })
}
