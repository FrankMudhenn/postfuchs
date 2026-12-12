import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  acquireRunLock,
  isHolderRunning,
  pidNamespace,
  processStartTime,
  releaseRunLock,
} from './run-lock.mjs'

vi.mock('node:crypto', { spy: true })

// Temp files stay inside the project (e2e/.tmp is ignored by git).
const tmpRoot = fileURLToPath(new URL('../.tmp/', import.meta.url))

let directory: string
let lockFile: string
let readOnlyDirectory: string | undefined
const children: ChildProcess[] = []

/** A process that stays alive for at most `ms`, standing in for another run. */
function otherRun(ms: number) {
  const child = spawn(process.execPath, ['-e', `setTimeout(() => {}, ${ms})`])
  children.push(child)
  return child
}

// Entries of this machine's processes carry this process's PID namespace, so
// the tests also work inside a sandbox with its own namespace.
const ownNamespace = pidNamespace()

function writeHolder(holder: object) {
  writeFileSync(
    lockFile,
    JSON.stringify({ pidNamespace: ownNamespace, ...holder }),
  )
}

beforeEach(() => {
  mkdirSync(tmpRoot, { recursive: true })
  directory = mkdtempSync(join(tmpRoot, 'run-lock-'))
  lockFile = join(directory, 'sub', 'browser-tests.lock')
})

afterEach(() => {
  for (const child of children.splice(0)) child.kill('SIGKILL')
  if (readOnlyDirectory !== undefined) {
    chmodSync(readOnlyDirectory, 0o700)
    readOnlyDirectory = undefined
  }
  rmSync(directory, { recursive: true, force: true })
})

