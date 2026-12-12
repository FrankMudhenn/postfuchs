import { expectedFrom, removalSeen } from './payment-seen-fixture.js'
import type {
  PaymentCreate,
  PaymentDetail,
  PaymentSettleResponse,
  PaymentUpdate,
  TransferDetail,
} from '@postfuchs/shared'
import { expect, it } from 'vitest'
import type { Extraction } from '../src/analysis/extraction-schema.js'
import { folderData } from './folders-fixture.js'
import { letters } from './letters/letters.js'
import { analysisTasksApp } from './tasks-fixture.js'

const ibanA = 'DE89370400440532013000'
const ibanB = 'DE02120300000000202051'
const ibanC = 'DE02500105170137075030'

const manualPayment = {
  amountCents: 12345,
  principalCents: null,
  currency: 'eur',
  recipient: '  Stadtwerke Musterstadt ',
  iban: 'DE89 3704 0044 0532 0130 00',
  referenceText: 'Kd 4711',
  dueDate: '2026-12-15',
  invoiceNumber: 'R-2026-17',
} satisfies PaymentCreate

const readPayment = {
  principalCents: null,
  currency: 'EUR',
  recipient: 'Stadtwerke Musterstadt GmbH',
  iban: ibanA,
  referenceText: 'Kd 4711',
  dueDate: '2026-12-01',
  invoiceNumber: 'RE-2026-0815',
} satisfies Omit<PaymentUpdate, 'amountCents' | 'stamp'>

function invoice(
  amount: string,
  overrides: Partial<Extraction> = {},
): Extraction {
  return {
    ...letters.rechnung.expected,
    payment: {
      ...letters.rechnung.expected.payment!,
      amount,
      iban: ibanA,
      reference: 'Kd 4711',
      due_date: '2026-12-01',
    },
    ...overrides,
  }
}

async function setup() {
  const app = await analysisTasksApp()
  const { send } = app.client

  async function analyze(
    extraction: Extraction,
    overrides?: Parameters<typeof app.seed>[1],
  ) {
    const { id } = app.seed(
      extraction.payment ? letters.rechnung : letters.info,
      overrides,
    )
    await app.runAnalysis(id, extraction, [])
    return id
  }

  async function letterPayments(documentId: number) {
    const letter = await app.detail(documentId)
    return letter.payments.filter(
      (payment) => payment.documentId === documentId,
    )
  }

  async function analyzedPaymentId(documentId: number) {
    const payments = await letterPayments(documentId)
    expect(payments).toHaveLength(1)
    return payments[0]!.id
  }

  async function create(
    documentId: number,
    input: PaymentCreate = manualPayment,
  ) {
    const response = await send(
      'POST',
      `/api/documents/${documentId}/payment`,
      input,
    )
    expect(response.statusCode, response.body).toBe(201)
    const { id } = response.json<{ id: number }>()
    expect(id).toBeTypeOf('number')
    return id
  }

  async function get<T>(path: string) {
    const response = await send('GET', path)
    expect(response.statusCode, response.body).toBe(200)
    return response.json<T>()
  }

  return {
    sqlite: app.sqlite,
    db: app.db,
    seed: app.seed,
    detail: app.detail,
    payments: app.payments,
    send,
    runAnalysis: app.runAnalysis,
    analyze,
    letterPayments,
    analyzedPaymentId,
    create,
    payment: (id: number) => get<PaymentDetail>(`/api/payments/${id}`),
    transfer: (id: number) => get<TransferDetail>(`/api/transfers/${id}`),
    caseInvoiceNumber: (id: number) =>
      app.sqlite
        .prepare<[number], { invoiceNumber: string | null }>(
          'SELECT invoice_number AS invoiceNumber FROM "case" WHERE id = ?',
        )
        .get(id)?.invoiceNumber,
    reanalyze: (id: number, extraction: Extraction) =>
      app.runAnalysis(id, extraction, [], true),
  }
}

it('normalizes a payment added to an analyzed letter and lets the user mark it as paid', async () => {
  const t = await setup()
  const documentId = await t.analyze(letters.info.expected)
  expect(await t.letterPayments(documentId)).toEqual([])

  const id = await t.create(documentId)

  expect((await t.payments()).items).toMatchObject([
    {
      id,
      documentId,
      amountCents: 12345,
      currency: 'EUR',
      recipient: 'Stadtwerke Musterstadt',
      iban: 'DE89370400440532013000',
      dueDate: '2026-12-15',
      status: 'offen',
    },
  ])
  expect(await t.payment(id)).toMatchObject({
    origin: 'user',
    uncertain: [],
    referenceText: 'Kd 4711',
    letterInvoiceNumber: 'R-2026-17',
  })

  const settled = await t.send('POST', '/api/payments/settle', {
    expected: await expectedFrom(t.send, [id]),
    ids: [id],
    status: 'bezahlt',
    paidAt: '2026-11-20',
    note: null,
  })
  expect(settled.statusCode, settled.body).toBe(200)
  expect((await t.payment(id)).status).toBe('bezahlt')
})

