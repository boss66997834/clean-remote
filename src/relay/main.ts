import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { ConfigurationError, isLoopback, relayConfig } from './config.ts'
import { prepareRelay } from './init.ts'
import { Relay } from './relay.ts'
import { webClient } from './web.ts'

const args = process.argv.slice(2)
if (args.length === 1 && args[0] === '--help') {
  console.log(`clean-remote — clean-remote-relay
  init --url <base> --dir <private-dir> [--no-start | --allow-non-loopback]
  export --dir <private-dir>   Reissue a missing clean-remote.access.json from one key.
init creates files once and starts in the foreground. HOST must be loopback unless you supply
--allow-non-loopback and an HTTPS --url on each start. The flag does not change HOST or enable TLS.
init ignores RELAY_CLIENT_IP_HEADER. With --no-start or export, no listener settings are used.
Use a dedicated directory outside the website (0700, files 0600). On Windows, restrict the parent ACL first.
Keep relay.env on the server. Send only the private JSON file to your desktop over a secure channel.
Existing files are never overwritten. Unset RELAY_ACCESS_KEYS for init/export.

No arguments: start from the environment.
RELAY_URL               Required HTTPS or loopback HTTP base URL, including any path prefix.
RELAY_ACCESS_KEYS       Required comma-separated random keys (32+ printable ASCII characters each, no spaces).
HOST, PORT              HTTP listener (default 127.0.0.1:8787). Terminate TLS at a reverse proxy.
RELAY_CLIENT_IP_HEADER  Optional single-IP header overwritten by a trusted loopback proxy, e.g. X-Real-IP.
Forward the path unchanged, including WebSocket upgrades. GET <base>/healthz returns ok.`)
  process.exit(0)
}

const webDir = fileURLToPath(new URL('./web/', import.meta.url))
let config: ReturnType<typeof relayConfig>, message: string
try {
  if (args.length === 0) {
    config = relayConfig(process.env)
    message = 'Using environment configuration.'
  } else {
    if (process.platform === 'win32') console.warn('Windows: restrict the parent directory ACL to the service account. POSIX modes do not protect these files.')
    const prepared = prepareRelay(args, process.env, webDir)
    if (!prepared.config) {
      console.log(`clean-remote: ${prepared.message}`)
      process.exit(0)
    }
    config = prepared.config
    message = prepared.message
  }
} catch (error) {
  const reason = error instanceof ConfigurationError ? error.message : 'Cannot prepare relay files. Check directory permissions, files and hard-link support.'
  console.error(`clean-remote-relay: ${reason}`)
  process.exit(2)
}

const relay = new Relay(config.relay)
const web = webClient(webDir, config.relay.url)
const server = createServer((request, response) => {
  web(request, response).catch(() => {
    if (response.headersSent) response.destroy()
    else response.writeHead(500).end()
  })
})
server.on('upgrade', (request, socket, head) => {
  try {
    if (!relay.upgrade(request, socket, head)) socket.destroy()
  } catch {
    socket.destroy()
  }
})
server.on('error', (error: NodeJS.ErrnoException) => {
  console.error(`clean-remote-relay: HTTP server failed (${error.code ?? 'unknown error'})`)
  relay.close()
  server.close()
  process.exitCode = 1
})
server.listen(config.port, config.host, () => {
  const bound = server.address()
  const local = !!bound && typeof bound !== 'string' && isLoopback(bound.address)
  if (!local) console.warn('clean-remote-relay: Warning: non-loopback HTTP listener. Restrict access to your TLS reverse proxy; do not expose this port publicly.')
  // Ephemeral loopback tests need the allocated port; normal deployments do
  // not need the public URL, listening address or port repeated in logs.
  const info = config.port === 0 && local ? ` ${JSON.stringify({ port: bound.port })}` : ''
  console.log(`clean-remote: ${message} HTTP listener ready.${info}`)
})

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    relay.close()
    server.close(() => process.exit(0))
  })
}
