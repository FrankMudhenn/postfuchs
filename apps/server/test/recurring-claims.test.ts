import { expectedFor } from './payment-seen-fixture.js'
import { eq } from 'drizzle-orm'
import { expect, it } from 'vitest'
import {
  applyPlannedChanges,
  findMixedCases,
  findWronglySuperseded,
  plannedChanges,
  refreshCases,
} from '../src/analysis/copy-check.js'
import type { Extraction } from '../src/analysis/extraction-schema.js'
import { requestReanalysis } from '../src/analysis/index.js'
import { documents, payments, userAccounts } from '../src/db/schema.js'
import {
  getPayment,
  listPayments,
  settlePayments,
} from '../src/payments/queries.js'
import { analysisFixture } from './analysis-fixture.js'
import { message } from './fake-anthropic.js'
import { letters } from './letters/letters.js'

process.env.TZ = 'Europe/Berlin'

const today = '2026-11-22'
const markedOn = new Date('2026-11-21T10:00:00.000Z')
const notice = letters.bescheid.expected
const previousNotice = {
  ...notice,
  letter_date: '2025-09-20',
  payment: { ...notice.payment, due_date: '2025-10-23' },
}

function setup() {
  const f = analysisFixture()
  const account = f.db
    .insert(userAccounts)
    .values({ username: 'muster', passwordHash: 'test', displayName: 'Muster' })
    .returning()
    .get()
  const database = { db: f.db, sqlite: f.sqlite }

  async function analyse(
    extraction: Extraction,
    overrides?: Parameters<typeof f.seed>[1],
  ) {
    const document = f.seed(letters.bescheid, overrides)
    f.fake.replies.push(message(extraction))
    await f.worker.runOnce()
    return document.id
  }

  function pay(documentId: number, paidAt: string) {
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

  function caseOf(documentId: number) {
    const caseId = f.getDocument(documentId)?.caseId
    if (typeof caseId !== 'number')
      throw new Error(`Document ${documentId} has no case`)
    return caseId
  }

  const detail = (documentId: number) =>
    getPayment(f.sqlite, f.getPayment(documentId)!.id, today)!
  const list = () => listPayments(f.sqlite, {}, today)
  return { f, analyse, pay, caseOf, detail, list, account, database }
}

async function seedMixedCase({
  f,
  analyse,
  pay,
  caseOf,
}: ReturnType<typeof setup>) {
  const previous = await analyse(previousNotice)
  pay(previous, '2025-10-01')
  const current = await analyse(notice)
  const caseId = caseOf(previous)
  const paymentId = f.getPayment(current)!.id

  // Recreate a case written by the old analysis rules.
  f.db
    .update(payments)
    .set({ caseId, status: 'ersetzt' })
    .where(eq(payments.id, paymentId))
    .run()
  f.db.update(documents).set({ caseId }).where(eq(documents.id, current)).run()

  return {
    documentId: current,
    previousDocumentId: previous,
    caseId,
    paymentId,
  }
}

it('opens a new yearly notice with a different invoice number at the same amount', async () => {
  const { analyse, pay, caseOf, detail, list } = setup()
  const previous = await analyse({
    ...previousNotice,
    invoice_number: 'B-2025',
  })
  pay(previous, '2025-10-01')
  const current = await analyse({ ...notice, invoice_number: 'B-2026' })

  expect(caseOf(current)).not.toBe(caseOf(previous))
  expect(detail(current)).toMatchObject({
    status: 'offen',
    payableCents: 25000,
  })
  expect(list().items.map(({ documentId }) => documentId)).toEqual([current])
})

it('supersedes a second delivery with the same date, invoice number and amount', async () => {
  const { analyse, pay, caseOf, detail, list } = setup()
  const numberedNotice = { ...notice, invoice_number: 'B-2026' }
  const original = await analyse(numberedNotice)
  pay(original, '2026-10-01')
  const copy = await analyse(numberedNotice)

  expect(caseOf(copy)).toBe(caseOf(original))
  expect(detail(copy)).toMatchObject({ status: 'ersetzt' })
  expect(list().items).toEqual([])
})

it('opens an unnumbered yearly notice and names the previous payment as a possible duplicate', async () => {
  const { analyse, pay, caseOf, detail } = setup()
  const previous = await analyse(previousNotice)
  const paidId = pay(previous, '2025-10-01')
  const current = await analyse(notice)

  expect(caseOf(current)).not.toBe(caseOf(previous))
  const payment = detail(current)
  expect(payment.status).toBe('offen')
  expect(payment.duplicates.map(({ paymentId }) => paymentId)).toEqual([paidId])
})

it('assigns a reminder to the second year without carrying over the first year payment', async () => {
  const { analyse, pay, caseOf, detail } = setup()
  const previous = await analyse(previousNotice)
  pay(previous, '2025-10-01')
  const current = await analyse(notice)
  const currentCase = caseOf(current)
  expect(currentCase).not.toBe(caseOf(previous))
  expect(detail(current).status).toBe('offen')

  const reminder = await analyse({
    ...notice,
    document_type: 'mahnung',
    letter_date: '2026-11-05',
    payment: {
      ...notice.payment,
      amount: '255.00',
      principal_amount: '250.00',
      dunning_level: 1,
    },
  })

  expect(caseOf(reminder)).toBe(currentCase)
  expect(detail(current).status).toBe('ersetzt')
  expect(detail(reminder)).toMatchObject({
    status: 'offen',
    paidInCase: null,
    payableCents: 25500,
  })
})

it('keeps both yearly claims open when the previous year is unpaid', async () => {
  const { analyse, caseOf, detail, list } = setup()
  const previous = await analyse(previousNotice)
  const current = await analyse(notice)

  expect(caseOf(current)).not.toBe(caseOf(previous))
  expect(detail(previous).status).toBe('offen')
  expect(detail(current).status).toBe('offen')
  const open = list()
  expect(open.items.map(({ documentId }) => documentId)).toEqual([
    previous,
    current,
  ])
  expect(open.summary.totals).toEqual([{ currency: 'EUR', amountCents: 50000 }])
})

it('supersedes an unnumbered copy dated after payment when the due date matches', async () => {
  const { analyse, pay, caseOf, detail } = setup()
  const original = await analyse(notice)
  pay(original, '2026-09-23')
  const copy = await analyse({ ...notice, letter_date: '2026-09-25' })

  expect(caseOf(copy)).toBe(caseOf(original))
  expect(detail(copy).status).toBe('ersetzt')
})

it('reports a wrongly superseded notice without changing it and opens it on refresh', async () => {
  const fixture = setup()
  const { f } = fixture
  const { documentId, caseId, paymentId } = await seedMixedCase(fixture)

  expect(findWronglySuperseded(f.db)).toEqual([
    {
      paymentId,
      documentId,
      caseId,
      letterDate: '2026-09-20',
      amountCents: 25000,
      currency: 'EUR',
    },
  ])
  expect(f.getPayment(documentId)?.status).toBe('ersetzt')

  refreshCases(f.db, [caseId])
  expect(f.getPayment(documentId)?.status).toBe('offen')
})

it('moves a wrongly superseded notice to its own open case on reanalysis', async () => {
  const fixture = setup()
  const { f, caseOf } = fixture
  const { documentId, caseId } = await seedMixedCase(fixture)

  expect(requestReanalysis(f.db, documentId)).toBe(true)
  f.fake.replies.push(message(notice))
  await f.worker.runOnce()

  const newCase = caseOf(documentId)
  expect(newCase).not.toBe(caseId)
  expect(f.getPayment(documentId)).toMatchObject({
    caseId: newCase,
    status: 'offen',
  })
})

it('shows before applying exactly what changes, never a payment the user settled', async () => {
  const fixture = setup()
  const { f } = fixture
  const { documentId, caseId, paymentId } = await seedMixedCase(fixture)

  // The paid notice of the year before shares the case and stays as it is.
  expect(plannedChanges(f.db, [caseId])).toEqual([
    {
      paymentId,
      documentId,
      caseId,
      letterDate: '2026-09-20',
      amountCents: 25000,
      currency: 'EUR',
      from: 'ersetzt',
      to: 'offen',
    },
  ])
  expect(f.getPayment(documentId)?.status).toBe('ersetzt')
  expect(
    f.db.select({ status: payments.status }).from(payments).all(),
  ).toContainEqual({ status: 'bezahlt' })
})

const yearlyReminder = {
  ...notice,
  document_type: 'mahnung',
  letter_date: '2026-11-05',
  payment: {
    ...notice.payment,
    amount: '255.00',
    principal_amount: '250.00',
    dunning_level: 1,
  },
} satisfies Extraction

it('A: keeps an amended notice and the original open with links to each other', async () => {
  const { f, analyse, caseOf, detail } = setup()
  const original = await analyse(notice)
  const amended = await analyse({
    ...notice,
    letter_date: '2026-10-15',
    payment: { ...notice.payment, amount: '280.00', due_date: '2026-11-16' },
  })

  expect(caseOf(amended)).not.toBe(caseOf(original))
  const originalPayment = detail(original)
  const amendedPayment = detail(amended)
  expect(originalPayment.status).toBe('offen')
  expect(amendedPayment.status).toBe('offen')
  expect(amendedPayment.sameFileOpen).toEqual([
    {
      paymentId: f.getPayment(original)!.id,
      documentId: original,
      amountCents: 25000,
      currency: 'EUR',
      letterDate: '2026-09-20',
    },
  ])
  expect(originalPayment.sameFileOpen).toEqual([
    {
      paymentId: f.getPayment(amended)!.id,
      documentId: amended,
      amountCents: 28000,
      currency: 'EUR',
      letterDate: '2026-10-15',
    },
  ])
})

it('B: opens a yearly notice with a reused invoice number', async () => {
  const { analyse, pay, detail } = setup()
  const previous = await analyse({ ...previousNotice, invoice_number: 'KZ-1' })
  pay(previous, '2025-10-01')
  const current = await analyse({ ...notice, invoice_number: 'KZ-1' })

  expect(detail(current).status).toBe('offen')
})

it('C: treats an invoice with a dunning level as a reminder', async () => {
  const { f, analyse, caseOf, detail } = setup()
  const current = await analyse(notice)
  const reminder = await analyse({
    ...yearlyReminder,
    document_type: 'rechnung',
  })

  expect(caseOf(reminder)).toBe(caseOf(current))
  expect(detail(current).status).toBe('ersetzt')
  expect(detail(reminder).status).toBe('offen')
  // Not a case with two claims of its own either.
  expect(findMixedCases(f.db)).toEqual([])
})

it('D: keeps the early reminder in the previous case when the current notice arrives', async () => {
  const { f, analyse, pay, caseOf, detail } = setup()
  const previous = await analyse(previousNotice)
  pay(previous, '2025-10-01')
  const reminder = await analyse(yearlyReminder)

  expect(caseOf(reminder)).toBe(caseOf(previous))
  expect(detail(reminder)).toMatchObject({
    status: 'offen',
    paidInCase: { paidCents: 25000, suggestedRemainderCents: null },
  })

  const current = await analyse(notice)

  expect(caseOf(current)).not.toBe(caseOf(previous))
  const currentPayment = detail(current)
  const reminderPayment = detail(reminder)
  expect(currentPayment.status).toBe('offen')
  expect(currentPayment.sameFileOpen).toEqual([
    {
      paymentId: f.getPayment(reminder)!.id,
      documentId: reminder,
      amountCents: 25500,
      currency: 'EUR',
      letterDate: '2026-11-05',
    },
  ])
  expect(reminderPayment.sameFileOpen).toEqual([
    {
      paymentId: f.getPayment(current)!.id,
      documentId: current,
      amountCents: 25000,
      currency: 'EUR',
      letterDate: '2026-09-20',
    },
  ])
})

it('E: assigns an older reminder scanned later to the previous year', async () => {
  const { analyse, pay, caseOf, detail } = setup()
  const previous = await analyse(previousNotice)
  pay(previous, '2025-10-01')
  const current = await analyse(notice)
  const currentReminder = await analyse(yearlyReminder)
  expect(caseOf(currentReminder)).toBe(caseOf(current))

  const previousReminder = await analyse({
    ...yearlyReminder,
    letter_date: '2025-11-05',
  })

  expect(caseOf(previousReminder)).toBe(caseOf(previous))
  expect(caseOf(previousReminder)).not.toBe(caseOf(current))
  expect(detail(previousReminder).status).toBe('offen')
})

it('F: keeps a fee-only reminder that fits no year apart, so the open notice never disappears', async () => {
  const { f, analyse, pay, caseOf, detail } = setup()
  const previous = await analyse(previousNotice)
  pay(previous, '2025-10-01')
  const current = await analyse(notice)
  // 5 € without principal: nothing tells which year it is about. Joining
  // the open year would supersede its 250 € notice; in doubt it stays open.
  const feeReminder = await analyse({
    ...yearlyReminder,
    payment: {
      ...yearlyReminder.payment,
      amount: '5.00',
      principal_amount: null,
    },
  })
  expect(caseOf(feeReminder)).not.toBe(caseOf(current))
  expect(caseOf(feeReminder)).not.toBe(caseOf(previous))
  expect(f.getDocument(feeReminder)?.uncertainFields).toContain('case')
  expect(detail(current).status).toBe('offen')

  const nextReminder = await analyse({
    ...yearlyReminder,
    letter_date: '2026-11-20',
    payment: { ...yearlyReminder.payment, amount: '260.00', dunning_level: 2 },
  })
  expect(caseOf(nextReminder)).toBe(caseOf(current))
})

it('F2: finds the open year by its original notice when a fee-only reminder superseded it', async () => {
  const { analyse, pay, caseOf, detail } = setup()
  const previous = await analyse(previousNotice)
  pay(previous, '2025-10-01')
  const current = await analyse({ ...notice, invoice_number: 'B-2026' })
  // Naming the invoice number, the fee reminder joins the 2026 case.
  const feeReminder = await analyse({
    ...yearlyReminder,
    invoice_number: 'B-2026',
    payment: {
      ...yearlyReminder.payment,
      amount: '5.00',
      principal_amount: null,
    },
  })
  expect(caseOf(feeReminder)).toBe(caseOf(current))
  expect(detail(current).status).toBe('ersetzt')

  const nextReminder = await analyse({
    ...yearlyReminder,
    letter_date: '2026-11-20',
    payment: { ...yearlyReminder.payment, amount: '260.00', dunning_level: 2 },
  })
  expect(caseOf(nextReminder)).toBe(caseOf(current))
  expect(caseOf(nextReminder)).not.toBe(caseOf(previous))
})

it('G: gives a notice its own case when the reminder-only case does not fit', async () => {
  const { analyse, caseOf } = setup()
  const reminder = await analyse({
    ...yearlyReminder,
    letter_date: '2025-11-05',
  })
  const current = await analyse({
    ...notice,
    payment: { ...notice.payment, amount: '300.00' },
  })

  expect(caseOf(current)).not.toBe(caseOf(reminder))
})

it('H: keeps an invoice out of another claim matched only by amount', async () => {
  const { analyse, pay, caseOf, detail } = setup()
  const previous = await analyse({
    ...previousNotice,
    document_type: 'rechnung',
  })
  pay(previous, '2025-10-01')
  const reminder = await analyse({
    ...yearlyReminder,
    letter_date: '2026-10-05',
  })
  expect(caseOf(reminder)).toBe(caseOf(previous))

  const current = await analyse({
    ...notice,
    document_type: 'rechnung',
    letter_date: '2026-10-01',
  })

  expect(caseOf(current)).not.toBe(caseOf(previous))
  expect(detail(current).status).toBe('offen')
})

it('I: supersedes a copy of a legacy notice with the same due date', async () => {
  const { analyse, caseOf, detail, list } = setup()
  const legacyNotice = {
    ...notice,
    letter_date: '2024-09-20',
    payment: { ...notice.payment, due_date: '2024-10-23' },
  }
  const original = await analyse(legacyNotice, { legacy: true })
  const copy = await analyse({ ...legacyNotice, letter_date: '2024-09-25' })

  expect(caseOf(copy)).toBe(caseOf(original))
  expect(detail(copy).status).toBe('ersetzt')
  expect(detail(original).status).toBe('altbestand')
  expect(list().items).toEqual([])
})

it('J: shows the previous notice marked as nothing to pay as a possible duplicate', async () => {
  const { f, analyse, detail, account, database } = setup()
  const previous = await analyse(previousNotice)
  const previousPaymentId = f.getPayment(previous)!.id
  expect(
    settlePayments(
      database,
      {
        expected: expectedFor(database.sqlite, [previousPaymentId], markedOn),
        ids: [previousPaymentId],
        status: 'nicht_zu_bezahlen',
        paidAt: null,
        note: null,
      },
      account.id,
      markedOn,
    ),
  ).toEqual({ settledAt: '2026-11-21 10:00:00.000' })
  const current = await analyse(notice)

  const payment = detail(current)
  expect(payment.status).toBe('offen')
  expect(payment.duplicates).toEqual([
    {
      paymentId: previousPaymentId,
      documentId: previous,
      status: 'nicht_zu_bezahlen',
      amountCents: 25000,
      currency: 'EUR',
      paidAt: null,
      settledAt: '2026-11-21 10:00:00.000',
      paidCents: 25000,
    },
  ])
})

it('K: reports a mixed case and applies only the recomputation previously shown', async () => {
  const fixture = setup()
  const { f, detail } = fixture
  const { documentId, previousDocumentId, caseId } =
    await seedMixedCase(fixture)

  expect(findMixedCases(f.db)).toEqual([
    {
      caseId,
      byHand: false,
      letters: [
        { documentId: previousDocumentId, letterDate: '2025-09-20' },
        { documentId, letterDate: '2026-09-20' },
      ],
    },
  ])
  expect(applyPlannedChanges(f.db, [caseId], [])).toBe('changed')
  expect(detail(documentId).status).toBe('ersetzt')

  const changes = plannedChanges(f.db, [caseId])
  expect(detail(documentId).status).toBe('ersetzt')
  expect(applyPlannedChanges(f.db, [caseId], changes)).toBe('ok')
  expect(detail(documentId).status).toBe('offen')
})

it('L: keeps both unpaid notices open when the yearly invoice number is reused', async () => {
  const { analyse, caseOf, detail, list } = setup()
  const previous = await analyse({ ...previousNotice, invoice_number: 'KZ-1' })
  const current = await analyse({ ...notice, invoice_number: 'KZ-1' })

  expect(caseOf(current)).not.toBe(caseOf(previous))
  expect(detail(previous).status).toBe('offen')
  expect(detail(current).status).toBe('offen')

  const open = list()
  expect(open.items.map(({ documentId }) => documentId)).toEqual([
    previous,
    current,
  ])
  expect(open.summary.totals).toEqual([{ currency: 'EUR', amountCents: 50000 }])
})

it('L2: keeps the new notice open when the older notice with the same invoice number is paid later', async () => {
  const { analyse, pay, detail } = setup()
  const previous = await analyse({ ...previousNotice, invoice_number: 'KZ-1' })
  const current = await analyse({ ...notice, invoice_number: 'KZ-1' })

  pay(previous, '2026-09-25')

  expect(detail(current).status).toBe('offen')
})

it('M: separates a claim from a reminder-only case with a reminder older than the claim', async () => {
  const { analyse, caseOf, detail } = setup()
  const olderReminder = await analyse({
    ...yearlyReminder,
    letter_date: '2025-11-05',
  })
  const newerReminder = await analyse({
    ...yearlyReminder,
    payment: { ...yearlyReminder.payment, dunning_level: 2 },
  })
  expect(caseOf(newerReminder)).toBe(caseOf(olderReminder))

  const invoice = await analyse({
    ...notice,
    document_type: 'rechnung',
    letter_date: '2026-09-01',
    invoice_number: null,
  })

  expect(caseOf(invoice)).not.toBe(caseOf(olderReminder))
  expect(detail(invoice).status).toBe('offen')
})

it('N: keeps a reminder out of the only matching case when the claim is younger', async () => {
  const { analyse, caseOf, detail } = setup()
  const current = await analyse(notice)
  const earlierReminder = await analyse({
    ...yearlyReminder,
    letter_date: '2025-11-05',
  })

  expect(caseOf(earlierReminder)).not.toBe(caseOf(current))
  expect(detail(current).status).toBe('offen')
})

it('O: assigns a letter read as an invoice with a dunning level to the open year', async () => {
  const { analyse, pay, caseOf, detail } = setup()
  const previous = await analyse(previousNotice)
  pay(previous, '2025-10-01')
  const current = await analyse(notice)

  const reminder = await analyse({
    ...yearlyReminder,
    document_type: 'rechnung',
  })

  expect(caseOf(reminder)).toBe(caseOf(current))
  expect(detail(current).status).toBe('ersetzt')
})

it('P: reopens the notice when reanalysis reads only the reminder fee', async () => {
  const { f, analyse, pay, caseOf, detail } = setup()
  const previous = await analyse(previousNotice)
  pay(previous, '2025-10-01')
  const current = await analyse(notice)
  const reminder = await analyse(yearlyReminder)
  expect(caseOf(reminder)).toBe(caseOf(current))
  expect(detail(current).status).toBe('ersetzt')

  expect(requestReanalysis(f.db, reminder)).toBe(true)
  f.fake.replies.push(
    message({
      ...yearlyReminder,
      payment: {
        ...yearlyReminder.payment,
        amount: '5.00',
        principal_amount: null,
      },
    }),
  )
  await f.worker.runOnce()

  expect(caseOf(reminder)).not.toBe(caseOf(current))
  expect(detail(current).status).toBe('offen')
  expect(detail(reminder).caseUncertain).toBe(true)
})

it('R: exposes case uncertainty only for the fee reminder in payment details', async () => {
  const { analyse, pay, detail } = setup()
  const previous = await analyse(previousNotice)
  pay(previous, '2025-10-01')
  const current = await analyse(notice)
  const feeReminder = await analyse({
    ...yearlyReminder,
    payment: {
      ...yearlyReminder.payment,
      amount: '5.00',
      principal_amount: null,
    },
  })

  expect(detail(feeReminder).caseUncertain).toBe(true)
  expect(detail(current).caseUncertain).toBe(false)
})

it('S: links open notices with the same file number and different invoice numbers', async () => {
  const { f, analyse, detail } = setup()
  const original = await analyse({ ...notice, invoice_number: 'A-1' })
  const amended = await analyse({
    ...notice,
    invoice_number: 'A-2',
    letter_date: '2026-10-15',
    payment: { ...notice.payment, amount: '280.00', due_date: '2026-11-16' },
  })

  expect(detail(original)).toMatchObject({
    status: 'offen',
    sameFileOpen: [
      {
        paymentId: f.getPayment(amended)!.id,
        documentId: amended,
        amountCents: 28000,
        currency: 'EUR',
        letterDate: '2026-10-15',
      },
    ],
  })
  expect(detail(amended)).toMatchObject({
    status: 'offen',
    sameFileOpen: [
      {
        paymentId: f.getPayment(original)!.id,
        documentId: original,
        amountCents: 25000,
        currency: 'EUR',
        letterDate: '2026-09-20',
      },
    ],
  })
})

it('V: shows a previous notice marked as nothing to pay when its invoice number is reused', async () => {
  const { f, analyse, detail, account, database } = setup()
  const previous = await analyse({ ...previousNotice, invoice_number: 'KZ-1' })
  const previousPaymentId = f.getPayment(previous)!.id
  expect(
    settlePayments(
      database,
      {
        expected: expectedFor(database.sqlite, [previousPaymentId], markedOn),
        ids: [previousPaymentId],
        status: 'nicht_zu_bezahlen',
        paidAt: null,
        note: null,
      },
      account.id,
      markedOn,
    ),
  ).toEqual({ settledAt: '2026-11-21 10:00:00.000' })
  const current = await analyse({ ...notice, invoice_number: 'KZ-1' })

  expect(detail(current).duplicates).toEqual([
    {
      paymentId: previousPaymentId,
      documentId: previous,
      status: 'nicht_zu_bezahlen',
      amountCents: 25000,
      paidCents: 25000,
      currency: 'EUR',
      paidAt: null,
      settledAt: '2026-11-21 10:00:00.000',
    },
  ])
})

// More cases (#75): an invoice and its reminder without a principal
// stay together; reused invoice numbers; cases split only by hand.
const invoice50 = {
  ...notice,
  document_type: 'rechnung',
  letter_date: '2026-10-01',
  payment: { ...notice.payment, amount: '50.00', due_date: '2026-10-15' },
} satisfies Extraction
const reminder55 = {
  ...yearlyReminder,
  letter_date: '2026-10-20',
  payment: {
    ...yearlyReminder.payment,
    amount: '55.00',
    principal_amount: null,
  },
} satisfies Extraction

it('X1: joins an invoice to its reminder without principal scanned before it', async () => {
  const { analyse, caseOf, detail, list } = setup()
  const reminder = await analyse(reminder55)
  const bill = await analyse(invoice50)

  expect(caseOf(bill)).toBe(caseOf(reminder))
  expect(detail(bill).status).toBe('ersetzt')
  expect(list().items.map(({ documentId }) => documentId)).toEqual([reminder])
})

it('X2: keeps an invoice in its case on re-analysis next to its reminder without principal', async () => {
  const { f, analyse, caseOf, list } = setup()
  const bill = await analyse(invoice50)
  const reminder = await analyse(reminder55)
  expect(caseOf(reminder)).toBe(caseOf(bill))

  expect(requestReanalysis(f.db, bill)).toBe(true)
  f.fake.replies.push(message(invoice50))
  await f.worker.runOnce()
  expect(caseOf(bill)).toBe(caseOf(reminder))
  expect(list().summary.totals).toEqual([
    { currency: 'EUR', amountCents: 5500 },
  ])
})

it('X3: tells copies apart under an invoice number reused over several years', async () => {
  const { f, analyse, caseOf, detail } = setup()
  const year2024 = await analyse({
    ...notice,
    invoice_number: 'KZ-1',
    letter_date: '2024-09-20',
    payment: { ...notice.payment, due_date: '2024-10-23' },
  })
  const year2025 = await analyse({
    ...previousNotice,
    invoice_number: 'KZ-1',
  })
  expect(caseOf(year2025)).not.toBe(caseOf(year2024))

  // A second delivery of the 2025 notice: the same date and due date.
  const copy = await analyse({ ...previousNotice, invoice_number: 'KZ-1' })
  expect(caseOf(copy)).toBe(caseOf(year2025))
  expect(f.getDocument(copy)?.uncertainFields).not.toContain('case')

  // The 2026 notice: a claim of its own, not an unsure case.
  const year2026 = await analyse({ ...notice, invoice_number: 'KZ-1' })
  expect(caseOf(year2026)).not.toBe(caseOf(year2025))
  expect(caseOf(year2026)).not.toBe(caseOf(year2024))
  expect(f.getDocument(year2026)?.uncertainFields).not.toContain('case')
  expect(detail(year2026).status).toBe('offen')
})

it('X4: reports a mixed case the user assigned by hand as one to split by hand', async () => {
  const fixture = setup()
  const { f } = fixture
  const { documentId, caseId } = await seedMixedCase(fixture)
  f.db
    .update(documents)
    .set({ userFields: ['case'] })
    .where(eq(documents.id, documentId))
    .run()

  expect(findMixedCases(f.db)).toMatchObject([{ caseId, byHand: true }])
})

it('X2b: keeps an invoice in its case on re-analysis when its reminder names another principal', async () => {
  const { f, analyse, caseOf, list } = setup()
  const bill = await analyse(invoice50)
  // After a part payment: 45 € with principal 40 €.
  const reminder = await analyse({
    ...reminder55,
    payment: {
      ...reminder55.payment,
      amount: '45.00',
      principal_amount: '40.00',
    },
  })
  expect(caseOf(reminder)).toBe(caseOf(bill))

  expect(requestReanalysis(f.db, bill)).toBe(true)
  f.fake.replies.push(message(invoice50))
  await f.worker.runOnce()
  expect(caseOf(bill)).toBe(caseOf(reminder))
  expect(list().summary.totals).toEqual([
    { currency: 'EUR', amountCents: 4500 },
  ])
})

// Copies, fees and uncertain due dates.

it('Y1: takes no uncertain due date as proof of a copy', async () => {
  const { f, analyse, pay, caseOf, detail } = setup()
  const previous = await analyse(previousNotice)
  pay(previous, '2025-10-01')
  // The 2026 notice with a due date computed (and marked uncertain) that
  // happens to equal last year's.
  const current = await analyse({
    ...notice,
    payment: { ...notice.payment, due_date: '2025-10-23' },
    tasks: [],
    uncertain_fields: ['payment.due_date'],
  })

  expect(caseOf(current)).not.toBe(caseOf(previous))
  expect(detail(current).status).toBe('offen')
  expect(f.getPayment(current)?.status).toBe('offen')
})

it('Y2: keeps a fee-only reminder by file number apart from the open claim', async () => {
  const { f, analyse, caseOf, detail } = setup()
  const current = await analyse(notice)
  const fee = await analyse({
    ...yearlyReminder,
    payment: {
      ...yearlyReminder.payment,
      amount: '5.00',
      principal_amount: null,
    },
  })

  expect(caseOf(fee)).not.toBe(caseOf(current))
  expect(f.getDocument(fee)?.uncertainFields).toContain('case')
  expect(detail(current).status).toBe('offen')
})

it('Y3: moves a reminder out when its re-analysis reads only a fee', async () => {
  const { f, analyse, caseOf, detail } = setup()
  const current = await analyse(notice)
  const reminder = await analyse(yearlyReminder)
  expect(caseOf(reminder)).toBe(caseOf(current))
  expect(detail(current).status).toBe('ersetzt')

  expect(requestReanalysis(f.db, reminder)).toBe(true)
  f.fake.replies.push(
    message({
      ...yearlyReminder,
      payment: {
        ...yearlyReminder.payment,
        amount: '5.00',
        principal_amount: null,
      },
    }),
  )
  await f.worker.runOnce()
  expect(caseOf(reminder)).not.toBe(caseOf(current))
  expect(detail(current).status).toBe('offen')
  expect(detail(reminder).caseUncertain).toBe(true)
})

it('Y4: assigns a reminder by amount under an invoice number reused without file number', async () => {
  const { analyse, pay, caseOf } = setup()
  const previous = await analyse({
    ...previousNotice,
    file_number: null,
    invoice_number: 'KZ-1',
  })
  pay(previous, '2025-10-01')
  const current = await analyse({
    ...notice,
    file_number: null,
    invoice_number: 'KZ-1',
  })
  expect(caseOf(current)).not.toBe(caseOf(previous))

  const reminder = await analyse({
    ...yearlyReminder,
    file_number: null,
    invoice_number: 'KZ-1',
  })
  expect(caseOf(reminder)).toBe(caseOf(current))
})

// Reused invoice numbers, like file numbers.

it('Z1: never lets an older reminder-only case under a reused invoice number absorb a new claim', async () => {
  const { analyse, caseOf, detail } = setup()
  const oldReminder = await analyse({
    ...yearlyReminder,
    file_number: null,
    invoice_number: 'KZ-1',
    letter_date: '2025-11-05',
  })
  const current = await analyse({
    ...notice,
    file_number: null,
    invoice_number: 'KZ-1',
  })

  expect(caseOf(current)).not.toBe(caseOf(oldReminder))
  expect(detail(current).status).toBe('offen')
})

it('Z2: never puts an older reminder into the single younger claim of a reused invoice number', async () => {
  const { analyse, caseOf, detail } = setup()
  const current = await analyse({
    ...notice,
    file_number: null,
    invoice_number: 'KZ-1',
  })
  const oldReminder = await analyse({
    ...yearlyReminder,
    file_number: null,
    invoice_number: 'KZ-1',
    letter_date: '2025-11-05',
  })

  expect(caseOf(oldReminder)).not.toBe(caseOf(current))
  expect(detail(current).status).toBe('offen')
})

// #19 (debt collectors) together with #75: the creditor's cases are
// candidates under the same rules.
const collectorLetter = {
  ...yearlyReminder,
  sender_name: 'Inkasso Muster GmbH',
  sender_kind: 'inkasso_anwalt',
  creditor_name: notice.sender_name,
} satisfies Extraction

it('I1: puts a collector reminder for year 1 into year 1, never into the open year 2', async () => {
  const { analyse, caseOf, detail } = setup()
  const previous = await analyse(previousNotice)
  const current = await analyse(notice)
  expect(caseOf(current)).not.toBe(caseOf(previous))

  // Dated before the 2026 notice: only year 1 can be meant.
  const collection = await analyse({
    ...collectorLetter,
    letter_date: '2026-03-01',
  })
  expect(caseOf(collection)).toBe(caseOf(previous))
  expect(detail(previous).status).toBe('ersetzt')
  expect(detail(current).status).toBe('offen')
  expect(detail(collection).status).toBe('offen')
})

it('I1b: keeps a collector reminder that fits both years apart, both stay open', async () => {
  const { f, analyse, caseOf, detail } = setup()
  const previous = await analyse(previousNotice)
  const current = await analyse(notice)
  const collection = await analyse(collectorLetter)

  expect(caseOf(collection)).not.toBe(caseOf(previous))
  expect(caseOf(collection)).not.toBe(caseOf(current))
  expect(f.getDocument(collection)?.uncertainFields).toContain('case')
  expect(detail(previous).status).toBe('offen')
  expect(detail(current).status).toBe('offen')
})

it('I2: joins the creditor notice scanned after the collector letter that names it', async () => {
  const { analyse, caseOf, detail } = setup()
  const collection = await analyse(collectorLetter)
  const current = await analyse(notice)

  expect(caseOf(current)).toBe(caseOf(collection))
  expect(detail(current).status).toBe('ersetzt')
  expect(detail(collection).status).toBe('offen')
})

it('I2b: never joins a creditor notice to an older collector letter about another year', async () => {
  const { f, analyse, caseOf, detail } = setup()
  const collection = await analyse({
    ...collectorLetter,
    letter_date: '2025-11-05',
  })
  const current = await analyse(notice)

  expect(caseOf(current)).not.toBe(caseOf(collection))
  expect(detail(current).status).toBe('offen')
  // The #19 path ran: the letter names its creditor.
  expect(f.getDocument(collection)?.creditorId).toEqual(expect.any(Number))
})

// Interplay with #19: collector letters are reminders of the
// creditor's claim, also for the hints.
const telekomInvoice = {
  ...notice,
  sender_name: 'Muster Telekom GmbH',
  document_type: 'rechnung',
  file_number: null,
  invoice_number: 'RE-4711',
  letter_date: '2026-10-01',
  payment: { ...notice.payment, amount: '89.90', due_date: '2026-10-15' },
} satisfies Extraction
const telekomCollection = {
  ...telekomInvoice,
  sender_name: 'Inkasso Muster GmbH',
  sender_kind: 'inkasso_anwalt',
  creditor_name: 'Muster Telekom GmbH',
  document_type: 'mahnung',
  letter_date: '2026-11-10',
  payment: {
    ...telekomInvoice.payment,
    amount: '120.40',
    principal_amount: '89.90',
    dunning_level: 3,
  },
} satisfies Extraction

it('I3: treats a collector letter read as an invoice as a reminder of the open invoice', async () => {
  const { analyse, caseOf, detail, list } = setup()
  const bill = await analyse(telekomInvoice)
  const collection = await analyse({
    ...telekomCollection,
    document_type: 'rechnung',
    payment: { ...telekomCollection.payment, dunning_level: 0 },
  })

  expect(caseOf(collection)).toBe(caseOf(bill))
  expect(detail(bill).status).toBe('ersetzt')
  expect(list().items.map(({ documentId }) => documentId)).toEqual([collection])
})

it('I4: links a collector reminder kept apart with the creditor notices it may concern', async () => {
  const { f, analyse, detail } = setup()
  const previous = await analyse(previousNotice)
  const current = await analyse(notice)
  const collection = await analyse(collectorLetter)
  const idOf = (documentId: number) => f.getPayment(documentId)!.id

  expect(
    detail(collection)
      .sameFileOpen.map(({ paymentId }) => paymentId)
      .sort((a, b) => a - b),
  ).toEqual([idOf(previous), idOf(current)].sort((a, b) => a - b))
  expect(
    detail(current).sameFileOpen.map(({ paymentId }) => paymentId),
  ).toContain(idOf(collection))
})

it('I5: joins the creditor invoice to a collector letter whose principal includes the creditor fees', async () => {
  const { analyse, caseOf, detail } = setup()
  const collection = await analyse({
    ...telekomCollection,
    payment: {
      ...telekomCollection.payment,
      amount: '130.40',
      principal_amount: '94.90',
    },
  })
  const bill = await analyse(telekomInvoice)

  expect(caseOf(bill)).toBe(caseOf(collection))
  expect(detail(bill).status).toBe('ersetzt')
  expect(detail(collection).status).toBe('offen')
})