it('rejects duplicate payments, missing or trashed letters, and invalid inputs', async () => {
  const t = await setup()
  const documentId = await t.analyze(letters.info.expected)
  const id = await t.create(documentId)
  const eligibleId = await t.analyze(letters.info.expected)
  const trashedId = await t.analyze(letters.info.expected)
  const moved = await t.send('POST', '/api/trash', { ids: [trashedId] })
  expect(moved.statusCode, moved.body).toBe(200)

  const post = (letterId: number, input = manualPayment) =>
    t.send('POST', `/api/documents/${letterId}/payment`, input)

  const duplicate = await post(documentId, {
    ...manualPayment,
    amountCents: 7700,
  })
  expect(duplicate.statusCode).toBe(409)
  expect(duplicate.json().code).toBe('payment-exists')
  const trashed = await post(trashedId)
  expect(trashed.statusCode).toBe(404)
  expect(trashed.json().code).toBe('in-trash')
  const missing = await post(9999)
  expect(missing.statusCode).toBe(404)
  expect(missing.json().code).toBe('letter-not-found')
  const invalidIban = await post(eligibleId, {
    ...manualPayment,
    iban: 'DE89370400440532013001',
  })
  expect(invalidIban.statusCode).toBe(400)
  expect(invalidIban.json<{ message: string }>().message).toContain('IBAN')
  expect(invalidIban.json().code).toBe('invalid-iban')
  expect(
    (await post(eligibleId, { ...manualPayment, amountCents: 0 })).statusCode,
  ).toBe(400)
  expect(
    (await post(eligibleId, { ...manualPayment, currency: 'EURO' })).statusCode,
  ).toBe(400)

  expect(await t.letterPayments(documentId)).toMatchObject([
    { id, amountCents: 12345 },
  ])
  expect(await t.letterPayments(eligibleId)).toEqual([])
})

it('preserves an invoice number entered before the first analysis and still updates the summary', async () => {
  const t = await setup()
  const { id: documentId } = t.seed(letters.rechnung)
  expect((await t.detail(documentId)).analysisStatus).toBe('pending')
  const id = await t.create(documentId, {
    ...manualPayment,
    invoiceNumber: 'R-HAND-1',
  })

  const reading = invoice('100.00', {
    invoice_number: 'RE-2026-0815',
    summary: 'Erste Zusammenfassung',
  })
  await t.runAnalysis(documentId, reading, [])
  expect((await t.detail(documentId)).summary).toBe('Erste Zusammenfassung')
  expect((await t.payment(id)).letterInvoiceNumber).toBe('R-HAND-1')

  await t.reanalyze(documentId, { ...reading, summary: 'Neue Zusammenfassung' })
  expect((await t.detail(documentId)).summary).toBe('Neue Zusammenfassung')
  expect((await t.payment(id)).letterInvoiceNumber).toBe('R-HAND-1')
})

it('keeps a corrected invoice number on an analyzed letter while reanalyzing its summary', async () => {
  const t = await setup()
  const reading = invoice('100.00')
  const documentId = await t.analyze(reading)
  const id = await t.analyzedPaymentId(documentId)
  expect((await t.payment(id)).letterInvoiceNumber).toBe('RE-2026-0815')

  const saved = await t.send('PUT', `/api/payments/${id}`, {
    stamp: (await t.payment(id)).stamp,
    ...readPayment,
    amountCents: 10000,
    invoiceNumber: 'R-NEU',
  })
  expect(saved.statusCode, saved.body).toBe(204)

  await t.reanalyze(documentId, {
    ...reading,
    summary: 'Andere Zusammenfassung',
  })
  expect((await t.detail(documentId)).summary).toBe('Andere Zusammenfassung')
  expect((await t.payment(id)).letterInvoiceNumber).toBe('R-NEU')
})

it('treats whitespace in the invoice number and reference as unchanged', async () => {
  const t = await setup()
  const reading = invoice('100.00', { invoice_number: 'RE-7 ' })
  const documentId = await t.analyze({
    ...reading,
    payment: { ...reading.payment!, reference: 'Rechnung 123\nKunde 456' },
  })
  const id = await t.analyzedPaymentId(documentId)
  expect((await t.payment(id)).letterInvoiceNumber).toBe('RE-7 ')

  const saved = await t.send('PUT', `/api/payments/${id}`, {
    stamp: (await t.payment(id)).stamp,
    ...readPayment,
    amountCents: 10000,
    invoiceNumber: 'RE-7',
    referenceText: 'Rechnung 123 Kunde 456',
    dueDate: '2026-12-24',
  })
  expect(saved.statusCode, saved.body).toBe(204)
  expect(await t.payment(id)).toMatchObject({
    dueDate: '2026-12-24',
    userFields: ['due_date'],
    referenceText: 'Rechnung 123\nKunde 456',
  })
  expect((await t.detail(documentId)).userFields).not.toContain(
    'invoice_number',
  )
})

