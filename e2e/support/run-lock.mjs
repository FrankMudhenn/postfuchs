import { randomUUID } from 'node:crypto'
import {
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { loadavg, userInfo } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { initialPidNamespace, isAlive, pidNamespace } from './run-dirs.mjs'

export { pidNamespace }

// A few browser test runs at a time on a development machine (#74, #178):
// several worktrees share the machine, and too many parallel runs overload
// it. Each run holds one of a few slot files in the user's home directory,
// naming the process that holds it. Slot 1 is the lock file of the time when
// only one run was allowed, so older versions of this script, which only know
// that file, still count as one of the runs.

/** Highest slot number any run looks at, whatever its own limit. */
export const maxSlots = 4

/**
 * A run waits before it starts while the 1-minute load average is at least
 * this, or less memory than this is available (GB): two runs plus tests and
 * builds of other worktrees must not overrun the machine.
 */
export const maxLoad = 16
export const minAvailableGb = 10

/** Where the lock (slot 1) lives: outside every worktree, one per user. */
export function defaultLockFile() {
  // From the user account, not from HOME or XDG_CACHE_HOME: every worktree of
  // this user must find the same lock, whatever its environment.
  return join(userInfo().homedir, '.cache', 'postfuchs', 'browser-tests.lock')
}

/** File of a slot: slot 1 is the lock file itself, then `<name>-2.lock`, … */
export function slotFile(lockFile, slot) {
  return slot === 1 ? lockFile : lockFile.replace(/(\.lock)?$/u, `-${slot}$1`)
}

/** Directory where waiting runs queue up, oldest first. */
function queueDirectory(lockFile) {
  return `${lockFile}.warteschlange`
}

/**
 * Start time of a process (Linux, field 22 of /proc/<pid>/stat), so a lock is
 * not taken for alive when its process ended and the number was given to
 * another one. Null where /proc is not available.
 */
export function processStartTime(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
    // The command name in parentheses may contain spaces.
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] ?? null
  } catch {
    return null
  }
}

const ownPidNamespace = pidNamespace()

/** How long an older entry without a heartbeat counts as held. */
export const foreignSlotMs = 2 * 60 * 60_000
export const foreignQueueMs = 4.5 * 60 * 60_000
export const heartbeatMs = 30_000
export const heartbeatExpiryFactor = 10

/**
 * Whether the process named in a lock still runs. A process from another PID
 * namespace cannot be looked up here, so its entry counts as held while its
 * heartbeat is fresh or has been observed unchanged for less than its expiry
 * period. For older entries, use `taken` or `since` and `maxAgeMs`.
 */
export function isHolderRunning(
  holder,
  {
    maxAgeMs = foreignSlotMs,
    now = Date.now(),
    namespace = ownPidNamespace,
    touchedAt = Number.NaN,
    observedMs = Infinity,
  } = {},
) {
  if (!Number.isInteger(holder?.pid) || holder.pid <= 0) return false
  if (
    namespace !== null &&
    (holder.pidNamespace ?? initialPidNamespace) !== namespace
  ) {
    if (Number.isInteger(holder.heartbeatMs) && holder.heartbeatMs > 0) {
      const expiryMs = heartbeatExpiryFactor * holder.heartbeatMs
      return now - touchedAt < expiryMs || observedMs < expiryMs
    }
    const since = Date.parse(holder.taken ?? holder.since)
    return Number.isFinite(since) && now - since < maxAgeMs
  }
  if (!isAlive(holder.pid)) return false
  if (holder.startTime == null) return true
  const startTime = processStartTime(holder.pid)
  return startTime === null || startTime === holder.startTime
}

/**
 * Load and free memory of the machine, for the check before a run starts.
 * `availableGb` is MemAvailable from /proc/meminfo (Linux), null elsewhere.
 */
export function machineResources() {
  let availableGb = null
  try {
    const match = /^MemAvailable:\s+(\d+) kB$/mu.exec(
      readFileSync('/proc/meminfo', 'utf8'),
    )
    if (match) availableGb = Number(match[1]) / 1024 / 1024
  } catch {
    // Not Linux: no memory check.
  }
  return { load: loadavg()[0], availableGb }
}

