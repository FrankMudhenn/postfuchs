// "Fragen an deine Briefe", stage 2: sums of stored payments, worked out by
// the server, never by the provider and never sent to it. All letters,
// names and amounts are invented.
import { questionResponseSchema } from '@postfuchs/shared'
import { expect, it, onTestFinished } from 'vitest'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { sumPayments } from '../src/questions/sum.js'
import { apiClient } from './api-client.js'
import { fakeAnthropic } from './fake-anthropic.js'
import { tempEnvironment } from './fixtures.js'
import {
  claudeCriteria,
  questionDatabase,
  seedLetter,
} from './questions-fixture.js'

type Database = ReturnType<typeof questionDatabase>

const now = () => new Date('2026-12-21T10:00:00.000Z')

let caseNumber = 0

/** Stores a payment of the letter in a case of its own; returns its number. */
function seedPayment(
  database: Database,
  payment: {
    documentId: number
    amountCents: number
    status: 'offen' | 'ersetzt' | 'altbestand' | 'bezahlt' | 'nicht_zu_bezahlen'
    currency?: string
    recipient?: string
    paidAt?: string | null
    dueDate?: string | null
    remainderCents?: number | null
    transferId?: number | null
    caseId?: number
    userFields?: string[]
  },
) {
  caseNumber += 1
  const caseId =
    payment.caseId ??
    Number(
      database.sqlite
        .prepare(
          `INSERT INTO "case" (title, sender_id)
          SELECT ?, sender_id FROM document WHERE id = ?`,
        )
        .run(`Vorgang ${caseNumber}`, payment.documentId).lastInsertRowid,
    )
  return Number(
    database.sqlite
      .prepare(
        `INSERT INTO payment (case_id, document_id, amount_cents, status,
           currency, recipient, paid_at, due_date, remainder_cents,
           transfer_id, settled_at, user_fields)
         VALUES (@caseId, @documentId, @amountCents, @status, @currency,
           @recipient, @paidAt, @dueDate, @remainderCents, @transferId,
           @settledAt, @userFields)`,
      )
      .run({
        caseId,
        documentId: payment.documentId,
        amountCents: payment.amountCents,
        status: payment.status,
        currency: payment.currency ?? 'EUR',
        recipient: payment.recipient ?? 'Empfänger unbekannt',
        paidAt: payment.paidAt ?? null,
        dueDate: payment.dueDate ?? null,
        remainderCents: payment.remainderCents ?? null,
        transferId: payment.transferId ?? null,
        settledAt:
          payment.status === 'bezahlt' ? '2026-12-01 10:00:00.000' : null,
        userFields: JSON.stringify(payment.userFields ?? []),
      }).lastInsertRowid,
  )
}

function letter(
  database: Database,
  sender: string | undefined,
  extra: Partial<Parameters<typeof seedLetter>[1]> = {},
) {
  return seedLetter(database, {
    ocrText: 'Erfundener Brief',
    senderName: sender,
    letterDate: '2026-03-01',
    ...extra,
  })
}

const works = 'Stadtwerke Musterstadt'
const insurer = 'Versicherung Beispiel AG'

