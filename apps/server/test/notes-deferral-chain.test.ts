import Fastify from 'fastify'
import { expect, it, onTestFinished } from 'vitest'
import { loadConfig } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import { deleteNote } from '../src/notes/queries.js'
import { deferPayments, undeferPayments } from '../src/payments/deferrals.js'
import { deferTasks, undeferTasks } from '../src/tasks/defer-actions.js'
import { purgeLetters } from '../src/trash/trash.js'
import { tempEnvironment } from './fixtures.js'

const deferrableTables = ['payment', 'task'] as const

function deferralDatabase() {
  const { dataDir, archiveDir } = loadConfig(tempEnvironment())
  const database = openDatabase(dataDir)
  onTestFinished(() => {
    database.sqlite.close()
  })
  database.sqlite.exec(`
    INSERT INTO user_account (id, username, display_name, password_hash)
    VALUES (1, 'reader.one', 'Reader One', 'unused'),
      (2, 'reader.two', 'Reader Two', 'unused'),
      (3, 'reader.three', 'Reader Three', 'unused');
    INSERT INTO "case" (id, title) VALUES (1, 'Paper lanterns');
    INSERT INTO document (id, sha256, source, original_path, original_file_name,
      case_id, received_at)
    VALUES (1, 'synthetic-lantern-hash', 'scan', 'lantern.pdf', 'lantern.pdf',
      1, '2026-11-20 08:00:00');
    INSERT INTO payment (id, case_id, document_id, amount_cents, currency, recipient)
    VALUES (1, 1, 1, 1234, 'EUR', 'Paper Lantern Workshop');
    INSERT INTO task (id, document_id, source, kind, title, created_at)
    VALUES (1, 1, 'nutzer', 'sonstiges', 'Count the lanterns', '2026-11-20');
  `)
  return { database, archiveDir }
}

function parsePrevious(key: string, value: unknown): unknown {
  // Each earlier snapshot is another JSON string inside the enclosing one.
  return key === 'previous' && typeof value === 'string'
    ? JSON.parse(value, parsePrevious)
    : value
}

it.each(deferrableTables)(
  'clears only the oldest reason from three %s deferrals and restores each stage',
  (table) => {
    const { database } = deferralDatabase()
    const { sqlite } = database
    const [defer, undo] =
      table === 'payment'
        ? [deferPayments, undeferPayments]
        : [deferTasks, undeferTasks]
    const read = sqlite.prepare<
      [],
      {
        until: string | null
        deadlineCleared: number
        deferredAt: string | null
        byAccountId: number | null
        noteId: number | null
        previous: string | null
      }
    >(
      `SELECT deferred_until AS "until", deferred_deadline_cleared AS deadlineCleared,
         deferred_at AS deferredAt, deferred_by_account_id AS byAccountId,
         deferred_note_id AS noteId, deferred_previous AS previous
       FROM ${table} WHERE id = 1`,
    )
    const current = () => {
      const { deadlineCleared, previous, ...fields } = read.get()!
      return {
        ...fields,
        deadlineCleared: deadlineCleared === 1,
        previous:
          previous === null ? null : JSON.parse(previous, parsePrevious),
      }
    }

    for (const { accountId, now, until, deadlineCleared, reason } of [
      {
        accountId: 1,
        now: '2026-11-22T11:00:00.000Z',
        until: '2026-12-01',
        deadlineCleared: false,
        reason: 'Sort the paper.',
      },
      {
        accountId: 2,
        now: '2026-11-22T11:01:00.000Z',
        until: '2026-12-02',
        deadlineCleared: true,
        reason: 'The workshop agreed to wait.',
      },
      {
        accountId: 3,
        now: '2026-11-22T11:02:00.000Z',
        until: '2026-12-03',
        deadlineCleared: false,
        reason: 'Count the spare lanterns.',
      },
    ])
      expect(
        defer(
          database,
          { ids: [1], until, deadlineCleared, reason },
          accountId,
          new Date(now),
        ),
      ).toHaveProperty('deferredAt')

    const first = {
      until: '2026-12-01',
      deadlineCleared: false,
      deferredAt: '2026-11-22 11:00:00.000',
      byAccountId: 1,
      noteId: 1,
      previous: null,
    }
    const second = {
      until: '2026-12-02',
      deadlineCleared: true,
      deferredAt: '2026-11-22 11:01:00.000',
      byAccountId: 2,
      noteId: 2,
      previous: first,
    }
    const third = {
      until: '2026-12-03',
      deadlineCleared: false,
      deferredAt: '2026-11-22 11:02:00.000',
      byAccountId: 3,
      noteId: 3,
      previous: second,
    }
    expect(current()).toEqual(third)

    expect(deleteNote(database, 1)).toBe('ok')
    const firstWithoutReason = { ...first, noteId: null }
    const secondWithClearedChain = { ...second, previous: firstWithoutReason }
    expect(current()).toEqual({ ...third, previous: secondWithClearedChain })
    expect(
      sqlite.prepare('SELECT id FROM note ORDER BY id').pluck().all(),
    ).toEqual([2, 3])

    const now = new Date('2026-11-22T11:03:00.000Z')
    for (const [deferredAt, expected] of [
      ['2026-11-22 11:02:00.000', secondWithClearedChain],
      ['2026-11-22 11:01:00.000', firstWithoutReason],
      [
        '2026-11-22 11:00:00.000',
        {
          until: null,
          deadlineCleared: false,
          deferredAt: null,
          byAccountId: null,
          noteId: null,
          previous: null,
        },
      ],
    ] as const) {
      expect(undo(database, { ids: [1], deferredAt, undo: true }, now)).toBe(
        'ok',
      )
      expect(current()).toEqual(expected)
    }
  },
)

