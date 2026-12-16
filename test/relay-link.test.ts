import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { HostStore } from '../src/devices/store.ts'
import { probe, RelayLink } from '../src/relay-link/link.ts'
import { startRelay, until, withKey } from './loopback.ts'

test('a control link retries dropped connections but a one-shot probe does not', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'selfhost-link-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const { identity } = await HostStore.open(join(dir, 'state.json'))
  const relay = await startRelay(t)
  const signal = new AbortController().signal
  assert.deepEqual(await probe({ relay, identity, credential: withKey() }, signal), { state: 'online' })
  const srv = createServer()
  let count = 0
  srv.on('upgrade', (_req, socket) => { count++; socket.destroy() })
  await new Promise<void>(resolve => srv.listen(0, '127.0.0.1', resolve))
  t.after(() => srv.close())
  const options = { relay: `http://127.0.0.1:${(srv.address() as { port: number }).port}/`, identity, credential: withKey() }
  assert.equal((await probe(options, signal)).state, 'offline')
  assert.equal(count, 1)
  const link = new RelayLink({ ...options, accept: () => assert.fail(), onState: () => {}, backoffMs: [25] })
  t.after(() => link.stop())
  link.start()
  await until(() => count >= 3, 'retry')
  link.stop()
  const final = count
  await new Promise(resolve => setTimeout(resolve, 100))
  assert.equal(count, final)
})
