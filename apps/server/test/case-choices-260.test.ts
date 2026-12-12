import type { CaseChoicesResponse } from '@postfuchs/shared'
import { expect, it } from 'vitest'
import { startTrashApp } from './trash-fixture.js'

async function readCaseChoices() {
  const { sqlite, send } = await startTrashApp()
  sqlite.exec(`
    INSERT INTO sender (id, name, normalized_name) VALUES
      (1, 'Filzfink-Kontor', 'filzfink-kontor'),
      (2, 'Wachsfalter-Werk', 'wachsfalter-werk');
    INSERT INTO "case" (id, title, status, sender_id, origin) VALUES
      (1, 'Filzfink Rahmen', 'offen', 1, 'user'),
      (2, 'Filzfink Spulen', 'offen', NULL, 'user'),
      (3, 'Wachsfalter Fäden', 'offen', NULL, 'user'),
      (4, 'Wachsfalter Wolle', 'offen', NULL, 'user'),
      (5, 'Alter Bescheid', 'offen', NULL, 'ai'),
      (6, 'Filzfink Nadeln', 'erledigt', NULL, 'user'),
      (7, 'Filzfink Stoff', 'offen', NULL, 'user'),
      (8, 'Versteckte Schachtel', 'offen', NULL, 'ai'),
      (9, 'Wachsfalter Leinen', 'offen', NULL, 'user'),
      (10, 'Wachsfalter Seide', 'erledigt', NULL, 'user'),
      (11, 'Filzfink Garn', 'erledigt', NULL, 'user'),
      (12, 'Filzfink Zwirn', 'erledigt', NULL, 'user');
    WITH letters(id, caseId, senderId, letterDate, receivedAt, docType, subject, deletedAt) AS (VALUES
      (11, 1, 1, '2026-11-02', '2026-11-04 10:00:00', 'rechnung', NULL, NULL),
      (12, 1, 2, '2026-11-03', '2026-11-04 10:00:00', 'rechnung', NULL, NULL),
      (13, 1, 2, NULL, '2026-11-20 23:30:00', 'info', NULL, NULL),
      (14, 1, 1, '2026-11-22', '2026-11-22 10:00:00', 'mahnung', NULL, '2026-11-22 10:15:00'),
      (21, 2, 1, '2026-11-02', '2026-11-04 10:00:00', 'rechnung', NULL, NULL),
      (22, 2, 2, '2026-11-03', '2026-11-04 10:00:00', 'mahnung', NULL, NULL),
      (23, 2, 1, '2026-11-03', '2026-11-04 09:00:00', 'rechnung', NULL, NULL),
      (31, 3, 1, '2026-11-01', '2026-11-04 10:00:00', 'info', NULL, NULL),
      (32, 3, NULL, '2026-11-03', '2026-11-04 10:00:00', 'info', NULL, NULL),
      (33, 3, NULL, '2026-11-02', '2026-11-04 10:00:00', 'rechnung', NULL, NULL),
      (41, 4, NULL, '2026-11-01', '2026-11-04 10:00:00', 'info', NULL, NULL),
      (42, 4, NULL, '2026-11-02', '2026-11-04 10:00:00', 'info', NULL, NULL),
      (51, 5, NULL, '2026-11-01', '2026-11-04 10:00:00', 'rechnung', 'Auftrag am Webrahmen', NULL),
      (52, 5, NULL, '2026-11-02', '2026-11-04 10:00:00', 'rechnung', NULL, NULL),
      (53, 5, NULL, '2026-11-03', '2026-11-04 10:00:00', 'bescheid', 'Alter Bescheid', '2026-11-05 10:00:00'),
      (54, NULL, NULL, '2026-11-04', '2026-11-04 10:00:00', 'rechnung', NULL, NULL),
      (55, 5, NULL, '2026-11-02', '2026-11-04 10:00:00', 'rechnung', NULL, NULL),
      (61, 6, NULL, '2026-11-22', '2026-11-22 10:00:00', 'rechnung', NULL, NULL),
      (62, 6, NULL, '2026-11-02', '2026-11-04 10:00:00', 'info', NULL, NULL),
      (63, 6, NULL, '2026-11-03', '2026-11-04 10:00:00', 'rechnung', NULL, NULL),
      (81, 8, 2, '2026-11-22', '2026-11-22 10:00:00', 'info', NULL, '2026-11-22 10:15:00'),
      (91, 9, NULL, '2026-11-01', '2026-11-04 10:00:00', 'info', NULL, NULL),
      (101, 10, NULL, '2026-11-02', '2026-11-04 10:00:00', 'rechnung', NULL, NULL),
      (111, 11, NULL, '2026-11-01', '2026-11-04 10:00:00', 'rechnung', NULL, NULL),
      (122, 12, NULL, '2026-10-31', '2026-11-04 10:00:00', 'rechnung', NULL, NULL),
      (121, 12, NULL, '2026-10-30', '2026-11-04 10:00:00', 'rechnung', NULL, NULL)
    )
    INSERT INTO document (id, sha256, source, original_file_name, original_path,
      sender_id, case_id, letter_date, received_at, doc_type, subject, deleted_at,
      analysis_status, ocr_status)
    SELECT id, printf('%064x', id), 'scan', 'webbrief.pdf', 'webbrief.pdf',
      senderId, caseId, letterDate, receivedAt, docType, subject, deletedAt,
      'complete', 'complete' FROM letters;

    INSERT INTO payment (id, document_id, case_id, amount_cents, recipient,
      status, paid_at, deferred_until, deferred_at) VALUES
      (110, 11, 1, 480, 'Filzfink-Kontor', 'offen', NULL, '2026-11-21', '2026-11-10 08:00:00'),
      (120, 12, 1, 470, 'Wachsfalter-Werk', 'offen', NULL, '2027-01-15', '2026-11-22 07:00:00'),
      (140, 14, 1, 450, 'Filzfink-Kontor', 'offen', NULL, NULL, NULL),
      (210, 21, 2, 460, 'Filzfink-Kontor', 'offen', NULL, '2026-12-10', '2026-11-10 08:00:00'),
      (220, 22, 2, 450, 'Wachsfalter-Werk', 'offen', NULL, '2027-01-15', '2026-11-10 08:00:00'),
      (330, 33, 3, 450, 'Wachsfalter-Werk', 'ersetzt', NULL, NULL, NULL),
      (510, 51, 5, 490, 'Filzfink-Kontor', 'ersetzt', NULL, NULL, NULL),
      (520, 52, 7, 450, 'Filzfink-Kontor', 'ersetzt', NULL, NULL, NULL),
      (540, 54, 5, 450, 'Filzfink-Kontor', 'offen', NULL, NULL, NULL),
      (550, 55, 5, 450, 'Filzfink-Kontor', 'bezahlt', '2026-11-11', NULL, NULL),
      (610, 61, 6, 480, 'Filzfink-Kontor', 'bezahlt', '2026-11-12', NULL, NULL),
      (630, 63, 6, 480, 'Filzfink-Kontor', 'nicht_zu_bezahlen', NULL, NULL, NULL),
      (1010, 101, 10, 480, 'Filzfink-Kontor', 'nicht_zu_bezahlen', NULL, NULL, NULL),
      (1110, 111, 11, 480, 'Filzfink-Kontor', 'ersetzt', NULL, NULL, NULL),
      (1220, 122, 5, 490, 'Filzfink-Kontor', 'ersetzt', NULL, NULL, NULL),
      (1210, 121, 12, 480, 'Filzfink-Kontor', 'ersetzt', NULL, NULL, NULL);

    INSERT INTO task (id, document_id, source, kind, title, created_at,
      status, done_at, deferred_until, deferred_at) VALUES
      (130, 13, 'nutzer', 'frist', 'Falz prüfen', '2026-11-04', 'offen', NULL, NULL, NULL),
      (230, 23, 'nutzer', 'frist', 'Spule abholen', '2026-11-04', 'offen', NULL, NULL, NULL),
      (310, 31, 'nutzer', 'frist', 'Spule holen', '2026-11-04', 'offen', NULL, NULL, NULL),
      (320, 32, 'nutzer', 'frist', 'Spule wiegen', '2026-11-04', 'offen', NULL, '2027-01-15', '2026-11-10 08:00:00'),
      (410, 41, 'nutzer', 'frist', 'Wolle zählen', '2026-11-04', 'offen', NULL, '2026-12-01', '2026-11-10 08:00:00'),
      (420, 42, 'nutzer', 'frist', 'Wolle wiegen', '2026-11-04', 'offen', NULL, '2027-01-15', '2026-11-10 08:00:00'),
      (620, 62, 'nutzer', 'frist', 'Nadeln zählen', '2026-11-04', 'erledigt', '2026-11-20 23:30:00', NULL, NULL);
  `)
  const response = await send('GET', '/api/documents/case-choices')
  expect(response.statusCode).toBe(200)
  return response.json<CaseChoicesResponse>().cases
}

