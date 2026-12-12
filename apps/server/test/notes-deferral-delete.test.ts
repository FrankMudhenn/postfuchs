import { expect, it, onTestFinished, vi } from 'vitest'
import { loadConfig } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import { deleteNote } from '../src/notes/queries.js'
import { tempEnvironment } from './fixtures.js'
import { notesApp } from './notes-fixture.js'
import { taskApi } from './tasks-fixture.js'

it('reads payment deferral snapshots in bounded batches when deleting a note', () => {
  const database = openDatabase(loadConfig(tempEnvironment()).dataDir)
  const { sqlite } = database
  onTestFinished(() => {
    sqlite.close()
  })
  sqlite.exec(`
    INSERT INTO "case" (id, title) VALUES (1, 'Vorgang');
    INSERT INTO document (id, sha256, source, original_path, original_file_name)
    VALUES (1, 'synthetic-hash', 'scan', 'brief.pdf', 'brief.pdf');
    INSERT INTO note (id, document_id, kind, text, occurred_at, created_at)
    VALUES (1, 1, 'telefonat', 'Angerufen', '2026-11-22', '2026-11-22'),
           (2, 1, 'notiz', 'Später prüfen', '2026-11-22', '2026-11-22'),
           (3, 1, 'notiz', 'Später anrufen', '2026-11-22', '2026-11-22');
    WITH RECURSIVE ids(id) AS (VALUES (1) UNION ALL SELECT id+1 FROM ids WHERE id<205)
    INSERT INTO payment (id, case_id, document_id, amount_cents, currency, recipient, deferred_previous)
    SELECT id, 1, 1, 1000, 'EUR', 'Musterwerk',
      json_object('noteId', CASE WHEN id=205 THEN 2 ELSE 3 END, 'until', '2026-12-01')
    FROM ids;
  `)
  const batchSizes: number[] = []
  const prepare = sqlite.prepare.bind(sqlite)
  const spy = vi.spyOn(sqlite, 'prepare').mockImplementation((sql) => {
    const statement = prepare(sql)
    if (/\bFROM\s+payment\b/i.test(sql) && /\bAS\s+previous\b/i.test(sql)) {
      const all = statement.all.bind(statement)
      vi.spyOn(statement, 'all').mockImplementation((...args) => {
        const rows = all(...args)
        batchSizes.push(rows.length)
        return rows
      })
    }
    return statement
  })
  onTestFinished(() => spy.mockRestore())

  expect(deleteNote(database, 1)).toBe('ok')
  const snapshots = sqlite.prepare(
    `SELECT id, deferred_previous AS snapshot FROM payment WHERE id IN (1, 205) ORDER BY id`,
  )
  expect(snapshots.all()).toEqual([
    { id: 1, snapshot: '{"noteId":3,"until":"2026-12-01"}' },
    { id: 205, snapshot: '{"noteId":2,"until":"2026-12-01"}' },
  ])
  expect.soft(batchSizes.reduce((total, size) => total + size, 0)).toBe(205)
  expect.soft(Math.max(...batchSizes)).toBeLessThanOrEqual(100)

  expect(deleteNote(database, 2)).toBe('ok')
  expect(snapshots.all()).toEqual([
    { id: 1, snapshot: '{"noteId":3,"until":"2026-12-01"}' },
    { id: 205, snapshot: '{"noteId":null,"until":"2026-12-01"}' },
  ])
  expect(
    sqlite.prepare('SELECT id FROM note ORDER BY id').pluck().all(),
  ).toEqual([3])
})

