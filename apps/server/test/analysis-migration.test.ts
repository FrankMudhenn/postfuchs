import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { expect, it, onTestFinished } from 'vitest'
import migrationJournal from '../drizzle/meta/_journal.json' with { type: 'json' }
import {
  createAnalysisWorker,
  createExtractor,
  defaultModels,
} from '../src/analysis/index.js'
import { analysisHold } from '../src/analysis/hold.js'
import { buildApp } from '../src/app.js'
import { loadConfig, Secret } from '../src/config.js'
import { migrateDatabase } from '../src/database.js'
import * as schema from '../src/db/schema.js'
import { dummyKey } from './analysis-fixture.js'
import { apiError, fakeAnthropic, message } from './fake-anthropic.js'
import { tempEnvironment } from './fixtures.js'
import { letters } from './letters/letters.js'
import { createTextPdf } from './letters/pdf.js'

function createDatabaseAt0039(dataDir: string) {
  const folder = join(dataDir, 'migrations-through-0039')
  mkdirSync(join(folder, 'meta'), { recursive: true })
  const entries = migrationJournal.entries.slice(0, 40)
  expect(entries.at(-1)?.tag).toBe('0039_private_pending_skipped')
  for (const { tag } of entries) {
    copyFileSync(
      new URL(`../drizzle/${tag}.sql`, import.meta.url),
      join(folder, `${tag}.sql`),
    )
  }
  writeFileSync(
    join(folder, 'meta', '_journal.json'),
    JSON.stringify({ ...migrationJournal, entries }),
  )

  const sqlite = new Database(join(dataDir, 'postfuchs.sqlite'))
  onTestFinished(() => {
    if (sqlite.open) sqlite.close()
  })
  migrateDatabase(sqlite, folder)
  return sqlite
}

function legacyLetters() {
  const environment = tempEnvironment()
  const sqlite = createDatabaseAt0039(environment.POSTFUCHS_DATA_DIR)
  // Insert a legacy private row with its inconsistent status intact.
  const { sql: privateInsertTrigger } = sqlite
    .prepare<[], { sql: string }>(
      `SELECT sql FROM sqlite_master
       WHERE type = 'trigger' AND name = 'document_private_skip_analysis'`,
    )
    .get()!
  sqlite.exec('DROP TRIGGER document_private_skip_analysis')
  sqlite.exec(`
    WITH letters (id, source, status, code, next_at, sent_at, trashed_at, dispatch, analyzed_at) AS (
      VALUES
        (1, 'scan', 'pending', NULL, NULL, NULL, NULL, NULL, NULL),
        (2, 'scan', 'pending', NULL, NULL, '2026-11-21T09:01:00Z', NULL, NULL, NULL),
        (3, 'scan', 'pending', NULL, NULL, NULL, '2026-11-21T09:02:00Z', NULL, NULL),
        (4, 'scan', 'error', 'rate_limit', '2026-11-21T11:00:00Z', '2026-11-21T09:01:00Z', NULL, NULL, NULL),
        (5, 'scan', 'error', 'bad_request', NULL, '2026-11-21T09:01:00Z', NULL, NULL, NULL),
        (6, 'scan', 'running', 'rate_limit', '2026-11-21T11:00:00Z', '2026-11-21T09:01:00Z', NULL, 'preparing_retry', NULL),
        (7, 'scan', 'complete', NULL, NULL, '2026-11-21T09:01:00Z', NULL, NULL, NULL),
        (8, 'privat', 'pending', NULL, NULL, '2026-11-21T09:01:00Z', NULL, NULL, NULL),
        (9, 'scan', 'error', 'billing', '2026-11-21T13:00:00Z', '2026-11-21T09:01:00Z', NULL, NULL, NULL),
        (10, 'scan', 'error', 'auth', '2026-11-21T13:01:00Z', '2026-11-21T09:01:00Z', NULL, NULL, NULL),
        (11, 'scan', 'error', 'model_unavailable', '2026-11-21T13:02:00Z', '2026-11-21T09:01:00Z', NULL, NULL, NULL),
        (12, 'scan', 'pending', NULL, NULL, NULL, NULL, NULL, NULL),
        (13, 'scan', 'pending', NULL, NULL, NULL, NULL, NULL, '2026-11-21T08:03:00Z')
    )
    INSERT INTO document (id, sha256, source, original_file_name, original_path,
        received_at, created_at, updated_at, ocr_text, ocr_status, analysis_status,
        analysis_error_code, analysis_next_attempt_at, analysis_released_at,
        analysis_sent_at, deleted_at, analysis_dispatch, analyzed_at)
      SELECT id, 'test-hash-' || id, source, 'test.pdf', 'test.pdf',
        '2026-11-21 08:00:00', '2026-11-21 08:00:01', '2026-11-21 09:02:00',
        'Erfundener Brieftext', 'complete', status, code, next_at,
        '2026-11-21T09:00:00Z', sent_at, trashed_at, dispatch, analyzed_at
      FROM letters;
    INSERT INTO analysis_run (id, document_id, started_at, finished_at, provider, outcome, error_code)
      VALUES
        (1, 3, '2026-11-21T08:01:00Z', '2026-11-21T08:01:01Z', 'openai', 'complete', NULL),
        (2, 12, '2026-11-21T08:02:00Z', '2026-11-21T08:02:01Z', 'openai', 'error', 'file_missing');
  `)
  sqlite.exec(privateInsertTrigger)
  return { sqlite, environment }
}

