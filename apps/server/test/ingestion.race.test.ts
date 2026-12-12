import * as fs from 'node:fs/promises'
import { chmod, mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Writable } from 'node:stream'
import Fastify from 'fastify'
import { expect, it, onTestFinished, vi } from 'vitest'
import { ingestionStatus } from '../src/ingestion/status.js'
import type { PdfTools } from '../src/ingestion/tools.js'
import { ingestionFixture, waitLimit } from './ingestion-fixtures.js'
import { textPdf } from './pdf-fixtures.js'
import { fakeJpeg } from './photo-fixtures.js'

// The file system is a dependency: here it only gets a hook to swap the
// handover folder at an exact moment of a pass, which a test cannot hit by
// timing alone.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    readdir: vi.fn(actual.readdir),
    lstat: vi.fn(actual.lstat),
    unlink: vi.fn(actual.unlink),
  }
})

const seen = '2026-11-22T08:15:00.000Z'
const tools: PdfTools = {
  pageCount: async () => 1,
  recognize: async (original, output) =>
    writeFile(output, await fs.readFile(original)),
  extractText: async () => 'Erfundener Text',
  imagesToPdf: async () => {
    throw new Error('Hier werden keine Fotos erwartet.')
  },
  renderThumbnails: async (_pdf, prefix) =>
    writeFile(`${prefix}-1.jpg`, fakeJpeg(160, 240, 'Bild')),
}
const withRights = it.skipIf(process.getuid?.() === 0)

type Step = { matches: (path: string) => boolean; run: () => Promise<void> }

/**
 * Runs `swap` once, right after the next call of `name` that matches, and
 * waits until it has completed. A failing swap fails the test.
 */
function swapAfter(
  name: 'readdir' | 'lstat' | 'unlink',
  matches: Step['matches'],
  swap: Step['run'],
) {
  return stepsAfter(name, [{ matches, run: swap }])
}

/**
 * Runs each step once, in order, right after the next call of `name` that
 * matches it, and waits until all have completed. A failing step fails the
 * test.
 */
async function stepsAfter(name: 'readdir' | 'lstat' | 'unlink', steps: Step[]) {
  const actual = (await vi.importActual<typeof fs>('node:fs/promises'))[name]
  let resolve!: () => void
  let reject!: (error: unknown) => void
  const finished = new Promise<void>((onResolve, onReject) => {
    resolve = onResolve
    reject = onReject
  })
  let next = 0
  vi.mocked(fs[name]).mockImplementation((async (...args: unknown[]) => {
    const result = await (actual as (...a: unknown[]) => Promise<unknown>)(
      ...args,
    )
    const step = steps[next]
    if (step?.matches(String(args[0]))) {
      next += 1
      await step.run().then(() => next === steps.length && resolve(), reject)
    }
    return result
  }) as never)
  onTestFinished(() => {
    vi.mocked(fs[name]).mockImplementation(actual as never)
  })
  const timer = setTimeout(
    () => reject(new Error('Der Tausch fand nicht statt.')),
    waitLimit,
  )
  try {
    await finished
  } finally {
    clearTimeout(timer)
  }
}

// The scanner lists the handover folder through its opened handle.
const handoverListing = (path: string) => path.startsWith('/proc/self/fd/')

/**
 * Runs `swap` once, right before a pass first looks at the handover folder:
 * after it has listed the scan folder and checked it again. Waits until the
 * swap has completed. A look later in a pass that is already running does not
 * count: the next check would see the change first.
 */
async function swapBeforeHandoverLook(scanDir: string, swap: Step['run']) {
  const original = await vi.importActual<typeof fs>('node:fs/promises')
  const actual = original.lstat
  const path = join(scanDir, '.postfuchs-uebergabe')
  let listed = false
  let resolve!: () => void
  let reject!: (error: unknown) => void
  const finished = new Promise<void>((onResolve, onReject) => {
    resolve = onResolve
    reject = onReject
  })
  let armed = true
  vi.mocked(fs.lstat).mockImplementation((async (...args: unknown[]) => {
    if (armed && listed && String(args[0]) === path) {
      armed = false
      await swap().then(resolve, reject)
    }
    return (actual as (...a: unknown[]) => Promise<unknown>)(...args)
  }) as never)
  vi.mocked(fs.readdir).mockImplementation((async (...args: unknown[]) => {
    const result = await (
      original.readdir as (...a: unknown[]) => Promise<unknown>
    )(...args)
    if (String(args[0]) === scanDir) listed = true
    return result
  }) as never)
  onTestFinished(() => {
    vi.mocked(fs.lstat).mockImplementation(actual as never)
    vi.mocked(fs.readdir).mockImplementation(original.readdir as never)
  })
  const timer = setTimeout(
    () => reject(new Error('Der Tausch fand nicht statt.')),
    waitLimit,
  )
  try {
    await finished
  } finally {
    clearTimeout(timer)
  }
}

