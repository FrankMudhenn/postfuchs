import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import Fastify from 'fastify'
import { expect, it, onTestFinished } from 'vitest'
import migrationJournal from '../drizzle/meta/_journal.json' with { type: 'json' }
import { tempEnvironment } from './fixtures.js'
import { setTimeZone, timeZone } from '../src/calendar.js'
import { migrateDatabase, openDatabase } from '../src/database.js'
import {
  analysisRuns,
  deletedAnalysisRuns,
  documents,
} from '../src/db/schema.js'
import {
  analysisCostOverview,
  documentAnalysisCost,
} from '../src/analysis/costs.js'
import { purgeLetters } from '../src/trash/trash.js'

const now = new Date('2026-11-28T12:00:00Z')
const sonnetUsage = {
  provider: 'anthropic',
  model: 'claude-sonnet-5-5',
  inputTokens: 10000,
  outputTokens: 2000,
} as const

it('keeps unpriced legacy runs visible after upgrading from migration 0032', () => {
  const { POSTFUCHS_DATA_DIR: dataDir } = tempEnvironment()
  const staged = join(dataDir, 'migration-0032')
  mkdirSync(join(staged, 'meta'), { recursive: true })
  const entries = migrationJournal.entries.filter(({ idx }) => idx <= 32)
  writeFileSync(
    join(staged, 'meta', '_journal.json'),
    JSON.stringify({ ...migrationJournal, entries }),
  )
  for (const { tag } of entries) {
    copyFileSync(
      new URL(`../drizzle/${tag}.sql`, import.meta.url),
      join(staged, `${tag}.sql`),
    )
  }
  const older = new Database(join(dataDir, 'postfuchs.sqlite'))
  try {
    migrateDatabase(older, staged)
    older.exec(`
      INSERT INTO document (id, sha256, source, original_file_name, original_path)
      VALUES (1, '${'0'.repeat(64)}', 'scan', 'test.pdf', 'test.pdf');
      INSERT INTO analysis_run (document_id, started_at, provider, outcome, error_code)
      VALUES
        (1, '2026-11-20T12:00:00Z', 'anthropic', 'error', 'invalid_output'),
        (1, '2026-11-20T12:01:00Z', 'anthropic', 'error', 'network'),
        (1, '2026-11-20T12:02:00Z', 'anthropic', 'error', 'file_missing'),
        (1, '2026-11-20T12:03:00Z', 'anthropic', 'error', 'auth');
      INSERT INTO deleted_analysis_run (month, provider)
      VALUES ('2026-11', 'anthropic');
    `)
  } finally {
    older.close()
  }
  const { sqlite } = openDatabase(dataDir)
  onTestFinished(() => {
    sqlite.close()
  })

  expect(documentAnalysisCost(sqlite, 1)).toEqual({
    knownMicroUsd: 0,
    unknownRuns: 2,
    runs: 4,
    pricedRuns: 0,
  })
  expect(analysisCostOverview(sqlite, now).months).toEqual([
    {
      month: '2026-11',
      providers: [
        {
          provider: 'anthropic',
          cost: {
            knownMicroUsd: 0,
            unknownRuns: 3,
            runs: 5,
            pricedRuns: 0,
          },
        },
      ],
    },
  ])
})

function setup() {
  const { POSTFUCHS_DATA_DIR: dataDir, POSTFUCHS_ARCHIVE_DIR: archiveDir } =
    tempEnvironment()
  mkdirSync(dataDir)
  const database = openDatabase(dataDir)
  const { db, sqlite } = database
  const previousZone = timeZone()
  onTestFinished(() => {
    sqlite.close()
    setTimeZone(previousZone)
  })
  setTimeZone('Europe/Berlin')

  function letter(
    id: number,
    fields: Partial<typeof documents.$inferInsert> = {},
  ) {
    const sha256 = id.toString(16).padStart(64, '0')
    db.insert(documents)
      .values({
        id,
        sha256,
        originalFileName: 'test.pdf',
        originalPath: `2026/11/${sha256}/original.pdf`,
        source: 'scan',
        ...fields,
      })
      .run()
    return id
  }

  function insertRuns(...runs: (typeof analysisRuns.$inferInsert)[]) {
    db.insert(analysisRuns).values(runs).run()
  }

  return { database, sqlite, archiveDir, letter, insertRuns }
}

