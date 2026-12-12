import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

export function isAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

/**
 * PID namespace of this process (Linux), e.g. `pid:[4026531836]`. A sandbox
 * of a coding agent may have its own: process numbers from outside mean
 * nothing inside it, and the other way round. Null where /proc is missing.
 */
export function pidNamespace() {
  try {
    return readlinkSync('/proc/self/ns/pid')
  } catch {
    return null
  }
}

/** The namespace of the machine itself (fixed in Linux); older entries lack one. */
export const initialPidNamespace = 'pid:[4026531836]'

const namespaceFile = '.pid-namespace'
/** Directories from another PID namespace are only removed after this. */
export const foreignRunDirMs = 24 * 60 * 60_000

function isLeftOver(directory, pid, namespace, now, ownNumber = false) {
  let owner = initialPidNamespace
  try {
    owner = readFileSync(join(directory, namespaceFile), 'utf8')
  } catch {
    // Written by an older version, always on the machine itself.
  }
  if (namespace !== null && owner !== namespace) {
    // Its process cannot be looked up here; only its age tells.
    try {
      return now - statSync(directory).mtimeMs > foreignRunDirMs
    } catch {
      return false
    }
  }
  // Our own number in our own namespace: left over from an earlier process.
  return ownNumber || !isAlive(pid)
}

/**
 * Creates `<parent>/<pid>` for the current process and removes directories
 * left behind by runs that are no longer alive (e.g. after SIGKILL). Each run
 * gets its own directory, so parallel runs in one worktree never touch each
 * other's files. Each directory records its PID namespace (#178).
 */
export function createRunDir(
  parent,
  { namespace = pidNamespace(), now = Date.now() } = {},
) {
  mkdirSync(parent, { recursive: true })
  for (const entry of readdirSync(parent)) {
    const pid = Number(entry)
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) continue
    const directory = join(parent, entry)
    if (isLeftOver(directory, pid, namespace, now))
      rmSync(directory, { recursive: true, force: true })
  }
  const directory = join(parent, String(process.pid))
  // The same number in another PID namespace: that run may still use it.
  if (
    existsSync(directory) &&
    !isLeftOver(directory, Number.NaN, namespace, now, true)
  )
    throw new Error(
      `${directory} gehört zu einem anderen Lauf mit derselben Prozessnummer. Bitte den Lauf neu starten.`,
    )
  rmSync(directory, { recursive: true, force: true })
  mkdirSync(directory)
  if (namespace !== null)
    writeFileSync(join(directory, namespaceFile), namespace)
  return directory
}

/** Removes a run directory, allowing time for processes that are shutting down. */
export async function removeRunDir(
  directory,
  { remove = rm, delayMs = 50, warn = console.warn } = {},
) {
  const maxAttempts = 5
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await remove(directory, { recursive: true, force: true })
      return
    } catch (error) {
      if (!['ENOTEMPTY', 'EBUSY', 'EPERM'].includes(error.code)) throw error
      if (attempt === maxAttempts) {
        warn(
          `Der temporäre Ordner des Browser-Laufs konnte nicht vollständig gelöscht werden (${error.code}): ${directory}`,
        )
        return
      }
      if (delayMs > 0) await delay(delayMs)
    }
  }
}
