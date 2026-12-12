// The scan folder for old letters, "Altbestand" (#15), and the mark it
// records with each scan in the handover folder.
import { randomUUID } from 'node:crypto'
import {
  chmod,
  mkdir,
  readdir,
  readFile,
  rename,
  writeFile,
} from 'node:fs/promises'
import { dirname, join } from 'node:path'
import Fastify from 'fastify'
import { expect, it, onTestFinished, vi } from 'vitest'
import { ingestionStatus } from '../src/ingestion/status.js'
import type { PdfTools } from '../src/ingestion/tools.js'
import { tempEnvironment } from './fixtures.js'
import {
  ingestionFixture,
  scanFolderEntries,
  scanFolderFiles,
  waitLimit,
} from './ingestion-fixtures.js'
import { textPdf } from './pdf-fixtures.js'
import { fakeJpeg } from './photo-fixtures.js'

const waitFor = { interval: 10, timeout: waitLimit }
// Fixed name from the design of #20; deliberately not imported from the code.
const handover = '.postfuchs-uebergabe'

function fakeTools(): PdfTools {
  return {
    pageCount: async () => 1,
    recognize: async (original, output) =>
      writeFile(output, await readFile(original)),
    extractText: async () => 'Erfundener Text',
    renderThumbnails: async (_pdf, prefix) =>
      writeFile(`${prefix}-1.jpg`, fakeJpeg(160, 240, 'Bild')),
    imagesToPdf: async () => {
      throw new Error('Hier werden keine Fotos erwartet.')
    },
  }
}

function legacyFixture() {
  const fixture = ingestionFixture(
    Fastify().log,
    tempEnvironment({ legacy: true }),
  )
  const scanLegacyDir = fixture.config.scanLegacyDir
  if (scanLegacyDir === undefined) throw new Error('no legacy folder')
  const marks = () =>
    fixture.rows().map((row) => [row.originalFileName, row.source, row.legacy])
  return { fixture, scanLegacyDir, marks }
}

/**
 * Puts a scan into a scan folder's handover folder the way a later way in
 * (e.g. SFTP, #68) would: a closed item folder with the scan and its record.
 */
async function handOver(
  scanDirectory: string,
  content: Buffer,
  info: Record<string, unknown> | undefined,
) {
  const folder = join(scanDirectory, handover)
  await mkdir(folder, { mode: 0o700 }).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  })
  const item = join(folder, randomUUID())
  await mkdir(item, { mode: 0o700 })
  if (info) await writeFile(join(item, 'info.json'), JSON.stringify(info))
  await writeFile(join(item, 'datei'), content)
}

const hex = (name: string) => Buffer.from(name).toString('hex')

/**
 * Waits until every scan of a folder has been taken and archived: first the
 * scan folder is empty, then its handover folder. In the other order, a scan
 * moved in between would look done before it is archived.
 */
async function taken(directory: string) {
  await vi.waitFor(async () => {
    expect(await scanFolderEntries(directory)).toEqual([])
    expect(await readdir(join(directory, handover))).toEqual([])
  }, waitFor)
}

it('marks letters from the "Altbestand" folder and only those', async () => {
  const { fixture, scanLegacyDir } = legacyFixture()
  await writeFile(
    join(scanLegacyDir, 'alt.pdf'),
    textPdf(['Erfundene alte Rechnung von 2019']),
  )
  await writeFile(
    join(fixture.config.scanDir, 'neu.pdf'),
    textPdf(['Erfundener neuer Brief']),
  )
  fixture.start({ tools: fakeTools(), clock: fixture.clock })
  await fixture.elapse()
  await vi.waitFor(() => {
    expect(fixture.rows().map((row) => row.ocrStatus)).toEqual([
      'complete',
      'complete',
    ])
  }, waitFor)
  expect(await scanFolderFiles(scanLegacyDir)).toEqual([])
  expect(await scanFolderFiles(fixture.config.scanDir)).toEqual([])
  expect(
    fixture
      .rows()
      .map((row) => [
        row.originalFileName,
        row.source,
        row.legacy,
        row.analysisStatus,
      ])
      .sort(),
  ).toEqual([
    ['alt.pdf', 'scan', true, 'pending'],
    ['neu.pdf', 'scan', false, 'pending'],
  ])
})

it('keeps a private copy of an "Altbestand" letter private, and a copy never changes the mark', async () => {
  const { fixture, scanLegacyDir, marks } = legacyFixture()
  const old = textPdf(['Erfundener alter privater Brief'])
  const current = textPdf(['Erfundener aktueller Brief'])
  await writeFile(join(scanLegacyDir, 'alt.pdf'), old)
  await writeFile(join(fixture.config.scanPrivateDir, 'alt-privat.pdf'), old)
  await writeFile(join(fixture.config.scanDir, 'aktuell.pdf'), current)
  fixture.start({ tools: fakeTools(), clock: fixture.clock })
  await fixture.elapse()
  await vi.waitFor(
    () =>
      expect(marks().sort()).toEqual([
        ['aktuell.pdf', 'scan', false],
        ['alt.pdf', 'privat', true],
      ]),
    waitFor,
  )
  expect(
    fixture.rows().find((row) => row.originalFileName === 'alt.pdf')
      ?.analysisStatus,
  ).toBe('skipped')

  // The same current letter again through "Altbestand": still not marked.
  await writeFile(join(scanLegacyDir, 'aktuell-nochmal.pdf'), current)
  await fixture.elapse()
  await taken(scanLegacyDir)
  expect(marks().sort()).toEqual([
    ['aktuell.pdf', 'scan', false],
    ['alt.pdf', 'privat', true],
  ])
})

