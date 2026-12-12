import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { migrate } from 'drizzle-orm/better-sqlite3/migrator'
import { expect, it, onTestFinished } from 'vitest'
import migrationJournal from '../drizzle/meta/_journal.json' with { type: 'json' }
import { loadConfig } from '../src/config.js'
import { isDatabaseCurrent, openDatabase } from '../src/database.js'
import { documents, payments, userAccounts } from '../src/db/schema.js'
import { tempEnvironment } from './fixtures.js'

it('preserves existing account and payment references when upgrading to soft deletion', () => {
  const { dataDir } = loadConfig(tempEnvironment())
  const dbPath = join(dataDir, 'postfuchs.sqlite')
  const migrationsFolder = join(dataDir, 'old-migrations')
  const entries = migrationJournal.entries.slice(0, 4) // everything before the login migration
  mkdirSync(join(migrationsFolder, 'meta'), { recursive: true })
  writeFileSync(
    join(migrationsFolder, 'meta', '_journal.json'),
    JSON.stringify({ ...migrationJournal, entries }),
  )
  for (const { tag } of entries) {
    copyFileSync(
      new URL(`../drizzle/${tag}.sql`, import.meta.url),
      join(migrationsFolder, `${tag}.sql`),
    )
  }

  const old = new Database(dbPath)
  try {
    old.pragma('foreign_keys = ON')
    migrate(drizzle(old), { migrationsFolder })
    old.exec(`
      INSERT INTO user_account (id, username, password_hash, display_name)
        VALUES (42, 'Test', 'synthetic-placeholder', 'Test');
      INSERT INTO "case" (id, title) VALUES (1, 'Testfall');
      INSERT INTO document (id, sha256, source, original_file_name, original_path)
        VALUES (1, '${'0'.repeat(64)}', 'privat', 'test.pdf', 'test.pdf');
      INSERT INTO payment (id, case_id, document_id, amount_cents, recipient, paid_by_account_id)
        VALUES (1, 1, 1, 100, 'Testempfänger', 42);
    `)
  } finally {
    old.close()
  }

  const { db, sqlite } = openDatabase(dataDir)
  onTestFinished(() => {
    sqlite.close()
  })
  expect(
    db
      .select({
        username: userAccounts.username,
        deletedAt: userAccounts.deletedAt,
      })
      .from(userAccounts)
      .get(),
  ).toEqual({ username: 'test', deletedAt: null })
  db.update(userAccounts)
    .set({ deletedAt: '2026-11-21T12:00:00.000Z' })
    .where(eq(userAccounts.id, 42))
    .run()
  db.insert(userAccounts)
    .values({
      username: 'test',
      displayName: 'Test',
      passwordHash: 'synthetic-placeholder',
    })
    .run()
  expect(
    db.select({ accountId: payments.paidByAccountId }).from(payments).get(),
  ).toEqual({ accountId: 42 })
  expect(sqlite.pragma('foreign_key_check')).toEqual([])
})

it('migrates a fresh database and keeps the FTS5 index in sync', () => {
  const { dataDir } = loadConfig(tempEnvironment())
  const dbPath = join(dataDir, 'postfuchs.sqlite')
  expect(existsSync(dbPath)).toBe(false)
  const { db, sqlite } = openDatabase(dataDir)
  onTestFinished(() => {
    sqlite.close()
  })

  expect(existsSync(dbPath)).toBe(true)
  expect(sqlite.pragma('journal_mode', { simple: true })).toBe('wal')
  // FULL (2): commits survive a power loss before a scan file is deleted.
  expect(sqlite.pragma('synchronous', { simple: true })).toBe(2)
  expect(sqlite.pragma('foreign_keys', { simple: true })).toBe(1)

  const query = sqlite.prepare<[string], { rowid: number }>(
    'SELECT rowid FROM document_fts WHERE document_fts MATCH ?',
  )
  const { id } = db
    .insert(documents)
    .values({
      sha256: '0'.repeat(64),
      source: 'privat',
      originalFileName: 'test.pdf',
      originalPath: 'test.pdf',
      ocrText: 'Erfundene Gebühr und Testinhalt',
    })
    .returning({ id: documents.id })
    .get()
  expect(query.all('gebuhr')).toEqual([{ rowid: id }])

  db.update(documents)
    .set({ ocrText: null, summary: 'Übungsfall' })
    .where(eq(documents.id, id))
    .run()
  expect(query.all('gebuhr')).toEqual([])
  expect(query.all('ubungsfall')).toEqual([{ rowid: id }])

  db.delete(documents).where(eq(documents.id, id)).run()
  expect(query.all('ubungsfall')).toEqual([])
})

