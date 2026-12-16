/** DSH displays the packaged README but does not navigate relative links.
 * Keep the documents there, not in the settings bundle or a remote service. */
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = new URL('../', import.meta.url)
const read = file => readFileSync(new URL(file, root), 'utf8')
const sources = [
  ['取用记录', 'UPSTREAM.md'], ['MIT 许可', 'LICENSE'], ['第三方声明', 'THIRD_PARTY_NOTICES.md'],
  ['版本变更', 'CHANGELOG.md'], ['参与贡献', 'CONTRIBUTING.md'],
]

export function projectDetails() {
  return sources.map(([title, file]) => {
    const source = read(file).trim()
    if (!source) throw new Error(`Empty project document: ${file}`)
    const body = file === 'LICENSE' ? '```text\n' + source + '\n```' : source
      .replace(/^# [^\n]+\n+/, '').replace(/^## /gm, '#### ')
      .replace(/\[([^\]]+)\]\((?!https:\/\/)[^)]+\)/g, '$1')
    return `### ${title}\n\n${body}`
  }).join('\n\n')
}

if (resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv[2] === '--write') {
  const original = read('README.md')
  const start = '<!-- project-details:start -->', end = '<!-- project-details:end -->'
  if (original.split(start).length !== 2 || original.split(end).length !== 2 || original.indexOf(end) <= original.indexOf(start)) {
    throw new Error('README section boundaries must be unique and ordered')
  }
  const updated = original.slice(0, original.indexOf(start) + start.length) + '\n\n' + projectDetails() + '\n\n' + original.slice(original.indexOf(end))
  if (updated !== original) writeFileSync(new URL('README.md', root), updated)
}