function capturedLog() {
  let text = ''
  const { log } = Fastify({
    logger: {
      stream: new Writable({
        write(chunk: Buffer, _encoding, callback) {
          text += chunk.toString()
          callback()
        },
      }),
    },
  })
  return { log, logs: () => text }
}

/** A scan waiting in the handover folder because the archive is stuck. */
async function waitingScan(logger?: Parameters<typeof ingestionFixture>[0]) {
  const fixture = ingestionFixture(logger)
  const { scanDir, archiveDir } = fixture.config
  const handover = join(scanDir, '.postfuchs-uebergabe')
  const ingestion = fixture.start({
    tools,
    clock: fixture.clock,
    now: () => new Date(seen),
    missingOriginalGraceMs: 1_000_000,
  })
  await fixture.fullPass()
  await chmod(archiveDir, 0o500)
  onTestFinished(() => chmod(archiveDir, 0o700))
  await writeFile(join(scanDir, 'wartet.pdf'), textPdf(['Erfundener Brief']))
  await fixture.elapse()
  await fixture.fullPass()
  const items = await readdir(handover)
  expect(items).toHaveLength(1)
  return { fixture, ingestion, scanDir, handover, item: items[0]! }
}

const lost = {
  kind: 'handover-lost',
  folder: 'scan',
  fileName: null,
  since: seen,
  count: null,
}

withRights(
  'shows scans lost with a handover folder replaced in the middle of a pass',
  async () => {
    const { fixture, ingestion, scanDir, handover } = await waitingScan()
    // Right after a pass has listed the handover folder, it is renamed and a
    // new one takes its place, before the pass looks at the entries.
    await swapAfter('readdir', handoverListing, async () => {
      await rename(handover, join(scanDir, '.umbenannt'))
      await mkdir(handover, { mode: 0o700 })
    })
    await fixture.fullPass()
    expect(ingestionStatus(fixture.db, ingestion)).toMatchObject({
      working: true,
      problems: [lost],
    })
  },
)

withRights(
  'shows scans lost with a handover folder taken away in the middle of a pass',
  async () => {
    const { fixture, ingestion, scanDir, handover } = await waitingScan()
    await swapAfter('readdir', handoverListing, () =>
      rename(handover, join(scanDir, '.umbenannt')),
    )
    await fixture.fullPass()
    expect(ingestionStatus(fixture.db, ingestion)).toMatchObject({
      working: true,
      problems: [lost],
    })
  },
)

withRights(
  'shows scans lost with a handover folder replaced between its check and reading it',
  async () => {
    const { fixture, ingestion, scanDir, handover } = await waitingScan()
    // A new pass starts by listing the scan folder; its handover folder is
    // then checked (lstat) and replaced right after, before it is opened.
    await stepsAfter('lstat', [
      { matches: (path) => path === scanDir, run: async () => {} },
      {
        matches: (path) => path === handover,
        run: async () => {
          await rename(handover, join(scanDir, '.umbenannt'))
          await mkdir(handover, { mode: 0o700 })
        },
      },
    ])
    await fixture.fullPass()
    expect(ingestionStatus(fixture.db, ingestion)).toMatchObject({
      working: true,
      problems: [lost],
    })
  },
)

withRights(
  'does not report a scan taken out by hand before its handover folder is renamed in the middle of a pass',
  async () => {
    const { fixture, ingestion, scanDir, handover, item } = await waitingScan()
    // In one pass: the waiting scan is rescued by hand before the handover
    // folder is listed (here: while the scan folder is), and the folder is
    // renamed right after it was listed.
    await stepsAfter('readdir', [
      {
        matches: (path) => path === scanDir,
        run: () => rm(join(handover, item), { recursive: true }),
      },
      {
        matches: handoverListing,
        run: () => rename(handover, join(scanDir, '.umbenannt')),
      },
    ])
    await fixture.fullPass()
    expect(ingestionStatus(fixture.db, ingestion)).toMatchObject({
      working: true,
      problems: [],
    })
  },
)