describe('acquireRunLock', () => {
  it.skipIf(process.getuid?.() === 0).each([
    { step: 'creating the lock directory', queueExists: false },
    { step: 'adding the first queue entry', queueExists: true },
  ])('reports missing write access when $step', async ({ queueExists }) => {
    const lockDirectory = dirname(lockFile)
    const blocked = queueExists ? `${lockFile}.warteschlange` : directory
    mkdirSync(blocked, { recursive: true })
    chmodSync(blocked, 0o500)
    readOnlyDirectory = blocked

    await expect(
      acquireRunLock({ lockFile, worktree: 'x', timeoutMs: 1_000 }),
    ).rejects.toThrow(
      `-c 'sandbox_workspace_write.writable_roots=["${lockDirectory}"]'`,
    )
  })

  it('takes a free lock, names this process, and gives it back', async () => {
    const release = await acquireRunLock({
      lockFile,
      worktree: '/pfad/zum/worktree',
      timeoutMs: 1_000,
      log: () => {},
    })
    const holder = JSON.parse(readFileSync(lockFile, 'utf8'))
    expect(holder.pid).toBe(process.pid)
    expect(holder.worktree).toBe('/pfad/zum/worktree')
    expect(holder.heartbeatMs).toBe(30_000)
    release()
    expect(existsSync(lockFile)).toBe(false)
  })

  describe.skipIf(ownNamespace === null)('observing foreign heartbeats', () => {
    let queuedFile: string
    let monotonicTime: number
    let messages: string[]

    function setHeartbeatAge(ageMs: number) {
      const touchedAt = new Date(Date.now() - ageMs)
      utimesSync(lockFile, touchedAt, touchedAt)
      utimesSync(queuedFile, touchedAt, touchedAt)
    }

    beforeEach(() => {
      const queue = `${lockFile}.warteschlange`
      mkdirSync(queue, { recursive: true })
      const recent = new Date(Date.now() - 60_000).toISOString()
      const foreign = {
        pid: 2_000_000_000,
        pidNamespace: 'pid:[1]',
        worktree: '/abgebrochene-kopie',
        since: recent,
        heartbeatMs: 30_000,
      }
      writeHolder({ ...foreign, taken: recent, token: 'alter-platz' })
      queuedFile = join(queue, 'alter-eintrag.json')
      writeFileSync(
        queuedFile,
        JSON.stringify({
          ...foreign,
          worktree: '/wartende-kopie',
          token: 'alter-eintrag',
        }),
      )
      setHeartbeatAge(600_000)
      monotonicTime = 0
      messages = []
    })

    function start(
      timeoutMs = 100,
      beforeRemoveQueueEntry?: (file: string) => void,
    ) {
      return acquireRunLock({
        lockFile,
        worktree: '/eigene-kopie',
        timeoutMs,
        pollMs: 10,
        monotonicNow: () => monotonicTime,
        beforeRemoveQueueEntry,
        log: (message: string) => messages.push(message),
      })
    }

    it('takes a slot immediately after removing stale foreign slot and queue files', async () => {
      const outcome = start(1_000)
      monotonicTime = 301_000
      const release = await outcome
      try {
        expect(JSON.parse(readFileSync(lockFile, 'utf8')).worktree).toBe(
          '/eigene-kopie',
        )
        expect(existsSync(queuedFile)).toBe(false)
        expect(messages).toEqual([
          expect.stringContaining('Vor diesem Lauf warten noch 1'),
          expect.stringMatching(
            /^Die Sperre eines beendeten Browser-Laufs wurde entfernt: \/abgebrochene-kopie/u,
          ),
          'Der andere Browser-Lauf ist fertig, dieser Lauf beginnt jetzt.',
        ])
      } finally {
        release()
      }
      expect(existsSync(lockFile)).toBe(false)
    })

    it('keeps stale foreign slot and queue files while monotonic time is frozen', async () => {
      await expect(start().then((release) => release())).rejects.toThrow(
        'Dieser Lauf bricht ab.',
      )
      expect(JSON.parse(readFileSync(lockFile, 'utf8')).token).toBe(
        'alter-platz',
      )
      expect(existsSync(queuedFile)).toBe(true)
    })

    it('restarts observation when the foreign slot and queue heartbeats change', async () => {
      const outcome = start()
      // Move both timestamps forward while keeping them old by wall-clock time.
      setHeartbeatAge(540_000)
      monotonicTime = 301_000
      await expect(outcome.then((release) => release())).rejects.toThrow(
        'Dieser Lauf bricht ab.',
      )
      expect(JSON.parse(readFileSync(lockFile, 'utf8')).token).toBe(
        'alter-platz',
      )
      expect(existsSync(queuedFile)).toBe(true)
    })

    it('keeps an older run ahead when it refreshes just before removal', async () => {
      const refreshBeforeRemoval = vi.fn((file: string) => {
        const fresh = new Date()
        utimesSync(file, fresh, fresh)
      })
      const outcome = start(200, refreshBeforeRemoval)
      rmSync(lockFile)
      monotonicTime = 301_000

      await expect(outcome.then((release) => release())).rejects.toThrow(
        'Dieser Lauf bricht ab.',
      )
      expect(refreshBeforeRemoval).toHaveBeenCalledTimes(1)
      expect(refreshBeforeRemoval).toHaveBeenCalledWith(queuedFile)
      expect(JSON.parse(readFileSync(queuedFile, 'utf8')).token).toBe(
        'alter-eintrag',
      )
      expect(existsSync(lockFile)).toBe(false)
    })
  })

  it('reports a replaced slot once and stops refreshing it', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    let release: (() => void) | undefined
    try {
      const onLost = vi.fn()
      release = await acquireRunLock({
        lockFile,
        worktree: '/eigene-kopie',
        timeoutMs: 0,
        heartbeatIntervalMs: 50,
        onLost,
      })
      const original = readFileSync(lockFile, 'utf8')
      const replacement = '{"token":"anderer-lauf"}\n'
      const stale = new Date('2026-01-01T00:00:00.000Z')
      rmSync(lockFile)
      writeFileSync(lockFile, replacement)
      utimesSync(lockFile, stale, stale)

      vi.advanceTimersByTime(50)
      expect(onLost).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(150)
      expect(onLost).toHaveBeenCalledTimes(1)
      expect(readFileSync(lockFile, 'utf8')).toBe(replacement)
      expect(statSync(lockFile).mtimeMs).toBe(1_767_225_600_000)

      // The old token would still be refreshed if the interval were running.
      writeFileSync(lockFile, original)
      utimesSync(lockFile, stale, stale)
      vi.advanceTimersByTime(150)
      expect(statSync(lockFile).mtimeMs).toBe(1_767_225_600_000)
    } finally {
      release?.()
      vi.useRealTimers()
    }
  })

  it('retries a heartbeat blocked by a fresh cleanup guard', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    let release: (() => void) | undefined
    try {
      const onLost = vi.fn()
      release = await acquireRunLock({
        lockFile,
        worktree: '/eigene-kopie',
        timeoutMs: 0,
        heartbeatIntervalMs: 50,
        onLost,
      })
      const stale = new Date('2026-01-01T00:00:00.000Z')
      const guard = `${lockFile}.aufraeumen`
      utimesSync(lockFile, stale, stale)
      mkdirSync(guard)

      vi.advanceTimersByTime(150)
      expect(onLost).not.toHaveBeenCalled()
      expect(statSync(lockFile).mtimeMs).toBe(1_767_225_600_000)

      rmSync(guard, { recursive: true })
      vi.advanceTimersByTime(50)
      expect(onLost).not.toHaveBeenCalled()
      expect(statSync(lockFile).mtimeMs).toBeGreaterThan(1_767_225_600_000)
    } finally {
      release?.()
      vi.useRealTimers()
    }
  })

  it('refreshes only its own slot and stops the heartbeat on release', async () => {
    const release = await acquireRunLock({
      lockFile,
      worktree: '/eigene-kopie',
      timeoutMs: 0,
      heartbeatIntervalMs: 50,
    })
    const original = readFileSync(lockFile, 'utf8')
    const stale = new Date('2026-01-01T00:00:00.000Z')
    try {
      utimesSync(lockFile, stale, stale)
      await vi.waitFor(
        () => {
          expect(statSync(lockFile).mtimeMs).toBeGreaterThan(1_767_225_600_000)
        },
        { timeout: 1_500, interval: 10 },
      )

      writeHolder({ ...JSON.parse(original), token: 'anderer-lauf' })
      utimesSync(lockFile, stale, stale)
      await delay(300)
      expect(statSync(lockFile).mtimeMs).toBe(1_767_225_600_000)
    } finally {
      writeFileSync(lockFile, original)
      release()
    }

    expect(existsSync(lockFile)).toBe(false)
    // Restore the old token so the assertion detects an interval left running.
    writeFileSync(lockFile, original)
    utimesSync(lockFile, stale, stale)
    await delay(300)
    expect(statSync(lockFile).mtimeMs).toBe(1_767_225_600_000)
  })

  it('waits while another run holds the lock and fails after the time limit', async () => {
    const child = otherRun(20_000)
    await acquireRunLock({
      lockFile,
      worktree: 'x',
      timeoutMs: 1,
      log: () => {},
    }).then((release) => release())
    writeHolder({
      pid: child.pid,
      worktree: '/anderer/worktree',
      since: '2026-11-23T10:00:00.000Z',
      token: 'fremd',
    })
    const messages: string[] = []
    const started = Date.now()
    await expect(
      acquireRunLock({
        lockFile,
        worktree: 'x',
        timeoutMs: 600,
        pollMs: 100,
        log: (message: string) => messages.push(message),
      }),
    ).rejects.toThrow(/noch nicht fertig: \/anderer\/worktree/u)
    expect(Date.now() - started).toBeGreaterThanOrEqual(500)
    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatch(
      /anderer Browser-Lauf: \/anderer\/worktree .*wartet/u,
    )
    // The other run's lock stays untouched.
    expect(JSON.parse(readFileSync(lockFile, 'utf8')).token).toBe('fremd')
  })

  it('starts as soon as the other run ends', async () => {
    const child = otherRun(700)
    await acquireRunLock({
      lockFile,
      worktree: 'x',
      timeoutMs: 1,
      log: () => {},
    }).then((release) => release())
    writeHolder({
      pid: child.pid,
      worktree: '/anderer/worktree',
      since: '2026-11-23T10:00:00.000Z',
      token: 'fremd',
    })
    const messages: string[] = []
    const release = await acquireRunLock({
      lockFile,
      worktree: 'x',
      timeoutMs: 10_000,
      pollMs: 100,
      log: (message: string) => messages.push(message),
    })
    expect(JSON.parse(readFileSync(lockFile, 'utf8')).pid).toBe(process.pid)
    expect(messages[0]).toMatch(/wartet/u)
    expect(messages.slice(1)).toEqual([
      expect.stringMatching(
        /^Die Sperre eines beendeten Browser-Laufs wurde entfernt: \/anderer\/worktree/u,
      ),
      'Der andere Browser-Lauf ist fertig, dieser Lauf beginnt jetzt.',
    ])
    release()
  })

  it('removes the lock of a run that has ended', async () => {
    const child = otherRun(0)
    await new Promise((resolve) => child.once('exit', resolve))
    await acquireRunLock({
      lockFile,
      worktree: 'x',
      timeoutMs: 1,
      log: () => {},
    }).then((release) => release())
    writeHolder({
      pid: child.pid,
      worktree: '/alt',
      since: '2026-11-23T10:00:00.000Z',
      token: 'alt',
    })
    const messages: string[] = []
    const release = await acquireRunLock({
      lockFile,
      worktree: 'x',
      timeoutMs: 1_000,
      log: (message: string) => messages.push(message),
    })
    expect(messages).toEqual([
      expect.stringMatching(
        /^Die Sperre eines beendeten Browser-Laufs wurde entfernt: \/alt/u,
      ),
    ])
    release()
  })

  // Start times come from /proc (Linux); elsewhere a live number counts as held.
  it.skipIf(processStartTime(process.pid) === null)(
    'treats a lock as ended when its process number now belongs to another process',
    async () => {
      await acquireRunLock({
        lockFile,
        worktree: 'x',
        timeoutMs: 1,
        log: () => {},
      }).then((release) => release())
      // Alive process number, but a different start time than recorded.
      writeHolder({
        pid: process.pid,
        startTime: '1',
        worktree: '/alt',
        since: '2026-11-23T10:00:00.000Z',
        token: 'alt',
      })
      const release = await acquireRunLock({
        lockFile,
        worktree: 'x',
        timeoutMs: 300,
        log: () => {},
      })
      expect(JSON.parse(readFileSync(lockFile, 'utf8')).token).not.toBe('alt')
      release()
    },
  )
})

