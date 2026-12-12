import { expectedFor } from './payment-seen-fixture.js'
// A reminder after a paid invoice (issue #35): which case it joins, what
// PostFuchs suggests as still open, and when a remainder counts. All amounts
// are fixed values from the issue: invoice 100 €, reminder 120 €, etc.
import { eq } from 'drizzle-orm'
import Fastify from 'fastify'
import { expect, it } from 'vitest'
import { requestReanalysis } from '../src/analysis/index.js'
import type { Extraction } from '../src/analysis/extraction-schema.js'
import { cases, payments, userAccounts } from '../src/db/schema.js'
import {
  confirmRemainder,
  getPayment,
  listPayments,
  reopenPayments,
  settlePayments,
  withdrawRemainder,
} from '../src/payments/queries.js'
import { updateDisplayName } from '../src/auth/accounts.js'
import { analysisFixture } from './analysis-fixture.js'
import { message } from './fake-anthropic.js'
import { letters } from './letters/letters.js'

process.env.TZ = 'Europe/Berlin'

const today = '2026-11-22'
const markedOn = new Date('2026-11-21T10:00:00.000Z')

/** An invoice of the Stadtwerke over `amount`, dated 2026-10-01. */
function invoice(amount: string, overrides: Partial<Extraction> = {}) {
  return {
    ...letters.rechnung.expected,
    payment: { ...letters.rechnung.expected.payment!, amount },
    ...overrides,
  }
}

/** A first reminder dated 2026-10-20, after the payment of 2026-10-10. */
function reminder(
  amount: string,
  principal: string | null,
  overrides: Partial<Extraction> = {},
) {
  return {
    ...letters.mahnung.expected,
    letter_date: '2026-10-20',
    payment: {
      ...letters.mahnung.expected.payment!,
      amount,
      principal_amount: principal,
    },
    ...overrides,
  }
}

function setup() {
  const f = analysisFixture()
  const account = f.db
    .insert(userAccounts)
    .values({ username: 'muster', passwordHash: 'test', displayName: 'Muster' })
    .returning()
    .get()
  const database = { db: f.db, sqlite: f.sqlite }
  /** Seeds a letter and lets the analysis read it as `extraction`. */
  async function analyse(
    extraction: Extraction,
    overrides?: Parameters<typeof f.seed>[1],
  ) {
    const document = f.seed(letters.rechnung, overrides)
    f.fake.replies.push(message(extraction))
    await f.worker.runOnce()
    return document.id
  }
  function pay(documentId: number, paidAt = '2026-10-10') {
    const payment = f.getPayment(documentId)!
    expect(
      settlePayments(
        database,
        {
          expected: expectedFor(database.sqlite, [payment.id], markedOn),
          ids: [payment.id],
          status: 'bezahlt',
          paidAt,
          note: null,
        },
        account.id,
        markedOn,
      ),
    ).toEqual({ settledAt: '2026-11-21 10:00:00.000' })
    return payment.id
  }
  const detail = (documentId: number) =>
    getPayment(f.sqlite, f.getPayment(documentId)!.id, today)!
  const list = () => listPayments(f.sqlite, {}, today)
  // The reminders confirmed in these tests are over 120 €.
  const confirm = (
    documentId: number,
    remainderCents: number,
    basisCents = 12000,
  ) =>
    confirmRemainder(
      database,
      f.getPayment(documentId)!.id,
      remainderCents,
      basisCents,
      account.id,
      new Date('2026-11-22T09:30:00.000Z'),
    )
  return { f, database, analyse, pay, detail, list, confirm }
}

