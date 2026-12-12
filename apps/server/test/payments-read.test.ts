import { expect, it, onTestFinished } from 'vitest'
import { loadConfig } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import {
  getPayment,
  listPayments,
  settlePayments,
} from '../src/payments/queries.js'
import { updatePayment } from '../src/payments/manual.js'
import { getSender } from '../src/senders/queries.js'
import { tempEnvironment } from './fixtures.js'

const today = '2026-11-22'

/** Three cases under one file number. #2 has a confirmed remainder. */
function household() {
  const database = openDatabase(loadConfig(tempEnvironment()).dataDir)
  onTestFinished(() => {
    database.sqlite.close()
  })
  database.sqlite.exec(`
    INSERT INTO user_account (id, username, password_hash, display_name)
    VALUES (1, 'tina', 'synthetic-placeholder', 'Tina');
    INSERT INTO sender (id, name, normalized_name) VALUES (1, 'Testwerk', 'testwerk');
    INSERT INTO "case" (id, title, sender_id) VALUES
      (1, 'Erster', 1), (2, 'Zweiter', 1), (3, 'Dritter', 1);
    WITH d(id, case_id, type, day) AS (VALUES
      (1, 1, 'rechnung', '2026-11-01'),
      (2, 2, 'mahnung', '2026-11-02'),
      (3, 3, 'rechnung', '2026-11-03'),
      (4, 2, 'rechnung', '2026-10-02'))
    INSERT INTO document (id, sha256, source, original_file_name, original_path,
      ocr_status, analysis_status, received_at, created_at, letter_date,
      doc_type, sender_id, case_id, invoice_number, file_number)
    SELECT id, printf('%064x', id), 'scan', 'Test.pdf', 'test-' || id || '.pdf',
      'complete', 'complete', day || ' 08:00:00', day || ' 08:00:00', day,
      type, 1, case_id, 'RE-' || case_id, 'AZ-55' FROM d;
    INSERT INTO payment (id, case_id, document_id, amount_cents, recipient, due_date)
    VALUES (1, 1, 1, 1000, 'Testwerk', '2026-12-04'),
           (2, 2, 2, 12000, 'Testwerk', '2026-12-03'),
           (3, 3, 3, 3000, 'Testwerk', '2026-12-02');
    INSERT INTO payment (id, case_id, document_id, amount_cents, recipient,
      status, paid_at, settled_at)
    VALUES (4, 2, 4, 10000, 'Testwerk', 'bezahlt', '2026-10-05', '2026-10-05 10:00:00');
    UPDATE payment SET principal_cents = 10000, remainder_cents = 2000,
      remainder_basis_cents = 12000, remainder_confirmed_at = '2026-11-12 10:00:00'
    WHERE id = 2;
  `)
  return database
}

// SHA-256 of the fixed rows for #3 and the dialog fields written out by
// hand. The other open payments occur in query order (1, 2), even when
// the list shows them in reverse or filters one of them out.
const third = {
  id: 3,
  stamp: '422da305130c85e0f7fef958e63033e575e4d03d924100aab304a61d63617da6',
  sameFileOpen: [
    {
      paymentId: 1,
      documentId: 1,
      amountCents: 1000,
      currency: 'EUR',
      letterDate: '2026-11-01',
    },
    {
      paymentId: 2,
      documentId: 2,
      amountCents: 2000,
      currency: 'EUR',
      letterDate: '2026-11-02',
    },
  ],
}

it('keeps all open references and totals independent of list filters and display order', () => {
  const { sqlite } = household()
  const open = listPayments(sqlite, {}, today)
  expect(open.items.map(({ id }) => id)).toEqual([3, 2, 1])
  expect(open.items[0]).toMatchObject(third)
  const filtered = listPayments(
    sqlite,
    { von: '2026-11-02', sortierung: 'frist-ab' },
    today,
  )
  expect(filtered.items).toMatchObject([{ id: 2, payableCents: 2000 }, third])
  expect(filtered.summary).toMatchObject({
    openCount: 3,
    totals: [{ currency: 'EUR', amountCents: 6000 }],
  })
  expect(getPayment(sqlite, 3, today)).toMatchObject(third)
})

it('checks a hidden related payment afresh when settling, accepting the original state again', () => {
  const database = household()
  const now = new Date('2026-11-22T12:00:00Z')
  const settle = () =>
    settlePayments(
      database,
      {
        ids: [3],
        expected: [{ id: 3, stamp: third.stamp }],
        status: 'bezahlt',
        note: null,
        paidAt: today,
      },
      1,
      now,
    )
  database.sqlite.exec('UPDATE payment SET amount_cents = 1100 WHERE id = 1')
  expect(settle()).toBe('conflict')
  database.sqlite.exec('UPDATE payment SET amount_cents = 1000 WHERE id = 1')
  expect(settle()).toEqual({ settledAt: '2026-11-22 12:00:00.000' })
})

it('rejects a stale edit, a trashed letter and a missing payment separately', () => {
  const database = household()
  const edit = (id: number) =>
    updatePayment(
      database,
      id,
      {
        stamp: third.stamp,
        amountCents: 3100,
        principalCents: null,
        currency: 'EUR',
        recipient: 'Testwerk',
        iban: null,
        referenceText: null,
        dueDate: '2026-12-02',
        invoiceNumber: 'RE-3',
        confirmed: [],
      },
      today,
      { accountId: 1, now: new Date('2026-11-22T12:00:00Z') },
    )
  database.sqlite.exec('UPDATE payment SET amount_cents = 1100 WHERE id = 1')
  expect(edit(3)).toBe('changed')
  expect(getPayment(database.sqlite, 3, today)?.amountCents).toBe(3000)
  database.sqlite.exec('UPDATE payment SET amount_cents = 1000 WHERE id = 1')
  expect(edit(3)).toBe('ok')
  database.sqlite.exec(
    `UPDATE document SET deleted_at = '2026-11-22 09:00:00' WHERE id IN (3, 4)`,
  )
  expect(edit(3)).toBe('letter-deleted')
  // A paid payment stays visible even without its letter.
  expect(edit(4)).toBe('letter-deleted')
  expect(edit(99)).toBe('not-found')
})

