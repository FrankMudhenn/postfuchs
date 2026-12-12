import { spawnSync } from 'node:child_process'

const codexMarkers = [
  'CODEX_SANDBOX',
  'CODEX_SANDBOX_NETWORK_DISABLED',
  'CODEX_THREAD_ID',
  'CODEX_CI',
]

export function localSocketsWork() {
  // Exercise both directions and wait for end() to close each side. A
  // successful listen alone does not tell us whether shutdown is allowed.
  const script = `
    const { createConnection, createServer } = require('node:net')
    const host = '127.0.0.1'
    const payload = 'ping'
    const fail = () => process.exit(1)

    const server = createServer((socket) => {
      socket.on('error', fail)
      socket.pipe(socket)
    })
    server.on('error', fail)
    server.listen(0, host, () => {
      let reply = ''
      const client = createConnection({ host, port: server.address().port })
      client.on('error', fail)
      client.on('connect', () => client.end(payload))
      client.setEncoding('utf8')
      client.on('data', (chunk) => { reply += chunk })
      client.on('end', () => {
        if (reply !== payload) fail()
        server.close((error) => process.exit(error ? 1 : 0))
      })
    })
  `
  return (
    spawnSync(process.execPath, ['-e', script], { timeout: 15_000 }).status ===
    0
  )
}

export function sandboxProblem({
  env = process.env,
  socketsWork = localSocketsWork,
} = {}) {
  // Set and not empty, as Codex sets them.
  if (!codexMarkers.some((name) => env[name])) return null
  if (!env.CODEX_SANDBOX_NETWORK_DISABLED && socketsWork()) return null
  return (
    'Browser-Tests laufen in der Codex-Sandbox nur mit Netzfreigabe. Ohne sie stürzen die Browser ab. ' +
    'Rufe Codex dafür mit -c sandbox_workspace_write.network_access=true auf ' +
    '(nur in Arbeitsverzeichnissen ohne Zugangsdaten, siehe docs/browser-tests.md).'
  )
}