it('keeps a deferral when correcting a payment and applies an earlier deadline', async () => {
  const t = await setup()
  const documentId = await t.analyze(invoice('100.00'))
  const id = await t.analyzedPaymentId(documentId)
  const deferred = await t.send('POST', '/api/payments/defer', {
    ids: [id],
    until: '2026-11-27',
    deadlineCleared: false,
    reason: null,
  })
  expect(deferred.statusCode, deferred.body).toBe(200)
  expect(await t.payment(id)).toMatchObject({
    dueDate: '2026-12-01',
    deferral: {
      until: '2026-11-27',
      returnsOn: '2026-11-27',
      state: 'zurueckgestellt',
    },
  })

  const amountChanged = await t.send('PUT', `/api/payments/${id}`, {
    stamp: (await t.payment(id)).stamp,
    ...readPayment,
    amountCents: 10500,
  })
  expect(amountChanged.statusCode, amountChanged.body).toBe(204)
  expect(await t.payment(id)).toMatchObject({
    amountCents: 10500,
    dueDate: '2026-12-01',
    deferral: {
      paymentId: id,
      until: '2026-11-27',
      returnsOn: '2026-11-27',
      state: 'zurueckgestellt',
      deadlineCleared: false,
      deferredAt: '2026-11-23 11:00:00.000',
      deferredBy: 'aufgaben.test',
      newLetter: null,
    },
  })
  expect((await t.payments()).items).toEqual([])
  expect((await t.payments()).deferred).toMatchObject([{ id }])

  const dateChanged = await t.send('PUT', `/api/payments/${id}`, {
    stamp: (await t.payment(id)).stamp,
    ...readPayment,
    amountCents: 10500,
    dueDate: '2026-11-26',
  })
  expect(dateChanged.statusCode, dateChanged.body).toBe(204)
  // The fixture clock is already on the day the payment returns.
  expect(await t.payment(id)).toMatchObject({
    dueDate: '2026-11-26',
    deferral: {
      until: '2026-11-27',
      returnsOn: '2026-11-23',
      state: 'frist',
      deferredAt: '2026-11-23 11:00:00.000',
    },
  })
  const list = await t.payments()
  expect(list.items).toMatchObject([{ id, amountCents: 10500 }])
  expect(list.deferred).toEqual([])
})

it('preserves a corrected amount across reanalysis while updating the due date', async () => {
  const t = await setup()
  const reading = invoice('100.00', { uncertain_fields: ['payment.amount'] })
  const documentId = await t.analyze(reading)
  const id = await t.analyzedPaymentId(documentId)
  const initial = await t.payment(id)
  expect(initial).toMatchObject({
    amountCents: 10000,
    dueDate: '2026-12-01',
    origin: 'ai',
  })
  expect(initial.uncertain).toContain('amount')

  const corrected = await t.send('PUT', `/api/payments/${id}`, {
    stamp: (await t.payment(id)).stamp,
    ...readPayment,
    amountCents: 11000,
  })
  expect(corrected.statusCode, corrected.body).toBe(204)
  const detail = await t.payment(id)
  expect(detail.amountCents).toBe(11000)
  expect(detail.userFields).toContain('amount')
  expect(detail.uncertain).not.toContain('amount')
  expect((await t.payments()).summary.totals).toEqual([
    { currency: 'EUR', amountCents: 11000 },
  ])

  await t.reanalyze(documentId, {
    ...reading,
    payment: { ...reading.payment!, due_date: '2026-12-20' },
  })
  const reanalyzed = await t.payment(id)
  expect(reanalyzed).toMatchObject({
    amountCents: 11000,
    dueDate: '2026-12-20',
  })
  expect(reanalyzed.uncertain).not.toContain('amount')
})

it('keeps trusting the first detected IBAN when the user confirms it unchanged', async () => {
  const t = await setup()
  const documentId = await t.analyze(
    invoice('100.00', { uncertain_fields: ['payment.iban'] }),
  )
  const id = await t.analyzedPaymentId(documentId)
  expect((await t.payment(id)).uncertain).toContain('iban')

  const saved = await t.send('PUT', `/api/payments/${id}`, {
    stamp: (await t.payment(id)).stamp,
    ...readPayment,
    amountCents: 10000,
    confirmed: ['iban'],
  })
  expect(saved.statusCode, saved.body).toBe(204)
  const detail = await t.payment(id)
  expect(detail.userFields).toContain('iban')
  expect(detail.uncertain).not.toContain('iban')
  expect(detail.ibanWarning).toBeNull()

  const second = await t.analyze(
    invoice('110.00', {
      letter_date: '2026-11-01',
      invoice_number: 'RE-2026-0816',
    }),
  )
  expect(
    (await t.payment(await t.analyzedPaymentId(second))).ibanWarning,
  ).toBeNull()

  const thirdReading = invoice('120.00', {
    letter_date: '2026-11-15',
    invoice_number: 'RE-2026-0817',
  })
  const third = await t.analyze({
    ...thirdReading,
    payment: { ...thirdReading.payment!, iban: ibanB },
  })
  const senderId = (await t.detail(documentId)).sender?.id
  expect(senderId).toBeTypeOf('number')
  expect(
    (await t.payment(await t.analyzedPaymentId(third))).ibanWarning,
  ).toEqual({
    senderId,
    trustedIbans: ['DE89370400440532013000'],
    enteredByHand: false,
  })
})

it('keeps an uncertain IBAN unconfirmed when only the due date changes', async () => {
  const t = await setup()
  const documentId = await t.analyze(
    invoice('100.00', { uncertain_fields: ['payment.iban'] }),
  )
  const id = await t.analyzedPaymentId(documentId)
  const saved = await t.send('PUT', `/api/payments/${id}`, {
    stamp: (await t.payment(id)).stamp,
    ...readPayment,
    amountCents: 10000,
    dueDate: '2026-12-24',
  })
  expect(saved.statusCode, saved.body).toBe(204)
  const detail = await t.payment(id)
  expect(detail.dueDate).toBe('2026-12-24')
  expect(detail.uncertain).toContain('iban')
  expect(detail.userFields).toEqual(['due_date'])
})

