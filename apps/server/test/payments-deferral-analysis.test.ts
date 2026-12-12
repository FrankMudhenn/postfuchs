import { expectedFor } from './payment-seen-fixture.js'
// Putting a payment off (#88) along the real analysis path: a re-analysis
// keeps it, a new reminder of the case ends it, and the case rules (which
// payment is open, copies) stay as they are.
import { expect, it } from 'vitest'
import { requestReanalysis } from '../src/analysis/index.js'
import type { Extraction } from '../src/analysis/extraction-schema.js'
import { userAccounts } from '../src/db/schema.js'
import { deferPayments, undeferPayments } from '../src/payments/deferrals.js'
import { createLetterPayment } from '../src/payments/manual.js'
import {
  listPayments,
  reopenPayments,
  settlePayments,
} from '../src/payments/queries.js'
import { analysisFixture } from './analysis-fixture.js'
import { message } from './fake-anthropic.js'
import { letters } from './letters/letters.js'

process.env.TZ = 'Europe/Berlin'

/** The invoice of the Stadtwerke (123,45 €, dated 2026-10-01), due 2026-12-31. */
const invoice: Extraction = {
  ...letters.rechnung.expected,
  payment: { ...letters.rechnung.expected.payment!, due_date: '2026-12-31' },
}

/** A first reminder of that invoice (128,45 €), dated 2026-11-20. */
const reminder: Extraction = {
  ...letters.mahnung.expected,
  letter_date: '2026-11-20',
  payment: { ...letters.mahnung.expected.payment!, due_date: '2026-12-10' },
}

function setup() {
  const f = analysisFixture()
  const account = f.db
    .insert(userAccounts)
    .values({ username: 'muster', passwordHash: 'test', displayName: 'Muster' })
    .returning()
    .get()
  const database = { db: f.db, sqlite: f.sqlite }
  /** A letter arriving at `at` (UTC) and read by the analysis right then. */
  async function analyse(extraction: Extraction, at: string) {
    f.setTime(at)
    const document = f.seed(letters.rechnung, { receivedAt: at })
    f.fake.replies.push(message(extraction))
    await f.worker.runOnce()
    return document.id
  }
  function putOff(documentId: number, until: string) {
    const result = deferPayments(
      database,
      {
        ids: [f.getPayment(documentId)!.id],
        until,
        deadlineCleared: false,
        reason: null,
      },
      account.id,
      new Date('2026-11-22T09:00:00.000Z'),
    )
    expect(result).toMatchObject({ deferredAt: '2026-11-22 09:00:00.000' })
  }
  const list = (today: string) => listPayments(f.sqlite, {}, today)
  return { f, database, account, analyse, putOff, list }
}

it('keeps a payment put off through a re-analysis of its letter', async () => {
  const { f, analyse, putOff, list } = setup()
  const bill = await analyse(invoice, '2026-11-21T09:00:00.000Z')
  putOff(bill, '2026-12-15')

  f.setTime('2026-11-23T10:00:00.000Z')
  expect(requestReanalysis(f.db, bill)).toBe(true)
  f.fake.replies.push(message(invoice))
  await f.worker.runOnce()
  expect(f.getDocument(bill)?.analysisStatus).toBe('complete')

  const response = list('2026-11-23')
  expect(response.items).toEqual([])
  expect(response.deferred.map(({ amountCents }) => amountCents)).toEqual([
    12345,
  ])
  expect(response.deferred[0]!.deferral).toMatchObject({
    until: '2026-12-15',
    returnsOn: '2026-12-15',
    state: 'zurueckgestellt',
  })
})