withRights(
  'reports nothing lost when the scan folder is remounted between its check and the look at the handover folder',
  async () => {
    const { log, logs } = capturedLog()
    const { fixture, ingestion, scanDir } = await waitingScan(log)
    // The new mount is a new, empty folder without a handover folder.
    await swapBeforeHandoverLook(scanDir, async () => {
      await rename(scanDir, join(dirname(scanDir), 'alter-mount'))
      await mkdir(scanDir)
    })
    await fixture.fullPass()
    expect(logs()).toContain('"code":"SCAN_DIR_REMOUNTED"')
    expect(logs()).not.toContain('"code":"HANDOVER_DIR_MISSING"')
    expect(ingestionStatus(fixture.db, ingestion)).toMatchObject({
      working: true,
      problems: [],
    })
  },
)

/**
 * A scan waits in the handover folder, and the scan folder is gone between its
 * check and the look at the handover folder, e.g. a share that is unmounted and
 * not back yet.
 */
async function goneAtHandoverLook() {
  const { log, logs } = capturedLog()
  const { fixture, ingestion, scanDir } = await waitingScan(log)
  const away = join(dirname(scanDir), 'alter-mount')
  await swapBeforeHandoverLook(scanDir, () => rename(scanDir, away))
  await fixture.fullPass()
  expect(logs()).toContain('"code":"SCAN_DIR_CHANGED"')
  expect(logs()).not.toContain('"code":"HANDOVER_DIR_MISSING"')
  const status = () => ingestionStatus(fixture.db, ingestion)
  return { fixture, status, scanDir, away, logs }
}

withRights(
  'reports the handover folder missing if the same scan folder returns without it',
  async () => {
    const { fixture, status, scanDir, away, logs } = await goneAtHandoverLook()
    await rename(join(away, '.postfuchs-uebergabe'), join(away, '.umbenannt'))
    await rename(away, scanDir)
    await fixture.fullPass()
    expect(logs().match(/"code":"HANDOVER_DIR_MISSING"/gu)).toHaveLength(1)
    expect(status()).toMatchObject({ working: true, problems: [lost] })
  },
)

withRights(
  'shows scans lost if the same scan folder returns with another handover folder',
  async () => {
    const { fixture, status, scanDir, away } = await goneAtHandoverLook()
    await rename(join(away, '.postfuchs-uebergabe'), join(away, '.umbenannt'))
    await mkdir(join(away, '.postfuchs-uebergabe'), { mode: 0o700 })
    await rename(away, scanDir)
    await fixture.fullPass()
    expect(status()).toMatchObject({ working: true, problems: [lost] })
  },
)

withRights.each([
  ['without a handover folder', false],
  ['with a handover folder of its own', true],
])(
  'reports nothing lost if another scan folder takes its place, %s',
  async (_case, withHandover) => {
    const { fixture, status, scanDir, logs } = await goneAtHandoverLook()
    const other = join(dirname(scanDir), 'neuer-mount')
    await mkdir(other)
    if (withHandover)
      await mkdir(join(other, '.postfuchs-uebergabe'), { mode: 0o700 })
    await rename(other, scanDir)
    await fixture.fullPass()
    expect(logs()).toContain('"code":"SCAN_DIR_REMOUNTED"')
    expect(logs()).not.toContain('"code":"HANDOVER_DIR_MISSING"')
    expect(status()).toMatchObject({ working: true, problems: [] })
  },
)

withRights(
  'keeps the handover folder known when a refused folder stands in for the scan folder',
  async () => {
    const { fixture, ingestion, scanDir } = await waitingScan()
    const { scanPrivateDir } = fixture.config
    const away = join(dirname(scanDir), 'alter-mount')
    // The "privat" folder in its place is never accepted as the scan folder.
    await swapBeforeHandoverLook(scanDir, async () => {
      await rename(scanDir, away)
      await rename(scanPrivateDir, scanDir)
    })
    await fixture.fullPass()
    const kinds = () =>
      ingestionStatus(fixture.db, ingestion).problems.map(({ kind }) => kind)
    expect(kinds()).toContain('scan-folder-unavailable')
    expect(kinds()).not.toContain('handover-lost')

    await rename(scanDir, scanPrivateDir)
    await rename(join(away, '.postfuchs-uebergabe'), join(away, '.umbenannt'))
    await rename(away, scanDir)
    await fixture.fullPass()
    expect(ingestionStatus(fixture.db, ingestion)).toMatchObject({
      working: true,
      problems: [lost],
    })
  },
)