it('confirms a recipient taken from an uncertainly read sender when saved unchanged', async () => {
  const t = await setup()
  const base = invoice('100.00', { uncertain_fields: ['sender_name'] })
  const documentId = await t.analyze({
    ...base,
    payment: { ...base.payment!, recipient: null },
  })
  const id = await t.analyzedPaymentId(documentId)
  const before = await t.payment(id)
  // Without a recipient in the letter the analysis takes the sender's name,
  // which was read uncertainly: the recipient is uncertain too.
  expect(before.recipient).toBe('Stadtwerke Musterstadt GmbH')
  expect(before.uncertain).toContain('recipient')

  const saved = await t.send('PUT', `/api/payments/${id}`, {
    stamp: (await t.payment(id)).stamp,
    ...readPayment,
    recipient: 'Stadtwerke Musterstadt GmbH',
    amountCents: 10000,
    confirmed: ['recipient'],
  })
  expect(saved.statusCode, saved.body).toBe(204)
  const detail = await t.payment(id)
  expect(detail.userFields).toContain('recipient')
  expect(detail.uncertain).not.toContain('recipient')
})

it('keeps the placeholder recipient uncertain until the user changes it', async () => {
  const t = await setup()
  const reading = invoice('100.00', { sender_name: null })
  const documentId = await t.analyze({
    ...reading,
    payment: { ...reading.payment!, recipient: null },
  })
  const id = await t.analyzedPaymentId(documentId)
  expect(await t.payment(id)).toMatchObject({ recipient: 'Unbekannt' })
  const checked = await t.send('PUT', `/api/payments/${id}`, {
    stamp: (await t.payment(id)).stamp,
    ...readPayment,
    amountCents: 10000,
    recipient: 'Unbekannt',
    confirmed: ['recipient'],
  })
  expect(checked.statusCode, checked.body).toBe(204)
  expect((await t.payment(id)).uncertain).toContain('recipient')

  const corrected = await t.send('PUT', `/api/payments/${id}`, {
    stamp: (await t.payment(id)).stamp,
    ...readPayment,
    amountCents: 10000,
    recipient: 'Stadtwerke Musterstadt GmbH',
  })
  expect(corrected.statusCode, corrected.body).toBe(204)
  const detail = await t.payment(id)
  expect(detail.recipient).toBe('Stadtwerke Musterstadt GmbH')
  expect(detail.uncertain).not.toContain('recipient')
})

it('rejects a correction with a stamp from before the amount changed', async () => {
  const t = await setup()
  const documentId = await t.analyze(invoice('99.00'))
  const id = await t.analyzedPaymentId(documentId)
  const { stamp } = await t.payment(id)
  await t.reanalyze(documentId, invoice('100.00'))

  const rejected = await t.send('PUT', `/api/payments/${id}`, {
    ...readPayment,
    amountCents: 10500,
    stamp,
  })

  expect(rejected.statusCode, rejected.body).toBe(409)
  expect(rejected.json<{ message: string }>().message).toContain(
    'Die Zahlung wurde inzwischen geändert',
  )
  expect(rejected.json().code).toBe('payment-changed')
  expect((await t.payment(id)).amountCents).toBe(10000)
})

it('keeps a payment dismissed through reanalysis and preserves its manual replacement', async () => {
  const t = await setup()
  const reading = invoice('40.00')
  const documentId = await t.analyze(reading)
  const id = await t.analyzedPaymentId(documentId)

  const removed = await t.send(
    'DELETE',
    `/api/payments/${id}`,
    removalSeen(await t.payment(id)),
  )
  expect(removed.statusCode, removed.body).toBe(204)
  expect((await t.detail(documentId)).paymentDismissed).toBe(true)
  expect(await t.letterPayments(documentId)).toEqual([])

  await t.reanalyze(documentId, reading)
  expect(await t.letterPayments(documentId)).toEqual([])

  const replacementId = await t.create(documentId, {
    ...manualPayment,
    amountCents: 7700,
  })
  expect(await t.letterPayments(documentId)).toMatchObject([
    { id: replacementId, amountCents: 7700 },
  ])
  await t.reanalyze(documentId, reading)
  expect(await t.letterPayments(documentId)).toMatchObject([
    { id: replacementId, amountCents: 7700 },
  ])
  expect((await t.payment(replacementId)).origin).toBe('user')
})

it('removes inherited folder links when deleting the last payment dissolves its case', async () => {
  const t = await setup()
  const f = folderData(t)
  const payer = await t.analyze({ ...letters.info.expected, keywords: [] })
  const payment = await t.create(payer)
  expect((await t.payment(payment)).origin).toBe('user')
  expect((await t.detail(payer)).case?.id).toBe(1)
  t.seed(letters.info, { caseId: 1, analysisStatus: 'complete' })
  t.seed(letters.info, { caseId: 1, analysisStatus: 'complete' })
  const house = f.folder('Haus')

  const filed = await t.send('POST', '/api/documents/1/folders', {
    folderIds: [house],
  })
  expect(filed.statusCode, filed.body).toBe(200)
  expect(f.links()).toEqual([
    [1, 1, 'user', null, null],
    [2, 1, 'ai', 'case', null],
    [3, 1, 'ai', 'case', null],
  ])

  const removed = await t.send(
    'DELETE',
    `/api/payments/${payment}`,
    removalSeen(await t.payment(payment)),
  )
  expect(removed.statusCode, removed.body).toBe(204)
  expect(t.sqlite.prepare('SELECT id FROM "case"').pluck().all()).toEqual([])
  expect(
    t.sqlite
      .prepare('SELECT id, case_id FROM document ORDER BY id')
      .raw()
      .all(),
  ).toEqual([
    [1, null],
    [2, null],
    [3, null],
  ])
  expect(f.links()).toEqual([[1, 1, 'user', null, null]])
})

