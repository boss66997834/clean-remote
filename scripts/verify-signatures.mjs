/** Run from a trusted copy. This does not extract or run the distribution. */
import { createHash, createPublicKey, verify } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// SHA-256 of the SPKI DER, not of the PEM text or an adjacent checksum file.
const fingerprint = 'fa52e8d7dd1c98bfdbd8fe265b3064d3b888371f6a6039f95255f8efaa1ca319'
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const archiveLimit = 64 * 1024 * 1024
const usage = 'Usage: node scripts/verify-signatures.mjs <version> <download-directory>'

// Derive every path locally. The signed manifest names one installer, even if both were downloaded.
export function releaseLayout(version) {
  if (!/^\d+\.\d+\.\d+(?:-rc\.\d+)?$/.test(version)) throw new Error(usage)
  const base = `clean-remote-${version}`
  const installers = [`${base}.tgz`, `ff-workcli-${base}.tgz`]
  const source = `${base}-source.zip`
  function matches(sums, tgz, zip) {
    const hash = digest(tgz)
    const sourceLine = `${digest(zip)}  ${source}\n`
    return installers.some(name => sums.equals(Buffer.from(`${hash}  ${name}\n${sourceLine}`)))
  }
  return { installers, source, matches }
}

function check(version, directory, ...extra) {
  if (!directory || extra.length) throw new Error(usage)
  const { installers, source, matches } = releaseLayout(version)
  const entry = name => lstatSync(join(directory, name), { throwIfNoEntry: false })
  function read(name, limit) {
    const stat = entry(name)
    if (!stat?.isFile() || stat.size < 1 || stat.size > limit) throw new Error(`Missing or invalid file: ${name}`)
    return readFileSync(join(directory, name))
  }
  const pem = read('clean-remote-signing-key-v1.pem', 1024)
  if (!pem.toString('ascii').startsWith('-----BEGIN PUBLIC KEY-----')) throw new Error('Expected a public key')
  const key = createPublicKey(pem)
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1' ||
      digest(key.export({ type: 'spki', format: 'der' })) !== fingerprint) throw new Error('Untrusted signing key')
  function signed(name, limit) {
    const bytes = read(name, limit)
    const signature = read(`${name}.sig`, 80)
    if (!verify('sha256', bytes, key, signature)) throw new Error(`Bad signature: ${name}`)
    return { bytes, signature }
  }
  const sums = signed('SHA256SUMS.txt', 1024).bytes
  const present = installers.filter(name => entry(name) || entry(`${name}.sig`))
  if (!present.length) throw new Error('Missing installer')
  const [pkg, alias] = present.map(name => signed(name, archiveLimit))
  if (alias && (!pkg.bytes.equals(alias.bytes) || !pkg.signature.equals(alias.signature))) {
    throw new Error('Installer aliases or signatures differ')
  }
  const zip = signed(source, archiveLimit).bytes
  if (!matches(sums, pkg.bytes, zip)) throw new Error('Release manifest does not match this version')
  console.log(`PASS clean-remote ${version}: ${present.length + 2} project signatures and 2 checksums; key ${fingerprint}`)
}

if (import.meta.main !== false) {
  try { check(...process.argv.slice(2)) }
  catch (error) {
    console.error(error.code ? 'File or key could not be verified' : error.message)
    process.exitCode = 1
  }
}
