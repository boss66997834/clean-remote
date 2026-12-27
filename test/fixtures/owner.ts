import assert from 'node:assert/strict'
import { join, sep } from 'node:path'
import { HostStore } from '../../src/devices/store.ts'

const [, , path, action] = process.argv
const home = process.env.DSH_HOME
assert.ok(home && path && path.startsWith(join(home, 'plugins', 'clean-remote') + sep))
const store = await HostStore.open(path)
await store.arm()
if (action === 'pair') await store.add({ key: 'three', name: 'Tablet', pairedAt: new Date().toISOString() })
else if (action === 'revoke') await store.remove('one')
else if (action === 'pending') store.beginRemoval('one') // exit before the full list write
else assert.equal(action, 'start')
// Exit normally without disarming so the next Host can verify that this owner has gone.
