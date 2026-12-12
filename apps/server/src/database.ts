import { createHash } from 'node:crypto'
import { closeSync, existsSync, lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { readMigrationFiles } from 'drizzle-orm/migrator'
import type { StatusResponse } from '@postfuchs/shared'
import { DataFileError, openPrivateDataFile } from './auth/secret.js'
import { registerCalendarFunctions } from './calendar.js'
import * as schema from './db/schema.js'

const migrationsFolder = fileURLToPath(new URL('../drizzle/', import.meta.url))

const databaseFiles = [
  'postfuchs.sqlite',
  'postfuchs.sqlite-wal',
  'postfuchs.sqlite-shm',
]

/**
 * Lies in the data folder while a restore replaces the database (#69). If it
 * is still there, the restore stopped halfway: the database may be missing
 * under its name, and starting would create an empty one.
 */
export const restoreMarkerName = 'wiederherstellung-laeuft'

/**
 * The database holds letter content: its files must be the files themselves
 * (no symbolic link), readable by the PostFuchs user only. Permissions left
 * too open (e.g. by a restore; SQLite copies them to new WAL files) are
 * narrowed and reported.
 */
function checkDatabaseFiles(
  dataDir: string,
  onPermissionsFixed: (fileName: string) => void,
) {
  if (lstatSync(join(dataDir, restoreMarkerName), { throwIfNoEntry: false }))
    throw new DataFileError(
      'Ein Wiederherstellen wurde nicht zu Ende geführt. Bitte führe es noch einmal aus (mit --ueberschreiben) oder nimm es mit --zuruecknehmen zurück. Eine Datenbank von vorher liegt, falls es sie gab, bis dahin als „postfuchs.sqlite.vor-wiederherstellung-…“ (mit gleich benannten -wal- und -shm-Dateien, die zu ihr gehören) im Datenordner.',
    )
  for (const name of databaseFiles) {
    let fd: number
    try {
      fd = openPrivateDataFile(join(dataDir, name), name, onPermissionsFixed)
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
        continue
      throw error
    }
    closeSync(fd)
  }
}

type MigrationHistory = {
  /** Why the recorded migrations do not fit this version, or null. */
  problem: string | null
  /** Migrations recorded in the database. */
  applied: number
  /** Migrations this version brings. */
  known: number
}

/**
 * Compares the migrations recorded in a database with those of this
 * version, read without changing anything. They must be the first ones of
 * this version's list in the same order, each with the same timestamp and
 * the same hash (the SHA-256 of its SQL file); the rest are applied at the
 * next start. Anything else (another migration under a known timestamp, a
 * missing one, more than this version knows) is a history this version
 * cannot continue (#162).
 */
export function migrationHistory(
  sqlite: Database.Database,
  folder = migrationsFolder,
): MigrationHistory {
  const migrations = readMigrationFiles({ migrationsFolder: folder })
  const { entries } = JSON.parse(
    readFileSync(join(folder, 'meta', '_journal.json'), 'utf8'),
  ) as { entries: { tag: string }[] }
  const known = migrations.length
  const hasList =
    sqlite
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations'",
      )
      .get() !== undefined
  const applied = hasList
    ? sqlite
        .prepare<[], { hash: string; createdAt: number | string | null }>(
          'SELECT hash, created_at AS createdAt FROM "__drizzle_migrations" ORDER BY created_at, rowid',
        )
        .all()
    : []
  // Without recorded migrations only an empty file is set up anew (the list
  // itself may exist: it is created before the first migration runs). Any
  // other table means the file is not a PostFuchs database, or a damaged one.
  if (applied.length === 0) {
    const other = sqlite
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name <> '__drizzle_migrations' LIMIT 1",
      )
      .get()
    if (other !== undefined)
      return {
        problem:
          'Die Datei enthält Tabellen, aber keine eingetragenen Migrationen; sie ist keine Datenbank von PostFuchs oder beschädigt. Sie bleibt, wie sie ist.',
        applied: 0,
        known,
      }
  }
  const result = (problem: string | null) => ({
    problem,
    applied: applied.length,
    known,
  })
  const advice =
    'Starte die Fassung von PostFuchs, mit der diese Datenbank zuletzt lief, oder spiel eine Sicherung ein, die zu dieser Fassung passt. Bis dahin bleibt die Datenbank, wie sie ist.'
  for (const [index, { hash, createdAt }] of applied.entries()) {
    const expected = migrations[index]
    if (expected === undefined)
      return result(
        `Sie enthält ${applied.length - known} Migration(en), die diese Fassung von PostFuchs nicht kennt; sie stammt wohl von einer neueren Fassung. ${advice}`,
      )
    if (
      Number(createdAt) !== expected.folderMillis ||
      !sameMigration(hash, expected.hash, folder, entries[index]?.tag)
    )
      return result(
        `Die Migration ${entries[index]?.tag ?? `Nr. ${index}`} ist in ihr anders eingetragen als in dieser Fassung von PostFuchs (erste Abweichung). ${advice}`,
      )
  }
  return result(null)
}

