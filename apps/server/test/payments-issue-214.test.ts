import {
  expectedFrom,
  removalSeen,
  withPaymentId,
} from './payment-seen-fixture.js'
import type {
  PaymentDetail,
  PaymentSettle,
  PaymentUpdate,
} from '@postfuchs/shared'
import { describe, expect, it, onTestFinished } from 'vitest'
import type { Extraction } from '../src/analysis/extraction-schema.js'
import { buildApp } from '../src/app.js'
import { Secret } from '../src/config.js'
import { analysisFixture, dummyKey } from './analysis-fixture.js'
import { apiClient, shownAiSettings } from './api-client.js'
import { message } from './fake-anthropic.js'
import { letters } from './letters/letters.js'
import { taskApi } from './tasks-fixture.js'

const ibanA = 'DE89370400440532013000'
const ibanB = 'DE02120300000000202051'
const sender = 'Erfundene Auenwerke GmbH'
const newSender = 'Erfundener Lindenhof e. V.'
const invoiceNumber = 'RE-AUE-214'

type ReadingPayment = NonNullable<Extraction['payment']>

function invoice(
  fields: Partial<Extraction> = {},
  payment: Partial<ReadingPayment> = {},
): Extraction {
  return {
    ...letters.rechnung.expected,
    sender_name: sender,
    customer_number: null,
    invoice_number: invoiceNumber,
    ...fields,
    payment: {
      amount: '123.45',
      principal_amount: null,
      currency: 'EUR',
      recipient: fields.sender_name ?? sender,
      iban: ibanA,
      reference: fields.invoice_number ?? invoiceNumber,
      due_date: '2026-10-15',
      dunning_level: 0,
      ...payment,
    },
  }
}

function reminder(amount = '128.45'): Extraction {
  return {
    ...letters.mahnung.expected,
    sender_name: sender,
    invoice_number: invoiceNumber,
    letter_date: '2026-10-19',
    payment: {
      amount,
      principal_amount: '123.45',
      currency: 'EUR',
      recipient: sender,
      iban: ibanA,
      reference: null,
      due_date: '2026-11-12',
      dunning_level: 1,
    },
  }
}

const originalPayment = {
  amountCents: 12345,
  principalCents: null,
  currency: 'EUR',
  recipient: sender,
  iban: ibanA,
  referenceText: invoiceNumber,
  dueDate: '2026-10-15',
  invoiceNumber,
} satisfies Omit<PaymentUpdate, 'stamp'>

async function setup() {
  const f = analysisFixture()
  const app = buildApp(
    { ...f.config, anthropicApiKey: new Secret(dummyKey) },
    { enabled: false },
    {
      now: () => new Date('2026-11-23T11:00:00Z'),
      analysis: { fetch: f.fake.fetch, start: false },
    },
  )
  onTestFinished(() => app.close())
  const client = apiClient(app)
  await client.signUp('auenwerke.test', 'synthetic-issue-214-password')
  const { send } = client
  const api = taskApi(client)

  async function runAnalysis(documentId: number, reading: Extraction) {
    f.fake.replies.push(message(reading))
    expect(await f.worker.runOnce()).toBe(1)
    expect((await api.detail(documentId)).analysisStatus).toBe('complete')
  }

  async function reanalyze(documentId: number, reading: Extraction) {
    const queued = await send(
      'POST',
      `/api/documents/${documentId}/reanalyze`,
      {
        settings: await shownAiSettings(send),
        revision: f.shown(documentId),
      },
    )
    expect(queued.statusCode, queued.body).toBe(200)
    await runAnalysis(documentId, reading)
  }

  async function analyzePayment(
    reading: Extraction,
    receivedAt = '2026-11-21T09:00:00.000Z',
  ) {
    const { id: documentId } = f.seed(
      reading.document_type === 'mahnung' ? letters.mahnung : letters.rechnung,
      { receivedAt },
    )
    await runAnalysis(documentId, reading)
    const row = f.getPayment(documentId)
    expect(row, 'Die Analyse legt eine Zahlung an').toBeDefined()
    return { documentId, id: row!.id }
  }

  async function payment(id: number) {
    const response = await send('GET', `/api/payments/${id}`)
    expect(response.statusCode, response.body).toBe(200)
    return response.json<PaymentDetail>()
  }

  async function settle(id: number, overrides: Partial<PaymentSettle> = {}) {
    return send('POST', '/api/payments/settle', {
      ids: [id],
      status: 'bezahlt',
      paidAt: '2026-10-20',
      note: null,
      expected: overrides.expected ?? (await expectedFrom(send, [id])),
      ...overrides,
    })
  }

  return {
    ...api,
    analyzePayment,
    getDocument: f.getDocument,
    payment,
    reanalyze,
    send,
    settle,
  }
}

