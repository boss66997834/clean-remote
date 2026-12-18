/** The relay serves this page at its base and h/<hostId>/. Its <base> keeps every link below that mount. */
import { MAX_DEVICE_NAME, parsePairingLink, type PairingLink } from '../protocol/auth.ts'
import { ChannelClosed } from '../protocol/channel.ts'
import { Close } from '../protocol/close-codes.ts'
import { appPath, hostPath, parseHostPath, returnHost, type BridgeRequest, type BridgeResponse, type FetchMessage, type RemoteTunnel } from './bridge.ts'
import { HostLink, pair, Refused, type HostLinkState } from './connection.ts'
import { forgetHost, pairedHost, pairedHosts, pairingTarget, rememberHost, rememberTiming, withPairingLock, type PairedHost } from './hosts.ts'
import { fill, fillWait, textFor } from './text.ts'

type Child = Node | string | false | undefined
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const element = Object.assign(document.createElement(tag), props)
  element.append(...children.filter(child => child !== false && child !== undefined))
  return element
}

const text = textFor(navigator.language)
const base = new URL(document.baseURI)
const main = document.querySelector('main')!
const page = new AbortController()
const live = h('div', { role: 'status', className: 'sr' })
const bar = h('div', { id: 'bar', hidden: true })
const banner = h('div', { id: 'banner', hidden: true, role: 'status' })
const nav = h('nav', { hidden: true })
let ticker: ReturnType<typeof setInterval> | undefined
let startTimer: ReturnType<typeof setTimeout> | undefined
document.body.prepend(nav)
document.body.append(live, bar, banner)
document.documentElement.lang = text.lang
document.title = text.title
addEventListener('pagehide', () => page.abort(), { once: true })
page.signal.addEventListener('abort', () => { clearInterval(ticker); clearTimeout(startTimer) }, { once: true })
// A restored page has already disposed its tunnel. Reload only its GET entry, never a pairing request.
addEventListener('pageshow', event => { if (event.persisted) location.reload() })

const note = (content: string): HTMLParagraphElement => h('p', { className: 'note', textContent: content })
const back = (label = text.back): HTMLAnchorElement => h('a', { className: 'button', href: '?list', textContent: label })
const button = (label: string, action: () => void): HTMLButtonElement => h('button', { type: 'button', textContent: label, onclick: action })

function show(title: string, ...children: Child[]): void {
  nav.hidden = true
  banner.hidden = true
  clearInterval(ticker)
  clearTimeout(startTimer)
  const heading = h('h1', { textContent: title, tabIndex: -1 })
  main.replaceChildren(h('div', { className: 'card' },
    h('header', {}, h('img', { src: 'icon.svg', alt: '', width: 48, height: 48 }), text.title),
    h('section', {}, heading, ...children),
    h('footer', {}, note(text.intro), h('a', { href: 'licenses.txt', target: '_blank', rel: 'noopener noreferrer', textContent: text.licenses })),
  ))
  heading.focus({ preventScroll: true })
}

function countdown(message: HTMLElement, template: string, until: number, name = ''): void {
  const tick = (): void => {
    const value = fillWait(template, until, name)
    if (value !== message.textContent) message.textContent = value
  }
  tick()
  ticker = setInterval(tick, 1000)
}

function failure(error: unknown): string {
  if (error instanceof Refused) return text.refused[error.reason] ?? text.denied
  if (error instanceof ChannelClosed && error.code === Close.hostOffline) return text.hostOffline
  return text.connectFailed
}

function form(submit: () => void, label: string, ...children: Child[]): HTMLFormElement {
  return h('form', { noValidate: true, onsubmit: event => { event.preventDefault(); submit() } },
    ...children, h('button', { className: 'primary', type: 'submit', textContent: label }))
}

// ---- the base URL: paired computers and pairing ----

let entryRevision = 0
let submitting = false

