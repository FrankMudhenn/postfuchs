// Issue #162, finding 9: the payment list compares each open payment only
// with the payments of its own case or of the same claim owner, instead of
// with the whole history. The result must stay exactly as before. Every
// expected value below is derived by hand from the rules in queries.ts and
// remainder.ts (comments next to each payment).
import { expect, it, onTestFinished } from 'vitest'
import { loadConfig } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import { getPayment, listPayments } from '../src/payments/queries.js'
import { tempEnvironment } from './fixtures.js'

const today = '2026-11-22'

/** Invented letters and payments of three senders in thirteen cases. */
function household() {
  const { sqlite } = openDatabase(loadConfig(tempEnvironment()).dataDir)
  onTestFinished(() => {
    sqlite.close()
  })
  sqlite.exec(`
    INSERT INTO sender (id, name, normalized_name) VALUES
      (1, 'Stadtwerke Beispielstadt', 'stadtwerke beispielstadt'),
      (2, 'Versicherung Muster AG', 'versicherung muster ag'),
      (3, 'Inkasso Probe GmbH', 'inkasso probe gmbh');
    WITH c(id, sender_id) AS (VALUES (1, 1), (2, 1), (3, 1), (4, 2), (5, 2),
      (6, 2), (7, 1), (8, 1), (9, 2), (10, 2), (11, 2), (12, NULL), (13, 3))
    INSERT INTO "case" (id, title, sender_id) SELECT id, 'Vorgang ' || id, sender_id FROM c;
    WITH d(id, case_id, sender_id, creditor_id, doc_type, letter_date, invoice, file) AS (VALUES
      (1, 1, 1, NULL, 'rechnung', '2026-10-01', 'R-100', NULL),
      (2, 1, 1, NULL, 'mahnung', '2026-10-20', 'R-100', NULL),
      (3, 2, 1, NULL, 'rechnung', '2026-09-01', 'R-200', NULL),
      (4, 3, 1, NULL, 'rechnung', '2026-11-01', 'R-200', NULL),
      (5, 4, 2, NULL, 'rechnung', '2026-08-01', NULL, 'AZ-7'),
      (6, 5, 2, NULL, 'rechnung', '2026-11-05', NULL, 'AZ-7'),
      (7, 6, 2, NULL, 'rechnung', '2026-11-06', NULL, 'AZ-7'),
      (8, 7, 1, NULL, 'mahnung', '2026-11-01', NULL, NULL),
      (9, 8, 1, NULL, 'rechnung', '2026-09-01', 'R-900', NULL),
      (10, 9, 2, NULL, 'rechnung', '2026-01-05', NULL, NULL),
      (11, 10, 2, NULL, 'rechnung', '2026-11-10', NULL, NULL),
      (12, 11, 2, NULL, 'rechnung', '2026-11-11', NULL, NULL),
      (13, 12, NULL, NULL, 'rechnung', '2026-11-12', NULL, NULL),
      (14, 13, 3, 1, 'mahnung', '2026-11-13', 'R-200', NULL))
    INSERT INTO document (id, sha256, source, original_file_name, original_path,
      ocr_status, analysis_status, received_at, letter_date, doc_type, sender_id,
      creditor_id, case_id, invoice_number, file_number)
    SELECT id, printf('%064x', id), 'scan', 'brief.pdf', 'brief-' || id || '.pdf',
      'complete', 'complete', letter_date || ' 08:00:00', letter_date, doc_type,
      sender_id, creditor_id, case_id, invoice, file FROM d;
    WITH p(id, amount, principal, status, currency, reference, dunning, paid_at) AS (VALUES
      (1, 10000, NULL, 'bezahlt', 'EUR', NULL, 0, '2026-10-10'),
      (2, 12000, 10000, 'offen', 'EUR', NULL, 1, NULL),
      (3, 5000, NULL, 'bezahlt', 'EUR', NULL, 0, '2026-09-15'),
      (4, 5000, NULL, 'offen', 'EUR', NULL, 0, NULL),
      (5, 8000, NULL, 'bezahlt', 'EUR', NULL, 0, '2026-08-10'),
      (6, 8000, NULL, 'offen', 'EUR', NULL, 0, NULL),
      (7, 3000, NULL, 'offen', 'EUR', NULL, 0, NULL),
      (8, 7500, 6000, 'offen', 'EUR', NULL, 1, NULL),
      (9, 6000, NULL, 'bezahlt', 'EUR', NULL, 0, '2026-09-20'),
      (10, 1200, NULL, 'bezahlt', 'EUR', 'Beitrag 2026', 0, '2026-01-20'),
      (11, 1200, NULL, 'offen', 'EUR', 'Beitrag 2026', 0, NULL),
      (12, 4000, NULL, 'offen', 'USD', NULL, 0, NULL),
      (13, 900, NULL, 'offen', 'EUR', NULL, 0, NULL),
      (14, 7000, 5000, 'offen', 'EUR', NULL, 1, NULL))
    INSERT INTO payment (id, case_id, document_id, amount_cents, principal_cents,
      status, currency, recipient, reference_text, dunning_level, paid_at, settled_at)
    SELECT p.id, d.case_id, p.id, amount, principal, status, currency,
      'Empfänger ' || p.id, reference, dunning, paid_at,
      CASE WHEN paid_at IS NULL THEN NULL ELSE paid_at || ' 12:00:00' END
    FROM p JOIN document d ON d.id = p.id;
  `)
  return sqlite
}