it('suggests 20 € for a crossed reminder of 120 € with principal 100 € after paying 100 €', async () => {
  const { f, analyse, pay, detail, list } = setup()
  const bill = await analyse(invoice('100.00'))
  const paidId = pay(bill)
  const letter = await analyse(reminder('120.00', '100.00'))

  expect(f.getDocument(letter)?.caseId).toBe(f.getDocument(bill)?.caseId)
  expect(detail(letter)).toMatchObject({
    status: 'offen',
    amountCents: 12000,
    // Not confirmed yet: the full amount of the reminder counts.
    payableCents: 12000,
    paidInCase: {
      paidCents: 10000,
      suggestedRemainderCents: 2000,
      invoiceNumberMatches: true,
      payments: [{ paymentId: paidId, paidCents: 10000, paidAt: '2026-10-10' }],
    },
    remainder: null,
  })
  expect(list().summary.totals).toEqual([
    { currency: 'EUR', amountCents: 12000 },
  ])
})

it('counts the remainder in the total only after the user confirmed it', async () => {
  const { analyse, pay, detail, list, confirm } = setup()
  pay(await analyse(invoice('100.00')))
  const letter = await analyse(reminder('120.00', '100.00'))

  // A value other than the suggestion, or another reminder amount than the
  // one shown, is refused.
  expect(confirm(letter, 1500)).toBe('conflict')
  expect(confirm(letter, 2000, 13000)).toBe('conflict')
  expect(list().summary.totals).toEqual([
    { currency: 'EUR', amountCents: 12000 },
  ])

  expect(confirm(letter, 2000)).toBe('ok')
  expect(detail(letter)).toMatchObject({
    amountCents: 12000,
    payableCents: 2000,
    remainder: {
      remainderCents: 2000,
      basisCents: 12000,
      confirmedAt: '2026-11-22 09:30:00.000',
      confirmedBy: 'Muster',
      current: true,
    },
  })
  expect(list().summary.totals).toEqual([
    { currency: 'EUR', amountCents: 2000 },
  ])
  expect(list().items[0]).toMatchObject({ payableCents: 2000 })
})

it('names who confirmed the remainder by the current display name (#92)', async () => {
  const { f, analyse, pay, detail, confirm } = setup()
  pay(await analyse(invoice('100.00')))
  const letter = await analyse(reminder('120.00', '100.00'))
  expect(confirm(letter, 2000)).toBe('ok')
  expect(detail(letter)?.remainder?.confirmedBy).toBe('Muster')

  const { id } = f.db.select({ id: userAccounts.id }).from(userAccounts).get()!
  expect(updateDisplayName(f.db, id, 'Maxi Muster')?.displayName).toBe(
    'Maxi Muster',
  )
  expect(detail(letter)?.remainder?.confirmedBy).toBe('Maxi Muster')
})

it('adds the username to who confirmed the remainder while a namesake exists (#92)', async () => {
  const { f, analyse, pay, detail, confirm } = setup()
  pay(await analyse(invoice('100.00')))
  const letter = await analyse(reminder('120.00', '100.00'))
  expect(confirm(letter, 2000)).toBe('ok')
  f.db
    .insert(userAccounts)
    .values({ username: 'otto', passwordHash: 'test', displayName: 'Muster' })
    .run()
  expect(detail(letter)?.remainder?.confirmedBy).toBe('Muster (muster)')
})

it('suggests nothing for a reminder over the fee alone and keeps its full amount', async () => {
  const { analyse, pay, detail, list } = setup()
  pay(await analyse(invoice('100.00')))
  const letter = await analyse(reminder('20.00', null))

  expect(detail(letter)).toMatchObject({
    status: 'offen',
    payableCents: 2000,
    paidInCase: { paidCents: 10000, suggestedRemainderCents: null },
  })
  expect(list().summary.totals).toEqual([
    { currency: 'EUR', amountCents: 2000 },
  ])
})

it('suggests nothing after a part payment whose reminder names another principal', async () => {
  const { analyse, pay, detail, confirm } = setup()
  // 50 € paid; the reminder asks for 70 € and names 100 € as principal.
  pay(await analyse(invoice('50.00')))
  const letter = await analyse(reminder('70.00', '100.00'))

  expect(detail(letter)).toMatchObject({
    status: 'offen',
    payableCents: 7000,
    paidInCase: { paidCents: 5000, suggestedRemainderCents: null },
  })
  expect(confirm(letter, 2000)).toBe('conflict')
})

