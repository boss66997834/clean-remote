/** Keep only the two short download blocks in sync. Long-form documents stand on their own. */
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = new URL('../', import.meta.url)
const { name, version, engines } = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'))
const archive = `${name.slice(1).replace('/', '-')}-${version}.tgz`
const minimum = engines.dsh.replace(/^\^/, '')
const series = minimum.split('.').slice(0, 2).join('.') + '.x'
export const releasePath = `../../releases/tag/v${version}`
export const guides = [
  {
    file: 'README.md', language: 'zh', prefix: '',
    download: [
      `**[下载 v${version}](${releasePath})** · Windows DSH ${series}（从 \`${minimum}\` 起） · [English](docs/EN.md)`,
      `选择 \`${archive}\`，按[验签说明](docs/ARTIFACTS.md)核对后安装。包内含电脑插件、中继和手机网页。`,
    ].join('\n\n'),
  },
  {
    file: 'docs/EN.md', language: 'en', prefix: '../',
    download: [
      `**[Download v${version}](../${releasePath})** · Windows DSH ${series} (from \`${minimum}\`) · [中文](../README.md)`,
      `Choose \`${archive}\` and [verify the signatures](ARTIFACTS.md) before installing. The package includes the desktop plugin, relay and mobile web client.`,
    ].join('\n\n'),
  },
]

export function syncDownload(text, download) {
  const start = '<!-- download:start -->', end = '<!-- download:end -->'
  const before = text.indexOf(start), after = text.indexOf(end)
  if (before < 0 || after <= before || before !== text.lastIndexOf(start) || after !== text.lastIndexOf(end)) {
    throw new Error('Expected one ordered download block')
  }
  return text.slice(0, before + start.length) + '\n' + download + '\n' + text.slice(after)
}

if (process.argv[2] === '--write' && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const { file, download } of guides) {
    const path = new URL(file, root)
    const text = readFileSync(path, 'utf8')
    const next = syncDownload(text, download)
    if (text !== next) writeFileSync(path, next)
  }
}
