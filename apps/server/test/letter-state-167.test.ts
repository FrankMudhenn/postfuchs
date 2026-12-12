import type {
  DocumentDetail,
  DocumentListResponse,
  SenderDetail,
} from '@postfuchs/shared'
import { expect, it, onTestFinished } from 'vitest'
import { loadConfig } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import { letterStates } from '../src/documents/letter-state.js'
import { tempEnvironment } from './fixtures.js'
import { startTrashApp } from './trash-fixture.js'

const today = '2026-11-22'
const now = () => new Date('2026-11-22T11:00:00Z')

function seed(sqlite: ReturnType<typeof openDatabase>['sqlite']) {
  sqlite.exec(`
    INSERT INTO sender (id, name, normalized_name) VALUES
      (1, 'Pappdrachen-Post', 'pappdrachen-post'),
      (2, 'Faltstern-Büro', 'faltstern-büro');
    WITH RECURSIVE numbers(id) AS (VALUES (1) UNION ALL SELECT id+1 FROM numbers WHERE id<23)
    INSERT INTO "case" (id, title) SELECT id, 'Pappdrachen ' || id FROM numbers;
    INSERT INTO document (id, sha256, source, original_file_name, original_path,
      sender_id, case_id, received_at, doc_type, analysis_status, ocr_status)
    SELECT id, printf('%064x', id), 'scan', 'faltbrief-' || id || '.pdf',
      'faltbrief.pdf', 1,
      CASE id WHEN 14 THEN 6 WHEN 15 THEN 5 WHEN 23 THEN 4 ELSE id END,
      '2026-11-01 10:00:00', 'info', 'complete', 'complete'
    FROM "case";
    UPDATE document SET deleted_at = '2026-11-21 08:00:00' WHERE id = 14;
    UPDATE document SET creditor_id = 2 WHERE id = 5;

    INSERT INTO payment (id, document_id, case_id, amount_cents, recipient,
      status, due_date, paid_at, settled_at, deferred_until, deferred_at)
    VALUES
      (101, 1, 1, 300, 'Pappdrachen-Post', 'offen', NULL, NULL, NULL, NULL, NULL),
      (201, 2, 2, 300, 'Pappdrachen-Post', 'offen', NULL, NULL, NULL, '2027-01-15', '2026-11-10 08:00:00'),
      (301, 3, 3, 300, 'Pappdrachen-Post', 'offen', NULL, NULL, NULL, '2026-11-21', '2026-11-10 08:00:00'),
      (501, 5, 5, 300, 'Pappdrachen-Post', 'ersetzt', NULL, NULL, NULL, NULL, NULL),
      (601, 6, 6, 300, 'Pappdrachen-Post', 'ersetzt', NULL, NULL, NULL, NULL, NULL),
      (701, 7, 7, 300, 'Pappdrachen-Post', 'bezahlt', NULL, '2026-11-18', '2026-11-19 08:00:00', NULL, NULL),
      (901, 9, 9, 300, 'Pappdrachen-Post', 'ersetzt', NULL, NULL, NULL, NULL, NULL),
      (1001, 10, 10, 300, 'Pappdrachen-Post', 'ersetzt', NULL, NULL, NULL, NULL, NULL),
      (1201, 12, 12, 300, 'Pappdrachen-Post', 'altbestand', NULL, NULL, NULL, NULL, NULL),
      (1401, 14, 6, 300, 'Pappdrachen-Post', 'offen', NULL, NULL, NULL, NULL, NULL),
      (1501, 15, 5, 300, 'Pappdrachen-Post', 'offen', NULL, NULL, NULL, '2027-01-15', '2026-11-10 08:00:00'),
      (1601, 16, 16, 300, 'Pappdrachen-Post', 'offen', NULL, NULL, NULL, '2027-01-15', '2026-11-10 08:00:00'),
      (1602, 16, 16, 400, 'Pappdrachen-Post', 'offen', NULL, NULL, NULL, NULL, NULL),
      (1701, 17, 17, 300, 'Pappdrachen-Post', 'offen', NULL, NULL, NULL, '2027-01-15', '2026-11-10 08:00:00'),
      (1702, 17, 17, 400, 'Pappdrachen-Post', 'offen', '2026-12-05', NULL, NULL, '2027-01-15', '2026-11-10 08:00:00'),
      (1801, 18, 18, 300, 'Pappdrachen-Post', 'nicht_zu_bezahlen', NULL, NULL, NULL, NULL, NULL),
      (2101, 21, 21, 300, 'Pappdrachen-Post', 'bezahlt', NULL, '2026-11-20', '2026-11-19 08:00:00', NULL, NULL);

    INSERT INTO task (id, document_id, source, kind, title, created_at, due_on,
      status, done_at, deferred_until, deferred_at, deleted_at)
    VALUES
      (101, 1, 'nutzer', 'frist', 'Falz prüfen', '2026-11-01', NULL, 'offen', NULL, NULL, NULL, NULL),
      (401, 4, 'nutzer', 'frist', 'Seiten zählen', '2026-11-01', '2027-02-01', 'offen', NULL, '2027-01-15', '2026-11-10 08:00:00', NULL),
      (801, 8, 'nutzer', 'frist', 'Rückseite lesen', '2026-11-01', NULL, 'erledigt', '2026-11-20 23:30:00', NULL, NULL, NULL),
      (901, 9, 'nutzer', 'frist', 'Papier prüfen', '2026-11-01', NULL, 'erledigt', '2026-11-21 10:00:00', NULL, NULL, NULL),
      (1001, 10, 'nutzer', 'frist', 'Faltplan prüfen', '2026-11-01', NULL, 'offen', NULL, NULL, NULL, NULL),
      (1301, 13, 'nutzer', 'frist', 'Bogen sortieren', '2026-11-01', NULL, 'offen', NULL, NULL, NULL, NULL),
      (1801, 18, 'nutzer', 'frist', 'Bogen wenden', '2026-11-01', NULL, 'erledigt', '2026-11-21 08:00:00', NULL, NULL, '2026-11-21 09:00:00'),
      (1901, 19, 'nutzer', 'frist', 'Bogen abholen', '2026-11-01', NULL, 'nicht_noetig', NULL, NULL, NULL, NULL),
      (2001, 20, 'nutzer', 'frist', 'Bogen abgeben', '2026-11-01', NULL, 'erledigt', '2026-11-21 08:00:00', NULL, NULL, '2026-11-21 09:00:00'),
      (2101, 21, 'nutzer', 'frist', 'Brief kopieren', '2026-11-01', NULL, 'nicht_noetig', '2026-11-21 09:00:00', NULL, NULL, NULL),
      (2201, 22, 'nutzer', 'frist', 'Brief nachreichen', '2026-11-01', NULL, 'offen', NULL, '2026-11-21', '2026-11-10 08:00:00', NULL),
      (2301, 23, 'ki', 'frist', 'Seiten zählen', '2026-11-01', '2027-02-01', 'offen', NULL, NULL, NULL, NULL);
  `)
}

