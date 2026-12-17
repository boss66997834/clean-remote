/** Local operator commands only. Neither file is part of the HTTP API. */
import { randomBytes, randomUUID } from 'node:crypto'
import {
  closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync,
  realpathSync, unlinkSync, writeFileSync, type Stats,
} from 'node:fs'
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { parseArgs, parseEnv } from 'node:util'
import { encodeAccessFile, MAX_ACCESS_BYTES, parseAccessFile } from '../protocol/access.ts'
import { relayBase } from '../protocol/relay.ts'
import { ConfigurationError, isLoopback, relayConfig, relayHost } from './config.ts'

const ENV = 'relay.env'
const ACCESS = 'clean-remote.access.json'

function command([action, ...args]: string[]) {
  const usage = new ConfigurationError('Expected init --url <base> --dir <private-dir> [--no-start | --allow-non-loopback] or export --dir <private-dir>. See --help.')
  if (action !== 'init' && action !== 'export') throw usage
  try {
    const { values, tokens } = parseArgs({
      args, tokens: true, options: {
        dir: { type: 'string' }, url: { type: 'string' },
        'no-start': { type: 'boolean' }, 'allow-non-loopback': { type: 'boolean' },
      },
    })
    if (!values.dir?.trim() || tokens.length !== Object.keys(values).length) throw usage
    if (action === 'export' ? tokens.length !== 1 : !values.url) throw usage
    const start = action === 'init' && !values['no-start']
    const allowNonLoopback = values['allow-non-loopback'] ?? false
    if (allowNonLoopback && !start) throw usage
    return { action, dir: resolve(values.dir), url: values.url, start, allowNonLoopback }
  } catch {
    // parseArgs diagnostics include the caller's input, which may contain a credential.
    throw usage
  }
}

function under(root: string, path: string): boolean {
  const part = relative(root, path)
  return !isAbsolute(part) && part !== '..' && !part.startsWith(`..${sep}`)
}

// Windows mode bits cannot describe NTFS ACLs. The operator must restrict the parent first.
function privateOwner(stat: Stats): boolean {
  return process.platform === 'win32' || (stat.uid === process.geteuid!() && (stat.mode & 0o077) === 0)
}

function checkDirectory(dir: string, web: string, create: boolean): void {
  const unsafe = new ConfigurationError('Use a private directory outside the web root, owned by this account (0700), without links.')
  const root = parse(dir).root
  const publicDir = lstatSync(web, { throwIfNoEntry: false }) ? realpathSync.native(web) : web
  if (root === dir || under(web, dir) || under(publicDir, dir)) throw unsafe
  if (process.platform === 'win32' && !/^[a-z]:\\$/i.test(root)) throw unsafe
  // Check the path before recursive mkdir, including dangling links and Windows junctions.
  let path = root
  for (const name of dir.slice(root.length).split(sep)) {
    path = join(path, name)
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (!stat) {
      // A Windows 8.3 alias can hide the web root from the lexical checks.
      // Resolve the last existing parent before recursive mkdir has any effect.
      if (create && under(publicDir, realpathSync.native(dirname(path)))) throw unsafe
      break
    }
    if (!stat.isDirectory()) throw unsafe
    // A shared writable ancestor must protect its entries (e.g. /tmp with the sticky bit).
    if (process.platform !== 'win32' && (stat.mode & 0o002) && !(stat.mode & 0o1000)) throw unsafe
  }
  if (create) mkdirSync(dir, { recursive: true, mode: 0o700 })
  const stat = lstatSync(dir, { throwIfNoEntry: false })
  if (!stat) throw new ConfigurationError('No relay configuration directory found.')
  if (!stat.isDirectory() || !privateOwner(stat) || under(publicDir, realpathSync.native(dir))) throw unsafe
}

function readPrivate(path: string): string | undefined {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) return undefined
  const unsafe = new ConfigurationError(`Expected a private, regular file owned by this account (0600), without links and no larger than ${MAX_ACCESS_BYTES} bytes.`)
  if (!stat.isFile()) throw unsafe
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const opened = fstatSync(fd)
    if (opened.dev !== stat.dev || opened.ino !== stat.ino || !privateOwner(opened) || opened.nlink !== 1 || opened.size > MAX_ACCESS_BYTES) throw unsafe
    return readFileSync(fd, 'utf8')
  } finally {
    closeSync(fd)
  }
}