/** The fixed household of these tests. */
function seedHousehold(database: Database) {
  const ids: Record<string, number> = {}
  ids.january = letter(database, works, { letterDate: '2026-01-10' })
  ids.february = letter(database, works, { letterDate: '2026-02-10' })
  // One transfer paid both ("Sammelzahlung"): each payment counts once.
  const senderId = database.sqlite
    .prepare('SELECT sender_id FROM document WHERE id = ?')
    .pluck()
    .get(ids.january) as number
  const collective = Number(
    database.sqlite
      .prepare(
        `INSERT INTO transfer (amount_cents, currency, paid_at, sender_id, created_at)
         VALUES (7400, 'EUR', '2026-02-15', ?, '2026-02-15')`,
      )
      .run(senderId).lastInsertRowid,
  )
  seedPayment(database, {
    documentId: ids.january,
    amountCents: 3700,
    status: 'bezahlt',
    recipient: works,
    paidAt: '2026-02-15',
    transferId: collective,
  })
  seedPayment(database, {
    documentId: ids.february,
    amountCents: 3700,
    status: 'bezahlt',
    recipient: works,
    paidAt: '2026-02-15',
    transferId: collective,
  })
  ids.firstDay = letter(database, works)
  seedPayment(database, {
    documentId: ids.firstDay,
    amountCents: 600,
    status: 'bezahlt',
    recipient: works,
    paidAt: '2026-01-01',
  })
  ids.lastDay = letter(database, works)
  seedPayment(database, {
    documentId: ids.lastDay,
    amountCents: 500,
    status: 'bezahlt',
    recipient: works,
    paidAt: '2026-12-31',
  })
  ids.dayBefore = letter(database, works)
  seedPayment(database, {
    documentId: ids.dayBefore,
    amountCents: 1000,
    status: 'bezahlt',
    recipient: works,
    paidAt: '2025-12-31',
  })
  ids.dayAfter = letter(database, works)
  seedPayment(database, {
    documentId: ids.dayAfter,
    amountCents: 1100,
    status: 'bezahlt',
    recipient: works,
    paidAt: '2027-01-01',
  })
  // A reminder after a partial payment: the confirmed remainder was paid.
  ids.remainder = letter(database, works)
  seedPayment(database, {
    documentId: ids.remainder,
    amountCents: 4500,
    remainderCents: 1500,
    status: 'bezahlt',
    recipient: works,
    paidAt: '2026-07-01',
  })
  ids.swiss = letter(database, works)
  seedPayment(database, {
    documentId: ids.swiss,
    amountCents: 2000,
    currency: 'CHF',
    status: 'bezahlt',
    recipient: works,
    paidAt: '2026-05-01',
  })
  // Open, with a due date in the period; and the invoice it replaced.
  ids.open = letter(database, works, { letterDate: '2026-12-01' })
  const openPayment = seedPayment(database, {
    documentId: ids.open,
    amountCents: 4000,
    status: 'offen',
    recipient: works,
    dueDate: '2026-12-31',
  })
  const openCase = database.sqlite
    .prepare('SELECT case_id FROM payment WHERE id = ?')
    .pluck()
    .get(openPayment) as number
  ids.replaced = letter(database, works, { letterDate: '2026-11-01' })
  seedPayment(database, {
    documentId: ids.replaced,
    amountCents: 3800,
    status: 'ersetzt',
    recipient: works,
    dueDate: '2026-11-30',
    caseId: openCase,
  })
  ids.nothing = letter(database, works)
  seedPayment(database, {
    documentId: ids.nothing,
    amountCents: 800,
    status: 'nicht_zu_bezahlen',
    recipient: works,
    paidAt: '2026-06-01',
  })
  ids.legacy = letter(database, works, { letterDate: '2026-03-01' })
  seedPayment(database, {
    documentId: ids.legacy,
    amountCents: 1200,
    status: 'altbestand',
    recipient: works,
  })
  // Private: neither in the sum nor anywhere in a request.
  ids.private = letter(database, works, { source: 'privat' })
  seedPayment(database, {
    documentId: ids.private,
    amountCents: 9900,
    status: 'bezahlt',
    recipient: 'Zahnarzt Moosbach Geheim',
    paidAt: '2026-03-01',
  })
  // In the trash: a paid payment stays visible elsewhere, but not here.
  ids.trashed = letter(database, works, {
    deletedAt: '2026-12-20T08:00:00.000Z',
  })
  seedPayment(database, {
    documentId: ids.trashed,
    amountCents: 5000,
    status: 'bezahlt',
    recipient: 'Papierkorb Empfänger Distelfink',
    paidAt: '2026-04-01',
  })
  // Another sender.
  ids.insurer = letter(database, insurer)
  seedPayment(database, {
    documentId: ids.insurer,
    amountCents: 10000,
    status: 'bezahlt',
    recipient: insurer,
    paidAt: '2026-06-01',
  })
  // Amount and recipient typed by hand.
  ids.byHand = letter(database, insurer)
  seedPayment(database, {
    documentId: ids.byHand,
    amountCents: 4321,
    status: 'bezahlt',
    recipient: 'Handeingabe Gartenzwerg',
    paidAt: '2026-06-02',
    userFields: ['amount', 'recipient'],
  })
  return ids
}