it('clears only reasons from the purged letter in other payments and tasks', async () => {
  const { database, archiveDir } = deferralDatabase()
  const { sqlite } = database
  sqlite.exec(`
    INSERT INTO document (id, sha256, source, original_path, original_file_name, deleted_at)
    VALUES (2, 'synthetic-purge-hash', 'scan', 'purge.pdf', 'purge.pdf', '2026-11-22T10:00:00Z'),
      (3, 'synthetic-keep-hash', 'scan', 'keep.pdf', 'keep.pdf', NULL);
    INSERT INTO note (id, document_id, kind, text, occurred_at, created_at)
    VALUES (11, 2, 'notiz', 'Count the boxes.', '2026-11-20', '2026-11-20'),
      (12, 2, 'notiz', 'Wait for more boxes.', '2026-11-21', '2026-11-21'),
      (13, 3, 'notiz', 'Sort the spare paper.', '2026-11-20', '2026-11-20');
    INSERT INTO payment (id, case_id, document_id, amount_cents, currency, recipient)
    VALUES (2, 1, 1, 5678, 'EUR', 'Paper Lantern Workshop');
    INSERT INTO task (id, document_id, source, kind, title, created_at)
    VALUES (2, 1, 'nutzer', 'sonstiges', 'Fold the paper', '2026-11-20');
  `)
  for (const table of deferrableTables)
    sqlite.exec(`
      UPDATE ${table} SET deferred_note_id = 11,
        deferred_previous = json_object('noteId', 12, 'previous', '{"noteId":13}')
        WHERE id = 1;
      UPDATE ${table} SET deferred_note_id = 13,
        deferred_previous = json_object('noteId', 11) WHERE id = 2;
    `)

  const app = Fastify()
  onTestFinished(() => app.close())
  expect(
    await purgeLetters(
      database,
      archiveDir,
      [2],
      new Date('2026-11-22T11:00:00Z'),
      app.log,
    ),
  ).toEqual({ count: 1 })

  expect(
    sqlite.prepare('SELECT id FROM document ORDER BY id').pluck().all(),
  ).toEqual([1, 3])
  expect(
    sqlite.prepare('SELECT id FROM note ORDER BY id').pluck().all(),
  ).toEqual([13])
  for (const table of deferrableTables) {
    expect(
      sqlite
        .prepare(
          `SELECT id, deferred_note_id AS current,
           json_extract(deferred_previous, '$.noteId') AS previous,
           json_extract(json_extract(deferred_previous, '$.previous'), '$.noteId') AS oldest
         FROM ${table} ORDER BY id`,
        )
        .all(),
    ).toEqual([
      { id: 1, current: null, previous: null, oldest: 13 },
      { id: 2, current: 13, previous: null, oldest: null },
    ])
  }
  expect(sqlite.pragma('foreign_key_check')).toEqual([])
  expect(
    sqlite
      .prepare(
        `
      SELECT p.deferred_note_id FROM payment p LEFT JOIN note n ON n.id = p.deferred_note_id
      WHERE p.deferred_note_id IS NOT NULL AND n.id IS NULL
      UNION ALL
      SELECT t.deferred_note_id FROM task t LEFT JOIN note n ON n.id = t.deferred_note_id
      WHERE t.deferred_note_id IS NOT NULL AND n.id IS NULL
    `,
      )
      .all(),
  ).toEqual([])
})

it('deletes a note and leaves malformed snapshots untouched', () => {
  const { database } = deferralDatabase()
  const { sqlite } = database
  sqlite.exec(`
    INSERT INTO note (id, document_id, kind, text, occurred_at, created_at)
    VALUES (7, 1, 'notiz', 'Check the folds.', '2026-11-20', '2026-11-20');
    UPDATE payment SET deferred_note_id = 7, deferred_previous = '{"noteId":7,' WHERE id = 1;
    UPDATE task SET deferred_note_id = 7, deferred_previous = '{"noteId":7,' WHERE id = 1;
  `)

  expect(deleteNote(database, 7)).toBe('ok')
  expect(sqlite.prepare('SELECT id FROM note').all()).toEqual([])
  for (const table of deferrableTables)
    expect(
      sqlite
        .prepare(
          `SELECT deferred_note_id, deferred_previous FROM ${table} WHERE id = 1`,
        )
        .get(),
    ).toEqual({ deferred_note_id: null, deferred_previous: '{"noteId":7,' })
})