/**
 * Whether a recorded hash belongs to this migration. The hash is the SHA-256
 * of the SQL file as read, so a build from a checkout with Windows line ends
 * recorded another hash for the same SQL: both variants count.
 */
function sameMigration(
  recorded: string,
  expected: string,
  folder: string,
  tag: string | undefined,
) {
  if (recorded === expected) return true
  if (tag === undefined) return false
  const sql = readFileSync(join(folder, `${tag}.sql`), 'utf8')
  const lf = sql.replaceAll('\r\n', '\n')
  return [lf, lf.replaceAll('\n', '\r\n')].some(
    (variant) =>
      createHash('sha256').update(variant).digest('hex') === recorded,
  )
}

/**
 * Whether an existing database already has every migration of this version
 * applied, read without changing anything (for reports such as
 * kopien:pruefen, which must not migrate a database).
 */
export function isDatabaseCurrent(dataDir: string) {
  const file = join(dataDir, 'postfuchs.sqlite')
  if (!existsSync(file)) return false
  const sqlite = new Database(file, { readonly: true, fileMustExist: true })
  try {
    // The same migrations, not only as many: compare their hashes.
    const { problem, applied, known } = migrationHistory(sqlite)
    return problem === null && applied === known
  } catch {
    return false
  } finally {
    sqlite.close()
  }
}

export function openDatabase(
  dataDir: string,
  onPermissionsFixed: (fileName: string) => void = () => undefined,
  // How many letters an update made wait for a click (#212).
  onHeldForClick: (count: number) => void = () => undefined,
) {
  checkDatabaseFiles(dataDir, onPermissionsFixed)
  const sqlite = new Database(join(dataDir, 'postfuchs.sqlite'))
  try {
    // Checked before anything changes the file, even its journal mode: a
    // database this version cannot continue stays exactly as it is (#162).
    const { problem } = migrationHistory(sqlite)
    if (problem !== null) throw new DatabaseMigrationError(problem)
    sqlite.pragma('journal_mode = WAL')
    // A scan is deleted right after its row is committed, so commits must
    // survive a power loss (WAL defaults to NORMAL).
    sqlite.pragma('synchronous = FULL')
    registerCalendarFunctions(sqlite)
    sqlite.function('unicode_lower', { deterministic: true }, (value) =>
      typeof value === 'string' ? value.toLowerCase() : null,
    )
    // Deleted content is overwritten in the file instead of only being
    // marked free, so a letter deleted for good (#81) is gone from it.
    sqlite.pragma('secure_delete = ON')
    const { heldForClick } = migrateDatabase(sqlite)
    if (heldForClick > 0) onHeldForClick(heldForClick)
    return { sqlite, db: drizzle(sqlite, { schema }) }
  } catch (error) {
    sqlite.close()
    throw error
  }
}

// Shown to whoever starts PostFuchs; names only tables and row numbers,
// never letter contents.
export class DatabaseMigrationError extends Error {
  constructor(reason: string, options?: ErrorOptions) {
    super(
      `Die Datenbank konnte nicht aktualisiert werden; sie ist unverändert. ${reason}`,
      options,
    )
  }
}

// Checks inside migrations that stop for a reason the operator can fix.
const migrationChecks: Record<string, string> = {
  migration_0010_unexpected_index_or_trigger:
    'An den Tabellen „case“, „contract“ oder „payment“ hängen von Hand angelegte Indizes oder Trigger; bitte entfernen und PostFuchs neu starten.',
}

function explained(error: unknown) {
  if (!(error instanceof Error)) return error
  const check = /^CHECK constraint failed: (\w+)$/.exec(error.message)?.[1]
  const reason = check === undefined ? undefined : migrationChecks[check]
  return reason ? new DatabaseMigrationError(reason, { cause: error }) : error
}