it('puts a reminder without invoice number into the case of the one paid invoice it repeats', async () => {
  const { f, analyse, pay, detail, confirm } = setup()
  const bill = await analyse(invoice('100.00'))
  pay(bill)
  const letter = await analyse(
    reminder('120.00', '100.00', { invoice_number: null }),
  )

  expect(f.getDocument(letter)?.caseId).toBe(f.getDocument(bill)?.caseId)
  expect(f.db.select().from(cases).all()).toHaveLength(1)
  expect(detail(letter)).toMatchObject({
    status: 'offen',
    payableCents: 12000,
    paidInCase: {
      paidCents: 10000,
      // changed by #121: one recent paid invoice is enough for a suggestion.
      suggestedRemainderCents: 2000,
      invoiceNumberMatches: false,
    },
    relatedPaid: [],
  })
  expect(confirm(letter, 2000)).toBe('ok')
  expect(detail(letter).payableCents).toBe(2000)
})

it('joins the paid invoice from the previous year by amount but suggests no remainder', async () => {
  const { f, analyse, pay, detail } = setup()
  const bill = await analyse(invoice('100.00', { letter_date: '2025-10-01' }))
  pay(bill, '2025-10-10')
  const letter = await analyse(
    reminder('120.00', '100.00', { invoice_number: null }),
  )

  expect(f.getDocument(letter)?.caseId).toBe(f.getDocument(bill)?.caseId)
  expect(detail(letter)).toMatchObject({
    status: 'offen',
    payableCents: 12000,
    paidInCase: {
      paidCents: 10000,
      invoiceNumberMatches: false,
      suggestedRemainderCents: null,
    },
  })
})

it('does not choose between two paid invoices of the same amount and names both', async () => {
  const { f, analyse, pay, detail } = setup()
  const first = await analyse(
    invoice('100.00', { invoice_number: 'RE-1', letter_date: '2026-09-01' }),
  )
  const second = await analyse(
    invoice('100.00', { invoice_number: 'RE-2', letter_date: '2026-10-01' }),
  )
  const firstPaid = pay(first, '2026-09-10')
  const secondPaid = pay(second, '2026-10-10')
  const letter = await analyse(
    reminder('120.00', '100.00', { invoice_number: null }),
  )

  const caseId = f.getDocument(letter)?.caseId
  expect(caseId).not.toBe(f.getDocument(first)?.caseId)
  expect(caseId).not.toBe(f.getDocument(second)?.caseId)
  expect(f.getDocument(letter)?.uncertainFields).toContain('case')
  const shown = detail(letter)
  expect(shown).toMatchObject({
    status: 'offen',
    payableCents: 12000,
    paidInCase: null,
  })
  expect(shown.relatedPaid.map(({ paymentId }) => paymentId).sort()).toEqual(
    [firstPaid, secondPaid].sort(),
  )
})

it('never puts a reminder of another sender into a paid case', async () => {
  const { f, analyse, pay, detail } = setup()
  const bill = await analyse(invoice('100.00'))
  pay(bill)
  const letter = await analyse(
    reminder('120.00', '100.00', {
      invoice_number: null,
      sender_name: 'Wasserwerk Beispielstadt',
    }),
  )

  expect(f.getDocument(letter)?.caseId).not.toBe(f.getDocument(bill)?.caseId)
  expect(detail(letter)).toMatchObject({
    status: 'offen',
    payableCents: 12000,
    paidInCase: null,
    relatedPaid: [],
  })
})

it('keeps the paid case closed for an older reminder scanned afterwards', async () => {
  const { f, analyse, pay, list } = setup()
  const bill = await analyse(invoice('100.00'))
  pay(bill)
  // Dated 2026-10-05, before the payment of 2026-10-10.
  const letter = await analyse(
    reminder('120.00', '100.00', {
      invoice_number: null,
      letter_date: '2026-10-05',
    }),
  )

  expect(f.getDocument(letter)?.caseId).toBe(f.getDocument(bill)?.caseId)
  expect(f.getPayment(letter)).toMatchObject({ status: 'ersetzt' })
  expect(list().items).toEqual([])
  expect(f.db.select().from(cases).all()).toMatchObject([
    { status: 'erledigt' },
  ])
})

