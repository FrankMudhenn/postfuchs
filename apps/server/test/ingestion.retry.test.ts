import { createHash } from 'node:crypto'
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import Fastify from 'fastify'
import { expect, it, onTestFinished, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { loadConfig } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import { documents } from '../src/db/schema.js'
import { reprocessDocument } from '../src/ingestion/index.js'
import { Scanner } from '../src/ingestion/scanner.js'
import { ingestionStatus } from '../src/ingestion/status.js'
import { tempEnvironment } from './fixtures.js'
import { ingestionFixture, waitLimit } from './ingestion-fixtures.js'
import { textPdf } from './pdf-fixtures.js'
import { fakeJpeg, fakePng } from './photo-fixtures.js'

// Issue #42: a helper program that fails for a passing reason (full disk,
// low memory, killed) is tried again after a minute, at most three times in
// all; a failure caused by the document is final at once.
//
// The helper programs are dependencies and are replaced by small stand-in
// scripts on PATH; the code under test (the real tool invocation, its error
// handling and the retry plan of the ingestion) runs unchanged. All waiting
// periods use the test clock from #23, so no test waits a real minute.

const waitFor = { interval: 10, timeout: waitLimit }
const retryFailed = 'Die Texterkennung ist fehlgeschlagen.'
const interruptedMessage =
  'Ein Hilfsprogramm der Texterkennung wurde von außen abgebrochen, zum Beispiel weil der Arbeitsspeicher knapp war.'
const brokenMessage = 'Das PDF ist beschädigt und kann nicht gelesen werden.'

type Helper = 'pdfinfo' | 'ocrmypdf' | 'pdftotext' | 'pdftoppm' | 'python3'

/**
 * Stand-ins for the helper programs. Each counts its calls in a file and then
 * runs its `failure` script (if any) before doing its regular work, so a
 * failure can depend on the call number in `$n`.
 */
async function fakeHelpers(failures: Partial<Record<Helper, string>> = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'postfuchs-helpers-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const work: Record<Helper, string> = {
    pdfinfo: "printf 'Pages:          1\\n'",
    // The last two arguments are input and output.
    ocrmypdf: 'for a; do input=$output; output=$a; done; cp "$input" "$output"',
    pdftotext: "printf '%s' 'Erfundener Brieftext 4242'",
    pdftoppm:
      'for last; do :; done; printf \'\\377\\330\\377Bild\\377\\331\' > "$last-1.jpg"',
    // python3 -I -c <script> <output> …: writes the PDF, prints its report.
    python3: `printf '%s' '%PDF-1.4 aus Fotos' > "$4"; printf '{"small": 0, "blurry": 0}'`,
  }
  for (const [name, script] of Object.entries(work)) {
    const counter = join(directory, `${name}.calls`)
    await writeFile(
      join(directory, name),
      [
        '#!/bin/sh',
        `n=$(($(cat '${counter}' 2>/dev/null || echo 0) + 1))`,
        `echo "$n" > '${counter}'`,
        failures[name as Helper] ?? '',
        script,
        '',
      ].join('\n'),
      { mode: 0o700 },
    )
  }
  const path = process.env.PATH
  process.env.PATH = `${directory}:${path ?? ''}`
  onTestFinished(() => {
    process.env.PATH = path
  })
  return {
    calls: async (name: Helper) =>
      Number(
        await readFile(join(directory, `${name}.calls`), 'utf8').catch(
          () => '0',
        ),
      ),
  }
}

/** Starts the ingestion on a test clock and waits for the first attempt. */
async function firstAttempt(content: Buffer, name: string) {
  const fixture = ingestionFixture()
  let now = 0
  const ingestion = fixture.start({ clock: () => now })
  await writeFile(join(fixture.config.scanDir, name), content)
  await fixture.fullPass()
  // The scan is stable now and gets its first attempt at 1 000 ms.
  now = 1_000
  return {
    fixture,
    status: () => ingestionStatus(fixture.db, ingestion),
    setClock: (value: number) => {
      now = value
    },
  }
}

