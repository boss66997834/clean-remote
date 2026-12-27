import type { UpdateCheck } from '../host/updates.ts'

// Public help only. Never construct these links from the user's relay URL.
export const setupLinks = {
  node: 'https://nodejs.org/en/download',
  nodeZh: 'https://nodejs.org/zh-cn/download',
  tar: 'https://www.gnu.org/software/tar/',
  nginx: 'https://nginx.org/en/docs/install.html',
  websocket: 'https://nginx.org/en/docs/http/websocket.html',
} as const

export const relayExample = 'https://relay.example.org:8443/remote/'

/** Use the same verified release page as the existing explicit update check. */
export function relayGuides(release?: UpdateCheck) {
  if (!release || release.state === 'error') return
  const { page, latest } = release
  const suffix = `/releases/tag/v${latest}`
  if (!/^https:\/\/github\.com\/[a-zA-Z0-9-]+\/clean-remote\/releases\/tag\/v\d+\.\d+\.\d+$/.test(page) || !page.endsWith(suffix)) return
  const docs = `${page.slice(0, -suffix.length)}/blob/v${latest}/docs`
  return { page, version: latest, guide: `${docs}/SELF-HOST.md`, signatures: `${docs}/ARTIFACTS.md` }
}
