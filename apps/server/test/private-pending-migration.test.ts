// Issue #162, finding 7: a private letter stored before migration 0002 kept
// the default analysis status 'pending' and showed as waiting forever.
// Migration 0039 moves exactly that status to 'skipped'; private letters with
// any other status, and letters from the scanner, keep theirs.
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { migrate } from 'drizzle-orm/better-sqlite3/migrator'
import { expect, it, onTestFinished } from 'vitest'
import { loadConfig } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import { tempEnvironment } from './fixtures.js'
import { stageMigrations } from './stage-migrations.js'

it('moves only waiting private letters of an old database to skipped', () => {
  const { dataDir } = loadConfig(tempEnvironment())
  // Before the private letter triggers of 0002 existed.
  const migrationsFolder = stageMigrations(dataDir, 2, '0001_document_fts')
  const old = new Database(join(dataDir, 'postfuchs.sqlite'))
  try {
    migrate(drizzle(old), { migrationsFolder })
    const insert = old.prepare(
      `INSERT INTO document (id, sha256, source, original_file_name, original_path, ocr_status, analysis_status)
       VALUES (?, ?, ?, ?, ?, 'complete', ?)`,
    )
    // Invented letters.
    for (const [id, source, status] of [
      [1, 'privat', 'pending'],
      [2, 'privat', 'complete'],
      [3, 'privat', 'error'],
      [4, 'privat', 'running'],
      [5, 'privat', 'skipped'],
      [6, 'scan', 'pending'],
      [7, 'privat', 'pending'],
    ] as const)
      insert.run(
        id,
        `${'0'.repeat(63)}${id}`,
        source,
        `brief-${id}.pdf`,
        `archiv/brief-${id}.pdf`,
        status,
      )
  } finally {
    old.close()
  }

  const { sqlite } = openDatabase(dataDir)
  onTestFinished(() => {
    sqlite.close()
  })
  expect(
    sqlite
      .prepare(
        'SELECT id, source, analysis_status AS status FROM document ORDER BY id',
      )
      .all(),
  ).toEqual([
    { id: 1, source: 'privat', status: 'skipped' },
    { id: 2, source: 'privat', status: 'complete' },
    { id: 3, source: 'privat', status: 'error' },
    { id: 4, source: 'privat', status: 'running' },
    { id: 5, source: 'privat', status: 'skipped' },
    { id: 6, source: 'scan', status: 'pending' },
    { id: 7, source: 'privat', status: 'skipped' },
  ])
})
