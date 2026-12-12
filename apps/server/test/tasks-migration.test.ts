import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { migrate } from 'drizzle-orm/better-sqlite3/migrator'
import { expect, it, onTestFinished } from 'vitest'
import migrationJournal from '../drizzle/meta/_journal.json' with { type: 'json' }
import { buildApp } from '../src/app.js'
import { hashPassword } from '../src/auth/passwords.js'
import { loadConfig } from '../src/config.js'
import { migrateDatabase } from '../src/database.js'
import { apiClient } from './api-client.js'
import { tempEnvironment } from './fixtures.js'
import { taskApi } from './tasks-fixture.js'

function stageOldMigrations(dataDir: string) {
  const folder = join(dataDir, 'migrations-before-tasks')
  const entries = migrationJournal.entries.slice(0, 19)
  expect(entries.at(-1)?.tag).toBe('0018_notes')
  mkdirSync(join(folder, 'meta'), { recursive: true })
  writeFileSync(
    join(folder, 'meta', '_journal.json'),
    JSON.stringify({ ...migrationJournal, entries }),
  )
  for (const { tag } of entries)
    copyFileSync(
      new URL(`../drizzle/${tag}.sql`, import.meta.url),
      join(folder, `${tag}.sql`),
    )
  return folder
}

function oldDatabase(passwordHash = 'synthetic-placeholder') {
  const config = loadConfig(tempEnvironment())
  const folder = stageOldMigrations(config.dataDir)
  const sqlite = new Database(join(config.dataDir, 'postfuchs.sqlite'))
  onTestFinished(() => {
    sqlite.close()
  })
  sqlite.pragma('foreign_keys = OFF')
  migrate(drizzle(sqlite), { migrationsFolder: folder })
  sqlite.pragma('foreign_keys = ON')
  sqlite
    .prepare(
      `
    INSERT INTO user_account (id, username, display_name, password_hash)
    VALUES (1, 'migration.test', 'Migration Test', ?)
  `,
    )
    .run(passwordHash)
  sqlite.exec(`
    INSERT INTO document (id, sha256, source, original_file_name, original_path,
      ocr_status, analysis_status)
    VALUES (7, '${'c'.repeat(64)}', 'scan', 'musterbrief.pdf', 'archiv/musterbrief.pdf',
      'complete', 'complete');
    INSERT INTO note (
      id, document_id, kind, text, occurred_at, created_at, created_by_account_id,
      follow_up_on, follow_up_done_at, follow_up_done_by_account_id, related_note_id
    ) VALUES
      (11, 7, 'telefonat', 'Rückruf abwarten', '2026-11-20T08:00:00.000Z',
        '2026-11-20T08:00:00.000Z', 1, '2026-11-25', NULL, NULL, NULL),
      (12, 7, 'notiz', 'Unterlagen nachreichen', '2026-11-18T08:00:00.000Z',
        '2026-11-18T08:00:00.000Z', 1, '2026-11-20', '2026-11-21T10:00:00.000Z', 1, NULL),
      (13, 7, 'email', 'Formular angefordert', '2026-11-22T08:00:00.000Z',
        '2026-11-22T08:00:00.000Z', 1, NULL, NULL, NULL, NULL),
      (14, 7, 'wiedervorlage', 'Wiedervorlage vom 20.11.2026 erledigt.', '2026-11-21T10:00:00.000Z',
        '2026-11-21T10:00:00.000Z', 1, NULL, NULL, NULL, 12);
  `)
  return { config, sqlite }
}

