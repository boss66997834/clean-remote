import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, get } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { webClient } from '../../src/relay/web.ts'

const HOST_ID = 'A'.repeat(43)

test('the relay serves the loader page for every page path below its own, its files, and nothing else', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'web-client-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(join(dir, 'index.html'), '<!doctype html><head>loader')
  await writeFile(join(dir, 'sw.js'), 'worker')
  await writeFile(join(dir, 'icon.svg'), '<svg/>')
  await writeFile(join(dir, 'licenses.txt'), 'synthetic license')
  await writeFile(join(dir, 'constructor'), 'not public')
  for (const name of ['relay.env', 'clean-remote.access.json']) await writeFile(join(dir, name), 'not public')
  const server = createServer()
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  const web = webClient(dir, 'https://relay.test/remote/')
  server.on('request', (request, response) => void web(request, response))

  for (const path of ['/remote/', `/remote/h/${HOST_ID}/`]) {
    const response = await fetch(origin + path)
    // The page names the base, which its own relative URLs resolve against.
    assert.equal(await response.text(), '<!doctype html><head>\n<base href="/remote/">loader', path)
    assert.match(response.headers.get('content-security-policy')!, /connect-src 'self' wss:\/\/relay\.test\/remote\/;.*base-uri 'self';.*frame-ancestors 'none'$/)
    assert.equal(response.headers.get('x-frame-options'), 'DENY')
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
  }
  const worker = await fetch(`${origin}/remote/sw.js`)
  assert.equal(await worker.text(), 'worker')
  assert.equal(worker.headers.get('content-type'), 'text/javascript; charset=utf-8')
  assert.equal(worker.headers.get('cache-control'), 'no-cache')
  assert.equal(worker.headers.get('content-security-policy'), null)
  const icon = await fetch(`${origin}/remote/icon.svg`)
  assert.equal(icon.headers.get('content-type'), 'image/svg+xml')
  assert.equal(await icon.text(), '<svg/>')
  const licenses = await fetch(`${origin}/remote/licenses.txt`)
  assert.equal(licenses.headers.get('content-type'), 'text/plain; charset=utf-8')
  assert.equal(licenses.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(await licenses.text(), 'synthetic license')
  const head = await fetch(`${origin}/remote/licenses.txt`, { method: 'HEAD' })
  assert.equal(head.headers.get('content-length'), String('synthetic license'.length))
  assert.equal(await head.text(), '')
  assert.equal(await (await fetch(`${origin}/remote/healthz`)).text(), 'ok')
  const bare = await fetch(`${origin}/remote?list`, { redirect: 'manual' })
  assert.equal(bare.status, 301)
  assert.equal(bare.headers.get('location'), '/remote/?list')

  // The interface comes from the Host through the Service Worker, never from the relay; nothing outside its path is the relay's.
  for (const path of [
    `/remote/h/${HOST_ID}/app/`, '/remote/h/short/', '/remote/index.html', '/remote/../package.json', '/remote/lib/relay.js',
    '/remote/relay.env', '/remote/clean-remote.access.json', '/remote/%72elay.env', '/remote/clean-remote.access.json?download',
    '/', '/sw.js', '/healthz', `/h/${HOST_ID}/`, '/remote/constructor', '/remote/__proto__', '/remote/toString', '/remote/loader.js',
  ]) {
    assert.equal((await fetch(origin + path)).status, 404, path)
  }
  assert.equal((await fetch(`${origin}/remote/`, { method: 'POST' })).status, 404)
  assert.equal((await fetch(`${origin}/remote`, { method: 'POST', redirect: 'manual' })).status, 404)

  // Pass raw request targets without the URL normalization performed by fetch().
  for (const path of ['//relay.test/remote/', '//[', '/remote/../remote/sw.js', '/remote/%2e%2e/remote/licenses.txt', '/remote/%2fsw.js']) {
    const status = await new Promise<number | undefined>((resolve, reject) => {
      get(origin, { path }, response => {
        response.resume()
        resolve(response.statusCode)
      }).on('error', reject)
    })
    assert.equal(status, 404, path)
  }
  assert.equal(await (await fetch(`${origin}/remote/healthz`)).text(), 'ok')
})
