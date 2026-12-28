import assert from 'node:assert/strict'
import test from 'node:test'
import { remoteHandler } from '../src/connections/handler.ts'
import { allowsEndpoint, allowsApiRequest, allowsApiCall } from '../src/gate/gate.ts'
import { createHostAdapter, type DshServices } from '../src/host/adapter.ts'

const origin = 'https://tunnel.invalid'
const peer = { dispose: async () => {} }
function fixture() {
  const seen: string[] = []
  const dsh: DshServices = {
    webServer: { async readResource(req, source) {
      assert.equal(source, peer)
      assert.equal(req.headers.get('cookie'), null)
      seen.push(new URL(req.url).pathname)
      return new Response('asset', { headers: { 'set-cookie': 'fixture', 'content-type': 'text/html' } })
    } },
    connection: {
      createPeer: () => peer,
      createSharedFetchHandler: () => ({ async fetch(req, source) {
        assert.equal(source, peer)
        seen.push(new URL(req.url).pathname)
        return Response.json({ ok: true })
      } }),
    },
    typertGateway: { wireStream: {
      async open(endpoint, _payload, _uplink, source) {
        assert.equal(source, peer)
        seen.push(endpoint)
        return (async function* () { yield 'fixture' })()
      },
      failure: () => assert.fail('policy refusals are local'),
    } },
  }
  const gate = remoteHandler(createHostAdapter(dsh), peer, () => {})
  const signal = new AbortController().signal
  const post = (path: string, args: unknown, method = path) => gate.fetch(new Request(`${origin}/api/${path}`, {
    method: 'POST', body: JSON.stringify({ type: 'client-request', rpcId: 'check', method, payload: { args } }),
  }), signal)
  return { seen, gate, signal, post, dsh }
}

test('a host without scoped transport support cannot start remote access', () => {
  const { dsh } = fixture()
  for (const service of [dsh.connection, dsh.webServer, dsh.typertGateway.wireStream]) {
    for (const key of Object.keys(service)) {
      const descriptor = Object.getOwnPropertyDescriptor(service, key)!
      Reflect.deleteProperty(service, key)
      assert.throws(() => createHostAdapter(dsh), /Missing DSH peer transport/)
      Object.defineProperty(service, key, descriptor)
    }
  }
})

test('legacy history RPC is routed only to the reviewed events endpoint', async () => {
  const { post, seen, gate, signal } = fixture()
  assert.equal(allowsEndpoint('session/page'), false)
  assert.throws(() => gate.openStream('session/page', {}, (async function* () {})(), signal), /not available/)
  const denied = await post('session/page', {}, 'credentials/set')
  assert.equal((await denied.json()).result.error.code, 'remote-access/forbidden')
  await post('session/page', { request: { address: { kind: 'session', sessionId: 'test' } } })
  assert.deepEqual(seen, ['/api/session/events'])
})

test('only reviewed actions reach the gateway, over either transport', async () => {
  const { seen, gate, signal, post } = fixture()
  for (const endpoint of [
    'workspace/updateEnvironment', 'workspace/checkResources',
    'session/modelCatalog', 'session/initializeDefaultModel', 'models/initializeDefaultModel', 'commands/execute',
    'permissionPresets/set', 'workspace/archiveAllSessions', 'terminal/create', 'cuaAccess/set', 'settings/replace',
    'pluginManager/installBundle', 'pluginManager/updateBundle', 'cleanRemoteDevices/checkUpdate',
    'cleanRemoteDevices/recover', 'cleanRemoteDevices/resume', 'cleanRemoteDevices/retry',
    'actionCards/act', 'credentials/set', 'credentials/describe', 'remoteConnection/create',
    'deviceHub/list', 'cleanRemoteDevices/createInvite', 'cleanRemoteDevices/decide', 'cleanRemoteDevices/revoke',
    'schedule/update', 'calendar/deleteEvent', 'desktopFiles/open', 'unreviewed/extension',
  ]) {
    assert.equal(allowsEndpoint(endpoint), false)
    const r = await post(endpoint, {})
    assert.equal((await r.json()).result.error.code, 'remote-access/forbidden')
    assert.throws(() => gate.openStream(endpoint, {}, (async function* () {})(), signal), /not available/)
  }
  assert.deepEqual(seen, [])
  for (const name of ['session/list', 'session/events', 'models/catalog', 'session/prompt', 'userQuestions/answer', '$events/result']) await post(name, {})
  for await (const item of gate.openStream('session/follow', {}, (async function* () {})(), signal)) assert.equal(item, 'fixture')
  assert.equal(seen.length, 7)
})

test('session creation requires an existing workspace ID and never a raw directory', async () => {
  const { seen, post } = fixture()
  for (const request of [{}, { cwd: '/' }, { workspaceId: '  ' }, { workspaceId: 'test', cwd: '/' }, { workspaceId: 'test', extra: true }]) {
    assert.equal((await post('session/create', { request })).headers.get('x-selfhost-policy'), 'local-only')
  }
  assert.equal(allowsEndpoint('session/create'), false)
  await post('session/create', { request: { workspaceId: 'test' } }, 'credentials/set')
  assert.deepEqual(seen, [])
  await post('session/create', { request: { workspaceId: 'test' } })
  assert.deepEqual(seen, ['/api/session/create'])
})

