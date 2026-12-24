/** Manual lookup only. Neither the relay address nor any local credentials enter this module. */
import { z } from 'zod'

const API = 'https://api.github.com/repositories/1498909218'
const NAME = '@ff-workcli/clean-remote'
const stable = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/
const metadata = z.object({
  tag_name: z.string(), draft: z.literal(false), prerelease: z.literal(false), html_url: z.string(),
  assets: z.array(z.object({
    name: z.string(), state: z.string(), browser_download_url: z.string(),
    digest: z.string().regex(/^sha256:[a-f0-9]{64}$/).nullish(),
  })),
})
const manifest = z.object({
  name: z.literal(NAME), version: z.string(), engines: z.object({ dsh: z.string().min(1).max(128).regex(/^[0-9A-Za-z.*|~^<>= -]+$/) }),
  dsh: z.object({ bundle: z.object({ patch: z.literal('./cordis.patch.yml') }) }),
})

export type UpdateCheck =
  | { state: 'error'; reason: 'network' | 'timeout' | 'rate' | 'invalid' }
  | { state: 'current' | 'ahead' | 'available'; latest: string; page: string; download: string; requirement: string; compatible: boolean | null }

/** GitHub Latest must be a stable version. A local pre-release sorts below its matching final. */
function compare(current: string, latest: string) {
  const [local, preview] = current.split('+')[0]!.split('-')
  if (!stable.test(local!) || !stable.test(latest)) throw new Error('Invalid version')
  const a = local!.split('.').map(Number), b = latest.split('.').map(Number)
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! < b[i]! ? 'available' : 'ahead'
  return preview ? 'available' : 'current'
}

function downloadUrl(release: z.infer<typeof metadata>, repo: string, latest: string) {
  const base = `${repo}/releases/download/${release.tag_name}/`
  const assets = new Map(release.assets.map(asset => [asset.name, asset]))
  const short = `clean-remote-${latest}.tgz`
  const legacy = `ff-workcli-${short}`
  const archives = [short, legacy].filter(name => assets.has(name) || assets.has(name + '.sig'))
  if (!archives.length || assets.size !== release.assets.length) throw new Error('Missing or duplicate release assets')
  const signed = [...archives, `clean-remote-${latest}-source.zip`, 'SHA256SUMS.txt']
  const required = [...signed.flatMap(name => [name, name + '.sig']), 'clean-remote-signing-key-v1.pem']
  for (const name of required) {
    const asset = assets.get(name)
    if (asset?.state !== 'uploaded' || asset.browser_download_url !== base + name) throw new Error('Incomplete release')
  }

  // Older releases may lack digests. Compare both the archive and its detached signature when available.
  for (const suffix of ['', '.sig']) {
    const primary = assets.get(short + suffix)?.digest
    const alias = assets.get(legacy + suffix)?.digest
    if (primary && alias && primary !== alias) throw new Error('Mismatched release aliases')
  }
  return base + archives[0]
}

class RateLimit extends Error {}

async function readPublic(path: string, signal: AbortSignal, raw = false): Promise<unknown> {
  const response = await fetch(API + path, {
    signal, credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', cache: 'no-store',
    headers: { accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json', 'user-agent': 'clean-remote-update-check' },
  })
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    if (response.status === 404) throw new Error('Missing release or manifest')
    if (response.status === 429 || (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0')) throw new RateLimit()
    throw new TypeError('GitHub unavailable')
  }
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const bytes of response.body) {
    size += bytes.length
    if (size > 256 * 1024) throw new RangeError('Unexpected response size')
    chunks.push(bytes)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

async function hostAccepts(pkg: z.infer<typeof manifest>): Promise<boolean | null> {
  try {
    const boot = await import('@deepseek-ai/dsh-app-boot')
    return boot.evaluatePluginCompatibility(pkg, {}, boot.getDshRuntimeVersion()) === undefined
  } catch { return null }
}

export async function checkRelease(current: string, lifetime: AbortSignal): Promise<UpdateCheck> {
  const signal = AbortSignal.any([lifetime, AbortSignal.timeout(12_000)])
  try {
    const release = metadata.parse(await readPublic('/releases/latest', signal))
    const tag = release.tag_name
    if (!tag.startsWith('v')) throw new Error('Unexpected tag')
    const latest = tag.slice(1)
    const state = compare(current, latest)
    const owner = /^https:\/\/github\.com\/([a-zA-Z0-9][a-zA-Z0-9-]{0,38})\//.exec(release.html_url)?.[1]
    const repo = `https://github.com/${owner}/clean-remote`
    const page = `${repo}/releases/tag/${tag}`
    if (!owner || release.html_url !== page) throw new Error('Unexpected repository')
    const download = downloadUrl(release, repo, latest)
    const pkg = manifest.parse(await readPublic('/contents/package.json?ref=' + tag, signal, true))
    if (pkg.version !== latest) throw new Error('Mismatched manifest')
    return { state, latest, page, download, requirement: pkg.engines.dsh, compatible: await hostAccepts(pkg) }
  } catch (error) {
    return { state: 'error', reason: signal.aborted ? 'timeout' : error instanceof RateLimit ? 'rate' : error instanceof TypeError ? 'network' : 'invalid' }
  }
}
