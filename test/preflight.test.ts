import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test, { type TestContext } from 'node:test'

const root = dirname(import.meta.dirname)
const script = new URL('../scripts/preflight.mjs', import.meta.url)
const { preflight }: { preflight: (dir: string) => number } = await import(script.href)
const run = (cwd: string) => spawnSync(process.execPath, ['scripts/preflight.mjs'], { cwd, encoding: 'utf8', windowsHide: true })

// Exercise the policy in an isolated source snapshot, without Git, npm or installed packages.
function snapshot(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'clean-remote-preflight-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const name of ['scripts', 'src', 'test']) mkdirSync(join(dir, name))
  copyFileSync(script, join(dir, 'scripts/preflight.mjs'))
  for (const name of ['build.ts', 'project-details.mjs', 'verify-release.mjs', 'smoke-desktop.mjs']) {
    writeFileSync(join(dir, 'scripts', name), 'throw new Error("must not execute")')
  }
  writeFileSync(join(dir, 'tsconfig.json'), '{}')
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'))
  function save() {
    writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg))
    writeFileSync(join(dir, 'package-lock.json'), JSON.stringify(lock))
  }
  return { dir, pkg, lock, save }
}

test('preflight accepts the working tree and version-matched source snapshots', t => {
  const current = run(root)
  assert.equal(current.status, 0, current.stderr)
  assert.match(current.stdout, /PASS preflight: \d+ locked packages/)
  const { dir, pkg, lock, save } = snapshot(t)
  for (const version of ['0.1.0-rc.2', '0.1.0-rc.3', '0.1.0-rc.4', '0.1.0', '0.1.1']) {
    pkg.version = lock.version = lock.packages[''].version = version
    save()
    assert.equal(preflight(dir), Object.keys(lock.packages).length - 1)
  }
})

const rejected: [string, RegExp, (input: ReturnType<typeof snapshot>) => void][] = [
  ['publication', /identity/, ({ pkg }) => { pkg.private = false }],
  ['unreviewed host', /DSH compatibility/, ({ pkg }) => { pkg.engines.dsh = '*' }],
  ['implicit DSH ceiling', /DSH compatibility/, ({ pkg }) => { pkg.engines.dsh = '^0.3.0-rc.2' }],
  ['capped host peer', /minimum version/, ({ pkg }) => { pkg.peerDependencies['@deepseek-ai/cordis'] = '~4.2.0' }],
  ['stale DSH peer', /DSH peer/, ({ pkg }) => { pkg.peerDependencies['@deepseek-ai/dsh-typert-protocol'] = '0.3.0-rc.2' }],
  ['runtime dependencies', /root field/, ({ pkg }) => { pkg.dependencies = { ws: '*' } }],
  ['workspace substitution', /root field/, ({ pkg }) => { pkg.workspaces = ['scripts'] }],
  ['root lifecycle hook', /root scripts/, ({ pkg }) => { pkg.scripts.prepare = 'echo unexpected' }],
  ['changed build command', /root scripts/, ({ pkg }) => { pkg.scripts.build += ' && echo unexpected' }],
  ['legacy lock format', /lockfile v3/, ({ lock }) => { lock.lockfileVersion = 2 }],
  ['different lock root', /Lock root/, ({ lock }) => { lock.packages[''].version = '0.0.0' }],
  ['unpinned build tool', /unpinned/, ({ pkg, lock }) => { pkg.devDependencies.esbuild = lock.packages[''].devDependencies.esbuild = '*' }],
  ['missing transitive package', /Missing or unpinned/, ({ lock }) => { delete lock.packages['node_modules/nanoassert'] }],
  ['non-registry spec', /source in/, ({ lock }) => { lock.packages['node_modules/noise-handshake'].dependencies.b4a = 'file:../local' }],
  ['alternate package path', /package path/, ({ lock }) => { lock.packages['node_modules/../other'] = {} }],
  ['disconnected dependency', /unreferenced/, ({ lock }) => { lock.packages['node_modules/extra'] = lock.packages['node_modules/ws'] }],
  ['linked dependency', /lock metadata/, ({ lock }) => { lock.packages['node_modules/ws'].link = true }],
  ['unreviewed install hook', /install hook metadata/, ({ lock }) => { lock.packages['node_modules/ws'].hasInstallScript = true }],
  ['removed hook metadata', /install hook metadata/, ({ lock }) => { delete lock.packages['node_modules/esbuild'].hasInstallScript }],
  ['registry lookalike', /registry source/, ({ lock }) => { lock.packages['node_modules/ws'].resolved = 'https://registry.npmjs.org.example.invalid/ws.tgz' }],
  ['another registry tarball', /registry source/, ({ lock }) => { lock.packages['node_modules/ws'].resolved = lock.packages['node_modules/zod'].resolved }],
  ['absent digest', /SHA-512/, ({ lock }) => { delete lock.packages['node_modules/ws'].integrity }],
  ['noncanonical digest', /SHA-512/, ({ lock }) => { lock.packages['node_modules/ws'].integrity = `sha512-${'B'.repeat(86)}==` }],
  ['nested manifest', /manifest layout/, ({ dir }) => writeFileSync(join(dir, 'scripts/package.json'), '{}')],
  ['project npm configuration', /installation input/, ({ dir }) => writeFileSync(join(dir, '.npmrc'), '')],
  ['higher-priority lock', /installation input/, ({ dir }) => writeFileSync(join(dir, 'npm-shrinkwrap.json'), '{}')],
]
for (const [name, reason, mutate] of rejected) {
  test(`preflight rejects ${name}`, t => {
    const input = snapshot(t)
    mutate(input)
    input.save()
    assert.throws(() => preflight(input.dir), reason)
  })
}

test('preflight fails closed without echoing malformed input or local paths', t => {
  const { dir, save } = snapshot(t)
  save()
  writeFileSync(join(dir, 'package-lock.json'), 'invalid-example')
  const result = run(dir)
  assert.equal(result.status, 1)
  assert.match(result.stderr, /malformed input/)
  assert.ok(!result.stderr.includes('invalid-example') && !result.stderr.includes(dir))
})
