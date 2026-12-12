// Issue #162, finding 6: a database is continued only if the migrations
// recorded in it are the first ones of this version, each with the same
// timestamp and hash. The largest timestamp alone is not enough.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import migrationJournal from '../drizzle/meta/_journal.json' with { type: 'json' }
import { loadConfig } from '../src/config.js'
import { migrateDatabase, openDatabase } from '../src/database.js'
import { expectedMigrations } from './expected-migrations.js'
import { tempEnvironment } from './fixtures.js'

// 0000 to 0026: 0026_crossed_reminder is the migration of the finding.
const THROUGH_0026 = 27

const advice =
  'Starte die Fassung von PostFuchs, mit der diese Datenbank zuletzt lief, oder spiel eine Sicherung ein, die zu dieser Fassung passt. Bis dahin bleibt die Datenbank, wie sie ist.'

function newDataDir() {
  const { dataDir } = loadConfig(tempEnvironment())
  mkdirSync(dataDir, { recursive: true })
  return dataDir
}

/** The first `count` migrations; `changed` is replaced by another one. */
function stage(dataDir: string, count: number, changed?: string) {
  const folder = join(dataDir, `migrations-${count}`)
  const entries = migrationJournal.entries.slice(0, count)
  mkdirSync(join(folder, 'meta'), { recursive: true })
  writeFileSync(
    join(folder, 'meta', '_journal.json'),
    JSON.stringify({ ...migrationJournal, entries }),
  )
  for (const { tag } of entries) {
    const target = join(folder, `${tag}.sql`)
    copyFileSync(new URL(`../drizzle/${tag}.sql`, import.meta.url), target)
    // Another build's migration under the same timestamp (another hash).
    if (tag === changed)
      writeFileSync(target, 'CREATE TABLE `another_build` (`id` integer);\n')
  }
  return folder
}

function oldDatabase(count: number, changed?: string) {
  const dataDir = newDataDir()
  const file = join(dataDir, 'postfuchs.sqlite')
  const sqlite = new Database(file)
  try {
    migrateDatabase(sqlite, stage(dataDir, count, changed))
  } finally {
    sqlite.close()
  }
  return { dataDir, file }
}

function recorded(file: string) {
  const sqlite = new Database(file, { readonly: true })
  try {
    return {
      count: sqlite
        .prepare('SELECT count(*) FROM __drizzle_migrations')
        .pluck()
        .get(),
      // Added by this version's 0026.
      crossedOpened: sqlite
        .prepare(
          "SELECT count(*) FROM pragma_table_info('payment') WHERE name = 'crossed_opened_case_id'",
        )
        .pluck()
        .get(),
    }
  } finally {
    sqlite.close()
  }
}

const foreign =
  'Die Datei enthält Tabellen, aber keine eingetragenen Migrationen; sie ist keine Datenbank von PostFuchs oder beschädigt. Sie bleibt, wie sie ist.'

/** The database file and every file next to it, by name. */
function databaseFiles(dataDir: string) {
  return readdirSync(dataDir)
    .filter((name) => name.startsWith('postfuchs.sqlite'))
    .sort()
}

/** A file of another program: a table, no list of migrations. */
function foreignDatabase() {
  const dataDir = newDataDir()
  const file = join(dataDir, 'postfuchs.sqlite')
  const sqlite = new Database(file)
  try {
    sqlite.exec(
      "CREATE TABLE rezept (id integer PRIMARY KEY, name text); INSERT INTO rezept (name) VALUES ('Apfelkuchen');",
    )
  } finally {
    sqlite.close()
  }
  return { dataDir, file }
}

function openError(dataDir: string) {
  try {
    openDatabase(dataDir).sqlite.close()
  } catch (error) {
    return (error as Error).message
  }
  return 'opened'
}