it('prefers the open claim of the same amount, without a hint about the paid one', async () => {
  const { f, analyse, pay, detail } = setup()
  const paidBill = await analyse(
    invoice('100.00', { invoice_number: 'RE-1', letter_date: '2026-09-01' }),
  )
  pay(paidBill, '2026-09-10')
  const openBill = await analyse(
    invoice('100.00', { invoice_number: 'RE-2', letter_date: '2026-10-01' }),
  )
  const letter = await analyse(
    reminder('120.00', '100.00', { invoice_number: null }),
  )

  expect(f.getDocument(letter)?.caseId).toBe(f.getDocument(openBill)?.caseId)
  expect(detail(letter)).toMatchObject({
    status: 'offen',
    payableCents: 12000,
    paidInCase: null,
    // It belongs to the open claim; a hint for every reminder of equal
    // monthly invoices would only be noise.
    relatedPaid: [],
  })
})

it('warns about the paid invoice for a newer letter that is no reminder', async () => {
  const { f, analyse, pay, detail } = setup()
  const bill = await analyse(invoice('100.00'))
  const paidId = pay(bill)
  // A corrected invoice with the same number, dated after the payment. The
  // same number alone proves no copy (#75): a case of its own, open, with
  // the paid invoice as a possible duplicate; no "schon bezahlt" sum (#35).
  const correction = await analyse(
    invoice('110.00', { letter_date: '2026-10-20' }),
  )

  expect(f.getDocument(correction)?.caseId).not.toBe(
    f.getDocument(bill)?.caseId,
  )
  expect(detail(correction)).toMatchObject({
    status: 'offen',
    payableCents: 11000,
    paidInCase: null,
    duplicates: [{ paymentId: paidId, paidCents: 10000 }],
  })
})

it('keeps a confirmed remainder through a re-analysis, and counts the full amount once the reminder reads differently', async () => {
  const { f, analyse, pay, detail, list, confirm } = setup()
  pay(await analyse(invoice('100.00')))
  const letter = await analyse(reminder('120.00', '100.00'))
  expect(confirm(letter, 2000)).toBe('ok')

  requestReanalysis(f.db, letter)
  f.fake.replies.push(message(reminder('120.00', '100.00')))
  await f.worker.runOnce()
  expect(detail(letter)).toMatchObject({
    payableCents: 2000,
    remainder: { remainderCents: 2000, current: true },
  })

  requestReanalysis(f.db, letter)
  f.fake.replies.push(message(reminder('130.00', '100.00')))
  await f.worker.runOnce()
  expect(detail(letter)).toMatchObject({
    amountCents: 13000,
    payableCents: 13000,
    paidInCase: { suggestedRemainderCents: 3000 },
    remainder: { remainderCents: 2000, basisCents: 12000, current: false },
  })
  expect(list().summary.totals).toEqual([
    { currency: 'EUR', amountCents: 13000 },
  ])
})

it('keeps the payment of a confirmed remainder when a re-analysis reads no payment', async () => {
  const { f, analyse, pay, detail, confirm } = setup()
  pay(await analyse(invoice('100.00')))
  const letter = await analyse(reminder('120.00', '100.00'))
  expect(confirm(letter, 2000)).toBe('ok')

  requestReanalysis(f.db, letter)
  f.fake.replies.push(
    message({ ...reminder('120.00', '100.00'), payment: null }),
  )
  await f.worker.runOnce()
  expect(detail(letter)).toMatchObject({ status: 'offen', payableCents: 2000 })
})