it('never marks private documents for AI analysis', () => {
  const { dataDir } = loadConfig(tempEnvironment())
  const { db, sqlite } = openDatabase(dataDir)
  onTestFinished(() => {
    sqlite.close()
  })

  const insert = (sha: string, source: 'scan' | 'privat') =>
    db
      .insert(documents)
      .values({
        sha256: sha.repeat(64),
        source,
        originalFileName: 'test.pdf',
        originalPath: `${sha}.pdf`,
      })
      .returning({ id: documents.id })
      .get()
  const status = (id: number) =>
    db
      .select({ analysisStatus: documents.analysisStatus })
      .from(documents)
      .where(eq(documents.id, id))
      .get()?.analysisStatus

  const privateDocument = insert('1', 'privat')
  const scannedDocument = insert('2', 'scan')
  expect(status(privateDocument.id)).toBe('skipped')
  expect(status(scannedDocument.id)).toBe('pending')

  expect(() =>
    db
      .update(documents)
      .set({ analysisStatus: 'pending' })
      .where(eq(documents.id, privateDocument.id))
      .run(),
  ).toThrow('private documents are never analyzed')
  expect(() =>
    db
      .update(documents)
      .set({ source: 'privat' })
      .where(eq(documents.id, scannedDocument.id))
      .run(),
  ).toThrow('private documents are never analyzed')
})

it('preserves already paid claims when upgrading an existing database', () => {
  const { dataDir } = loadConfig(tempEnvironment())
  const source = fileURLToPath(new URL('../drizzle/', import.meta.url))
  const staged = join(dataDir, 'legacy-migrations')
  mkdirSync(join(staged, 'meta'), { recursive: true })
  const journal = JSON.parse(
    readFileSync(join(source, 'meta', '_journal.json'), 'utf8'),
  ) as {
    entries: { tag: string; idx: number }[]
  }
  journal.entries = journal.entries.filter(({ idx }) => idx <= 2)
  for (const { tag } of journal.entries)
    copyFileSync(join(source, `${tag}.sql`), join(staged, `${tag}.sql`))
  writeFileSync(join(staged, 'meta', '_journal.json'), JSON.stringify(journal))

  const legacy = new Database(join(dataDir, 'postfuchs.sqlite'))
  try {
    migrate(drizzle(legacy), { migrationsFolder: staged })
    legacy.exec(`
      INSERT INTO document (id, sha256, source, original_file_name, original_path)
      VALUES (1, 'muster', 'scan', 'muster.pdf', 'muster.pdf');
      INSERT INTO "case" (id, title) VALUES (1, 'Beispielvorgang');
      INSERT INTO payment (case_id, document_id, amount_cents, recipient, paid_at)
      VALUES (1, 1, 12345, 'Erfundener Empfänger', '2026-10-01'),
             (1, 1, 9876, 'Erfundener Empfänger', NULL);
    `)
  } finally {
    legacy.close()
  }

  const { db, sqlite } = openDatabase(dataDir)
  onTestFinished(() => {
    sqlite.close()
  })
  expect(db.select().from(payments).orderBy(payments.id).all()).toMatchObject([
    { amountCents: 12345, paidAt: '2026-10-01', status: 'bezahlt' },
    { amountCents: 9876, paidAt: null, status: 'offen' },
  ])
})

it('W: recognizes only an existing database with all migrations applied', () => {
  const { dataDir } = loadConfig(tempEnvironment())
  mkdirSync(dataDir, { recursive: true })
  expect(isDatabaseCurrent(dataDir)).toBe(false)

  const { sqlite } = openDatabase(dataDir)
  sqlite.close()
  expect(isDatabaseCurrent(dataDir)).toBe(true)

  const connection = new Database(join(dataDir, 'postfuchs.sqlite'))
  try {
    connection.exec(
      'DELETE FROM __drizzle_migrations WHERE rowid = (SELECT max(rowid) FROM __drizzle_migrations)',
    )
  } finally {
    connection.close()
  }
  expect(isDatabaseCurrent(dataDir)).toBe(false)
})

it('W2: refuses a database with as many migrations but another history', () => {
  const { dataDir } = loadConfig(tempEnvironment())
  mkdirSync(dataDir, { recursive: true })
  const { sqlite } = openDatabase(dataDir)
  sqlite.close()
  const connection = new Database(join(dataDir, 'postfuchs.sqlite'))
  try {
    connection.exec(
      "UPDATE __drizzle_migrations SET hash = 'other-build' WHERE rowid = (SELECT max(rowid) FROM __drizzle_migrations)",
    )
  } finally {
    connection.close()
  }
  expect(isDatabaseCurrent(dataDir)).toBe(false)
})