async function newDuplicate() {
  const t = await setup()
  const other = await t.analyzePayment(invoice())
  const bill = await t.analyzePayment(
    invoice(
      { letter_date: '2026-11-01' },
      {
        amount: '130.00',
        due_date: '2026-11-15',
      },
    ),
    '2026-11-22T09:00:00.000Z',
  )
  const before = await t.payment(bill.id)
  expect(before).toMatchObject({ status: 'offen', duplicates: [] })

  const paid = await t.settle(other.id)
  expect(paid.statusCode, paid.body).toBe(200)
  const after = await t.payment(bill.id)
  expect(after).toMatchObject({
    status: 'offen',
    duplicates: [
      {
        paymentId: other.id,
        amountCents: 12345,
        paidAt: '2026-10-20',
      },
    ],
  })
  return { t, bill, before, after }
}

describe('Vielleicht schon bezahlt', () => {
  it('A1: lehnt das Abhaken mit dem Stempel vor dem neuen Hinweis ab', async () => {
    const { t, bill, before } = await newDuplicate()
    const response = await t.settle(bill.id, {
      expected: [withPaymentId(before)],
      transfer: { amountCents: 13000, iban: ibanA },
    })

    expect.soft(response.statusCode, response.body).toBe(409)
    expect.soft(response.json()).toMatchObject({
      code: 'seen-changed',
      messageCode: 'changed-meanwhile',
    })
    expect((await t.payment(bill.id)).status).toBe('offen')
  })

  it('A2: erlaubt das Abhaken nach dem Laden des neuen Hinweises', async () => {
    const { t, bill, after } = await newDuplicate()
    const response = await t.settle(bill.id, {
      expected: [withPaymentId(after)],
      transfer: { amountCents: 13000, iban: ibanA },
    })

    expect(response.statusCode, response.body).toBe(200)
    expect((await t.payment(bill.id)).status).toBe('bezahlt')
  })
})

it('B1: lehnt das Abhaken mit dem Stempel vor der neuen IBAN-Warnung ab', async () => {
  const t = await setup()
  const first = await t.analyzePayment(invoice())
  const senderId = (await t.detail(first.documentId)).sender?.id
  expect(senderId).toBeTypeOf('number')
  const url = `/api/senders/${senderId}/ibans`
  const confirmed = await t.send('POST', url, { iban: ibanB })
  expect(confirmed.statusCode, confirmed.body).toBe(200)
  const bill = await t.analyzePayment(
    invoice(
      { invoice_number: 'RE-AUE-215', letter_date: '2026-11-01' },
      {
        iban: ibanB,
      },
    ),
    '2026-11-22T09:00:00.000Z',
  )
  const before = await t.payment(bill.id)
  expect(before).toMatchObject({
    status: 'offen',
    iban: ibanB,
    ibanWarning: null,
  })

  const withdrawn = await t.send('DELETE', `${url}/${ibanB}`)
  expect(withdrawn.statusCode, withdrawn.body).toBe(200)
  expect((await t.payment(bill.id)).ibanWarning).not.toBeNull()
  const response = await t.settle(bill.id, {
    expected: [withPaymentId(before)],
  })

  expect.soft(response.statusCode, response.body).toBe(409)
  expect.soft(response.json()).toMatchObject({
    code: 'seen-changed',
    messageCode: 'changed-meanwhile',
  })
  expect((await t.payment(bill.id)).status).toBe('offen')
})

it('B2: lehnt das Abhaken mit dem Stempel vor einer neuen passenden Überweisung ab', async () => {
  const t = await setup()
  const bill = await t.analyzePayment(invoice())
  const before = await t.payment(bill.id)
  expect(before).toMatchObject({ status: 'offen', possibleTransfers: [] })
  const senderId = (await t.detail(bill.documentId)).sender?.id
  const created = await t.send('POST', '/api/transfers', {
    senderId,
    amountCents: 12345,
    currency: 'EUR',
    paidAt: '2026-11-20',
    note: null,
    requestId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  })
  expect(created.statusCode, created.body).toBe(200)
  expect((await t.payment(bill.id)).possibleTransfers).toMatchObject([
    { amountCents: 12345 },
  ])
  const response = await t.settle(bill.id, {
    expected: [withPaymentId(before)],
    transfer: { amountCents: 12345, iban: ibanA },
  })

  expect.soft(response.statusCode, response.body).toBe(409)
  expect.soft(response.json()).toMatchObject({
    code: 'seen-changed',
    messageCode: 'changed-meanwhile',
  })
  expect((await t.payment(bill.id)).status).toBe('offen')
})

