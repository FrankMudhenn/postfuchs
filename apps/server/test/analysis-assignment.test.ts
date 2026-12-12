import { eq } from 'drizzle-orm'
import { expect, it } from 'vitest'
import { requestReanalysis } from '../src/analysis/index.js'
import { cases, contracts, documents, payments } from '../src/db/schema.js'
import { analysisFixture } from './analysis-fixture.js'
import { message } from './fake-anthropic.js'
import { letters } from './letters/letters.js'

const unnumbered = <K extends 'rechnung' | 'mahnung' | 'mahnung2'>(key: K) => ({
  ...letters[key].expected,
  invoice_number: null,
})

function openPayments(f: ReturnType<typeof analysisFixture>) {
  return f.db
    .select({ documentId: payments.documentId })
    .from(payments)
    .where(eq(payments.status, 'offen'))
    .all()
    .map(({ documentId }) => documentId)
}

it('never reopens a paid invoice when an undated copy of it arrives later', async () => {
  const f = analysisFixture()
  const original = f.seed(letters.rechnung)
  f.fake.replies.push(message(letters.rechnung.expected))
  await f.worker.runOnce()
  f.db
    .update(payments)
    .set({ status: 'bezahlt', paidAt: '2026-10-10' })
    .where(eq(payments.documentId, original.id))
    .run()
  const copy = f.seed(letters.rechnung, {
    receivedAt: '2026-11-20T08:00:00.000Z',
  })
  f.fake.replies.push(
    message({ ...letters.rechnung.expected, letter_date: null }),
  )
  await f.worker.runOnce()

  expect(f.getDocument(copy.id)?.caseId).toBe(
    f.getDocument(original.id)?.caseId,
  )
  expect(f.getPayment(original.id)).toMatchObject({ status: 'bezahlt' })
  expect(f.getPayment(copy.id)).toMatchObject({ status: 'ersetzt' })
  expect(openPayments(f)).toEqual([])
})

it('joins a fee-free unnumbered reminder and its invoice in both scan orders', async () => {
  for (const reminderFirst of [true, false]) {
    const f = analysisFixture()
    const feeFree = {
      ...unnumbered('mahnung'),
      payment: {
        ...letters.mahnung.expected.payment!,
        amount: '123.45',
        principal_amount: null,
      },
    }
    const order = reminderFirst
      ? [
          [letters.mahnung, feeFree],
          [letters.rechnung, letters.rechnung.expected],
        ]
      : [
          [letters.rechnung, letters.rechnung.expected],
          [letters.mahnung, feeFree],
        ]
    const [first, second] = order.map(([letter]) =>
      f.seed(letter as { lines: string[] }),
    )
    f.fake.replies.push(...order.map(([, reply]) => message(reply)))
    await f.worker.runOnce()

    const reminder = reminderFirst ? first! : second!
    expect(f.db.select().from(cases).all()).toHaveLength(1)
    expect(openPayments(f)).toEqual([reminder.id])
  }
})

it('never joins a reminder to a newer invoice of the same amount', async () => {
  const f = analysisFixture()
  const invoice = f.seed(letters.rechnung)
  const reminder = f.seed(letters.mahnung)
  f.fake.replies.push(
    message({ ...unnumbered('rechnung'), letter_date: '2026-11-01' }),
    message({ ...unnumbered('mahnung'), letter_date: '2026-10-20' }),
  )
  await f.worker.runOnce()

  expect(f.db.select().from(cases).all()).toHaveLength(2)
  expect(openPayments(f).sort()).toEqual([invoice.id, reminder.id])
})

it('compares amounts only in the same currency', async () => {
  const f = analysisFixture()
  const invoice = f.seed(letters.rechnung)
  const reminder = f.seed(letters.mahnung)
  f.fake.replies.push(
    message(unnumbered('rechnung')),
    message({
      ...unnumbered('mahnung'),
      payment: { ...letters.mahnung.expected.payment!, currency: 'CHF' },
    }),
  )
  await f.worker.runOnce()

  expect(f.db.select().from(cases).all()).toHaveLength(2)
  expect(openPayments(f).sort()).toEqual([invoice.id, reminder.id])
})

it('takes a letter out of its case when re-analysis reads another invoice number', async () => {
  const f = analysisFixture()
  const invoice = f.seed(letters.rechnung)
  const reminder = f.seed(letters.mahnung)
  f.fake.replies.push(
    message(letters.rechnung.expected),
    message(letters.mahnung.expected),
  )
  await f.worker.runOnce()
  expect(f.getPayment(invoice.id)).toMatchObject({ status: 'ersetzt' })

  requestReanalysis(f.db, reminder.id)
  f.fake.replies.push(
    message({ ...letters.mahnung.expected, invoice_number: 'RE-2026-0999' }),
  )
  await f.worker.runOnce()

  expect(f.db.select().from(cases).all()).toHaveLength(2)
  expect(f.getDocument(reminder.id)?.caseId).not.toBe(
    f.getDocument(invoice.id)?.caseId,
  )
  expect(openPayments(f).sort()).toEqual([invoice.id, reminder.id])
})

