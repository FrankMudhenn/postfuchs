import {
  appendFileSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { Writable } from 'node:stream'
import Fastify from 'fastify'
import { expect, it, vi } from 'vitest'
import { documents } from '../src/db/schema.js'
import type { PdfTools } from '../src/ingestion/tools.js'
import {
  ingestionFixture,
  scanFolderFiles,
  sha256,
  waitLimit,
} from './ingestion-fixtures.js'
import { textPdf } from './pdf-fixtures.js'
import { fakeJpeg } from './photo-fixtures.js'

// The file system is a dependency of the code under test. These stand-ins
// pass every call through and only let the "scanner" act at the exact moment
// the code under test renames or deletes a file. The tests themselves use the
// synchronous functions from node:fs, which are not intercepted.
const hooks = vi.hoisted(() => ({
  beforeRename: undefined as
    undefined | ((from: string, to: string) => Promise<void> | void),
  beforeUnlink: undefined as
    undefined | ((path: string) => Promise<void> | void),
  beforeChmod: undefined as undefined | ((path: string) => void),
  openFailed: undefined as undefined | ((path: string) => void),
  beforeReaddir: undefined as undefined | ((path: string) => void),
  beforeLstat: undefined as undefined | ((path: string) => void),
  beforeOpen: undefined as undefined | ((path: string) => void),
  beforeMkdir: undefined as undefined | ((path: string) => void),
  syncFails: undefined as undefined | ((path: string) => boolean),
  syncRefused: undefined as undefined | ((path: string) => void),
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    rename: async (from: Buffer | string, to: Buffer | string) => {
      await hooks.beforeRename?.(String(from), String(to))
      return actual.rename(from, to)
    },
    unlink: async (path: Buffer | string) => {
      await hooks.beforeUnlink?.(String(path))
      return actual.unlink(path)
    },
    chmod: async (path: string, mode: number) => {
      hooks.beforeChmod?.(String(path))
      return actual.chmod(path, mode)
    },
    readdir: (async (...args: Parameters<typeof actual.readdir>) => {
      hooks.beforeReaddir?.(String(args[0]))
      return actual.readdir(...args)
    }) as typeof actual.readdir,
    mkdir: (async (...args: Parameters<typeof actual.mkdir>) => {
      hooks.beforeMkdir?.(String(args[0]))
      return actual.mkdir(...args)
    }) as typeof actual.mkdir,
    lstat: (async (...args: Parameters<typeof actual.lstat>) => {
      hooks.beforeLstat?.(String(args[0]))
      return actual.lstat(...args)
    }) as typeof actual.lstat,
    open: async (...args: Parameters<typeof actual.open>) => {
      hooks.beforeOpen?.(String(args[0]))
      let handle: Awaited<ReturnType<typeof actual.open>>
      try {
        handle = await actual.open(...args)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT')
          hooks.openFailed?.(String(args[0]))
        throw error
      }
      // Stands in for a file system that cannot sync this folder; it
      // reports the folder (resolved now, while the handle is open).
      const path = String(args[0])
      if (hooks.syncFails?.(path)) {
        const real = realpathSync(path)
        handle.sync = () => {
          hooks.syncRefused?.(real)
          return Promise.reject(
            Object.assign(new Error('not supported'), { code: 'EINVAL' }),
          )
        }
      }
      return handle
    },
  }
})

const waitFor = { interval: 10, timeout: waitLimit }

function loggedFixture() {
  let logs = ''
  const fixture = ingestionFixture(
    Fastify({
      logger: {
        stream: new Writable({
          write(chunk: Buffer, _encoding, callback) {
            logs += chunk.toString()
            callback()
          },
        }),
      },
    }).log,
  )
  return { fixture, logs: () => logs }
}

const tools: PdfTools = {
  pageCount: async () => 1,
  recognize: async (input, output) => writeFile(output, await readFile(input)),
  extractText: async () => 'Erfundener Text',
  imagesToPdf: async () => {
    throw new Error('Hier werden keine Fotos erwartet.')
  },
  renderThumbnails: async (_pdf, prefix) =>
    writeFile(`${prefix}-1.jpg`, fakeJpeg(160, 240, 'Bild')),
}

/** Puts a file in place under a name the way an upload server does: atomically. */
function scannerWrites(directory: string, name: string, content: Buffer) {
  const temporary = join(directory, `.upload-${name}`)
  writeFileSync(temporary, content)
  renameSync(temporary, join(directory, name))
}

it('keeps a scan the scanner stores under the same name at the moment the previous scan is deleted', async () => {
  const fixture = ingestionFixture()
  const { scanDir, archiveDir } = fixture.config
  const first = textPdf(['Erfundener erster Brief'])
  const second = textPdf(['Erfundener zweiter Brief mit gleichem Namen'])
  writeFileSync(join(scanDir, 'scan.pdf'), first)
  let swapped = false
  hooks.beforeUnlink = (path) => {
    if (swapped || !path.startsWith(scanDir + '/')) return
    swapped = true
    scannerWrites(scanDir, 'scan.pdf', second)
  }
  try {
    fixture.start({ tools })
    await vi.waitFor(async () => {
      expect(
        fixture.rows().map((row) => [row.originalFileName, row.ocrStatus]),
      ).toEqual([
        ['scan.pdf', 'complete'],
        ['scan.pdf', 'complete'],
      ])
      expect(await scanFolderFiles(scanDir)).toEqual([])
    }, waitFor)
  } finally {
    hooks.beforeUnlink = undefined
  }
  expect(swapped).toBe(true)
  const [one, two] = fixture.rows()
  expect([one?.sha256, two?.sha256]).toEqual([sha256(first), sha256(second)])
  expect(await readFile(join(archiveDir, one!.originalPath))).toEqual(first)
  expect(await readFile(join(archiveDir, two!.originalPath))).toEqual(second)
})

it('lets a scan replaced right before the handover settle again before archiving it', async () => {
  const fixture = ingestionFixture()
  const { scanDir, archiveDir } = fixture.config
  const scan = join(scanDir, 'scan.pdf')
  const replaced = textPdf(['Erfundener überschriebener Brief'])
  const start = textPdf(['Erfundener neuer Brief, der noch geschrieben wird'])
  const rest = Buffer.from(' \n% Rest des Uploads\n')
  writeFileSync(scan, replaced)
  let handedOver: string | undefined
  hooks.beforeRename = (from, to) => {
    if (handedOver || from !== scan) return
    // The target is given through the open handover folder; this is where
    // it really is.
    handedOver = join(realpathSync(dirname(to)), basename(to))
    // The scanner overwrites the file right before the rename.
    scannerWrites(scanDir, 'scan.pdf', start)
  }
  try {
    fixture.start({ tools, clock: fixture.clock })
    await fixture.elapse()
    await vi.waitFor(() => expect(handedOver).toBeDefined(), waitFor)
    // The moved file is not the one that was checked, so it waits again.
    await fixture.fullPass()
    expect(fixture.rows()).toEqual([])
    // The scanner keeps the file open, so the rest lands in the moved file.
    appendFileSync(handedOver!, rest)
    await fixture.elapse()
    await vi.waitFor(
      () =>
        expect(fixture.rows()).toMatchObject([
          { originalFileName: 'scan.pdf', ocrStatus: 'complete' },
        ]),
      waitFor,
    )
  } finally {
    hooks.beforeRename = undefined
  }
  expect(handedOver).toMatch(/\/\.postfuchs-uebergabe\/[0-9a-f-]{36}\/datei$/u)
  const complete = Buffer.concat([start, rest])
  const [document] = fixture.rows()
  expect(document?.sha256).toBe(sha256(complete))
  expect(await readFile(join(archiveDir, document!.originalPath))).toEqual(
    complete,
  )
  expect(fixture.rows()).toHaveLength(1)
  expect(await scanFolderFiles(scanDir)).toEqual([])
})

it('queues OCR again when the scan loop restores a missing original while OCR is giving up on it', async () => {
  const fixture = ingestionFixture()
  const { archiveDir } = fixture.config
  const content = textPdf(['Erfundener Brief, dessen Original zurückkommt'])
  const originalPath = `2026/01/${sha256(content)}/original.pdf`
  const original = join(archiveDir, originalPath)
  fixture.db
    .insert(documents)
    .values({
      sha256: sha256(content),
      source: 'scan',
      originalPath,
      originalFileName: 'zurueck.pdf',
    })
    .run()
  let restored = false
  // The original reappears right after OCR found it missing, before the
  // status is written (the scan loop archived the same scan again).
  hooks.openFailed = (path) => {
    if (restored || path !== original) return
    restored = true
    mkdirSync(dirname(original), { recursive: true })
    writeFileSync(original, content, { mode: 0o400 })
  }
  try {
    fixture.start({ tools, missingOriginalGraceMs: 0, retryDelayMs: 50 })
    await vi.waitFor(
      () =>
        expect(fixture.rows()).toMatchObject([
          { ocrStatus: 'complete', processingError: null },
        ]),
      waitFor,
    )
  } finally {
    hooks.openFailed = undefined
  }
  expect(restored).toBe(true)
})

it('never runs the OCR tools on a copy whose content differs from the recorded hash', async () => {
  const fixture = ingestionFixture()
  const { scanDir, archiveDir } = fixture.config
  const content = textPdf(['Erfundener Brief mit beschädigter Arbeitskopie'])
  writeFileSync(join(scanDir, 'kopie.pdf'), content)
  const copies: string[] = []
  // Stands in for a copy damaged on its way to disk.
  hooks.beforeChmod = (path) => {
    if (!path.endsWith('/eingabe.pdf')) return
    copies.push(path)
    appendFileSync(path, '% beschädigt\n')
  }
  const recognize = vi.fn(tools.recognize)
  const pageCount = vi.fn(tools.pageCount)
  try {
    fixture.start({
      tools: { ...tools, recognize, pageCount },
      retryDelayMs: 20,
    })
    await vi.waitFor(
      () =>
        expect(fixture.rows()).toMatchObject([
          {
            ocrStatus: 'error',
            processingError: 'Die Texterkennung ist fehlgeschlagen.',
          },
        ]),
      waitFor,
    )
  } finally {
    hooks.beforeChmod = undefined
  }
  expect(copies).toHaveLength(3)
  expect(pageCount).not.toHaveBeenCalled()
  expect(recognize).not.toHaveBeenCalled()
  expect(
    await readFile(join(archiveDir, fixture.rows()[0]!.originalPath)),
  ).toEqual(content)
})

it('does not archive a hard link the scanner swaps in right before the handover', async () => {
  const fixture = ingestionFixture()
  const { scanDir } = fixture.config
  const scan = join(scanDir, 'scan.pdf')
  writeFileSync(scan, textPdf(['Erfundener Brief, der ersetzt wird']))
  const outside = join(dirname(scanDir), 'anderswo.pdf')
  const outsidePdf = textPdf(['Erfundener Brief an anderer Stelle der Platte'])
  writeFileSync(outside, outsidePdf)
  let swapped = false
  hooks.beforeRename = (from) => {
    if (swapped || from !== scan) return
    swapped = true
    const temporary = join(scanDir, '.upload-link')
    linkSync(outside, temporary)
    renameSync(temporary, scan)
  }
  try {
    fixture.start({ tools, clock: fixture.clock })
    await fixture.elapse()
    await vi.waitFor(() => expect(swapped).toBe(true), waitFor)
    // Long after the moved link would have become stable.
    await fixture.elapse()
    await fixture.fullPass()
  } finally {
    hooks.beforeRename = undefined
  }
  expect(fixture.rows()).toEqual([])
  expect(readFileSync(outside)).toEqual(outsidePdf)
  // The moved link stays where it is; nothing was deleted.
  expect(statSync(outside).nlink).toBe(2)
})

it.each(['scan folder', 'handover folder'])(
  'treats a scan folder that disappears right before the %s is read as the same outage, not as a read error',
  async (target) => {
    const { fixture, logs } = loggedFixture()
    const { scanDir } = fixture.config
    writeFileSync(join(scanDir, 'vorher.pdf'), textPdf(['Erfundener Brief']))
    fixture.start({ tools, clock: fixture.clock })
    await fixture.elapse()
    await vi.waitFor(async () => {
      expect(fixture.rows()).toMatchObject([
        { originalFileName: 'vorher.pdf', ocrStatus: 'complete' },
      ])
      expect(await scanFolderFiles(scanDir)).toEqual([])
    }, waitFor)

    // The folder is checked, then moved away right before it is read.
    const watched =
      target === 'scan folder' ? scanDir : join(scanDir, '.postfuchs-uebergabe')
    // The handover folder is read through its handle, so reading it starts
    // with opening it (#51).
    const hook = target === 'scan folder' ? 'beforeReaddir' : 'beforeOpen'
    let moved = false
    hooks[hook] = (path) => {
      if (moved || path !== watched) return
      moved = true
      renameSync(scanDir, join(dirname(scanDir), 'scan-alt'))
    }
    try {
      await vi.waitFor(() => expect(moved).toBe(true), waitFor)
      await fixture.fullPass()
    } finally {
      hooks[hook] = undefined
    }
    expect(logs().match(/"code":"SCAN_DIR_CHANGED"/gu)).toHaveLength(1)
    expect(logs()).not.toMatch(/"code":"E[A-Z]+"/u)
  },
)

it.each(['a scan', 'a handed-over scan', 'the handover folder'])(
  'treats a scan folder replaced by a file while %s is checked as the same outage, not as further problems',
  async (target) => {
    const { fixture, logs } = loggedFixture()
    const { scanDir } = fixture.config
    const handover = join(scanDir, '.postfuchs-uebergabe')
    const item = join(handover, '3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f')
    mkdirSync(handover, { mode: 0o700 })
    if (target === 'a scan') {
      writeFileSync(join(scanDir, 'a.pdf'), textPdf(['Erfundener Brief A']))
      writeFileSync(join(scanDir, 'b.pdf'), textPdf(['Erfundener Brief B']))
    } else if (target === 'a handed-over scan') {
      mkdirSync(item, { mode: 0o700 })
      writeFileSync(join(item, 'datei'), textPdf(['Erfundener Brief C']))
    }
    let swapped = false
    let handoverChecked = false
    const swap = () => {
      swapped = true
      renameSync(scanDir, join(dirname(scanDir), 'scan-alt'))
      writeFileSync(scanDir, 'Kein Ordner')
    }
    // The swap happens right before the code under test looks at the entry
    // (for the handover folder: right after it, before the scan folder is
    // looked at again).
    hooks.beforeLstat = (path) => {
      if (swapped) return
      if (target === 'a scan' && path === join(scanDir, 'a.pdf')) swap()
      if (target === 'a handed-over scan' && path === item) swap()
      if (target === 'the handover folder') {
        if (path === handover) handoverChecked = true
        else if (handoverChecked && path === scanDir) swap()
      }
    }
    try {
      fixture.start({ tools, clock: fixture.clock })
      await vi.waitFor(() => expect(swapped).toBe(true), waitFor)
      await fixture.elapse()
      await fixture.fullPass()
    } finally {
      hooks.beforeLstat = undefined
    }
    expect(fixture.rows()).toEqual([])
    expect(logs().match(/"code":"SCAN_DIR_CHANGED"/gu)).toHaveLength(1)
    expect(logs()).not.toMatch(/"code":"E[A-Z]+"/u)
    expect(logs()).not.toContain('"code":"HANDOVER_DIR_INVALID"')
  },
)

it('leaves a scan in the scan folder while it has a second link made right before the handover', async () => {
  const fixture = ingestionFixture()
  const { scanDir } = fixture.config
  const scan = join(scanDir, 'scan.pdf')
  const content = textPdf(['Erfundener Brief mit zweitem Link'])
  writeFileSync(scan, content)
  // E.g. a backup tool that links the file elsewhere on the same disk.
  const backup = join(dirname(scanDir), 'sicherung.pdf')
  let linked = false
  hooks.beforeOpen = (path) => {
    if (linked || path !== scan) return
    linked = true
    linkSync(scan, backup)
  }
  try {
    fixture.start({ tools, clock: fixture.clock })
    await fixture.elapse()
    await vi.waitFor(() => expect(linked).toBe(true), waitFor)
    await fixture.elapse()
    await fixture.fullPass()
  } finally {
    hooks.beforeOpen = undefined
  }
  expect(fixture.rows()).toEqual([])
  expect(await scanFolderFiles(scanDir)).toEqual(['scan.pdf'])

  // Once the other link is gone, the scan is taken as usual.
  rmSync(backup)
  await fixture.elapse()
  await vi.waitFor(async () => {
    expect(fixture.rows()).toMatchObject([
      {
        sha256: sha256(content),
        originalFileName: 'scan.pdf',
        ocrStatus: 'complete',
      },
    ])
    expect(await scanFolderFiles(scanDir)).toEqual([])
  }, waitFor)
})

it('takes scans on a file system that cannot sync folders', async () => {
  const fixture = ingestionFixture()
  const { scanDir } = fixture.config
  const handover = join(scanDir, '.postfuchs-uebergabe')
  const content = textPdf(['Erfundener Brief auf einem Netzlaufwerk'])
  writeFileSync(join(scanDir, 'netz.pdf'), content)
  const refused: string[] = []
  // Folders may be given through an open handle, so they are resolved.
  hooks.syncFails = (path) => {
    const real = realpathSync(path)
    return (
      real === handover || /\/\.postfuchs-uebergabe\/[0-9a-f-]{36}$/u.test(real)
    )
  }
  hooks.syncRefused = (path) => refused.push(path)
  try {
    fixture.start({ tools, clock: fixture.clock })
    await fixture.elapse()
    await vi.waitFor(async () => {
      expect(fixture.rows()).toMatchObject([
        {
          sha256: sha256(content),
          originalFileName: 'netz.pdf',
          ocrStatus: 'complete',
        },
      ])
      expect(await scanFolderFiles(scanDir)).toEqual([])
    }, waitFor)
  } finally {
    hooks.syncFails = undefined
    hooks.syncRefused = undefined
  }
  // The record's folder, then the handover folder.
  expect(refused).toEqual([
    expect.stringMatching(/\/\.postfuchs-uebergabe\/[0-9a-f-]{36}$/u),
    handover,
  ])
})

it('lets text recognition wait for a scan until a private copy taken in the same round has made it private', async () => {
  const fixture = ingestionFixture()
  const { scanDir, scanPrivateDir } = fixture.config
  const letter = textPdf(['Erfundener Brief in beiden Ordnern'])
  writeFileSync(join(scanDir, 'brief.pdf'), letter)
  writeFileSync(join(scanPrivateDir, 'brief.pdf'), letter)
  const sources: string[] = []
  let ingestion: ReturnType<typeof fixture.start> | undefined
  // The scan copy is already archived when the private copy is taken. Right
  // then, text recognition gets the time for two passes.
  hooks.beforeRename = async (from) => {
    if (!ingestion || from !== join(scanPrivateDir, 'brief.pdf')) return
    const { passes } = ingestion
    const target = (passes()[1] ?? 0) + 2
    await vi.waitFor(
      () => expect(passes()[1]).toBeGreaterThanOrEqual(target),
      waitFor,
    )
  }
  try {
    ingestion = fixture.start({
      tools,
      clock: fixture.clock,
      // What the analysis would find when it is woken.
      onTextRecognized: () =>
        sources.push(...fixture.rows().map((row) => row.source)),
    })
    await fixture.elapse()
    await vi.waitFor(
      () =>
        expect(fixture.rows()).toMatchObject([
          {
            source: 'privat',
            analysisStatus: 'skipped',
            ocrStatus: 'complete',
          },
        ]),
      waitFor,
    )
  } finally {
    hooks.beforeRename = undefined
  }
  expect(sources).toEqual(['privat'])
})

it('never writes into a folder swapped in for the handover folder after it was checked', async () => {
  const { fixture, logs } = loggedFixture()
  const { scanDir } = fixture.config
  const handover = join(scanDir, '.postfuchs-uebergabe')
  const elsewhere = join(dirname(scanDir), 'anderswo')
  mkdirSync(elsewhere, { mode: 0o700 })
  writeFileSync(join(scanDir, 'scan.pdf'), textPdf(['Erfundener Brief']))
  // Without a sticky bit the scanner's account can rename the handover
  // folder and put a link in its place, right before an entry is created.
  let swapped = false
  hooks.beforeMkdir = (path) => {
    if (swapped || !/\/[0-9a-f-]{36}$/u.test(path)) return
    swapped = true
    renameSync(handover, join(dirname(scanDir), 'uebergabe-alt'))
    symlinkSync(elsewhere, handover)
  }
  // What the other folder holds while the record is written.
  const elsewhereDuringWrite: string[][] = []
  hooks.beforeOpen = (path) => {
    if (swapped && path.endsWith('/info.json'))
      elsewhereDuringWrite.push(readdirSync(elsewhere))
  }
  try {
    fixture.start({ tools, clock: fixture.clock })
    await fixture.elapse()
    await vi.waitFor(() => expect(swapped).toBe(true), waitFor)
    await fixture.elapse()
    await fixture.fullPass()
  } finally {
    hooks.beforeMkdir = undefined
    hooks.beforeOpen = undefined
  }
  expect(elsewhereDuringWrite).toEqual([[]])
  expect(readdirSync(elsewhere)).toEqual([])
  // The entry made in the checked folder was removed again.
  expect(readdirSync(join(dirname(scanDir), 'uebergabe-alt'))).toEqual([])
  expect(fixture.rows()).toEqual([])
  expect(readdirSync(scanDir).sort()).toEqual([
    '.postfuchs-uebergabe',
    'scan.pdf',
  ])
  expect(logs()).toContain('"code":"HANDOVER_DIR_INVALID"')
})