// Applies pending migrations like drizzle's migrator (same bookkeeping in
// __drizzle_migrations, all pending migrations in one transaction), with
// foreign key enforcement off: rebuilding a table, SQLite's documented way
// to change a column, needs it off, and it cannot be switched inside a
// transaction. Instead every reference is checked before the commit, so a
// migration that leaves one pointing nowhere changes nothing.
export function migrateDatabase(
  sqlite: Database.Database,
  folder = migrationsFolder,
) {
  const migrations = readMigrationFiles({ migrationsFolder: folder })
  // Letters an update made wait for a click (migration 0040, #212): only
  // their number is reported, so the household knows how many to restart.
  let heldForClick = 0
  sqlite.exec(
    'CREATE TABLE IF NOT EXISTS "__drizzle_migrations" (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at numeric)',
  )
  // Enforcement can only be switched outside a transaction. The pending
  // migrations are read under the write lock, so two processes opening the
  // same database (server and reset-password) never both apply one.
  sqlite.pragma('foreign_keys = OFF')
  try {
    sqlite
      .transaction(() => {
        // Only a database whose recorded migrations are the first ones of
        // this version is continued; the largest timestamp alone would skip
        // a migration another build recorded under a known one (#162).
        const { problem, applied } = migrationHistory(sqlite, folder)
        if (problem !== null) throw new DatabaseMigrationError(problem)
        const pending = migrations.slice(applied)
        const waitingForClick = () =>
          sqlite
            .prepare<[], { name: string }>(
              `SELECT name FROM pragma_table_info('document')
               WHERE name = 'analysis_error_code'`,
            )
            .get()
            ? sqlite
                .prepare<[], { count: number }>(
                  // trash-guard: letters in the trash wait for a click, too
                  `SELECT count(*) AS count FROM document
                   WHERE analysis_status = 'error'
                     AND analysis_error_code = 'request_interrupted'`,
                )
                .get()!.count
            : 0
        const before = pending.length > 0 ? waitingForClick() : 0
        for (const migration of pending) {
          for (const statement of migration.sql) sqlite.prepare(statement).run()
          sqlite
            .prepare(
              'INSERT INTO "__drizzle_migrations" ("hash", "created_at") VALUES (?, ?)',
            )
            .run(migration.hash, migration.folderMillis)
        }
        if (pending.length === 0) return
        heldForClick = Math.max(0, waitingForClick() - before)
        const broken = brokenReferences(sqlite)
        if (broken)
          throw new DatabaseMigrationError(
            `Diese Einträge verweisen ins Leere: ${broken}.`,
          )
      })
      .immediate()
  } catch (error) {
    throw explained(error)
  } finally {
    sqlite.pragma('foreign_keys = ON')
  }
  if (sqlite.pragma('foreign_keys', { simple: true }) !== 1)
    throw new Error('foreign key enforcement could not be switched on')
  return { heldForClick }
}

function brokenReferences(sqlite: Database.Database) {
  const rows = sqlite
    .prepare<[], { table: string; rowid: number | null; parent: string }>(
      'SELECT "table", rowid, parent FROM pragma_foreign_key_check LIMIT 20',
    )
    .all()
  if (rows.length === 0) return null
  return rows
    .map(({ table, rowid, parent }) =>
      rowid === null
        ? `${table} → ${parent}`
        : `${table} Zeile ${rowid} → ${parent}`,
    )
    .join(', ')
}

export function checkDatabase(
  sqlite: Database.Database,
): StatusResponse['database'] {
  let ok: boolean
  let migrationsApplied: number | null = null
  let fts5: boolean

  try {
    migrationsApplied =
      sqlite
        .prepare<[], { count: number }>(
          'SELECT count(*) AS count FROM __drizzle_migrations',
        )
        .get()?.count ?? null
    ok =
      sqlite.prepare('SELECT 1').pluck().get() === 1 &&
      migrationsApplied !== null
  } catch {
    ok = false
  }
  try {
    sqlite
      .prepare(
        'SELECT rowid FROM document_fts WHERE document_fts MATCH ? LIMIT 1',
      )
      .get('postfuchs')
    fts5 = true
  } catch {
    fts5 = false
  }

  return { ok, migrationsApplied, fts5 }
}