function senderOf(database: Database, name: string) {
  return {
    senderId: database.sqlite
      .prepare('SELECT id FROM sender WHERE name = ?')
      .pluck()
      .get(name) as number,
    name,
  }
}

const year2026 = { from: '2026-01-01', to: '2026-12-31' }

it('sums what was paid to a sender in a year, without counting a collective transfer twice', () => {
  const database = questionDatabase()
  const ids = seedHousehold(database)
  const sum = sumPayments(database.sqlite, {
    words: [],
    rejected: [],
    status: 'paid',
    senderHint: 'Stadtwerke',
    senders: [senderOf(database, works)],
    period: year2026,
  })
  expect(sum.totals).toEqual([
    { currency: 'CHF', amountCents: 2000, count: 1 },
    // 3700 + 3700 (one transfer) + 600 (1 January) + 500 (31 December) +
    // 1500 (the confirmed remainder, not 4500).
    { currency: 'EUR', amountCents: 10000, count: 5 },
  ])
  expect(sum.paymentCount).toBe(6)
  expect(sum.privatePaymentsExcluded).toBe(1)
  expect(sum.legacyPaymentsExcluded).toBe(1)
  expect(sum.recipientMatched).toBe(false)
  expect(sum.morePayments).toBe(0)
  // Newest first, with the date that counted.
  expect(
    sum.payments.map((payment) => [
      payment.letter.documentId,
      payment.date,
      payment.dateKind,
      payment.amountCents,
    ]),
  ).toEqual([
    [ids.lastDay, '2026-12-31', 'paid', 500],
    [ids.remainder, '2026-07-01', 'paid', 1500],
    [ids.swiss, '2026-05-01', 'paid', 2000],
    [ids.february, '2026-02-15', 'paid', 3700],
    [ids.january, '2026-02-15', 'paid', 3700],
    [ids.firstDay, '2026-01-01', 'paid', 600],
  ])
  expect(sum.letterIds).not.toContain(ids.private)
  expect(sum.letterIds).not.toContain(ids.trashed)
})

it('sums what is open, by its due date, and never a replaced invoice', () => {
  const database = questionDatabase()
  const ids = seedHousehold(database)
  const sum = sumPayments(database.sqlite, {
    words: [],
    rejected: [],
    status: 'open',
    senderHint: null,
    senders: [],
    period: null,
  })
  expect(sum.totals).toEqual([{ currency: 'EUR', amountCents: 4000, count: 1 }])
  expect(sum.payments).toMatchObject([
    {
      letter: { documentId: ids.open },
      status: 'offen',
      date: '2026-12-31',
      dateKind: 'due',
    },
  ])
})

it('gives paid and open apart for "all", over all senders, never one total', () => {
  const database = questionDatabase()
  seedHousehold(database)
  const sum = sumPayments(database.sqlite, {
    words: [],
    rejected: [],
    status: 'all',
    senderHint: null,
    senders: [],
    period: year2026,
  })
  expect(sum.totals).toEqual([])
  expect(sum.paidTotals).toEqual([
    { currency: 'CHF', amountCents: 2000, count: 1 },
    // 10000 as above + 10000 and 4321 of the insurer.
    { currency: 'EUR', amountCents: 24321, count: 7 },
  ])
  expect(sum.openTotals).toEqual([
    { currency: 'EUR', amountCents: 4000, count: 1 },
  ])
  expect(sum.basis).toBe('all')
  expect(sum.privatePaymentsExcluded).toBe(1)
})

it('says honestly when no sender matched, and matches a recipient by its name', () => {
  const database = questionDatabase()
  seedHousehold(database)
  const none = sumPayments(database.sqlite, {
    words: [],
    rejected: [],
    status: 'paid',
    senderHint: 'Gaswerk',
    senders: [],
    period: null,
  })
  // Nothing of the household fits: no sum at all, but "unclear".
  expect(none).toMatchObject({
    totals: [],
    paidTotals: [],
    paymentCount: 0,
    senders: [],
    recipientMatched: false,
    basis: 'none',
    unclear: ['sender'],
  })
  const byRecipient = sumPayments(database.sqlite, {
    words: [],
    rejected: [],
    status: 'paid',
    senderHint: 'Gartenzwerg',
    senders: [],
    period: null,
  })
  expect(byRecipient).toMatchObject({
    totals: [{ currency: 'EUR', amountCents: 4321, count: 1 }],
    recipientMatched: true,
  })
})

