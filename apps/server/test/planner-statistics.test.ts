import { join } from 'node:path'
import Database from 'better-sqlite3'
import { expect, it, onTestFinished, vi } from 'vitest'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { migrationHistory, openDatabase } from '../src/database.js'
import {
  startPlannerStatistics,
  updatePlannerStatistics,
} from '../src/planner-statistics.js'
import { tempEnvironment } from './fixtures.js'

const paymentSenderQuery = `
SELECT DISTINCT s.id, s.name
  FROM (SELECT * FROM payment
  WHERE status = 'bezahlt' OR document_id IN (SELECT id FROM document WHERE deleted_at IS NULL)) p
  LEFT JOIN (SELECT * FROM document WHERE deleted_at IS NULL) d ON d.id = p.document_id
  JOIN "case" c ON c.id = p.case_id
  JOIN sender s ON s.id = coalesce(d.sender_id, p.deleted_letter_sender_id, c.sender_id)
  WHERE p.status IN ('bezahlt','nicht_zu_bezahlen', 'altbestand')
  ORDER BY s.name COLLATE NOCASE
`

function insertDocuments(
  sqlite: Database.Database,
  first: number,
  last: number,
) {
  sqlite
    .prepare(
      `
      WITH RECURSIVE n(i) AS (SELECT ? UNION ALL SELECT i+1 FROM n WHERE i < ?)
      INSERT INTO "case" (title, sender_id) SELECT 'C'||i, 1 + i % 20 FROM n
    `,
    )
    .run(first, last)
  sqlite
    .prepare(
      `
      WITH RECURSIVE n(i) AS (SELECT ? UNION ALL SELECT i+1 FROM n WHERE i < ?)
      INSERT INTO document (sha256, source, original_file_name, original_path, sender_id, case_id, deleted_at)
        SELECT printf('%064d', i), 'upload', 'f'||i||'.pdf', 'p/'||i, 1 + i % 20, i,
               CASE WHEN i % 100 = 0 THEN '2026-01-01T00:00:00Z' END FROM n
    `,
    )
    .run(first, last)
}

function seedSenders(sqlite: Database.Database) {
  sqlite.exec(`
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i < 20)
    INSERT INTO sender (name, normalized_name) SELECT 'S'||i, 's'||i FROM n;
  `)
}

function seedPayments(sqlite: Database.Database) {
  seedSenders(sqlite)
  insertDocuments(sqlite, 1, 50)
  sqlite.exec(`
    INSERT INTO payment (case_id, document_id, amount_cents, recipient, status)
      SELECT id, id, 100, 'R', CASE WHEN id % 2 = 0 THEN 'bezahlt' ELSE 'offen' END FROM document;
  `)
}

function paymentSenderPlan(sqlite: Database.Database) {
  return sqlite
    .prepare<[], { detail: string }>(`EXPLAIN QUERY PLAN ${paymentSenderQuery}`)
    .all()
    .map(({ detail }) => detail)
}

function documentSenderStat(sqlite: Database.Database) {
  return sqlite
    .prepare<[], { stat: string }>(
      "SELECT stat FROM sqlite_stat1 WHERE idx = 'document_sender_idx'",
    )
    .get()?.stat
}

it('updates planner statistics and improves the payment sender plan at server startup', async () => {
  const config = loadConfig(tempEnvironment())
  const { sqlite } = openDatabase(config.dataDir)
  try {
    seedPayments(sqlite)
  } finally {
    sqlite.close()
  }

  const dbPath = join(config.dataDir, 'postfuchs.sqlite')
  const before = new Database(dbPath, { readonly: true })
  try {
    expect(
      before
        .prepare("SELECT name FROM sqlite_schema WHERE name = 'sqlite_stat1'")
        .get(),
    ).toBeUndefined()
    const plan = paymentSenderPlan(before)
    expect(plan).toContain('MATERIALIZE d')
    expect(plan[plan.indexOf('MATERIALIZE d') + 1]).toBe(
      'SEARCH document USING INDEX document_deleted_idx (deleted_at=?)',
    )
  } finally {
    before.close()
  }

  const app = buildApp(
    config,
    { enabled: false },
    {
      now: () => new Date('2026-01-01T00:00:00Z'),
    },
  )
  onTestFinished(() => app.close())
  await app.ready()

  const after = new Database(dbPath, { readonly: true })
  onTestFinished(() => {
    after.close()
  })
  expect(documentSenderStat(after)).toBe('50 3')
  const stat4Exists = after
    .prepare("SELECT name FROM sqlite_schema WHERE name = 'sqlite_stat4'")
    .get()
  const histogramRows = stat4Exists
    ? after.prepare('SELECT count(*) FROM sqlite_stat4').pluck().get()
    : 0
  expect(histogramRows).toBe(0)
  const plan = paymentSenderPlan(after)
  expect(plan).toContain('MATERIALIZE d')
  expect(plan[plan.indexOf('MATERIALIZE d') + 1]).toBe('SCAN document')
  expect(plan).not.toContain(
    'SEARCH document USING INDEX document_deleted_idx (deleted_at=?)',
  )
})

