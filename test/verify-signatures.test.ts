import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'

const script = new URL('../scripts/verify-signatures.mjs', import.meta.url)
const { releaseLayout } = await import(script.href)
const tgz = Buffer.from('installer'), zip = Buffer.from('source')
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

test('rejects unsupported versions before deriving any filenames', () => {
  for (const version of ['v0.1.3', '0.1', '0.1.3-beta.1', '0.1.3-rc', '../0.1.3', '0.1.3/other']) {
    assert.throws(() => releaseLayout(version), /Usage:/)
  }
})

test('each supported installer name has a canonical two-line manifest', () => {
  for (const version of ['0.1.2', '0.1.3', '0.2.0-rc.1']) {
    const layout = releaseLayout(version)
    const short = `clean-remote-${version}.tgz`, long = `ff-workcli-${short}`
    const source = `clean-remote-${version}-source.zip`
    assert.deepEqual(layout.installers, [short, long])
    assert.equal(layout.source, source)
    for (const name of [short, long]) {
      const sums = Buffer.from(`${hash(tgz)}  ${name}\n${hash(zip)}  ${source}\n`)
      assert.equal(layout.matches(sums, tgz, zip), true)
    }
  }
})

test('rejects changes to version, paths, digests, order, line count or formatting', () => {
  const { matches } = releaseLayout('0.1.3')
  const pkg = `${hash(tgz)}  clean-remote-0.1.3.tgz\n`
  const source = `${hash(zip)}  clean-remote-0.1.3-source.zip\n`
  const sums = pkg + source
  for (const text of [
    sums.replace('0.1.3', '0.1.2'), sums.replace('clean-', '../clean-'), sums.replace(hash(tgz), hash(zip)),
    sums.replace(hash(zip), hash(tgz)), source + pkg, pkg, pkg + pkg.replace('clean-', 'ff-workcli-clean-') + source,
    sums.replace('  ', ' '), sums.replaceAll('\n', '\r\n'), sums.trimEnd(), sums + '\n', '\uFEFF' + sums,
  ]) assert.equal(matches(Buffer.from(text), tgz, zip), false)
})
