import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { checkRelease } from '../src/host/updates.ts'
import { relayGuides } from '../src/client/setup.ts'

const api = 'https://api.github.com/repositories/1498909218'
const repo = 'https://github.com/example/clean-remote'
const lifetime = new AbortController().signal

function fixture(version = '0.1.10') {
  const short = `clean-remote-${version}.tgz`
  const archive = `ff-workcli-clean-remote-${version}.tgz`
  const zip = `clean-remote-${version}-source.zip`
  const names = [archive, `${archive}.sig`, zip, zip + '.sig', 'SHA256SUMS.txt', 'SHA256SUMS.txt.sig', 'clean-remote-signing-key-v1.pem']
  const asset = (name: string) => ({ name, state: 'uploaded', browser_download_url: `${repo}/releases/download/v${version}/${name}` })
  const release = {
    tag_name: `v${version}`, html_url: `${repo}/releases/tag/v${version}`, prerelease: false, draft: false,
    assets: names.map(asset),
  }
  const manifest = { name: '@ff-workcli/clean-remote', version, engines: { dsh: '^0.3.0-rc.2' }, dsh: { bundle: { patch: './cordis.patch.yml' } } }
  return { release, manifest, short: asset(short), signature: asset(short + '.sig'), proof: asset('provenance.sigstore.json') }
}

function network(t: TestContext, reply: (url: string) => Response) {
  const requests: { url: string; init?: RequestInit }[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    requests.push({ url, init })
    return reply(url)
  })
  return requests
}

test('manual checks compare stable versions numerically and contact only the fixed public repository', async t => {
  const { release, manifest } = fixture()
  const requests = network(t, url => Response.json(url.endsWith('/latest') ? release : manifest))
  assert.equal(requests.length, 0)
  for (const [version, expected] of [
    ['0.1.9', 'available'], ['0.1.10-rc.1', 'available'], ['0.1.10', 'current'], ['0.1.10+build', 'current'],
    ['0.2.0', 'ahead'], ['1.0.0', 'ahead'],
  ] as const) {
    const result = await checkRelease(version, lifetime)
    assert.ok(result.state !== 'error')
    assert.equal(result.state, expected)
    assert.equal(result.latest, '0.1.10')
    assert.equal(result.page, release.html_url)
    assert.equal(result.download, release.assets[0]!.browser_download_url)
    assert.equal(result.requirement, manifest.engines.dsh)
  }
  assert.equal(requests.length, 12)
  requests.forEach(({ url, init }, i) => {
    assert.equal(url, api + (i % 2 ? '/contents/package.json?ref=v0.1.10' : '/releases/latest'))
    assert.equal(init?.credentials, 'omit')
    assert.equal(init?.referrerPolicy, 'no-referrer')
    assert.equal(init?.redirect, 'error')
    assert.equal(init?.body, undefined)
    assert.deepEqual(Object.keys(init?.headers ?? {}).sort(), ['accept', 'user-agent'])
  })
})

test('setup links use only the checked release and its own documentation tag', async t => {
  const { release, manifest } = fixture('0.1.4')
  const requests = network(t, url => Response.json(url.endsWith('/latest') ? release : manifest))
  assert.equal(relayGuides(), undefined)
  assert.equal(relayGuides({ state: 'error', reason: 'network' }), undefined)
  assert.equal(requests.length, 0)
  const result = await checkRelease('0.1.4', lifetime)
  assert.ok(result.state === 'current')
  assert.deepEqual(relayGuides(result), {
    page: release.html_url, version: '0.1.4',
    guide: `${repo}/blob/v0.1.4/docs/SELF-HOST.md`, signatures: `${repo}/blob/v0.1.4/docs/ARTIFACTS.md`,
  })
  for (const page of [release.html_url + '?query', release.html_url.replace('github.com', 'github.com.example.invalid'),
    release.html_url.replace('clean-remote', 'other'), release.html_url.replace('0.1.4', '0.1.3')]) {
    assert.equal(relayGuides({ ...result, page }), undefined)
  }
  assert.equal(requests.length, 2, 'no extra requests for setup links')
})

test('a signed short name works alone and takes priority over the legacy pair regardless of order', async t => {
  const { release, manifest, short, signature, proof } = fixture('0.1.3')
  manifest.engines.dsh = '>=0.3.0-rc.2'
  const both = [...release.assets, short, signature]
  const hashed = both.map(a => ({ ...a, digest: 'sha256:' + (a.name.endsWith('.sig') ? 'a' : 'b').repeat(64) }))
  const requests = network(t, url => Response.json(url.endsWith('/latest') ? release : manifest))
  for (const assets of [both.slice(2), both, hashed, [...hashed.toReversed(), proof]]) {
    release.assets = assets
    const result = await checkRelease('0.1.2', lifetime)
    assert.ok(result.state === 'available')
    assert.equal(result.download, short.browser_download_url)
    assert.equal(result.requirement, manifest.engines.dsh)
  }
  assert.equal(requests.length, 8)
})