// changed by #156: a re-analysis never drops a payment with a confirmed
// remainder; with the invoice reopened, the reminder's 120 € are open.
it('keeps the 120 euro reminder when a re-analysis reads no payment and the confirmation no longer counts', async () => {
  const { f, database, analyse, pay, confirm, list } = setup()
  const paidId = pay(await analyse(invoice('100.00')))
  const letter = await analyse(reminder('120.00', '100.00'))
  expect(confirm(letter, 2000)).toBe('ok')
  reopenPayments(database, [paidId], '2026-11-21 10:00:00.000')

  requestReanalysis(f.db, letter)
  f.fake.replies.push(
    message({ ...reminder('120.00', '100.00'), payment: null }),
  )
  await f.worker.runOnce()
  expect(f.getPayment(letter)).toMatchObject({
    status: 'offen',
    amountCents: 12000,
    remainderCents: 2000,
  })
  expect(list().summary.totals).toEqual([
    { currency: 'EUR', amountCents: 12000 },
  ])
})

it('counts the full amount again when the paid invoice is reopened', async () => {
  const { f, database, analyse, pay, detail, confirm } = setup()
  const bill = await analyse(invoice('100.00'))
  const paidId = pay(bill)
  const letter = await analyse(reminder('120.00', '100.00'))
  expect(confirm(letter, 2000)).toBe('ok')

  expect(reopenPayments(database, [paidId], '2026-11-21 10:00:00.000')).toEqual(
    { superseded: [paidId] },
  )
  expect(f.getPayment(bill)).toMatchObject({ status: 'ersetzt' })
  expect(detail(letter)).toMatchObject({
    payableCents: 12000,
    paidInCase: null,
    remainder: { remainderCents: 2000, current: false },
  })
})

it('records the confirmed remainder as paid, and suggests nothing for a later reminder of the old principal', async () => {
  const { f, analyse, pay, detail, confirm } = setup()
  pay(await analyse(invoice('100.00')))
  const letter = await analyse(reminder('120.00', '100.00'))
  expect(confirm(letter, 2000)).toBe('ok')
  pay(letter, '2026-10-25')

  const second = await analyse(
    reminder('130.00', '100.00', {
      letter_date: '2026-11-15',
      payment: {
        ...letters.mahnung2.expected.payment!,
        amount: '130.00',
        principal_amount: '100.00',
      },
    }),
  )
  expect(detail(second)).toMatchObject({
    status: 'offen',
    payableCents: 13000,
    // 100 € for the invoice and the confirmed 20 € for the first reminder.
    paidInCase: { paidCents: 12000, suggestedRemainderCents: null },
  })
  expect(
    detail(second)
      .paidInCase?.payments.map(({ amountCents, paidCents }) => [
        amountCents,
        paidCents,
      ])
      .sort(),
  ).toEqual([
    [10000, 10000],
    [12000, 2000],
  ])
  const paidReminder = f.db
    .select()
    .from(payments)
    .where(eq(payments.documentId, letter))
    .get()
  expect(paidReminder).toMatchObject({
    status: 'bezahlt',
    remainderCents: 2000,
  })
})

it('drops a confirmation that no longer fits when the reminder is marked as paid', async () => {
  const { f, database, analyse, pay, confirm } = setup()
  const bill = await analyse(invoice('100.00'))
  const paidId = pay(bill)
  const letter = await analyse(reminder('120.00', '100.00'))
  expect(confirm(letter, 2000)).toBe('ok')
  // The invoice is reopened: 120 € counts, and that is what gets paid.
  reopenPayments(database, [paidId], '2026-11-21 10:00:00.000')
  pay(letter, '2026-10-25')

  expect(f.getPayment(letter)).toMatchObject({
    status: 'bezahlt',
    remainderCents: null,
    remainderBasisCents: null,
    remainderConfirmedAt: null,
    remainderConfirmedByAccountId: null,
  })
  expect(
    listPayments(f.sqlite, { ansicht: 'erledigt' }, today).items.find(
      ({ documentId }) => documentId === letter,
    ),
  ).toMatchObject({ payableCents: 12000 })
})