it('migration 0040 holds previously sent scans that would be sent automatically', () => {
  const { sqlite } = legacyLetters()
  expect(migrateDatabase(sqlite)).toEqual({ heldForClick: 5 })
  expect(migrateDatabase(sqlite)).toEqual({ heldForClick: 0 })
  const pending = {
    source: 'scan',
    legacy: 0,
    original_file_name: 'test.pdf',
    original_path: 'test.pdf',
    ocr_path: null,
    page_count: null,
    received_at: '2026-11-21 08:00:00',
    letter_date: null,
    doc_type: null,
    sender_id: null,
    sender_name_read: null,
    creditor_id: null,
    creditor_name_read: null,
    case_id: null,
    summary: null,
    customer_number: null,
    contract_number: null,
    file_number: null,
    invoice_number: null,
    subject: null,
    uncertain_fields: '[]',
    ocr_text: 'Erfundener Brieftext',
    ocr_status: 'complete',
    processing_error: null,
    quality_warning: null,
    analysis_status: 'pending',
    analysis_attempts: 0,
    analysis_next_attempt_at: null,
    analysis_error_code: null,
    analyzed_at: null,
    origin: 'ai',
    user_fields: '[]',
    deleted_at: null,
    deleted_by_account_id: null,
    purge_started_at: null,
    rescanned_at: null,
    created_at: '2026-11-21 08:00:01',
    updated_at: '2026-11-21 09:02:00',
    letter_date_from_arrival: null,
    payment_dismissed_at: null,
    crossed_hint_dismissed_at: null,
    creditor_name_used: 0,
    analysis_released_at: '2026-11-21T09:00:00Z',
    analysis_sent_at: '2026-11-21T09:01:00Z',
    held_page_count: null,
    page_limit_released_at: null,
    ocr_sha256: null,
    analysis_dispatch: null,
    analysis_dispatch_provider: null,
    analysis_dispatch_model: null,
    analysis_revision: 0,
  }
  const held = {
    ...pending,
    analysis_status: 'error',
    analysis_error_code: 'request_interrupted',
    analysis_released_at: null,
  }
  expect(sqlite.prepare('SELECT * FROM document ORDER BY id').all()).toEqual([
    { ...pending, id: 1, sha256: 'test-hash-1', analysis_sent_at: null },
    { ...held, id: 2, sha256: 'test-hash-2' },
    {
      ...held,
      id: 3,
      sha256: 'test-hash-3',
      analysis_sent_at: null,
      deleted_at: '2026-11-21T09:02:00Z',
    },
    { ...held, id: 4, sha256: 'test-hash-4' },
    {
      ...pending,
      id: 5,
      sha256: 'test-hash-5',
      analysis_status: 'error',
      analysis_error_code: 'bad_request',
    },
    { ...held, id: 6, sha256: 'test-hash-6' },
    { ...pending, id: 7, sha256: 'test-hash-7', analysis_status: 'complete' },
    { ...pending, id: 8, sha256: 'test-hash-8', source: 'privat' },
    {
      ...pending,
      id: 9,
      sha256: 'test-hash-9',
      analysis_status: 'error',
      analysis_error_code: 'billing',
      analysis_next_attempt_at: '2026-11-21T13:00:00Z',
    },
    {
      ...pending,
      id: 10,
      sha256: 'test-hash-10',
      analysis_status: 'error',
      analysis_error_code: 'auth',
      analysis_next_attempt_at: '2026-11-21T13:01:00Z',
    },
    {
      ...pending,
      id: 11,
      sha256: 'test-hash-11',
      analysis_status: 'error',
      analysis_error_code: 'model_unavailable',
      analysis_next_attempt_at: '2026-11-21T13:02:00Z',
    },
    { ...pending, id: 12, sha256: 'test-hash-12', analysis_sent_at: null },
    {
      ...held,
      id: 13,
      sha256: 'test-hash-13',
      analysis_sent_at: null,
      analyzed_at: '2026-11-21T08:03:00Z',
    },
  ])
  const analysisRun = {
    provider: 'openai',
    stop_reason: null,
    model: null,
    requested_model: null,
    input_tokens: null,
    output_tokens: null,
    cache_creation_input_tokens: null,
    cache_read_input_tokens: null,
    usage_partial: 0,
  }
  expect(
    sqlite.prepare('SELECT * FROM analysis_run ORDER BY id').all(),
  ).toEqual([
    {
      ...analysisRun,
      id: 1,
      document_id: 3,
      started_at: '2026-11-21T08:01:00Z',
      finished_at: '2026-11-21T08:01:01Z',
      outcome: 'complete',
      error_code: null,
    },
    {
      ...analysisRun,
      id: 2,
      document_id: 12,
      started_at: '2026-11-21T08:02:00Z',
      finished_at: '2026-11-21T08:02:01Z',
      outcome: 'error',
      error_code: 'file_missing',
    },
  ])
})

