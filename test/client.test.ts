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
    assert.equal(entry.id, '@ff-workcli/clean-remote')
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
  let mounts = 0, locales = 0, prefix = 'remote.'
  assert.deepEqual(plugin.inject, ['slots', 'locale', 'remote', 'configForms'])
  type IconElement = { type: string; props: Record<string, unknown> }
  type Icon = (props: { size: number; active: boolean }) => IconElement
  let icon: Icon | undefined
  const entries = new Set<string>()
  const context = {
    get(name: string) {
      assert.equal(mounts, 1)
      return name === prefix + 'cleanRemoteDevices' ? {} : undefined
    },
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
    configForms: { get: (id: string) => { assert.equal(id, 'clean-remote'); return {} } },
    slots: {
      inject: (_: string, register: () => void) => register(),
      register: (e: { name: string; id?: string; key?: string }, component: Icon) => {
        if (e.name === 'plugins.bundle.config') assert.equal(e.key, '@ff-workcli/clean-remote')
        else assert.equal(e.id, 'clean-remote')
        if (e.name === 'settings.section.icon') icon = component
        entries.add(e.name)
      },
    },
    inject(deps: string[], register: (c: unknown) => void) {
      assert.deepEqual(deps, [prefix + 'cleanRemoteDevices', prefix + 'credentials'])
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
  prefix = 'remote:'
  const second = await plugin.apply(context)
  await first!()
  assert.equal(locales, 1)
  assert.equal(mounts, 1)
  assert.deepEqual([...entries], ['plugins.bundle.config', 'settings.section', 'settings.section.icon'])
  // DSH spreads owner props on the component. An exception here causes
  // the renderer to retire this icon while leaving the settings page active.
  assert.ok(icon)
  for (const size of [16, 20]) {
    const element: IconElement = icon({ size, active: size === 16 })
    assert.equal(element.type, 'svg')
    assert.equal(element.props.width, size)
    assert.equal(element.props.height, size)
    assert.equal(element.props.stroke, 'currentColor')
  }
  await second!()
  assert.equal(entries.size + locales + mounts, 0)
})
