import { execFile, spawn, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:net'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { onTestFinished } from 'vitest'

export const smbHost = '127.0.0.1'
const password = 'Erfundenes-SMB-Passwort-7'
const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', LC_ALL: 'C' }

export const missingSmbTools = ['smbd', 'smbclient', 'pdbedit'].filter(
  (program) =>
    spawnSync(program, ['--version'], { env, stdio: 'ignore' }).error,
)

export function listen(server: Server) {
  return new Promise<number>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, smbHost, () => {
      server.off('error', reject)
      const address = server.address()
      if (!address || typeof address === 'string')
        reject(new Error('No TCP port'))
      else resolve(address.port)
    })
  })
}

export function closeServer(server: Server) {
  return new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()))
  })
}

export async function unusedPort() {
  const server = createServer()
  const port = await listen(server)
  await closeServer(server)
  return port
}

function addUser(config: string, username: string) {
  return new Promise<void>((resolve, reject) => {
    const child = execFile(
      'pdbedit',
      ['-s', config, '-a', '-u', username, '-t'],
      { env, timeout: 10_000, killSignal: 'SIGKILL' },
      (error) => (error ? reject(new Error('pdbedit failed')) : resolve()),
    )
    child.stdin!.on('error', () => reject(new Error('pdbedit input failed')))
    child.stdin!.end(`${password}\n${password}\n`)
  })
}

function canOpenShare(
  port: number,
  username: string,
  timeout: number,
  protocol?: 'SMB2_10' | 'NT1',
) {
  return new Promise<boolean>((resolve) => {
    execFile(
      'smbclient',
      [
        `//${smbHost}/Sicherung`,
        '-p',
        String(port),
        '-U',
        username,
        '-s',
        '/dev/null',
        '--use-kerberos=off',
        '--option=client min protocol=NT1',
        ...(protocol ? [`--option=client max protocol=${protocol}`] : []),
        '-c',
        'pwd',
      ],
      { env: { ...env, PASSWD: password }, timeout, killSignal: 'SIGKILL' },
      (error) => resolve(!error),
    )
  })
}

function signalGroup(pid: number, signal: NodeJS.Signals | 0) {
  try {
    process.kill(-pid, signal)
    return true
  } catch {
    return false // ESRCH: no process of the group is left
  }
}

/**
 * Ends smbd and everything it started, at most about 10 seconds. `graceMs` is
 * the time it gets to stop by itself.
 */
async function stopProcessGroup(pid: number, graceMs: number) {
  signalGroup(pid, 'SIGTERM')
  const deadline = performance.now() + graceMs
  while (performance.now() < deadline && signalGroup(pid, 0)) await delay(50)
  signalGroup(pid, 'SIGKILL')
  const killDeadline = performance.now() + 5_000
  while (performance.now() < killDeadline && signalGroup(pid, 0))
    await delay(50)
}