describe('Stempel beim Bearbeiten einer Zahlung', () => {
  it('C1: lehnt die Änderung ohne Stempel ab und behält 123,45 €', async () => {
    const t = await setup()
    const bill = await t.analyzePayment(invoice())
    const response = await t.send('PUT', `/api/payments/${bill.id}`, {
      ...originalPayment,
      amountCents: 9900,
    })

    expect.soft(response.statusCode, response.body).toBe(400)
    expect((await t.payment(bill.id)).amountCents).toBe(12345)
  })

  it('C2: behält mit altem Stempel den Betrag und die Frist der Neuanalyse', async () => {
    const t = await setup()
    const bill = await t.analyzePayment(invoice())
    const before = await t.payment(bill.id)
    expect(before).toMatchObject({ amountCents: 12345, dueDate: '2026-10-15' })
    await t.reanalyze(
      bill.documentId,
      invoice({}, { amount: '147.89', due_date: '2026-11-30' }),
    )
    expect(await t.payment(bill.id)).toMatchObject({
      amountCents: 14789,
      dueDate: '2026-11-30',
    })
    const response = await t.send('PUT', `/api/payments/${bill.id}`, {
      ...originalPayment,
      ...removalSeen(before),
      amountCents: 9900,
    })

    expect.soft(response.statusCode, response.body).toBe(409)
    expect(await t.payment(bill.id)).toMatchObject({
      amountCents: 14789,
      dueDate: '2026-11-30',
    })
  })

  it('C3: speichert mit frischem Stempel 99,00 €', async () => {
    const t = await setup()
    const bill = await t.analyzePayment(invoice())
    const response = await t.send('PUT', `/api/payments/${bill.id}`, {
      ...originalPayment,
      ...removalSeen(await t.payment(bill.id)),
      amountCents: 9900,
    })

    expect.soft(response.statusCode, response.body).toBe(204)
    expect((await t.payment(bill.id)).amountCents).toBe(9900)
  })
})

async function crossedReminder() {
  const t = await setup()
  const bill = await t.analyzePayment(invoice())
  const paid = await t.settle(bill.id)
  expect(paid.statusCode, paid.body).toBe(200)
  const notice = await t.analyzePayment(reminder(), '2026-11-22T09:00:00.000Z')
  expect((await t.payments()).crossedHints).toMatchObject([
    {
      reminderPaymentId: notice.id,
      amountCents: 12845,
      remainderCents: 500,
      dismissed: false,
    },
  ])
  return { t, notice, url: `/api/payments/${notice.id}/crossed/dismiss` }
}

async function changedCrossedReminder() {
  const { t, notice, url } = await crossedReminder()
  await t.reanalyze(notice.documentId, reminder('130.45'))
  expect((await t.payments()).crossedHints).toMatchObject([
    {
      reminderPaymentId: notice.id,
      amountCents: 13045,
      remainderCents: 700,
      dismissed: false,
    },
  ])
  return { t, notice, url }
}

describe('Erledigt am Kreuzhinweis', () => {
  it('D1: behält den Hinweis nach einer Betragsänderung bei alten Werten sichtbar', async () => {
    const { t, notice, url } = await changedCrossedReminder()
    const response = await t.send('POST', url, {
      amountCents: 12845,
      remainderCents: 500,
    })

    expect.soft(response.statusCode, response.body).toBe(409)
    expect.soft(response.json()).toMatchObject({
      code: 'seen-changed',
      messageCode: 'crossed-changed',
    })
    expect((await t.payments()).crossedHints).toMatchObject([
      {
        reminderPaymentId: notice.id,
        amountCents: 13045,
        remainderCents: 700,
        dismissed: false,
      },
    ])
  })

  it('D2: blendet den Hinweis mit aktuellen Werten aus', async () => {
    const { t, url } = await changedCrossedReminder()
    const response = await t.send('POST', url, {
      amountCents: 13045,
      remainderCents: 700,
    })

    expect(response.statusCode, response.body).toBe(200)
    expect((await t.payments()).crossedHints).toEqual([])
  })

  it('D3: verlangt beim Ausblenden des Hinweises einen Anfragekörper', async () => {
    const { t, notice, url } = await crossedReminder()
    const response = await t.send('POST', url)

    expect.soft(response.statusCode, response.body).toBe(400)
    expect((await t.payments()).crossedHints).toMatchObject([
      {
        reminderPaymentId: notice.id,
        amountCents: 12845,
        remainderCents: 500,
        dismissed: false,
      },
    ])
  })
})

