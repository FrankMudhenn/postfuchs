// `npm run test:e2e`: builds the app and runs the browser tests (#8, #74).
//
// - On a development machine, at most two runs at a time (environment
//   variable POSTFUCHS_E2E_MAX_RUNS, 1 to 4): the others queue up for a slot in
//   the user's home directory (e2e/support/run-lock.mjs) and also wait while
//   the machine is busy. Test servers left over from an aborted run are
//   stopped first (e2e/support/orphans.mjs). The CI runs one job per machine
//   and skips both.
// - Every run picks its own free ports and a run id, so runs of several
//   worktrees never meet on one port, and the global setup checks that the
//   servers answering are the ones of this run.
// Arguments go to `playwright test`, e.g. `npm run test:e2e -- --workers=2`.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { constants } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { sanitizeTestProcessEnvironment } from '../../scripts/test-environment.mjs'
import { stopOrphans } from './orphans.mjs'
import { parseRetries } from './retries.mjs'
import { acquireRunLock, machineResources } from './run-lock.mjs'
import { sandboxProblem } from './sandbox.mjs'
import { host, portVariables } from './servers.mjs'

sanitizeTestProcessEnvironment()

const root = fileURLToPath(new URL('../../', import.meta.url))
const tmp = join(root, 'e2e', '.tmp')
// Long enough for a full queue: eight runs of ~15 minutes, two at a time.
const lockMinutes = 240
const defaultMaxRuns = 2

function maxRuns() {
  const value = process.env.POSTFUCHS_E2E_MAX_RUNS
  if (value === undefined || value === '') return defaultMaxRuns
  if (!/^[1-4]$/u.test(value))
    throw new Error(
      `POSTFUCHS_E2E_MAX_RUNS muss eine Zahl von 1 bis 4 sein (angegeben: ${value}).`,
    )
  return Number(value)
}

let child = null
let lockLost = false
const stop = new AbortController()

// Ctrl+C reaches the child processes directly (same process group); this
// script only stops waiting for the lock and leaves after the child ends.
// SIGTERM and SIGHUP reach the child as SIGINT: only then does Playwright stop
// its test servers before it ends and this script gives back the lock.
for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(name, () => {
    stop.abort()
    if (child !== null && name !== 'SIGINT') child.kill('SIGINT')
    if (child === null) process.exit(signalExitCode(name))
  })
}

function signalExitCode(signal) {
  return 128 + (constants.signals[signal] ?? 15)
}

function run(command, args, env) {
  return new Promise((resolve, reject) => {
    child = spawn(command, args, {
      cwd: root,
      stdio: 'inherit',
      env: { ...process.env, ...env },
    })
    child.once('error', (error) => {
      child = null
      reject(error)
    })
    child.once('exit', (code, signal) => {
      child = null
      resolve(code ?? signalExitCode(signal))
    })
  })
}

/**
 * The range the OS hands out for outgoing connections (and for port 0). Ports
 * from there could be taken by any connection between this check and the
 * start of the servers, so the run picks its ports below it.
 */
function ephemeralRangeStart() {
  try {
    const start = Number(
      readFileSync('/proc/sys/net/ipv4/ip_local_port_range', 'utf8').split(
        /\s+/u,
      )[0],
    )
    if (Number.isInteger(start) && start > 20_000) return start
  } catch {
    // Not Linux: the usual start of the range on Linux and macOS.
  }
  return 32_768
}

function canListen(port) {
  return new Promise((resolve) => {
    const server = createServer()
    server.once('error', () => resolve(false))
    server.listen(port, host, () => server.close(() => resolve(true)))
  })
}

/** Free ports on the test host, all different, from 10000 up to the range. */
async function freePorts(count) {
  const first = 10_000
  const end = ephemeralRangeStart()
  const ports = []
  // A bounded number of tries from a random start, so parallel runs (e.g.
  // in the CI or without the lock) rarely try the same ports.
  let candidate = first + Math.floor(Math.random() * (end - first))
  for (let tries = 0; ports.length < count && tries < 1_000; tries += 1) {
    candidate = candidate + 1 < end ? candidate + 1 : first
    if (await canListen(candidate)) ports.push(candidate)
  }
  if (ports.length < count)
    throw new Error('Es wurden keine freien Ports für die Testserver gefunden.')
  return ports
}

