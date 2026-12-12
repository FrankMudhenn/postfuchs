import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { expect, it, onTestFinished } from 'vitest'
import migrationJournal from '../drizzle/meta/_journal.json' with { type: 'json' }
import { migrateDatabase } from '../src/database.js'
import { tempEnvironment } from './fixtures.js'

it('migration 0048 keeps existing history text searchable and leaves event columns null', () => {
  const { POSTFUCHS_DATA_DIR: dataDir } = tempEnvironment()
  const folder = join(dataDir, 'migrations-through-0047')
  mkdirSync(join(folder, 'meta'), { recursive: true })
  const entries = migrationJournal.entries.slice(0, 48)
  expect(entries.at(-1)?.tag).toBe('0047_haushalt_sprache')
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
  sqlite.exec(`
    INSERT INTO user_account (id, username, display_name, password_hash)
    VALUES (1, 'migration.test', 'Migration Test', 'synthetic-placeholder');
    INSERT INTO document (id, sha256, source, original_file_name, original_path)
    VALUES (7, '${'e'.repeat(64)}', 'scan', 'musterbrief.pdf', 'archiv/musterbrief.pdf');
    INSERT INTO note (id, document_id, kind, text, occurred_at, created_at, created_by_account_id)
    VALUES
      (11, 7, 'notiz', 'Rückruf erbeten.', '2026-11-22T11:00:00.000Z', '2026-11-22T11:00:00.000Z', 1),
      (12, 7, 'verarbeitung', 'Trotz 51 Seiten zur Verarbeitung freigegeben.',
        '2026-11-22T11:05:00.000Z', '2026-11-22T11:05:00.000Z', 1);
  `)
  const search = sqlite
    .prepare('SELECT rowid FROM note_fts WHERE note_fts MATCH ? ORDER BY rowid')
    .pluck()
  expect(search.all('Rückruf OR freigegeben')).toEqual([11, 12])

  migrateDatabase(sqlite)

  expect(
    sqlite
      .prepare('SELECT id, text, event, event_params FROM note ORDER BY id')
      .all(),
  ).toEqual([
    { id: 11, text: 'Rückruf erbeten.', event: null, event_params: null },
    {
      id: 12,
      text: 'Trotz 51 Seiten zur Verarbeitung freigegeben.',
      event: null,
      event_params: null,
    },
  ])
  expect(search.all('Rückruf OR freigegeben')).toEqual([11, 12])
})