async function home(): Promise<void> {
  const revision = ++entryRevision
  const hosts = await pairedHosts()
  if (page.signal.aborted || revision !== entryRevision) return
  if (hosts.length === 1 && !new URLSearchParams(location.search).has('list')) return location.replace(hostPath(hosts[0]!.hostId))
  const paste = h('input', { type: 'url', placeholder: text.pastePlaceholder, autocomplete: 'off', spellcheck: false, dir: 'ltr' })
  const error = h('p', { role: 'alert', id: 'link-error' })
  paste.setAttribute('aria-describedby', error.id)
  const invalid = (message: string): void => {
    paste.setAttribute('aria-invalid', 'true')
    error.textContent = message
    paste.focus()
  }
  paste.oninput = () => { paste.removeAttribute('aria-invalid'); error.textContent = '' }
  const go = (): void => {
    let url: URL
    try { url = new URL(paste.value.trim()) } catch { return invalid(text.badLink) }
    const target = returnHost(url, base)
    if (target) return location.replace(hostPath(target))
    const link = parsePairingLink(url.hash)
    if (!link || url.username || url.password || url.search) return invalid(text.badLink)
    if (url.origin !== base.origin || url.pathname !== base.pathname) return invalid(text.wrongRelay)
    paste.value = ''
    void showPairing(link, url.href)
  }
  const remove = async (host: PairedHost): Promise<void> => {
    if (!confirm(fill(text.confirmForget, { name: host.name }))) return
    try { await forgetHost(host); if (revision === entryRevision) await home() } catch { show(text.storage, back()) }
  }
  show(hosts.length ? text.hosts : text.first,
    hosts.length === 0 ? note(text.noHosts) : h('ul', {}, ...hosts.map(host => h('li', {},
      h('strong', { textContent: host.name, dir: 'auto' }),
      h('a', { className: 'button primary', href: hostPath(host.hostId), textContent: text.open, ariaLabel: `${text.open} ${host.name}` }),
      h('button', { textContent: text.forget, ariaLabel: `${text.forget} ${host.name}`, onclick: () => void remove(host) }),
    ))),
    form(go, text.pasteGo, h('label', {}, text.pasteLabel, paste), error),
  )
}

const isIos = (): boolean => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.userAgent.includes('Macintosh') && navigator.maxTouchPoints > 1)
const standalone = (): boolean => matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true

function deviceName(): string {
  const agent = navigator.userAgent
  const device = /iPhone/.test(agent) ? 'iPhone' : /iPad/.test(agent) || isIos() ? 'iPad' : /Android/.test(agent) ? 'Android'
    : /Mac OS X/.test(agent) ? 'Mac' : /Windows/.test(agent) ? 'Windows' : /Linux/.test(agent) ? 'Linux' : ''
  const browser = /EdgA?\/|EdgiOS/.test(agent) ? 'Edge' : /Firefox|FxiOS/.test(agent) ? 'Firefox' : /Chrome|CriOS/.test(agent) ? 'Chrome' : /Safari/.test(agent) ? 'Safari' : ''
  return [device, browser].filter(Boolean).join(' ') || 'Browser'
}

// Both QR links and pasted invitations enter here, before any iOS prompt or key generation.
async function resumeIfKnown(link: PairingLink, signal: AbortSignal): Promise<boolean> {
  const revision = entryRevision
  try {
    const target = await pairingTarget(link)
    if (signal.aborted || revision !== entryRevision) return true
    if (target === 'new') return false
    if (target === 'resume') location.replace(hostPath(link.hostId))
    else show(text.keyConflict, back())
  } catch { if (!signal.aborted && revision === entryRevision) show(text.storage, back()) }
  return true
}

async function showPairing(link: PairingLink, href: string): Promise<void> {
  if (submitting || page.signal.aborted) return
  entryRevision++
  show(text.checkingPairing, back(text.cancel))
  if (await resumeIfKnown(link, page.signal)) return
  if (isIos() && !standalone()) {
    const result = h('p', { role: 'status' })
    const copy = button(text.copyLink, async () => {
      try { await navigator.clipboard.writeText(href); result.textContent = text.copied }
      catch { result.textContent = text.copyFailed }
    })
    copy.className = 'primary'
    return show(text.pairTitle, note(text.iosInstall), copy, result, button(text.pairHere, () => showPairingForm(link)), back(text.cancel))
  }
  showPairingForm(link)
}

function showPairingForm(link: PairingLink): void {
  const name = h('input', { value: deviceName(), maxLength: MAX_DEVICE_NAME, autocomplete: 'off' })
  const controller = new AbortController()
  const { signal } = controller
  const cancel = button(text.cancel, () => { controller.abort(); show(text.cancelled, back()) })
  let started = false
  const submit = async (): Promise<void> => {
    // Another tab may have completed pairing while this form was open.
    if (await resumeIfKnown(link, signal)) return
    const wait = h('p')
    show(text.pairing, wait, cancel)
    try {
      const host = await pair(link, name.value.trim() || deviceName(), code => {
        show(text.confirmTitle, h('p', { className: 'code', dir: 'ltr', role: 'status' }, `${code.slice(0, 3)} ${code.slice(3)}`), note(text.confirmHint), cancel)
        live.textContent = `${text.confirmTitle} ${code.split('').join(' ')}`
      }, signal, until => countdown(wait, text.authenticating, until))
      if (signal.aborted) return
      try { await rememberHost(host) } catch (error) {
        if (error instanceof DOMException && error.name === 'ConstraintError' && await resumeIfKnown(link, signal)) return
        if (!signal.aborted) show(text.notSaved, back())
        return
      }
      if (!signal.aborted) { show(text.paired); location.replace(hostPath(host.hostId)) }
    } catch (error) {
      if (!signal.aborted) show(failure(error), back())
    }
  }
  const start = async (): Promise<void> => {
    if (started || submitting || page.signal.aborted) return
    started = true
    submitting = true
    const abort = (): void => controller.abort()
    page.signal.addEventListener('abort', abort, { once: true })
    try {
      const claimed = await withPairingLock(link.hostId, submit)
      if (!claimed && !signal.aborted) show(text.pairingElsewhere, back())
    } catch {
      if (!signal.aborted) show(text.storage, back())
    } finally {
      submitting = false
      live.textContent = ''
      page.signal.removeEventListener('abort', abort)
    }
  }
  show(text.pairTitle, form(() => void start(), text.pairGo, h('label', {}, text.deviceName, name), note(text.deviceNameHint), note(text.pairOwn)), back(text.cancel))
}