it('keeps a case that holds a letter the user assigned to it', async () => {
  const f = analysisFixture()
  const invoice = f.seed(letters.rechnung)
  const notice = f.seed(letters.info)
  f.fake.replies.push(
    message(letters.rechnung.expected),
    message(letters.info.expected),
  )
  await f.worker.runOnce()
  const caseId = f.getDocument(invoice.id)!.caseId
  f.db
    .update(documents)
    .set({ caseId, origin: 'user' })
    .where(eq(documents.id, notice.id))
    .run()

  requestReanalysis(f.db, invoice.id)
  f.fake.replies.push(message(letters.werbung.expected))
  await f.worker.runOnce()

  expect(f.db.select({ id: cases.id }).from(cases).all()).toEqual([
    { id: caseId },
  ])
  expect(f.getDocument(notice.id)?.caseId).toBe(caseId)
})

it('keeps the claim when re-analysis cannot read the amount', async () => {
  const f = analysisFixture()
  const invoice = f.seed(letters.rechnung)
  f.fake.replies.push(message(letters.rechnung.expected))
  await f.worker.runOnce()

  requestReanalysis(f.db, invoice.id)
  f.fake.replies.push(
    message({
      ...letters.rechnung.expected,
      payment: { ...letters.rechnung.expected.payment!, amount: 'zwölf Euro' },
    }),
  )
  await f.worker.runOnce()

  expect(f.getPayment(invoice.id)).toMatchObject({
    status: 'offen',
    amountCents: 12345,
  })
  expect(f.getDocument(invoice.id)?.caseId).not.toBeNull()
  expect(f.getDocument(invoice.id)?.uncertainFields).toContain('payment.amount')
})

it('recognises a re-sent unnumbered invoice by its payment reference', async () => {
  const f = analysisFixture()
  const original = f.seed(letters.rechnung)
  const copy = f.seed(letters.rechnung)
  f.fake.replies.push(
    message(unnumbered('rechnung')),
    message(unnumbered('rechnung')),
  )
  await f.worker.runOnce()

  expect(f.db.select().from(cases).all()).toHaveLength(1)
  expect(openPayments(f)).toHaveLength(1)
  expect([original.id, copy.id]).toContain(openPayments(f)[0])
})

it('forgets an invoice number that re-analysis corrected', async () => {
  const f = analysisFixture()
  const invoice = f.seed(letters.rechnung)
  f.fake.replies.push(
    message({ ...letters.rechnung.expected, invoice_number: 'RE-2026-0999' }),
  )
  await f.worker.runOnce()
  requestReanalysis(f.db, invoice.id)
  f.fake.replies.push(message(letters.rechnung.expected))
  await f.worker.runOnce()

  const other = f.seed(letters.rechnung)
  f.fake.replies.push(
    message({
      ...letters.rechnung.expected,
      invoice_number: 'RE-2026-0999',
      payment: { ...letters.rechnung.expected.payment!, amount: '77.00' },
    }),
  )
  await f.worker.runOnce()

  expect(f.db.select().from(cases).all()).toMatchObject([
    { invoiceNumber: 'RE-2026-0815' },
    { invoiceNumber: 'RE-2026-0999' },
  ])
  expect(openPayments(f).sort()).toEqual([invoice.id, other.id])
})

it('gives a case the sender that re-analysis found', async () => {
  const f = analysisFixture()
  const invoice = f.seed(letters.rechnung)
  f.fake.replies.push(
    message({ ...letters.rechnung.expected, sender_name: null }),
  )
  await f.worker.runOnce()
  requestReanalysis(f.db, invoice.id)
  f.fake.replies.push(message(letters.rechnung.expected))
  await f.worker.runOnce()

  const reminder = f.seed(letters.mahnung)
  f.fake.replies.push(message(letters.mahnung.expected))
  await f.worker.runOnce()

  expect(f.db.select().from(cases).all()).toHaveLength(1)
  expect(f.getDocument(reminder.id)?.caseId).toBe(
    f.getDocument(invoice.id)?.caseId,
  )
  expect(openPayments(f)).toEqual([reminder.id])
})