it('only sends previously unsent waiting letters when the worker starts after migration 0040', async () => {
  const { sqlite, environment } = legacyLetters()
  migrateDatabase(sqlite)
  sqlite.exec(`
    INSERT INTO ai_settings
      (id, active_provider, analysis_automatic, analysis_delay_minutes, updated_at)
    VALUES (1, 'anthropic', 1, 0, '2026-11-21T12:00:00Z');
  `)
  const fake = fakeAnthropic(
    message(letters.info.expected),
    message(letters.info.expected),
  )
  const extractor = createExtractor('anthropic', {
    apiKey: new Secret(dummyKey),
    model: defaultModels.anthropic,
    fetch: fake.fetch,
  })
  const worker = createAnalysisWorker({
    db: drizzle(sqlite, { schema }),
    config: loadConfig(environment),
    getExtractor: () => extractor,
    readPdf: async () => createTextPdf(letters.info.lines),
    now: () => new Date('2026-11-21T12:00:00.000Z'),
    logger: { info: () => undefined },
  })

  try {
    worker.start()
    // start() queues an immediate pass before runOnce().
    expect(await worker.runOnce()).toBe(0)
    expect(fake.calls).toHaveLength(2)
    expect(
      sqlite
        .prepare('SELECT document_id, outcome FROM analysis_run ORDER BY id')
        .all(),
    ).toEqual([
      { document_id: 3, outcome: 'complete' },
      { document_id: 12, outcome: 'error' },
      { document_id: 1, outcome: 'complete' },
      { document_id: 12, outcome: 'complete' },
    ])
    expect(
      sqlite
        .prepare(
          'SELECT id FROM document WHERE analysis_error_code = ? ORDER BY id',
        )
        .all('request_interrupted'),
    ).toEqual([{ id: 2 }, { id: 3 }, { id: 4 }, { id: 6 }, { id: 13 }])
  } finally {
    await worker.stop()
  }
})