describe('opening a database', () => {
  it('refuses another migration under the timestamp of 0026 and changes nothing', () => {
    const { dataDir, file } = oldDatabase(THROUGH_0026, '0026_crossed_reminder')
    const before = recorded(file)
    expect(before).toEqual({ count: 27, crossedOpened: 0 })
    // Staged with the rollback journal, as a restored copy may be.
    const bytes = readFileSync(file)
    expect(bytes[18]).toBe(1)

    expect(openError(dataDir)).toBe(
      `Die Datenbank konnte nicht aktualisiert werden; sie ist unverändert. Die Migration 0026_crossed_reminder ist in ihr anders eingetragen als in dieser Fassung von PostFuchs (erste Abweichung). ${advice}`,
    )
    // Not even switched to WAL: the same bytes, no file next to it.
    expect(readFileSync(file).equals(bytes)).toBe(true)
    expect(databaseFiles(dataDir)).toEqual(['postfuchs.sqlite'])
    expect(recorded(file)).toEqual({ count: 27, crossedOpened: 0 })
  })

  it('names the first differing migration, not a later one', () => {
    const dataDir = newDataDir()
    const file = join(dataDir, 'postfuchs.sqlite')
    const sqlite = new Database(file)
    try {
      migrateDatabase(sqlite, stage(dataDir, THROUGH_0026))
      // 0003 and 0005 changed: the message names 0003.
      sqlite
        .prepare(
          "UPDATE __drizzle_migrations SET hash = 'other-build' WHERE rowid IN (4, 6)",
        )
        .run()
    } finally {
      sqlite.close()
    }
    expect(openError(dataDir)).toContain(
      'Die Migration 0003_document_processing_error ist in ihr anders eingetragen',
    )
  })

  it('accepts migrations recorded by a build from a checkout with Windows line ends', () => {
    const dataDir = newDataDir()
    openDatabase(dataDir).sqlite.close()
    const file = join(dataDir, 'postfuchs.sqlite')
    const sql = readFileSync(
      new URL('../drizzle/0000_initial_schema.sql', import.meta.url),
      'utf8',
    )
    const crlf = createHash('sha256')
      .update(sql.replaceAll('\n', '\r\n'))
      .digest('hex')
    const sqlite = new Database(file)
    try {
      sqlite
        .prepare('UPDATE __drizzle_migrations SET hash = ? WHERE rowid = 1')
        .run(crlf)
    } finally {
      sqlite.close()
    }
    expect(openError(dataDir)).toBe('opened')
  })

  it('refuses a file of another program and leaves it as it is', () => {
    const { dataDir, file } = foreignDatabase()
    const bytes = readFileSync(file)
    expect(openError(dataDir)).toBe(
      `Die Datenbank konnte nicht aktualisiert werden; sie ist unverändert. ${foreign}`,
    )
    expect(readFileSync(file).equals(bytes)).toBe(true)
    expect(databaseFiles(dataDir)).toEqual(['postfuchs.sqlite'])
  })

  it('sets up a file whose first start stopped after creating the list', () => {
    const dataDir = newDataDir()
    const file = join(dataDir, 'postfuchs.sqlite')
    const sqlite = new Database(file)
    try {
      sqlite.exec(
        'CREATE TABLE "__drizzle_migrations" (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at numeric)',
      )
    } finally {
      sqlite.close()
    }
    openDatabase(dataDir).sqlite.close()
    expect(recorded(file).count).toBe(expectedMigrations.count)
  })

  it('refuses a database of a newer version', () => {
    const dataDir = newDataDir()
    openDatabase(dataDir).sqlite.close()
    const file = join(dataDir, 'postfuchs.sqlite')
    const sqlite = new Database(file)
    try {
      sqlite
        .prepare(
          "INSERT INTO __drizzle_migrations (hash, created_at) VALUES ('newer-build', 4102444800000)",
        )
        .run()
    } finally {
      sqlite.close()
    }
    expect(openError(dataDir)).toBe(
      `Die Datenbank konnte nicht aktualisiert werden; sie ist unverändert. Sie enthält 1 Migration(en), die diese Fassung von PostFuchs nicht kennt; sie stammt wohl von einer neueren Fassung. ${advice}`,
    )
  })

  it('continues a database that has the first migrations of this version', () => {
    const { dataDir, file } = oldDatabase(THROUGH_0026 - 1)
    expect(recorded(file)).toEqual({ count: 26, crossedOpened: 0 })
    openDatabase(dataDir).sqlite.close()
    expect(recorded(file).crossedOpened).toBe(1)
    expect(recorded(file).count).toBe(expectedMigrations.count)
  })
})

