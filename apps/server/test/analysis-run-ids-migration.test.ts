// Issue #297: "Erneut versuchen" names the run of the hold, so migration 0044
// rebuilds "analysis_run" with numbers that are never handed out again, and
// keeps every run, its reference and its indexes.
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { expect, it, onTestFinished } from 'vitest'
import migrationJournal from '../drizzle/meta/_journal.json' with { type: 'json' }
import { migrateDatabase } from '../src/database.js'
import { tempEnvironment } from './fixtures.js'

it('migration 0044 keeps the runs and never hands out a freed run number again', () => {
  const { POSTFUCHS_DATA_DIR: dataDir } = tempEnvironment()
  const folder = join(dataDir, 'migrations-through-0043')
  mkdirSync(join(folder, 'meta'), { recursive: true })
  const entries = migrationJournal.entries.slice(0, 44)
  expect(entries.at(-1)?.tag).toBe('0043_sicherung_aufraeumen_grund')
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
  // Invented letters; the gap at 4 to 6 stands for runs deleted earlier.
  sqlite.exec(`
    INSERT INTO document (id, sha256, source, original_path, original_file_name,
      ocr_status, analysis_status)
    VALUES (1, 'synthetic-run-hash-1', 'scan', 'a.pdf', 'a.pdf', 'complete', 'error'),
      (2, 'synthetic-run-hash-2', 'scan', 'b.pdf', 'b.pdf', 'complete', 'complete');
    INSERT INTO analysis_run (id, document_id, started_at, finished_at, outcome,
      provider, error_code, model, input_tokens, output_tokens, usage_partial)
    VALUES (3, 1, '2026-11-20T09:00:00.000Z', '2026-11-20T09:00:01.000Z', 'error',
        'anthropic', 'billing', 'synthetic-model', NULL, NULL, 0),
      (7, 2, '2026-11-21T09:00:00.000Z', '2026-11-21T09:00:05.000Z', 'complete',
        'openai', NULL, 'synthetic-model', 1200, 300, 1);
  `)
  const runs = () =>
    sqlite
      .prepare(
        'SELECT id, document_id, started_at, finished_at, outcome, provider, error_code, model, input_tokens, output_tokens, usage_partial FROM analysis_run ORDER BY id',
      )
      .all()
  const before = runs()

  migrateDatabase(sqlite)
  expect(runs()).toEqual(before)
  expect(
    sqlite
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'analysis_run' ORDER BY name",
      )
      .pluck()
      .all(),
  ).toEqual(['analysis_run_document_idx', 'analysis_run_started_idx'])

  const newRun = () =>
    sqlite
      .prepare(
        "INSERT INTO analysis_run (document_id, started_at) VALUES (1, '2026-11-22T09:00:00.000Z')",
      )
      .run().lastInsertRowid
  expect(newRun()).toBe(8)
  sqlite.prepare('DELETE FROM analysis_run WHERE id = 8').run()
  expect(newRun()).toBe(9)
  // The run still belongs to its letter: deleting the letter takes it along.
  sqlite.prepare('DELETE FROM document WHERE id = 2').run()
  expect(
    sqlite.prepare('SELECT id FROM analysis_run ORDER BY id').pluck().all(),
  ).toEqual([3, 9])
})