function readLock(lockFile) {
  let text
  try {
    text = readFileSync(lockFile, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
  try {
    return { text, holder: JSON.parse(text) }
  } catch {
    // Written in one step (see tryCreate), so this is not a half-written lock.
    return { text, holder: null }
  }
}

function tryCreate(lockFile, holder) {
  // Write the whole content first, then link it into place: the lock never
  // exists half-written, and linking fails if another run holds it.
  const draft = join(
    dirname(lockFile),
    `.${basename(lockFile)}.${process.pid}.${holder.token}`,
  )
  writeFileSync(draft, `${JSON.stringify(holder)}\n`, { mode: 0o600 })
  try {
    linkSync(draft, lockFile)
    return true
  } catch (error) {
    if (error.code === 'EEXIST') return false
    throw error
  } finally {
    rmSync(draft, { force: true })
  }
}

/**
 * Serializes removal and heartbeat updates for one entry. Creation needs no
 * guard because it fails if the entry already exists.
 */
function withEntryGuard(lockFile, update) {
  const guard = `${lockFile}.aufraeumen`
  try {
    mkdirSync(guard)
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    // Cleaning up takes milliseconds; an older guard was left by a crash.
    try {
      if (Date.now() - statSync(guard).mtimeMs > 30_000)
        rmSync(guard, { recursive: true, force: true })
    } catch {
      // Gone in the meantime: fine.
    }
    return false
  }
  try {
    return update()
  } finally {
    rmSync(guard, { recursive: true, force: true })
  }
}

function modifiedAt(file) {
  return statSync(file, { throwIfNoEntry: false })?.mtimeMs
}

// On Linux the monotonic clock pauses during suspend, like the heartbeat timer.
const observations = new Map()

function observedFor(file, touchedAt, observedAt) {
  const previous = observations.get(file)
  if (previous?.touchedAt === touchedAt) return observedAt - previous.firstSeen
  observations.set(file, { touchedAt, firstSeen: observedAt })
  return 0
}

function removeIfUnchanged(file, text, touchedAt) {
  return withEntryGuard(file, () => {
    if (readLock(file)?.text !== text || modifiedAt(file) !== touchedAt)
      return false
    rmSync(file, { force: true })
    observations.delete(file)
    return true
  })
}

// Only a missing entry or a different token confirms loss of ownership.
function refreshHeartbeat(file, token) {
  try {
    return (
      withEntryGuard(file, () => {
        const current = readLock(file)
        if (current === null) return 'lost'
        const currentToken = current.holder?.token
        if (typeof currentToken !== 'string') return 'retry'
        if (currentToken !== token) return 'lost'
        const now = new Date()
        try {
          utimesSync(file, now, now)
        } catch (error) {
          if (error.code === 'ENOENT') return 'lost'
          throw error
        }
        return 'refreshed'
      }) || 'retry'
    )
  } catch {
    return 'retry'
  }
}

function describe(holder) {
  const since = new Date(holder.since).toLocaleTimeString('de-DE', {
    hour: '2-digit',
    minute: '2-digit',
  })
  return `${holder.worktree} (Prozess ${holder.pid}, seit ${since} Uhr)`
}

function minutes(ms) {
  return Math.round(ms / 60_000)
}

/**
 * Reads all slots and removes those whose run has ended. Returns the holders
 * of the others, and whether an ended run's slot could not be cleaned up
 * because another run is doing so right now.
 */
function readSlots(lockFile, log, observedAt) {
  const holders = []
  let cleaning = 0
  for (let slot = 1; slot <= maxSlots; slot += 1) {
    const file = slotFile(lockFile, slot)
    const current = readLock(file)
    if (current === null) continue
    const touchedAt = modifiedAt(file)
    if (touchedAt === undefined) continue
    const observedMs = observedFor(file, touchedAt, observedAt)
    if (isHolderRunning(current.holder, { touchedAt, observedMs })) {
      holders.push({ slot, ...current.holder })
      continue
    }
    if (removeIfUnchanged(file, current.text, touchedAt)) {
      log(
        current.holder === null
          ? 'Eine unlesbare Sperre der Browser-Tests wurde entfernt.'
          : `Die Sperre eines beendeten Browser-Laufs wurde entfernt: ${describe(current.holder)}.`,
      )
    } else {
      // Another run changed it or is updating it: still taken for the moment.
      cleaning += 1
    }
  }
  return { holders, cleaning }
}

/** Waiting runs, oldest first; entries of ended runs are removed. */
function readQueue(directory, observedAt, beforeRemoveEntry) {
  const waiting = []
  for (const name of readdirSync(directory)) {
    if (!name.endsWith('.json')) continue
    const file = join(directory, name)
    let current
    try {
      current = readLock(file)
    } catch {
      // An unreadable entry is treated like a malformed one.
    }
    if (current === null) continue
    const touchedAt = modifiedAt(file)
    if (touchedAt === undefined) continue
    const entry = current?.holder ?? null
    const observedMs = observedFor(file, touchedAt, observedAt)
    if (
      entry === null ||
      !isHolderRunning(entry, {
        maxAgeMs: foreignQueueMs,
        touchedAt,
        observedMs,
      })
    ) {
      // A fresh entry might still be written right now.
      try {
        if (entry !== null || Date.now() - touchedAt > 30_000) {
          if (current === undefined) {
            rmSync(file, { force: true })
            observations.delete(file)
          } else {
            beforeRemoveEntry?.(file)
            if (removeIfUnchanged(file, current.text, touchedAt)) continue
          }
        }
      } catch {
        // Keep readable entries whose removal could not be confirmed.
      }
      if (entry === null) continue
    }
    waiting.push(entry)
  }
  return waiting.sort(
    (a, b) => a.since.localeCompare(b.since) || a.token.localeCompare(b.token),
  )
}

function queueEntry(directory, holder) {
  const file = join(directory, `${holder.token}.json`)
  const draft = join(directory, `.${holder.token}.tmp`)
  try {
    writeFileSync(draft, `${JSON.stringify(holder)}\n`, { mode: 0o600 })
    linkSync(draft, file)
  } finally {
    rmSync(draft, { force: true })
  }
  return file
}

/**
 * Takes one of `maxRuns` slots, waiting while all are held, while runs that
 * queued earlier come first, while another run of the same worktree holds a
 * slot (it shares e2e/.run and e2e/.output), and while `resources` reports a
 * busy machine. Removes slots whose process has ended. Reports the queue every
 * `progressMs` and fails after `timeoutMs`. Returns a function that gives the
 * slot back; it does nothing if the slot is no longer ours. Calls `onLost`
 * once if a heartbeat confirms that the slot has been lost.
 */
export async function acquireRunLock({
  lockFile = defaultLockFile(),
  worktree,
  timeoutMs,
  maxRuns = 1,
  pollMs = 2_000,
  monotonicNow = () => performance.now(),
  heartbeatIntervalMs = heartbeatMs,
  onLost = () => {},
  beforeRemoveQueueEntry = /** @type {((file: string) => void) | undefined} */ (
    undefined
  ),
  progressMs = 5 * 60_000,
  resources = /** @type {(() => { load: number, availableGb: number | null }) | null} */ (
    null
  ),
  thresholds = { maxLoad, minAvailableGb },
  log = (message) => console.error(message),
  signal = /** @type {AbortSignal | undefined} */ (undefined),
}) {
  if (!Number.isInteger(maxRuns) || maxRuns < 1 || maxRuns > maxSlots)
    throw new Error(
      `Die Zahl gleichzeitiger Browser-Läufe muss zwischen 1 und ${maxSlots} liegen.`,
    )
  lockFile = resolve(lockFile)
  const directory = dirname(lockFile)
  const queue = queueDirectory(lockFile)
  const started = Date.now()
  const holder = {
    pid: process.pid,
    startTime: processStartTime(process.pid),
    pidNamespace: ownPidNamespace,
    worktree,
    since: new Date(started).toISOString(),
    token: randomUUID(),
    maxRuns,
    heartbeatMs: heartbeatIntervalMs,
  }
  const deadline = started + timeoutMs
  let ownEntry
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    mkdirSync(queue, { recursive: true, mode: 0o700 })
    ownEntry = queueEntry(queue, holder)
  } catch (error) {
    if (!['EACCES', 'EPERM', 'EROFS'].includes(error.code)) throw error
    const writableRoots = JSON.stringify([directory]).replaceAll("'", "'\\''")
    throw new Error(
      `Die Platzdateien unter ${directory} lassen sich nicht anlegen. ` +
        'In der Codex-Sandbox muss dieses Verzeichnis zusätzlich beschreibbar sein. ' +
        `Verwende dazu -c 'sandbox_workspace_write.writable_roots=${writableRoots}'.` +
        (existsSync(directory)
          ? ''
          : ` Das Verzeichnis gibt es noch nicht: einmal außerhalb der Sandbox anlegen (mkdir -p ${directory}).`),
      { cause: error },
    )
  }
  let announced = null
  let lastProgress = started
  try {
    for (;;) {
      for (const file of observations.keys()) {
        if (!existsSync(file)) observations.delete(file)
      }
      if (refreshHeartbeat(ownEntry, holder.token) === 'lost')
        tryCreate(ownEntry, holder)
      const observedAt = monotonicNow()
      // Queue first: a run leaves the queue only after it took its slot, so
      // reading in this order never misses a run between the two.
      const waiting = readQueue(queue, observedAt, beforeRemoveQueueEntry)
      const { holders, cleaning } = readSlots(lockFile, log, observedAt)
      const position = waiting.findIndex(({ token }) => token === holder.token)
      const ahead = position === -1 ? waiting : waiting.slice(0, position)
      const sameWorktree = (other) => other.worktree === worktree
      // A run that chose a lower limit (e.g. 1), running or ahead in the
      // queue, is not joined by more runs.
      const limit = Math.min(
        maxRuns,
        ...[...holders, ...ahead].map((other) =>
          Number.isInteger(other.maxRuns) ? other.maxRuns : maxRuns,
        ),
      )
      const free = Math.max(limit - holders.length - cleaning, 0)
      // Waiting runs that will start before this one.
      const before = ahead.filter(
        (other) =>
          !holders.some((running) => running.worktree === other.worktree),
      )
      const ownWorktreeBusy =
        holders.some(sameWorktree) || ahead.some(sameWorktree)
      let reason = null
      if (ownWorktreeBusy) reason = 'worktree'
      else if (position === -1 || free <= before.length)
        reason = cleaning ? 'cleaning' : 'full'
      // The machine check only matters next to another run.
      else if (resources !== null && holders.length > 0) {
        const { load, availableGb } = resources()
        if (load >= thresholds.maxLoad)
          reason = `Der Rechner ist ausgelastet (Last ${load.toFixed(1)}, Grenze ${thresholds.maxLoad})`
        else if (
          availableGb !== null &&
          availableGb < thresholds.minAvailableGb
        )
          reason = `Es ist zu wenig Speicher frei (${availableGb.toFixed(1)} GB, nötig ${thresholds.minAvailableGb} GB)`
      }

      if (reason === null) {
        const waited = announced
        for (let slot = 1; slot <= limit; slot += 1) {
          if (holders.some((other) => other.slot === slot)) continue
          const taken = { ...holder, taken: new Date().toISOString() }
          if (!tryCreate(slotFile(lockFile, slot), taken)) continue
          const file = slotFile(lockFile, slot)
          // Two runs of one checkout that checked at the same moment may both
          // have got a slot. Each that sees the other gives it back; on the
          // next look both are in the queue, and its order decides.
          const twin = readSlots(
            lockFile,
            () => {},
            monotonicNow(),
          ).holders.find(
            (other) =>
              other.token !== holder.token && other.worktree === worktree,
          )
          if (twin !== undefined) {
            releaseRunLock(file, holder.token)
            break
          }
          if (waited !== null)
            log(
              waited.startsWith('full') && holders.length === 0
                ? 'Der andere Browser-Lauf ist fertig, dieser Lauf beginnt jetzt.'
                : 'Ein Platz ist frei, dieser Lauf beginnt jetzt.',
            )
          const heartbeat = setInterval(() => {
            if (refreshHeartbeat(file, holder.token) !== 'lost') return
            clearInterval(heartbeat)
            onLost()
          }, heartbeatIntervalMs)
          heartbeat.unref()
          return () => {
            clearInterval(heartbeat)
            releaseRunLock(file, holder.token)
          }
        }
        // Another run was faster (e.g. an older version of this script, which
        // does not queue); look again shortly.
        if (Date.now() >= deadline)
          throw new Error(
            'Es ließ sich kein freier Platz für die Browser-Tests belegen. Bitte später noch einmal starten.',
          )
        await delay(50, undefined, { signal })
        continue
      }

      const runningText = holders.map(describe).join('; ')
      const state =
        reason === 'worktree'
          ? `worktree:${holders.find(sameWorktree)?.token ?? ''}`
          : reason === 'full' || reason === 'cleaning'
            ? `full:${holders.map(({ token }) => token).join()}`
            : 'resources'
      if (announced !== state) {
        announced = state
        const limitText = `höchstens ${minutes(timeoutMs)} Minuten`
        if (reason === 'worktree')
          log(
            `Gerade läuft ein anderer Browser-Lauf aus derselben Arbeitskopie: ${runningText || worktree}. ` +
              `Dieser Lauf wartet, bis er fertig ist (${limitText}).`,
          )
        else if (reason === 'full' || reason === 'cleaning')
          log(
            (holders.length === 0
              ? reason === 'cleaning'
                ? 'Die Sperre eines beendeten Browser-Laufs wird gerade aufgeräumt. '
                : ''
              : holders.length === 1
                ? `Gerade läuft ein anderer Browser-Lauf: ${runningText}. `
                : `Gerade laufen ${holders.length} andere Browser-Läufe (höchstens ${limit} zugleich): ${runningText}. `) +
              (before.length > 0
                ? `Vor diesem Lauf warten noch ${before.length}. `
                : '') +
              `Dieser Lauf wartet, bis ein Platz frei ist (${limitText}).`,
          )
        else log(`${reason}. Dieser Lauf wartet (${limitText}).`)
      } else if (Date.now() - lastProgress >= progressMs) {
        lastProgress = Date.now()
        log(
          `Dieser Lauf wartet seit ${minutes(Date.now() - started)} Minuten. ` +
            `Es laufen ${holders.length}` +
            (runningText ? ` (${runningText})` : '') +
            `, vor diesem Lauf warten ${before.length}` +
            (reason !== 'worktree' && reason !== 'full' && reason !== 'cleaning'
              ? `; ${reason}`
              : '') +
            '.',
        )
      }

      if (Date.now() >= deadline) {
        if (reason === 'cleaning')
          throw new Error(
            'Die Sperre der Browser-Tests ließ sich nicht aufräumen. Bitte später noch einmal starten.',
          )
        throw new Error(
          (reason !== 'worktree' && reason !== 'full'
            ? `${reason}, auch nach ${minutes(timeoutMs)} Minuten Warten. `
            : holders.length === 1
              ? `Der andere Browser-Lauf ist nach ${minutes(timeoutMs)} Minuten noch nicht fertig: ${runningText}. `
              : holders.length > 1
                ? `Die anderen Browser-Läufe sind nach ${minutes(timeoutMs)} Minuten noch nicht fertig: ${runningText}. `
                : `Nach ${minutes(timeoutMs)} Minuten warten noch ${before.length} Läufe vor diesem. `) +
            'Dieser Lauf bricht ab. Bitte später noch einmal starten.',
        )
      }
      await delay(
        Math.min(
          reason === 'cleaning' ? Math.min(pollMs, 200) : pollMs,
          Math.max(deadline - Date.now(), 0),
        ),
        undefined,
        { signal },
      )
    }
  } finally {
    rmSync(ownEntry, { force: true })
    observations.delete(ownEntry)
  }
}

/** Gives the slot back if it is still the one with this token. */
export function releaseRunLock(lockFile, token, { attempts = 50 } = {}) {
  lockFile = resolve(lockFile)
  // Under the same guard as removing an ended run's entry: a run whose
  // heartbeat looked stale may release while another run removes its entry,
  // and that removal must not delete a slot taken right after this release.
  // Synchronous (it also runs on exit) and bounded: if the guard stays busy,
  // the slot is left, and the next run removes it as that of an ended run.
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const done = withEntryGuard(lockFile, () => {
      const current = readLock(lockFile)
      if (
        current?.holder?.token === token &&
        current.holder.pid === process.pid
      ) {
        rmSync(lockFile, { force: true })
        observations.delete(lockFile)
      }
      return true
    })
    if (done) return
    if (attempt < attempts)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
  }
}