// ---- h/<hostId>/: one tunnel for both the document and its streams ----

async function openHost(hostId: string): Promise<void> {
  const host = await pairedHost(hostId)
  if (!host) return show(text.notPaired, note(text.noHosts), back(text.list))
  const { signal } = page
  // Keep even old paired names out of browser history and tab previews.
  document.title = text.title
  show(fill(text.connecting, { name: host.name }), back(text.cancel))
  const updating = navigator.serviceWorker.controller !== null
  try {
    const registration = await navigator.serviceWorker.register('sw.js', { scope: 'h/' })
    await activated(registration, signal)
  } catch {
    if (!signal.aborted) show(text.startFailed, button(text.reload, () => location.reload()), back())
    return
  }
  if (signal.aborted) return
  if (updating) navigator.serviceWorker.addEventListener('controllerchange', () => notice(text.update), { once: true, signal })
  const link = new HostLink(host, state => status(host, link, state))
  installBridge(link, signal)
  signal.addEventListener('abort', () => link.stop(), { once: true })
  document.addEventListener('visibilitychange', () => { if (!document.hidden) link.check() }, { signal })
  addEventListener('online', () => link.check(), { signal })
  link.start()
}

async function activated(registration: ServiceWorkerRegistration, signal: AbortSignal): Promise<void> {
  const worker = registration.installing ?? registration.waiting ?? registration.active
  if (worker === null) throw new Error('no worker')
  const { promise, resolve, reject } = Promise.withResolvers<void>()
  const check = (): void => {
    if (signal.aborted || worker.state === 'redundant') reject(new Error('worker unavailable'))
    else if (worker.state === 'activated') resolve()
  }
  const timer = setTimeout(() => reject(new Error('worker timed out')), 20_000)
  try {
    worker.addEventListener('statechange', check)
    signal.addEventListener('abort', check)
    check()
    await promise
  } finally {
    clearTimeout(timer)
    worker.removeEventListener('statechange', check)
    signal.removeEventListener('abort', check)
  }
}

function installBridge(link: HostLink, lifetime: AbortSignal): void {
  const write = /^\/api\/(?:session\/(?:prompt|cancel|create|selectModel|updateQueue)|\$events\/result|userQuestions\/answer|fileUploads\/upload)(?:\?|$)/
  const fetchVia = async (request: BridgeRequest, signal?: AbortSignal | null): Promise<BridgeResponse> => {
    const tunnel = link.tunnel
    if (!tunnel) return { error: 'not connected to the computer' }
    try {
      const response = await tunnel.fetch({
        method: request.method, url: request.url, headers: Object.fromEntries(request.headers),
        ...request.body !== undefined && { body: new Uint8Array(request.body) },
      }, signal ?? undefined)
      if (response.headers.get('x-selfhost-policy') === 'local-only') notice(text.limited, false)
      return { status: response.status, headers: [...response.headers], body: await response.arrayBuffer() }
    } catch (error) {
      if (signal?.aborted) throw signal.reason
      if (!lifetime.aborted && request.method === 'POST' && write.test(request.url)) notice(text.noReceipt, false)
      return { error: String(error) }
    }
  }
  const remoteTunnel: RemoteTunnel = {
    fetch: fetchVia,
    async *openStream(endpoint, payload, signal, uplink) {
      const tunnel = link.tunnel
      if (!tunnel) throw new Error('not connected to the computer')
      for await (const item of tunnel.openStream(endpoint, payload, signal, uplink)) {
        if (endpoint === '$events' && (item as { type?: unknown } | null)?.type === 'ready' && tunnel === link.tunnel) {
          const frame = main.querySelector('iframe')
          if (frame) {
            frame.dataset.ready = 'true'
            clearTimeout(startTimer)
            if (banner.dataset.message === text.slowStart) banner.hidden = true
            const statusLine = nav.querySelector('span')
            if (statusLine) live.textContent = statusLine.textContent = fill(text.connected, { name: frame.title })
          }
        }
        yield item
      }
    },
  }
  Object.assign(window, { remoteTunnel })
  lifetime.addEventListener('abort', () => Reflect.deleteProperty(window, 'remoteTunnel'), { once: true })
  navigator.serviceWorker.addEventListener('message', ({ data, ports, source, origin }: MessageEvent<FetchMessage>) => {
    const port = ports[0]
    if (data?.kind !== 'fetch' || !port || origin !== base.origin || !source || source !== navigator.serviceWorker.controller) return
    void fetchVia(data.request).then(reply => port.postMessage(reply, 'body' in reply ? [reply.body] : [])).finally(() => port.close())
  }, { signal: lifetime })
  navigator.serviceWorker.startMessages()
}

