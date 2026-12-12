import { expectedFor } from './payment-seen-fixture.js'
// How the user's settled payments (issue #6) and the case rules of the
// analysis (issue #3) work together.
import { eq } from 'drizzle-orm'
import { expect, it } from 'vitest'
import { requestReanalysis } from '../src/analysis/index.js'
import { cases, payments, userAccounts } from '../src/db/schema.js'
import {
  listPayments,
  reopenPayments,
  settlePayments,
} from '../src/payments/queries.js'
import { analysisFixture } from './analysis-fixture.js'
import { message } from './fake-anthropic.js'
import { letters } from './letters/letters.js'

// The day the user marks something as settled in these tests.
const markedOn = new Date('2026-11-21T10:00:00.000Z')

// The household's time zone, also for SQLite's "localtime".
process.env.TZ = 'Europe/Berlin'

/** `settledAt` is `when` as the server stores it (UTC). */
function setup(when = markedOn, settledAt = '2026-11-21 10:00:00.000') {
  const f = analysisFixture()
  const account = f.db
    .insert(userAccounts)
    .values({ username: 'muster', passwordHash: 'test', displayName: 'Muster' })
    .returning()
    .get()
  const database = { db: f.db, sqlite: f.sqlite }
  function settle(
    documentId: number,
    status: 'bezahlt' | 'nicht_zu_bezahlen',
    paidAt: string | null,
    note: string | null = null,
  ) {
    const payment = f.getPayment(documentId)!
    expect(
      settlePayments(
        database,
        {
          expected: expectedFor(database.sqlite, [payment.id], when),
          ids: [payment.id],
          status,
          paidAt,
          note,
        },
        account.id,
        when,
      ),
    ).toEqual({ settledAt })
    return payment.id
  }
  const open = () =>
    listPayments(f.sqlite, {}, '2026-11-22').items.map(
      ({ documentId }) => documentId,
    )
  return { f, database, settle, open }
}

it('keeps a paid case closed when an older reminder is scanned afterwards', async () => {
  const { f, settle, open } = setup()
  const invoice = f.seed(letters.rechnung)
  f.fake.replies.push(message(letters.rechnung.expected))
  await f.worker.runOnce()
  // Invoice of 2026-10-01 paid on 2026-11-01; the reminder is dated 2026-10-29.
  settle(invoice.id, 'bezahlt', '2026-11-01')

  const reminder = f.seed(letters.mahnung)
  f.fake.replies.push(message(letters.mahnung.expected))
  await f.worker.runOnce()

  expect(f.getDocument(reminder.id)?.caseId).toBe(
    f.getDocument(invoice.id)?.caseId,
  )
  expect(f.getPayment(invoice.id)).toMatchObject({
    status: 'bezahlt',
    paidAt: '2026-11-01',
  })
  expect(f.getPayment(reminder.id)).toMatchObject({ status: 'ersetzt' })
  expect(open()).toEqual([])
  expect(f.db.select().from(cases).all()).toMatchObject([
    { status: 'erledigt' },
  ])
})

it('reopens a paid case for a reminder dated after the payment, with the earlier payment', async () => {
  const { f, settle, open } = setup()
  const invoice = f.seed(letters.rechnung)
  f.fake.replies.push(message(letters.rechnung.expected))
  await f.worker.runOnce()
  // Paid on 2026-10-20; the reminder of 2026-10-29 is newer.
  const paidId = settle(invoice.id, 'bezahlt', '2026-10-20')

  const reminder = f.seed(letters.mahnung)
  f.fake.replies.push(message(letters.mahnung.expected))
  await f.worker.runOnce()

  expect(f.getPayment(invoice.id)).toMatchObject({ status: 'bezahlt' })
  expect(f.getPayment(reminder.id)).toMatchObject({
    status: 'offen',
    amountCents: 12845,
  })
  expect(open()).toEqual([reminder.id])
  expect(f.db.select().from(cases).all()).toMatchObject([{ status: 'offen' }])
  const [item] = listPayments(f.sqlite, {}, '2026-11-22').items
  expect(item?.reopenedAfter).toMatchObject({
    paymentId: paidId,
    paidAt: '2026-10-20',
  })
})