function readStates(ids: number[]) {
  const { sqlite } = openDatabase(loadConfig(tempEnvironment()).dataDir)
  onTestFinished(() => {
    sqlite.close()
  })
  seed(sqlite)
  const states = letterStates(sqlite, ids, today)
  return ids.map((id) => states.get(id)?.letterState)
}

it('gives open payments priority and uses the effective return day', () => {
  expect(readStates([1, 2, 3, 16, 17])).toEqual([
    { kind: 'payment_open', paymentId: 101, deferredUntil: null },
    { kind: 'payment_open', paymentId: 201, deferredUntil: '2027-01-15' },
    { kind: 'payment_open', paymentId: 301, deferredUntil: null },
    { kind: 'payment_open', paymentId: 1602, deferredUntil: null },
    { kind: 'payment_open', paymentId: 1702, deferredUntil: '2026-12-02' },
  ])
})

it('uses the existing task links and the linked task’s deferral', () => {
  expect(readStates([13, 4, 23, 22, 10])).toEqual([
    {
      kind: 'task_open',
      taskId: 1301,
      taskDocumentId: 13,
      deferredUntil: null,
    },
    {
      kind: 'task_open',
      taskId: 401,
      taskDocumentId: 4,
      deferredUntil: '2027-01-15',
    },
    {
      kind: 'task_open',
      taskId: 401,
      taskDocumentId: 4,
      deferredUntil: '2027-01-15',
    },
    {
      kind: 'task_open',
      taskId: 2201,
      taskDocumentId: 22,
      deferredUntil: null,
    },
    {
      kind: 'task_open',
      taskId: 1001,
      taskDocumentId: 10,
      deferredUntil: null,
    },
  ])
})

