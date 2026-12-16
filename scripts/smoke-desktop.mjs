import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const exe = process.env.DSH_NODE_EXECUTABLE
if (!exe || !process.env.DSH_INSTALL_DIR) throw new Error('Run from a DSH desktop session with DSH_INSTALL_DIR and DSH_NODE_EXECUTABLE')
const env = { ELECTRON_RUN_AS_NODE: '1', NODE_DISABLE_COMPILE_CACHE: '1' }
for (const name of ['SystemRoot', 'PATH', 'TEMP', 'TMP', 'WINDIR', 'DSH_INSTALL_DIR']) {
  if (process.env[name]) env[name] = process.env[name]
}
const script = fileURLToPath(new URL('./smoke-dsh.mjs', import.meta.url))
const run = spawnSync(exe, [script, ...process.argv.slice(2)], { env, stdio: 'inherit', windowsHide: true, timeout: 45_000 })
if (run.error) throw run.error
process.exitCode = run.status ?? 1