it('withdraws a confirmation so the full amount counts again', async () => {
  const { f, database, analyse, pay, detail, confirm } = setup()
  pay(await analyse(invoice('100.00')))
  const letter = await analyse(reminder('120.00', '100.00'))
  expect(confirm(letter, 2000)).toBe('ok')

  expect(
    withdrawRemainder(
      database,
      f.getPayment(letter)!.id,
      detail(letter).stamp,
      markedOn,
    ),
  ).toBe('ok')
  expect(detail(letter)).toMatchObject({ payableCents: 12000, remainder: null })
  expect(withdrawRemainder(database, 999_999, 'unbekannt', markedOn)).toBe(
    'not-found',
  )
})

it('refuses a confirmation for a payment that is not open', async () => {
  const { f, analyse, pay, confirm } = setup()
  const bill = await analyse(invoice('100.00'))
  pay(bill)
  expect(confirm(bill, 2000)).toBe('conflict')
  expect(f.getPayment(bill)).toMatchObject({ remainderCents: null })
})

it('never puts an older reminder into a younger claim paid through its own reminder', async () => {
  const { f, analyse, pay, detail } = setup()
  // November: invoice of 100 €, its reminder of 120 € paid on 2026-11-12.
  const november = await analyse(
    invoice('100.00', { invoice_number: 'RE-11', letter_date: '2026-11-01' }),
  )
  const novemberReminder = await analyse(
    reminder('120.00', '100.00', {
      invoice_number: 'RE-11',
      letter_date: '2026-11-10',
    }),
  )
  pay(novemberReminder, '2026-11-12')
  // An unnumbered October reminder, scanned afterwards.
  const october = await analyse(
    reminder('120.00', '100.00', {
      invoice_number: null,
      letter_date: '2026-10-20',
    }),
  )

  expect(f.getDocument(october)?.caseId).not.toBe(
    f.getDocument(november)?.caseId,
  )
  expect(detail(october)).toMatchObject({
    status: 'offen',
    payableCents: 12000,
    // Nor is the younger paid claim named as a candidate.
    relatedPaid: [],
  })
})

it('marks the case as uncertain when a re-analysed reminder now fits two paid claims', async () => {
  const { f, analyse, pay } = setup()
  pay(await analyse(invoice('100.00', { invoice_number: 'RE-1' })))
  const letter = await analyse(
    reminder('120.00', '100.00', { invoice_number: null }),
  )
  expect(f.getDocument(letter)?.uncertainFields).not.toContain('case')
  pay(
    await analyse(
      invoice('100.00', { invoice_number: 'RE-2', letter_date: '2026-09-15' }),
    ),
    '2026-09-20',
  )

  requestReanalysis(f.db, letter)
  f.fake.replies.push(
    message(reminder('120.00', '100.00', { invoice_number: null })),
  )
  await f.worker.runOnce()
  expect(f.getDocument(letter)?.uncertainFields).toContain('case')
})

/** Confirms 20 € for a reminder after paying the invoice dated `invoiceDate`, then re-analyses the reminder without payment and invoice number. */
async function reanalyseWithoutNumber(
  invoiceDate: string,
  paidAt: string,
  uncertainFields: Extraction['uncertain_fields'] = [],
) {
  const ctx = setup()
  const { f, analyse, pay, confirm } = ctx
  pay(await analyse(invoice('100.00', { letter_date: invoiceDate })), paidAt)
  const letter = await analyse(reminder('120.00', '100.00'))
  expect(confirm(letter, 2000)).toBe('ok')

  requestReanalysis(f.db, letter)
  f.fake.replies.push(
    message({
      ...reminder('120.00', '100.00'),
      invoice_number: null,
      payment: null,
      uncertain_fields: uncertainFields,
    }),
  )
  await f.worker.runOnce()
  return { ...ctx, letter }
}

// changed by #121: without the number, the confirmation still counts while
// the one paid invoice is recent, so the payment stays.
it('keeps a confirmed remainder when a re-analysis reads neither payment nor invoice number, after a recent invoice', async () => {
  const { detail, letter } = await reanalyseWithoutNumber(
    '2026-10-01',
    '2026-10-10',
  )
  expect(detail(letter)).toMatchObject({
    payableCents: 2000,
    remainder: { remainderCents: 2000, current: true },
    paidInCase: { invoiceNumberMatches: false },
  })
})

