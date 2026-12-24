/** Offline policy for this single-package source tree, before npm ci --ignore-scripts.
 * Checks declarations, not npm configuration, downloaded bytes, code safety or Git history.
 */
import assert from 'node:assert/strict'
import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

const scripts = {
  preflight: 'node scripts/preflight.mjs',
  typecheck: 'tsc -p tsconfig.json',
  build: 'node scripts/build.ts',
  'docs:sync': 'node scripts/project-details.mjs --write',
  test: 'node --test --test-timeout=20000 "test/**/*.test.ts"',
  check: 'npm run typecheck && npm run build && npm test',
  'verify:release': 'node scripts/verify-release.mjs',
  'smoke:desktop': 'node scripts/smoke-desktop.mjs',
  relay: 'node lib/relay.js',
}
const otherInputs = new Set(['.npmrc', '.gitmodules', 'binding.gyp', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb'])
const manifests = ['package.json', 'package-lock.json']
const isMap = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const packageName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/
const exact = value => typeof value === 'string' && /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*)?$/.test(value)

function checkLayout(directory, root = true) {
  for (const file of readdirSync(directory, { withFileTypes: true })) {
    const name = file.name.toLowerCase()
    assert(file.isDirectory() || file.isFile(), 'Unexpected link or special file in source tree')
    if (root && ['.git', 'node_modules', 'lib', 'artifacts', 'coverage'].includes(name)) continue
    assert(!otherInputs.has(name) && name !== 'node_modules', 'Unexpected installation input in source tree')
    if (manifests.includes(name)) assert(root && name === file.name && file.isFile(), 'Unexpected manifest layout')
    if (file.isDirectory()) checkLayout(join(directory, file.name), false)
  }
}

function checkRoot(pkg, lock) {
  assert(pkg.name === '@ff-workcli/clean-remote' && pkg.private === true && pkg.type === 'module'
    && pkg.author === '天下粮仓' && pkg.license === 'MIT' && exact(pkg.version), 'Review root package identity')
  assert(isDeepStrictEqual(pkg.scripts, scripts), 'Review root scripts and lifecycle hooks')
  for (const key of ['dependencies', 'optionalDependencies', 'bundleDependencies', 'bundledDependencies', 'overrides', 'workspaces', 'publishConfig']) {
    assert(!Object.hasOwn(pkg, key), `Unexpected root field: ${key}`)
  }
  assert(isMap(pkg.devDependencies) && pkg.devDependencies.esbuild && pkg.devDependencies.typescript, 'Missing build dependencies')
  assert(isMap(pkg.peerDependencies) && isDeepStrictEqual(pkg.peerDependenciesMeta,
    Object.fromEntries(Object.keys(pkg.peerDependencies).map(name => [name, { optional: true }]))), 'Expected optional peers only')
  assert(pkg.engines?.dsh === '>=0.3.0-rc.2', 'Review DSH compatibility before changing the minimum version')
  for (const [name, spec] of Object.entries(pkg.peerDependencies)) {
    if (name.startsWith('@deepseek-ai/dsh-')) assert.equal(spec, pkg.engines.dsh, 'DSH peer and engine versions differ')
    assert(spec.startsWith('>=') && exact(spec.slice(2)), `Expected a minimum version for host peer: ${name}`)
  }
  assert(lock.lockfileVersion === 3 && lock.requires === true && lock.name === pkg.name && lock.version === pkg.version
    && isMap(lock.packages) && Object.keys(lock).length === 5, 'Expected matching npm lockfile v3')
  const fields = ['name', 'version', 'license', 'bin', 'engines', 'devDependencies', 'peerDependencies', 'peerDependenciesMeta']
  assert(isDeepStrictEqual(lock.packages[''], Object.fromEntries(fields.map(key => [key, pkg[key]]))), 'Lock root differs from package.json')
}

function checkPackage(name, entry) {
  assert(isMap(entry) && entry.dev === true && exact(entry.version)
    && !['name', 'link', 'inBundle', 'hasShrinkwrap', 'scripts'].some(key => key in entry), `Unexpected lock metadata: ${name}`)
  assert(entry.hasInstallScript === (name === 'esbuild' ? true : undefined), `Unexpected install hook metadata: ${name}`)
  const tarball = `${name.split('/').at(-1)}-${entry.version}.tgz`
  assert(entry.resolved === `https://registry.npmjs.org/${name}/-/${tarball}`, `Unexpected registry source: ${name}`)
  const hash = Buffer.from(typeof entry.integrity === 'string' ? entry.integrity.slice(7) : '', 'base64')
  assert(hash.length === 64 && entry.integrity === `sha512-${hash.toString('base64')}`, `Invalid SHA-512 integrity: ${name}`)
}

function checkEdges(entry, packages, reachable) {
  for (const key of ['devDependencies', 'dependencies', 'optionalDependencies', 'peerDependencies']) {
    if (!Object.hasOwn(entry, key)) continue
    assert(isMap(entry[key]), `Invalid ${key}`)
    for (const [name, spec] of Object.entries(entry[key])) {
      // Only the registry range forms used here; npm still validates semver satisfaction.
      assert(packageName.test(name) && typeof spec === 'string' && (spec === '*' || spec.split(' ').every(
        part => exact(part.replace(/^(?:[~^]|[<>]=?)/, '')))), `Unexpected source in ${key}`)
      if (key === 'peerDependencies' && entry.peerDependenciesMeta?.[name]?.optional === true) continue
      const target = packages[`node_modules/${name}`]
      assert(target && (key !== 'devDependencies' || target.version === spec), `Missing or unpinned dependency: ${name}`)
      reachable.add(name)
    }
  }
}

export function preflight(directory) {
  checkLayout(directory)
  for (const path of ['src', 'test']) assert(lstatSync(join(directory, path)).isDirectory(), `Expected directory: ${path}`)
  for (const path of ['tsconfig.json', 'scripts/preflight.mjs', 'scripts/build.ts', 'scripts/project-details.mjs', 'scripts/verify-release.mjs', 'scripts/smoke-desktop.mjs']) {
    assert(lstatSync(join(directory, path)).isFile(), `Expected regular file: ${path}`)
  }
  const [pkg, lock] = manifests.map(path => JSON.parse(readFileSync(join(directory, path), 'utf8')))
  checkRoot(pkg, lock)
  // Follow the flat dependency graph from the root. Newly discovered names extend the Set as we iterate.
  const reachable = new Set([''])
  for (const name of reachable) {
    const entry = lock.packages[name ? `node_modules/${name}` : '']
    if (name) checkPackage(name, entry)
    checkEdges(entry, lock.packages, reachable)
  }
  assert(reachable.size === Object.keys(lock.packages).length, 'Unexpected lock package path or unreferenced dependency')
  return reachable.size - 1
}

// Never silently skip the CLI on runtimes without import.meta.main.
if (import.meta.main !== false) {
  try {
    const root = dirname(import.meta.dirname)
    assert(realpathSync('.') === root, 'Run preflight from the repository root')
    console.log(`PASS preflight: ${preflight(root)} locked packages; install with npm ci --ignore-scripts`)
  } catch (error) {
    // Do not mirror file contents, local paths or arbitrary URLs into CI logs.
    console.error('FAIL preflight:', error instanceof assert.AssertionError ? error.message : 'Missing, unreadable or malformed input')
    process.exitCode = 1
  }
}
