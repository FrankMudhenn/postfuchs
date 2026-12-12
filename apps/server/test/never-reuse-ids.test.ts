// Issue #45: numbers of deleted contracts, cases and payments are never
// handed out again, and the table rebuild that ensures this (migration 0010)
// keeps every row, reference, index and trigger.
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { migrate } from 'drizzle-orm/better-sqlite3/migrator'
import { describe, expect, it, onTestFinished } from 'vitest'
import migrationJournal from '../drizzle/meta/_journal.json' with { type: 'json' }
import { loadConfig } from '../src/config.js'
import {
  DatabaseMigrationError,
  migrateDatabase,
  openDatabase,
} from '../src/database.js'
import { tempEnvironment } from './fixtures.js'

// Migrations 0000 to 0009: the state of a database before this change.
const MIGRATIONS_BEFORE_REBUILD = 10

function stageOldMigrations(dataDir: string, count: number) {
  const folder = join(dataDir, `migrations-${count}`)
  const entries = migrationJournal.entries.slice(0, count)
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

// Invented rows. Gaps in the numbers stand for entries deleted earlier.
const OLD_ROWS = `
  INSERT INTO user_account (id, username, password_hash, display_name, created_at)
    VALUES (7, 'erika', 'synthetic-placeholder', 'Erika', '2026-09-30 10:00:00');
  INSERT INTO sender (id, name, normalized_name, origin, created_at) VALUES
    (1, 'Muster Versicherung AG', 'muster versicherung ag', 'ai', '2026-10-01 08:00:00'),
    (2, 'Stadtwerke Beispielstadt', 'stadtwerke beispielstadt', 'user', '2026-10-02 09:00:00');
  INSERT INTO "case" (id, title, sender_id, customer_number, contract_number,
      file_number, invoice_number, dunning_level, status, origin, created_at) VALUES
    (1, 'Hausratversicherung', 1, 'K-100', 'V-200', NULL, 'R-300', 1, 'offen', 'ai', '2026-10-03 10:00:00'),
    (3, 'Stromabschlag', 2, NULL, NULL, 'AZ-9', NULL, 0, 'erledigt', 'user', '2026-10-04 11:00:00');
  INSERT INTO document (id, sha256, source, original_file_name, original_path,
      received_at, sender_id, case_id, summary, ocr_text, ocr_status, analysis_status,
      created_at, updated_at) VALUES
    (1, '${'a'.repeat(64)}', 'scan', 'brief-1.pdf', 'archiv/brief-1.pdf',
      '2026-10-05 12:00:00', 1, 1, 'Beitragsrechnung Hausrat',
      'Erfundene Beitragsrechnung Quokkatarif', 'complete', 'complete',
      '2026-10-05 12:00:00', '2026-10-05 12:00:00'),
    (2, '${'b'.repeat(64)}', 'privat', 'privat-1.pdf', 'archiv/privat-1.pdf',
      '2026-10-06 12:00:00', NULL, NULL, NULL,
      'Erfundener Arztbrief Wombatpraxis', 'complete', 'skipped',
      '2026-10-06 12:00:00', '2026-10-06 12:00:00');
  INSERT INTO contract (id, kind, title, provider_id, contract_number, premium_cents,
      premium_interval, category, end_date, notice_period, next_premium_change,
      ended_on, notes, user_fields, uncertain_fields, origin) VALUES
    (2, 'versicherung', 'Hausrat', 1, 'V-200', 1250, 'monatlich', 'versicherung',
      '2027-12-31', '3 Monate zum Ablauf', '2027-01-01', NULL, NULL, '[]', '["end_date"]', 'ai'),
    (5, 'vertrag', 'Strom', 2, 'S-77', 8990, 'jährlich', 'energie',
      NULL, NULL, NULL, '2026-09-30', 'Gekündigt per Brief', '["notes"]', '[]', 'user');
  INSERT INTO contract_document (contract_id, document_id, origin) VALUES
    (2, 1, 'ai'), (5, 1, 'user'), (5, 2, 'user');
  INSERT INTO payment (id, case_id, document_id, amount_cents, principal_cents, status,
      currency, recipient, iban, invalid_iban, reference_text, due_date, dunning_level,
      paid_at, paid_by_account_id, origin) VALUES
    (1, 1, 1, 1250, 1000, 'offen', 'EUR', 'Muster Versicherung AG',
      'DE02120300000000202051', NULL, 'V-200 Beitrag', '2026-11-30', 1, NULL, NULL, 'ai'),
    (4, 3, 1, 8990, NULL, 'bezahlt', 'EUR', 'Stadtwerke Beispielstadt',
      NULL, 'DE00 1234', 'S-77 Abschlag', '2026-10-15', 0, '2026-10-10', 7, 'user');
`

function createOldDatabase(dataDir: string, extraSql = '') {
  const folder = stageOldMigrations(dataDir, MIGRATIONS_BEFORE_REBUILD)
  mkdirSync(dataDir, { recursive: true })
  const old = new Database(join(dataDir, 'postfuchs.sqlite'))
  try {
    old.pragma('foreign_keys = ON')
    migrate(drizzle(old), { migrationsFolder: folder })
    old.exec(OLD_ROWS)
    if (extraSql) {
      old.pragma('foreign_keys = OFF')
      old.exec(extraSql)
    }
  } finally {
    old.close()
  }
}

function newDataDir() {
  return loadConfig(tempEnvironment()).dataDir
}

const EXPECTED_CASES = [
  {
    id: 1,
    title: 'Hausratversicherung',
    sender_id: 1,
    customer_number: 'K-100',
    contract_number: 'V-200',
    file_number: null,
    invoice_number: 'R-300',
    dunning_level: 1,
    status: 'offen',
    origin: 'ai',
    created_at: '2026-10-03 10:00:00',
  },
  {
    id: 3,
    title: 'Stromabschlag',
    sender_id: 2,
    customer_number: null,
    contract_number: null,
    file_number: 'AZ-9',
    invoice_number: null,
    dunning_level: 0,
    status: 'erledigt',
    origin: 'user',
    created_at: '2026-10-04 11:00:00',
  },
]

const EXPECTED_CONTRACTS = [
  {
    id: 2,
    kind: 'versicherung',
    title: 'Hausrat',
    provider_id: 1,
    contract_number: 'V-200',
    premium_cents: 1250,
    premium_interval: 'monatlich',
    category: 'versicherung',
    end_date: '2027-12-31',
    notice_period: '3 Monate zum Ablauf',
    next_premium_change: '2027-01-01',
    ended_on: null,
    notes: null,
    user_fields: '[]',
    uncertain_fields: '["end_date"]',
    origin: 'ai',
  },
  {
    id: 5,
    kind: 'vertrag',
    title: 'Strom',
    provider_id: 2,
    contract_number: 'S-77',
    premium_cents: 8990,
    premium_interval: 'jährlich',
    category: 'energie',
    end_date: null,
    notice_period: null,
    next_premium_change: null,
    ended_on: '2026-09-30',
    notes: 'Gekündigt per Brief',
    user_fields: '["notes"]',
    uncertain_fields: '[]',
    origin: 'user',
  },
]

const EXPECTED_PAYMENTS = [
  {
    id: 1,
    case_id: 1,
    document_id: 1,
    amount_cents: 1250,
    principal_cents: 1000,
    status: 'offen',
    currency: 'EUR',
    recipient: 'Muster Versicherung AG',
    iban: 'DE02120300000000202051',
    invalid_iban: null,
    reference_text: 'V-200 Beitrag',
    due_date: '2026-11-30',
    dunning_level: 1,
    paid_at: null,
    paid_by_account_id: null,
    origin: 'ai',
  },
  {
    id: 4,
    case_id: 3,
    document_id: 1,
    amount_cents: 8990,
    principal_cents: null,
    status: 'bezahlt',
    currency: 'EUR',
    recipient: 'Stadtwerke Beispielstadt',
    iban: null,
    invalid_iban: 'DE00 1234',
    reference_text: 'S-77 Abschlag',
    due_date: '2026-10-15',
    dunning_level: 0,
    paid_at: '2026-10-10',
    paid_by_account_id: 7,
    origin: 'user',
  },
]

function rows(sqlite: Database.Database, sql: string) {
  return sqlite.prepare(sql).all()
}

function foreignKeys(sqlite: Database.Database, table: string) {
  return rows(
    sqlite,
    `SELECT "table", "from", "to", on_update, on_delete
       FROM pragma_foreign_key_list('${table}') ORDER BY "from"`,
  )
}

describe('migration 0010 on a database with existing entries', () => {
  function migrated() {
    const dataDir = newDataDir()
    createOldDatabase(dataDir)
    const { sqlite } = openDatabase(dataDir)
    onTestFinished(() => {
      sqlite.close()
    })
    return sqlite
  }

  it('keeps every row of the rebuilt tables and their links', () => {
    const sqlite = migrated()
    // Migration 0041 (#241): existing cases have no request key.
    expect(rows(sqlite, 'SELECT * FROM "case" ORDER BY id')).toEqual(
      EXPECTED_CASES.map((entry) => ({ ...entry, create_request_id: null })),
    )
    expect(rows(sqlite, 'SELECT * FROM contract ORDER BY id')).toEqual(
      // Migration 0038 (#177) knows no source letter for existing details.
      EXPECTED_CONTRACTS.map((contract) => ({
        ...contract,
        field_dates: '{}',
      })),
    )
    // Migrations 0011 (#6), 0013 (#15), 0014 (#35), 0016 (#81), 0019 (#93),
    // 0022 (#88), 0023 (#118) and 0026 (#122) add columns, empty or with
    // their defaults for these earlier payments.
    expect(rows(sqlite, 'SELECT * FROM payment ORDER BY id')).toEqual(
      EXPECTED_PAYMENTS.map((payment) => ({
        ...payment,
        settled_at: null,
        note: null,
        legacy_opened_at: null,
        crossed_opened_at: null,
        crossed_opened_case_id: null,
        remainder_cents: null,
        remainder_basis_cents: null,
        remainder_confirmed_at: null,
        remainder_confirmed_by_account_id: null,
        letter_deleted_at: null,
        deleted_letter_date: null,
        deleted_letter_occasion: null,
        deleted_letter_invoice_number: null,
        deleted_letter_sender_id: null,
        deleted_letter_doc_type: null,
        deleted_letter_creditor_id: null,
        transfer_id: null,
        deferred_until: null,
        deferred_deadline_cleared: 0,
        deferred_at: null,
        deferred_by_account_id: null,
        deferred_note_id: null,
        deferred_previous: null,
        user_fields: '[]',
        iban_by_hand: 0,
      })),
    )
    expect(
      rows(
        sqlite,
        'SELECT * FROM contract_document ORDER BY contract_id, document_id',
      ),
    ).toEqual([
      { contract_id: 2, document_id: 1, origin: 'ai' },
      { contract_id: 5, document_id: 1, origin: 'user' },
      { contract_id: 5, document_id: 2, origin: 'user' },
    ])
    expect(
      rows(
        sqlite,
        'SELECT id, source, sender_id, case_id, analysis_status, payment_dismissed_at FROM document ORDER BY id',
      ),
    ).toEqual([
      {
        id: 1,
        source: 'scan',
        sender_id: 1,
        case_id: 1,
        analysis_status: 'complete',
        payment_dismissed_at: null,
      },
      {
        id: 2,
        source: 'privat',
        sender_id: null,
        case_id: null,
        analysis_status: 'skipped',
        payment_dismissed_at: null,
      },
    ])
    expect(rows(sqlite, 'SELECT id, name FROM sender ORDER BY id')).toEqual([
      { id: 1, name: 'Muster Versicherung AG' },
      { id: 2, name: 'Stadtwerke Beispielstadt' },
    ])
    expect(
      rows(sqlite, 'SELECT count(*) AS count FROM __drizzle_migrations'),
    ).toEqual([{ count: 49 }])
    // The database is in use, so the counters continue 100 numbers above the
    // highest number in use (issue #45: numbers deleted before the update).
    // Letters and tags were never deleted before 0016 (#81), so their
    // counters start at the highest number in use; senders can be merged
    // away since 0015 (#19), so theirs continues 1000 further on.
    expect(
      rows(sqlite, 'SELECT name, seq FROM sqlite_sequence ORDER BY name'),
    ).toEqual([
      // Since 0045 (#297); these databases have no analysis runs.
      { name: 'analysis_run', seq: 0 },
      { name: 'case', seq: 103 },
      { name: 'contract', seq: 105 },
      { name: 'document', seq: 2 },
      { name: 'payment', seq: 104 },
      { name: 'sender', seq: 1002 },
      { name: 'tag', seq: 0 },
      { name: 'task', seq: 0 },
    ])
  })

  it('keeps every foreign key, index and trigger', () => {
    const sqlite = migrated()
    expect(foreignKeys(sqlite, 'case')).toEqual([
      {
        table: 'sender',
        from: 'sender_id',
        to: 'id',
        on_update: 'NO ACTION',
        on_delete: 'NO ACTION',
      },
    ])
    expect(foreignKeys(sqlite, 'contract')).toEqual([
      {
        table: 'sender',
        from: 'provider_id',
        to: 'id',
        on_update: 'NO ACTION',
        on_delete: 'NO ACTION',
      },
    ])
    expect(foreignKeys(sqlite, 'payment')).toEqual([
      {
        table: 'case',
        from: 'case_id',
        to: 'id',
        on_update: 'NO ACTION',
        on_delete: 'NO ACTION',
      },
      // Added by 0022 (#88): SQLite lists a column added later right here.
      {
        table: 'user_account',
        from: 'deferred_by_account_id',
        to: 'id',
        on_update: 'NO ACTION',
        on_delete: 'NO ACTION',
      },
      {
        table: 'sender',
        from: 'deleted_letter_creditor_id',
        to: 'id',
        on_update: 'NO ACTION',
        on_delete: 'NO ACTION',
      },
      {
        table: 'sender',
        from: 'deleted_letter_sender_id',
        to: 'id',
        on_update: 'NO ACTION',
        on_delete: 'NO ACTION',
      },
      {
        table: 'document',
        from: 'document_id',
        to: 'id',
        on_update: 'NO ACTION',
        on_delete: 'NO ACTION',
      },
      {
        table: 'user_account',
        from: 'paid_by_account_id',
        to: 'id',
        on_update: 'NO ACTION',
        on_delete: 'NO ACTION',
      },
      {
        table: 'user_account',
        from: 'remainder_confirmed_by_account_id',
        to: 'id',
        on_update: 'NO ACTION',
        on_delete: 'NO ACTION',
      },
      {
        table: 'transfer',
        from: 'transfer_id',
        to: 'id',
        on_update: 'NO ACTION',
        on_delete: 'NO ACTION',
      },
    ])
    expect(foreignKeys(sqlite, 'contract_document')).toEqual([
      {
        table: 'contract',
        from: 'contract_id',
        to: 'id',
        on_update: 'NO ACTION',
        on_delete: 'CASCADE',
      },
      {
        table: 'document',
        from: 'document_id',
        to: 'id',
        on_update: 'NO ACTION',
        on_delete: 'CASCADE',
      },
    ])
    expect(
      rows(
        sqlite,
        `SELECT "table", "from", "to" FROM pragma_foreign_key_list('document') ORDER BY "from"`,
      ),
    ).toEqual([
      { table: 'case', from: 'case_id', to: 'id' },
      // The original creditor of a debt collector's letter (#19, migration 0015).
      { table: 'sender', from: 'creditor_id', to: 'id' },
      { table: 'user_account', from: 'deleted_by_account_id', to: 'id' },
      { table: 'sender', from: 'sender_id', to: 'id' },
    ])

    expect(
      rows(
        sqlite,
        `SELECT name, tbl_name FROM sqlite_master
          WHERE type = 'index' AND tbl_name IN ('case', 'contract', 'payment')
          ORDER BY name`,
      ),
    ).toEqual([
      { name: 'case_create_request_id_unique', tbl_name: 'case' },
      { name: 'case_sender_idx', tbl_name: 'case' },
      { name: 'contract_provider_idx', tbl_name: 'contract' },
      { name: 'payment_case_idx', tbl_name: 'payment' },
      { name: 'payment_document_idx', tbl_name: 'payment' },
      { name: 'payment_due_date_idx', tbl_name: 'payment' },
      { name: 'payment_transfer_idx', tbl_name: 'payment' },
    ])
    expect(
      rows(
        sqlite,
        `SELECT name, tbl_name FROM sqlite_master WHERE type = 'trigger' ORDER BY name`,
      ),
    ).toEqual([
      { name: 'document_fts_delete', tbl_name: 'document' },
      { name: 'document_fts_insert', tbl_name: 'document' },
      { name: 'document_fts_update', tbl_name: 'document' },
      { name: 'document_private_no_analysis', tbl_name: 'document' },
      { name: 'document_private_skip_analysis', tbl_name: 'document' },
      // Notes (#87): their own search index, no trigger on "document".
      { name: 'note_fts_delete', tbl_name: 'note' },
      { name: 'note_fts_insert', tbl_name: 'note' },
      { name: 'note_fts_update', tbl_name: 'note' },
    ])
    // Nothing of the rebuild is left behind.
    expect(
      rows(
        sqlite,
        `SELECT name FROM sqlite_master WHERE name LIKE '%__new_%' OR name LIKE 'migration_0010%'
         UNION ALL SELECT name FROM sqlite_temp_master`,
      ),
    ).toEqual([])
    expect(sqlite.pragma('foreign_key_check')).toEqual([])
  })

  it('enforces references again after opening', () => {
    const sqlite = migrated()
    expect(sqlite.pragma('foreign_keys', { simple: true })).toBe(1)
    expect(() =>
      sqlite.exec(
        `INSERT INTO payment (case_id, document_id, amount_cents, recipient)
         VALUES (99, 1, 100, 'Niemand')`,
      ),
    ).toThrow('FOREIGN KEY constraint failed')
    expect(() =>
      sqlite.exec(
        `INSERT INTO contract_document (contract_id, document_id) VALUES (99, 1)`,
      ),
    ).toThrow('FOREIGN KEY constraint failed')
    // A contract still takes its letter links with it.
    sqlite.exec('DELETE FROM contract WHERE id = 5')
    expect(
      rows(sqlite, 'SELECT contract_id, document_id FROM contract_document'),
    ).toEqual([{ contract_id: 2, document_id: 1 }])
    // A case with letters or payments cannot disappear.
    expect(() => sqlite.exec('DELETE FROM "case" WHERE id = 1')).toThrow(
      'FOREIGN KEY constraint failed',
    )
  })

  it('still keeps private letters away from the analysis', () => {
    const sqlite = migrated()
    expect(() =>
      sqlite.exec(
        `UPDATE document SET analysis_status = 'pending' WHERE id = 2`,
      ),
    ).toThrow('private documents are never analyzed')
    expect(() =>
      sqlite.exec(`UPDATE document SET source = 'privat' WHERE id = 1`),
    ).toThrow('private documents are never analyzed')
    sqlite.exec(`
      INSERT INTO document (id, sha256, source, original_file_name, original_path)
      VALUES (3, '${'c'.repeat(64)}', 'privat', 'privat-2.pdf', 'archiv/privat-2.pdf')
    `)
    expect(
      rows(sqlite, 'SELECT analysis_status FROM document WHERE id = 3'),
    ).toEqual([{ analysis_status: 'skipped' }])
  })

  it('still finds letters by their text', () => {
    const sqlite = migrated()
    const search = (term: string) =>
      rows(
        sqlite,
        `SELECT rowid FROM document_fts WHERE document_fts MATCH '${term}' ORDER BY rowid`,
      )
    expect(search('quokkatarif')).toEqual([{ rowid: 1 }])
    expect(search('wombatpraxis')).toEqual([{ rowid: 2 }])
    sqlite.exec(
      `UPDATE document SET ocr_text = 'Erfundene Mahnung Kakadu' WHERE id = 1`,
    )
    expect(search('quokkatarif')).toEqual([])
    expect(search('kakadu')).toEqual([{ rowid: 1 }])
  })

  it('never hands out the number of a deleted entry again', () => {
    const sqlite = migrated()
    // Remove the entries with the highest numbers: contract 5, payment 4, case 3.
    sqlite.exec(`
      DELETE FROM contract WHERE id = 5;
      DELETE FROM payment WHERE id = 4;
      DELETE FROM "case" WHERE id = 3;
    `)
    const contract = sqlite
      .prepare(
        `INSERT INTO contract (kind, provider_id) VALUES ('vertrag', 2) RETURNING id`,
      )
      .get()
    const kase = sqlite
      .prepare(`INSERT INTO "case" (title) VALUES ('Neu') RETURNING id`)
      .get()
    const payment = sqlite
      .prepare(
        `INSERT INTO payment (case_id, document_id, amount_cents, recipient)
         VALUES (1, 1, 500, 'Neu') RETURNING id`,
      )
      .get()
    expect(contract).toEqual({ id: 106 })
    expect(kase).toEqual({ id: 104 })
    expect(payment).toEqual({ id: 105 })
  })

  it('skips past numbers deleted before the update when none are left', () => {
    const dataDir = newDataDir()
    // Every contract, payment and case was deleted before the update; their
    // numbers are not recorded anywhere.
    createOldDatabase(
      dataDir,
      `DELETE FROM contract_document; DELETE FROM contract;
       DELETE FROM payment; UPDATE document SET case_id = NULL; DELETE FROM "case";`,
    )
    const { sqlite } = openDatabase(dataDir)
    onTestFinished(() => {
      sqlite.close()
    })
    expect(
      rows(sqlite, 'SELECT name, seq FROM sqlite_sequence ORDER BY name'),
    ).toEqual([
      // Since 0045 (#297); these databases have no analysis runs.
      { name: 'analysis_run', seq: 0 },
      { name: 'case', seq: 100 },
      { name: 'contract', seq: 100 },
      { name: 'document', seq: 2 },
      { name: 'payment', seq: 100 },
      { name: 'sender', seq: 1002 },
      { name: 'tag', seq: 0 },
      { name: 'task', seq: 0 },
    ])
    expect(
      sqlite
        .prepare(`INSERT INTO "case" (title) VALUES ('Neu') RETURNING id`)
        .get(),
    ).toEqual({ id: 101 })
  })
})

// The migrator wraps the SQLite error; the innermost cause names the
// failed check.
function failure(run: () => unknown) {
  try {
    run()
  } catch (error) {
    let root = error as Error
    while (root.cause instanceof Error) root = root.cause
    return { message: (error as Error).message, root: root.message }
  }
  return { message: 'no error', root: 'no error' }
}

describe('a migration that cannot finish', () => {
  function oldState(sqlite: Database.Database) {
    return {
      migrations: rows(
        sqlite,
        'SELECT count(*) AS count FROM __drizzle_migrations',
      ),
      tables: rows(
        sqlite,
        `SELECT name, instr(sql, 'AUTOINCREMENT') > 0 AS never_reuses
           FROM sqlite_master
          WHERE name IN ('case', 'contract', 'payment', 'sqlite_sequence')
             OR name LIKE '%__new_%'
          ORDER BY name`,
      ),
      cases: rows(sqlite, 'SELECT * FROM "case" ORDER BY id'),
      contracts: rows(sqlite, 'SELECT * FROM contract ORDER BY id'),
      payments: rows(sqlite, 'SELECT * FROM payment ORDER BY id'),
      links: rows(
        sqlite,
        'SELECT * FROM contract_document ORDER BY contract_id, document_id',
      ),
    }
  }

  const UNCHANGED = {
    migrations: [{ count: 10 }],
    tables: [
      { name: 'case', never_reuses: 0 },
      { name: 'contract', never_reuses: 0 },
      { name: 'payment', never_reuses: 0 },
    ],
    cases: EXPECTED_CASES,
    contracts: EXPECTED_CONTRACTS,
    payments: EXPECTED_PAYMENTS,
    links: [
      { contract_id: 2, document_id: 1, origin: 'ai' },
      { contract_id: 5, document_id: 1, origin: 'user' },
      { contract_id: 5, document_id: 2, origin: 'user' },
    ],
  }

  it('leaves the database unchanged when a reference points nowhere', () => {
    const dataDir = newDataDir()
    // A letter whose case is missing; with enforcement on this cannot happen,
    // so the migration stops rather than guess.
    createOldDatabase(dataDir, 'UPDATE document SET case_id = 99 WHERE id = 2')
    expect(failure(() => openDatabase(dataDir)).message).toBe(
      'Die Datenbank konnte nicht aktualisiert werden; sie ist unverändert. Diese Einträge verweisen ins Leere: document Zeile 2 → case.',
    )

    const sqlite = new Database(join(dataDir, 'postfuchs.sqlite'))
    onTestFinished(() => {
      sqlite.close()
    })
    expect(oldState(sqlite)).toEqual(UNCHANGED)
  })

  it('refuses to run with enforcement on instead of dropping letter links', () => {
    const dataDir = newDataDir()
    createOldDatabase(dataDir)
    const sqlite = new Database(join(dataDir, 'postfuchs.sqlite'))
    onTestFinished(() => {
      sqlite.close()
    })
    sqlite.pragma('foreign_keys = ON')
    const folder = stageOldMigrations(dataDir, MIGRATIONS_BEFORE_REBUILD + 1)
    expect(
      failure(() => migrate(drizzle(sqlite), { migrationsFolder: folder }))
        .root,
    ).toBe('CHECK constraint failed: migration_0010_needs_foreign_keys_off')
    expect(oldState(sqlite)).toEqual(UNCHANGED)
  })

  it('stops instead of losing an index or trigger added by hand', () => {
    const dataDir = newDataDir()
    createOldDatabase(
      dataDir,
      'CREATE INDEX case_title_by_hand ON "case" (title)',
    )
    expect(failure(() => openDatabase(dataDir)).message).toBe(
      'Die Datenbank konnte nicht aktualisiert werden; sie ist unverändert. An den Tabellen „case“, „contract“ oder „payment“ hängen von Hand angelegte Indizes oder Trigger; bitte entfernen und PostFuchs neu starten.',
    )
    const sqlite = new Database(join(dataDir, 'postfuchs.sqlite'))
    onTestFinished(() => {
      sqlite.close()
    })
    expect(oldState(sqlite)).toEqual(UNCHANGED)
    expect(
      rows(
        sqlite,
        `SELECT name FROM sqlite_master WHERE name = 'case_title_by_hand'`,
      ),
    ).toEqual([{ name: 'case_title_by_hand' }])
  })

  it('rolls back a later migration that leaves a reference pointing nowhere', () => {
    const dataDir = newDataDir()
    createOldDatabase(dataDir)
    // An invented migration 0011 that relies on letter links being deleted
    // along with their contract; with enforcement off they are not.
    const folder = stageOldMigrations(dataDir, MIGRATIONS_BEFORE_REBUILD + 1)
    const journal = {
      ...migrationJournal,
      entries: [
        ...migrationJournal.entries.slice(0, MIGRATIONS_BEFORE_REBUILD + 1),
        {
          idx: 11,
          version: '6',
          when: 1895000000000,
          tag: '0011_invented_cascade',
          breakpoints: true,
        },
      ],
    }
    writeFileSync(
      join(folder, 'meta', '_journal.json'),
      JSON.stringify(journal),
    )
    writeFileSync(
      join(folder, '0011_invented_cascade.sql'),
      'DELETE FROM contract WHERE id = 2;',
    )

    const sqlite = new Database(join(dataDir, 'postfuchs.sqlite'))
    onTestFinished(() => {
      sqlite.close()
    })
    expect(failure(() => migrateDatabase(sqlite, folder)).message).toBe(
      'Die Datenbank konnte nicht aktualisiert werden; sie ist unverändert. Diese Einträge verweisen ins Leere: contract_document Zeile 1 → contract.',
    )
    // Neither 0010 nor 0011 is applied.
    expect(oldState(sqlite)).toEqual(UNCHANGED)
    expect(sqlite.pragma('foreign_keys', { simple: true })).toBe(1)
  })

  it('passes any other failure on as it is', () => {
    const dataDir = newDataDir()
    // Before the login migration (0004) usernames were not lowercased; two
    // that differ only in case make it fail.
    const folder = stageOldMigrations(dataDir, 4)
    const old = new Database(join(dataDir, 'postfuchs.sqlite'))
    try {
      migrate(drizzle(old), { migrationsFolder: folder })
      old.exec(`
        INSERT INTO user_account (id, username, password_hash, display_name) VALUES
          (1, 'Erika', 'synthetic-placeholder', 'Erika'),
          (2, 'erika', 'synthetic-placeholder', 'Erika');
      `)
    } finally {
      old.close()
    }

    let thrown: unknown
    try {
      openDatabase(dataDir)
    } catch (error) {
      thrown = error
    }
    expect(thrown).not.toBeInstanceOf(DatabaseMigrationError)
    expect((thrown as { code?: string }).code).toBe('SQLITE_CONSTRAINT_UNIQUE')

    const sqlite = new Database(join(dataDir, 'postfuchs.sqlite'))
    onTestFinished(() => {
      sqlite.close()
    })
    expect(
      rows(sqlite, 'SELECT count(*) AS count FROM __drizzle_migrations'),
    ).toEqual([{ count: 4 }])
    expect(
      rows(sqlite, 'SELECT username FROM user_account ORDER BY id'),
    ).toEqual([{ username: 'Erika' }, { username: 'erika' }])
  })

  it('tells whoever starts the server why it stopped', async () => {
    const environment = tempEnvironment()
    const { dataDir } = loadConfig(environment)
    createOldDatabase(
      dataDir,
      'UPDATE payment SET paid_by_account_id = 8 WHERE id = 4',
    )
    const entry = fileURLToPath(new URL('../src/index.ts', import.meta.url))
    const server = spawn(process.execPath, ['--import', 'tsx', entry], {
      env: {
        ...environment,
        LOG_LEVEL: 'silent',
        // Never listened on: the database stops the start first.
        POSTFUCHS_PORT: '39123',
        TMPDIR: process.env.TMPDIR,
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    const exited = new Promise((resolve) => server.once('exit', resolve))
    onTestFinished(async () => {
      server.kill('SIGKILL')
      await exited
    })
    let errors = ''
    server.stderr.on('data', (chunk: Buffer) => {
      errors += chunk.toString()
    })
    const exitCode = await exited
    expect(exitCode).toBe(1)
    expect(errors).toBe(
      'Die Datenbank konnte nicht aktualisiert werden; sie ist unverändert. Diese Einträge verweisen ins Leere: payment Zeile 4 → user_account.\n',
    )
  }, 30_000)
})

describe('a new database', () => {
  it('creates the table for repeatable standalone transfers', () => {
    const { sqlite } = openDatabase(newDataDir())
    onTestFinished(() => {
      sqlite.close()
    })
    expect(
      rows(
        sqlite,
        "SELECT name, type, pk FROM pragma_table_info('transfer_create_request') ORDER BY cid",
      ),
    ).toEqual([
      { name: 'id', type: 'TEXT', pk: 1 },
      { name: 'signature', type: 'TEXT', pk: 0 },
      { name: 'transfer_id', type: 'INTEGER', pk: 0 },
    ])
  })

  it('records migrations exactly as drizzle does', () => {
    const ours = openDatabase(newDataDir()).sqlite
    onTestFinished(() => {
      ours.close()
    })
    const theirs = new Database(':memory:')
    onTestFinished(() => {
      theirs.close()
    })
    theirs.pragma('foreign_keys = OFF')
    migrate(drizzle(theirs), {
      migrationsFolder: fileURLToPath(new URL('../drizzle/', import.meta.url)),
    })
    const bookkeeping = (sqlite: Database.Database) =>
      rows(
        sqlite,
        'SELECT hash, created_at FROM __drizzle_migrations ORDER BY created_at',
      )
    expect(bookkeeping(ours)).toEqual(bookkeeping(theirs))
    expect(bookkeeping(ours)).toHaveLength(49)
    expect(migrationJournal.entries.at(-1)?.tag).toBe('0048_verlauf_ereignis')
    // drizzle's migrator finds nothing left to do.
    migrate(drizzle(ours), {
      migrationsFolder: fileURLToPath(new URL('../drizzle/', import.meta.url)),
    })
    expect(bookkeeping(ours)).toHaveLength(49)
  })

  it('never hands out the number of a deleted entry again', () => {
    const { sqlite } = openDatabase(newDataDir())
    onTestFinished(() => {
      sqlite.close()
    })
    sqlite.exec(`
      INSERT INTO sender (name, normalized_name) VALUES ('Erfunden GmbH', 'erfunden gmbh');
      INSERT INTO document (sha256, source, original_file_name, original_path)
        VALUES ('${'d'.repeat(64)}', 'scan', 'neu.pdf', 'archiv/neu.pdf');
      INSERT INTO "case" (title) VALUES ('Erster'), ('Zweiter');
      INSERT INTO contract (kind, provider_id) VALUES ('vertrag', 1), ('vertrag', 1);
      INSERT INTO payment (case_id, document_id, amount_cents, recipient)
        VALUES (1, 1, 100, 'Erfunden GmbH'), (1, 1, 200, 'Erfunden GmbH');
      DELETE FROM contract WHERE id = 2;
      DELETE FROM payment WHERE id = 2;
      DELETE FROM "case" WHERE id = 2;
    `)
    const next = (sql: string) => sqlite.prepare(sql).get()
    expect(
      next(
        `INSERT INTO contract (kind, provider_id) VALUES ('vertrag', 1) RETURNING id`,
      ),
    ).toEqual({ id: 3 })
    expect(
      next(`INSERT INTO "case" (title) VALUES ('Dritter') RETURNING id`),
    ).toEqual({
      id: 3,
    })
    expect(
      next(
        `INSERT INTO payment (case_id, document_id, amount_cents, recipient)
         VALUES (1, 1, 300, 'Erfunden GmbH') RETURNING id`,
      ),
    ).toEqual({ id: 3 })
  })
})

it('adds reset tracking without changing existing passwords or sessions', () => {
  const dataDir = newDataDir()
  const folder = stageOldMigrations(dataDir, 33)
  const old = new Database(join(dataDir, 'postfuchs.sqlite'))
  try {
    old.pragma('foreign_keys = OFF')
    migrate(drizzle(old), { migrationsFolder: folder })
    old.exec(`
      INSERT INTO user_account (id, username, display_name, password_hash)
        VALUES (2, 'probe.test', 'Probe', 'synthetic-hash');
      INSERT INTO session (id, account_id, data, expires_at)
        VALUES ('synthetic-session-id', 2, '{}', 100000000);
    `)
  } finally {
    old.close()
  }
  const { sqlite } = openDatabase(dataDir)
  onTestFinished(() => {
    sqlite.close()
  })
  expect(
    rows(
      sqlite,
      'SELECT id, password_hash, password_reset_at FROM user_account',
    ),
  ).toEqual([
    { id: 2, password_hash: 'synthetic-hash', password_reset_at: null },
  ])
  expect(
    rows(sqlite, 'SELECT id, account_id, data, expires_at FROM session'),
  ).toEqual([
    {
      id: 'synthetic-session-id',
      account_id: 2,
      data: '{}',
      expires_at: 100000000,
    },
  ])
})
