import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { expect, it, onTestFinished } from 'vitest'
import migrationJournal from '../drizzle/meta/_journal.json' with { type: 'json' }
import { migrateDatabase } from '../src/database.js'
import { tempEnvironment } from './fixtures.js'

it.each([
  {
    keepDays: 14,
    expected: { keep_count: 14, keep_weeks: 4, keep_months: 12, keep_years: 3 },
  },
  {
    keepDays: 1,
    expected: { keep_count: 1, keep_weeks: 4, keep_months: 12, keep_years: 3 },
  },
])(
  'migration 0042 keeps a saved count of $keepDays days and adds the other tiers',
  ({ keepDays, expected }) => {
    const { POSTFUCHS_DATA_DIR: dataDir } = tempEnvironment()
    const folder = join(dataDir, 'migrations-through-0041')
    mkdirSync(join(folder, 'meta'), { recursive: true })
    const entries = migrationJournal.entries.slice(0, 42)
    expect(entries.at(-1)?.tag).toBe('0041_vorgang_kennung')
    for (const { tag } of entries)
      copyFileSync(
        new URL(`../drizzle/${tag}.sql`, import.meta.url),
        join(folder, `${tag}.sql`),
      )
    writeFileSync(
      join(folder, 'meta', '_journal.json'),
      JSON.stringify({ ...migrationJournal, entries }),
    )

    const sqlite = new Database(join(dataDir, 'postfuchs.sqlite'))
    onTestFinished(() => {
      sqlite.close()
    })
    migrateDatabase(sqlite, folder)
    sqlite
      .prepare(
        "INSERT INTO backup_settings (id, keep_count, updated_at) VALUES (1, ?, '2026-11-23T03:00:00.000Z')",
      )
      .run(keepDays)
    sqlite.exec(`
      INSERT INTO backup_run (id, target, trigger, status, started_at, finished_at)
      VALUES
        (1, 'ordner', 'zeitplan', 'success', '2026-11-22T03:00:00.000Z', '2026-11-22T03:00:01.000Z'),
        (2, 'ordner', 'zeitplan', 'failed', '2026-11-23T03:00:00.000Z', '2026-11-23T03:00:01.000Z');
    `)

    migrateDatabase(sqlite)
    expect(
      sqlite
        .prepare(
          'SELECT keep_count, keep_weeks, keep_months, keep_years FROM backup_settings',
        )
        .all(),
    ).toEqual([expected])
    expect(
      sqlite.prepare('SELECT id, prune_held FROM backup_run ORDER BY id').all(),
    ).toEqual([
      { id: 1, prune_held: 0 },
      { id: 2, prune_held: 0 },
    ])
  },
)