describe('cleaning up an ended run', () => {
  it('leaves the lock alone while another run is cleaning up', async () => {
    const child = otherRun(0)
    await new Promise((resolve) => child.once('exit', resolve))
    await acquireRunLock({
      lockFile,
      worktree: 'x',
      timeoutMs: 1,
      log: () => {},
    }).then((release) => release())
    writeHolder({
      pid: child.pid,
      worktree: '/alt',
      since: '2026-11-23T10:00:00.000Z',
      token: 'alt',
    })
    // A fresh guard: another run is removing this lock right now.
    mkdirSync(`${lockFile}.aufraeumen`)
    await expect(
      acquireRunLock({
        lockFile,
        worktree: 'x',
        timeoutMs: 500,
        pollMs: 50,
        log: () => {},
      }),
    ).rejects.toThrow('Die Sperre der Browser-Tests ließ sich nicht aufräumen.')
    expect(JSON.parse(readFileSync(lockFile, 'utf8')).token).toBe('alt')
  })
})

describe('releaseRunLock', () => {
  it('leaves a lock alone that another run holds', async () => {
    const release = await acquireRunLock({
      lockFile,
      worktree: 'x',
      timeoutMs: 1,
      log: () => {},
    })
    release()
    writeHolder({
      pid: 4242,
      worktree: '/anderer',
      since: '2026-11-23T10:00:00.000Z',
      token: 'fremd',
    })
    releaseRunLock(lockFile, 'mein-token')
    expect(existsSync(lockFile)).toBe(true)
  })

  it('leaves a lock alone with another token, even with this process number', async () => {
    const release = await acquireRunLock({
      lockFile,
      worktree: 'x',
      timeoutMs: 1,
      log: () => {},
    })
    release()
    writeHolder({
      pid: process.pid,
      worktree: '/frueherer-lauf',
      since: '2026-11-23T10:00:00.000Z',
      token: 'fremd',
    })
    releaseRunLock(lockFile, 'mein-token')
    expect(JSON.parse(readFileSync(lockFile, 'utf8')).token).toBe('fremd')
  })
})