it('tries pdftoppm again a minute after a full disk and keeps the letter as waiting, not failed', async () => {
  // pdftoppm (Poppler) ends with code 2 when it cannot open a page image file.
  const { calls } = await fakeHelpers({
    pdftoppm:
      'if [ "$n" -le 2 ]; then echo "Couldn\'t write file: No space left on device" >&2; exit 2; fi',
  })
  const { fixture, status, setClock } = await firstAttempt(
    textPdf(['Erfundener Brief bei voller Platte']),
    'voll.pdf',
  )

  // How far the letter got, for the message of a failed wait: a passing
  // failure of an earlier step moves the next attempt a minute ahead on the
  // test clock, and the wait would end without a hint.
  const progress = async () => {
    const helpers = ['pdfinfo', 'ocrmypdf', 'pdftotext', 'pdftoppm'] as const
    const row = fixture.rows()[0]
    return JSON.stringify({
      calls: Object.fromEntries(
        await Promise.all(
          helpers.map(async (name) => [name, await calls(name)] as const),
        ),
      ),
      letter: row && {
        ocrStatus: row.ocrStatus,
        processingError: row.processingError,
      },
      problems: status().problems.map(({ kind, count }) => ({ kind, count })),
    })
  }

  const waitForAttempt = async (attempt: number) =>
    vi.waitFor(async () => {
      expect(await calls('pdftoppm'), await progress()).toBe(attempt)
      expect(fixture.rows()[0]).toMatchObject({
        ocrStatus: 'pending',
        processingError: null,
      })
    }, waitFor)

  await waitForAttempt(1)
  // Shown as "tried again", not as failed (#17).
  expect(status().problems).toEqual([
    {
      kind: 'ocr-retrying',
      folder: null,
      fileName: null,
      since: null,
      count: 1,
    },
  ])

  // Not before one minute (60 000 ms) has passed since the failed attempt.
  setClock(60_999)
  await fixture.fullPass()
  expect(await calls('pdftoppm')).toBe(1)
  setClock(61_000)
  await waitForAttempt(2)

  setClock(120_999)
  await fixture.fullPass()
  expect(await calls('pdftoppm')).toBe(2)
  setClock(121_000)
  await vi.waitFor(
    () =>
      expect(fixture.rows()[0]).toMatchObject({
        ocrStatus: 'complete',
        processingError: null,
        ocrText: 'Erfundener Brieftext 4242',
      }),
    waitFor,
  )
  expect(await calls('pdftoppm')).toBe(3)
  expect(status().problems).toEqual([])
})

it('gives up after three attempts at a helper killed from outside and then shows the letter as failed', async () => {
  // As the kernel does when memory runs out.
  const { calls } = await fakeHelpers({ pdftotext: 'kill -KILL $$' })
  const { fixture, status, setClock } = await firstAttempt(
    textPdf(['Erfundener Brief bei knappem Speicher']),
    'speicher.pdf',
  )

  for (const [attempt, time] of [
    [1, 1_000],
    [2, 61_000],
  ] as const) {
    setClock(time)
    await vi.waitFor(async () => {
      expect(await calls('pdftotext')).toBe(attempt)
      expect(fixture.rows()[0]?.ocrStatus).toBe('pending')
    }, waitFor)
    expect(status().problems.map(({ kind }) => kind)).toEqual(['ocr-retrying'])
  }
  setClock(121_000)
  await vi.waitFor(
    () =>
      expect(fixture.rows()[0]).toMatchObject({
        ocrStatus: 'error',
        processingError: interruptedMessage,
      }),
    waitFor,
  )
  expect(await calls('pdftotext')).toBe(3)
  expect(status().problems).toEqual([
    {
      kind: 'ocr-failed',
      folder: null,
      fileName: null,
      since: null,
      count: 1,
    },
  ])

  // No fourth attempt.
  setClock(500_000)
  await fixture.fullPass()
  expect(await calls('pdftotext')).toBe(3)
  expect(fixture.rows()[0]?.ocrStatus).toBe('error')
})