it('keeps a letter private whose private copy came in before its copy in "Altbestand"', async () => {
  const { fixture, scanLegacyDir, marks } = legacyFixture()
  const old = textPdf(['Erfundener alter privater Brief, zuerst privat'])
  await writeFile(join(fixture.config.scanPrivateDir, 'alt-privat.pdf'), old)
  fixture.start({ tools: fakeTools(), clock: fixture.clock })
  await fixture.elapse()
  await vi.waitFor(
    () => expect(marks()).toEqual([['alt-privat.pdf', 'privat', false]]),
    waitFor,
  )

  // The same letter through "Altbestand" afterwards is a copy: it changes
  // nothing, and the letter stays private.
  await writeFile(join(scanLegacyDir, 'alt.pdf'), old)
  await fixture.elapse()
  await taken(scanLegacyDir)
  expect(marks()).toEqual([['alt-privat.pdf', 'privat', false]])
  expect(fixture.rows()[0]?.analysisStatus).toBe('skipped')
})

it('takes the mark from the record of a handed-over scan, but never lets the record make a letter less private', async () => {
  const { fixture, scanLegacyDir, marks } = legacyFixture()
  const { scanDir, scanPrivateDir } = fixture.config
  // A later way in (SFTP, #68) marks a scan through the normal scan folder.
  await handOver(scanDir, textPdf(['Erfundener Brief A']), {
    source: 'scan',
    legacy: true,
    name: hex('a.pdf'),
  })
  // Recorded before #15: no mark.
  await handOver(scanDir, textPdf(['Erfundener Brief B']), {
    source: 'scan',
    name: hex('b.pdf'),
  })
  // The private folder stays private whatever the record says.
  await handOver(scanPrivateDir, textPdf(['Erfundener Brief C']), {
    source: 'scan',
    legacy: true,
    name: hex('c.pdf'),
  })
  // A lost record in the "Altbestand" folder: private, and still old.
  await handOver(scanLegacyDir, textPdf(['Erfundener Brief D']), undefined)
  // The record cannot take the mark away from the "Altbestand" folder.
  await handOver(scanLegacyDir, textPdf(['Erfundener Brief E']), {
    source: 'scan',
    legacy: false,
    name: hex('e.pdf'),
  })
  // Only exactly `true` marks a letter.
  await handOver(scanDir, textPdf(['Erfundener Brief F']), {
    source: 'scan',
    legacy: 'ja',
    name: hex('f.pdf'),
  })
  fixture.start({ tools: fakeTools(), clock: fixture.clock })
  await fixture.elapse()
  await vi.waitFor(
    () =>
      expect(marks().sort()).toEqual([
        ['a.pdf', 'scan', true],
        ['b.pdf', 'scan', false],
        ['c.pdf', 'privat', true],
        ['e.pdf', 'scan', true],
        // An unreadable record counts as lost: private, name unknown.
        ['unbekannt', 'privat', false],
        ['unbekannt', 'privat', true],
      ]),
    waitFor,
  )
})

it('never reads the private folder when it is moved into the place of the "Altbestand" folder', async () => {
  const { fixture, scanLegacyDir, marks } = legacyFixture()
  const { scanPrivateDir } = fixture.config
  await writeFile(join(scanPrivateDir, 'start.pdf'), textPdf(['Erfunden']))
  fixture.start({ tools: fakeTools(), clock: fixture.clock })
  await fixture.elapse()
  await vi.waitFor(
    () => expect(marks()).toEqual([['start.pdf', 'privat', false]]),
    waitFor,
  )
  const remounted = join(dirname(scanPrivateDir), 'privat-neu')
  await mkdir(remounted)
  const privateLetter = textPdf(['Erfundener privater Brief am falschen Ort'])
  await rename(scanPrivateDir, scanLegacyDir)
  await writeFile(join(scanLegacyDir, 'privat.pdf'), privateLetter)
  await rename(remounted, scanPrivateDir)
  await fixture.elapse()
  await fixture.fullPass()

  expect(marks()).toEqual([['start.pdf', 'privat', false]])
  expect(await readFile(join(scanLegacyDir, 'privat.pdf'))).toEqual(
    privateLetter,
  )
})

it.skipIf(process.getuid?.() === 0)(
  'holds text recognition back while the "Altbestand" folder cannot be read, and names it',
  async () => {
    const { fixture, scanLegacyDir } = legacyFixture()
    const seen = '2026-11-22T08:15:00.000Z'
    const ingestion = fixture.start({
      tools: fakeTools(),
      clock: fixture.clock,
      now: () => new Date(seen),
    })
    await fixture.fullPass()
    await chmod(scanLegacyDir, 0o000)
    onTestFinished(() => chmod(scanLegacyDir, 0o700).catch(() => undefined))
    await writeFile(
      join(fixture.config.scanDir, 'neu.pdf'),
      textPdf(['Erfundener neuer Brief']),
    )
    await fixture.elapse()
    await vi.waitFor(
      () => expect(fixture.rows()).toMatchObject([{ ocrStatus: 'pending' }]),
      waitFor,
    )
    await fixture.fullPass()
    expect(fixture.rows()).toMatchObject([{ ocrStatus: 'pending' }])
    expect(
      ingestionStatus(fixture.db, ingestion, undefined, true),
    ).toMatchObject({
      working: false,
      legacyFolder: true,
      problems: [
        {
          kind: 'scan-folder-unreadable',
          folder: 'altbestand',
          since: seen,
        },
        { kind: 'ocr-waiting', count: 1 },
      ],
    })

    await chmod(scanLegacyDir, 0o700)
    await vi.waitFor(
      () => expect(fixture.rows()).toMatchObject([{ ocrStatus: 'complete' }]),
      waitFor,
    )
  },
)