function status(host: PairedHost, link: HostLink, state: HostLinkState): void {
  clearInterval(ticker)
  clearTimeout(startTimer)
  const frame = main.querySelector('iframe')
  bar.hidden = true
  if (state.state === 'unpaired' || state.state === 'denied') {
    if (state.state === 'unpaired' && (state.reason === 'revoked' || state.reason === 'unknown-device')) {
      void forgetHost(host).catch(() => { live.textContent = text.storage })
    }
    show(state.state === 'denied' ? text.denied : text.refused[state.reason] ?? text.denied, back())
    page.abort()
    return
  }
  if (state.state === 'connected') {
    void rememberTiming(host, state.timing).catch(() => {
      if (!page.signal.aborted && banner.hidden) notice(text.timingNotSaved, false)
    })
    const connection = h('span', { textContent: frame?.dataset.ready ? fill(text.connected, { name: state.host }) : text.starting })
    live.textContent = connection.textContent
    nav.replaceChildren(connection, back(text.list))
    nav.hidden = false
    if (frame && !frame.hasAttribute('data-load-failed')) frame.inert = false
    else {
      // Only retry the initial document GET if the preamble never ran. A live
      // DSH page recovers its own streams and keeps its drafts in place.
      if (frame) banner.hidden = true
      const app = h('iframe', { src: appPath(host.hostId), title: state.host })
      app.onload = () => {
        if (!app.contentDocument?.documentElement.hasAttribute('data-eduwork-remote')) {
          app.setAttribute('data-load-failed', '')
          notice(text.startFailed)
        }
        app.onload = null
      }
      main.replaceChildren(app)
    }
    startTimer = setTimeout(() => {
      const current = main.querySelector('iframe')
      if (current && !current.dataset.ready && banner.hidden) notice(text.slowStart)
    }, 30_000)
    return
  }
  if (frame) frame.inert = true
  const message = h('span')
  const canRetry = state.state === 'waiting' || state.state === 'paused'
  const controls = [message, ...canRetry ? [button(text.retry, () => link.retry())] : [], back(text.leave)]
  if (frame) {
    bar.replaceChildren(...controls)
    bar.hidden = false
  } else show(host.name, ...controls)
  if (state.state === 'authenticating') countdown(message, text.authenticating, state.until)
  else if (state.state === 'waiting') countdown(message, state.offline ? text.waitingOffline : text.waitingLost, state.retryAt, host.name)
  else if (state.state === 'paused') message.textContent = state.offline ? text.hostOffline : text.paused
  else message.textContent = fill(text.connecting, { name: host.name })
  live.textContent = message.textContent
}

function notice(message: string, allowReload = true): void {
  banner.dataset.message = message
  banner.replaceChildren(message, ...(allowReload ? [button(text.reload, () => location.reload())] : []), button(text.later, () => { banner.hidden = true }))
  banner.hidden = false
}

async function boot(fragmentChange = false): Promise<void> {
  const href = location.href
  const hash = location.hash
  if (hash) history.replaceState(null, '', location.pathname + location.search)
  // A new fragment can arrive without a document load. Never replace an active connection or approval.
  if (fragmentChange && (!hash || submitting || page.signal.aborted || location.pathname !== base.pathname)) return
  if (!isSecureContext || base.origin !== location.origin) return show(text.secure)
  if (!('serviceWorker' in navigator) || !crypto.subtle || !Promise.withResolvers) return show(text.noServiceWorker)
  if (!('indexedDB' in window)) return show(text.storage)
  if (hash) {
    const link = parsePairingLink(hash)
    if (!link || location.pathname !== base.pathname || location.search) {
      entryRevision++
      return show(text.badLink, back())
    }
    return showPairing(link, href)
  }
  const target = parseHostPath(location.pathname.slice(base.pathname.length))
  return target !== undefined && target.rest === '' ? openHost(target.hostId) : home()
}
addEventListener('hashchange', () => { void boot(true).catch(() => show(text.storage, back())) })
void boot().catch(() => show(text.storage, back()))