it('fails at once when the document itself is broken', async () => {
  // Poppler ends with code 1 and a syntax error for a damaged PDF.
  const { calls } = await fakeHelpers({
    pdfinfo: 'echo "Syntax Error: Couldn\'t read xref table" >&2; exit 1',
  })
  const { fixture, status, setClock } = await firstAttempt(
    textPdf(['Erfundener kaputter Brief']),
    'kaputt.pdf',
  )

  await vi.waitFor(
    () =>
      expect(fixture.rows()[0]).toMatchObject({
        ocrStatus: 'error',
        processingError: brokenMessage,
      }),
    waitFor,
  )
  expect(status().problems.map(({ kind }) => kind)).toEqual(['ocr-failed'])
  setClock(61_000)
  await fixture.fullPass()
  expect(await calls('pdfinfo')).toBe(1)
  expect(fixture.rows()[0]?.ocrStatus).toBe('error')
})

it('tries the photo conversion (#26) again after an unexpected Python error', async () => {
  // An uncaught Python exception (e.g. a full disk while writing) ends with 1.
  const { calls } = await fakeHelpers({
    python3: 'if [ "$n" -eq 1 ]; then exit 1; fi',
  })
  const { fixture, status, setClock } = await firstAttempt(
    fakePng(1700, 2200, 'Erfundenes Foto'),
    'foto.png',
  )

  await vi.waitFor(async () => {
    expect(await calls('python3')).toBe(1)
    expect(fixture.rows()[0]?.ocrStatus).toBe('pending')
  }, waitFor)
  expect(status().problems.map(({ kind }) => kind)).toEqual(['ocr-retrying'])
  setClock(61_000)
  await vi.waitFor(
    () =>
      expect(fixture.rows()[0]).toMatchObject({
        ocrStatus: 'complete',
        processingError: null,
      }),
    waitFor,
  )
  expect(await calls('python3')).toBe(2)
})

it('keeps the final message of a passing failure once the attempts are used up', async () => {
  // ocrmypdf ends with 15 ("other error"), e.g. for a full disk.
  const { calls } = await fakeHelpers({ ocrmypdf: 'exit 15' })
  const { fixture, setClock } = await firstAttempt(
    textPdf(['Erfundener Brief mit dauerhaftem Systemfehler']),
    'dauerhaft.pdf',
  )
  // Each failed attempt must be recorded before the clock moves on, or the
  // next attempt would be planned from the later time.
  for (const [attempt, time] of [
    [1, 1_000],
    [2, 61_000],
  ] as const) {
    setClock(time)
    await vi.waitFor(async () => {
      expect(await calls('ocrmypdf')).toBe(attempt)
      expect(fixture.rows()[0]?.ocrStatus).toBe('pending')
    }, waitFor)
  }
  setClock(121_000)
  await vi.waitFor(
    () =>
      expect(fixture.rows()[0]).toMatchObject({
        ocrStatus: 'error',
        processingError: retryFailed,
      }),
    waitFor,
  )
  expect(await calls('ocrmypdf')).toBe(3)
})

it('tries again when pdftoppm leaves out page images without reporting an error', async () => {
  // pdftoppm ignores failures to write a page image (e.g. a full disk).
  const { calls } = await fakeHelpers({
    pdftoppm: 'if [ "$n" -eq 1 ]; then exit 0; fi',
  })
  const { fixture, status, setClock } = await firstAttempt(
    textPdf(['Erfundener Brief ohne Seitenbild']),
    'ohne-bild.pdf',
  )

  await vi.waitFor(async () => {
    expect(await calls('pdftoppm')).toBe(1)
    expect(fixture.rows()[0]?.ocrStatus).toBe('pending')
  }, waitFor)
  expect(status().problems.map(({ kind }) => kind)).toEqual(['ocr-retrying'])
  setClock(61_000)
  await vi.waitFor(
    () => expect(fixture.rows()[0]?.ocrStatus).toBe('complete'),
    waitFor,
  )
  expect(await calls('pdftoppm')).toBe(2)
})