it('assigns runs on either side of midnight to their Berlin months', () => {
  const { sqlite, letter, insertRuns } = setup()
  const documentId = letter(1)
  insertRuns(
    { documentId, startedAt: '2026-10-31T22:59:00.000Z', ...sonnetUsage },
    { documentId, startedAt: '2026-10-31T23:01:00.000Z', ...sonnetUsage },
  )

  expect(analysisCostOverview(sqlite, now).months).toEqual([
    {
      month: '2026-11',
      providers: [
        {
          provider: 'anthropic',
          cost: {
            knownMicroUsd: 40000,
            unknownRuns: 0,
            runs: 1,
            pricedRuns: 1,
          },
        },
      ],
    },
    {
      month: '2026-10',
      providers: [
        {
          provider: 'anthropic',
          cost: {
            knownMicroUsd: 40000,
            unknownRuns: 0,
            runs: 1,
            pricedRuns: 1,
          },
        },
      ],
    },
  ])
})

it('totals usage by provider, including runs of trashed and private letters', () => {
  const { sqlite, letter, insertRuns } = setup()
  const active = letter(1)
  const trashed = letter(2, { deletedAt: '2026-11-24T12:00:00.000Z' })
  const privateLetter = letter(3, { source: 'privat' })
  const startedAt = '2026-11-20T12:00:00.000Z'
  insertRuns(
    {
      documentId: active,
      startedAt,
      provider: 'openai',
      model: 'gpt-6.2-sol',
      inputTokens: 50000,
      outputTokens: 3000,
      cacheReadInputTokens: 40000,
    },
    { documentId: active, startedAt, ...sonnetUsage, provider: null },
    { documentId: trashed, startedAt, ...sonnetUsage },
    {
      documentId: privateLetter,
      startedAt,
      ...sonnetUsage,
      usagePartial: true,
      outcome: 'discarded',
    },
  )

  expect(analysisCostOverview(sqlite, now).months).toEqual([
    {
      month: '2026-11',
      providers: [
        {
          provider: 'anthropic',
          cost: {
            knownMicroUsd: 80000,
            unknownRuns: 1,
            runs: 3,
            pricedRuns: 2,
          },
        },
        {
          provider: 'openai',
          cost: {
            knownMicroUsd: 54000,
            unknownRuns: 0,
            runs: 1,
            pricedRuns: 1,
          },
        },
      ],
    },
  ])
})

it('keeps the cost of a permanently deleted letter without a link to the letter', async () => {
  const { database, sqlite, archiveDir, letter, insertRuns } = setup()
  mkdirSync(archiveDir)
  const documentId = letter(1, { deletedAt: '2026-11-24T12:00:00.000Z' })
  insertRuns(
    { documentId, startedAt: '2026-10-31T23:01:00.000Z', ...sonnetUsage },
    {
      documentId,
      startedAt: '2026-11-20T12:00:00.000Z',
      ...sonnetUsage,
      usagePartial: true,
    },
  )

  expect(
    await purgeLetters(database, archiveDir, [documentId], now, Fastify().log),
  ).toEqual({ count: 1 })
  expect(
    sqlite
      .prepare('SELECT count(*) FROM analysis_run WHERE document_id = ?')
      .pluck()
      .get(documentId),
  ).toBe(0)
  expect(
    sqlite
      .prepare(
        'SELECT month, usage_partial FROM deleted_analysis_run ORDER BY id',
      )
      .all(),
  ).toEqual([
    { month: '2026-11', usage_partial: 0 },
    { month: '2026-11', usage_partial: 1 },
  ])
  expect(
    sqlite
      .prepare(
        "SELECT name FROM pragma_table_xinfo('deleted_analysis_run') ORDER BY name",
      )
      .pluck()
      .all(),
  ).toEqual([
    'cache_creation_input_tokens',
    'cache_read_input_tokens',
    'id',
    'input_tokens',
    'model',
    'month',
    'output_tokens',
    'provider',
    'usage_partial',
  ])
  expect(analysisCostOverview(sqlite, now).months).toEqual([
    {
      month: '2026-11',
      providers: [
        {
          provider: 'anthropic',
          cost: {
            knownMicroUsd: 40000,
            unknownRuns: 1,
            runs: 2,
            pricedRuns: 1,
          },
        },
      ],
    },
  ])
})