describe('releaseRunLock while an entry is being removed', () => {
  it('waits for the guard and leaves the slot while it stays busy', async () => {
    const release = await acquireRunLock({
      lockFile,
      worktree: 'x',
      timeoutMs: 1,
      log: () => {},
    })
    const token = JSON.parse(readFileSync(lockFile, 'utf8')).token
    // Another run is removing this entry right now.
    mkdirSync(`${lockFile}.aufraeumen`)
    releaseRunLock(lockFile, token, { attempts: 3 })
    expect(existsSync(lockFile)).toBe(true)

    rmSync(`${lockFile}.aufraeumen`, { recursive: true })
    release()
    expect(existsSync(lockFile)).toBe(false)
  })
})

describe('acquireRunLock with multiple slots', () => {
  const checkout = '/eigene-kopie'
  let secondSlot: string
  let queue: string
  let messages: string[]

  beforeEach(() => {
    mkdirSync(join(directory, 'sub'))
    secondSlot = join(directory, 'sub', 'browser-tests-2.lock')
    queue = `${lockFile}.warteschlange`
    messages = []
  })

  function start(
    options: {
      maxRuns?: number
      timeoutMs?: number
      progressMs?: number
      resources?: () => { load: number; availableGb: number }
      thresholds?: { maxLoad: number; minAvailableGb: number }
      signal?: AbortSignal
    } = {},
  ) {
    return acquireRunLock({
      lockFile,
      worktree: checkout,
      maxRuns: 2,
      pollMs: 50,
      timeoutMs: 200,
      log: (message: string) => messages.push(message),
      ...options,
    })
  }

  function holder(child: ChildProcess, path: string, token: string) {
    return {
      pid: child.pid,
      startTime: null,
      worktree: path,
      since: '2026-11-23T10:00:00.000Z',
      token,
      pidNamespace: ownNamespace,
    }
  }

  function occupyFirstSlot(path = '/erste-kopie', maxRuns = 2) {
    const entry = { ...holder(otherRun(2_500), path, 'erste-sperre'), maxRuns }
    writeHolder(entry)
    return entry
  }

  function enqueueOlderRun(child: ChildProcess) {
    const entry = holder(child, '/wartende-kopie', 'aelterer-eintrag')
    mkdirSync(queue)
    const file = join(queue, 'aelterer-eintrag.json')
    writeFileSync(file, JSON.stringify(entry))
    return file
  }

  it('takes slot two without waiting and releases only that slot', async () => {
    occupyFirstSlot()
    const original = readFileSync(lockFile, 'utf8')
    const release = await start()

    expect(JSON.parse(readFileSync(secondSlot, 'utf8')).pid).toBe(process.pid)
    expect(messages).toEqual([])

    release()
    expect(existsSync(secondSlot)).toBe(false)
    expect(readFileSync(lockFile, 'utf8')).toBe(original)
  })

  it('reports both checkouts while waiting and when the wait times out', async () => {
    occupyFirstSlot()
    writeFileSync(
      secondSlot,
      JSON.stringify({
        ...holder(otherRun(2_500), '/zweite-kopie', 'zweite-sperre'),
        maxRuns: 2,
      }),
    )

    const started = Date.now()
    await expect(start()).rejects.toThrow(
      /noch nicht fertig: \/erste-kopie .*\/zweite-kopie .*bricht ab/u,
    )
    expect(Date.now() - started).toBeGreaterThanOrEqual(200)
    expect(messages).toEqual([
      expect.stringMatching(/\/erste-kopie .*\/zweite-kopie .*wartet/u),
    ])
  })

  it('leaves slot two free while the same checkout is running', async () => {
    occupyFirstSlot(checkout)

    await expect(start()).rejects.toThrow('Dieser Lauf bricht ab.')
    expect(messages).toEqual([
      expect.stringMatching(/derselben Arbeitskopie.*wartet/u),
    ])
    expect(existsSync(secondSlot)).toBe(false)
  })

  it('honors the running checkout’s lower limit', async () => {
    occupyFirstSlot('/erste-kopie', 1)

    await expect(start()).rejects.toThrow('Dieser Lauf bricht ab.')
    expect(messages).toEqual([expect.stringMatching(/wartet/u)])
    expect(existsSync(secondSlot)).toBe(false)
  })

  it('takes slot two beside a holder from an older start script', async () => {
    writeHolder(holder(otherRun(2_500), '/erste-kopie', 'alte-sperre'))

    const release = await start()
    expect(JSON.parse(readFileSync(secondSlot, 'utf8')).pid).toBe(process.pid)
    expect(messages).toEqual([])
    release()
  })

  it('honors the lower limit of an older waiting run', async () => {
    const entry = {
      ...holder(otherRun(2_500), '/wartende-kopie', 'aelterer-eintrag'),
      maxRuns: 1,
    }
    mkdirSync(queue)
    writeFileSync(join(queue, 'aelterer-eintrag.json'), JSON.stringify(entry))

    await expect(start()).rejects.toThrow('Dieser Lauf bricht ab.')
    expect(existsSync(lockFile)).toBe(false)
    expect(existsSync(secondSlot)).toBe(false)
  })

  it.each([
    { hours: 4, waits: true },
    { hours: 4.6, waits: false },
  ])(
    'keeps a queue entry from another PID namespace ahead for 4.5 hours ($hours h old: waits $waits)',
    async ({ hours, waits }) => {
      occupyFirstSlot()
      mkdirSync(queue)
      writeFileSync(
        join(queue, 'fremder-eintrag.json'),
        JSON.stringify({
          // A process number that cannot exist here; only the age counts.
          pid: 2_000_000_000,
          startTime: '1',
          worktree: '/sandbox-kopie',
          since: new Date(Date.now() - hours * 3_600_000).toISOString(),
          token: 'fremder-eintrag',
          pidNamespace: 'pid:[1]',
        }),
      )
      if (waits) {
        await expect(start()).rejects.toThrow('Dieser Lauf bricht ab.')
        expect(existsSync(secondSlot)).toBe(false)
      } else {
        const release = await start()
        expect(JSON.parse(readFileSync(secondSlot, 'utf8')).pid).toBe(
          process.pid,
        )
        release()
      }
    },
  )

  it('waits when an older queue entry needs the only free slot', async () => {
    occupyFirstSlot()
    const older = enqueueOlderRun(otherRun(2_500))

    await expect(start()).rejects.toThrow('Dieser Lauf bricht ab.')
    expect(messages).toEqual([
      expect.stringContaining('Vor diesem Lauf warten noch 1'),
    ])
    expect(existsSync(older)).toBe(true)
    expect(existsSync(secondSlot)).toBe(false)
  })

  it('removes an ended run from the queue and takes the free slot', async () => {
    occupyFirstSlot()
    const child = otherRun(0)
    await new Promise((resolve) => child.once('exit', resolve))
    const older = enqueueOlderRun(child)

    const release = await start()
    expect(existsSync(older)).toBe(false)
    expect(JSON.parse(readFileSync(secondSlot, 'utf8')).pid).toBe(process.pid)
    expect(messages).toEqual([])
    release()
  })

  const thresholds = { maxLoad: 16, minAvailableGb: 10 }

  it.each([
    { load: 20, availableGb: 30, reason: 'ausgelastet' },
    { load: 3, availableGb: 5, reason: 'zu wenig Speicher' },
  ])(
    'waits next to another run when the machine reports $reason',
    async ({ load, availableGb, reason }) => {
      occupyFirstSlot()
      await expect(
        start({ resources: () => ({ load, availableGb }), thresholds }),
      ).rejects.toThrow(reason)
      expect(messages).toEqual([expect.stringContaining(reason)])
      expect(JSON.parse(readFileSync(lockFile, 'utf8')).token).toBe(
        'erste-sperre',
      )
      expect(existsSync(secondSlot)).toBe(false)
    },
  )

  it('starts alone even when the machine is busy', async () => {
    const release = await start({
      resources: () => ({ load: 20, availableGb: 5 }),
      thresholds,
    })

    expect(JSON.parse(readFileSync(lockFile, 'utf8')).pid).toBe(process.pid)
    expect(messages).toEqual([])
    release()
  })

  it('waits next to another run at the default load limit of 16', async () => {
    occupyFirstSlot()
    await expect(
      start({ resources: () => ({ load: 16, availableGb: 30 }) }),
    ).rejects.toThrow('Last 16.0, Grenze 16')
    expect(existsSync(secondSlot)).toBe(false)
  })

  it('starts next to another run with low load and enough memory', async () => {
    occupyFirstSlot()
    const release = await start({
      resources: () => ({ load: 15.9, availableGb: 10.1 }),
    })

    expect(JSON.parse(readFileSync(secondSlot, 'utf8')).pid).toBe(process.pid)
    expect(messages).toEqual([])
    release()
  })

  it('reports progress during a wait', async () => {
    occupyFirstSlot('/erste-kopie', 1)

    await expect(start({ progressMs: 200, timeoutMs: 1_000 })).rejects.toThrow(
      'Dieser Lauf bricht ab.',
    )
    expect(messages).toContainEqual(
      expect.stringMatching(/^Dieser Lauf wartet seit/u),
    )
  })

  it('removes its queue entry after taking a slot', async () => {
    const release = await start()

    expect(readdirSync(queue)).toEqual([])
    release()
  })

  it('removes its queue entry after timing out', async () => {
    occupyFirstSlot('/erste-kopie', 1)
    const outcome = expect(start()).rejects.toThrow('Dieser Lauf bricht ab.')
    const waiting = readdirSync(queue)

    await outcome
    expect(waiting).toEqual([expect.stringMatching(/\.json$/u)])
    expect(readdirSync(queue)).toEqual([])
  })

  it('refreshes its queue entry while waiting for a slot', async () => {
    occupyFirstSlot(checkout)
    const outcome = expect(start({ timeoutMs: 2_500 })).rejects.toThrow(
      'Dieser Lauf bricht ab.',
    )
    try {
      const [name] = readdirSync(queue)
      assert(name)
      const file = join(queue, name)
      const stale = new Date('2026-01-01T00:00:00.000Z')
      expect(JSON.parse(readFileSync(file, 'utf8')).heartbeatMs).toBe(30_000)
      utimesSync(file, stale, stale)
      await vi.waitFor(
        () => {
          expect(statSync(file).mtimeMs).toBeGreaterThan(1_767_225_600_000)
        },
        { timeout: 1_500, interval: 10 },
      )
    } finally {
      await outcome
    }
  })

  it('restores a deleted queue entry with the same token and since', async () => {
    occupyFirstSlot(checkout)
    vi.mocked(randomUUID).mockReturnValueOnce(
      'a0b1c2d3-e4f5-4678-9012-3456789abcde',
    )
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_767_225_600_000)
    const stop = new AbortController()
    const outcome = expect(
      start({ signal: stop.signal }),
    ).rejects.toMatchObject({
      name: 'AbortError',
    })
    try {
      const name = 'a0b1c2d3-e4f5-4678-9012-3456789abcde.json'
      const file = join(queue, name)
      const expected = {
        token: 'a0b1c2d3-e4f5-4678-9012-3456789abcde',
        since: '2026-01-01T00:00:00.000Z',
      }
      expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject(expected)
      rmSync(file)

      await vi.waitFor(
        () => {
          expect(readdirSync(queue)).toEqual([name])
          expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject(expected)
        },
        { timeout: 500, interval: 10 },
      )
    } finally {
      stop.abort()
      now.mockRestore()
      await outcome
    }
  })

  it.each([0, 5])('rejects a run limit of %i', async (maxRuns) => {
    await expect(start({ maxRuns })).rejects.toThrow(
      'Die Zahl gleichzeitiger Browser-Läufe muss zwischen 1 und 4 liegen.',
    )
  })
})