test('only a single, explicit preview acknowledgement can use settings mutation', async () => {
  const { seen, post } = fixture()
  const op = { op: 'set', path: ['welcomeNoticeVersion'], value: 'v1' }
  const args = { ns: 'ui-settings-general', ops: [op] }
  assert.equal(allowsApiRequest('POST', '/api/settings/mutate'), false)
  assert.equal(allowsApiCall('POST', '/api/settings/mutate', args), true)
  for (const bad of [null, { ...args, ns: 'clean-remote' }, { ...args, ops: [op, op] },
    { ...args, ops: [{ ...op, path: ['theme'] }] }, { ...args, ops: [{ ...op, merge: true }] },
    { ...args, ops: [{ ...op, value: 'x'.repeat(40_000) }] }]) {
    await post('settings/mutate', bad)
  }
  assert.deepEqual(seen, [])
  await post('settings/mutate', args)
  assert.deepEqual(seen, ['/api/settings/mutate'])
})

test('only the host shell and client assets are served, always with the paired Peer', async () => {
  const { gate, seen, signal } = fixture()
  for (const path of ['/', '/assets/main.js', '/plugins/??app,other&rev=test', '/icon-192.png']) {
    const response = await gate.fetch(new Request(origin + path, { headers: { cookie: 'fixture' } }), signal)
    assert.equal(response.status, 200)
    assert.equal(response.headers.has('set-cookie'), false)
  }
  for (const path of ['/connect', '/login', '/app/open-in-app/apps', '/assets/a%2fb', '/arbitrary']) {
    assert.equal((await gate.fetch(new Request(origin + path), signal)).status, 404)
  }
  assert.equal((await gate.fetch(new Request(origin + '/api/credentials/set'), signal)).status, 403)
  assert.equal(seen.length, 4)
})

test('the remote shell carries touch scrolling rules without replacing search, rows or scripts', async () => {
  const { dsh, gate, signal } = fixture()
  const html = '<!doctype html><html><head><meta charset="utf-8"><script>window.__DSH_REMOTE_ACCESS__={}</script></head><body>会话</body></html>'
  dsh.webServer.readResource = async (request, source) => {
    assert.equal(source, peer)
    assert.equal(request.headers.has('cookie'), false)
    return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', etag: 'old', 'last-modified': 'old' } })
  }
  for (const path of ['/', '/?lang=zh', '/index.html']) {
    const response = await gate.fetch(new Request(origin + path, { headers: { cookie: 'fixture' } }), signal)
    const page = await response.text()
    const style = page.match(/<style data-clean-remote-sidebar>([^<]+)<\/style>/)
    assert.ok(style && page.includes(style[0] + '</head>'))
    assert.equal(page.replace(style[0], ''), html)
    assert.match(style[1]!, /@media \(pointer: coarse\)/)
    assert.match(style[1]!, /\[data-sidebar-scrollport\].*\[data-sidebar-list-area\]\s*\{\s*overflow-y: auto;/)
    assert.match(style[1]!, /:has\(> \[data-sidebar-workspace-header\] \+ \[data-sidebar-list-area\]\)\s*\{\s*max-height: none;/)
    assert.doesNotMatch(style[1]!, /(?:^|[;{])\s*height:|touch-action:\s*none|!important|url\(/)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal(response.headers.has('etag') || response.headers.has('last-modified'), false)
  }
})

test('sidebar compatibility leaves other resources, errors and encoded bodies untouched', async () => {
  const { dsh, gate, signal } = fixture()
  const shell = '<head></head><script>window.__DSH_REMOTE_ACCESS__={}</script>'
  for (const [path, method, type, status, encoding, content] of [
    ['/assets/app.html', 'GET', 'text/html', 200, '', shell],
    ['/plugins/app', 'GET', 'text/html', 200, '', shell],
    ['/', 'HEAD', 'text/html', 200, '', null],
    ['/', 'GET', 'text/html', 404, '', shell],
    ['/', 'GET', 'text/plain', 200, '', shell],
    ['/', 'GET', 'text/html', 200, 'br', shell],
    ['/', 'GET', 'text/html', 200, '', '<head></head><body>Other page</body>'],
    ['/', 'GET', 'text/html', 200, '', '__DSH_REMOTE_ACCESS__'],
  ] as const) {
    dsh.webServer.readResource = async () => new Response(content, {
      status, headers: { 'content-type': type, etag: 'original', ...(encoding && { 'content-encoding': encoding }) },
    })
    const response = await gate.fetch(new Request(origin + path, { method }), signal)
    assert.equal(response.status, status)
    assert.equal(response.headers.get('etag'), 'original')
    assert.equal(await response.text(), content ?? '')
  }
})