it('refreshes statistics at the interval until stopped', () => {
  const { dataDir } = loadConfig(tempEnvironment())
  const { sqlite } = openDatabase(dataDir)
  onTestFinished(() => {
    sqlite.close()
  })
  seedPayments(sqlite)

  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  const stop = startPlannerStatistics(sqlite, { warn: vi.fn() })
  onTestFinished(stop)
  expect(documentSenderStat(sqlite)).toBe('50 3')

  insertDocuments(sqlite, 51, 1050)
  vi.advanceTimersByTime(3_599_999)
  expect(documentSenderStat(sqlite)).toBe('50 3')
  vi.advanceTimersByTime(1)
  expect(documentSenderStat(sqlite)).toBe('1050 53')

  stop()
  stop()
  insertDocuments(sqlite, 1051, 21_050)
  vi.advanceTimersByTime(3_600_000)
  expect(documentSenderStat(sqlite)).toBe('1050 53')
})

it('logs only a code when the periodic update fails and tries again at the next interval', () => {
  const { dataDir } = loadConfig(tempEnvironment())
  const { sqlite } = openDatabase(dataDir)
  onTestFinished(() => {
    if (sqlite.open) sqlite.close()
  })
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  const warn = vi.fn()
  const stop = startPlannerStatistics(sqlite, { warn })
  onTestFinished(stop)
  expect(warn).not.toHaveBeenCalled()
  sqlite.close()

  expect(() => vi.advanceTimersByTime(3_600_000)).not.toThrow()
  expect(warn).toHaveBeenCalledExactlyOnceWith(
    { code: 'PLANNER_STATISTICS_FAILED', error: undefined },
    'Die Abfragestatistik konnte nicht aktualisiert werden.',
  )
  expect(() => vi.advanceTimersByTime(3_600_000)).not.toThrow()
  expect(warn).toHaveBeenCalledTimes(2)
})

it('counts all documents for index statistics with skewed deletion dates', () => {
  const { dataDir } = loadConfig(tempEnvironment())
  const { sqlite } = openDatabase(dataDir)
  onTestFinished(() => {
    sqlite.close()
  })
  seedSenders(sqlite)
  insertDocuments(sqlite, 1, 25_000)
  updatePlannerStatistics(sqlite)

  expect(documentSenderStat(sqlite)).toBe('25000 1250')
  // The 24,750 NULLs and 250 identical timestamps make two distinct values.
  // The average is 25,000 / 2 = 12,500 rows per value.
  expect(
    sqlite
      .prepare(
        "SELECT stat FROM sqlite_stat1 WHERE idx = 'document_deleted_idx'",
      )
      .pluck()
      .get(),
  ).toBe('25000 12500')
})

it('passes the migration history and integrity checks with statistics present', () => {
  const { dataDir } = loadConfig(tempEnvironment())
  const { sqlite } = openDatabase(dataDir)
  onTestFinished(() => {
    sqlite.close()
  })
  seedPayments(sqlite)
  updatePlannerStatistics(sqlite)

  expect(documentSenderStat(sqlite)).toBe('50 3')
  expect(migrationHistory(sqlite).problem).toBeNull()
  expect(sqlite.pragma('integrity_check', { simple: true })).toBe('ok')
})