it('lists the visible cases by status, latest active letter day and descending case ID', async () => {
  const cases = await readCaseChoices()
  expect(cases.map(({ id }) => id)).toEqual([
    1, 3, 2, 5, 4, 9, 7, 6, 10, 11, 12,
  ])
  expect(cases[0]).toEqual({
    id: 1,
    title: 'Filzfink Rahmen',
    status: 'offen',
    sender: { id: 1, name: 'Filzfink-Kontor' },
    lastLetter: {
      id: 13,
      letterDate: null,
      receivedAt: '2026-11-20 23:30:00',
      docType: 'info',
    },
    state: { kind: 'payment_open', paymentId: 110, deferredUntil: null },
    documentCount: 3,
  })
  expect(cases[1]?.sender).toBeNull()
  expect(cases[2]).toMatchObject({
    sender: { id: 1, name: 'Filzfink-Kontor' },
    lastLetter: {
      id: 23,
      letterDate: '2026-11-03',
      receivedAt: '2026-11-04 09:00:00',
      docType: 'rechnung',
    },
    documentCount: 3,
  })
  expect(cases[3]?.title).toBe('Auftrag am Webrahmen')
  expect(cases[6]).toEqual({
    id: 7,
    title: 'Filzfink Stoff',
    status: 'offen',
    sender: null,
    lastLetter: null,
    state: null,
    documentCount: 0,
  })
})

it('combines the states of the active letters of each case', async () => {
  const cases = await readCaseChoices()
  expect(cases.map(({ id, state }) => [id, state])).toEqual([
    [1, { kind: 'payment_open', paymentId: 110, deferredUntil: null }],
    [
      3,
      {
        kind: 'task_open',
        taskId: 310,
        taskDocumentId: 31,
        deferredUntil: null,
      },
    ],
    [2, { kind: 'payment_open', paymentId: 210, deferredUntil: '2026-12-10' }],
    [5, { kind: 'replaced', caseOpen: true }],
    [
      4,
      {
        kind: 'task_open',
        taskId: 410,
        taskDocumentId: 41,
        deferredUntil: '2026-12-01',
      },
    ],
    [9, null],
    [7, null],
    [6, { kind: 'done', doneOn: '2026-11-21' }],
    [10, { kind: 'done', doneOn: null }],
    [11, { kind: 'replaced', caseOpen: false }],
    [12, { kind: 'replaced', caseOpen: true }],
  ])
})
