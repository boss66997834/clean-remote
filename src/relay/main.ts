import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { ConfigurationError, relayConfig } from './config.ts'
import { Relay } from './relay.ts'
import { webClient } from './web.ts'

if (process.argv.includes('--help')) {
  console.log(`Self-hosted remote — dsh-selfhost-relay
RELAY_URL               Required HTTPS or loopback HTTP base URL, including any path prefix.
RELAY_ACCESS_KEYS       Required comma-separated random keys (32+ printable ASCII characters each, no spaces).
HOST, PORT              HTTP listener (default 127.0.0.1:8787). Terminate TLS at a reverse proxy.
RELAY_CLIENT_IP_HEADER  Optional single-IP header overwritten by a trusted loopback proxy, e.g. X-Real-IP.
Forward the path unchanged, including WebSocket upgrades. GET <base>/healthz returns ok.`)
  process.exit(0)
}

let config: ReturnType<typeof relayConfig>
try {
  config = relayConfig(process.env)
} catch (error) {
  if (!(error instanceof ConfigurationError)) throw error
  console.error(`dsh-selfhost-relay: ${error.message}`)
  process.exit(2)
}

const relay = new Relay(config.relay)
const web = webClient(fileURLToPath(new URL('./web/', import.meta.url)), config.relay.url)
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
  console.error(`dsh-selfhost-relay: HTTP server failed (${error.code ?? 'unknown error'})`)
  relay.close()
  server.close()
  process.exitCode = 1
})
server.listen(config.port, config.host, () => {
  console.log(`Self-hosted remote: ${config.relay.url} listening on ${JSON.stringify(server.address())}`)
})

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    relay.close()
    server.close(() => process.exit(0))
  })
}