it('shows replacements before completed work and checks for visible open payments in their cases', () => {
  expect(readStates([5, 6, 9])).toEqual([
    { kind: 'replaced', caseOpen: true },
    { kind: 'replaced', caseOpen: false },
    { kind: 'replaced', caseOpen: false },
  ])
})

it('uses the latest completion day and ignores deleted tasks', () => {
  expect(readStates([7, 8, 18, 19, 21])).toEqual([
    // Paid on 18 November, ticked off on the 19th: the day it was paid.
    { kind: 'done', doneOn: '2026-11-18' },
    { kind: 'done', doneOn: '2026-11-21' },
    { kind: 'done', doneOn: null },
    { kind: 'done', doneOn: null },
    { kind: 'done', doneOn: '2026-11-21' },
  ])
})

it('serves a stored payment timestamp as the local completion day', async () => {
  const { sqlite, send } = await startTrashApp({ now })
  seed(sqlite)
  sqlite
    .prepare(
      "UPDATE payment SET paid_at = '2026-11-20T23:30:00.000Z' WHERE id = 701",
    )
    .run()

  const response = await send('GET', '/api/documents/7')
  expect(response.statusCode).toBe(200)
  expect(response.json<DocumentDetail>().letterState).toEqual({
    kind: 'done',
    doneOn: '2026-11-21',
  })
})

it('uses the day a payment was ticked off when it has no paid day', async () => {
  const { sqlite, send } = await startTrashApp({ now })
  seed(sqlite)
  sqlite
    .prepare(
      "UPDATE payment SET settled_at = '2026-11-20 08:00:00' WHERE id = 1801",
    )
    .run()

  const response = await send('GET', '/api/documents/18')
  expect(response.statusCode).toBe(200)
  expect(response.json<DocumentDetail>().letterState).toEqual({
    kind: 'done',
    doneOn: '2026-11-20',
  })
})

it('leaves information and legacy letters unmarked and leaves out trashed letters', () => {
  expect(readStates([11, 12, 20, 14])).toEqual([null, null, null, undefined])
})

it('serves letter states in GET /api/documents and leaves trashed letters out', async () => {
  const { sqlite, send } = await startTrashApp({ now })
  seed(sqlite)
  const response = await send('GET', '/api/documents')
  expect(response.statusCode).toBe(200)
  const { items, total } = response.json<DocumentListResponse>()
  expect(total).toBe(22)
  expect(items.some(({ id }) => id === 14)).toBe(false)
  expect(items.find(({ id }) => id === 2)?.letterState).toEqual({
    kind: 'payment_open',
    paymentId: 201,
    deferredUntil: '2027-01-15',
  })
  expect(items.find(({ id }) => id === 11)?.letterState).toBeNull()
})

it('serves the same states on a letter, in its case and on its senders’ pages', async () => {
  const { sqlite, send } = await startTrashApp({ now })
  seed(sqlite)
  const detail = await send('GET', '/api/documents/5')
  expect(detail.statusCode).toBe(200)
  expect(detail.json<DocumentDetail>().letterState).toEqual({
    kind: 'replaced',
    caseOpen: true,
  })
  expect(
    detail.json<DocumentDetail>().case?.documents.find(({ id }) => id === 15)
      ?.letterState,
  ).toEqual({
    kind: 'payment_open',
    paymentId: 1501,
    deferredUntil: '2027-01-15',
  })
  const sender = await send('GET', '/api/senders/1')
  expect(sender.statusCode).toBe(200)
  expect(
    sender.json<SenderDetail>().documents.find(({ id }) => id === 5)
      ?.letterState,
  ).toEqual({
    kind: 'replaced',
    caseOpen: true,
  })
  const creditor = await send('GET', '/api/senders/2')
  expect(creditor.statusCode).toBe(200)
  expect(
    creditor.json<SenderDetail>().onBehalfLetters.find(({ id }) => id === 5)
      ?.letterState,
  ).toEqual({
    kind: 'replaced',
    caseOpen: true,
  })
})