it('keeps a dunning level the user lowered', async () => {
  const f = analysisFixture()
  f.seed(letters.rechnung)
  const reminder = f.seed(letters.mahnung2)
  f.fake.replies.push(
    message(letters.rechnung.expected),
    message(letters.mahnung2.expected),
  )
  await f.worker.runOnce()
  expect(f.db.select().from(cases).all()).toMatchObject([{ dunningLevel: 2 }])
  f.db.update(cases).set({ origin: 'user', dunningLevel: 1 }).run()

  requestReanalysis(f.db, reminder.id)
  f.fake.replies.push(message(letters.mahnung2.expected))
  await f.worker.runOnce()

  expect(f.db.select().from(cases).all()).toMatchObject([{ dunningLevel: 1 }])
})

const policy = (letterDate: string, premium: string) => ({
  ...letters.versicherung.expected,
  letter_date: letterDate,
  contract: {
    ...letters.versicherung.expected.contract!,
    premium_amount: premium,
  },
})

it('shows the premium of the newest letter, whatever the scan order', async () => {
  const f = analysisFixture()
  f.seed(letters.versicherung)
  const original = f.seed(letters.versicherung)
  f.fake.replies.push(
    message(policy('2026-11-01', '11.20')),
    message(policy('2026-01-15', '9.90')),
  )
  await f.worker.runOnce()
  expect(f.db.select().from(contracts).all()).toMatchObject([
    { premiumCents: 1120 },
  ])

  requestReanalysis(f.db, original.id)
  f.fake.replies.push(message(policy('2026-01-15', '9.90')))
  await f.worker.runOnce()
  expect(f.db.select().from(contracts).all()).toMatchObject([
    { premiumCents: 1120 },
  ])
})

it('adds a number found later to the contract that had none', async () => {
  const f = analysisFixture()
  f.seed(letters.versicherung)
  f.seed(letters.versicherung)
  f.fake.replies.push(
    message({
      ...letters.versicherung.expected,
      contract_number: null,
      contract: {
        ...letters.versicherung.expected.contract!,
        contract_number: null,
      },
    }),
    message(letters.versicherung.expected),
  )
  await f.worker.runOnce()

  expect(f.db.select().from(contracts).all()).toMatchObject([
    { contractNumber: 'HR-998877', title: 'Hausratversicherung' },
  ])
})

it('takes over a corrected contract kind on re-analysis', async () => {
  const f = analysisFixture()
  const doc = f.seed(letters.versicherung)
  f.fake.replies.push(
    message({
      ...letters.versicherung.expected,
      contract: { ...letters.versicherung.expected.contract!, kind: 'vertrag' },
    }),
  )
  await f.worker.runOnce()
  requestReanalysis(f.db, doc.id)
  f.fake.replies.push(message(letters.versicherung.expected))
  await f.worker.runOnce()

  expect(f.db.select().from(contracts).all()).toMatchObject([
    { kind: 'versicherung' },
  ])
})

it('keeps a letter in its case when re-analysis corrects the number only the letter itself gave the case', async () => {
  const f = analysisFixture()
  const invoice = f.seed(letters.rechnung)
  const reminder = f.seed(letters.mahnung)
  f.fake.replies.push(
    message({ ...letters.rechnung.expected, invoice_number: 'RE-2026-0999' }),
    message(unnumbered('mahnung')),
  )
  await f.worker.runOnce()
  const caseId = f.getDocument(invoice.id)!.caseId
  expect(f.getDocument(reminder.id)?.caseId).toBe(caseId)

  requestReanalysis(f.db, invoice.id)
  f.fake.replies.push(message(letters.rechnung.expected))
  await f.worker.runOnce()

  expect(f.db.select().from(cases).all()).toMatchObject([
    { id: caseId, invoiceNumber: 'RE-2026-0815' },
  ])
  expect(f.getDocument(invoice.id)?.caseId).toBe(caseId)
  expect(openPayments(f)).toEqual([reminder.id])
})

it('keeps a letter with its kept claim when re-analysis reads neither its number nor its amount', async () => {
  const f = analysisFixture()
  const invoice = f.seed(letters.rechnung)
  const reminder = f.seed(letters.mahnung)
  f.fake.replies.push(
    message(letters.rechnung.expected),
    message(letters.mahnung.expected),
  )
  await f.worker.runOnce()
  const caseId = f.getDocument(invoice.id)!.caseId

  requestReanalysis(f.db, reminder.id)
  f.fake.replies.push(
    message({
      ...letters.mahnung.expected,
      invoice_number: 'RE-2026-0999',
      payment: { ...letters.mahnung.expected.payment!, amount: 'unlesbar' },
    }),
  )
  await f.worker.runOnce()

  expect(f.getDocument(reminder.id)?.caseId).toBe(caseId)
  expect(f.getPayment(reminder.id)).toMatchObject({
    caseId,
    status: 'offen',
    amountCents: 12845,
  })
})