it('keeps only the manual payment when reanalysis detects another amount', async () => {
  const t = await setup()
  const documentId = await t.analyze(letters.info.expected)
  const id = await t.create(documentId, { ...manualPayment, amountCents: 5000 })

  await t.reanalyze(documentId, invoice('99.99'))

  expect(await t.letterPayments(documentId)).toMatchObject([
    { id, amountCents: 5000 },
  ])
  expect((await t.payment(id)).origin).toBe('user')
})

it('keeps a payment with a corrected due date when reanalysis finds no payment', async () => {
  const t = await setup()
  const documentId = await t.analyze(invoice('30.00'))
  const id = await t.analyzedPaymentId(documentId)
  expect((await t.payment(id)).dueDate).toBe('2026-12-01')

  const corrected = await t.send('PUT', `/api/payments/${id}`, {
    stamp: (await t.payment(id)).stamp,
    ...readPayment,
    amountCents: 3000,
    dueDate: '2026-12-24',
  })
  expect(corrected.statusCode, corrected.body).toBe(204)
  await t.reanalyze(documentId, letters.info.expected)

  expect(await t.letterPayments(documentId)).toMatchObject([
    { id, amountCents: 3000, dueDate: '2026-12-24' },
  ])
})

it('keeps the uncertain marks of a kept payment the user did not check', async () => {
  const t = await setup()
  const documentId = await t.analyze(
    invoice('30.00', { uncertain_fields: ['payment.amount'] }),
  )
  const id = await t.analyzedPaymentId(documentId)
  const corrected = await t.send('PUT', `/api/payments/${id}`, {
    stamp: (await t.payment(id)).stamp,
    ...readPayment,
    amountCents: 3000,
    dueDate: '2026-12-24',
  })
  expect(corrected.statusCode, corrected.body).toBe(204)
  await t.reanalyze(documentId, letters.info.expected)

  const detail = await t.payment(id)
  expect(detail.amountCents).toBe(3000)
  expect(detail.uncertain).toContain('amount')
  expect(detail.uncertain).not.toContain('due_date')
})

it('takes an invoice number typed for a new payment as the user’s, even if read alike', async () => {
  const t = await setup()
  const documentId = await t.analyze({
    ...letters.info.expected,
    invoice_number: 'R-81',
  })
  const id = await t.create(documentId, {
    ...manualPayment,
    invoiceNumber: 'R-81',
  })
  await t.reanalyze(documentId, {
    ...letters.info.expected,
    invoice_number: 'R-82',
  })
  expect((await t.payment(id)).letterInvoiceNumber).toBe('R-81')
})

it('stores reference and recipient on one line, as the GiroCode shows them', async () => {
  const t = await setup()
  const documentId = await t.analyze(letters.info.expected)
  const id = await t.create(documentId, {
    ...manualPayment,
    recipient: 'Stadtwerke   Musterstadt',
    referenceText: 'AB  123',
  })
  expect(await t.payment(id)).toMatchObject({
    recipient: 'Stadtwerke Musterstadt',
    referenceText: 'AB 123',
  })
})

it('rejects an IBAN of separators only instead of clearing the account', async () => {
  const t = await setup()
  const documentId = await t.analyze(invoice('30.00'))
  const id = await t.analyzedPaymentId(documentId)
  const response = await t.send('PUT', `/api/payments/${id}`, {
    stamp: (await t.payment(id)).stamp,
    ...readPayment,
    amountCents: 3000,
    iban: '---',
  })
  expect(response.statusCode).toBe(400)
  expect(response.json<{ message: string }>().message).toContain('IBAN')
  expect(response.json().code).toBe('invalid-iban')
  expect((await t.payment(id)).iban).toBe('DE89370400440532013000')
})

it('removes an untouched detected payment when reanalysis finds no payment', async () => {
  const t = await setup()
  const documentId = await t.analyze(invoice('30.00'))
  expect(await t.letterPayments(documentId)).toMatchObject([
    { amountCents: 3000 },
  ])

  await t.reanalyze(documentId, letters.info.expected)

  expect(await t.letterPayments(documentId)).toEqual([])
})

it('allows changing just the invoice number of a paid payment and rejects deletion', async () => {
  const t = await setup()
  const documentId = await t.analyze(invoice('60.00'))
  const id = await t.analyzedPaymentId(documentId)
  const settled = await t.send('POST', '/api/payments/settle', {
    expected: await expectedFrom(t.send, [id]),
    ids: [id],
    status: 'bezahlt',
    paidAt: '2026-11-20',
    note: null,
  })
  expect(settled.statusCode, settled.body).toBe(200)

  const amount = await t.send('PUT', `/api/payments/${id}`, {
    stamp: (await t.payment(id)).stamp,
    ...readPayment,
    amountCents: 6500,
  })
  expect(amount.statusCode).toBe(409)
  expect(await t.payment(id)).toMatchObject({
    amountCents: 6000,
    status: 'bezahlt',
  })

  const invoiceNumber = await t.send('PUT', `/api/payments/${id}`, {
    stamp: (await t.payment(id)).stamp,
    ...readPayment,
    amountCents: 6000,
    invoiceNumber: 'R-99',
  })
  expect(invoiceNumber.statusCode, invoiceNumber.body).toBe(204)
  expect((await t.payment(id)).letterInvoiceNumber).toBe('R-99')

  expect(
    (
      await t.send(
        'DELETE',
        `/api/payments/${id}`,
        removalSeen(await t.payment(id)),
      )
    ).statusCode,
  ).toBe(409)
})