it('ends it with a new reminder of the case, whose payment is then open', async () => {
  const { f, analyse, putOff, list } = setup()
  const bill = await analyse(invoice, '2026-11-21T09:00:00.000Z')
  putOff(bill, '2027-01-15')
  const invoicePayment = f.getPayment(bill)!.id

  const dunning = await analyse(reminder, '2026-11-24T08:00:00.000Z')
  expect(f.getDocument(dunning)?.caseId).toBe(f.getDocument(bill)?.caseId)
  expect(f.getPayment(bill)?.status).toBe('ersetzt')
  expect(f.getPayment(dunning)?.status).toBe('offen')

  const response = list('2026-11-24')
  expect(response.deferred).toEqual([])
  expect(response.items.map(({ amountCents }) => amountCents)).toEqual([12845])
  expect(response.items[0]!.deferral).toMatchObject({
    paymentId: invoicePayment,
    until: '2027-01-15',
    state: 'neuer-brief',
    newLetter: { documentId: dunning, arrivedAt: '2026-11-24T08:00:00.000Z' },
  })
  expect(response.summary).toMatchObject({
    totals: [{ currency: 'EUR', amountCents: 12845 }],
    deferredCount: 0,
    deferredTotals: [],
  })
})

it('keeps the copy rules: a copy joins the original, one payment stays open, and the copy does not end putting it off', async () => {
  const { f, analyse, putOff, list } = setup()
  const bill = await analyse(invoice, '2026-11-21T09:00:00.000Z')
  putOff(bill, '2026-12-15')
  // The same invoice sent again: same number, date and amount. Decided by
  // the user: a copy is no news and does not end putting it off.
  const copy = await analyse(invoice, '2026-11-24T08:00:00.000Z')
  expect(f.getDocument(copy)?.caseId).toBe(f.getDocument(bill)?.caseId)
  const statuses = [f.getPayment(bill)?.status, f.getPayment(copy)?.status]
  expect(statuses.filter((status) => status === 'offen')).toHaveLength(1)

  const response = list('2026-11-24')
  expect(response.items).toEqual([])
  expect(response.deferred.map(({ amountCents }) => amountCents)).toEqual([
    12345,
  ])
  expect(response.deferred[0]!.deferral?.state).toBe('zurueckgestellt')
  expect(response.summary.deferredTotals).toEqual([
    { currency: 'EUR', amountCents: 12345 },
  ])
})

it('lifts the deferral a copy holds; a settle of the copy undone brings back its own', async () => {
  const { f, database, account, analyse, putOff, list } = setup()
  const bill = await analyse(invoice, '2026-11-21T09:00:00.000Z')
  putOff(bill, '2026-12-15')
  const copy = await analyse(invoice, '2026-11-24T08:00:00.000Z')
  const open = [f.getPayment(bill)!, f.getPayment(copy)!].find(
    ({ status }) => status === 'offen',
  )!
  const now = new Date('2026-11-24T09:00:00.000Z')
  // "Zurückstellen aufheben" on the open copy.
  expect(
    undeferPayments(
      database,
      { ids: [open.id], deferredAt: '2026-11-22 09:00:00.000', undo: false },
      now,
    ),
  ).toBe('ok')
  expect(list('2026-11-24').items.map(({ id }) => id)).toEqual([open.id])

  // Put off again, settled and reopened: put off again, as before the settle
  // (decision of the user).
  putOff(open.documentId!, '2026-12-15')
  const settled = settlePayments(
    database,
    {
      ids: [open.id],
      expected: expectedFor(database.sqlite, [open.id], now),
      status: 'bezahlt',
      paidAt: null,
      note: null,
    },
    account.id,
    now,
  )
  expect(settled).toEqual({ settledAt: '2026-11-24 09:00:00.000' })
  expect(
    reopenPayments(database, [open.id], '2026-11-24 09:00:00.000'),
  ).toMatchObject({ superseded: [] })
  const response = list('2026-11-24')
  expect(response.items).toEqual([])
  expect(response.deferred.map(({ id }) => id)).toEqual([open.id])
  expect(response.deferred[0]!.deferral).toMatchObject({
    paymentId: open.id,
    until: '2026-12-15',
    state: 'zurueckgestellt',
  })
})