it('compares with the day it was marked when no payment date was given', async () => {
  const { f, settle, open } = setup()
  const invoice = f.seed(letters.rechnung)
  f.fake.replies.push(message(letters.rechnung.expected))
  await f.worker.runOnce()
  // "Paid before PostFuchs", marked on 2026-11-21.
  settle(invoice.id, 'bezahlt', null)

  // A reminder of 2026-11-15 from the old stack stays closed.
  const old = f.seed(letters.mahnung2)
  f.fake.replies.push(message(letters.mahnung2.expected))
  await f.worker.runOnce()
  expect(f.getPayment(old.id)).toMatchObject({ status: 'ersetzt' })
  expect(open()).toEqual([])

  // A third reminder dated after that day reopens the case.
  const newer = f.seed(letters.mahnung2)
  f.fake.replies.push(
    message({
      ...letters.mahnung2.expected,
      letter_date: '2026-11-25',
      payment: {
        ...letters.mahnung2.expected.payment!,
        amount: '138.45',
        dunning_level: 3,
      },
    }),
  )
  await f.worker.runOnce()
  expect(f.getPayment(newer.id)).toMatchObject({ status: 'offen' })
  expect(open()).toEqual([newer.id])
})

it('never reopens a paid case for a newer copy of the paid letter', async () => {
  const { f, settle, open } = setup()
  const invoice = f.seed(letters.rechnung)
  f.fake.replies.push(message(letters.rechnung.expected))
  await f.worker.runOnce()
  settle(invoice.id, 'bezahlt', '2026-10-10')

  const copy = f.seed(letters.rechnung)
  f.fake.replies.push(
    message({ ...letters.rechnung.expected, letter_date: '2026-11-10' }),
  )
  await f.worker.runOnce()

  expect(f.getPayment(copy.id)).toMatchObject({ status: 'ersetzt' })
  expect(open()).toEqual([])
})

it('reopens a case closed as "nothing to pay" for a newer reminder of a higher level', async () => {
  const { f, settle, open } = setup()
  const reminder = f.seed(letters.mahnung)
  f.fake.replies.push(message(letters.mahnung.expected))
  await f.worker.runOnce()
  settle(reminder.id, 'nicht_zu_bezahlen', null, 'Lastschrift')

  // Dated 2026-11-15, before the day it was marked: stays closed.
  const second = f.seed(letters.mahnung2)
  f.fake.replies.push(message(letters.mahnung2.expected))
  await f.worker.runOnce()
  expect(open()).toEqual([])

  requestReanalysis(f.db, second.id)
  f.fake.replies.push(
    message({ ...letters.mahnung2.expected, letter_date: '2026-11-24' }),
  )
  await f.worker.runOnce()
  expect(f.getPayment(second.id)).toMatchObject({ status: 'offen' })
  expect(f.getPayment(reminder.id)).toMatchObject({
    status: 'nicht_zu_bezahlen',
    note: 'Lastschrift',
  })
  expect(open()).toEqual([second.id])
})

it('keeps status, date and note of a settled payment through a re-analysis', async () => {
  const { f, settle } = setup()
  const invoice = f.seed(letters.rechnung)
  f.fake.replies.push(message(letters.rechnung.expected))
  await f.worker.runOnce()
  settle(invoice.id, 'bezahlt', '2026-10-12', 'per Überweisung')

  requestReanalysis(f.db, invoice.id)
  f.fake.replies.push(
    message({
      ...letters.rechnung.expected,
      payment: { ...letters.rechnung.expected.payment!, amount: '999.99' },
    }),
  )
  await f.worker.runOnce()

  expect(f.getPayment(invoice.id)).toMatchObject({
    status: 'bezahlt',
    paidAt: '2026-10-12',
    note: 'per Überweisung',
    amountCents: 12345,
  })
  expect(f.getPayment(invoice.id)?.paidByAccountId).not.toBeNull()
})