it('accepts stored out-of-range values when changing the invoice number of a paid payment', async () => {
  const t = await setup()
  const reading = invoice('60.00')
  const recipient = 'X'.repeat(250)
  const documentId = await t.analyze({
    ...reading,
    payment: { ...reading.payment!, principal_amount: '0.00', recipient },
  })
  const id = await t.analyzedPaymentId(documentId)
  expect(await t.payment(id)).toMatchObject({
    principalCents: 0,
    recipient: expect.stringMatching(/^X{250}$/u),
  })
  const settled = await t.send('POST', '/api/payments/settle', {
    expected: await expectedFrom(t.send, [id]),
    ids: [id],
    status: 'bezahlt',
    paidAt: '2026-11-20',
    note: null,
  })
  expect(settled.statusCode, settled.body).toBe(200)
  expect((await t.payment(id)).status).toBe('bezahlt')

  const saved = await t.send('PUT', `/api/payments/${id}`, {
    stamp: (await t.payment(id)).stamp,
    ...readPayment,
    amountCents: 6000,
    principalCents: 0,
    recipient,
    invoiceNumber: 'R-0',
  })
  expect(saved.statusCode, saved.body).toBe(204)
  expect((await t.payment(id)).letterInvoiceNumber).toBe('R-0')
})

it('accepts an unchanged long recipient but rejects a changed long recipient or zero amount', async () => {
  const t = await setup()
  const reading = invoice('60.00')
  const recipient = 'X'.repeat(250)
  const documentId = await t.analyze({
    ...reading,
    payment: { ...reading.payment!, recipient },
  })
  const id = await t.analyzedPaymentId(documentId)
  const corrected = {
    ...readPayment,
    amountCents: 6000,
    recipient,
    dueDate: '2026-12-24',
  }

  const saved = await t.send('PUT', `/api/payments/${id}`, {
    ...corrected,
    stamp: (await t.payment(id)).stamp,
  })
  expect(saved.statusCode, saved.body).toBe(204)
  expect(await t.payment(id)).toMatchObject({
    dueDate: '2026-12-24',
    userFields: ['due_date'],
  })

  const changedRecipient = await t.send('PUT', `/api/payments/${id}`, {
    stamp: (await t.payment(id)).stamp,
    ...corrected,
    recipient: 'Y'.repeat(250),
  })
  expect(changedRecipient.statusCode, changedRecipient.body).toBe(400)
  const zeroAmount = await t.send('PUT', `/api/payments/${id}`, {
    stamp: (await t.payment(id)).stamp,
    ...corrected,
    amountCents: 0,
  })
  expect(zeroAmount.statusCode, zeroAmount.body).toBe(400)
})

it('accepts an unchanged 150-character invoice number and rejects a changed one', async () => {
  const t = await setup()
  const invoiceNumber = 'R'.repeat(150)
  const documentId = await t.analyze(
    invoice('100.00', { invoice_number: invoiceNumber }),
  )
  const id = await t.analyzedPaymentId(documentId)
  expect((await t.payment(id)).letterInvoiceNumber).toMatch(/^R{150}$/u)

  const payment = {
    ...readPayment,
    amountCents: 10000,
    invoiceNumber,
    dueDate: '2026-12-24',
  }
  const saved = await t.send('PUT', `/api/payments/${id}`, {
    ...payment,
    stamp: (await t.payment(id)).stamp,
  })
  expect(saved.statusCode, saved.body).toBe(204)
  expect((await t.payment(id)).dueDate).toBe('2026-12-24')

  const rejected = await t.send('PUT', `/api/payments/${id}`, {
    stamp: (await t.payment(id)).stamp,
    ...payment,
    invoiceNumber: 'S'.repeat(150),
  })
  expect(rejected.statusCode, rejected.body).toBe(400)
  expect((await t.payment(id)).letterInvoiceNumber).toMatch(/^R{150}$/u)
})

it('updates the case invoice number when correcting a paid payment', async () => {
  const t = await setup()
  const documentId = await t.analyze(invoice('60.00'))
  const id = await t.analyzedPaymentId(documentId)
  const settled = await t.send('POST', '/api/payments/settle', {
    expected: await expectedFrom(t.send, [id]),
    ids: [id],
    status: 'bezahlt',
    paidAt: '2026-11-20',
    note: null,
  })
  expect(settled.statusCode, settled.body).toBe(200)
  const caseId = (await t.detail(documentId)).case?.id
  expect(caseId).toBeTypeOf('number')
  expect(t.caseInvoiceNumber(caseId!)).toBe('RE-2026-0815')

  const saved = await t.send('PUT', `/api/payments/${id}`, {
    stamp: (await t.payment(id)).stamp,
    ...readPayment,
    amountCents: 6000,
    invoiceNumber: 'R-77',
  })
  expect(saved.statusCode, saved.body).toBe(204)
  expect(t.caseInvoiceNumber(caseId!)).toBe('R-77')
})

