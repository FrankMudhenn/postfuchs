// Migration 0016 (#81) rebuilds document, payment, sender and tag so their
// numbers are never handed out again. Every row, every column (also those of
// the sender directory, #19), every reference, index and trigger must
// survive. All values here are invented.
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { migrate } from 'drizzle-orm/better-sqlite3/migrator'
import { describe, expect, it, onTestFinished } from 'vitest'
import migrationJournal from '../drizzle/meta/_journal.json' with { type: 'json' }
import { loadConfig } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import { tempEnvironment } from './fixtures.js'

// Migrations 0000 to 0015: the state before the trash.
const MIGRATIONS_BEFORE_TRASH = 16

function stageOldMigrations(dataDir: string) {
  const folder = join(dataDir, 'migrations-before-trash')
  const entries = migrationJournal.entries.slice(0, MIGRATIONS_BEFORE_TRASH)
  expect(entries.at(-1)?.tag).toBe('0015_sender_directory')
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

const OLD_ROWS = `
  INSERT INTO user_account (id, username, password_hash, display_name, created_at)
    VALUES (3, 'erika', 'synthetic-placeholder', 'Erika', '2026-10-01 08:00:00');
  INSERT INTO sender (id, name, normalized_name, origin, created_at, kind, address,
      phone, email, website, notes, user_fields, detail_dates) VALUES
    (4, 'Quokka Inkasso GmbH', 'quokka inkasso', 'ai', '2026-10-02 08:00:00',
      'inkasso', 'Musterweg 1, 12345 Musterstadt', '01234 5678', 'post@quokka.example',
      'https://quokka.example', NULL, '[]', '{"address":"2026-10-02"}'),
    (9, 'Wombat Wasser AG', 'wombat wasser', 'user', '2026-10-03 08:00:00',
      'versorger', NULL, NULL, NULL, NULL, 'Zählernummer am Keller', '["notes"]', '{}');
  INSERT INTO sender_alias (id, sender_id, name, normalized_name, created_at)
    VALUES (2, 9, 'Wombat Wasserwerke', 'wombat wasserwerke', '2026-10-04 08:00:00');
  INSERT INTO sender_iban (id, sender_id, iban, confirmed_at, confirmed_by_account_id)
    VALUES (5, 9, 'DE89370400440532013000', '2026-10-05 08:00:00', 3);
  INSERT INTO sender_reference (id, sender_id, kind, value, created_at)
    VALUES (6, 9, 'kunde', 'K-4711', '2026-10-06 08:00:00');
  INSERT INTO sender_suggestion_dismissed (sender_id, other_sender_id, created_at)
    VALUES (4, 9, '2026-10-07 08:00:00');
  INSERT INTO "case" (id, title, sender_id, origin) VALUES (7, 'Forderung Wombat', 9, 'ai');
  INSERT INTO document (id, sha256, source, original_file_name, original_path,
      received_at, sender_id, sender_name_read, creditor_id, creditor_name_read,
      case_id, summary, ocr_text, ocr_status, analysis_status, legacy,
      created_at, updated_at) VALUES
    (12, '${'e'.repeat(64)}', 'scan', 'inkasso.pdf', '2026/10/${'e'.repeat(64)}/original.pdf',
      '2026-10-08 09:00:00', 4, 'Quokka Inkasso', 9, 'Wombat Wasser',
      7, 'Erfundene Mahnung Beutelmarder', 'Erfundener Text Beutelmarder',
      'complete', 'complete', 0, '2026-10-08 09:00:00', '2026-10-08 09:00:00'),
    (15, '${'f'.repeat(64)}', 'privat', 'privat.pdf', '2026/10/${'f'.repeat(64)}/original.pdf',
      '2026-10-09 09:00:00', NULL, NULL, NULL, NULL,
      NULL, NULL, 'Erfundener privater Text', 'complete', 'skipped', 1,
      '2026-10-09 09:00:00', '2026-10-09 09:00:00');
  INSERT INTO tag (id, name, origin) VALUES (8, 'Wasser', 'ai');
  INSERT INTO document_tag (document_id, tag_id, origin) VALUES (12, 8, 'ai');
  INSERT INTO payment (id, case_id, document_id, amount_cents, recipient, status,
      remainder_cents, remainder_basis_cents, remainder_confirmed_at,
      remainder_confirmed_by_account_id) VALUES
    (21, 7, 12, 9900, 'Quokka Inkasso GmbH', 'offen', 1900, 9900,
      '2026-10-10 08:00:00.000', 3);
`

function migrated() {
  const dataDir = loadConfig(tempEnvironment()).dataDir
  const folder = stageOldMigrations(dataDir)
  const old = new Database(join(dataDir, 'postfuchs.sqlite'))
  old.pragma('foreign_keys = OFF')
  migrate(drizzle(old), { migrationsFolder: folder })
  old.exec(OLD_ROWS)
  // As 0010 left it: the payment counter is above the highest payment.
  old.exec(`UPDATE sqlite_sequence SET seq = 140 WHERE name = 'payment'`)
  old.close()
  const { sqlite } = openDatabase(dataDir)
  onTestFinished(() => {
    sqlite.close()
  })
  return sqlite
}

const rows = (sqlite: Database.Database, sql: string) =>
  sqlite.prepare(sql).all()

describe('migration 0016 on a database with the sender directory', () => {
  it('keeps every row and column of the rebuilt tables', () => {
    const sqlite = migrated()
    expect(rows(sqlite, 'SELECT * FROM sender ORDER BY id')).toEqual([
      {
        id: 4,
        name: 'Quokka Inkasso GmbH',
        normalized_name: 'quokka inkasso',
        origin: 'ai',
        created_at: '2026-10-02 08:00:00',
        kind: 'inkasso',
        address: 'Musterweg 1, 12345 Musterstadt',
        phone: '01234 5678',
        email: 'post@quokka.example',
        website: 'https://quokka.example',
        notes: null,
        user_fields: '[]',
        detail_dates: '{"address":"2026-10-02"}',
        iban_anchor_fixed: 0,
        iban_anchor: null,
        folder_rule_declined_at: null,
      },
      {
        id: 9,
        name: 'Wombat Wasser AG',
        normalized_name: 'wombat wasser',
        origin: 'user',
        created_at: '2026-10-03 08:00:00',
        kind: 'versorger',
        address: null,
        phone: null,
        email: null,
        website: null,
        notes: 'Zählernummer am Keller',
        user_fields: '["notes"]',
        detail_dates: '{}',
        iban_anchor_fixed: 0,
        iban_anchor: null,
        folder_rule_declined_at: null,
      },
    ])
    expect(
      rows(
        sqlite,
        `SELECT id, sender_id, sender_name_read, creditor_id, creditor_name_read,
           case_id, summary, source, analysis_status, legacy, deleted_at,
           deleted_by_account_id, purge_started_at, rescanned_at
         FROM document ORDER BY id`,
      ),
    ).toEqual([
      {
        id: 12,
        sender_id: 4,
        sender_name_read: 'Quokka Inkasso',
        creditor_id: 9,
        creditor_name_read: 'Wombat Wasser',
        case_id: 7,
        summary: 'Erfundene Mahnung Beutelmarder',
        source: 'scan',
        analysis_status: 'complete',
        legacy: 0,
        deleted_at: null,
        deleted_by_account_id: null,
        purge_started_at: null,
        rescanned_at: null,
      },
      {
        id: 15,
        sender_id: null,
        sender_name_read: null,
        creditor_id: null,
        creditor_name_read: null,
        case_id: null,
        summary: null,
        source: 'privat',
        analysis_status: 'skipped',
        legacy: 1,
        deleted_at: null,
        deleted_by_account_id: null,
        purge_started_at: null,
        rescanned_at: null,
      },
    ])
    expect(
      rows(
        sqlite,
        `SELECT id, case_id, document_id, amount_cents, status, remainder_cents,
           remainder_basis_cents, remainder_confirmed_at,
           remainder_confirmed_by_account_id, letter_deleted_at,
           deleted_letter_sender_id
         FROM payment`,
      ),
    ).toEqual([
      {
        id: 21,
        case_id: 7,
        document_id: 12,
        amount_cents: 9900,
        status: 'offen',
        remainder_cents: 1900,
        remainder_basis_cents: 9900,
        remainder_confirmed_at: '2026-10-10 08:00:00.000',
        remainder_confirmed_by_account_id: 3,
        letter_deleted_at: null,
        deleted_letter_sender_id: null,
      },
    ])
    expect(rows(sqlite, 'SELECT * FROM tag')).toEqual([
      {
        id: 8,
        name: 'Wasser',
        origin: 'ai',
        shelf_position: null,
        color: null,
        ai_filing: 0,
      },
    ])
    // The tables of the sender directory are untouched.
    expect(rows(sqlite, 'SELECT * FROM sender_alias')).toEqual([
      {
        id: 2,
        sender_id: 9,
        name: 'Wombat Wasserwerke',
        normalized_name: 'wombat wasserwerke',
        created_at: '2026-10-04 08:00:00',
      },
    ])
    expect(rows(sqlite, 'SELECT * FROM sender_iban')).toEqual([
      {
        id: 5,
        sender_id: 9,
        iban: 'DE89370400440532013000',
        confirmed_at: '2026-10-05 08:00:00',
        confirmed_by_account_id: 3,
      },
    ])
    expect(rows(sqlite, 'SELECT * FROM sender_reference')).toEqual([
      {
        id: 6,
        sender_id: 9,
        kind: 'kunde',
        value: 'K-4711',
        created_at: '2026-10-06 08:00:00',
      },
    ])
    expect(rows(sqlite, 'SELECT * FROM sender_suggestion_dismissed')).toEqual([
      { sender_id: 4, other_sender_id: 9, created_at: '2026-10-07 08:00:00' },
    ])
    expect(
      rows(sqlite, 'SELECT name, seq FROM sqlite_sequence ORDER BY name'),
    ).toEqual(
      expect.arrayContaining([
        { name: 'document', seq: 15 },
        { name: 'payment', seq: 140 },
        { name: 'sender', seq: 1009 },
        { name: 'tag', seq: 8 },
      ]),
    )
    expect(sqlite.pragma('foreign_key_check')).toEqual([])
  })

  it('keeps references, cascades, indexes, triggers and the full-text index', () => {
    const sqlite = migrated()
    expect(
      rows(
        sqlite,
        `SELECT "table", "from", "to", on_delete FROM pragma_foreign_key_list('document')
         ORDER BY "from"`,
      ),
    ).toEqual([
      { table: 'case', from: 'case_id', to: 'id', on_delete: 'NO ACTION' },
      { table: 'sender', from: 'creditor_id', to: 'id', on_delete: 'SET NULL' },
      {
        table: 'user_account',
        from: 'deleted_by_account_id',
        to: 'id',
        on_delete: 'NO ACTION',
      },
      { table: 'sender', from: 'sender_id', to: 'id', on_delete: 'NO ACTION' },
    ])
    expect(
      rows(
        sqlite,
        `SELECT name FROM sqlite_master WHERE type IN ('index', 'trigger')
           AND tbl_name IN ('document', 'payment', 'sender', 'tag')
           AND name NOT LIKE 'sqlite_autoindex_%' ORDER BY name`,
      ),
    ).toEqual([
      { name: 'document_analysis_queue_idx' },
      { name: 'document_case_idx' },
      { name: 'document_deleted_idx' },
      { name: 'document_fts_delete' },
      { name: 'document_fts_insert' },
      { name: 'document_fts_update' },
      { name: 'document_private_no_analysis' },
      { name: 'document_private_skip_analysis' },
      { name: 'document_sender_idx' },
      { name: 'document_sha256_unique' },
      { name: 'payment_case_idx' },
      { name: 'payment_document_idx' },
      { name: 'payment_due_date_idx' },
      { name: 'payment_transfer_idx' },
      { name: 'sender_normalized_name_unique' },
      { name: 'tag_name_unique' },
    ])
    // Full-text search still finds the old letter and follows changes.
    const search = (word: string) =>
      sqlite
        .prepare(`SELECT rowid FROM document_fts WHERE document_fts MATCH ?`)
        .pluck()
        .all(word)
    expect(search('Beutelmarder')).toEqual([12])
    sqlite.exec(
      `UPDATE document SET summary = 'Erfundener Ameisenbär' WHERE id = 12`,
    )
    expect(search('Ameisenbär')).toEqual([12])
    // "privat" stays private.
    expect(() =>
      sqlite.exec(
        `UPDATE document SET analysis_status = 'pending' WHERE id = 15`,
      ),
    ).toThrow('private documents are never analyzed')
    // Deleting a sender sets the creditor to null and takes its directory
    // rows along, as #19 set it up.
    sqlite.exec('DELETE FROM sender_suggestion_dismissed')
    sqlite.exec('UPDATE document SET sender_id = NULL WHERE sender_id = 9')
    sqlite.exec('DELETE FROM payment')
    sqlite.exec('UPDATE "case" SET sender_id = NULL')
    sqlite.exec('DELETE FROM sender WHERE id = 9')
    expect(
      sqlite
        .prepare('SELECT creditor_id FROM document WHERE id = 12')
        .pluck()
        .get(),
    ).toBeNull()
    expect(
      rows(
        sqlite,
        `SELECT (SELECT count(*) FROM sender_alias) AS aliases,
           (SELECT count(*) FROM sender_iban) AS ibans,
           (SELECT count(*) FROM sender_reference) AS refs`,
      ),
    ).toEqual([{ aliases: 0, ibans: 0, refs: 0 }])
    // New numbers are never ones in use before.
    expect(
      sqlite
        .prepare(
          `INSERT INTO sender (name, normalized_name) VALUES ('Neu', 'neu') RETURNING id`,
        )
        .pluck()
        .get(),
    ).toBe(1010)
  })
})