test('reject drafts, malformed versions, incomplete pairs and incorrect links before the second request', async t => {
  const { release, short, signature } = fixture()
  const both = [...release.assets, short, signature]
  const previous = fixture('0.1.9')
  const bad = [
    { draft: true }, { prerelease: true }, { tag_name: 'v0.2.0-rc.1' }, { tag_name: 'v0.01.10' },
    { tag_name: 'v0.1.10?ref=other' }, { html_url: 'https://github.com.example.invalid/user/clean-remote/releases/tag/v0.1.10' },
    { html_url: release.html_url.replace('https:', 'http:') }, { html_url: release.html_url.replace('/clean-remote/', '/other/') },
    { html_url: repo + '/releases/tag/v0.1.11' }, { assets: release.assets.slice(0, 1) },
    { assets: [...release.assets, release.assets[0]] },
    { assets: [...release.assets, short] }, { assets: [...release.assets, signature] },
    { assets: both.slice(1) }, { assets: both.toSpliced(1, 1) }, { assets: both.slice(2, -1) },
    { assets: [...both, signature] }, { assets: both.toSpliced(3, 1) },
    { assets: [...release.assets, short, { ...signature, browser_download_url: release.assets[1]!.browser_download_url }] },
    { assets: [...release.assets, { ...short, browser_download_url: short.browser_download_url.replace('https:', 'http:') }, signature] },
    { assets: [...release.assets, { ...short, browser_download_url: short.browser_download_url.replace('/example/', '/other/') }, signature] },
    { assets: [...release.assets.slice(2), previous.short, previous.signature] },
    { assets: release.assets.map(a => ({ ...a, state: 'starter' })) },
    { assets: release.assets.map(a => ({ ...a, browser_download_url: a.browser_download_url + '?extra' })) },
  ]
  let sample: unknown
  const requests = network(t, () => Response.json(sample))
  for (const change of bad) {
    sample = { ...release, ...change }
    assert.deepEqual(await checkRelease('0.1.2', lifetime), { state: 'error', reason: 'invalid' })
  }
  assert.equal(requests.length, bad.length)
})

test('conflicting GitHub digests on either the package or its signature invalidate both aliases', async t => {
  const { release, short, signature } = fixture()
  const both = [...release.assets, short, signature]
  const requests = network(t, () => Response.json(release))
  for (const mismatch of [short, signature]) {
    release.assets = both.map(a => ({ ...a, digest: 'sha256:' + (a === mismatch ? 'a' : 'b').repeat(64) }))
    assert.deepEqual(await checkRelease('0.1.2', lifetime), { state: 'error', reason: 'invalid' })
  }
  assert.equal(requests.length, 2)
})

test('a mismatch in the tagged package or its DSH requirement fails closed', async t => {
  const { release, manifest } = fixture()
  let input: unknown
  network(t, url => Response.json(url.endsWith('/latest') ? release : input))
  for (const change of [{ version: '0.1.9' }, { name: 'other' }, { dsh: null }, { engines: {} }, { engines: { dsh: 'x'.repeat(129) } }]) {
    input = { ...manifest, ...change }
    assert.deepEqual(await checkRelease('0.1.2', lifetime), { state: 'error', reason: 'invalid' })
  }
})

test('rate limits, errors and excessive responses cannot appear as up-to-date or leak diagnostics', async t => {
  const replies = [new Response(null, { status: 429 }), new Response(null, { status: 403, headers: { 'x-ratelimit-remaining': '0' } }),
    new Response(null, { status: 503 }), new Response(null, { status: 404 }), new Response('{'), new Response(' '.repeat(256 * 1024 + 1) + '{}')]
  network(t, () => { const reply = replies.shift(); if (reply) return reply; throw new TypeError('simulated network detail') })
  for (const reason of ['rate', 'rate', 'network', 'invalid', 'invalid', 'invalid', 'network']) {
    assert.deepEqual(await checkRelease('0.1.2', lifetime), { state: 'error', reason })
  }
  assert.deepEqual(await checkRelease('0.1.2', AbortSignal.abort()), { state: 'error', reason: 'timeout' })
})