it('undoes a payment so the newest letter of the case is the open one again', async () => {
  const { f, database, settle, open } = setup()
  const invoice = f.seed(letters.rechnung)
  const reminder = f.seed(letters.mahnung)
  f.fake.replies.push(
    message(letters.rechnung.expected),
    message(letters.mahnung.expected),
  )
  await f.worker.runOnce()
  const paidId = settle(reminder.id, 'bezahlt', '2026-11-05')
  expect(open()).toEqual([])

  // setup() settles at markedOn: 2026-11-21 10:00 UTC.
  expect(reopenPayments(database, [paidId], '2026-11-21 10:00:00.000')).toEqual(
    {
      superseded: [],
    },
  )
  expect(open()).toEqual([reminder.id])
  expect(f.getPayment(invoice.id)).toMatchObject({ status: 'ersetzt' })
  expect(
    f.db.select().from(payments).where(eq(payments.id, paidId)).get(),
  ).toMatchObject({ paidAt: null, note: null, settledAt: null })
  expect(f.db.select().from(cases).all()).toMatchObject([{ status: 'offen' }])
})

it('keeps a paid case closed for a reminder dated on the day of the payment', async () => {
  const { f, settle, open } = setup()
  const invoice = f.seed(letters.rechnung)
  f.fake.replies.push(message(letters.rechnung.expected))
  await f.worker.runOnce()
  // Reminder and payment crossed in the mail: both 2026-10-29.
  settle(invoice.id, 'bezahlt', '2026-10-29')

  const reminder = f.seed(letters.mahnung)
  f.fake.replies.push(message(letters.mahnung.expected))
  await f.worker.runOnce()
  expect(f.getPayment(reminder.id)).toMatchObject({ status: 'ersetzt' })
  expect(open()).toEqual([])
})

it('takes the local day it was marked, not the day in UTC', async () => {
  // 2026-11-21 23:30 UTC is already 2026-11-22 00:30 in Germany.
  const { f, settle, open } = setup(
    new Date('2026-11-21T23:30:00.000Z'),
    '2026-11-21 23:30:00.000',
  )
  const invoice = f.seed(letters.rechnung)
  f.fake.replies.push(message(letters.rechnung.expected))
  await f.worker.runOnce()
  settle(invoice.id, 'bezahlt', null)

  const reminder = f.seed(letters.mahnung2)
  f.fake.replies.push(
    message({ ...letters.mahnung2.expected, letter_date: '2026-11-22' }),
  )
  await f.worker.runOnce()
  expect(f.getPayment(reminder.id)).toMatchObject({ status: 'ersetzt' })
  expect(open()).toEqual([])
})

it('shows the arrival day the analysis put in for an unreadable letter date as such', async () => {
  const { f } = setup()
  const undated = f.seed(letters.rechnung)
  f.fake.replies.push(
    message({ ...letters.rechnung.expected, letter_date: null }),
  )
  await f.worker.runOnce()
  const unsure = f.seed(letters.mahnung)
  f.fake.replies.push(
    message({
      ...letters.mahnung.expected,
      invoice_number: 'RE-2026-4711',
      tasks: [],
      uncertain_fields: ['letter_date'],
    }),
  )
  await f.worker.runOnce()

  const items = listPayments(f.sqlite, {}, '2026-11-22').items
  // Arrived 2026-11-21 09:00 UTC; the reminder is dated 2026-10-29.
  expect(
    items
      .map(({ documentId, letterDate, letterDateState }) => ({
        documentId,
        letterDate,
        letterDateState,
      }))
      .sort((a, b) => (a.documentId ?? 0) - (b.documentId ?? 0)),
  ).toEqual([
    {
      documentId: undated.id,
      letterDate: '2026-11-21',
      letterDateState: 'eingang',
    },
    {
      documentId: unsure.id,
      letterDate: '2026-10-29',
      letterDateState: 'unsicher',
    },
  ])
})
