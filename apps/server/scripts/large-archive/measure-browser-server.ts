import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { errorCode } from '../../src/ingestion/errors.js'
import { ArchiveError } from './run.js'

const host = '127.0.0.1'

async function freePort() {
  const socket = createServer()
  await new Promise<void>((resolve, reject) => {
    socket.once('error', reject)
    socket.listen(0, host, resolve)
  })
  const address = socket.address()
  await new Promise<void>((resolve, reject) =>
    socket.close((error) => (error ? reject(error) : resolve())),
  )
  if (!address || typeof address === 'string')
    throw new ArchiveError('Der freie HTTP-Port konnte nicht ermittelt werden.')
  return address.port
}

export function localEnvironment(work: string) {
  return {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: work,
    TMPDIR: work,
    XDG_CACHE_HOME: work,
    XDG_CONFIG_HOME: work,
  }
}

function signalGroup(pid: number, signal: NodeJS.Signals | 0) {
  try {
    process.kill(-pid, signal)
    return true
  } catch (error) {
    if (errorCode(error) !== 'ESRCH') throw error
    return false
  }
}

async function stopServer(child: ChildProcess) {
  const pid = child.pid
  if (
    pid === undefined ||
    child.exitCode !== null ||
    child.signalCode !== null ||
    !signalGroup(pid, 'SIGTERM')
  )
    return
  const deadline = performance.now() + 5_000
  while (performance.now() < deadline) {
    if (!signalGroup(pid, 0)) return
    await delay(50)
  }
  signalGroup(pid, 'SIGKILL')
  // Wait for the process group leader to exit before removing its files.
  const killed = performance.now() + 2_000
  while (child.exitCode === null && child.signalCode === null) {
    if (performance.now() > killed)
      throw new ArchiveError('Der Messserver konnte nicht beendet werden.')
    await delay(50)
  }
}

export async function withMeasurementServer<T>(
  entry: string,
  work: string,
  directories: Record<string, string>,
  signal: AbortSignal,
  run: (baseURL: string) => Promise<T>,
) {
  const port = await freePort()
  signal.throwIfAborted()
  const baseURL = `http://${host}:${port}`
  // Identifies this child if another process gets the port before it can bind.
  const sourceUrl = `https://example.com/${randomUUID()}`
  const child = spawn(process.execPath, [entry], {
    cwd: work,
    detached: true,
    stdio: ['ignore', 'ignore', 'pipe'],
    env: {
      ...localEnvironment(work),
      ...directories,
      NODE_ENV: 'production',
      LOG_LEVEL: 'warn',
      POSTFUCHS_HOST: host,
      POSTFUCHS_PORT: String(port),
      POSTFUCHS_SFTP_PORT: 'aus',
      POSTFUCHS_SOURCE_URL: sourceUrl,
    },
  })
  let startupError: string | undefined
  let serverErrorCode: string | undefined
  let stderrTail = ''
  child.on('error', (error) => {
    startupError = errorCode(error)
  })
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    stderrTail = (stderrTail + chunk).slice(-4096)
    serverErrorCode ??= /\(Fehlercode: ([A-Z][A-Z0-9_]{1,39})\)/u.exec(
      stderrTail,
    )?.[1]
  })
  try {
    const deadline = performance.now() + 60_000
    let networkError: string | undefined
    while (performance.now() < deadline) {
      signal.throwIfAborted()
      if (startupError || child.exitCode !== null || child.signalCode !== null)
        throw new ArchiveError(
          `Der Messserver ist beim Start beendet worden (${
            startupError ??
            serverErrorCode ??
            child.signalCode ??
            child.exitCode
          }).`,
        )
      const probe = AbortSignal.any([signal, AbortSignal.timeout(1_000)])
      const status = await fetch(`${baseURL}/api/status`, { signal: probe })
        .then(async (response) =>
          response.ok
            ? ((await response.json()) as {
                sourceUrl?: string
                status?: string
              })
            : undefined,
        )
        .catch((error: unknown) => {
          networkError = errorCode(
            error instanceof Error ? (error.cause ?? error) : error,
          )
          return undefined
        })
      if (status?.sourceUrl === sourceUrl) {
        if (status.status !== 'ok')
          throw new ArchiveError(
            'Der Messserver meldet eine gestörte Datenbank.',
          )
        return await run(baseURL)
      }
      await delay(100, undefined, { signal })
    }
    throw new ArchiveError(
      `Der Messserver war nach 60 Sekunden nicht bereit (${networkError ?? 'HTTP'}).`,
    )
  } finally {
    await stopServer(child)
  }
}