type Item = ReturnType<typeof listPayments>['items'][number]

function shown(item: Pick<Item, 'id' | 'payableCents'> & Partial<Item>) {
  return {
    id: item.id,
    payableCents: item.payableCents,
    paidInCase:
      item.paidInCase === null || item.paidInCase === undefined
        ? null
        : {
            paidCents: item.paidInCase.paidCents,
            payments: item.paidInCase.payments.map(
              ({ paymentId }) => paymentId,
            ),
            suggestedRemainderCents: item.paidInCase.suggestedRemainderCents,
            invoiceNumberMatches: item.paidInCase.invoiceNumberMatches,
          },
    reopenedAfter: item.reopenedAfter?.paymentId ?? null,
    duplicates: item.duplicates?.map(({ paymentId }) => paymentId),
    relatedPaid: item.relatedPaid?.map(({ paymentId }) => paymentId),
    sameFileOpen: item.sameFileOpen,
  }
}

const none = {
  paidInCase: null,
  reopenedAfter: null,
  duplicates: [],
  relatedPaid: [],
  sameFileOpen: [],
}

const expectedOpen = [
  // Reminder over 120 € naming the paid invoice R-100 (100 €) of its case:
  // 20 € suggested, the full amount counts until confirmed.
  {
    ...none,
    id: 2,
    payableCents: 12000,
    paidInCase: {
      paidCents: 10000,
      payments: [1],
      suggestedRemainderCents: 2000,
      invoiceNumberMatches: true,
    },
    reopenedAfter: 1,
  },
  // Invoice R-200: paid once in case 2; the collector's reminder 14 for the
  // same creditor names it too and is open.
  {
    ...none,
    id: 4,
    payableCents: 5000,
    duplicates: [3],
    sameFileOpen: [
      {
        paymentId: 14,
        documentId: 14,
        amountCents: 7000,
        currency: 'EUR',
        letterDate: '2026-11-13',
      },
    ],
  },
  // File number AZ-7: same amount as the paid payment 5, and payment 7 open.
  {
    ...none,
    id: 6,
    payableCents: 8000,
    duplicates: [5],
    sameFileOpen: [
      {
        paymentId: 7,
        documentId: 7,
        amountCents: 3000,
        currency: 'EUR',
        letterDate: '2026-11-06',
      },
    ],
  },
  // AZ-7 with another amount: no duplicate, but payment 6 open.
  {
    ...none,
    id: 7,
    payableCents: 3000,
    sameFileOpen: [
      {
        paymentId: 6,
        documentId: 6,
        amountCents: 8000,
        currency: 'EUR',
        letterDate: '2026-11-05',
      },
    ],
  },
  // A reminder alone in its case without invoice number: its principal of
  // 60 € repeats the paid invoice R-900 of an older case.
  { ...none, id: 8, payableCents: 7500, relatedPaid: [9] },
  // Same amount and payment reference as the paid payment 10.
  { ...none, id: 11, payableCents: 1200, duplicates: [10] },
  { ...none, id: 12, payableCents: 4000 },
  // No sender: no hints at all.
  { ...none, id: 13, payableCents: 900 },
  // The collector's reminder counts for its creditor (sender 1).
  {
    ...none,
    id: 14,
    payableCents: 7000,
    duplicates: [3],
    sameFileOpen: [
      {
        paymentId: 4,
        documentId: 4,
        amountCents: 5000,
        currency: 'EUR',
        letterDate: '2026-11-01',
      },
    ],
  },
]

it('lists the same hints, remainders and totals for a household with several cases', () => {
  const sqlite = household()
  const open = listPayments(sqlite, {}, today)
  // The order of the list itself (confirmed on the code before #162).
  expect(open.items.map(({ id }) => id)).toEqual([
    2, 8, 14, 4, 6, 7, 11, 12, 13,
  ])

  expect(open.items.map(shown).sort((a, b) => a.id - b.id)).toEqual(
    expectedOpen,
  )
  expect(open.summary.totals).toEqual([
    { currency: 'EUR', amountCents: 44600 },
    { currency: 'USD', amountCents: 4000 },
  ])

  const settled = listPayments(sqlite, { ansicht: 'erledigt' }, today)
  expect(settled.items.map(({ id }) => id)).toEqual([1, 9, 3, 5, 10])
  expect(
    settled.items
      .map(({ id, payableCents }) => ({ id, payableCents }))
      .sort((a, b) => a.id - b.id),
  ).toEqual([
    { id: 1, payableCents: 10000 },
    { id: 3, payableCents: 5000 },
    { id: 5, payableCents: 8000 },
    { id: 9, payableCents: 6000 },
    { id: 10, payableCents: 1200 },
  ])
})

it('shows the same hints on the payment page', () => {
  const sqlite = household()
  for (const expected of expectedOpen)
    expect(shown(getPayment(sqlite, expected.id, today)!)).toEqual(expected)
})