it('lists deferred reminders after open bills and rechecks their balance across senders', () => {
  const { sqlite } = household()
  // The reminder inherits the sender of its case. Its paid bill came from
  // a different sender and still counts towards the balance.
  sqlite.exec(`
    INSERT INTO sender (id, name, normalized_name) VALUES (2, 'Zweitwerk', 'zweitwerk');
    UPDATE document SET sender_id = 2 WHERE id = 4;
    UPDATE document SET sender_id = NULL WHERE id = 2;
    UPDATE payment SET deferred_until = CASE id WHEN 2 THEN '2026-11-28' ELSE '2026-11-26' END,
      deferred_at = '2026-11-21 08:00:00' WHERE id IN (2, 3);
  `)
  function check(balance: number) {
    const list = listPayments(sqlite, { absender: 1 }, today)
    expect(list.items).toMatchObject([{ id: 1, payableCents: 1000 }])
    expect(list.deferred).toMatchObject([
      { id: 3, payableCents: 3000 },
      { id: 2, payableCents: balance },
    ])
    const sender = getSender(sqlite, 1, today)!
    expect(sender.openPayments).toMatchObject([
      { id: 1, amountCents: 1000 },
      { id: 3, amountCents: 3000 },
      { id: 2, amountCents: balance },
    ])
    expect(sender.history.entries).toMatchObject([
      { paymentId: 3, amountCents: 3000 },
      { paymentId: 2, amountCents: balance },
      { paymentId: 1, amountCents: 1000 },
    ])
  }
  check(2000)
  sqlite.exec('UPDATE payment SET amount_cents = 9000 WHERE id = 4')
  check(12000)
  expect(getSender(sqlite, 2, today)?.openPayments).toEqual([])
})

it('keeps deferred payments in references and paid letters in transfer totals after deletion', () => {
  const { sqlite } = household()
  sqlite.exec(`
    UPDATE payment SET deferred_until = '2026-11-28',
      deferred_at = '2026-11-21 08:00:00' WHERE id = 2;
    INSERT INTO transfer (id, sender_id, amount_cents, created_at)
    VALUES (1, 1, 18000, '2026-11-12 10:00:00');
    UPDATE document SET deleted_at = '2026-11-10 08:00:00' WHERE id = 4;
    UPDATE payment SET transfer_id = 1, letter_deleted_at = '2026-11-10 08:00:00',
      deleted_letter_date = '2026-10-02', deleted_letter_sender_id = 1,
      deleted_letter_invoice_number = 'RE-2' WHERE id = 4;
    INSERT INTO payment (id, case_id, amount_cents, recipient, status,
      settled_at, deleted_letter_date, deleted_letter_sender_id, transfer_id)
    VALUES (5, 1, 5000, 'Testwerk', 'bezahlt', '2026-11-02 08:00:00', '2026-10-11', 1, 1);
    INSERT INTO document (id, sha256, source, legacy, original_file_name,
      original_path, received_at, letter_date, sender_id, case_id)
    VALUES (6, printf('%064x', 6), 'scan', 1, 'Alt.pdf', 'alt.pdf',
      '2026-11-10 08:00:00', '2025-11-01', 1, 1);
    INSERT INTO payment (id, case_id, document_id, amount_cents, recipient, status)
    VALUES (6, 1, 6, 8000, 'Testwerk', 'altbestand');
  `)
  const open = listPayments(sqlite, {}, today)
  expect(open.items.map(({ id }) => id)).toEqual([3, 1])
  expect(open.items[0]).toMatchObject({
    sameFileOpen: third.sameFileOpen,
    possibleTransfers: [{ id: 1, assignedCents: 15000, unassignedCents: 3000 }],
  })
  expect(open.deferred).toMatchObject([{ id: 2, payableCents: 2000 }])
  const settled = listPayments(sqlite, { ansicht: 'erledigt' }, today)
  for (const list of [open, settled]) {
    expect(list.summary).toMatchObject({
      openCount: 2,
      deferredCount: 1,
      totals: [{ currency: 'EUR', amountCents: 4000 }],
      deferredTotals: [{ currency: 'EUR', amountCents: 2000 }],
    })
  }
  // Both letters are missing from the list. Only #4 still has a stored
  // letter row in the stamp. The second component of #5's hash is null.
  const trashed = {
    id: 4,
    stamp: '4ca0d7f44a0e03648c2624eb6054089d441682ccec6dcc6cbe8be61806434673',
    documentId: null,
    letterInTrash: true,
    transfer: { id: 1, assignedCents: 15000, paymentCount: 2 },
  }
  const deleted = {
    id: 5,
    stamp: '4323d0ecb2c1d07d6c1f117e05352ab00b38ac4de209a212c3202f16f1808f88',
    documentId: null,
    letterInTrash: false,
    transfer: { id: 1, assignedCents: 15000, paymentCount: 2 },
  }
  expect(settled.items).toMatchObject([
    deleted,
    trashed,
    { id: 6, status: 'altbestand', transfer: null },
  ])
  expect(getPayment(sqlite, 4, today)).toMatchObject(trashed)
  expect(getPayment(sqlite, 5, today)).toMatchObject(deleted)
})
