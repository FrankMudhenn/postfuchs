import { spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import {
  appendFile,
  chmod,
  link,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rmdir,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Readable, Writable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import Fastify from 'fastify'
import { expect, it, onTestFinished, vi } from 'vitest'
import { buildApp } from '../src/app.js'
import { receiveUpload } from '../src/documents/upload.js'
import { loadConfig } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import { documents } from '../src/db/schema.js'
import { refile } from '../src/folders/filing.js'
import { resolveArchivePath } from '../src/ingestion/archive.js'
import { OcrRefusedError, ProcessingError } from '../src/ingestion/errors.js'
import { reprocessDocument } from '../src/ingestion/index.js'
import type { PdfTools } from '../src/ingestion/tools.js'
import { tempEnvironment } from './fixtures.js'
import { folderData } from './folders-fixture.js'
import {
  handedOverScans,
  ingestionFixture,
  scanFolderEntries,
  scanFolderFiles,
  sha256,
  waitLimit,
} from './ingestion-fixtures.js'
import { brokenPdf, incompletePdf, textPdf } from './pdf-fixtures.js'
import { fakeJpeg } from './photo-fixtures.js'

const fakeText = 'Erfundene Fuchsbaugebühr 4711'
const waitFor = { interval: 10, timeout: waitLimit }
const validPdf = textPdf(['Erfundener Brief'])

function loggedIngestion() {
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

function fakeTools(overrides: Partial<PdfTools> = {}): PdfTools {
  return {
    pageCount: async () => 1,
    // The searchable copy differs from the original, so overwriting it is detectable.
    recognize: async (original, output) =>
      writeFile(
        output,
        Buffer.concat([await readFile(original), Buffer.from('\n% OCR\n')]),
      ),
    extractText: async () => fakeText,
    renderThumbnails: async (_pdf, prefix) =>
      writeFile(`${prefix}-1.jpg`, fakeJpeg(160, 240, 'Bild')),
    imagesToPdf: async () => {
      throw new Error('Hier werden keine Fotos erwartet.')
    },
    ...overrides,
  }
}

it('archives a startup PDF byte for byte, extracts searchable text and creates normalized thumbnails', async () => {
  const fixture = ingestionFixture()
  const { scanDir, archiveDir } = fixture.config
  const monthOf = (date: Date) =>
    date.toISOString().slice(0, 7).replace('-', '/')
  const monthBefore = monthOf(new Date())
  const searchablePdf = Buffer.concat([validPdf, Buffer.from('\n% OCR\n')])
  const extractText = vi.fn(async (path: string) =>
    (await readFile(path)).equals(searchablePdf)
      ? 'Erfundene Fuchsbaugebühr 4711'
      : 'Falsche Datei zur Texterkennung',
  )
  await writeFile(join(scanDir, 'eingang.pdf'), validPdf)
  fixture.start({
    tools: fakeTools({
      pageCount: async () => 2,
      extractText,
      renderThumbnails: async (_pdf, prefix) => {
        await writeFile(`${prefix}-01.jpg`, fakeJpeg(160, 240, 'Bild 1'))
        await writeFile(`${prefix}-02.jpg`, fakeJpeg(160, 240, 'Bild 2'))
      },
    }),
  })

  await vi.waitFor(
    () => expect(fixture.rows()[0]?.ocrStatus).toBe('complete'),
    waitFor,
  )
  expect(extractText).toHaveBeenCalledTimes(1)
  expect(extractText.mock.calls[0]?.[0]).toMatch(/\/durchsuchbar\.pdf$/u)
  const [document] = fixture.rows()
  expect(document).toMatchObject({
    source: 'scan',
    originalFileName: 'eingang.pdf',
    sha256: '490e3faf4fe192c0d59d0ab77c6e4dd28c7a4fbd57e20b5819ba574d0a60ebf6',
    pageCount: 2,
    processingError: null,
    analysisStatus: 'pending',
    ocrText: 'Erfundene Fuchsbaugebühr 4711',
  })
  const { originalPath, ocrPath } = document!
  // Fixed layout from the issue: <year>/<month>/<sha256>/ (UTC reception date).
  // Accept the month after the start too, in case the test crosses midnight UTC.
  const month = [monthBefore, monthOf(new Date())].find((candidate) =>
    originalPath.startsWith(`${candidate}/`),
  )
  const folder = `${month ?? monthBefore}/${sha256(validPdf)}`
  expect(originalPath).toBe(`${folder}/original.pdf`)
  const archived = join(archiveDir, originalPath)
  const archivedBytes = await readFile(archived)
  expect(archivedBytes.equals(validPdf)).toBe(true)
  expect((await stat(archived)).mode & 0o777).toBe(0o400)
  expect(ocrPath).toBe(`${folder}/durchsuchbar.pdf`)
  expect(
    (await readFile(join(archiveDir, ocrPath!))).subarray(-7).toString(),
  ).toBe('\n% OCR\n')
  expect(await readdir(join(dirname(archived), 'seiten'))).toEqual([
    'seite-001.jpg',
    'seite-002.jpg',
  ])
  expect(await scanFolderFiles(scanDir)).toEqual([])
  expect(fixture.search('ocr_text:fuchsbaugebuhr')).toEqual([1])
})

it('requires another full stability interval after a file grows between polls', async () => {
  const fixture = ingestionFixture()
  const growing = join(fixture.config.scanDir, 'waechst.pdf')
  const witness = join(fixture.config.scanDir, 'fertig.pdf')
  const content = textPdf(['Erfundene wachsende Datei'])
  // The first part already contains the EOF marker so only stability postpones archiving.
  await writeFile(growing, content)
  await writeFile(witness, validPdf)
  // The test sets the time itself, so a slow machine cannot shift the deadlines.
  let now = 0
  fixture.start({ tools: fakeTools(), stableMs: 800, clock: () => now })
  await fixture.fullPass()

  // Both files were first seen at 0 ms and are not stable yet at 700 ms.
  now = 700
  await fixture.fullPass()
  expect(fixture.rows()).toEqual([])
  await appendFile(growing, ' \n')
  await fixture.fullPass()

  // The witness is stable at 1400 ms; the growing file restarted at 700 ms.
  now = 1_400
  await fixture.fullPass()
  expect(fixture.rows()).toMatchObject([{ originalFileName: 'fertig.pdf' }])
  expect(await scanFolderFiles(fixture.config.scanDir)).toEqual(['waechst.pdf'])

  now = 1_500
  await vi.waitFor(
    () =>
      expect(fixture.rows().map((row) => row.ocrStatus)).toEqual([
        'complete',
        'complete',
      ]),
    waitFor,
  )
  expect(fixture.rows()[1]?.sha256).toBe(
    '06093ce939263db1e5b1e190f309ace310aa95ffbf3f6306fa49b36370c059a8',
  )
  expect(await scanFolderFiles(fixture.config.scanDir)).toEqual([])
})

it('deduplicates within and across folders and keeps private documents private', async () => {
  const fixture = ingestionFixture()
  const { scanDir, scanPrivateDir } = fixture.config
  await writeFile(join(scanDir, 'eins.pdf'), validPdf)
  await writeFile(join(scanDir, 'zwei.pdf'), validPdf)
  // Both copies become stable in the same pass, as after a real scan batch.
  fixture.start({ tools: fakeTools(), clock: fixture.clock })
  await fixture.elapse()
  await vi.waitFor(
    () => expect(fixture.rows()[0]?.ocrStatus).toBe('complete'),
    waitFor,
  )
  const [normal] = fixture.rows()
  expect(fixture.rows()).toHaveLength(1)
  expect(normal?.source).toBe('scan')
  expect(await scanFolderFiles(scanDir)).toEqual([])

  await writeFile(join(scanPrivateDir, 'drei.pdf'), validPdf)
  const privateOnly = textPdf(['Erfundener privater Brief'])
  await writeFile(join(scanPrivateDir, 'vier.pdf'), privateOnly)
  await fixture.elapse()
  await vi.waitFor(async () => {
    expect(await scanFolderFiles(scanPrivateDir)).toEqual([])
    expect(
      fixture
        .rows()
        .map((row) => [row.source, row.analysisStatus, row.ocrStatus]),
    ).toEqual([
      ['privat', 'skipped', 'complete'],
      ['privat', 'skipped', 'complete'],
    ])
  }, waitFor)

  await writeFile(join(scanDir, 'fuenf.pdf'), privateOnly)
  await fixture.elapse()
  await vi.waitFor(
    async () => expect(await scanFolderFiles(scanDir)).toEqual([]),
    waitFor,
  )
  expect(fixture.rows().map((row) => [row.source, row.analysisStatus])).toEqual(
    [
      ['privat', 'skipped'],
      ['privat', 'skipped'],
    ],
  )
  expect(fixture.rows()[0]?.id).toBe(normal?.id)
})

it('immediately drops the analysis filing and suggestion when the same PDF arrives as private', async () => {
  const fixture = ingestionFixture()
  const { scanDir, scanPrivateDir } = fixture.config
  const sqlite = fixture.db.$client
  const f = folderData({ db: fixture.db, sqlite })
  await writeFile(join(scanDir, 'brief.pdf'), validPdf)
  fixture.start({
    tools: fakeTools(),
    clock: fixture.clock,
    now: () => new Date('2026-11-28T10:01:30.000Z'),
  })
  await fixture.elapse()
  await vi.waitFor(
    () => expect(fixture.rows()[0]?.ocrStatus).toBe('complete'),
    waitFor,
  )

  fixture.db
    .update(documents)
    .set({
      analysisStatus: 'error',
      analysisAttempts: 1,
      analysisErrorCode: 'rate_limit',
      analysisReleasedAt: '2026-11-28T10:00:00.000Z',
      analysisSentAt: '2026-11-28T10:01:00.000Z',
      analysisNextAttemptAt: '2026-11-28T10:02:00.000Z',
      analysisRevision: 4,
    })
    .run()
  f.hand(1, f.folder('Haus'))
  f.suggest(1, f.folder('Garten'))
  refile(sqlite, f.now)
  expect(f.links()).toEqual([
    [1, 1, 'user', null, null],
    [1, 2, 'ai', 'ai', null],
  ])
  const suggestions = sqlite
    .prepare('SELECT document_id, tag_id FROM folder_suggestion')
    .raw()
  expect(suggestions.all()).toEqual([[1, 2]])

  await writeFile(join(scanPrivateDir, 'brief.pdf'), validPdf)
  await fixture.elapse()
  await vi.waitFor(
    () => expect(fixture.rows()[0]?.source).toBe('privat'),
    waitFor,
  )
  expect(fixture.rows()).toMatchObject([
    {
      id: 1,
      source: 'privat',
      analysisStatus: 'skipped',
      analysisReleasedAt: null,
      analysisNextAttemptAt: null,
      analysisRevision: 5,
      analysisSentAt: '2026-11-28T10:01:00.000Z',
    },
  ])
  expect(f.links()).toEqual([[1, 1, 'user', null, null]])
  expect(suggestions.all()).toEqual([])
})

it('keeps a scan when its stored original has the wrong hash, retries only after a pause and continues archiving', async () => {
  const { fixture, logs } = loggedIngestion()
  const { archiveDir, scanDir } = fixture.config
  const hash = sha256(validPdf)
  const originalPath = `2026/01/${hash}/original.pdf`
  const archived = join(archiveDir, originalPath)
  const wrongContent = textPdf(['Erfundenes anderes Original'])
  await mkdir(dirname(archived), { recursive: true })
  await writeFile(archived, wrongContent)
  fixture.db
    .insert(documents)
    .values({
      sha256: hash,
      source: 'scan',
      originalPath,
      originalFileName: 'erfasst.pdf',
      ocrStatus: 'complete',
    })
    .run()
  await writeFile(join(scanDir, 'erfasst.pdf'), validPdf)
  await writeFile(
    join(scanDir, 'weiter.pdf'),
    textPdf(['Erfundener weiterer Brief']),
  )
  fixture.start({ tools: fakeTools() })

  await vi.waitFor(
    () =>
      expect(fixture.rows()).toMatchObject([
        {
          ocrStatus: 'error',
          processingError:
            'Das Original im Archiv wurde verändert und wird nicht verarbeitet.',
        },
        { ocrStatus: 'complete', processingError: null },
      ]),
    waitFor,
  )
  // The scan waits in the handover folder for the next attempt.
  expect(await scanFolderEntries(scanDir)).toEqual([])
  expect(await handedOverScans(scanDir)).toEqual([validPdf])
  expect((await readFile(archived)).equals(wrongContent)).toBe(true)
  // Many polls (5 ms) have passed, but the default retry pause is a minute.
  await delay(200)
  expect(logs().match(/"code":"ARCHIVE_HASH_MISMATCH"/gu)).toHaveLength(1)
})

it('gives each missing original its own grace period even with a scan stuck in retry', async () => {
  const fixture = ingestionFixture()
  const { archiveDir, scanDir } = fixture.config
  const hash = sha256(validPdf)
  const originalPath = `2026/01/${hash}/original.pdf`
  await mkdir(dirname(join(archiveDir, originalPath)), { recursive: true })
  await writeFile(join(archiveDir, originalPath), 'Anderer Inhalt')
  await writeFile(join(scanDir, 'blockiert.pdf'), validPdf)
  await writeFile(
    join(scanDir, 'fertig.pdf'),
    textPdf(['Erfundener Begleitbrief']),
  )
  fixture.db
    .insert(documents)
    .values([
      {
        id: 1,
        sha256: 'a'.repeat(64),
        source: 'scan',
        originalPath: `2026/01/${'a'.repeat(64)}/original.pdf`,
        originalFileName: 'fehlt.pdf',
      },
      {
        id: 2,
        sha256: hash,
        source: 'scan',
        originalPath,
        originalFileName: 'blockiert.pdf',
        ocrStatus: 'complete',
      },
    ])
    .run()
  let now = 0
  fixture.start({
    tools: fakeTools(),
    missingOriginalGraceMs: 800,
    clock: () => now,
  })
  // fehlt.pdf is first found missing at 0 ms.
  await fixture.fullPass()
  now = 400
  await vi.waitFor(() => {
    expect(fixture.rows()[2]).toMatchObject({
      originalFileName: 'fertig.pdf',
      ocrStatus: 'complete',
    })
  }, waitFor)
  expect(fixture.rows()[0]).toMatchObject({
    originalFileName: 'fehlt.pdf',
    ocrStatus: 'pending',
    processingError: null,
  })
  fixture.db
    .insert(documents)
    .values({
      id: 4,
      sha256: 'b'.repeat(64),
      source: 'scan',
      originalPath: `2026/01/${'b'.repeat(64)}/original.pdf`,
      originalFileName: 'fehlt-auch.pdf',
    })
    .run()
  // fehlt-auch.pdf is first found missing at 400 ms.
  await fixture.fullPass()
  now = 900
  await fixture.fullPass()
  expect(fixture.rows()[0]).toMatchObject({
    ocrStatus: 'error',
    processingError: 'Das Original fehlt im Archiv.',
  })
  expect(fixture.rows()[3]).toMatchObject({
    originalFileName: 'fehlt-auch.pdf',
    ocrStatus: 'pending',
    processingError: null,
  })
  now = 1_200
  await vi.waitFor(() => {
    expect(fixture.rows()[3]).toMatchObject({
      ocrStatus: 'error',
      processingError: 'Das Original fehlt im Archiv.',
    })
  }, waitFor)
  expect(await scanFolderEntries(scanDir)).toEqual([])
  expect(await handedOverScans(scanDir)).toEqual([validPdf])
})

it.each([false, true])(
  'resumes a document marked as missing its original when a matching original is verified (already archived: %s)',
  async (alreadyArchived) => {
    const fixture = ingestionFixture()
    const { archiveDir, scanDir } = fixture.config
    const hash = sha256(validPdf)
    const originalPath = `2026/01/${hash}/original.pdf`
    if (alreadyArchived) {
      await mkdir(dirname(join(archiveDir, originalPath)), { recursive: true })
      await writeFile(join(archiveDir, originalPath), validPdf)
    }
    fixture.db
      .insert(documents)
      .values({
        sha256: hash,
        source: 'scan',
        originalPath,
        originalFileName: 'zurueck.pdf',
        ocrStatus: 'error',
        processingError: 'Das Original fehlt im Archiv.',
      })
      .run()
    await writeFile(join(scanDir, 'zurueck.pdf'), validPdf)
    fixture.start({ tools: fakeTools() })

    await vi.waitFor(
      () =>
        expect(fixture.rows()).toMatchObject([
          { ocrStatus: 'complete', processingError: null },
        ]),
      waitFor,
    )
    expect(
      (await readFile(join(archiveDir, originalPath))).equals(validPdf),
    ).toBe(true)
    expect(await scanFolderFiles(scanDir)).toEqual([])
  },
)

// Detection of broken and encrypted PDFs by the real tools is covered in
// pdf-tools.test.ts and ingestion.ocr.test.ts. Here the stand-in tools report
// those errors; the subject is storing them and carrying on. The non-PDF case
// is detected by the code under test itself.
it('stores tool errors and non-PDF files as error documents and continues with a valid PDF', async () => {
  const fixture = ingestionFixture()
  const { scanDir, archiveDir } = fixture.config
  const encrypted = textPdf([
    'Erfundener Brief, den das Ersatzwerkzeug als verschlüsselt meldet',
  ])
  const nonPdf = Buffer.from('Erfundener Text ohne PDF')
  const files = [
    ['1-kaputt.pdf', brokenPdf],
    ['2-passwort.pdf', encrypted],
    ['3-text.pdf', nonPdf],
    ['4-gut.pdf', validPdf],
  ] as const
  for (const [name, content] of files)
    await writeFile(join(scanDir, name), content)
  const pageCount = vi.fn(async (path: string) => {
    const content = await readFile(path)
    if (content.equals(brokenPdf)) throw new ProcessingError('BROKEN_PDF')
    if (content.equals(encrypted)) throw new ProcessingError('ENCRYPTED_PDF')
    return 1
  })
  fixture.start({ tools: fakeTools({ pageCount }) })
  await vi.waitFor(() => {
    expect(fixture.rows()).toHaveLength(4)
    expect(
      fixture
        .rows()
        .every((row) => ['error', 'complete'].includes(row.ocrStatus)),
    ).toBe(true)
  }, waitFor)
  const byName = new Map(
    fixture.rows().map((document) => [document.originalFileName, document]),
  )
  expect(byName.get('1-kaputt.pdf')).toMatchObject({
    ocrStatus: 'error',
    processingError: 'Das PDF ist beschädigt und kann nicht gelesen werden.',
  })
  expect(byName.get('2-passwort.pdf')).toMatchObject({
    ocrStatus: 'error',
    processingError:
      'Dieses PDF ist mit einem Passwort geschützt. PostFuchs kann es deshalb nicht lesen und fragt nicht nach Passwörtern. Öffne es mit „PDF öffnen“, speichere es ohne Passwort (zum Beispiel über „Drucken“ als PDF) und lade es neu hoch, bei einem privaten Brief wieder unter „Privat“. Diesen Eintrag kannst du danach löschen.',
  })
  const invalid = byName.get('3-text.pdf')!
  expect(invalid).toMatchObject({
    ocrStatus: 'error',
    processingError: 'Die Datei ist kein PDF.',
  })
  expect(invalid.originalPath).toMatch(/\/original\.bin$/u)
  expect(
    (await readFile(join(archiveDir, invalid.originalPath))).equals(nonPdf),
  ).toBe(true)
  expect(byName.get('4-gut.pdf')?.ocrStatus).toBe('complete')
  expect(pageCount).toHaveBeenCalledTimes(3)
  expect(await scanFolderFiles(scanDir)).toEqual([])
})

it.each(['protected', 'signed'] as const)(
  'keeps a %s PDF without readable text in the error state instead of reporting empty text as recognized',
  async (reason) => {
    const fixture = ingestionFixture()
    const { scanDir, archiveDir } = fixture.config
    await writeFile(join(scanDir, 'bild.pdf'), validPdf)
    // A scanned page: ocrmypdf refuses it and the PDF itself holds no text.
    const extractText = vi.fn(async () => '\f\n')
    fixture.start({
      tools: fakeTools({
        recognize: async () => {
          throw new OcrRefusedError(reason)
        },
        extractText,
      }),
      clock: fixture.clock,
    })
    await fixture.elapse()
    await vi.waitFor(
      () =>
        expect(fixture.rows()).toMatchObject([
          {
            ocrStatus: 'error',
            ocrText: null,
            ocrPath: null,
            processingError:
              'Dieses PDF ist geschützt oder digital unterschrieben und enthält keinen lesbaren Text. PostFuchs verändert es nicht. Öffne es mit „PDF öffnen“, speichere es ohne Schutz (zum Beispiel über „Drucken“ als PDF) und lade es neu hoch, bei einem privaten Brief wieder unter „Privat“. Diesen Eintrag kannst du danach löschen.',
          },
        ]),
      waitFor,
    )
    expect(extractText).toHaveBeenCalledTimes(1)
    expect(
      (
        await readFile(join(archiveDir, fixture.rows()[0]!.originalPath))
      ).equals(validPdf),
    ).toBe(true)
  },
)

it('completes recognition when a file blocks the preview cache directory', async () => {
  const { fixture, logs } = loggedIngestion()
  const { archiveDir, scanDir } = fixture.config
  await writeFile(join(archiveDir, '.vorschau'), 'Erfundene Datei')
  await writeFile(join(scanDir, 'brief.pdf'), validPdf)

  fixture.start({ tools: fakeTools(), clock: fixture.clock })
  await fixture.elapse()
  await vi.waitFor(
    () =>
      expect(fixture.rows()).toMatchObject([
        { ocrStatus: 'complete', ocrText: 'Erfundene Fuchsbaugebühr 4711' },
      ]),
    waitFor,
  )
  // A file in place of the cache folder means there is no cache to remove.
  expect(logs()).not.toContain('"code":"LARGE_PAGE_CLEANUP"')
})

it('removes a searchable copy from an earlier run when reprocessing reads a refused PDF directly', async () => {
  const fixture = ingestionFixture()
  const { scanDir, archiveDir } = fixture.config
  await writeFile(join(scanDir, 'brief.pdf'), validPdf)
  // An ocrmypdf update may refuse a PDF an earlier version accepted.
  let refuse = false
  fixture.start({
    tools: fakeTools({
      recognize: async (original, output) => {
        if (refuse) throw new OcrRefusedError('protected')
        await writeFile(output, await readFile(original))
      },
    }),
    clock: fixture.clock,
  })
  await fixture.elapse()
  await vi.waitFor(
    () => expect(fixture.rows()[0]?.ocrStatus).toBe('complete'),
    waitFor,
  )
  const [first] = fixture.rows()
  const searchable = join(
    dirname(join(archiveDir, first!.originalPath)),
    'durchsuchbar.pdf',
  )
  expect(first!.ocrPath).toMatch(/\/durchsuchbar\.pdf$/u)
  expect((await stat(searchable)).isFile()).toBe(true)
  const cached = join(archiveDir, '.vorschau', sha256(validPdf))
  await mkdir(cached, { recursive: true })
  await writeFile(
    join(cached, 'seite-001.jpg'),
    Buffer.from([0xff, 0xd8, 0xff]),
  )

  refuse = true
  expect(reprocessDocument(fixture.db, first!.id)).toBe('queued')
  await vi.waitFor(
    () =>
      expect(fixture.rows()).toMatchObject([
        { ocrStatus: 'complete', ocrPath: null, ocrText: fakeText },
      ]),
    waitFor,
  )
  await expect(stat(searchable)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(stat(cached)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('gives PDFs missing the end marker additional time and then lets the PDF tools decide', async () => {
  const fixture = ingestionFixture()
  const { scanDir } = fixture.config
  await writeFile(join(scanDir, 'abgeschnitten.pdf'), incompletePdf)
  await writeFile(join(scanDir, 'fertig.pdf'), validPdf)
  // Stands in for pdfinfo, which rejects the truncated file (see pdf-tools.test.ts).
  const pageCount = vi.fn(async (path: string) => {
    if ((await readFile(path)).equals(incompletePdf))
      throw new ProcessingError('BROKEN_PDF')
    return 1
  })
  let now = 0
  fixture.start({
    tools: fakeTools({ pageCount }),
    incompletePdfMs: 400,
    clock: () => now,
  })
  await fixture.fullPass()

  // Both files are stable at 100 ms; only the complete one is taken.
  now = 100
  await vi.waitFor(
    () => expect(fixture.rows()[0]?.ocrStatus).toBe('complete'),
    waitFor,
  )
  await fixture.fullPass()
  expect(fixture.rows()).toHaveLength(1)
  expect(await scanFolderFiles(scanDir)).toEqual(['abgeschnitten.pdf'])
  now = 400
  await vi.waitFor(
    () =>
      expect(fixture.rows()[1]).toMatchObject({
        ocrStatus: 'error',
        processingError:
          'Das PDF ist beschädigt und kann nicht gelesen werden.',
      }),
    waitFor,
  )
  expect(await scanFolderFiles(scanDir)).toEqual([])
  expect(pageCount).toHaveBeenCalledTimes(2)
})

it('recovers from an insert before the original was moved and from interrupted OCR', async () => {
  const fixture = ingestionFixture()
  const { archiveDir, scanDir } = fixture.config
  const inProgress = textPdf(['Erfundene unterbrochene Texterkennung'])
  const waitingPath = `2026/01/${sha256(validPdf)}/original.pdf`
  const inProgressPath = `2026/01/${sha256(inProgress)}/original.pdf`
  await writeFile(join(scanDir, 'wartet.pdf'), validPdf)
  await mkdir(dirname(join(archiveDir, inProgressPath)), { recursive: true })
  await writeFile(join(archiveDir, inProgressPath), inProgress)
  await mkdir(join(archiveDir, '.staging', 'ocr-alt'), { recursive: true })
  await writeFile(join(archiveDir, '.staging', 'rest.tmp'), 'Übrig')
  await writeFile(join(archiveDir, '.staging', 'ocr-alt', 'rest.pdf'), 'Übrig')

  fixture.db
    .insert(documents)
    .values([
      {
        id: 12,
        sha256: sha256(validPdf),
        source: 'scan',
        originalPath: waitingPath,
        originalFileName: 'wartet.pdf',
      },
      {
        id: 13,
        sha256: sha256(inProgress),
        source: 'scan',
        originalPath: inProgressPath,
        originalFileName: 'unterbrochen.pdf',
        ocrStatus: 'running',
      },
    ])
    .run()
  fixture.start({
    tools: fakeTools(),
    stableMs: 300,
    missingOriginalGraceMs: 900,
  })

  await vi.waitFor(() => {
    expect(fixture.rows().map((row) => [row.id, row.ocrStatus])).toEqual([
      [12, 'pending'],
      [13, 'complete'],
    ])
  }, waitFor)
  await vi.waitFor(
    () =>
      expect(fixture.rows().map((row) => [row.id, row.ocrStatus])).toEqual([
        [12, 'complete'],
        [13, 'complete'],
      ]),
    waitFor,
  )
  expect((await readFile(join(archiveDir, waitingPath))).equals(validPdf)).toBe(
    true,
  )
  expect(await readdir(join(archiveDir, '.staging'))).toEqual([])
  expect(await scanFolderFiles(scanDir)).toEqual([])
})

it('leaves symlinks, hard links, directories, empty files and upload temporary files untouched', async () => {
  const fixture = ingestionFixture()
  const { scanDir, archiveDir } = fixture.config
  const outside = join(dirname(archiveDir), 'anderer-ordner.pdf')
  await writeFile(outside, validPdf)
  await symlink(outside, join(scanDir, 'link.pdf'))
  const hardTarget = join(dirname(archiveDir), 'hart.pdf')
  await writeFile(hardTarget, textPdf(['Erfundenes Ziel eines harten Links']))
  await link(hardTarget, join(scanDir, 'hart.pdf'))
  await mkdir(join(scanDir, 'unterordner'))
  const ignored = [
    '.versteckt.pdf',
    'upload.PART',
    'upload.partial',
    'upload.tmp',
    'upload.filepart',
    'upload.crdownload',
    '~temp.pdf',
    'Thumbs.db',
    'desktop.ini',
  ]
  for (const name of ignored) await writeFile(join(scanDir, name), validPdf)
  await writeFile(join(scanDir, 'leer.pdf'), '')
  await writeFile(join(scanDir, 'fertig.pdf'), validPdf)
  fixture.start({ tools: fakeTools() })

  await vi.waitFor(
    () =>
      expect(fixture.rows()).toMatchObject([
        { ocrStatus: 'complete', originalFileName: 'fertig.pdf' },
      ]),
    waitFor,
  )
  expect(await scanFolderFiles(scanDir)).toEqual(
    [...ignored, 'hart.pdf', 'leer.pdf', 'link.pdf', 'unterordner'].sort(),
  )
  expect((await readFile(outside)).equals(validPdf)).toBe(true)
})

it.each(['symlink', 'file'])(
  'skips a scan directory replaced with a %s and logs the change once',
  async (replacement) => {
    const { fixture, logs } = loggedIngestion()
    const { scanDir, scanPrivateDir } = fixture.config
    await writeFile(join(scanPrivateDir, 'start.pdf'), validPdf)
    fixture.start({ tools: fakeTools(), clock: fixture.clock })
    await fixture.elapse()
    await vi.waitFor(() => {
      expect(fixture.rows()).toMatchObject([
        { originalFileName: 'start.pdf', ocrStatus: 'complete' },
      ])
    }, waitFor)

    const outside = join(dirname(scanDir), 'ausserhalb')
    const outsidePdf = textPdf(['Erfundener Brief aus fremdem Ordner'])
    await mkdir(outside)
    await writeFile(join(outside, 'neu.pdf'), outsidePdf)
    // Step 1: the folder disappears. Wait until a poll has reported it, so the
    // intermediate "missing" state is always observed, not just by chance.
    await rename(scanDir, join(dirname(scanDir), 'scan-alt'))
    await vi.waitFor(() => {
      expect(logs()).toContain('"code":"SCAN_DIR_CHANGED"')
    }, waitFor)
    // Step 2: something else takes its place. This is the same outage and
    // must not be reported again, however many polls see it.
    if (replacement === 'symlink') await symlink(outside, scanDir)
    else await writeFile(scanDir, 'Kein Ordner')
    // Any file readable through the new path would be stable and taken now.
    await fixture.elapse()
    await fixture.fullPass()
    expect(fixture.rows().map((row) => row.originalFileName)).toEqual([
      'start.pdf',
    ])
    expect(logs().match(/"code":"SCAN_DIR_CHANGED"/gu)).toHaveLength(1)
    // The replacement is rejected before reading: it is neither accepted as
    // a remount nor does a read of it fail (ENOTDIR, ELOOP).
    expect(logs()).not.toContain('"code":"SCAN_DIR_REMOUNTED"')
    expect(logs()).not.toMatch(/"code":"E[A-Z]+"/u)
    expect(await readdir(outside)).toEqual(['neu.pdf'])
    expect(await readFile(join(outside, 'neu.pdf'))).toEqual(outsidePdf)
  },
)

it('never reads the private folder when it is moved into the place of the scan folder', async () => {
  const { fixture, logs } = loggedIngestion()
  const { scanDir, scanPrivateDir } = fixture.config
  await writeFile(join(scanPrivateDir, 'start.pdf'), validPdf)
  fixture.start({ tools: fakeTools(), clock: fixture.clock })
  await fixture.elapse()
  await vi.waitFor(() => {
    expect(fixture.rows()).toMatchObject([
      { originalFileName: 'start.pdf', source: 'privat' },
    ])
  }, waitFor)
  // A fresh private folder, like a remounted share. It is created before the
  // swap so it cannot reuse the inode number of the replaced scan folder.
  const remounted = join(dirname(scanPrivateDir), 'privat-neu')
  await mkdir(remounted)

  const privateLetter = textPdf([
    'Erfundener privater Brief im falschen Ordner',
  ])
  // Renaming onto the empty scan folder swaps it in one step, without a gap.
  await rename(scanPrivateDir, scanDir)
  await writeFile(join(scanDir, 'privat.pdf'), privateLetter)
  await rename(remounted, scanPrivateDir)
  // The letter would be stable and taken now if the scan folder were read.
  await fixture.elapse()
  await fixture.fullPass()

  // The log does not name the folder (the private one may also have been
  // briefly missing), so the rows below are the actual proof.
  expect(logs()).toContain('"code":"SCAN_DIR_CHANGED"')
  expect(
    fixture.rows().map((row) => [row.originalFileName, row.source]),
  ).toEqual([['start.pdf', 'privat']])
  expect(await readFile(join(scanDir, 'privat.pdf'))).toEqual(privateLetter)
})

it('reports each outage of the scan folder once and again after it recovered', async () => {
  const { fixture, logs } = loggedIngestion()
  const { scanDir } = fixture.config
  const away = join(dirname(scanDir), 'scan-weg')
  const changes = () => logs().match(/"code":"SCAN_DIR_CHANGED"/gu) ?? []
  fixture.start({ tools: fakeTools() })
  await fixture.fullPass()

  // First outage, then the very same folder comes back.
  await rename(scanDir, away)
  await vi.waitFor(() => expect(changes()).toHaveLength(1), waitFor)
  await rename(away, scanDir)
  // A letter in the returned folder is archived again.
  await writeFile(join(scanDir, 'zurueck.pdf'), validPdf)
  await vi.waitFor(() => {
    expect(fixture.rows()).toMatchObject([{ originalFileName: 'zurueck.pdf' }])
  }, waitFor)

  // Second outage: reported again, exactly once.
  await rename(scanDir, away)
  await vi.waitFor(() => expect(changes()).toHaveLength(2), waitFor)
  await fixture.fullPass()
  expect(changes()).toHaveLength(2)
  expect(logs()).not.toContain('"code":"SCAN_DIR_REMOUNTED"')
})

it('keeps working after the scan folder is remounted as a new directory', async () => {
  const { fixture, logs } = loggedIngestion()
  const { scanDir } = fixture.config
  // Create both replacements while the original still exists. After the
  // first rename, mkdir could reuse the original's protected inode.
  const firstMount = join(dirname(scanDir), 'erster-mount')
  const secondMount = join(dirname(scanDir), 'zweiter-mount')
  await mkdir(firstMount)
  await mkdir(secondMount)
  const remounts = () => logs().match(/"code":"SCAN_DIR_REMOUNTED"/gu) ?? []
  const changes = () => logs().match(/"code":"SCAN_DIR_CHANGED"/gu) ?? []
  await writeFile(join(scanDir, 'vorher.pdf'), validPdf)
  fixture.start({ tools: fakeTools() })
  await vi.waitFor(() => {
    expect(fixture.rows()).toMatchObject([{ originalFileName: 'vorher.pdf' }])
  }, waitFor)

  await vi.waitFor(
    async () => expect(await scanFolderFiles(scanDir)).toEqual([]),
    waitFor,
  )
  // The new mount appears in one step (renamed onto the empty folder), so no
  // poll ever sees the folder missing. A real mount hides the old handover
  // folder; here it is removed first, as rename() only replaces an empty
  // folder. Without a waiting scan nothing creates it again meanwhile.
  await writeFile(
    join(firstMount, 'nachher.pdf'),
    textPdf(['Erfundener Brief nach dem Neu-Einhängen']),
  )
  await rmdir(join(scanDir, '.postfuchs-uebergabe'))
  await rename(firstMount, scanDir)

  await vi.waitFor(() => {
    expect(fixture.rows()).toMatchObject([
      { originalFileName: 'vorher.pdf', source: 'scan' },
      {
        originalFileName: 'nachher.pdf',
        source: 'scan',
        ocrStatus: 'complete',
      },
    ])
  }, waitFor)
  expect(await scanFolderFiles(scanDir)).toEqual([])
  expect(remounts()).toHaveLength(1)
  expect(changes()).toEqual([])

  // A remount with a gap: the folder is missing for a while, then a new one
  // appears. After that, the next outage must be reported again.
  await rename(scanDir, firstMount)
  await vi.waitFor(() => expect(changes()).toHaveLength(1), waitFor)
  await rename(secondMount, scanDir)
  await vi.waitFor(() => expect(remounts()).toHaveLength(2), waitFor)
  await rename(scanDir, secondMount)
  await vi.waitFor(() => expect(changes()).toHaveLength(2), waitFor)
})

it('retries a document after a system error and gives up after three attempts', async () => {
  const fixture = ingestionFixture()
  const { scanDir } = fixture.config
  const flaky = textPdf(['Erfundener Brief bei voller Platte'])
  const broken = textPdf(['Erfundener Brief mit dauerhaftem Systemfehler'])
  await writeFile(join(scanDir, 'voll.pdf'), flaky)
  await writeFile(join(scanDir, 'dauerhaft.pdf'), broken)
  let flakyCalls = 0
  const recognize = vi.fn(async (original: string, output: string) => {
    const content = await readFile(original)
    if (content.equals(broken) || (content.equals(flaky) && ++flakyCalls === 1))
      throw Object.assign(new Error(), { code: 'ENOSPC' })
    await writeFile(output, content)
  })
  fixture.start({ tools: fakeTools({ recognize }), retryDelayMs: 50 })

  await vi.waitFor(() => {
    const byName = new Map(
      fixture.rows().map((row) => [row.originalFileName, row]),
    )
    expect(byName.get('voll.pdf')).toMatchObject({
      ocrStatus: 'complete',
      processingError: null,
    })
    expect(byName.get('dauerhaft.pdf')).toMatchObject({
      ocrStatus: 'error',
      processingError: 'Die Texterkennung ist fehlgeschlagen.',
    })
  }, waitFor)
  expect(flakyCalls).toBe(2)
  const brokenCalls = recognize.mock.calls.length - flakyCalls
  expect(brokenCalls).toBe(3)
})

it('reports an unusable archive lock as a permissions problem', () => {
  const config = loadConfig(tempEnvironment())
  mkdirSync(join(config.archiveDir, '.postfuchs-lock.sqlite'))
  expect(() => buildApp(config)).toThrow(
    'Die Archivsperre konnte nicht angelegt werden. Bitte die Rechte im Archivordner prüfen.',
  )
})

it('archives names with hostile bytes safely and never logs file names or letter content', async () => {
  const { fixture, logs } = loggedIngestion()
  const { scanDir, archiveDir } = fixture.config
  const marker = 'NurErfundenerBriefmarker'
  const names = [
    [
      Buffer.from(`-${marker} mit Ö umlaut\n.pdf`),
      `-${marker} mit Ö umlaut.pdf`,
    ],
    [
      Buffer.concat([
        Buffer.from('roh-'),
        Buffer.from([0xff]),
        Buffer.from('.pdf'),
      ]),
      'roh-�.pdf',
    ],
    [Buffer.from(`${'x'.repeat(251)}.pdf`), `${'x'.repeat(251)}.pdf`],
    [Buffer.from('rechnung\u202Efdp.exe\u200B.pdf'), 'rechnungfdp.exe.pdf'],
  ] as const
  for (const [index, [name]] of names.entries()) {
    await writeFile(
      Buffer.concat([Buffer.from(`${scanDir}/`), name]),
      textPdf([`${marker} ${index}`]),
    )
  }
  const ocrInputs: string[] = []
  fixture.start({
    tools: fakeTools({
      extractText: async () => marker,
      pageCount: async (path) => {
        ocrInputs.push(path)
        return 1
      },
    }),
  })
  await vi.waitFor(() => {
    expect(fixture.rows()).toHaveLength(4)
    expect(fixture.rows().map((row) => row.ocrStatus)).toEqual([
      'complete',
      'complete',
      'complete',
      'complete',
    ])
  }, waitFor)
  expect(
    fixture
      .rows()
      .map((row) => row.originalFileName)
      .sort(),
  ).toEqual(names.map(([, display]) => display).sort())
  for (const document of fixture.rows()) {
    expect(document.originalPath).toMatch(
      /^\d{4}\/\d{2}\/[a-f0-9]{64}\/original\.pdf$/u,
    )
  }
  expect(ocrInputs).toHaveLength(4)
  // The tools only get a copy in the OCR workspace, never the original.
  for (const input of ocrInputs) {
    expect(input.startsWith(`${archiveDir}/.staging/ocr-`)).toBe(true)
    expect(input).toMatch(/\/ocr-[^/]+\/eingabe\.pdf$/u)
  }
  expect(await readdir(scanDir, { encoding: 'buffer' })).toEqual([
    Buffer.from('.postfuchs-uebergabe'),
  ])
  expect(await scanFolderFiles(scanDir)).toEqual([])
  expect(logs()).toContain('"state":"complete"')
  expect(logs()).not.toContain(marker)
  expect(logs()).not.toContain(scanDir)
  expect(logs()).not.toContain(archiveDir)
})

it('refuses to process an archived original whose content no longer matches its hash', async () => {
  const fixture = ingestionFixture()
  const { archiveDir } = fixture.config
  const originalPath = `2026/01/${sha256(validPdf)}/original.pdf`
  await mkdir(dirname(join(archiveDir, originalPath)), { recursive: true })
  await writeFile(
    join(archiveDir, originalPath),
    textPdf(['Erfundener nachträglich veränderter Inhalt']),
  )
  fixture.db
    .insert(documents)
    .values({
      sha256: sha256(validPdf),
      source: 'scan',
      originalPath,
      originalFileName: 'veraendert.pdf',
    })
    .run()
  const recognize = vi.fn(async () => {})
  fixture.start({ tools: fakeTools({ recognize }) })

  await vi.waitFor(
    () =>
      expect(fixture.rows()).toMatchObject([
        {
          ocrStatus: 'error',
          processingError:
            'Das Original im Archiv wurde verändert und wird nicht verarbeitet.',
          ocrText: null,
        },
      ]),
    waitFor,
  )
  expect(recognize).not.toHaveBeenCalled()
})

it('reports a missing original, and reprocessing runs again when it is restored', async () => {
  const fixture = ingestionFixture()
  const { archiveDir } = fixture.config
  const originalPath = `2026/01/${sha256(validPdf)}/original.pdf`
  const { id } = fixture.db
    .insert(documents)
    .values({
      sha256: sha256(validPdf),
      source: 'scan',
      originalPath,
      originalFileName: 'fehlt.pdf',
    })
    .returning({ id: documents.id })
    .get()
  const pageCount = vi.fn(async () => 1)
  fixture.start({ tools: fakeTools({ pageCount }) })
  await vi.waitFor(
    () =>
      expect(fixture.rows()[0]).toMatchObject({
        ocrStatus: 'error',
        processingError: 'Das Original fehlt im Archiv.',
      }),
    waitFor,
  )

  await mkdir(dirname(join(archiveDir, originalPath)), { recursive: true })
  await writeFile(join(archiveDir, originalPath), validPdf)
  expect(fixture.rows()[0]?.ocrStatus).toBe('error')
  expect(pageCount).not.toHaveBeenCalled()
  expect(reprocessDocument(fixture.db, id + 1)).toBe('not-found')
  const { id: busy } = fixture.db
    .insert(documents)
    .values({
      sha256: 'b'.repeat(64),
      source: 'scan',
      originalPath: `2026/01/${'b'.repeat(64)}/original.pdf`,
      originalFileName: 'laeuft.pdf',
      ocrStatus: 'running',
    })
    .returning({ id: documents.id })
    .get()
  expect(reprocessDocument(fixture.db, busy)).toBe('running')
  expect(fixture.rows().find((row) => row.id === busy)?.ocrStatus).toBe(
    'running',
  )
  expect(reprocessDocument(fixture.db, id)).toBe('queued')
  expect(fixture.rows()[0]).toMatchObject({
    ocrStatus: 'pending',
    processingError: null,
  })
  await vi.waitFor(
    () =>
      expect(fixture.rows()[0]).toMatchObject({
        ocrStatus: 'complete',
        processingError: null,
      }),
    waitFor,
  )
  expect(pageCount).toHaveBeenCalledOnce()
})

it('stops and awaits in-flight OCR when the app closes', async () => {
  const config = loadConfig(tempEnvironment())
  let markStarted!: () => void
  const started = new Promise<void>((resolve) => {
    markStarted = resolve
  })
  const app = buildApp(config, {
    stableMs: 10,
    pollIntervalMs: 5,
    tools: fakeTools({
      recognize: async (_original, _output, signal) => {
        markStarted()
        await new Promise<void>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), {
            once: true,
          })
        })
      },
    }),
  })
  onTestFinished(() => app.close())
  await writeFile(join(config.scanDir, 'eingang.pdf'), validPdf)
  await app.listen({ port: 0, host: '127.0.0.1' })
  await started
  await app.close()

  const { db, sqlite } = openDatabase(config.dataDir)
  try {
    expect(db.select().from(documents).all()).toMatchObject([
      { ocrStatus: 'pending', processingError: null },
    ])
    expect(await readdir(join(config.archiveDir, '.staging'))).toEqual([])
  } finally {
    sqlite.close()
  }
})

// Starts the server as a separate Node process, which takes a second or more
// and much longer on a busy machine. The limit only guards against a hanging
// process; no waiting time is checked here (#34, #51).
it(
  'holds the archive lock for the app lifetime and reports contention at startup',
  { timeout: 30_000 },
  async () => {
    const environment = tempEnvironment()
    const config = loadConfig(environment)
    const first = buildApp(config)
    onTestFinished(() => first.close())

    expect(() => buildApp(config)).toThrow(
      'Ein anderer PostFuchs-Prozess verwendet bereits dieses Archiv.',
    )
    const withoutIngestion = buildApp(config, { enabled: false })
    await withoutIngestion.close()

    const staging = join(config.archiveDir, '.staging')
    await mkdir(staging)
    await writeFile(join(staging, 'rest.tmp'), 'Übrig')
    const entry = fileURLToPath(new URL('../src/index.ts', import.meta.url))
    const errorLog = join(dirname(config.archiveDir), 'stderr.txt')
    const stderr = await open(errorLog, 'wx')
    try {
      const second = spawnSync(process.execPath, ['--import', 'tsx', entry], {
        env: { ...environment, TMPDIR: process.env.TMPDIR },
        stdio: ['ignore', 'ignore', stderr.fd],
        // spawnSync blocks this process, so the test limit could not end a
        // hanging server; this guard can. Not a checked waiting time.
        timeout: 25_000,
      })
      expect(second.error).toBeUndefined()
      expect(second.status).toBe(1)
    } finally {
      await stderr.close()
    }
    expect(await readFile(errorLog, 'utf8')).toBe(
      'Ein anderer PostFuchs-Prozess verwendet bereits dieses Archiv.\n',
    )
    expect(await readdir(staging)).toEqual(['rest.tmp'])

    // Check the modes while SQLite can still have a rollback journal open.
    const lockFiles = (await readdir(config.archiveDir)).filter((name) =>
      name.startsWith('.postfuchs-lock.sqlite'),
    )
    expect(lockFiles).toContain('.postfuchs-lock.sqlite')
    for (const file of lockFiles)
      expect((await stat(join(config.archiveDir, file))).mode & 0o777).toBe(
        0o600,
      )

    await first.close()
    const reopened = buildApp(config)
    onTestFinished(() => reopened.close())
    await reopened.ready()
    expect(await readdir(config.archiveDir)).toContain('.postfuchs-lock.sqlite')
  },
)

it('rejects absolute archive paths, relative escapes and symlink escapes', async () => {
  const { archiveDir } = loadConfig(tempEnvironment())
  await symlink(dirname(archiveDir), join(archiveDir, 'alias'))
  for (const path of [
    '..',
    '../ausserhalb.pdf',
    '2026/../../ausserhalb.pdf',
    '/ausserhalb.pdf',
    'alias/ausserhalb.pdf',
    '.',
    '.postfuchs-lock.sqlite',
    '.postfuchs-lock.sqlite-journal',
    '.postfuchs-lock.sqlite-wal',
    '.postfuchs-lock.sqlite-shm',
  ]) {
    await expect(resolveArchivePath(archiveDir, path)).rejects.toMatchObject({
      code: 'ARCHIVE_PATH_INVALID',
    })
  }
  await expect(
    resolveArchivePath(archiveDir, '2026/11/original.pdf'),
  ).resolves.toBe(join(archiveDir, '2026', '11', 'original.pdf'))
})

it('takes new scans out of the scan folder and archives them while a long OCR run is in progress', async () => {
  const fixture = ingestionFixture()
  const { scanDir, archiveDir } = fixture.config
  const slow = textPdf(['Erfundener Brief mit langer Texterkennung'])
  const meanwhile = textPdf(['Erfundener Brief während der Texterkennung'])
  await writeFile(join(scanDir, 'lang.pdf'), slow)
  let markStarted!: () => void
  const started = new Promise<void>((resolve) => {
    markStarted = resolve
  })
  let release!: () => void
  const released = new Promise<void>((resolve) => {
    release = resolve
  })
  onTestFinished(release)
  fixture.start({
    tools: fakeTools({
      recognize: async (input, output, signal) => {
        const content = await readFile(input)
        if (content.equals(slow)) {
          markStarted()
          await Promise.race([
            released,
            new Promise((_resolve, reject) =>
              signal.addEventListener('abort', () => reject(signal.reason), {
                once: true,
              }),
            ),
          ])
        }
        await writeFile(output, content)
      },
    }),
  })
  await started

  await writeFile(join(scanDir, 'neu.pdf'), meanwhile)
  await vi.waitFor(async () => {
    expect(
      fixture.rows().map((row) => [row.originalFileName, row.ocrStatus]),
    ).toEqual([
      ['lang.pdf', 'running'],
      ['neu.pdf', 'pending'],
    ])
    expect(await scanFolderFiles(scanDir)).toEqual([])
  }, waitFor)
  expect(
    await readFile(join(archiveDir, fixture.rows()[1]!.originalPath)),
  ).toEqual(meanwhile)

  release()
  await vi.waitFor(
    () =>
      expect(fixture.rows().map((row) => row.ocrStatus)).toEqual([
        'complete',
        'complete',
      ]),
    waitFor,
  )
})

it.each([
  ['fails', 'error'],
  ['times out', 'error'],
  ['is stopped', 'pending'],
] as const)(
  'leaves the archived original byte for byte unchanged when the OCR tool writes to its input and then %s',
  async (outcome, status) => {
    const fixture = ingestionFixture()
    const { scanDir, archiveDir } = fixture.config
    await writeFile(join(scanDir, 'eingang.pdf'), validPdf)
    let markWritten!: () => void
    const written = new Promise<void>((resolve) => {
      markWritten = resolve
    })
    const ingestion = fixture.start({
      tools: fakeTools({
        // Worst case for a misbehaving tool: it makes its input writable
        // and overwrites it before it gives up.
        recognize: async (input, _output, signal) => {
          await chmod(input, 0o600)
          await writeFile(input, 'Von der Texterkennung überschrieben')
          markWritten()
          if (outcome === 'fails') throw new ProcessingError('OCR_FAILED')
          if (outcome === 'times out') throw new ProcessingError('TOOL_TIMEOUT')
          await new Promise((_resolve, reject) =>
            signal.addEventListener('abort', () => reject(signal.reason), {
              once: true,
            }),
          )
        },
      }),
    })
    await written
    if (outcome === 'is stopped') await ingestion.stop()
    await vi.waitFor(
      () => expect(fixture.rows()[0]?.ocrStatus).toBe(status),
      waitFor,
    )

    const original = join(archiveDir, fixture.rows()[0]!.originalPath)
    const bytes = await readFile(original)
    expect(bytes.equals(validPdf)).toBe(true)
    expect(sha256(bytes)).toBe(
      '490e3faf4fe192c0d59d0ab77c6e4dd28c7a4fbd57e20b5819ba574d0a60ebf6',
    )
    expect((await stat(original)).mode & 0o777).toBe(0o400)
    await vi.waitFor(
      async () =>
        expect(await readdir(join(archiveDir, '.staging'))).toEqual([]),
      waitFor,
    )
  },
)

it('archives scans left in the handover folder by an earlier run, keeps their name and treats them as private unless recorded otherwise', async () => {
  const fixture = ingestionFixture()
  const { scanDir } = fixture.config
  const handover = join(scanDir, '.postfuchs-uebergabe')
  await mkdir(handover, { mode: 0o700 })
  const privateLetter = textPdf(['Erfundener privater Brief vor dem Absturz'])
  const withoutInfo = textPdf(['Erfundener Brief ohne Begleitdatei'])
  const items = {
    privat: 'd3b07384-d9a7-4e6b-8a3f-0c1e2f3a4b5c',
    ohneInfo: '1f2e3d4c-5b6a-4978-8695-a4b3c2d1e0f9',
    ohneDatei: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
  }
  for (const item of Object.values(items))
    await mkdir(join(handover, item), { mode: 0o700 })
  await writeFile(join(handover, items.privat, 'datei'), privateLetter)
  // Recorded by the scan folder's own handover, but marked "privat".
  await writeFile(
    join(handover, items.privat, 'info.json'),
    JSON.stringify({
      source: 'privat',
      name: Buffer.from('übrig.pdf').toString('hex'),
    }),
  )
  await writeFile(join(handover, items.ohneInfo, 'datei'), withoutInfo)
  await writeFile(
    join(handover, items.ohneDatei, 'info.json'),
    JSON.stringify({ source: 'scan', name: '61' }),
  )
  fixture.start({ tools: fakeTools() })

  await vi.waitFor(async () => {
    expect(
      fixture
        .rows()
        .map((row) => [
          row.sha256,
          row.originalFileName,
          row.source,
          row.analysisStatus,
          row.ocrStatus,
        ])
        .sort(),
    ).toEqual(
      [
        [sha256(privateLetter), 'übrig.pdf', 'privat', 'skipped', 'complete'],
        // Without a readable record of its source, it counts as private.
        [sha256(withoutInfo), 'unbekannt', 'privat', 'skipped', 'complete'],
      ].sort(),
    )
    expect(await scanFolderFiles(scanDir)).toEqual([])
  }, waitFor)
})

it('does not use a handover folder that was replaced by a link and leaves new scans in the scan folder', async () => {
  const { fixture, logs } = loggedIngestion()
  const { scanDir } = fixture.config
  await writeFile(join(scanDir, 'vorher.pdf'), validPdf)
  fixture.start({ tools: fakeTools(), clock: fixture.clock })
  await fixture.elapse()
  await vi.waitFor(async () => {
    expect(fixture.rows()).toMatchObject([{ originalFileName: 'vorher.pdf' }])
    expect(await scanFolderFiles(scanDir)).toEqual([])
  }, waitFor)

  // A folder of the same user with the right mode, so only the link matters.
  const elsewhere = join(dirname(scanDir), 'anderswo')
  await mkdir(elsewhere, { mode: 0o700 })
  const handover = join(scanDir, '.postfuchs-uebergabe')
  await rename(handover, join(dirname(scanDir), 'uebergabe-alt'))
  await symlink(elsewhere, handover)
  const later = textPdf(['Erfundener Brief nach dem Austausch'])
  await writeFile(join(scanDir, 'nachher.pdf'), later)

  // The new scan is stable and a whole pass has tried to take it.
  await fixture.elapse()
  await fixture.fullPass()
  expect(logs()).toContain('"code":"HANDOVER_DIR_INVALID"')
  expect(fixture.rows()).toHaveLength(1)
  expect((await readdir(scanDir)).sort()).toEqual([
    '.postfuchs-uebergabe',
    'nachher.pdf',
  ])
  expect(await readFile(join(scanDir, 'nachher.pdf'))).toEqual(later)
  expect(await readdir(elsewhere)).toEqual([])
  expect(logs().match(/"code":"HANDOVER_DIR_INVALID"/gu)).toHaveLength(1)
})

it.each(['belongs to another user', 'is open to other users'])(
  'does not use a handover folder that %s',
  async (problem) => {
    const { fixture, logs } = loggedIngestion()
    const { scanDir } = fixture.config
    await writeFile(join(scanDir, 'vorher.pdf'), validPdf)
    fixture.start({ tools: fakeTools(), clock: fixture.clock })
    await fixture.elapse()
    await vi.waitFor(async () => {
      expect(fixture.rows()).toMatchObject([{ originalFileName: 'vorher.pdf' }])
      expect(await scanFolderFiles(scanDir)).toEqual([])
    }, waitFor)

    const handover = join(scanDir, '.postfuchs-uebergabe')
    if (problem === 'is open to other users') {
      await chmod(handover, 0o755)
    } else {
      // Tests cannot change a folder's owner; PostFuchs running under another
      // user ID sees the same: the folder is not its own.
      const uid = process.getuid!()
      const spy = vi.spyOn(process, 'getuid').mockReturnValue(uid + 1)
      onTestFinished(() => spy.mockRestore())
    }
    const later = textPdf(['Erfundener Brief nach der Änderung'])
    await writeFile(join(scanDir, 'nachher.pdf'), later)

    // The new scan is stable and a whole pass has tried to take it.
    await fixture.elapse()
    await fixture.fullPass()
    expect(logs()).toContain('"code":"HANDOVER_DIR_INVALID"')
    expect(fixture.rows()).toHaveLength(1)
    expect(await scanFolderEntries(scanDir)).toEqual(['nachher.pdf'])
    expect(await readFile(join(scanDir, 'nachher.pdf'))).toEqual(later)
    expect(logs().match(/"code":"HANDOVER_DIR_INVALID"/gu)).toHaveLength(1)
  },
)

it('treats anything else in the handover folder like a fresh scan: it waits, follows no links and leaves stray entries alone', async () => {
  const { fixture, logs } = loggedIngestion()
  const { scanDir } = fixture.config
  const handover = join(scanDir, '.postfuchs-uebergabe')
  await mkdir(handover, { mode: 0o700 })
  const outside = join(dirname(scanDir), 'ausserhalb.pdf')
  const outsidePdf = textPdf(['Erfundener Brief außerhalb'])
  await writeFile(outside, outsidePdf)
  const linked = join(handover, '6c1f0a2e-3b4d-4e5f-8a9b-0c1d2e3f4a5b')
  await mkdir(linked, { mode: 0o700 })
  await symlink(outside, join(linked, 'datei'))
  await writeFile(join(handover, 'fremd.pdf'), validPdf)
  fixture.start({ tools: fakeTools(), clock: fixture.clock })
  await fixture.fullPass()
  expect(logs()).toContain('"code":"HANDOVER_ITEM_INVALID"')

  const dropped = join(handover, '7d2e1b3f-4c5e-4f6a-9b0c-1d2e3f4a5b6c')
  const droppedPdf = textPdf([
    'Erfundener Brief, der im Übergabebereich auftaucht',
  ])
  await mkdir(dropped, { mode: 0o700 })
  await writeFile(join(dropped, 'datei'), droppedPdf)
  // Seen, but the test clock has not moved: not yet a checked scan.
  await fixture.fullPass()
  expect(fixture.rows()).toEqual([])
  await fixture.elapse()
  await vi.waitFor(
    () =>
      expect(fixture.rows()).toMatchObject([
        {
          sha256: sha256(droppedPdf),
          originalFileName: 'unbekannt',
          ocrStatus: 'complete',
        },
      ]),
    waitFor,
  )
  expect(fixture.rows()).toHaveLength(1)
  expect((await readdir(handover)).sort()).toEqual([
    '6c1f0a2e-3b4d-4e5f-8a9b-0c1d2e3f4a5b',
    'fremd.pdf',
  ])
  expect(await readFile(join(handover, 'fremd.pdf'))).toEqual(validPdf)
  expect(await readFile(outside)).toEqual(outsidePdf)
  expect(logs().match(/"code":"HANDOVER_ITEM_INVALID"/gu)).toHaveLength(1)
})

it('creates the handover folder again after it was removed', async () => {
  const fixture = ingestionFixture()
  const { scanDir } = fixture.config
  await writeFile(join(scanDir, 'vorher.pdf'), validPdf)
  fixture.start({ tools: fakeTools() })
  await vi.waitFor(async () => {
    expect(fixture.rows()).toMatchObject([{ originalFileName: 'vorher.pdf' }])
    expect(await scanFolderFiles(scanDir)).toEqual([])
  }, waitFor)

  await rmdir(join(scanDir, '.postfuchs-uebergabe'))
  await writeFile(
    join(scanDir, 'nachher.pdf'),
    textPdf(['Erfundener Brief nach dem Entfernen']),
  )
  await vi.waitFor(async () => {
    expect(fixture.rows()).toMatchObject([
      { originalFileName: 'vorher.pdf' },
      { originalFileName: 'nachher.pdf', ocrStatus: 'complete' },
    ])
    expect(await scanFolderFiles(scanDir)).toEqual([])
  }, waitFor)
})

it('lets an empty file in the handover folder wait without read errors and archives it once it has content', async () => {
  const { fixture, logs } = loggedIngestion()
  const { scanDir } = fixture.config
  const item = join(
    scanDir,
    '.postfuchs-uebergabe',
    '8e3f2c4a-5d6f-4a7b-8c9d-0e1f2a3b4c5d',
  )
  await mkdir(item, { recursive: true, mode: 0o700 })
  await writeFile(join(item, 'datei'), '')
  await writeFile(
    join(item, 'info.json'),
    JSON.stringify({
      source: 'scan',
      name: Buffer.from('leer.pdf').toString('hex'),
    }),
  )
  let now = 0
  fixture.start({ tools: fakeTools(), retryDelayMs: 5, clock: () => now })
  // Twenty whole passes with the empty file, each after the retry delay and
  // the stability interval have passed.
  for (let pass = 0; pass < 20; pass++) {
    now += 100
    await fixture.fullPass()
  }
  expect(fixture.rows()).toEqual([])
  // One notice for the empty file, not a failed read (and a leaked file
  // handle) on every attempt.
  expect(logs().match(/"level":40/gu)).toHaveLength(1)
  expect(logs()).toContain('"code":"HANDOVER_ITEM_INVALID"')

  const content = textPdf(['Erfundener Brief nach dem Neustart des Uploads'])
  await writeFile(join(item, 'datei'), content)
  await fixture.fullPass()
  now += 100
  await vi.waitFor(
    () =>
      expect(fixture.rows()).toMatchObject([
        {
          sha256: sha256(content),
          originalFileName: 'leer.pdf',
          source: 'scan',
          ocrStatus: 'complete',
        },
      ]),
    waitFor,
  )
})

it('keeps a scan handed over from the private folder private even if its record says otherwise', async () => {
  const fixture = ingestionFixture()
  const { scanPrivateDir } = fixture.config
  const item = join(
    scanPrivateDir,
    '.postfuchs-uebergabe',
    '9f4a3d5b-6e7f-4b8c-9d0e-1f2a3b4c5d6e',
  )
  await mkdir(item, { recursive: true, mode: 0o700 })
  const letter = textPdf(['Erfundener privater Brief mit falscher Angabe'])
  await writeFile(join(item, 'datei'), letter)
  await writeFile(
    join(item, 'info.json'),
    JSON.stringify({
      source: 'scan',
      name: Buffer.from('privat.pdf').toString('hex'),
    }),
  )
  fixture.start({ tools: fakeTools() })

  await vi.waitFor(async () => {
    expect(fixture.rows()).toMatchObject([
      {
        sha256: sha256(letter),
        originalFileName: 'privat.pdf',
        source: 'privat',
        analysisStatus: 'skipped',
        ocrStatus: 'complete',
      },
    ])
    expect(await scanFolderFiles(scanPrivateDir)).toEqual([])
  }, waitFor)
})

it('never follows an entry in the handover folder that is a link to another folder', async () => {
  const { fixture, logs } = loggedIngestion()
  const { scanDir } = fixture.config
  const handover = join(scanDir, '.postfuchs-uebergabe')
  await mkdir(handover, { mode: 0o700 })
  const outside = join(dirname(scanDir), 'fremder-ordner')
  await mkdir(outside, { mode: 0o700 })
  const outsidePdf = textPdf(['Erfundener Brief in einem fremden Ordner'])
  const outsideInfo = JSON.stringify({
    source: 'scan',
    name: Buffer.from('fremd.pdf').toString('hex'),
  })
  await writeFile(join(outside, 'datei'), outsidePdf)
  await writeFile(join(outside, 'info.json'), outsideInfo)
  await symlink(outside, join(handover, 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d'))
  await writeFile(join(scanDir, 'echt.pdf'), validPdf)
  fixture.start({ tools: fakeTools(), clock: fixture.clock })
  await fixture.elapse()

  await vi.waitFor(() => {
    expect(fixture.rows()).toMatchObject([
      { originalFileName: 'echt.pdf', ocrStatus: 'complete' },
    ])
    expect(logs()).toContain('"code":"HANDOVER_ITEM_INVALID"')
  }, waitFor)
  // Long after anything in the handover folder would have become stable.
  await fixture.elapse()
  await fixture.fullPass()
  expect(fixture.rows()).toHaveLength(1)
  expect((await readdir(outside)).sort()).toEqual(['datei', 'info.json'])
  expect(await readFile(join(outside, 'datei'))).toEqual(outsidePdf)
  expect(await readFile(join(outside, 'info.json'), 'utf8')).toBe(outsideInfo)
  expect(logs().match(/"code":"HANDOVER_ITEM_INVALID"/gu)).toHaveLength(1)
})

it('reports once when a known handover folder disappears, then creates a new one', async () => {
  const { fixture, logs } = loggedIngestion()
  const { scanDir } = fixture.config
  await writeFile(join(scanDir, 'vorher.pdf'), validPdf)
  fixture.start({ tools: fakeTools() })
  await vi.waitFor(async () => {
    expect(fixture.rows()).toMatchObject([{ originalFileName: 'vorher.pdf' }])
    expect(await scanFolderFiles(scanDir)).toEqual([])
  }, waitFor)

  // Renamed within the scan folder, as an account without a sticky bit may.
  await rename(
    join(scanDir, '.postfuchs-uebergabe'),
    join(scanDir, '.umbenannt'),
  )
  await writeFile(
    join(scanDir, 'nachher.pdf'),
    textPdf(['Erfundener Brief nach dem Umbenennen']),
  )
  await vi.waitFor(async () => {
    expect(fixture.rows()).toMatchObject([
      { originalFileName: 'vorher.pdf' },
      { originalFileName: 'nachher.pdf', ocrStatus: 'complete' },
    ])
    expect(await scanFolderEntries(scanDir)).toEqual(['.umbenannt'])
  }, waitFor)
  expect(logs().match(/"code":"HANDOVER_DIR_MISSING"/gu)).toHaveLength(1)
})

it('takes uploads from the web page through the handover folder, private ones as private, and waits for a crashed upload to be cleaned up', async () => {
  const fixture = ingestionFixture()
  const { scanDir, scanPrivateDir } = fixture.config
  // A crash right after the final name was linked: two links to one file.
  const crashed = textPdf(['Erfundener Brief eines abgebrochenen Uploads'])
  const leftover = join(scanDir, '.postfuchs-upload-0123456789abcdef.part')
  await writeFile(leftover, crashed)
  await link(leftover, join(scanDir, 'Abgebrochen-0123abcd.pdf'))
  fixture.start({ tools: fakeTools(), clock: fixture.clock })

  const letter = textPdf(['Erfundener hochgeladener Brief'])
  const privateLetter = textPdf(['Erfundener privat hochgeladener Brief'])
  await receiveUpload(
    Readable.from([privateLetter]),
    scanPrivateDir,
    'Arzt.pdf',
    1_000_000,
    [scanDir],
  )
  await fixture.elapse()
  await vi.waitFor(async () => {
    expect(fixture.rows()).toMatchObject([
      {
        sha256: sha256(privateLetter),
        originalFileName: expect.stringMatching(/^Arzt-[0-9a-f]{8}\.pdf$/u),
        source: 'privat',
        analysisStatus: 'skipped',
        ocrStatus: 'complete',
      },
    ])
    expect(await scanFolderFiles(scanPrivateDir)).toEqual([])
  }, waitFor)
  // The file with a second link was left alone the whole time, so nothing
  // was handed over from the scan folder yet.
  expect((await readdir(scanDir)).sort()).toEqual([
    '.postfuchs-upload-0123456789abcdef.part',
    'Abgebrochen-0123abcd.pdf',
  ])

  // The next upload removes the leftover, so the crashed one comes in too.
  await receiveUpload(
    Readable.from([letter]),
    scanDir,
    'Rechnung.pdf',
    1_000_000,
    [scanPrivateDir],
  )
  await fixture.elapse()
  await vi.waitFor(async () => {
    expect(fixture.rows()).toHaveLength(3)
    expect(await scanFolderFiles(scanDir)).toEqual([])
    expect(
      fixture
        .rows()
        .slice(1)
        .map(({ sha256, originalFileName, source, ocrStatus }) => ({
          sha256,
          originalFileName,
          source,
          ocrStatus,
        }))
        .sort((a, b) => a.originalFileName.localeCompare(b.originalFileName)),
    ).toEqual([
      {
        sha256: sha256(crashed),
        originalFileName: 'Abgebrochen-0123abcd.pdf',
        source: 'scan',
        ocrStatus: 'complete',
      },
      {
        sha256: sha256(letter),
        originalFileName: expect.stringMatching(/^Rechnung-[0-9a-f]{8}\.pdf$/u),
        source: 'scan',
        ocrStatus: 'complete',
      },
    ])
  }, waitFor)
})

it('does not report a missing handover folder when the scan folder was remounted', async () => {
  const { fixture, logs } = loggedIngestion()
  const { scanDir } = fixture.config
  await writeFile(join(scanDir, 'vorher.pdf'), validPdf)
  fixture.start({ tools: fakeTools(), clock: fixture.clock })
  await fixture.elapse()
  await vi.waitFor(async () => {
    expect(fixture.rows()).toMatchObject([{ originalFileName: 'vorher.pdf' }])
    expect(await scanFolderFiles(scanDir)).toEqual([])
  }, waitFor)

  // The new mount is a new, empty folder without a handover folder.
  await rename(scanDir, join(dirname(scanDir), 'alter-mount'))
  await mkdir(scanDir)
  await writeFile(
    join(scanDir, 'nachher.pdf'),
    textPdf(['Erfundener Brief auf dem neuen Mount']),
  )
  await fixture.elapse()
  await vi.waitFor(async () => {
    expect(fixture.rows()).toMatchObject([
      { originalFileName: 'vorher.pdf' },
      { originalFileName: 'nachher.pdf', ocrStatus: 'complete' },
    ])
    expect(await scanFolderFiles(scanDir)).toEqual([])
  }, waitFor)
  expect(logs()).toContain('"code":"SCAN_DIR_REMOUNTED"')
  expect(logs()).not.toContain('"code":"HANDOVER_DIR_MISSING"')
})

it('reports an entry in the handover folder again when it turns invalid after being valid', async () => {
  const { fixture, logs } = loggedIngestion()
  const { scanDir } = fixture.config
  const item = join(
    scanDir,
    '.postfuchs-uebergabe',
    '5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d',
  )
  await mkdir(item, { recursive: true, mode: 0o700 })
  const file = join(item, 'datei')
  await writeFile(file, '')
  const reports = () => logs().match(/"code":"HANDOVER_ITEM_INVALID"/gu) ?? []
  // The test clock stands still, so the file never becomes stable here.
  fixture.start({ tools: fakeTools(), clock: () => 0 })
  await fixture.fullPass()
  expect(reports()).toHaveLength(1)

  // Content arrives, then the file is emptied again.
  await writeFile(file, validPdf)
  await fixture.fullPass()
  expect(reports()).toHaveLength(1)
  await writeFile(file, '')
  await fixture.fullPass()
  expect(reports()).toHaveLength(2)
  expect(fixture.rows()).toEqual([])
})

it('takes a handed-over scan whose record cannot be read as private', async () => {
  const fixture = ingestionFixture()
  const { scanDir } = fixture.config
  const item = join(
    scanDir,
    '.postfuchs-uebergabe',
    '6b7c8d9e-0f1a-4b2c-9d3e-4f5a6b7c8d9e',
  )
  // A folder in place of the record file cannot be read as one.
  await mkdir(join(item, 'info.json'), { recursive: true, mode: 0o700 })
  const letter = textPdf(['Erfundener Brief mit unlesbarer Begleitdatei'])
  await writeFile(join(item, 'datei'), letter)
  fixture.start({ tools: fakeTools(), clock: fixture.clock })
  await fixture.elapse()
  await vi.waitFor(
    () =>
      expect(fixture.rows()).toMatchObject([
        {
          sha256: sha256(letter),
          originalFileName: 'unbekannt',
          source: 'privat',
          analysisStatus: 'skipped',
          ocrStatus: 'complete',
        },
      ]),
    waitFor,
  )
  // The scan is gone from there; the foreign folder is left alone.
  expect(await readdir(item)).toEqual(['info.json'])
})

it('holds text recognition of new scans back while the private folder cannot be read', async () => {
  const fixture = ingestionFixture()
  const { scanDir, scanPrivateDir } = fixture.config
  fixture.start({ tools: fakeTools(), clock: fixture.clock })
  await fixture.fullPass()

  // The private folder is away (e.g. a share that dropped), and the same
  // letter lies in both folders.
  const away = join(dirname(scanPrivateDir), 'privat-weg')
  await rename(scanPrivateDir, away)
  const letter = textPdf(['Erfundener Brief, der auch privat abgelegt wurde'])
  await writeFile(join(scanDir, 'brief.pdf'), letter)
  await writeFile(join(away, 'brief.pdf'), letter)
  await fixture.elapse()
  await vi.waitFor(
    () =>
      expect(fixture.rows()).toMatchObject([
        { source: 'scan', ocrStatus: 'pending' },
      ]),
    waitFor,
  )
  await fixture.fullPass()
  expect(fixture.rows()).toMatchObject([
    { source: 'scan', ocrStatus: 'pending' },
  ])

  // Once the folder is back, its copy makes the letter private first.
  await rename(away, scanPrivateDir)
  await fixture.elapse()
  await vi.waitFor(
    () =>
      expect(fixture.rows()).toMatchObject([
        { source: 'privat', analysisStatus: 'skipped', ocrStatus: 'complete' },
      ]),
    waitFor,
  )
  expect(fixture.rows()).toHaveLength(1)
})

it('takes back a click and raises the analysis revision when the same PDF arrives as private (#293)', async () => {
  const fixture = ingestionFixture()
  const { scanDir, scanPrivateDir } = fixture.config
  await writeFile(join(scanDir, 'brief.pdf'), validPdf)
  fixture.start({ tools: fakeTools(), clock: fixture.clock })
  await fixture.elapse()
  await vi.waitFor(
    () => expect(fixture.rows()[0]?.ocrStatus).toBe('complete'),
    waitFor,
  )
  fixture.db
    .update(documents)
    .set({ analysisReleasedAt: '2026-01-02T10:00:00.000Z' })
    .run()

  await writeFile(join(scanPrivateDir, 'brief.pdf'), validPdf)
  await fixture.elapse()
  await vi.waitFor(() => {
    expect(fixture.rows()).toMatchObject([
      {
        id: 1,
        source: 'privat',
        analysisReleasedAt: null,
        analysisRevision: 1,
      },
    ])
  }, waitFor)
})

it('raises the analysis revision when the same scan brings back the missing original of a failed letter (#293)', async () => {
  const fixture = ingestionFixture()
  const hash = sha256(validPdf)
  fixture.db
    .insert(documents)
    .values({
      sha256: hash,
      source: 'scan',
      originalPath: `2026/01/${hash}/original.pdf`,
      originalFileName: 'brief.pdf',
      ocrStatus: 'error',
      processingError: new ProcessingError('ORIGINAL_MISSING').message,
    })
    .run()
  await writeFile(join(fixture.config.scanDir, 'brief.pdf'), validPdf)
  fixture.start({ tools: fakeTools(), clock: fixture.clock })
  await fixture.elapse()
  await vi.waitFor(
    () =>
      expect(fixture.rows()).toMatchObject([
        { id: 1, ocrStatus: 'complete', analysisRevision: 1 },
      ]),
    waitFor,
  )
})