it('moves open and done follow-ups to tasks and keeps the note history and full-text index', async () => {
  const password = 'synthetic-migration-password-104'
  const { config, sqlite } = oldDatabase(await hashPassword(password))
  migrateDatabase(sqlite)

  expect(
    sqlite
      .prepare(
        `
    SELECT id, document_id, source, kind, title, due_on, status, done_at,
      done_by_account_id, note_id, created_at, created_by_account_id, user_changed_at, deleted_at
    FROM task ORDER BY id
  `,
      )
      .all(),
  ).toEqual([
    {
      id: 1,
      document_id: 7,
      source: 'nutzer',
      kind: 'wiedervorlage',
      title: '',
      due_on: '2026-11-25',
      status: 'offen',
      done_at: null,
      done_by_account_id: null,
      note_id: 11,
      created_at: '2026-11-20T08:00:00.000Z',
      created_by_account_id: 1,
      user_changed_at: null,
      deleted_at: null,
    },
    {
      id: 2,
      document_id: 7,
      source: 'nutzer',
      kind: 'wiedervorlage',
      title: '',
      due_on: '2026-11-20',
      status: 'erledigt',
      done_at: '2026-11-21T10:00:00.000Z',
      done_by_account_id: 1,
      note_id: 12,
      created_at: '2026-11-18T08:00:00.000Z',
      created_by_account_id: 1,
      user_changed_at: null,
      deleted_at: null,
    },
  ])
  expect(sqlite.prepare('SELECT id, text FROM note ORDER BY id').all()).toEqual(
    [
      { id: 11, text: 'Rückruf abwarten' },
      { id: 12, text: 'Unterlagen nachreichen' },
      { id: 13, text: 'Formular angefordert' },
      { id: 14, text: 'Wiedervorlage vom 20.11.2026 erledigt.' },
    ],
  )
  expect(
    sqlite
      .prepare(
        `
    SELECT id FROM note
    WHERE follow_up_on IS NOT NULL OR follow_up_done_at IS NOT NULL
      OR follow_up_done_by_account_id IS NOT NULL
  `,
      )
      .all(),
  ).toEqual([])
  expect(
    sqlite
      .prepare("SELECT rowid FROM note_fts WHERE note_fts MATCH 'Rückruf'")
      .pluck()
      .all(),
  ).toEqual([11])

  const app = buildApp(
    config,
    { enabled: false },
    {
      now: () => new Date('2026-11-23T11:00:00.000Z'),
    },
  )
  onTestFinished(() => app.close())
  await app.ready()
  const client = apiClient(app)
  await client.signUp('migration.test', password)
  const { entries } = await taskApi(client).history(7)
  expect(entries).toHaveLength(4)
  expect(entries.find(({ id }) => id === 11)?.followUp).toMatchObject({
    on: '2026-11-25',
    doneAt: null,
  })
  expect(entries.find(({ id }) => id === 12)?.followUp).toMatchObject({
    on: '2026-11-20',
    doneAt: '2026-11-21T10:00:00.000Z',
  })
})

it('rolls back task creation and preserves old notes if moving the follow-ups fails', () => {
  const { sqlite } = oldDatabase()
  sqlite.exec(`
    CREATE TRIGGER block_note_update BEFORE UPDATE ON note
    BEGIN SELECT RAISE(ABORT, 'test'); END;
  `)
  expect(() => migrateDatabase(sqlite)).toThrow('test')
  expect(
    sqlite
      .prepare(
        "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'task'",
      )
      .get(),
  ).toBeUndefined()
  expect(
    sqlite.prepare('SELECT follow_up_on FROM note WHERE id = 11').pluck().get(),
  ).toBe('2026-11-25')
  expect(
    sqlite.prepare('SELECT count(*) FROM __drizzle_migrations').pluck().get(),
  ).toBe(19)
})

it('leaves the old note follow-up columns unused in server code', () => {
  const sourceDir = fileURLToPath(new URL('../src/', import.meta.url))
  const schemaFile = join('db', 'schema.ts')
  const oldSqlColumns = /\bfollow_up_(?:on|done_at|done_by_account_id)\b/giu
  const oldDrizzleFields =
    /\bnotes\s*(?:\.\s*|\[\s*['"])(?:followUpOn|followUpDoneAt|followUpDoneByAccountId)\b/gu
  const matches = readdirSync(sourceDir, {
    recursive: true,
    withFileTypes: true,
  })
    .filter((entry) => entry.isFile())
    .flatMap((entry) => {
      const path = join(entry.parentPath, entry.name)
      const file = relative(sourceDir, path)
      if (file === schemaFile) return []
      const code = readFileSync(path, 'utf8')
        .split(/\r?\n/u)
        .map((line) => (/^\s*(?:\/\/|\/\*|\*)/u.test(line) ? '' : line))
        .join('\n')
      return [oldSqlColumns, oldDrizzleFields].flatMap((pattern) =>
        Array.from(code.matchAll(pattern), (match) => {
          const line = code.slice(0, match.index).split('\n').length
          return `${file}:${line}: ${match[0]}`
        }),
      )
    })
  expect(matches).toEqual([])
})
