import { spawnSync } from 'node:child_process'
import { mkdir, open, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import Fastify from 'fastify'
import { expect, it, onTestFinished, vi } from 'vitest'
import { fakeJpeg } from './photo-fixtures.js'
import { buildApp } from '../src/app.js'
import { Secret, type Config } from '../src/config.js'
import { documents } from '../src/db/schema.js'
import { getDocument } from '../src/documents/queries.js'
import { originalArchivePath } from '../src/ingestion/archive.js'
import { ProcessingError } from '../src/ingestion/errors.js'
import { Processor, reprocessDocument } from '../src/ingestion/processor.js'
import { ingestionStatus } from '../src/ingestion/status.js'
import type { PdfTools } from '../src/ingestion/tools.js'
import { apiClient } from './api-client.js'
import { readAnalysisRevision } from './app-fixture.js'
import { tempEnvironment } from './fixtures.js'
import { ingestionFixture, sha256, waitLimit } from './ingestion-fixtures.js'
import { textPdf } from './pdf-fixtures.js'

const now = '2026-11-29T09:00:00.000Z'

function fakePdfTools(pages: number) {
  return {
    pageCount: vi.fn(async () => pages),
    recognize: vi.fn(async (input: string, output: string) =>
      writeFile(output, await readFile(input)),
    ),
    extractText: vi.fn(async () => 'Erfundener Brieftext'),
    renderThumbnails: vi.fn(async (_pdf: string, prefix: string) => {
      for (let page = 1; page <= pages; page++)
        await writeFile(`${prefix}-${page}.jpg`, fakeJpeg(160, 240, 'Erfunden'))
    }),
    imagesToPdf: vi.fn(async () => {
      throw new Error('No photo expected.')
    }),
  } satisfies PdfTools
}

async function archivedPdf(tools: PdfTools, environment = tempEnvironment()) {
  const logger = Fastify().log
  const fixture = ingestionFixture(logger, environment)
  const content = textPdf(['Erfundener Archivbrief'])
  const hash = sha256(content)
  const originalPath = originalArchivePath(hash, new Date(now), 'pdf')
  const original = join(fixture.config.archiveDir, originalPath)
  const staging = join(fixture.config.archiveDir, '.staging')
  await mkdir(dirname(original), { recursive: true })
  await mkdir(staging)
  await writeFile(original, content)
  const { id } = fixture.db
    .insert(documents)
    .values({
      sha256: hash,
      source: 'scan',
      originalPath,
      originalFileName: 'Erfundener Archivbrief.pdf',
    })
    .returning({ id: documents.id })
    .get()
  const processor = new Processor(
    fixture.db,
    fixture.config.archiveDir,
    tools,
    logger,
    0,
    0,
  )
  const signal = new AbortController().signal
  return {
    ...fixture,
    id,
    content,
    original,
    run: () => processor.processNext(staging, signal),
  }
}

function pageLimitClient(config: Config) {
  const app = buildApp(
    config,
    { enabled: false },
    { now: () => new Date(now), analysis: { start: false } },
  )
  onTestFinished(() => app.close())
  return apiClient(app)
}

function analysisClickBody(
  fixture: Pick<Awaited<ReturnType<typeof archivedPdf>>, 'db' | 'id'>,
) {
  return { revision: readAnalysisRevision(fixture.db.$client, fixture.id) }
}

it('holds a 51-page legacy scan before generating anything and leaves it out of subsequent OCR passes and notices', async () => {
  const fixture = ingestionFixture(
    Fastify().log,
    tempEnvironment({ legacy: true }),
  )
  const tools = fakePdfTools(51)
  const recognized = vi.fn()
  await writeFile(
    join(fixture.config.scanLegacyDir!, 'Altbestand.pdf'),
    textPdf(['Erfundener Altbestandsbrief']),
  )
  const ingestion = fixture.start({
    tools,
    clock: fixture.clock,
    onTextRecognized: recognized,
  })
  await fixture.elapse()
  await vi.waitFor(
    () => {
      const [letter] = fixture.rows()
      expect(
        letter &&
          (letter.heldPageCount !== null ||
            letter.ocrStatus === 'complete' ||
            letter.ocrStatus === 'error'),
      ).toBe(true)
    },
    { interval: 5, timeout: waitLimit },
  )
  expect(fixture.rows()).toMatchObject([
    {
      legacy: true,
      ocrStatus: 'pending',
      heldPageCount: 51,
      pageLimitReleasedAt: null,
      processingError: null,
      ocrPath: null,
      ocrText: null,
      pageCount: null,
      analysisReleasedAt: null,
    },
  ])
  await fixture.fullPass()

  const [letter] = fixture.rows()
  const sqlite = fixture.db.$client
  expect(
    getDocument({ db: fixture.db, sqlite }, letter!.id, {
      analysisConfigured: true,
    }),
  ).toMatchObject({ status: 'zu-viele-seiten', heldPageCount: 51 })
  expect(tools.pageCount).toHaveBeenCalledTimes(1)
  expect(tools.recognize).not.toHaveBeenCalled()
  expect(tools.extractText).not.toHaveBeenCalled()
  expect(tools.renderThumbnails).not.toHaveBeenCalled()
  expect(recognized).not.toHaveBeenCalled()
  expect(
    await readdir(
      join(fixture.config.archiveDir, dirname(letter!.originalPath)),
    ),
  ).toEqual(['original.pdf'])
  expect(await readdir(join(fixture.config.archiveDir, '.staging'))).toEqual([])
  const notices = ingestionStatus(fixture.db, {
    ...ingestion,
    problems: () => ({
      ...ingestion.problems(),
      heldAbove: 0,
      retrying: [letter!.id],
    }),
  })
  expect(notices.problems).toEqual([])
})

it('automatically processes a letter of exactly 50 pages', async () => {
  const tools = fakePdfTools(50)
  const fixture = await archivedPdf(tools)
  expect(await fixture.run()).toBe(true)
  expect(fixture.rows()).toMatchObject([
    {
      heldPageCount: null,
      pageLimitReleasedAt: null,
      pageCount: 50,
      ocrStatus: 'complete',
      ocrText: 'Erfundener Brieftext',
    },
  ])
  expect(tools.recognize).toHaveBeenCalledTimes(1)
  expect(tools.renderThumbnails).toHaveBeenCalledTimes(1)
})

it('releases only the selected letter and records the account in the same transaction, leaving analysis unreleased', async () => {
  const tools = fakePdfTools(51)
  const fixture = await archivedPdf(tools)
  await fixture.run()
  const otherContent = textPdf(['Zweiter erfundener Archivbrief'])
  const otherHash = sha256(otherContent)
  const otherPath = originalArchivePath(otherHash, new Date(now), 'pdf')
  const otherOriginal = join(fixture.config.archiveDir, otherPath)
  await mkdir(dirname(otherOriginal), { recursive: true })
  await writeFile(otherOriginal, otherContent)
  const { id: otherId } = fixture.db
    .insert(documents)
    .values({
      sha256: otherHash,
      source: 'scan',
      originalPath: otherPath,
      originalFileName: 'Zweiter erfundener Archivbrief.pdf',
      heldPageCount: 62,
    })
    .returning({ id: documents.id })
    .get()
  const client = pageLimitClient(fixture.config)
  const path = `/api/documents/${fixture.id}`
  const release = `${path}/process`
  expect(
    (await client.send('POST', release, analysisClickBody(fixture))).statusCode,
  ).toBe(401)
  const account = await client.signUp(
    'seitenprobe',
    'synthetic-page-limit-password',
  )
  expect(
    (await client.send('POST', release, analysisClickBody(fixture), null))
      .statusCode,
  ).toBe(403)

  const listed = await client.send(
    'GET',
    '/api/documents?status=zu-viele-seiten',
  )
  expect(listed.json()).toMatchObject({
    items: expect.arrayContaining([
      expect.objectContaining({ id: fixture.id, status: 'zu-viele-seiten' }),
      expect.objectContaining({ id: otherId, status: 'zu-viele-seiten' }),
    ]),
    total: 2,
  })
  const payments = await client.send('GET', '/api/payments')
  expect(payments.json()).toMatchObject({
    summary: {
      unreadLetters: 2,
      pageLimitHeldLetters: 2,
      waitingForKey: false,
    },
  })
  const bulk = await client.send('POST', '/api/documents/analyze', {
    letters: [{ id: fixture.id, ...analysisClickBody(fixture) }],
  })
  expect(bulk.json()).toEqual({
    queued: 0,
    queuedIds: [],
    skipped: [{ id: fixture.id, reason: 'too-many-pages' }],
  })

  const sqlite = fixture.db.$client
  sqlite.exec(`CREATE TRIGGER reject_release_note BEFORE INSERT ON note
    BEGIN SELECT RAISE(ABORT, 'test failure'); END`)
  expect(
    (await client.send('POST', release, analysisClickBody(fixture))).statusCode,
  ).toBe(500)
  expect(fixture.rows()).toMatchObject([
    { pageLimitReleasedAt: null },
    { pageLimitReleasedAt: null },
  ])
  sqlite.exec('DROP TRIGGER reject_release_note')

  const response = await client.send(
    'POST',
    release,
    analysisClickBody(fixture),
  )
  expect(response.statusCode).toBe(200)
  expect(response.json()).toMatchObject({
    status: 'in-arbeit',
    heldPageCount: null,
    ocrStatus: 'pending',
  })
  expect(fixture.rows()[1]?.pageLimitReleasedAt).toBeNull()
  const waiting = await client.send('GET', '/api/payments')
  expect(waiting.json()).toMatchObject({
    summary: { unreadLetters: 2, pageLimitHeldLetters: 1, waitingForKey: true },
  })
  expect(
    (await client.send('POST', release, analysisClickBody(fixture))).statusCode,
  ).toBe(409)
  expect(
    sqlite
      .prepare(
        'SELECT kind, text, created_by_account_id FROM note WHERE document_id = ?',
      )
      .all(fixture.id),
  ).toEqual([
    {
      kind: 'verarbeitung',
      text: 'Trotz 51 Seiten zur Verarbeitung freigegeben.',
      created_by_account_id: account.id,
    },
  ])
  const history = await client.send('GET', `${path}/history`)
  expect(history.statusCode).toBe(200)
  expect(history.json()).toMatchObject({
    entries: [
      {
        kind: 'verarbeitung',
        text: 'Trotz 51 Seiten zur Verarbeitung freigegeben.',
        event: { event: 'page-limit-released', params: { pages: 51 } },
      },
    ],
  })
  const otherHistory = await client.send(
    'GET',
    `/api/documents/${otherId}/history`,
  )
  expect(otherHistory.statusCode).toBe(200)
  expect(otherHistory.json()).toMatchObject({ entries: [] })

  expect(await fixture.run()).toBe(true)
  expect(await fixture.run()).toBe(false)
  expect(tools.recognize).toHaveBeenCalledTimes(1)
  expect(tools.pageCount).toHaveBeenCalledTimes(2)
  expect(fixture.rows()).toMatchObject([
    {
      heldPageCount: 51,
      pageLimitReleasedAt: now,
      ocrStatus: 'complete',
      pageCount: 51,
      analysisStatus: 'pending',
      analysisReleasedAt: null,
    },
    { heldPageCount: 62, pageLimitReleasedAt: null, ocrStatus: 'pending' },
  ])
  expect(
    getDocument({ db: fixture.db, sqlite }, fixture.id, {
      analysisConfigured: true,
      policy: { automatic: false, delayMinutes: 0 },
    }),
  ).toMatchObject({ status: 'nicht-analysiert', heldPageCount: null })
})

it('answers 409 for an unheld letter and 404 for a missing or trashed letter', async () => {
  const fixture = await archivedPdf(fakePdfTools(51))
  const app = buildApp(fixture.config, { enabled: false })
  onTestFinished(() => app.close())
  const client = apiClient(app)
  await client.signUp('seitenprobe', 'synthetic-page-limit-password')
  const release = `/api/documents/${fixture.id}/process`
  const unheld = await client.send('POST', release, analysisClickBody(fixture))
  expect(unheld.statusCode).toBe(409)
  expect(unheld.json()).toEqual({
    code: 'not-held-for-pages',
    message:
      'Dieser Brief ist gerade nicht wegen seiner Seitenzahl angehalten.',
  })
  const missing = await client.send('POST', '/api/documents/999/process', {
    revision: 0,
  })
  expect(missing.statusCode).toBe(404)
  expect(missing.json()).toEqual({
    code: 'letter-not-found',
    message: 'Der Brief wurde nicht gefunden.',
  })

  await fixture.run()
  const trash = await client.send('POST', '/api/trash', { ids: [fixture.id] })
  expect(trash.statusCode).toBe(200)
  expect(
    (await client.send('POST', release, analysisClickBody(fixture))).statusCode,
  ).toBe(404)
  expect(fixture.rows()).toMatchObject([
    { heldPageCount: 51, pageLimitReleasedAt: null },
  ])
  expect(fixture.db.$client.prepare('SELECT id FROM note').all()).toEqual([])
})

it('shows a scanner error on a held letter and holds it again on retry without processing it', async () => {
  const tools = fakePdfTools(51)
  const fixture = await archivedPdf(tools)
  expect(await fixture.run()).toBe(true)
  await writeFile(fixture.original, textPdf(['Erfundener geänderter Brief']))
  await writeFile(
    join(fixture.config.scanDir, 'Erneuter Scan.pdf'),
    fixture.content,
  )
  const ingestion = fixture.start({ tools })
  await vi.waitFor(() => expect(fixture.rows()[0]?.ocrStatus).toBe('error'), {
    interval: 5,
    timeout: waitLimit,
  })
  await ingestion.stop()

  expect(ingestionStatus(fixture.db, undefined).problems).toEqual([
    { kind: 'ocr-failed', count: 1, folder: null, fileName: null, since: null },
  ])
  const client = pageLimitClient(fixture.config)
  await client.signUp('seitenprobe', 'synthetic-page-limit-password')
  const path = `/api/documents/${fixture.id}`
  const failed = await client.send('GET', path)
  expect(failed.statusCode).toBe(200)
  expect(failed.json()).toMatchObject({
    status: 'fehler',
    heldPageCount: null,
    canRetry: true,
    processingError:
      'Das Original im Archiv wurde verändert und wird nicht verarbeitet.',
  })
  const listed = await client.send('GET', '/api/documents?status=fehler')
  expect(listed.json()).toMatchObject({
    items: [{ id: fixture.id, status: 'fehler' }],
  })
  expect(
    (await client.send('POST', `${path}/process`, analysisClickBody(fixture)))
      .statusCode,
  ).toBe(409)

  await writeFile(fixture.original, fixture.content)
  const retry = await client.send(
    'POST',
    `${path}/retry`,
    analysisClickBody(fixture),
  )
  expect(retry.statusCode).toBe(200)
  expect(retry.json()).toMatchObject({
    status: 'zu-viele-seiten',
    ocrStatus: 'pending',
    heldPageCount: 51,
    processingError: null,
    canRetry: false,
  })
  expect(fixture.rows()).toMatchObject([{ pageLimitReleasedAt: null }])
  expect(ingestionStatus(fixture.db, undefined).problems).toEqual([])
  expect(await fixture.run()).toBe(false)
  expect(tools.pageCount).toHaveBeenCalledTimes(1)
  expect(tools.recognize).not.toHaveBeenCalled()
})

it('requeues a completed 51-page letter for OCR without holding it or recording a click', async () => {
  const tools = fakePdfTools(51)
  const fixture = await archivedPdf(tools)
  fixture.db.$client
    .prepare(
      "UPDATE document SET ocr_status = 'complete', page_count = 51 WHERE id = ?",
    )
    .run(fixture.id)

  expect(reprocessDocument(fixture.db, fixture.id, new Date(now))).toBe(
    'queued',
  )
  expect(fixture.rows()).toMatchObject([
    { ocrStatus: 'pending', pageLimitReleasedAt: '2026-11-29T09:00:00.000Z' },
  ])
  expect(await fixture.run()).toBe(true)
  expect(tools.recognize).toHaveBeenCalledTimes(1)
  expect(fixture.rows()).toMatchObject([
    { ocrStatus: 'complete', pageCount: 51, heldPageCount: null },
  ])
  expect(fixture.db.$client.prepare('SELECT id FROM note').all()).toEqual([])

  expect(
    reprocessDocument(
      fixture.db,
      fixture.id,
      new Date('2026-11-29T10:00:00.000Z'),
    ),
  ).toBe('queued')
  expect(fixture.rows()).toMatchObject([
    { ocrStatus: 'pending', pageLimitReleasedAt: '2026-11-29T09:00:00.000Z' },
  ])
})

it('leaves a letter recognized before the page limit as it is, even with 51 pages and its analysis still waiting', async () => {
  const tools = fakePdfTools(51)
  const fixture = await archivedPdf(tools)
  // As left by a version without the page limit: recognized, analysis due.
  fixture.db.$client
    .prepare(
      "UPDATE document SET ocr_status = 'complete', page_count = 51, analysis_status = 'pending' WHERE id = ?",
    )
    .run(fixture.id)

  expect(await fixture.run()).toBe(false)
  expect(tools.pageCount).not.toHaveBeenCalled()
  expect(fixture.rows()).toMatchObject([
    {
      ocrStatus: 'complete',
      analysisStatus: 'pending',
      heldPageCount: null,
      pageLimitReleasedAt: null,
    },
  ])
  expect(
    getDocument({ db: fixture.db, sqlite: fixture.db.$client }, fixture.id, {
      analysisConfigured: false,
    }),
  ).toMatchObject({ status: 'wartet-auf-schluessel', heldPageCount: null })
})

it('shows the page limit before an old analysis error and refuses an analysis retry', async () => {
  const fixture = await archivedPdf(fakePdfTools(51))
  expect(await fixture.run()).toBe(true)
  fixture.db.$client
    .prepare(
      "UPDATE document SET analysis_status = 'error', analysis_attempts = 2 WHERE id = ?",
    )
    .run(fixture.id)
  const client = pageLimitClient({
    ...fixture.config,
    anthropicApiKey: new Secret('synthetic-test-key'),
  })
  await client.signUp('seitenprobe', 'synthetic-page-limit-password')
  const path = `/api/documents/${fixture.id}`

  const detail = await client.send('GET', path)
  expect(detail.statusCode).toBe(200)
  expect(detail.json()).toMatchObject({
    status: 'zu-viele-seiten',
    heldPageCount: 51,
    canRetry: false,
  })
  const retry = await client.send(
    'POST',
    `${path}/retry`,
    analysisClickBody(fixture),
  )
  expect(retry.statusCode).toBe(409)
  expect(retry.json()).toEqual({
    code: 'held-for-pages',
    message:
      'Der Brief ist wegen seiner Seitenzahl angehalten. Wähle am Brief „Trotzdem verarbeiten“.',
  })
  expect(fixture.rows()).toMatchObject([
    { analysisStatus: 'error', analysisAttempts: 2, analysisReleasedAt: null },
  ])
})

it.each(['pending', 'error'])(
  'reprocess reports the hold and exits with an error for initial OCR status %s',
  async (status) => {
    const environment = tempEnvironment()
    const fixture = await archivedPdf(fakePdfTools(51), environment)
    expect(await fixture.run()).toBe(true)
    if (status === 'error') {
      fixture.db.$client
        .prepare(
          "UPDATE document SET ocr_status = 'error', processing_error = 'Erfundener Fehler' WHERE id = ?",
        )
        .run(fixture.id)
    }
    const entry = fileURLToPath(new URL('../src/reprocess.ts', import.meta.url))
    const output = join(fixture.config.dataDir, 'reprocess-output.txt')
    const log = await open(output, 'wx')
    try {
      const command = spawnSync(
        process.execPath,
        ['--import', 'tsx', entry, String(fixture.id)],
        {
          env: { ...environment, TMPDIR: process.env.TMPDIR },
          stdio: ['ignore', log.fd, log.fd],
          timeout: 10_000,
        },
      )
      expect(command.error).toBeUndefined()
      expect(command.status).toBe(1)
    } finally {
      await log.close()
    }
    expect(await readFile(output, 'utf8')).toBe(
      status === 'error'
        ? 'Der Fehler von Dokument 1 wurde zurückgesetzt, aber der Brief ist wegen seiner Seitenzahl angehalten. Wähle am Brief „Trotzdem verarbeiten“.\n'
        : 'Dokument 1 ist wegen seiner Seitenzahl angehalten. Wähle am Brief „Trotzdem verarbeiten“.\n',
    )
    expect(fixture.rows()).toMatchObject([
      {
        ocrStatus: 'pending',
        processingError: null,
        heldPageCount: 51,
        pageLimitReleasedAt: null,
      },
    ])
  },
)

it.each([
  {
    release: true,
    status: 'in-arbeit',
    heldPageCount: null,
    releasedAt: '2026-11-29T09:00:00.000Z',
  },
  {
    release: false,
    status: 'zu-viele-seiten',
    heldPageCount: 51,
    releasedAt: null,
  },
])(
  'keeps the page-limit state through trash and restore (released: $release)',
  async ({ release, status, heldPageCount, releasedAt }) => {
    const fixture = await archivedPdf(fakePdfTools(51))
    expect(await fixture.run()).toBe(true)
    expect(fixture.rows()).toMatchObject([
      { heldPageCount: 51, pageLimitReleasedAt: null },
    ])
    const client = pageLimitClient(fixture.config)
    await client.signUp('seitenprobe', 'synthetic-page-limit-password')
    const path = `/api/documents/${fixture.id}`
    if (release)
      expect(
        (
          await client.send(
            'POST',
            `${path}/process`,
            analysisClickBody(fixture),
          )
        ).statusCode,
      ).toBe(200)

    const ids = { ids: [fixture.id] }
    expect((await client.send('POST', '/api/trash', ids)).statusCode).toBe(200)
    expect(fixture.rows()).toMatchObject([
      { heldPageCount: 51, pageLimitReleasedAt: releasedAt },
    ])
    expect(
      (await client.send('POST', '/api/trash/restore', ids)).statusCode,
    ).toBe(200)
    expect(fixture.rows()).toMatchObject([
      { heldPageCount: 51, pageLimitReleasedAt: releasedAt },
    ])
    const restored = await client.send('GET', path)
    expect(restored.statusCode).toBe(200)
    expect(restored.json()).toMatchObject({ status, heldPageCount })
  },
)

it('keeps a page-limit release after OCR fails and the user retries', async () => {
  const tools = fakePdfTools(51)
  tools.recognize.mockRejectedValueOnce(new ProcessingError('BROKEN_PDF'))
  const fixture = await archivedPdf(tools)
  expect(await fixture.run()).toBe(true)
  const client = pageLimitClient(fixture.config)
  await client.signUp('seitenprobe', 'synthetic-page-limit-password')
  const path = `/api/documents/${fixture.id}`
  expect(
    (await client.send('POST', `${path}/process`, analysisClickBody(fixture)))
      .statusCode,
  ).toBe(200)

  expect(await fixture.run()).toBe(true)
  expect(fixture.rows()).toMatchObject([
    {
      ocrStatus: 'error',
      processingError: 'Das PDF ist beschädigt und kann nicht gelesen werden.',
      pageLimitReleasedAt: '2026-11-29T09:00:00.000Z',
    },
  ])
  const retry = await client.send(
    'POST',
    `${path}/retry`,
    analysisClickBody(fixture),
  )
  expect(retry.statusCode).toBe(200)
  expect(retry.json()).toMatchObject({
    status: 'in-arbeit',
    ocrStatus: 'pending',
    heldPageCount: null,
  })
  expect(await fixture.run()).toBe(true)
  expect(tools.recognize).toHaveBeenCalledTimes(2)
  expect(fixture.rows()).toMatchObject([
    {
      ocrStatus: 'complete',
      pageCount: 51,
      pageLimitReleasedAt: '2026-11-29T09:00:00.000Z',
    },
  ])
})