it('a copy holding the deferral, settled and reopened, holds it again on itself', async () => {
  const { f, database, account, analyse, putOff, list } = setup()
  const bill = await analyse(invoice, '2026-11-21T09:00:00.000Z')
  putOff(bill, '2026-12-15')
  const copy = await analyse(invoice, '2026-11-24T08:00:00.000Z')
  const open = [f.getPayment(bill)!, f.getPayment(copy)!].find(
    ({ status }) => status === 'offen',
  )!
  expect(list('2026-11-24').deferred.map(({ id }) => id)).toEqual([open.id])
  const now = new Date('2026-11-24T09:00:00.000Z')
  expect(
    settlePayments(
      database,
      {
        ids: [open.id],
        expected: expectedFor(database.sqlite, [open.id], now),
        status: 'bezahlt',
        paidAt: null,
        note: null,
      },
      account.id,
      now,
    ),
  ).toEqual({ settledAt: '2026-11-24 09:00:00.000' })
  expect(
    reopenPayments(database, [open.id], '2026-11-24 09:00:00.000'),
  ).toMatchObject({ superseded: [] })
  // The payment it replaced no longer holds anything; the copy does.
  const response = list('2026-11-24')
  expect(response.items).toEqual([])
  expect(response.deferred.map(({ id }) => id)).toEqual([open.id])
  expect(response.deferred[0]!.deferral).toMatchObject({
    paymentId: open.id,
    until: '2026-12-15',
    deferredAt: '2026-11-22 09:00:00.000',
  })
  expect(
    f.sqlite
      .prepare('SELECT deferred_until FROM payment WHERE id = ?')
      .pluck()
      .get(
        open.id === f.getPayment(bill)!.id
          ? f.getPayment(copy)!.id
          : f.getPayment(bill)!.id,
      ),
  ).toBeNull()
})

it('settling a copy that holds the deferral hands no hint on to a later reminder', async () => {
  const { f, database, account, analyse, putOff, list } = setup()
  const bill = await analyse(invoice, '2026-11-21T09:00:00.000Z')
  putOff(bill, '2027-01-15')
  const copy = await analyse(invoice, '2026-11-24T08:00:00.000Z')
  const open = [f.getPayment(bill)!, f.getPayment(copy)!].find(
    ({ status }) => status === 'offen',
  )!
  expect(
    settlePayments(
      database,
      {
        ids: [open.id],
        expected: expectedFor(
          database.sqlite,
          [open.id],
          new Date('2026-11-24T09:00:00.000Z'),
        ),
        status: 'bezahlt',
        paidAt: '2026-11-24',
        note: null,
      },
      account.id,
      new Date('2026-11-24T09:00:00.000Z'),
    ),
  ).toEqual({ settledAt: '2026-11-24 09:00:00.000' })
  // A reminder dated after the payment reopens the case.
  const dunning = await analyse(
    { ...reminder, letter_date: '2026-11-28' },
    '2026-11-29T08:00:00.000Z',
  )
  expect(f.getPayment(dunning)?.status).toBe('offen')
  const response = list('2026-11-29')
  expect(response.items.map(({ amountCents }) => amountCents)).toEqual([12845])
  expect(response.items[0]!.deferral).toBeNull()
})

it('a copy with an earlier due date comes back three days before its own due date', async () => {
  const { f, analyse, putOff, list } = setup()
  const bill = await analyse(invoice, '2026-11-21T09:00:00.000Z')
  putOff(bill, '2027-01-20')
  // The same letter (same date and amount), with a due date read as 27 November.
  const copy = await analyse(
    {
      ...invoice,
      payment: { ...invoice.payment!, due_date: '2026-11-27' },
    },
    '2026-11-22T10:00:00.000Z',
  )
  const open = [f.getPayment(bill)!, f.getPayment(copy)!].find(
    ({ status }) => status === 'offen',
  )!
  expect(open.dueDate).toBe('2026-11-27')
  expect(list('2026-11-23').deferred.map(({ id }) => id)).toEqual([open.id])
  const back = list('2026-11-24')
  expect(back.items.map(({ id }) => id)).toEqual([open.id])
  expect(back.items[0]!.deferral).toMatchObject({
    until: '2027-01-20',
    returnsOn: '2026-11-24',
    state: 'frist',
  })
})