it.each([
  { damage: 'empty', bytes: Buffer.alloc(0) },
  { damage: 'truncated', bytes: Buffer.from('ffd8ffe000104a46494600', 'hex') },
])('retries OCR when the JPEG is $damage', async ({ bytes }) => {
  const fixture = ingestionFixture()
  let attempts = 0
  await writeFile(
    join(fixture.config.scanDir, 'bildfehler.pdf'),
    textPdf(['Erfundener Brief mit Bildfehler']),
  )
  const ingestion = fixture.start({
    clock: fixture.clock,
    retryDelayMs: 500,
    tools: {
      pageCount: async () => 1,
      recognize: (input, output) => copyFile(input, output),
      extractText: async () => 'Erfundener Brieftext',
      renderThumbnails: (_pdf, prefix) =>
        writeFile(
          `${prefix}-1.jpg`,
          ++attempts === 1 ? bytes : fakeJpeg(160, 240, 'Erfunden'),
        ),
      imagesToPdf: async () => {
        throw new Error('Unexpected photo')
      },
    },
  })

  await fixture.elapse()
  await fixture.fullPass()
  expect(attempts).toBe(1)
  expect(fixture.rows()[0]).toMatchObject({
    ocrStatus: 'pending',
    processingError: null,
  })
  expect(ingestion.problems().retrying).toEqual([1])

  await fixture.elapse()
  await vi.waitFor(
    () => expect(fixture.rows()[0]?.ocrStatus).toBe('complete'),
    waitFor,
  )
  expect(attempts).toBe(2)
})

it('starts afresh when a letter waiting for another attempt left the queue and is retried by hand', async () => {
  const { calls } = await fakeHelpers({
    pdftoppm: 'if [ "$n" -eq 1 ]; then exit 2; fi',
  })
  const { fixture, status } = await firstAttempt(
    textPdf(['Erfundener Brief, der zwischendurch fehlschlägt']),
    'zwischendurch.pdf',
  )
  await vi.waitFor(async () => {
    expect(await calls('pdftoppm')).toBe(1)
    expect(fixture.rows()[0]?.ocrStatus).toBe('pending')
  }, waitFor)
  const id = fixture.rows()[0]!.id
  // Another part of the ingestion sets the error meanwhile, as the scan loop
  // does when it finds the original changed.
  fixture.db
    .update(documents)
    .set({ ocrStatus: 'error', processingError: 'Erfundener Fehler' })
    .where(eq(documents.id, id))
    .run()
  await fixture.fullPass()
  expect(status().problems.map(({ kind }) => kind)).toEqual(['ocr-failed'])

  // "Erneut versuchen": no pause from the earlier attempt, the clock stays.
  expect(reprocessDocument(fixture.db, id)).toBe('queued')
  expect(status().problems).toEqual([])
  await vi.waitFor(
    () => expect(fixture.rows()[0]?.ocrStatus).toBe('complete'),
    waitFor,
  )
  expect(await calls('pdftoppm')).toBe(2)
})

it('lets the text recognition forget its attempts as soon as the scan sets a letter to error', async () => {
  const config = loadConfig(tempEnvironment())
  const { db, sqlite } = openDatabase(config.dataDir)
  onTestFinished(() => {
    sqlite.close()
  })
  const letter = textPdf(['Erfundener Brief mit verändertem Original'])
  const hash = createHash('sha256').update(letter).digest('hex')
  const originalPath = `2026/01/${hash}/original.pdf`
  await mkdir(dirname(join(config.archiveDir, originalPath)), {
    recursive: true,
  })
  await writeFile(
    join(config.archiveDir, originalPath),
    textPdf(['Erfundenes anderes Original']),
  )
  db.insert(documents)
    .values({
      sha256: hash,
      source: 'scan',
      originalPath,
      originalFileName: 'a.pdf',
    })
    .run()
  await writeFile(join(config.scanDir, 'a.pdf'), letter)
  const staging = join(config.archiveDir, '.staging')
  await mkdir(staging, { recursive: true })

  // What the scan loop sees in the database when it tells the text
  // recognition to forget: the error must already be stored.
  const seen: (string | undefined)[] = []
  const scanner = new Scanner(
    db,
    config.archiveDir,
    Fastify().log,
    0,
    0,
    60_000,
    [config.scanDir, config.scanPrivateDir, config.archiveDir, config.dataDir],
    () => 0,
    () => new Date(0),
    [],
    () => seen.push(db.select().from(documents).get()?.ocrStatus),
  )
  for (let round = 0; round < 3 && seen.length === 0; round++) {
    await scanner
      .poll(config.scanDir, 'scan', staging, new AbortController().signal)
      .catch(() => false)
  }
  expect(seen).toEqual(['error'])
})