it('rejects edits to the amount and deletion of a payment in a collective transfer', async () => {
  const t = await setup()
  const first = await t.analyze(invoice('20.00'))
  const second = await t.analyze(
    invoice('30.00', {
      letter_date: '2026-11-01',
      invoice_number: 'RE-2026-0816',
    }),
  )
  const firstId = await t.analyzedPaymentId(first)
  const secondId = await t.analyzedPaymentId(second)
  const settled = await t.send('POST', '/api/payments/settle', {
    ids: [firstId, secondId],
    status: 'bezahlt',
    paidAt: '2026-11-20',
    note: 'Sammelüberweisung Stadtwerke',
    expected: await expectedFrom(t.send, [firstId, secondId]),
    transfer: { amountCents: 5000, iban: ibanA },
  })
  expect(settled.statusCode, settled.body).toBe(200)
  const { transferId } = settled.json<PaymentSettleResponse>()
  expect(transferId).toBeTypeOf('number')

  const amount = await t.send('PUT', `/api/payments/${firstId}`, {
    stamp: (await t.payment(firstId)).stamp,
    ...readPayment,
    amountCents: 2500,
  })
  expect(amount.statusCode).toBe(409)
  expect(
    (
      await t.send(
        'DELETE',
        `/api/payments/${firstId}`,
        removalSeen(await t.payment(firstId)),
      )
    ).statusCode,
  ).toBe(409)
  expect(await t.transfer(transferId!)).toMatchObject({
    amountCents: 5000,
    assignedCents: 5000,
    unassignedCents: 0,
    paymentCount: 2,
  })
})

it('warns about corrected IBANs and does not trust the corrected first letter', async () => {
  const t = await setup()
  const first = await t.analyze(invoice('100.00'))
  const second = await t.analyze(
    invoice('110.00', {
      letter_date: '2026-11-01',
      invoice_number: 'RE-2026-0816',
    }),
  )
  const senderId = (await t.detail(first)).sender!.id
  const firstId = await t.analyzedPaymentId(first)
  const secondId = await t.analyzedPaymentId(second)

  const correctedSecond = await t.send('PUT', `/api/payments/${secondId}`, {
    stamp: (await t.payment(secondId)).stamp,
    ...readPayment,
    amountCents: 11000,
    invoiceNumber: 'RE-2026-0816',
    iban: ibanB,
  })
  expect(correctedSecond.statusCode, correctedSecond.body).toBe(204)
  expect((await t.payment(secondId)).ibanWarning).toEqual({
    senderId,
    trustedIbans: ['DE89370400440532013000'],
    enteredByHand: true,
  })
  expect((await t.payment(firstId)).ibanWarning).toBeNull()

  const correctedFirst = await t.send('PUT', `/api/payments/${firstId}`, {
    stamp: (await t.payment(firstId)).stamp,
    ...readPayment,
    amountCents: 10000,
    iban: ibanC,
  })
  expect(correctedFirst.statusCode, correctedFirst.body).toBe(204)
  const thirdReading = invoice('120.00')
  const third = await t.analyze({
    ...thirdReading,
    letter_date: '2026-11-15',
    invoice_number: 'RE-2026-0817',
    payment: { ...thirdReading.payment!, iban: ibanC },
  })
  const thirdId = await t.analyzedPaymentId(third)
  expect((await t.payment(thirdId)).ibanWarning).toEqual({
    senderId,
    trustedIbans: [],
    enteredByHand: false,
  })
  expect((await t.payment(firstId)).ibanWarning).toEqual({
    senderId,
    trustedIbans: [],
    enteredByHand: true,
  })
})

it('retains explicit IBAN trust when the account on the first letter is corrected', async () => {
  const t = await setup()
  const first = await t.analyze(invoice('100.00'))
  const firstId = await t.analyzedPaymentId(first)
  const senderId = (await t.detail(first)).sender!.id
  const reading = invoice('110.00')
  const second = await t.analyze({
    ...reading,
    letter_date: '2026-11-01',
    invoice_number: 'RE-2026-0816',
    payment: { ...reading.payment!, iban: ibanB },
  })
  const secondId = await t.analyzedPaymentId(second)
  expect((await t.payment(secondId)).ibanWarning).toEqual({
    senderId,
    trustedIbans: ['DE89370400440532013000'],
    enteredByHand: false,
  })
  const confirmed = await t.send('POST', `/api/senders/${senderId}/ibans`, {
    iban: ibanB,
  })
  expect(confirmed.statusCode, confirmed.body).toBe(200)
  expect((await t.payment(secondId)).ibanWarning).toBeNull()

  const corrected = await t.send('PUT', `/api/payments/${firstId}`, {
    stamp: (await t.payment(firstId)).stamp,
    ...readPayment,
    amountCents: 10000,
    iban: ibanC,
  })
  expect(corrected.statusCode, corrected.body).toBe(204)
  const third = await t.analyze({
    ...reading,
    letter_date: '2026-11-15',
    invoice_number: 'RE-2026-0817',
    payment: { ...reading.payment!, iban: ibanB },
  })

  expect(
    (await t.payment(await t.analyzedPaymentId(third))).ibanWarning,
  ).toBeNull()
})