it('a change on a copy replaces the deferral it held: lifted, a later copy inherits nothing', async () => {
  const { f, database, account, analyse, putOff, list } = setup()
  const bill = await analyse(invoice, '2026-11-21T09:00:00.000Z')
  putOff(bill, '2027-01-15')
  const copy = await analyse(invoice, '2026-11-22T10:00:00.000Z')
  const open = [f.getPayment(bill)!, f.getPayment(copy)!].find(
    ({ status }) => status === 'offen',
  )!
  const now = new Date('2026-11-22T11:00:00.000Z')
  expect(
    deferPayments(
      database,
      {
        ids: [open.id],
        until: '2026-12-20',
        deadlineCleared: false,
        reason: null,
        expectedDeferredAt: '2026-11-22 09:00:00.000',
      },
      account.id,
      now,
    ),
  ).toMatchObject({ deferredAt: '2026-11-22 11:00:00.000' })
  expect(
    undeferPayments(
      database,
      { ids: [open.id], deferredAt: '2026-11-22 11:00:00.000', undo: false },
      now,
    ),
  ).toBe('ok')
  // Another copy of the same letter arrives.
  const third = await analyse(invoice, '2026-11-23T10:00:00.000Z')
  const response = list('2026-11-23')
  expect(response.deferred).toEqual([])
  expect(response.items.map(({ amountCents }) => amountCents)).toEqual([12345])
  expect(response.items[0]!.deferral).toBeNull()
  expect(f.getDocument(third)?.caseId).toBe(f.getDocument(bill)?.caseId)
})

it('putting off a copy whose held deferral came back for its deadline replaces that deferral', async () => {
  const { f, database, account, analyse, putOff, list } = setup()
  const bill = await analyse(invoice, '2026-11-21T09:00:00.000Z')
  putOff(bill, '2027-01-20')
  // A copy with a due date read as 25 November: back at once for its deadline.
  const copy = await analyse(
    { ...invoice, payment: { ...invoice.payment!, due_date: '2026-11-25' } },
    '2026-11-22T10:00:00.000Z',
  )
  const open = [f.getPayment(bill)!, f.getPayment(copy)!].find(
    ({ status }) => status === 'offen',
  )!
  expect(list('2026-11-23').items[0]!.deferral?.state).toBe('frist')
  const now = new Date('2026-11-23T09:00:00.000Z')
  expect(
    deferPayments(
      database,
      {
        ids: [open.id],
        until: '2026-12-20',
        deadlineCleared: true,
        reason: 'Stundung vereinbart',
      },
      account.id,
      now,
    ),
  ).toMatchObject({ deferredAt: '2026-11-23 09:00:00.000' })
  expect(
    undeferPayments(
      database,
      { ids: [open.id], deferredAt: '2026-11-23 09:00:00.000', undo: false },
      now,
    ),
  ).toBe('ok')
  // A further copy (due 31 December) inherits nothing.
  await analyse(invoice, '2026-11-23T10:00:00.000Z')
  const response = list('2026-11-23')
  expect(response.deferred).toEqual([])
  expect(response.items.map(({ amountCents }) => amountCents)).toEqual([12345])
  expect(response.items[0]!.deferral).toBeNull()
})

it('keeps the user deferral and its payment when a re-analysis reads no payment', async () => {
  const { f, analyse, putOff, list } = setup()
  const bill = await analyse(invoice, '2026-11-21T09:00:00.000Z')
  const paymentId = f.getPayment(bill)!.id
  putOff(bill, '2026-12-15')

  f.setTime('2026-11-23T10:00:00.000Z')
  expect(requestReanalysis(f.db, bill)).toBe(true)
  f.fake.replies.push(message({ ...invoice, payment: null }))
  await f.worker.runOnce()
  expect(f.getDocument(bill)?.analysisStatus).toBe('complete')

  const response = list('2026-11-23')
  expect(response.items).toEqual([])
  expect(response.deferred).toMatchObject([
    {
      id: paymentId,
      documentId: bill,
      amountCents: 12345,
      deferral: { until: '2026-12-15', state: 'zurueckgestellt' },
    },
  ])
  expect(response.summary.deferredTotals).toEqual([
    { currency: 'EUR', amountCents: 12345 },
  ])
})