async function expectWarningOnNewInvoice(t: Awaited<ReturnType<typeof setup>>) {
  const later = await t.analyzePayment(
    invoice(
      {
        sender_name: newSender,
        letter_date: '2026-11-01',
        invoice_number: 'RE-LIN-214',
      },
      { amount: '75.00', due_date: '2026-11-15' },
    ),
    '2026-11-22T09:00:00.000Z',
  )
  expect((await t.detail(later.documentId)).sender?.name).toBe(
    'Erfundener Lindenhof e. V.',
  )
  const payment = await t.payment(later.id)
  expect(payment).toMatchObject({ status: 'offen', iban: ibanA })
  expect(payment.ibanWarning).not.toBeNull()
}

describe('IBAN nach einem Absenderwechsel bei der Neuanalyse', () => {
  it('E1: markiert die IBAN einer bezahlt gebliebenen Zahlung als unsicher', async () => {
    const t = await setup()
    const bill = await t.analyzePayment(invoice())
    expect((await t.detail(bill.documentId)).sender?.name).toBe(
      'Erfundene Auenwerke GmbH',
    )
    const paid = await t.settle(bill.id)
    expect(paid.statusCode, paid.body).toBe(200)

    await t.reanalyze(bill.documentId, invoice({ sender_name: newSender }))

    expect((await t.detail(bill.documentId)).sender?.name).toBe(
      'Erfundener Lindenhof e. V.',
    )
    expect(await t.payment(bill.id)).toMatchObject({
      status: 'bezahlt',
      paidAt: '2026-10-20',
      amountCents: 12345,
      iban: ibanA,
    })
    expect
      .soft(t.getDocument(bill.documentId)?.uncertainFields)
      .toContain('payment.iban')
    // A second reading under the new sender does not check the account.
    await t.reanalyze(bill.documentId, invoice({ sender_name: newSender }))
    expect(await t.payment(bill.id)).toMatchObject({
      status: 'bezahlt',
      paidAt: '2026-10-20',
    })
    expect
      .soft(t.getDocument(bill.documentId)?.uncertainFields)
      .toContain('payment.iban')
    await expectWarningOnNewInvoice(t)
  })

  it('E2: markiert eine nur geprüfte IBAN der offen gebliebenen Zahlung wieder als unsicher', async () => {
    const t = await setup()
    const bill = await t.analyzePayment(
      invoice({ uncertain_fields: ['payment.iban'] }),
    )
    const before = await t.payment(bill.id)
    expect(before.uncertain).toContain('iban')
    const checked = await t.send('PUT', `/api/payments/${bill.id}`, {
      ...originalPayment,
      ...removalSeen(before),
      confirmed: ['iban'],
    })
    expect(checked.statusCode, checked.body).toBe(204)
    expect((await t.payment(bill.id)).uncertain).not.toContain('iban')

    await t.reanalyze(bill.documentId, {
      ...invoice({ sender_name: newSender }),
      payment: null,
    })

    expect((await t.detail(bill.documentId)).sender?.name).toBe(
      'Erfundener Lindenhof e. V.',
    )
    expect(await t.payment(bill.id)).toMatchObject({
      status: 'offen',
      amountCents: 12345,
      iban: ibanA,
    })
    expect
      .soft(t.getDocument(bill.documentId)?.uncertainFields)
      .toContain('payment.iban')
    // A second reading under the new sender does not check the account.
    await t.reanalyze(bill.documentId, {
      ...invoice({ sender_name: newSender }),
      payment: null,
    })
    expect
      .soft(t.getDocument(bill.documentId)?.uncertainFields)
      .toContain('payment.iban')
    await expectWarningOnNewInvoice(t)
  })

  it('E3: behält eine von Hand eingegebene IBAN ohne Unsicherheitsmarkierung', async () => {
    const t = await setup()
    const bill = await t.analyzePayment(
      invoice({ uncertain_fields: ['payment.iban'] }),
    )
    const before = await t.payment(bill.id)
    expect(before).toMatchObject({ iban: ibanA, uncertain: ['iban'] })
    const edited = await t.send('PUT', `/api/payments/${bill.id}`, {
      ...originalPayment,
      ...removalSeen(before),
      iban: ibanB,
    })
    expect(edited.statusCode, edited.body).toBe(204)

    await t.reanalyze(bill.documentId, {
      ...invoice({ sender_name: newSender }),
      payment: null,
    })

    expect((await t.detail(bill.documentId)).sender?.name).toBe(
      'Erfundener Lindenhof e. V.',
    )
    expect(await t.payment(bill.id)).toMatchObject({
      status: 'offen',
      amountCents: 12345,
      iban: ibanB,
    })
    expect(t.getDocument(bill.documentId)?.uncertainFields).not.toContain(
      'payment.iban',
    )
  })
})