/**
 * Runs `found` once, right after a look for `path` has found nothing, and `next`
 * right before the following look for a handover folder, by whatever path. Waits
 * until both have completed.
 */
async function swapAroundNotFound(
  path: string,
  found: Step['run'],
  next: Step['run'],
) {
  const actual = (await vi.importActual<typeof fs>('node:fs/promises')).lstat
  let resolve!: () => void
  let reject!: (error: unknown) => void
  const finished = new Promise<void>((onResolve, onReject) => {
    resolve = onResolve
    reject = onReject
  })
  let step: 'found' | 'next' | 'done' = 'found'
  vi.mocked(fs.lstat).mockImplementation((async (...args: unknown[]) => {
    if (step === 'next' && String(args[0]).endsWith('/.postfuchs-uebergabe')) {
      step = 'done'
      await next().then(resolve, reject)
    }
    try {
      return await (actual as (...a: unknown[]) => Promise<unknown>)(...args)
    } catch (error) {
      if (step === 'found' && String(args[0]) === path) {
        step = 'next'
        await found().catch(reject)
      }
      throw error
    }
  }) as never)
  onTestFinished(() => {
    vi.mocked(fs.lstat).mockImplementation(actual as never)
  })
  const timer = setTimeout(
    () => reject(new Error('Der Tausch fand nicht statt.')),
    waitLimit,
  )
  try {
    await finished
  } finally {
    clearTimeout(timer)
  }
}

withRights(
  'reports nothing lost when the scan folder comes and goes while the handover folder is looked for',
  async () => {
    const { log, logs } = capturedLog()
    const { fixture, ingestion, scanDir, handover } = await waitingScan(log)
    const away = join(dirname(scanDir), 'alter-mount')
    await swapBeforeHandoverLook(scanDir, async () => {
      await rename(scanDir, away)
      await mkdir(scanDir)
    })
    await fixture.fullPass()

    // The other folder has no handover folder. Right after that was seen, the
    // scan folder is back, unchanged; before the next look it is gone again.
    const other = join(dirname(scanDir), 'anderer-mount')
    await swapAroundNotFound(
      handover,
      async () => {
        await rename(scanDir, other)
        await rename(away, scanDir)
      },
      async () => {
        await rename(scanDir, away)
        await rename(other, scanDir)
      },
    )
    await fixture.fullPass()
    expect(logs()).not.toContain('"code":"HANDOVER_DIR_MISSING"')
    expect(
      ingestionStatus(fixture.db, ingestion).problems.map(({ kind }) => kind),
    ).not.toContain('handover-lost')
  },
)

it('does not report a scan archived in the pass in which its handover folder is replaced', async () => {
  const fixture = ingestionFixture()
  const { scanDir } = fixture.config
  const handover = join(scanDir, '.postfuchs-uebergabe')
  const ingestion = fixture.start({
    tools,
    clock: fixture.clock,
    now: () => new Date(seen),
  })
  await fixture.fullPass()

  // Right after the scan has been archived and its handed-over copy is
  // deleted, the handover folder is replaced, still within the same pass.
  await writeFile(join(scanDir, 'brief.pdf'), textPdf(['Erfundener Brief']))
  const swapped = swapAfter(
    'unlink',
    (path) => path.startsWith(handover + '/'),
    async () => {
      await rename(handover, join(scanDir, '.umbenannt'))
      await mkdir(handover, { mode: 0o700 })
    },
  )
  // Settled below; a failing elapse() must not leave it unhandled.
  swapped.catch(() => undefined)
  await fixture.elapse()
  await swapped
  await vi.waitFor(
    () => expect(fixture.rows()).toMatchObject([{ ocrStatus: 'complete' }]),
    { interval: 5, timeout: waitLimit },
  )
  await fixture.fullPass()
  expect(ingestionStatus(fixture.db, ingestion)).toMatchObject({
    working: true,
    problems: [],
  })
})
