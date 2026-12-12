import { readdirSync, readFileSync, readlinkSync } from 'node:fs'
import { basename } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { isAlive } from './run-dirs.mjs'
import { processStartTime } from './run-lock.mjs'

// Test servers and Playwright of a run whose start script (run-e2e.mjs) has
// ended keep running if only the start script was killed (#178). They take
// memory and, in the same checkout, a folder in e2e/.run. The next run stops
// them. Any process of a run has the run id in its environment; one is left
// over if no process above it is a run-e2e.mjs. Works on Linux (/proc) only.

const runIdVariable = 'POSTFUCHS_E2E_RUN_ID'

function readArgs(proc, pid, file) {
  try {
    return readFileSync(`${proc}/${pid}/${file}`, 'utf8')
      .split('\0')
      .filter(Boolean)
  } catch {
    // Ended in the meantime, or a process of another user.
    return null
  }
}

function startTimeOf(proc, pid) {
  try {
    const stat = readFileSync(`${proc}/${pid}/stat`, 'utf8')
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] ?? null
  } catch {
    return null
  }
}

function parentOf(proc, pid) {
  try {
    const stat = readFileSync(`${proc}/${pid}/stat`, 'utf8')
    return Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1])
  } catch {
    return null
  }
}

/** The processes that make up a run: test servers, previews, Playwright. */
function isRunProcess(args) {
  const names = args.map((arg) => basename(arg))
  if (names.includes('start-server.mjs')) return true
  if (names.includes('vite.js') && args.includes('preview')) return true
  // The Playwright command line that run-e2e.mjs starts.
  return args.some(
    (arg, index) =>
      arg.endsWith('/@playwright/test/cli.js') && args[index + 1] === 'test',
  )
}

function hasRunnerAbove(proc, pid) {
  let current = parentOf(proc, pid)
  for (let depth = 0; current !== null && current > 1 && depth < 64; depth++) {
    const args = readArgs(proc, current, 'cmdline') ?? []
    if (args.some((arg) => basename(arg) === 'run-e2e.mjs')) return true
    current = parentOf(proc, current)
  }
  return false
}

/** Processes of browser test runs whose start script has ended. */
export function findOrphans({ proc = '/proc' } = {}) {
  let entries
  try {
    entries = readdirSync(proc)
  } catch {
    return []
  }
  /** @type {{ pid: number, startTime: string | null, directory: string }[]} */
  const orphans = []
  for (const entry of entries) {
    const pid = Number(entry)
    if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) continue
    // Identity first, checked again after reading: the data read in between
    // then belongs to this very process, not to one that got its number.
    const startTime = startTimeOf(proc, pid)
    if (startTime === null) continue
    const environment = readArgs(proc, pid, 'environ')
    if (!environment?.some((item) => item.startsWith(`${runIdVariable}=`)))
      continue
    const args = readArgs(proc, pid, 'cmdline')
    if (args === null || !isRunProcess(args)) continue
    if (hasRunnerAbove(proc, pid)) continue
    let directory = '?'
    try {
      directory = readlinkSync(`${proc}/${pid}/cwd`)
    } catch {
      // Ended in the meantime.
    }
    if (startTimeOf(proc, pid) !== startTime) continue
    orphans.push({ pid, startTime, directory })
  }
  return orphans
}

function stillSame(orphan) {
  if (orphan.startTime === null || !isAlive(orphan.pid)) return false
  return processStartTime(orphan.pid) === orphan.startTime
}

function signal(orphan, name) {
  try {
    if (stillSame(orphan)) process.kill(orphan.pid, name)
  } catch {
    // Ended in the meantime.
  }
}

/**
 * Stops the processes of ended runs: SIGTERM first, so test servers remove
 * their folders, SIGKILL after `graceMs` for those still running.
 */
export async function stopOrphans({
  log = (message) => console.error(message),
  graceMs = 10_000,
  find = findOrphans,
} = {}) {
  const orphans = find()
  if (orphans.length === 0) return 0
  log(
    `Testserver eines abgebrochenen Browser-Laufs werden beendet: ${orphans
      .map(({ pid, directory }) => `Prozess ${pid} in ${directory}`)
      .join('; ')}.`,
  )
  for (const orphan of orphans) signal(orphan, 'SIGTERM')
  const deadline = Date.now() + graceMs
  while (Date.now() < deadline && orphans.some(stillSame)) await delay(200)
  for (const orphan of orphans) signal(orphan, 'SIGKILL')
  return orphans.length
}