it('does not restore the reason of a purged letter on its copy', async () => {
  const app = await notesApp()
  const { sqlite, client } = app
  const caseId = app.newCase('Vorgang')
  const original = app.letter({ caseId, receivedAt: '2026-11-20 08:00:00' })
  const first = app.payment(caseId, original)
  const defer = await client.send('POST', '/api/payments/defer', {
    ids: [first],
    until: '2026-12-01',
    deadlineCleared: false,
    reason: 'Später prüfen.',
  })
  expect(defer.statusCode, defer.body).toBe(200)

  const copy = app.letter({ caseId, receivedAt: '2026-11-22 11:01:00' })
  const second = app.payment(caseId, copy)
  // The case rules keep the newer copy open.
  sqlite
    .prepare("UPDATE payment SET status = 'ersetzt' WHERE id = ?")
    .run(first)
  app.setClock('2026-11-22T11:02:00.000Z')
  const change = await client.send('POST', '/api/payments/defer', {
    ids: [second],
    until: '2026-12-02',
    deadlineCleared: false,
    expectedDeferredAt: '2026-11-22 11:00:00.000',
    reason: null,
  })
  expect(change.statusCode, change.body).toBe(200)
  expect(
    sqlite
      .prepare(
        "SELECT json_extract(deferred_previous, '$.noteId') AS noteId FROM payment WHERE id = ?",
      )
      .get(second),
  ).toEqual({ noteId: 1 })

  const trash = await client.send('POST', '/api/trash', { ids: [original] })
  expect(trash.statusCode, trash.body).toBe(200)
  const purge = await client.send('POST', '/api/trash/purge', {
    ids: [original],
    seenAt: '2026-11-22T11:02:00.000Z',
  })
  expect(purge.statusCode, purge.body).toBe(200)
  expect(purge.json()).toEqual({ count: 1 })
  expect(
    sqlite.prepare('SELECT id FROM note WHERE document_id = ?').all(original),
  ).toEqual([])

  const undo = await client.send('POST', '/api/payments/undefer', {
    ids: [second],
    deferredAt: '2026-11-22 11:02:00.000',
    undo: true,
  })
  expect(undo.statusCode, undo.body).toBe(200)
  expect(
    sqlite
      .prepare(
        'SELECT deferred_note_id AS noteId, deferred_until AS until FROM payment WHERE id = ?',
      )
      .get(second),
  ).toEqual({ noteId: null, until: '2026-12-01' })
})

it.each(['payment', 'task'] as const)(
  'clears the deleted reason on a %s and keeps the deferral',
  async (table) => {
    const app = await notesApp()
    const { sqlite, client } = app
    const api = taskApi(client)
    const caseId = app.newCase('Vorgang')
    const documentId = app.letter({
      caseId,
      receivedAt: '2026-11-20 08:00:00',
    })
    const id =
      table === 'payment'
        ? app.payment(caseId, documentId, { dueDate: null })
        : await api.createTask({
            documentId,
            kind: 'sonstiges',
            title: 'Prüfen',
          })
    const path = table === 'payment' ? '/api/payments' : '/api/tasks'
    const read = sqlite.prepare(
      `SELECT deferred_note_id AS noteId, deferred_until AS until FROM ${table} WHERE id = ?`,
    )
    const defer = await client.send('POST', `${path}/defer`, {
      ids: [id],
      until: '2026-12-01',
      deadlineCleared: false,
      reason: 'Später prüfen.',
    })
    expect(defer.statusCode).toBe(200)
    const note = (await api.history(documentId)).entries.find(
      ({ kind }) => kind === 'notiz',
    )!

    expect(
      (await client.send('DELETE', `/api/notes/${note.id}`)).statusCode,
    ).toBe(200)
    expect(
      (await api.history(documentId)).entries.some(({ id }) => id === note.id),
    ).toBe(false)
    expect(read.get(id)).toEqual({ noteId: null, until: '2026-12-01' })
  },
)

it.each(['payment', 'task'] as const)(
  'does not restore a deleted %s reason after undoing two deferrals',
  async (table) => {
    const app = await notesApp()
    const { sqlite, client } = app
    const api = taskApi(client)
    const caseId = app.newCase('Vorgang')
    const documentId = app.letter({ caseId, receivedAt: '2026-11-20 08:00:00' })
    const id =
      table === 'payment'
        ? app.payment(caseId, documentId, { dueDate: null })
        : await api.createTask({
            documentId,
            kind: 'sonstiges',
            title: 'Prüfen',
          })
    const path = table === 'payment' ? '/api/payments' : '/api/tasks'
    for (const { minute, until, reason } of [
      { minute: '00', until: '2026-12-01', reason: 'Später prüfen.' },
      { minute: '01', until: '2026-12-02', reason: null },
      { minute: '02', until: '2026-12-03', reason: null },
    ]) {
      app.setClock(`2026-11-22T11:${minute}:00.000Z`)
      expect(
        (
          await client.send('POST', `${path}/defer`, {
            ids: [id],
            until,
            deadlineCleared: false,
            reason,
          })
        ).statusCode,
      ).toBe(200)
    }
    const note = (await api.history(documentId)).entries.find(
      ({ kind }) => kind === 'notiz',
    )!
    expect(
      (await client.send('DELETE', `/api/notes/${note.id}`)).statusCode,
    ).toBe(200)

    for (const deferredAt of [
      '2026-11-22 11:02:00.000',
      '2026-11-22 11:01:00.000',
    ])
      expect(
        (
          await client.send('POST', `${path}/undefer`, {
            ids: [id],
            deferredAt,
            undo: true,
          })
        ).statusCode,
      ).toBe(200)

    expect(
      sqlite
        .prepare(
          `SELECT deferred_note_id AS noteId, deferred_until AS until FROM ${table} WHERE id = ?`,
        )
        .get(id),
    ).toEqual({ noteId: null, until: '2026-12-01' })
  },
)