export async function smbFixture(
  options: {
    encryption?: 'desired' | 'off'
    protocol?: 'SMB2_10' | 'NT1'
    mapBadUserToGuest?: boolean
    program?: string
    attemptMs?: number
  } = {},
  registerCleanup: (cleanup: () => Promise<void>) => void = onTestFinished,
) {
  const directory = await mkdtemp(join(tmpdir(), 'postfuchs-smb-test-'))
  let stop = async () => {}
  let finished = false
  let unexpectedExit: string | undefined
  registerCleanup(async () => {
    finished = true
    try {
      await stop()
    } finally {
      // Late log lines of a finishing process must not fail the clean-up.
      await rm(directory, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      })
    }
    if (unexpectedExit)
      throw new Error(`Testdienst ausgestiegen: ${unexpectedExit}`)
  })
  const share = join(directory, 'share')
  const readOnly = join(directory, 'ro')
  const config = join(directory, 'smb.conf')
  const username = userInfo().username
  await Promise.all([
    mkdir(join(directory, 'priv'), { mode: 0o700 }),
    mkdir(join(directory, 'run')),
    mkdir(join(directory, 'log')),
    mkdir(share),
    mkdir(readOnly),
  ])
  function writeConfig(encryption: 'desired' | 'off', port: number) {
    return writeFile(
      config,
      `
[global]
  smb ports = ${port}
  interfaces = ${smbHost}
  bind interfaces only = yes
  private dir = ${directory}/priv
  lock directory = ${directory}/run
  state directory = ${directory}/run
  cache directory = ${directory}/run
  pid directory = ${directory}/run
  ncalrpc dir = ${directory}/run/ncalrpc
  log file = ${directory}/log/%m.log
  passdb backend = tdbsam:${directory}/priv/passdb.tdb
  disable spoolss = yes
  load printers = no
  server role = standalone server
  map to guest = ${options.mapBadUserToGuest ? 'bad user' : 'never'}
  server smb encrypt = ${encryption}
  ${options.protocol === 'NT1' ? 'server min protocol = NT1' : ''}
  ${options.protocol ? `server max protocol = ${options.protocol}` : ''}
[Sicherung]
  path = ${share}
  read only = no
[Lesen]
  path = ${readOnly}
  read only = yes
`,
    )
  }

  async function startAttempt(port: number, attemptMs: number) {
    const child = spawn(
      options.program ?? 'smbd',
      ['--foreground', '--no-process-group', '-s', config],
      // Its own process group, so stopping also reaches the per-connection
      // processes and helpers smbd forks; they keep writing logs otherwise.
      { env, stdio: 'ignore', detached: true },
    )
    let ready = false
    let stopping: Promise<void> | undefined
    let exitReason: string | undefined
    child.once('error', (error: NodeJS.ErrnoException) => {
      exitReason = `smbd could not start (${error.code ?? 'unknown error'})`
    })
    child.once('exit', (code, signal) => {
      exitReason = `smbd exited (${signal ?? `code ${code}`})`
      if (ready && !stopping) unexpectedExit ??= exitReason
    })
    stop = () => {
      if (child.pid === undefined) return Promise.resolve()
      if (ready && !stopping && !child.kill(0))
        unexpectedExit ??= exitReason ?? 'smbd exited'
      // One that never started is killed at once, to keep the time limit.
      stopping ??= stopProcessGroup(child.pid, ready ? 5_000 : 0)
      return stopping
    }
    // A probe may use all that is left of its attempt: smbclient is slow to
    // start on a busy machine.
    const deadline = performance.now() + attemptMs
    while (!finished && !exitReason && performance.now() < deadline) {
      // At least 1: execFile reads 0 as "no limit".
      const timeout = Math.max(1, Math.ceil(deadline - performance.now()))
      if (await canOpenShare(port, username, timeout, options.protocol)) {
        if (finished || exitReason || !child.kill(0)) break
        ready = true
        return
      }
      await delay(50)
    }
    return (
      exitReason ??
      (child.kill(0) ? 'smbd did not answer the SMB probe' : 'smbd exited')
    )
  }

  async function start(encryption: 'desired' | 'off', fixedPort?: number) {
    const maxAttempts = 3
    for (let attempt = 1; !finished && attempt <= maxAttempts; attempt++) {
      // A fresh port per attempt: another process may have taken the last one.
      const port = fixedPort ?? (await unusedPort())
      if (finished) break
      await writeConfig(encryption, port)
      if (fixedPort === undefined && attempt === 1)
        await addUser(config, username)
      if (finished) break
      // The last attempt is shorter, so that all three normally end within the
      // 30 s limit of the tests: the reason is reported, not a time-out.
      const reason = await startAttempt(
        port,
        options.attemptMs ?? (attempt < maxAttempts ? 10_000 : 5_000),
      )
      if (reason === undefined) return port
      await stop()
      if (attempt === maxAttempts || finished)
        throw new Error(
          `Testdienst nicht gestartet (Versuche: ${attempt}): ${reason}`,
        )
    }
    throw new Error('Testdienst nicht gestartet: test already finished')
  }

  const port = await start(options.encryption ?? 'desired')
  return {
    directory,
    share,
    readOnly,
    port,
    username,
    password,
    async restart(encryption: 'desired' | 'off') {
      await stop()
      await start(encryption, port)
    },
  }
}

export async function smbClientWrapper(
  directory: string,
  options?: { commandPrefix: string; ms: number } | { smb3ProbeError: string },
) {
  const script = join(directory, 'smbclient-wrapper')
  const log = join(directory, 'smbclient-invocation')
  await writeFile(
    script,
    `#!/usr/bin/env python3
import json
import os
import sys
import time

args = sys.argv[1:]
command = args[args.index("-c") + 1]
with open(os.path.join(os.path.dirname(__file__), "smbclient-invocation"), "a") as log:
    log.write(json.dumps({"args": args, "env": dict(os.environ), "command": command}) + "\\n")
${
  options && 'commandPrefix' in options
    ? `if command.startswith(${JSON.stringify(options.commandPrefix)}):
    time.sleep(${options.ms} / 1000)
`
    : ''
}${
      options && 'smb3ProbeError' in options
        ? `if command == "pwd" and "--option=client max protocol=SMB3" in args:
    sys.stderr.write(${JSON.stringify(options.smb3ProbeError)})
    sys.exit(1)
`
        : ''
    }os.execvp("smbclient", ["smbclient", *args])
`,
    { mode: 0o700 },
  )
  return { script, log }
}

export async function readSmbInvocations(log: string) {
  const lines = (await readFile(log, 'utf8')).trimEnd().split('\n')
  return lines.map(
    (line) =>
      JSON.parse(line) as {
        args: string[]
        env: Record<string, string>
        command: string
      },
  )
}