it('uses the stored month and the twelve-month window for deleted runs', () => {
  const {
    database: { db },
    sqlite,
  } = setup()
  db.insert(deletedAnalysisRuns)
    .values([
      { month: '2026-11', ...sonnetUsage },
      { month: '2025-11', ...sonnetUsage },
      { month: '2026-12', ...sonnetUsage },
    ])
    .run()

  expect(analysisCostOverview(sqlite, now).months).toEqual([
    {
      month: '2026-11',
      providers: [
        {
          provider: 'anthropic',
          cost: {
            knownMicroUsd: 40000,
            unknownRuns: 0,
            runs: 1,
            pricedRuns: 1,
          },
        },
      ],
    },
  ])
})

it('includes the last twelve calendar months with runs, using the local current month', () => {
  const { sqlite, letter, insertRuns } = setup()
  const documentId = letter(1)
  insertRuns(
    { documentId, startedAt: '2025-10-02T12:00:00.000Z', ...sonnetUsage },
    { documentId, startedAt: '2025-11-30T22:59:00.000Z', ...sonnetUsage },
    { documentId, startedAt: '2025-11-30T23:01:00.000Z', ...sonnetUsage },
    { documentId, startedAt: '2026-11-30T23:01:00.000Z', ...sonnetUsage },
    { documentId, startedAt: '2026-12-31T23:01:00.000Z', ...sonnetUsage },
  )

  expect(analysisCostOverview(sqlite, now).months).toEqual([
    {
      month: '2025-12',
      providers: [
        {
          provider: 'anthropic',
          cost: {
            knownMicroUsd: 40000,
            unknownRuns: 0,
            runs: 1,
            pricedRuns: 1,
          },
        },
      ],
    },
  ])
  const berlinDecember = new Date('2026-11-30T23:02:00.000Z')
  expect(analysisCostOverview(sqlite, berlinDecember).months).toEqual([
    {
      month: '2026-12',
      providers: [
        {
          provider: 'anthropic',
          cost: {
            knownMicroUsd: 40000,
            unknownRuns: 0,
            runs: 1,
            pricedRuns: 1,
          },
        },
      ],
    },
  ])
})

it('counts every run of a letter and returns null for a letter without runs', () => {
  const { sqlite, letter, insertRuns } = setup()
  const documentId = letter(1)
  const withoutRuns = letter(2)
  const other = letter(3)
  insertRuns(
    {
      documentId,
      startedAt: '2025-10-02T12:00:00.000Z',
      ...sonnetUsage,
      outcome: 'discarded',
    },
    { documentId, startedAt: '2026-11-20T12:00:00.000Z', outcome: 'error' },
    {
      documentId: other,
      startedAt: '2026-11-20T12:00:00.000Z',
      ...sonnetUsage,
    },
  )

  expect(documentAnalysisCost(sqlite, documentId)).toEqual({
    knownMicroUsd: 40000,
    unknownRuns: 0,
    runs: 2,
    pricedRuns: 1,
  })
  expect(documentAnalysisCost(sqlite, withoutRuns)).toBeNull()
})

it('counts a run as unknown when adding it would overflow the total', () => {
  const { sqlite, letter, insertRuns } = setup()
  const documentId = letter(1)
  const startedAt = '2026-11-20T12:00:00.000Z'
  insertRuns(
    {
      documentId,
      startedAt,
      ...sonnetUsage,
      inputTokens: 0,
      // At 10 micro-dollars per output token and 0.1 per cache read token.
      outputTokens: 900_719_925_474_099,
      cacheReadInputTokens: 10,
    },
    { documentId, startedAt, ...sonnetUsage },
  )

  const expected = {
    knownMicroUsd: 9_007_199_254_740_991,
    unknownRuns: 1,
    runs: 2,
    pricedRuns: 1,
  }
  expect(documentAnalysisCost(sqlite, documentId)).toEqual(expected)
  expect(analysisCostOverview(sqlite, now).months).toEqual([
    {
      month: '2026-11',
      providers: [{ provider: 'anthropic', cost: expected }],
    },
  ])
})