it('warns about a new sender’s first manually entered IBAN until explicitly confirmed', async () => {
  const t = await setup()
  const documentId = await t.analyze(letters.info.expected)
  const senderId = (await t.detail(documentId)).sender!.id
  const id = await t.create(documentId, { ...manualPayment, iban: ibanA })

  expect((await t.payment(id)).ibanWarning).toEqual({
    senderId,
    trustedIbans: [],
    enteredByHand: true,
  })
  // No letter names this account: the sender's page does not list it.
  const sender = await t.send('GET', `/api/senders/${senderId}`)
  expect(sender.json<{ ibans: unknown[] }>().ibans).toEqual([])
  const confirmed = await t.send('POST', `/api/senders/${senderId}/ibans`, {
    iban: ibanA,
  })
  expect(confirmed.statusCode, confirmed.body).toBe(200)
  expect((await t.payment(id)).ibanWarning).toBeNull()
})

it('does not take an invoice number with double spaces as changed by hand', async () => {
  const t = await setup()
  const documentId = await t.analyze(
    invoice('100.00', { invoice_number: 'RE  2026-17' }),
  )
  const id = await t.analyzedPaymentId(documentId)
  const saved = await t.send('PUT', `/api/payments/${id}`, {
    stamp: (await t.payment(id)).stamp,
    ...readPayment,
    amountCents: 10000,
    dueDate: '2026-12-24',
    invoiceNumber: 'RE  2026-17',
  })
  expect(saved.statusCode, saved.body).toBe(204)
  expect((await t.detail(documentId)).userFields).not.toContain(
    'invoice_number',
  )
})

it('keeps a manual legacy payment out of the open list unless opened explicitly', async () => {
  const t = await setup()
  const first = await t.analyze(letters.info.expected, { legacy: true })
  const id = await t.create(first)
  expect((await t.payment(id)).status).toBe('altbestand')
  expect((await t.payments()).items).toEqual([])

  const second = await t.analyze(letters.info.expected, { legacy: true })
  const openedId = await t.create(second, { ...manualPayment, open: true })
  expect((await t.payment(openedId)).status).toBe('offen')
})

it('lists a manual payment on a private letter as open', async () => {
  const t = await setup()
  const { id: documentId } = t.seed(letters.info, { source: 'privat' })

  const id = await t.create(documentId)

  expect((await t.payment(id)).status).toBe('offen')
  expect((await t.payments()).items).toMatchObject([
    { id, documentId, status: 'offen' },
  ])
})

it('supersedes the older open payment when adding a payment to the newer letter of the case', async () => {
  const t = await setup()
  const older = await t.analyze(
    invoice('80.00', {
      letter_date: '2026-10-01',
      file_number: 'AZ-2026-42',
      invoice_number: null,
    }),
  )
  const newerReading = {
    ...letters.info.expected,
    letter_date: '2026-11-01',
    file_number: 'AZ-2026-42',
  }
  const newer = await t.analyze(newerReading)
  const olderCase = (await t.detail(older)).case?.id
  expect(olderCase).toBeTypeOf('number')
  expect((await t.detail(newer)).case?.id).toBe(olderCase)
  const olderId = await t.analyzedPaymentId(older)
  expect(await t.payment(olderId)).toMatchObject({
    amountCents: 8000,
    status: 'offen',
  })

  const newerId = await t.create(newer, {
    ...manualPayment,
    amountCents: 9500,
    invoiceNumber: null,
  })

  expect(await t.payment(newerId)).toMatchObject({
    amountCents: 9500,
    status: 'offen',
  })
  expect((await t.payment(olderId)).status).toBe('ersetzt')

  await t.reanalyze(newer, newerReading)

  expect((await t.detail(newer)).case?.id).toBe(olderCase)
  expect(await t.payment(newerId)).toMatchObject({
    caseId: olderCase,
    status: 'offen',
  })
  expect(await t.payment(olderId)).toMatchObject({
    caseId: olderCase,
    status: 'ersetzt',
  })
})

it('assigns a reanalyzed reminder by its corrected invoice number', async () => {
  const t = await setup()
  const first = await t.analyze(invoice('50.00', { invoice_number: 'R-1' }))
  const second = await t.analyze(invoice('70.00', { invoice_number: 'R-2' }))
  const firstCase = (await t.detail(first)).case?.id
  const secondCase = (await t.detail(second)).case?.id
  expect(firstCase).toBeTypeOf('number')
  expect(secondCase).toBeTypeOf('number')
  expect(firstCase).not.toBe(secondCase)
  expect(await t.payment(await t.analyzedPaymentId(first))).toMatchObject({
    amountCents: 5000,
    status: 'offen',
  })
  expect(await t.payment(await t.analyzedPaymentId(second))).toMatchObject({
    amountCents: 7000,
    status: 'offen',
  })

  // The reminder has no file number and its amount matches neither claim.
  const reading = invoice('80.00', {
    document_type: 'mahnung',
    letter_date: '2026-11-01',
    invoice_number: 'R-1',
  })
  const reminder = await t.analyze(reading)
  expect((await t.detail(reminder)).case?.id).toBe(firstCase)
  const id = await t.analyzedPaymentId(reminder)
  const saved = await t.send('PUT', `/api/payments/${id}`, {
    stamp: (await t.payment(id)).stamp,
    ...readPayment,
    amountCents: 8000,
    invoiceNumber: 'R-2',
  })
  expect(saved.statusCode, saved.body).toBe(204)

  await t.reanalyze(reminder, reading)

  expect((await t.detail(reminder)).case?.id).toBe(secondCase)
  expect(await t.payment(id)).toMatchObject({
    caseId: secondCase,
    letterInvoiceNumber: 'R-2',
  })
})