it('does not let a kept deferred payment vouch for its IBAN under the newly read sender', async () => {
  const { f, analyse, putOff, list } = setup()
  const bill = await analyse(invoice, '2026-11-21T09:00:00.000Z')
  putOff(bill, '2026-12-15')

  // The re-analysis reads another sender and no payment: the deferred
  // 123,45 € stay, but their account was never checked for that sender.
  f.setTime('2026-11-23T10:00:00.000Z')
  expect(requestReanalysis(f.db, bill)).toBe(true)
  f.fake.replies.push(
    message({ ...invoice, sender_name: 'Beispiel Energie AG', payment: null }),
  )
  await f.worker.runOnce()
  expect(f.getDocument(bill)?.uncertainFields).toContain('payment.iban')

  const later = await analyse(
    {
      ...invoice,
      sender_name: 'Beispiel Energie AG',
      letter_date: '2026-11-26',
      invoice_number: 'BE-2026-77',
      payment: {
        ...invoice.payment!,
        amount: '75.00',
        reference: 'BE-2026-77',
      },
    },
    '2026-11-26T09:00:00.000Z',
  )
  const response = list('2026-11-26')
  expect(response.deferred).toMatchObject([
    { documentId: bill, amountCents: 12345 },
  ])
  const newer = response.items.find(({ documentId }) => documentId === later)
  expect(newer).toMatchObject({ amountCents: 7500 })
  expect(newer?.ibanWarning).not.toBeNull()
})

it('keeps trusting the first IBAN when a re-analysis reads no sender and the next one the same sender again', async () => {
  const { f, analyse, putOff, list } = setup()
  const bill = await analyse(invoice, '2026-11-21T09:00:00.000Z')
  putOff(bill, '2026-12-15')

  f.setTime('2026-11-23T10:00:00.000Z')
  expect(requestReanalysis(f.db, bill)).toBe(true)
  f.fake.replies.push(message({ ...invoice, sender_name: null, payment: null }))
  await f.worker.runOnce()
  expect(requestReanalysis(f.db, bill)).toBe(true)
  f.fake.replies.push(message({ ...invoice, payment: null }))
  await f.worker.runOnce()
  expect(f.getDocument(bill)?.uncertainFields).not.toContain('payment.iban')

  // A later 75 € invoice of the same sender to the same account.
  const later = await analyse(
    {
      ...invoice,
      letter_date: '2026-11-26',
      invoice_number: 'RE-2026-0999',
      payment: { ...invoice.payment!, amount: '75.00', reference: null },
    },
    '2026-11-26T09:00:00.000Z',
  )
  const newer = list('2026-11-26').items.find(
    ({ documentId }) => documentId === later,
  )
  expect(newer).toMatchObject({ amountCents: 7500, ibanWarning: null })
})

it('keeps an unnumbered 80 euro manual payment deferred through the first analysis of its letter', async () => {
  const { f, database, account, putOff, list } = setup()
  const at = new Date('2026-11-22T08:00:00.000Z')
  const letter = f.seed(letters.rechnung, { receivedAt: at.toISOString() })
  const created = createLetterPayment(
    database,
    letter.id,
    {
      amountCents: 8000,
      principalCents: null,
      currency: 'EUR',
      recipient: 'Stadtwerke Beispiel GmbH',
      iban: null,
      referenceText: null,
      dueDate: '2026-12-31',
      invoiceNumber: null,
      open: true,
    },
    { accountId: account.id, now: at },
  )
  expect(created).toEqual({ id: expect.any(Number) })
  const id = f.getPayment(letter.id)!.id
  putOff(letter.id, '2026-12-15')
  expect(list('2026-11-22').deferred.map((payment) => payment.id)).toEqual([id])

  f.setTime('2026-11-23T10:00:00.000Z')
  f.fake.replies.push(
    message({
      ...invoice,
      invoice_number: null,
      payment: { ...invoice.payment!, amount: '80.00', reference: null },
    }),
  )
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.getDocument(letter.id)).toMatchObject({
    analysisStatus: 'complete',
    invoiceNumber: null,
  })

  const response = list('2026-11-23')
  expect(response.items).toEqual([])
  expect(response.deferred).toMatchObject([
    {
      id,
      documentId: letter.id,
      amountCents: 8000,
      dueDate: '2026-12-31',
      deferral: { until: '2026-12-15', state: 'zurueckgestellt' },
    },
  ])
})