/**
 * At most two workers on the shared machine (playwright.config.ts sets 2);
 * a larger number on the command line would override that.
 */
function checkWorkers(args) {
  for (const [index, arg] of args.entries()) {
    const match = /^(?:--workers|-j)(?:=(.*))?$/u.exec(arg)
    if (!match) continue
    const value = match[1] ?? args[index + 1]
    if (value !== '1' && value !== '2')
      throw new Error(
        `Browser-Tests laufen mit höchstens 2 Workern (angegeben: ${value ?? 'nichts'}).`,
      )
  }
}

/** Browser windows are forbidden in this suite, also through options. */
function checkHeadless(args) {
  const windowed = args.find((arg) =>
    /^--(?:headed|debug|ui)(?:$|[-=])/u.test(arg),
  )
  if (windowed !== undefined || process.env.PWDEBUG)
    throw new Error(
      `Browser-Tests laufen nur ohne Fenster (abgelehnt: ${windowed ?? 'PWDEBUG'}).`,
    )
}

async function main() {
  const problem = sandboxProblem()
  if (problem) throw new Error(problem)
  const args = process.argv.slice(2)
  checkHeadless(args)
  checkWorkers(args)

  // The seeds need the CLI override before Playwright starts the servers.
  const { values } = parseArgs({
    args,
    options: { retries: { type: 'string' } },
    strict: false,
  })
  const retries = parseRetries(values.retries, Boolean(process.env.CI))
  let release = () => {}
  if (!process.env.CI) {
    // Before waiting too: leftovers would hold back the machine check.
    await stopOrphans()
    release = await acquireRunLock({
      worktree: root.replace(/\/$/u, ''),
      timeoutMs: lockMinutes * 60_000,
      maxRuns: maxRuns(),
      resources: machineResources,
      signal: stop.signal,
      onLost: () => {
        lockLost = true
        console.error(
          'Dieser Browser-Lauf hat seinen Platz verloren (z. B. nach langem Anhalten) und bricht ab. Bitte neu starten.',
        )
        child?.kill('SIGINT')
      },
    })
    process.once('exit', release)
    await stopOrphans()
  }
  try {
    if (lockLost) return 1
    // Temp files of the build stay inside the project instead of /tmp.
    const buildTmp = join(tmp, 'build')
    mkdirSync(buildTmp, { recursive: true })
    let built
    try {
      built = await run('npm', ['run', 'build'], { TMPDIR: buildTmp })
    } finally {
      rmSync(buildTmp, { recursive: true, force: true })
    }
    if (lockLost) return 1
    if (built !== 0 || stop.signal.aborted) return built || 130

    const ports = await freePorts(Object.keys(portVariables).length)
    if (lockLost) return 1
    const env = {
      TMPDIR: tmp,
      PLAYWRIGHT_TRANSFORM_CACHE_DIR: join(tmp, 'transform-cache'),
      NODE_COMPILE_CACHE: join(tmp, 'node-compile-cache'),
      POSTFUCHS_E2E_RUN_ID: randomUUID(),
      POSTFUCHS_E2E_RETRIES: String(retries),
      ...Object.fromEntries(
        Object.values(portVariables).map((name, index) => [
          name,
          String(ports[index]),
        ]),
      ),
    }
    const cli = createRequire(import.meta.url).resolve('@playwright/test/cli')
    return await run(process.execPath, [cli, 'test', ...args], env)
  } finally {
    release()
  }
}

try {
  process.exitCode = await main()
} catch (error) {
  if (stop.signal.aborted) {
    process.exitCode = 130
  } else {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  }
} finally {
  if (lockLost) process.exitCode = 1
}