describe('isHolderRunning across PID namespaces', () => {
  // A sandbox has its own process numbers: an entry from another namespace
  // cannot be looked up and counts as held until it is old (#178).
  const host = 'pid:[4026531836]'
  const sandbox = 'pid:[4026532999]'
  const now = Date.parse('2026-11-29T03:00:00.000Z')
  // A process number that does not exist in any namespace here.
  const entry = { pid: 2_000_000_000, startTime: '1', token: 't' }

  it('keeps a fresh slot from another namespace although its process is not visible', () => {
    expect(
      isHolderRunning(
        {
          ...entry,
          pidNamespace: sandbox,
          since: '2026-11-29T00:00:00.000Z',
          taken: '2026-11-29T02:45:00.000Z',
        },
        { now, namespace: host },
      ),
    ).toBe(true)
  })

  it('removes a slot from another namespace after two hours', () => {
    expect(
      isHolderRunning(
        {
          ...entry,
          pidNamespace: sandbox,
          since: '2026-11-29T00:50:00.000Z',
          taken: '2026-11-29T00:59:00.000Z',
        },
        { now, namespace: host },
      ),
    ).toBe(false)
  })

  it.each([
    { ageSeconds: 299, running: true },
    { ageSeconds: 300, running: false },
    { ageSeconds: 301, running: false },
  ])(
    'checks a foreign heartbeat from $ageSeconds seconds ago',
    ({ ageSeconds, running }) => {
      expect(
        isHolderRunning(
          {
            ...entry,
            pidNamespace: sandbox,
            taken: '2026-11-29T02:59:00.000Z',
            heartbeatMs: 30_000,
          },
          { now, namespace: host, touchedAt: now - ageSeconds * 1_000 },
        ),
      ).toBe(running)
    },
  )

  it('keeps a foreign slot with a fresh heartbeat three hours after acquisition', () => {
    expect(
      isHolderRunning(
        {
          ...entry,
          pidNamespace: sandbox,
          taken: '2026-11-29T00:00:00.000Z',
          heartbeatMs: 30_000,
        },
        { now, namespace: host, touchedAt: now - 1_000 },
      ),
    ).toBe(true)
  })

  it('requires five minutes of observation for a ten-minute-old heartbeat', () => {
    const holder = { ...entry, pidNamespace: sandbox, heartbeatMs: 30_000 }
    const options = { now, namespace: host, touchedAt: now - 600_000 }
    expect(isHolderRunning(holder, { ...options, observedMs: 299_000 })).toBe(
      true,
    )
    expect(isHolderRunning(holder, { ...options, observedMs: 301_000 })).toBe(
      false,
    )
  })

  it('treats an entry without namespace as one of the machine, seen from a sandbox', () => {
    expect(
      isHolderRunning(
        { ...entry, since: '2026-11-29T02:41:00.000Z' },
        { now, namespace: sandbox },
      ),
    ).toBe(true)
  })

  it('looks up the process when the namespace is the same', () => {
    expect(
      isHolderRunning(
        { ...entry, pidNamespace: host, since: '2026-11-29T02:59:00.000Z' },
        { now, namespace: host },
      ),
    ).toBe(false)
  })

  it('keeps a queue entry from another namespace for four and a half hours', () => {
    const waiting = {
      ...entry,
      pidNamespace: sandbox,
      since: '2026-11-28T23:00:00.000Z',
    }
    expect(
      isHolderRunning(waiting, {
        now,
        namespace: host,
        maxAgeMs: 4.5 * 3_600_000,
      }),
    ).toBe(true)
    expect(
      isHolderRunning(waiting, {
        now: now + 31 * 60_000,
        namespace: host,
        maxAgeMs: 4.5 * 3_600_000,
      }),
    ).toBe(false)
  })
})
