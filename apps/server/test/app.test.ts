import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { copyFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { eq } from 'drizzle-orm'
import Database from 'better-sqlite3'
import { statusResponseSchema } from '@postfuchs/shared'
import { expect, it, onTestFinished, vi } from 'vitest'
import { buildApp, isPageNavigation } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { migrateDatabase, openDatabase } from '../src/database.js'
import migrationJournal from '../drizzle/meta/_journal.json' with { type: 'json' }
import { documents } from '../src/db/schema.js'
import type { PdfTools } from '../src/ingestion/tools.js'
import { fakeAnthropic, message } from './fake-anthropic.js'
import { letters } from './letters/letters.js'
import { createTextPdf } from './letters/pdf.js'
import { apiClient } from './api-client.js'
import { tempEnvironment } from './fixtures.js'
import { fakeJpeg } from './photo-fixtures.js'

it('reports the migrated database and key configuration without exposing private data', async () => {
  const environment = tempEnvironment()
  const key = 'dummy-not-real'
  const fake = fakeAnthropic()
  const app = buildApp(
    loadConfig({ ...environment, ANTHROPIC_API_KEY: key }),
    {
      enabled: false,
    },
    { analysis: { fetch: fake.fetch, start: false } },
  )
  onTestFinished(() => app.close())

  const response = await app.inject({ method: 'GET', url: '/api/status' })
  expect(response.statusCode).toBe(200)
  expect(response.headers['cache-control']).toBe('no-store')
  expect(fake.calls).toHaveLength(0)
  expect(app.analysisWorker).toBeDefined()
  expect(response.body).not.toContain(key)
  expect(response.body).not.toContain(environment.POSTFUCHS_DATA_DIR)
  const status = statusResponseSchema.parse(response.json<unknown>())
  expect(status).toEqual({
    status: 'ok',
    // Fixed value from the root package.json; a version bump updates this test.
    version: '0.1.0',
    sourceUrl: 'https://github.com/FrankMudhenn/postfuchs',
    database: { ok: true, migrationsApplied: 49, fts5: true },
    analysisConfigured: true,
    // Ingestion is switched off in this test.
    ingestionWorking: false,
    untrustedForwarding: 0,
  })

  const missing = await app.inject({ method: 'GET', url: '/api/unbekannt' })
  expect(missing.statusCode).toBe(401)
  expect(missing.json<unknown>()).toEqual({
    code: 'sign-in-required',
    message: 'Bitte melde dich an.',
  })
})

it('reports the configured source URL in the public status', async () => {
  const config = loadConfig({
    ...tempEnvironment(),
    POSTFUCHS_SOURCE_URL: 'https://example.org/mein-fork',
  })
  const app = buildApp(config, { enabled: false })
  onTestFinished(() => app.close())

  const response = await app.inject({ url: '/api/status' })
  expect(response.statusCode).toBe(200)
  expect(response.json<unknown>()).toMatchObject({
    sourceUrl: 'https://example.org/mein-fork',
  })
})

it('reports the configured source URL in the public session', async () => {
  const config = loadConfig({
    ...tempEnvironment(),
    POSTFUCHS_SOURCE_URL: 'https://example.org/mein-fork',
  })
  const app = buildApp(config, { enabled: false })
  onTestFinished(() => app.close())

  const response = await app.inject({ url: '/api/auth/session' })
  expect(response.statusCode).toBe(200)
  expect(response.json<unknown>()).toMatchObject({
    account: null,
    sourceUrl: 'https://example.org/mein-fork',
  })
})

it('falls back to the app shell only for page navigations', () => {
  const html = 'text/html,application/xhtml+xml,*/*;q=0.8'
  expect(isPageNavigation('GET', '/', html)).toBe(true)
  expect(isPageNavigation('HEAD', '/ablage?jahr=2026', html)).toBe(true)
  expect(isPageNavigation('GET', '/absender/dr.mueller', html)).toBe(true)

  expect(isPageNavigation('GET', '/fehlend.pdf', html)).toBe(false)
  expect(isPageNavigation('GET', '/assets/alt-123', html)).toBe(false)
  expect(isPageNavigation('GET', '/assets/index-alt.js', '*/*')).toBe(false)
  expect(isPageNavigation('GET', '/api/unbekannt', html)).toBe(false)
  // The full address as request target names the same path.
  expect(
    isPageNavigation('GET', 'http://postfuchs.example/api/unbekannt', html),
  ).toBe(false)
  expect(isPageNavigation('GET', 'http://postfuchs.example/ablage', html)).toBe(
    true,
  )
  // The router reads the raw path after the address; dot segments are not
  // resolved, so this still names an /api path.
  expect(
    isPageNavigation(
      'GET',
      'http://postfuchs.example/api/a/%2e%2e/%2e%2e/ablage',
      html,
    ),
  ).toBe(false)
  // Without a path the router reads "/", even if the query holds a slash.
  expect(
    isPageNavigation('GET', 'http://postfuchs.example?next=/api/x', html),
  ).toBe(true)
  expect(isPageNavigation('POST', '/', html)).toBe(false)
  expect(isPageNavigation('GET', '/irgendwo', 'application/json')).toBe(false)
})

function seedRecognizedLetter(
  archiveDir: string,
  db: ReturnType<typeof openDatabase>['db'],
  { legacy = false } = {},
) {
  const pdf = createTextPdf(letters.info.lines)
  const sha256 = createHash('sha256').update(pdf).digest('hex')
  const originalPath = `2026/11/${sha256}/original.pdf`
  const ocrPath = `2026/11/${sha256}/durchsuchbar.pdf`
  mkdirSync(join(archiveDir, dirname(originalPath)), { recursive: true })
  writeFileSync(join(archiveDir, originalPath), pdf)
  writeFileSync(join(archiveDir, ocrPath), pdf)
  return db
    .insert(documents)
    .values({
      sha256,
      source: 'scan',
      originalFileName: 'test.pdf',
      originalPath,
      ocrPath,
      ocrSha256: legacy ? null : sha256,
      ocrStatus: 'complete',
    })
    .returning({ id: documents.id })
    .get()
}

it('analyses a recognized legacy PDF on readiness and exposes wake to ingestion', async () => {
  const config = loadConfig({
    ...tempEnvironment(),
    ANTHROPIC_API_KEY: 'test-key-not-real',
  })
  const { db, sqlite } = openDatabase(config.dataDir)
  onTestFinished(() => {
    sqlite.close()
  })
  const doc = seedRecognizedLetter(config.archiveDir, db, { legacy: true })
  const fake = fakeAnthropic(message(letters.info.expected))
  const app = buildApp(
    config,
    {
      enabled: false,
    },
    { analysis: { fetch: fake.fetch } },
  )
  onTestFinished(() => app.close())

  await app.ready()
  expect(app.analysisWorker?.wake).toBeTypeOf('function')
  // The immediate pass was queued before this pass and should have processed the document.
  expect(await app.analysisWorker?.runOnce()).toBe(0)
  expect(
    db.select().from(documents).where(eq(documents.id, doc.id)).get()
      ?.analysisStatus,
  ).toBe('complete')
  expect(fake.calls).toHaveLength(1)
})

it('sends a recognized legacy PDF exactly once when retry is clicked after migrating from 0032', async () => {
  const config = loadConfig({
    ...tempEnvironment(),
    ANTHROPIC_API_KEY: 'test-key-not-real',
  })
  const migrations = join(config.dataDir, 'migrations-through-0032')
  mkdirSync(join(migrations, 'meta'), { recursive: true })
  const entries = migrationJournal.entries.slice(0, 33)
  expect(entries.at(-1)?.tag).toBe('0032_page_limit')
  writeFileSync(
    join(migrations, 'meta', '_journal.json'),
    JSON.stringify({ ...migrationJournal, entries }),
  )
  for (const { tag } of entries)
    copyFileSync(
      new URL(`../drizzle/${tag}.sql`, import.meta.url),
      join(migrations, `${tag}.sql`),
    )

  const pdf = createTextPdf(letters.info.lines)
  const sha256 = createHash('sha256').update(pdf).digest('hex')
  const originalPath = `2026/11/${sha256}/original.pdf`
  const ocrPath = `2026/11/${sha256}/durchsuchbar.pdf`
  mkdirSync(join(config.archiveDir, dirname(originalPath)), { recursive: true })
  writeFileSync(join(config.archiveDir, originalPath), pdf)
  writeFileSync(join(config.archiveDir, ocrPath), pdf)
  const oldDb = new Database(join(config.dataDir, 'postfuchs.sqlite'))
  try {
    migrateDatabase(oldDb, migrations)
    oldDb
      .prepare(
        `INSERT INTO document
        (id, sha256, source, original_file_name, original_path, ocr_path,
         ocr_status, analysis_status, analysis_error_code)
       VALUES (1, ?, 'scan', 'altbrief.pdf', ?, ?, 'complete', 'error', 'server_error')`,
      )
      .run(sha256, originalPath, ocrPath)
  } finally {
    oldDb.close()
  }

  const fake = fakeAnthropic(message(letters.info.expected))
  const app = buildApp(
    config,
    { enabled: false },
    { analysis: { fetch: fake.fetch } },
  )
  onTestFinished(() => app.close())
  await app.ready()
  const client = apiClient(app)
  await client.signUp('Ada.Test', 'synthetic-migration-password-1')
  expect(await app.analysisWorker.runOnce()).toBe(0)
  expect(fake.calls).toHaveLength(0)
  const letter = await client.send('GET', '/api/documents/1')
  const { analysisRevision } = letter.json<{ analysisRevision: number }>()
  expect(
    (
      await client.send('POST', '/api/documents/1/retry', {
        revision: analysisRevision,
      })
    ).statusCode,
  ).toBe(200)
  await app.analysisWorker.runOnce()

  const { db, sqlite } = openDatabase(config.dataDir)
  onTestFinished(() => {
    sqlite.close()
  })
  expect(
    db.select().from(documents).where(eq(documents.id, 1)).get(),
  ).toMatchObject({
    ocrSha256: null,
    ocrStatus: 'complete',
    analysisStatus: 'complete',
  })
  expect(fake.calls).toHaveLength(1)
})

it('takes the archive lock for an analysis worker even without ingestion', () => {
  const config = loadConfig({
    ...tempEnvironment(),
    ANTHROPIC_API_KEY: 'test-key-not-real',
  })
  const first = buildApp(config)
  onTestFinished(() => first.close())

  expect(() => buildApp(config, { enabled: false })).toThrow(
    'Ein anderer PostFuchs-Prozess verwendet bereits dieses Archiv.',
  )
  const withoutWorker = buildApp(
    config,
    {
      enabled: false,
    },
    { analysis: { start: false } },
  )
  return withoutWorker.close()
})

it('starts the worker without a key and analyses a waiting letter once a key is saved', async () => {
  const config = loadConfig(tempEnvironment())
  const { db, sqlite } = openDatabase(config.dataDir)
  onTestFinished(() => {
    sqlite.close()
  })
  const doc = seedRecognizedLetter(config.archiveDir, db)
  const fake = fakeAnthropic()
  // The production set-up: ingestion on, no start option, no key anywhere.
  const app = buildApp(config, undefined, { analysis: { fetch: fake.fetch } })
  onTestFinished(() => app.close())
  await app.ready()

  const client = apiClient(app)
  await client.signUp('Uta.Test', 'synthetic-start-password-1')
  expect(fake.calls).toHaveLength(0)
  fake.replies.push(message(letters.info.expected))
  await client.send('PUT', '/api/settings/ai/keys/anthropic', {
    apiKey: 'sk-ant-erfunden-Weide6Esche3-T4U5',
  })
  // No manual pass: saving the key wakes the running worker.
  await vi.waitFor(() =>
    expect(
      db.select().from(documents).where(eq(documents.id, doc.id)).get()
        ?.analysisStatus,
    ).toBe('complete'),
  )
  expect(fake.calls.map(({ url }) => url)).toEqual([
    'https://api.anthropic.com/v1/messages',
  ])
})

it('runs the analysis worker without a key and sends nothing', async () => {
  const fake = fakeAnthropic()
  const app = buildApp(loadConfig(tempEnvironment()), undefined, {
    analysis: { fetch: fake.fetch },
  })
  onTestFinished(() => app.close())

  await app.ready()
  expect(app.analysisWorker.wake).toBeTypeOf('function')
  expect(await app.analysisWorker.runOnce()).toBe(0)
  expect(fake.calls).toHaveLength(0)
})

it('analyses a scanned letter right after text recognition and never sends the private one', async () => {
  const environment = tempEnvironment()
  const config = loadConfig({
    ...environment,
    ANTHROPIC_API_KEY: 'dummy-not-real',
  })
  const fake = fakeAnthropic(message(letters.rechnung.expected))
  const tools: PdfTools = {
    pageCount: async () => 1,
    recognize: async (original, output) => copyFile(original, output),
    extractText: async () => 'Erfundener Text',
    imagesToPdf: async () => {
      throw new Error('Hier werden keine Fotos erwartet.')
    },
    renderThumbnails: async (_pdf, prefix) =>
      writeFile(`${prefix}-1.jpg`, fakeJpeg(160, 240, 'Bild')),
  }
  const app = buildApp(
    config,
    {
      stableMs: 10,
      pollIntervalMs: 5,
      tools,
    },
    { analysis: { fetch: fake.fetch } },
  )
  onTestFinished(() => app.close())
  const invoicePdf = createTextPdf(letters.rechnung.lines)
  await writeFile(join(config.scanDir, 'rechnung.pdf'), invoicePdf)
  await writeFile(
    join(config.scanPrivateDir, 'privat.pdf'),
    createTextPdf(['Erfundener privater Brief', 'Nur zum Test']),
  )
  await app.listen({ port: 0, host: '127.0.0.1' })

  // The analysis worker makes one pass when the app is ready, before the scan
  // folders are watched (on listen), and then polls once a minute. This test
  // ends within 50 s, so any call it sees comes from the notification after
  // text recognition. The waits stay well below that minute; they are long
  // only so a busy machine does not fail the test (#250).
  await vi.waitFor(() => expect(fake.calls).toHaveLength(1), {
    timeout: 20_000,
    interval: 20,
  })
  await vi.waitFor(
    () => {
      const { db, sqlite } = openDatabase(config.dataDir)
      try {
        expect(
          db
            .select({ source: documents.source, ocr: documents.ocrStatus })
            .from(documents)
            .orderBy(documents.source)
            .all(),
        ).toEqual([
          { source: 'privat', ocr: 'complete' },
          { source: 'scan', ocr: 'complete' },
        ])
      } finally {
        sqlite.close()
      }
    },
    { timeout: 20_000, interval: 20 },
  )
  await app.close()
  expect(fake.calls).toHaveLength(1)
  // The one upload is the normal letter (OCR here copies the original).
  const body = fake.calls[0]!.body as {
    messages: { content: { source?: { data: string } }[] }[]
  }
  const sent = body.messages[0]!.content[0]!.source!.data
  expect(Buffer.from(sent, 'base64').equals(invoicePdf)).toBe(true)
}, 50_000)