it('keeps waiting letters behind an existing billing hold after migration 0040', async () => {
  const environment = tempEnvironment()
  const sqlite = createDatabaseAt0039(environment.POSTFUCHS_DATA_DIR)
  sqlite.exec(`
    INSERT INTO document (id, sha256, source, original_file_name, original_path,
        received_at, ocr_text, ocr_status, analysis_status, analysis_error_code,
        analysis_attempts, analysis_next_attempt_at, analysis_sent_at)
    VALUES
      (1, 'test-hash-1', 'scan', 'test.pdf', 'a.pdf', '2026-11-21T09:00:00.000Z',
        'Erfundener Brief A', 'complete', 'error', 'billing', 1,
        '2026-11-21T12:00:00.000Z', '2026-11-21T11:59:00.000Z'),
      (2, 'test-hash-2', 'scan', 'test.pdf', 'b.pdf', '2026-11-21T08:00:00.000Z',
        'Erfundener Brief B', 'complete', 'pending', NULL, 0, NULL, NULL);
    INSERT INTO analysis_run (id, document_id, started_at, finished_at,
        provider, model, outcome, error_code)
    VALUES (1, 1, '2026-11-21T11:59:00.000Z', '2026-11-21T11:59:00.000Z',
        'anthropic', 'claude-opus-5-5', 'error', 'billing');
    INSERT INTO ai_settings
      (id, active_provider, analysis_automatic, analysis_delay_minutes, updated_at)
    VALUES (1, 'anthropic', 1, 0, '2026-11-21T12:00:00.000Z');
  `)

  const migration = migrateDatabase(sqlite)
  const db = drizzle(sqlite, { schema })
  const fake = fakeAnthropic(apiError(402, 'billing_error'))
  const extractor = createExtractor('anthropic', {
    apiKey: new Secret(dummyKey),
    model: 'claude-opus-5-5',
    fetch: fake.fetch,
  })
  const worker = createAnalysisWorker({
    db,
    config: loadConfig(environment),
    getExtractor: () => extractor,
    readPdf: async () => createTextPdf(letters.info.lines),
    now: () => new Date('2026-11-21T12:00:00.000Z'),
    logger: { info: () => undefined },
  })

  try {
    worker.start()
    expect(await worker.runOnce()).toBe(0)
    expect(fake.calls.map(({ url, method }) => ({ url, method }))).toEqual([
      {
        url: 'https://api.anthropic.com/v1/messages',
        method: 'POST',
      },
    ])
    expect(
      sqlite
        .prepare('SELECT document_id, error_code FROM analysis_run ORDER BY id')
        .all(),
    ).toEqual([
      { document_id: 1, error_code: 'billing' },
      { document_id: 1, error_code: 'billing' },
    ])
    expect(
      sqlite
        .prepare(
          'SELECT id, analysis_status, analysis_sent_at FROM document ORDER BY id',
        )
        .all(),
    ).toEqual([
      {
        id: 1,
        analysis_status: 'error',
        analysis_sent_at: '2026-11-21T12:00:00.000Z',
      },
      { id: 2, analysis_status: 'pending', analysis_sent_at: null },
    ])
    expect(migration).toEqual({ heldForClick: 0 })
    expect(analysisHold(db, extractor)).toEqual({
      reason: 'billing',
      documentId: 1,
      run: 2,
    })
  } finally {
    await worker.stop()
  }
})

it('logs the number of letters held by migration 0040 once, without letter details', async () => {
  const config = loadConfig({ ...tempEnvironment(), LOG_LEVEL: 'info' })
  const sqlite = createDatabaseAt0039(config.dataDir)
  sqlite.exec(`
    INSERT INTO document (id, sha256, source, original_file_name, original_path,
        ocr_text, analysis_status, analysis_sent_at)
    VALUES (826143, 'test-hash', 'scan', 'erfundener-update-brief.pdf', 'test.pdf',
        'Erfundener Text für den Brief beim Update', 'pending', '2026-11-21T09:01:00Z');
  `)
  sqlite.close()

  async function startupLog() {
    const logs: string[] = []
    const app = buildApp(
      config,
      { enabled: false },
      {
        analysis: { start: false },
        logStream: new Writable({
          write(chunk: Buffer, _encoding, callback) {
            logs.push(chunk.toString())
            callback()
          },
        }),
      },
    )
    try {
      await app.ready()
    } finally {
      await app.close()
    }
    return logs
      .join('')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((entry) => entry.code === 'ANALYSIS_HELD_AFTER_UPDATE')
  }

  expect(await startupLog()).toEqual([
    {
      level: 30,
      time: expect.any(Number),
      pid: expect.any(Number),
      hostname: expect.any(String),
      code: 'ANALYSIS_HELD_AFTER_UPDATE',
      count: 1,
      msg: 'Nach dem Update warten Briefe auf einen Klick auf „Erneut versuchen“.',
    },
  ])
  expect(await startupLog()).toEqual([])
})
