/** Run from a trusted copy. This does not extract or run the distribution. */
import { createHash, createPublicKey, verify } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// SHA-256 of the SPKI DER, not of the PEM text or an adjacent checksum file.
const fingerprint = 'fa52e8d7dd1c98bfdbd8fe265b3064d3b888371f6a6039f95255f8efaa1ca319'
const digest = bytes => createHash('sha256').update(bytes).digest('hex')

function check(version, directory, ...extra) {
  if (!directory || extra.length || !/^\d+\.\d+\.\d+(?:-rc\.\d+)?$/.test(version)) {
    throw new Error('Usage: node scripts/verify-signatures.mjs <version> <download-directory>')
  }
  function read(name, limit) {
    const path = join(directory, name)
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (!stat?.isFile() || stat.size < 1 || stat.size > limit) throw new Error(`Missing or invalid file: ${name}`)
    return readFileSync(path)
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
    return bytes
  }
  const sums = signed('SHA256SUMS.txt', 1024)
  const names = [`ff-workcli-clean-remote-${version}.tgz`, `clean-remote-${version}-source.zip`]
  // Derive both names from the expected version, never from an untrusted file list.
  const expected = names.map(name => `${digest(signed(name, 64 * 1024 * 1024))}  ${name}\n`).join('')
  if (!sums.equals(Buffer.from(expected))) throw new Error('Release manifest does not match this version')
  console.log(`PASS clean-remote ${version}: 3 project signatures and 2 checksums; key ${fingerprint}`)
}

try { check(...process.argv.slice(2)) }
catch (error) {
  console.error(error.code ? 'File or key could not be verified' : error.message)
  process.exitCode = 1
}