it('lists at most 50 payments but sums all of them', () => {
  const database = questionDatabase()
  for (let index = 0; index < 55; index += 1) {
    const id = letter(database, 'Bäckerei Kornfeld')
    seedPayment(database, {
      documentId: id,
      amountCents: 100,
      status: 'bezahlt',
      recipient: 'Bäckerei Kornfeld',
      paidAt: '2026-08-01',
    })
  }
  const sum = sumPayments(database.sqlite, {
    words: [],
    rejected: [],
    status: 'paid',
    senderHint: null,
    senders: [],
    period: null,
  })
  expect(sum.totals).toEqual([
    { currency: 'EUR', amountCents: 5500, count: 55 },
  ])
  expect(sum.paymentCount).toBe(55)
  expect(sum.payments).toHaveLength(50)
  expect(sum.morePayments).toBe(5)
  expect(sum.letterIds).toHaveLength(55)
})

it('answers a sum question without a second request and sends nothing of the payments', async () => {
  const config = loadConfig(tempEnvironment())
  const fake = fakeAnthropic()
  const app = buildApp(
    config,
    { enabled: false },
    { analysis: { fetch: fake.fetch, start: false }, now },
  )
  onTestFinished(() => app.close())
  await app.ready()
  const database = questionDatabase(config)
  const client = apiClient(app)
  await client.signUp('Ida.Test', 'synthetic-questions-password-4')
  expect(
    (
      await client.send('PUT', '/api/settings/ai/keys/anthropic', {
        apiKey: 'sk-ant-erfunden-Summe3Buche1Esche-7X6W',
      })
    ).statusCode,
  ).toBe(200)
  const ids = seedHousehold(database)
  fake.replies.push(
    claudeCriteria({
      kind: 'sum_payments',
      sender: 'Stadtwerke',
      from: '2026-01-01',
      to: '2026-12-31',
      payment_status: 'paid',
    }),
  )
  const response = await client.send('POST', '/api/questions', {
    question: 'Wie viel habe ich 2026 an die Stadtwerke bezahlt?',
  })
  expect(response.statusCode).toBe(200)
  const data = questionResponseSchema.parse(response.json())
  expect(data).toMatchObject({
    result: 'sum',
    status: 'paid',
    senderHint: 'Stadtwerke',
    senders: [{ name: works }],
    period: year2026,
    totals: [
      { currency: 'CHF', amountCents: 2000, count: 1 },
      { currency: 'EUR', amountCents: 10000, count: 5 },
    ],
    paymentCount: 6,
    privatePaymentsExcluded: 1,
    legacyPaymentsExcluded: 1,
    privateLettersExist: true,
    // The first step only: 100 input and 20 output tokens.
    cost: { currency: 'USD', microUsd: 800 },
    saved: true,
  })
  // No second request: neither sum nor payments went anywhere.
  expect(fake.calls).toHaveLength(1)
  const body = JSON.stringify(fake.calls[0]?.body)
  for (const hidden of [
    'Zahnarzt Moosbach',
    'Distelfink',
    'Gartenzwerg',
    '9900',
    '10000',
    works,
  ])
    expect(body).not.toContain(hidden)
  // Private and trashed payments are nowhere in the answer either.
  expect(response.body).not.toContain('Zahnarzt Moosbach')
  expect(response.body).not.toContain('Distelfink')
  // The history names every letter of the sum, so purging one removes it.
  expect(
    database.sqlite
      .prepare(
        'SELECT document_id FROM question_history_document ORDER BY document_id',
      )
      .pluck()
      .all(),
  ).toEqual(
    [
      ids.january,
      ids.february,
      ids.firstDay,
      ids.lastDay,
      ids.remainder,
      ids.swiss,
    ].sort((a, b) => a! - b!),
  )
  const listed = await client.send('GET', '/api/questions/history')
  expect(listed.json()).toMatchObject({
    entries: [
      {
        outcome: {
          result: 'sum',
          totals: [
            { currency: 'CHF', amountCents: 2000, count: 1 },
            { currency: 'EUR', amountCents: 10000, count: 5 },
          ],
        },
      },
    ],
  })
})