/** Publish a complete file without a check-then-rename overwrite race, even between two init processes. */
function publish(path: string, text: string): void {
  const temp = join(dirname(path), `.relay-${randomUUID()}.tmp`)
  const fd = openSync(temp, 'wx', 0o600)
  try {
    try {
      writeFileSync(fd, text)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    linkSync(temp, path)
  } finally {
    unlinkSync(temp)
  }
}

/** Accept just the two plain assignments we generate; never source or apply an arbitrary env file. */
function readSettings(text: string) {
  const { RELAY_URL, RELAY_ACCESS_KEYS } = parseEnv(text)
  const lines = text.split(/\r?\n/).filter(Boolean)
  if (!RELAY_URL || !RELAY_ACCESS_KEYS || lines.length !== 2 || !lines.includes(`RELAY_URL=${RELAY_URL}`)
    || !lines.includes(`RELAY_ACCESS_KEYS=${RELAY_ACCESS_KEYS}`)) throw new ConfigurationError('Invalid relay.env. Restore a trusted copy.')
  return { RELAY_URL, RELAY_ACCESS_KEYS }
}

export function prepareRelay(argv: string[], env: NodeJS.ProcessEnv, web: string) {
  const { action, dir, url, start, allowNonLoopback } = command(argv)
  const requested = relayBase(url ?? '')
  if (action === 'init' && !requested) throw new ConfigurationError('Use a public HTTPS or loopback HTTP base URL for --url.')
  if (env.RELAY_ACCESS_KEYS !== undefined) throw new ConfigurationError('Unset RELAY_ACCESS_KEYS for init/export, or use environment mode without arguments.')
  const host = start ? relayHost(env.HOST) : undefined
  if (host && !isLoopback(host) && !allowNonLoopback) {
    throw new ConfigurationError('init requires a loopback HOST. Unset HOST or explicitly use --allow-non-loopback with an HTTPS --url.')
  }
  if (allowNonLoopback && !requested?.startsWith('https:')) throw new ConfigurationError('--allow-non-loopback requires an HTTPS --url.')
  checkDirectory(dir, web, action === 'init')
  const envPath = join(dir, ENV), accessPath = join(dir, ACCESS)
  const stored = readPrivate(envPath), previous = readPrivate(accessPath)
  if (stored === undefined && (action === 'export' || previous !== undefined)) {
    throw new ConfigurationError('Missing relay.env. Restore a trusted copy before continuing.')
  }
  const settings = stored === undefined
    ? { RELAY_URL: requested, RELAY_ACCESS_KEYS: randomBytes(32).toString('base64url') }
    : readSettings(stored)
  // Pin localhost to a literal and never inherit proxy-header trust during quick setup.
  const config = relayConfig({ ...settings, ...start && { HOST: host === 'localhost' ? '127.0.0.1' : host, PORT: env.PORT } })
  const { url: relay, accessKeys } = config.relay
  if ((requested && requested !== relay) || (env.RELAY_URL !== undefined && relayBase(env.RELAY_URL) !== relay)) {
    throw new ConfigurationError('Relay addresses do not match. Use the original address and directory.')
  }

  let message = 'Reusing relay.env. No files changed.'
  if (previous !== undefined) {
    if (action === 'export') throw new ConfigurationError(`${ACCESS} already exists. Refusing to overwrite it.`)
    const access = parseAccessFile(previous)
    if (!access || access.relay !== relay || !accessKeys.includes(access.accessKey)) {
      throw new ConfigurationError(`${ACCESS} is invalid or does not match relay.env.`)
    }
  } else if (stored === undefined || action === 'export') {
    if (accessKeys.length !== 1) throw new ConfigurationError('Export requires exactly one key in relay.env.')
    const text = encodeAccessFile(relay, accessKeys[0]!)
    // Commit the source of truth first. If interrupted, export can recreate the transfer file.
    if (stored === undefined) publish(envPath, `RELAY_URL=${relay}\nRELAY_ACCESS_KEYS=${accessKeys[0]}\n`)
    publish(accessPath, text)
    message = `Created ${stored === undefined ? 'relay.env and ' : ''}${ACCESS}. Transfer only the JSON file over a secure channel.`
  }
  return { message, config: start ? config : undefined }
}