// changed by #156: a re-analysis never drops a payment with a confirmed
// remainder, not even after an invoice of the previous year or with an
// uncertain date.
it.each([
  ['an invoice of the previous year', '2025-10-01', '2025-10-10', []],
  ['an uncertain date', '2026-10-01', '2026-10-10', ['letter_date']],
] as const)(
  'keeps the confirmed 20 euro remainder of a re-analysis without payment or invoice number after %s',
  async (_case, invoiceDate, paidAt, uncertain) => {
    const { f, letter } = await reanalyseWithoutNumber(invoiceDate, paidAt, [
      ...uncertain,
    ])
    expect(f.getPayment(letter)).toMatchObject({
      status: 'offen',
      amountCents: 12000,
      remainderCents: 2000,
    })
  },
)

it('suggests nothing without the invoice number when a letter date was read uncertainly', async () => {
  for (const uncertain of ['invoice', 'reminder'] as const) {
    const { analyse, pay, detail } = setup()
    const bill = await analyse(
      invoice('100.00', {
        uncertain_fields: uncertain === 'invoice' ? ['letter_date'] : [],
      }),
    )
    pay(bill)
    const letter = await analyse(
      reminder('120.00', '100.00', {
        invoice_number: null,
        uncertain_fields: uncertain === 'reminder' ? ['letter_date'] : [],
      }),
    )
    expect(detail(letter)).toMatchObject({
      payableCents: 12000,
      paidInCase: {
        paidCents: 10000,
        suggestedRemainderCents: null,
        invoiceNumberMatches: false,
      },
    })
  }
})

// "Altbestand" (#15): old letters scanned later, whose claims count as settled.

it('puts a new reminder without invoice number into the case of the one old invoice it repeats', async () => {
  const { f, analyse, detail, list } = setup()
  const old = await analyse(invoice('100.00'), { legacy: true })
  const letter = await analyse(
    reminder('120.00', '100.00', { invoice_number: null }),
  )

  expect(f.getDocument(letter)?.caseId).toBe(f.getDocument(old)?.caseId)
  expect(f.getDocument(letter)?.uncertainFields).not.toContain('case')
  // Nothing is known to be paid: the full amount is open, no suggestion.
  expect(detail(letter)).toMatchObject({
    status: 'offen',
    payableCents: 12000,
    paidInCase: null,
  })
  expect(f.getPayment(old)).toMatchObject({ status: 'ersetzt' })
  expect(list().summary.totals).toEqual([
    { currency: 'EUR', amountCents: 12000 },
  ])
})

it('does not choose between two old invoices of the same amount', async () => {
  const { f, analyse, detail } = setup()
  const first = await analyse(
    invoice('100.00', { invoice_number: 'RE-1', letter_date: '2026-09-01' }),
    { legacy: true },
  )
  const second = await analyse(
    invoice('100.00', { invoice_number: 'RE-2', letter_date: '2026-10-01' }),
    { legacy: true },
  )
  const letter = await analyse(
    reminder('120.00', '100.00', { invoice_number: null }),
  )

  const caseId = f.getDocument(letter)?.caseId
  expect(caseId).not.toBe(f.getDocument(first)?.caseId)
  expect(caseId).not.toBe(f.getDocument(second)?.caseId)
  expect(f.getDocument(letter)?.uncertainFields).toContain('case')
  // The hint lists paid payments only; an old invoice is not known as paid.
  expect(detail(letter)).toMatchObject({ relatedPaid: [] })
})

it('opens nothing for an old reminder that joins an old invoice', async () => {
  const { f, analyse, list } = setup()
  const old = await analyse(invoice('100.00'), { legacy: true })
  const letter = await analyse(
    reminder('120.00', '100.00', { invoice_number: null }),
    { legacy: true },
  )

  expect(f.getDocument(letter)?.caseId).toBe(f.getDocument(old)?.caseId)
  expect(f.getPayment(letter)).toMatchObject({ status: 'altbestand' })
  expect(list().summary.openCount).toBe(0)
})