describe('npm run migrationen:pruefen', () => {
  const script = fileURLToPath(
    new URL('../src/check-migrations.ts', import.meta.url),
  )

  function check(...args: string[]) {
    const run = spawnSync(
      process.execPath,
      ['--import', 'tsx', script, ...args],
      {
        encoding: 'utf8',
        timeout: 60_000,
      },
    )
    return { status: run.status, stdout: run.stdout, stderr: run.stderr }
  }

  function sha256(file: string) {
    return createHash('sha256').update(readFileSync(file)).digest('hex')
  }

  it('reports a fitting database with the number still to apply and changes nothing', () => {
    const { file } = oldDatabase(THROUGH_0026)
    const before = sha256(file)
    const result = check(file)
    expect(result.status).toBe(0)
    expect(result.stdout).toBe(
      `Passt: 27 von ${expectedMigrations.count} Migrationen dieser Fassung sind eingetragen, unverändert. Beim nächsten Start spielt PostFuchs die übrigen ${expectedMigrations.remainingAfter0026} ein.\n`,
    )
    expect(sha256(file)).toBe(before)
    expect(existsSync(`${file}-wal`)).toBe(false)
  })

  it('reports the first differing migration and changes nothing', () => {
    const { file } = oldDatabase(THROUGH_0026, '0026_crossed_reminder')
    const before = sha256(file)
    const result = check(file)
    expect(result.status).toBe(1)
    expect(result.stderr).toBe(
      `Passt nicht: Die Migration 0026_crossed_reminder ist in ihr anders eingetragen als in dieser Fassung von PostFuchs (erste Abweichung). ${advice}\n`,
    )
    expect(sha256(file)).toBe(before)
  })

  it('checks a closed database in a read-only folder without writing next to it', () => {
    const dataDir = newDataDir()
    // Opened by PostFuchs: WAL mode, no -wal file once closed.
    openDatabase(dataDir).sqlite.close()
    const file = join(dataDir, 'postfuchs.sqlite')
    expect(existsSync(`${file}-wal`)).toBe(false)
    const before = sha256(file)
    chmodSync(dataDir, 0o555)
    let result
    try {
      result = check(file)
    } finally {
      chmodSync(dataDir, 0o700)
    }
    expect(result.stderr).toBe('')
    expect(result.stdout).toBe(
      `Passt: Alle ${expectedMigrations.count} Migrationen dieser Fassung sind eingetragen, unverändert.\n`,
    )
    expect(result.status).toBe(0)
    expect(sha256(file)).toBe(before)
    expect(existsSync(`${file}-wal`)).toBe(false)
    expect(existsSync(`${file}-shm`)).toBe(false)
  })

  it('judges a file of another program as the start does', () => {
    const { dataDir, file } = foreignDatabase()
    const bytes = readFileSync(file)
    const result = check(file)
    expect(result.status).toBe(1)
    expect(result.stderr).toBe(`Passt nicht: ${foreign}\n`)
    expect(readFileSync(file).equals(bytes)).toBe(true)
    expect(databaseFiles(dataDir)).toEqual(['postfuchs.sqlite'])
  })

  it('refuses a copy taken from a running PostFuchs, before opening it', () => {
    const { dataDir, file } = oldDatabase(THROUGH_0026)
    writeFileSync(`${file}-wal`, 'unfertige Änderungen')
    const bytes = readFileSync(file)
    const result = check(file)
    expect(result.status).toBe(2)
    expect(result.stderr).toBe(
      'Neben der Datei liegt eine -wal-Datei: Die Kopie stammt aus einem laufenden PostFuchs und ist vielleicht nicht vollständig. Stoppe PostFuchs, kopiere die Datenbank und prüfe die Kopie.\n',
    )
    expect(readFileSync(file).equals(bytes)).toBe(true)
    expect(databaseFiles(dataDir)).toEqual([
      'postfuchs.sqlite',
      'postfuchs.sqlite-wal',
    ])
  })

  it('needs exactly one file', () => {
    expect(check().status).toBe(2)
    expect(check('/nicht/vorhanden.sqlite').status).toBe(2)
  })
})
