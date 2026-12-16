/** Contract checks only: no simulated rendering or browser claims. */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { descriptors } from '../src/typert.ts'

test('built settings module loads once, disposes old registrations, and stays absent on remote browsers', async t => {
  const npm = createRequire(import.meta.url)
  type Plugin = typeof import('../src/client/index.tsx')
  let plugin: Plugin | undefined
  const win = { __ModuleLoader__: { load(entry: { id: string; factory(load: (key: string) => unknown): Plugin }) {
    assert.equal(entry.id, '@ff-workcli/dsh-remote-selfhost')
    plugin = entry.factory(key => {
      assert.ok(['react', 'react/jsx-runtime'].includes(key), `unexpected external: ${key}`)
      return npm(key)
    })
  } } }
  let paired = true, local = true
  Object.assign(globalThis, { window: win, document: { documentElement: { hasAttribute: () => paired } } })
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'document')
    Reflect.deleteProperty(globalThis, 'window')
  })
  await import(new URL('../lib/client.js', import.meta.url).href)
  assert.ok(plugin)
  let mounts = 0, locales = 0
  const entries = new Set<string>()
  const context = {
    locale: { register: () => { locales++; return () => { locales-- } }, bind: () => () => 'title' },
    effect: (execute: () => () => void) => execute(),
    remote: {
      $host: { get isLoopback() { return local } },
      async $mount(info: { descriptors: typeof descriptors }) {
        assert.deepEqual(info.descriptors.map(i => i.id), descriptors.map(i => i.id))
        assert.equal(mounts++, 0)
        return async () => { mounts-- }
      },
    },
    configForms: { get: (id: string) => { assert.equal(id, 'ff-remote-selfhost'); return {} } },
    slots: {
      inject: (_: string, register: () => void) => register(),
      register: (e: { name: string; id: string }) => { assert.equal(e.id, 'ff-remote-selfhost'); entries.add(e.name) },
    },
    inject(_: string[], register: (c: unknown) => void) {
      register(context)
      return { dispose: async () => { entries.clear() } }
    },
  } as unknown as Parameters<Plugin['apply']>[0]
  assert.equal(await plugin.apply(context), undefined)
  paired = false
  local = false
  assert.equal(await plugin.apply(context), undefined)
  local = true
  const first = await plugin.apply(context)
  const second = await plugin.apply(context)
  await first!()
  assert.equal(locales, 1)
  assert.equal(mounts, 1)
  assert.deepEqual([...entries], ['settings.section', 'settings.section.icon'])
  await second!()
  assert.equal(entries.size + locales + mounts, 0)
})