it('keeps a reminder in its old case and marks it uncertain when a second old invoice of the same amount turns up', async () => {
  const { f, analyse } = setup()
  const first = await analyse(
    invoice('100.00', { invoice_number: 'RE-1', letter_date: '2026-09-01' }),
    { legacy: true },
  )
  const letter = await analyse(
    reminder('120.00', '100.00', { invoice_number: null }),
  )
  expect(f.getDocument(letter)?.caseId).toBe(f.getDocument(first)?.caseId)
  await analyse(
    invoice('100.00', { invoice_number: 'RE-2', letter_date: '2026-10-01' }),
    { legacy: true },
  )

  requestReanalysis(f.db, letter)
  f.fake.replies.push(
    message(reminder('120.00', '100.00', { invoice_number: null })),
  )
  await f.worker.runOnce()
  expect(f.getDocument(letter)?.caseId).toBe(f.getDocument(first)?.caseId)
  expect(f.getDocument(letter)?.uncertainFields).toContain('case')
})

it('keeps counting a paid invoice whose letter was deleted for good (#81)', async () => {
  const { f, database, analyse, pay, detail, confirm } = setup()
  const bill = await analyse(invoice('100.00'))
  const paidId = pay(bill)
  const letter = await analyse(reminder('120.00', '100.00'))
  expect(confirm(letter, 2000)).toBe('ok')

  const { moveToTrash, purgeLetters } = await import('../src/trash/trash.js')
  const account = f.db.select().from(userAccounts).get()!
  expect(
    moveToTrash(database, [bill], account.id, new Date('2026-11-22T10:00:00Z')),
  ).toEqual({ count: 1, analysing: [] })
  expect(
    await purgeLetters(
      database,
      f.config.archiveDir,
      [bill],
      new Date('2026-11-22T10:00:00Z'),
      Fastify().log,
    ),
  ).toEqual({ count: 1 })
  expect(
    f.db.select().from(payments).where(eq(payments.id, paidId)).get(),
  ).toMatchObject({ documentId: null, status: 'bezahlt' })

  // A re-analysis that reads no payment keeps the confirmed remainder, as
  // the paid invoice still counts without its letter.
  requestReanalysis(f.db, letter)
  f.fake.replies.push(
    message({ ...reminder('120.00', '100.00'), payment: null }),
  )
  await f.worker.runOnce()
  expect(detail(letter)).toMatchObject({
    status: 'offen',
    payableCents: 2000,
    remainder: { remainderCents: 2000, current: true },
  })
})

it.each([
  // Found by its amount alone.
  ['without', '120.00', '100.00', { invoice_number: null }],
  // Found only by the invoice number copied to the paid payment: neither
  // amount nor principal repeats the invoice.
  ['with', '175.00', '160.00', {}],
] as const)(
  'puts a reminder %s invoice number into the case of a paid invoice whose letter was deleted (#81)',
  async (_label, amount, principal, overrides) => {
    const { f, database, analyse, pay, detail } = setup()
    const bill = await analyse(invoice('100.00'))
    const caseId = f.getDocument(bill)!.caseId
    const paidId = pay(bill)
    const { moveToTrash, purgeLetters } = await import('../src/trash/trash.js')
    const account = f.db.select().from(userAccounts).get()!
    moveToTrash(database, [bill], account.id, new Date('2026-11-22T10:00:00Z'))
    expect(
      await purgeLetters(
        database,
        f.config.archiveDir,
        [bill],
        new Date('2026-11-22T10:00:00Z'),
        Fastify().log,
      ),
    ).toEqual({ count: 1 })

    const letter = await analyse(reminder(amount, principal, overrides))
    expect(f.getDocument(letter)?.caseId).toBe(caseId)
    expect(f.db.select().from(cases).all()).toHaveLength(1)
    expect(detail(letter)).toMatchObject({
      status: 'offen',
      paidInCase: {
        paidCents: 10000,
        payments: [{ paymentId: paidId, documentId: null }],
      },
    })
  },
)