async function checkedIbanAfterSenderChange() {
  const t = await setup()
  const bill = await t.analyzePayment(
    invoice({ uncertain_fields: ['payment.iban'] }),
  )
  const checked = await t.send('PUT', `/api/payments/${bill.id}`, {
    ...originalPayment,
    ...removalSeen(await t.payment(bill.id)),
    confirmed: ['iban'],
  })
  expect(checked.statusCode, checked.body).toBe(204)
  await t.reanalyze(bill.documentId, {
    ...invoice({ sender_name: newSender }),
    payment: null,
  })
  expect(t.getDocument(bill.documentId)?.uncertainFields).toContain(
    'payment.iban',
  )
  return { t, bill }
}

describe('Speichern nach einem Absenderwechsel', () => {
  it('E4: behält die IBAN-Markierung, wenn nur die Frist geändert wird', async () => {
    const { t, bill } = await checkedIbanAfterSenderChange()
    const before = await t.payment(bill.id)
    expect(before.uncertain).toContain('iban')
    const saved = await t.send('PUT', `/api/payments/${bill.id}`, {
      ...originalPayment,
      ...removalSeen(before),
      dueDate: '2026-12-31',
    })
    expect(saved.statusCode, saved.body).toBe(204)
    expect(await t.payment(bill.id)).toMatchObject({ dueDate: '2026-12-31' })
    expect(t.getDocument(bill.documentId)?.uncertainFields).toContain(
      'payment.iban',
    )
    expect((await t.payment(bill.id)).uncertain).toContain('iban')
    await expectWarningOnNewInvoice(t)
  })

  it('E5: nimmt die IBAN-Markierung weg, wenn die IBAN angehakt wird', async () => {
    const { t, bill } = await checkedIbanAfterSenderChange()
    const saved = await t.send('PUT', `/api/payments/${bill.id}`, {
      ...originalPayment,
      ...removalSeen(await t.payment(bill.id)),
      confirmed: ['iban'],
    })
    expect(saved.statusCode, saved.body).toBe(204)
    expect(t.getDocument(bill.documentId)?.uncertainFields).not.toContain(
      'payment.iban',
    )
    expect((await t.payment(bill.id)).uncertain).not.toContain('iban')
  })

  it('E6: nimmt die IBAN-Markierung weg, wenn die IBAN geändert wird', async () => {
    const { t, bill } = await checkedIbanAfterSenderChange()
    const saved = await t.send('PUT', `/api/payments/${bill.id}`, {
      ...originalPayment,
      ...removalSeen(await t.payment(bill.id)),
      iban: ibanB,
    })
    expect(saved.statusCode, saved.body).toBe(204)
    expect(await t.payment(bill.id)).toMatchObject({ iban: ibanB })
    expect(t.getDocument(bill.documentId)?.uncertainFields).not.toContain(
      'payment.iban',
    )
  })
})

describe('IBAN ohne erkannten Absender', () => {
  it('F1: zeigt die gelesene IBAN als zu prüfen', async () => {
    const t = await setup()
    const bill = await t.analyzePayment(invoice({ sender_name: null }))
    const payment = await t.payment(bill.id)

    expect(payment).toMatchObject({ letterSenderId: null, iban: ibanA })
    expect(payment.uncertain).toContain('iban')
  })

  it('F2: entfernt die Unsicherheitsmarkierung nach der Prüfung mit frischem Stempel', async () => {
    const t = await setup()
    const bill = await t.analyzePayment(invoice({ sender_name: null }))
    const before = await t.payment(bill.id)
    expect(before).toMatchObject({ letterSenderId: null, iban: ibanA })
    expect.soft(before.uncertain).toContain('iban')
    const checked = await t.send('PUT', `/api/payments/${bill.id}`, {
      ...originalPayment,
      ...removalSeen(before),
      confirmed: ['iban'],
    })

    expect.soft(checked.statusCode, checked.body).toBe(204)
    expect((await t.payment(bill.id)).uncertain).not.toContain('iban')
  })

  it('F3: lässt die sicher gelesene IBAN bei erkanntem Absender ohne Unsicherheitsmarkierung', async () => {
    const t = await setup()
    const bill = await t.analyzePayment(invoice())
    expect((await t.detail(bill.documentId)).sender?.name).toBe(
      'Erfundene Auenwerke GmbH',
    )
    const payment = await t.payment(bill.id)

    expect(payment.iban).toBe(ibanA)
    expect(payment.uncertain).not.toContain('iban')
  })
})
