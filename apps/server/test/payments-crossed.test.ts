import { expectedFrom, removalSeen } from './payment-seen-fixture.js'
import type {
  DocumentDetail,
  PaymentDetail,
  PaymentListResponse,
  PaymentSettle,
  PaymentSettleResponse,
} from '@postfuchs/shared'
import { expect, it, onTestFinished } from 'vitest'
import { requestReanalysis } from '../src/analysis/index.js'
import type { Extraction } from '../src/analysis/extraction-schema.js'
import { buildApp } from '../src/app.js'
import { analysisFixture } from './analysis-fixture.js'
import { apiClient } from './api-client.js'
import { message } from './fake-anthropic.js'
import { letters } from './letters/letters.js'

const invoice: Extraction = {
  ...letters.rechnung.expected,
  sender_name: 'Absender A',
  invoice_number: 'R-1',
  letter_date: '2026-10-20',
  payment: {
    ...letters.rechnung.expected.payment!,
    amount: '120.00',
    recipient: 'Absender A',
    reference: 'R-1',
    due_date: '2026-11-03',
  },
}

function reminder(
  amount = '125.00',
  principal: string | null = '120.00',
  overrides: Partial<Extraction> = {},
): Extraction {
  return {
    ...letters.mahnung.expected,
    sender_name: 'Absender A',
    invoice_number: 'R-1',
    letter_date: '2026-11-08',
    payment: {
      ...letters.mahnung.expected.payment!,
      amount,
      principal_amount: principal,
    },
    ...overrides,
  }
}

async function setup() {
  const f = analysisFixture()
  const app = buildApp(
    f.config,
    { enabled: false },
    {
      analysis: { start: false },
      now: () => new Date('2026-11-22T11:00:00Z'),
    },
  )
  onTestFinished(() => app.close())

  const { send, signUp } = apiClient(app)
  await signUp('mahnung.test', 'synthetic-account-password-1')

  async function analyse(
    extraction: Extraction,
    overrides?: Parameters<typeof f.seed>[1],
  ) {
    const letter =
      extraction.document_type === 'mahnung'
        ? letters.mahnung
        : letters.rechnung
    const document = f.seed(letter, overrides)
    f.fake.replies.push(message(extraction))
    await f.worker.runOnce()
    expect(f.getDocument(document.id)?.analysisStatus).toBe('complete')
    return { documentId: document.id, id: f.getPayment(document.id)!.id }
  }
  async function settle(id: number, overrides: Partial<PaymentSettle> = {}) {
    const response = await send('POST', '/api/payments/settle', {
      expected: await expectedFrom(send, [id]),
      ids: [id],
      status: 'bezahlt',
      paidAt: '2026-11-10',
      note: null,
      ...overrides,
    })
    expect(response.statusCode).toBe(200)
    return response.json<PaymentSettleResponse>()
  }
  async function read<T>(url: string) {
    const response = await send('GET', url)
    expect(response.statusCode, response.body).toBe(200)
    return response.json<T>()
  }
  return {
    f,
    analyse,
    settle,
    send,
    sendSignedOut: apiClient(app).send,
    list: () => read<PaymentListResponse>('/api/payments'),
    settledList: () =>
      read<PaymentListResponse>('/api/payments?ansicht=erledigt'),
    payment: (id: number) => read<PaymentDetail>(`/api/payments/${id}`),
    document: (id: number) => read<DocumentDetail>(`/api/documents/${id}`),
  }
}

async function crossed(extraction = reminder()) {
  const context = await setup()
  const bill = await context.analyse(invoice)
  const settlement = await context.settle(bill.id)
  const letter = await context.analyse(extraction)
  return {
    ...context,
    bill,
    letter,
    settlement,
    url: `/api/payments/${letter.id}/crossed`,
  }
}

it('shows the crossed reminder in the list, on the paid invoice and on the reminder letter', async () => {
  const ctx = await setup()
  const bill = await ctx.analyse(invoice)
  await ctx.settle(bill.id)
  expect((await ctx.list()).summary.totals).toEqual([])
  const letter = await ctx.analyse(reminder())

  const hint = {
    reminderPaymentId: letter.id,
    documentId: letter.documentId,
    letterDate: '2026-11-08',
    amountCents: 12500,
    currency: 'EUR',
    paidCents: 12000,
    remainderCents: 500,
    invoiceNumberMatches: true,
    dismissed: false,
    paid: [
      {
        paymentId: bill.id,
        documentId: bill.documentId,
        status: 'bezahlt',
        amountCents: 12000,
        currency: 'EUR',
        paidAt: '2026-11-10',
        settledAt: '2026-11-22 11:00:00.000',
        paidCents: 12000,
      },
    ],
  }
  const list = await ctx.list()
  expect(list.crossedHints).toEqual([hint])
  expect(list.items).toEqual([])
  expect(list.summary).toMatchObject({ openCount: 0, totals: [] })
  expect(await ctx.payment(letter.id)).toMatchObject({
    status: 'ersetzt',
    crossedHint: null,
    crossedOpened: false,
  })
  expect((await ctx.payment(bill.id)).crossedHint).toEqual(hint)
  expect((await ctx.document(letter.documentId)).crossedHint).toEqual(hint)
  expect((await ctx.document(bill.documentId)).crossedHint).toBeNull()
})

it('keeps a crossed EUR reminder visible and openable beside an open USD invoice in the same case', async () => {
  const ctx = await crossed()
  const { caseId } = await ctx.payment(ctx.bill.id)
  const dollars = await ctx.analyse({
    ...invoice,
    payment: { ...invoice.payment!, currency: 'USD' },
  })
  const assigned = await ctx.send(
    'PUT',
    `/api/documents/${dollars.documentId}/case`,
    { caseId },
  )
  expect(assigned.statusCode).toBe(200)
  expect(await ctx.payment(dollars.id)).toMatchObject({
    caseId,
    status: 'offen',
    currency: 'USD',
  })

  const hint = {
    reminderPaymentId: ctx.letter.id,
    currency: 'EUR',
    remainderCents: 500,
  }
  expect((await ctx.list()).crossedHints).toMatchObject([hint])
  expect((await ctx.payment(ctx.bill.id)).crossedHint).toMatchObject(hint)
  expect((await ctx.document(ctx.letter.documentId)).crossedHint).toMatchObject(
    hint,
  )

  const opened = await ctx.send('POST', ctx.url, {
    amountCents: 12500,
    remainderCents: 500,
  })
  expect(opened.statusCode).toBe(200)
  expect((await ctx.list()).summary.totals).toEqual([
    { currency: 'EUR', amountCents: 500 },
    { currency: 'USD', amountCents: 12000 },
  ])
})

it('keeps the hint on a letter removed from its payment case', async () => {
  const ctx = await crossed()
  expect(
    (
      await ctx.send('PUT', `/api/documents/${ctx.letter.documentId}/case`, {
        caseId: null,
      })
    ).statusCode,
  ).toBe(200)
  const hint = {
    reminderPaymentId: ctx.letter.id,
    documentId: ctx.letter.documentId,
    amountCents: 12500,
    remainderCents: 500,
  }
  expect((await ctx.list()).crossedHints).toMatchObject([hint])
  expect(await ctx.document(ctx.letter.documentId)).toMatchObject({
    case: null,
    crossedHint: hint,
  })
})

it('opens and counts 500 cents, then undoes the opening and clears the confirmation', async () => {
  const ctx = await crossed()
  const opened = await ctx.send('POST', ctx.url, {
    amountCents: 12500,
    remainderCents: 500,
  })
  expect(opened.statusCode).toBe(200)
  expect(opened.json()).toEqual({ id: ctx.letter.id })
  expect(await ctx.payment(ctx.letter.id)).toMatchObject({
    status: 'offen',
    payableCents: 500,
    crossedOpened: true,
    crossedHint: null,
    remainder: { remainderCents: 500, current: true },
  })
  expect(await ctx.document(ctx.letter.documentId)).toMatchObject({
    crossedOpened: true,
    crossedHint: null,
    payments: [{ id: ctx.letter.id, status: 'offen', amountCents: 500 }],
  })
  expect(await ctx.list()).toMatchObject({
    crossedHints: [],
    items: [{ id: ctx.letter.id, payableCents: 500 }],
    summary: { openCount: 1, totals: [{ currency: 'EUR', amountCents: 500 }] },
  })

  expect((await ctx.send('DELETE', ctx.url)).statusCode).toBe(200)
  expect(await ctx.payment(ctx.letter.id)).toMatchObject({
    status: 'ersetzt',
    crossedOpened: false,
    remainder: null,
  })
  expect((await ctx.document(ctx.letter.documentId)).crossedOpened).toBe(false)
  expect(ctx.f.getPayment(ctx.letter.documentId)).toMatchObject({
    remainderCents: null,
    remainderConfirmedAt: null,
  })
  expect(await ctx.list()).toMatchObject({
    crossedHints: [{ reminderPaymentId: ctx.letter.id, remainderCents: 500 }],
    items: [],
    summary: { openCount: 0, totals: [] },
  })
})

it('rejects an outdated remainder of 400 cents without changing the reminder', async () => {
  const ctx = await crossed()
  const response = await ctx.send('POST', ctx.url, {
    amountCents: 12500,
    remainderCents: 400,
  })
  expect(response.statusCode).toBe(409)
  expect(response.json()).toMatchObject({
    code: 'seen-changed',
    messageCode: 'crossed-changed',
    message: expect.stringContaining('Mahnung'),
  })
  expect(ctx.f.getPayment(ctx.letter.documentId)).toMatchObject({
    status: 'ersetzt',
    crossedOpenedAt: null,
    remainderCents: null,
    remainderConfirmedAt: null,
  })
  expect(await ctx.list()).toMatchObject({
    crossedHints: [{ reminderPaymentId: ctx.letter.id, remainderCents: 500 }],
    items: [],
    summary: { openCount: 0, totals: [] },
  })
})

it('rejects opening a reminder held back by an Altbestand copy', async () => {
  const ctx = await crossed()
  const copy = await ctx.analyse(
    reminder('125.00', '120.00', { letter_date: '2026-11-01' }),
    { legacy: true },
  )
  const caseId = (await ctx.payment(ctx.letter.id)).caseId
  expect((await ctx.payment(copy.id)).caseId).toBe(caseId)
  const hint = {
    reminderPaymentId: ctx.letter.id,
    amountCents: 12500,
    remainderCents: 500,
  }
  expect((await ctx.list()).crossedHints).toMatchObject([hint])

  expect(
    (
      await ctx.send('POST', ctx.url, {
        amountCents: 12500,
        remainderCents: 500,
      })
    ).statusCode,
  ).toBe(409)
  expect(ctx.f.getPayment(ctx.letter.documentId)).toMatchObject({
    status: 'ersetzt',
    crossedOpenedAt: null,
    remainderCents: null,
  })
  expect((await ctx.list()).crossedHints).toMatchObject([hint])
})

it('keeps a hint dismissed through reanalysis and shows it again after restoring it', async () => {
  const ctx = await crossed()
  const dismissUrl = `${ctx.url}/dismiss`
  expect(
    (
      await ctx.send('POST', dismissUrl, {
        amountCents: 12500,
        remainderCents: 500,
      })
    ).statusCode,
  ).toBe(200)
  expect((await ctx.list()).crossedHints).toEqual([])
  expect((await ctx.payment(ctx.bill.id)).crossedHint).toBeNull()
  expect((await ctx.document(ctx.letter.documentId)).crossedHint).toMatchObject(
    {
      dismissed: true,
      remainderCents: 500,
    },
  )

  expect(requestReanalysis(ctx.f.db, ctx.letter.documentId)).toBe(true)
  ctx.f.fake.replies.push(message(reminder()))
  await ctx.f.worker.runOnce()
  expect(ctx.f.getDocument(ctx.letter.documentId)?.analysisStatus).toBe(
    'complete',
  )
  expect((await ctx.list()).crossedHints).toEqual([])
  expect((await ctx.document(ctx.letter.documentId)).crossedHint).toMatchObject(
    {
      dismissed: true,
      remainderCents: 500,
    },
  )

  expect((await ctx.send('DELETE', dismissUrl)).statusCode).toBe(200)
  expect((await ctx.list()).crossedHints).toMatchObject([
    { reminderPaymentId: ctx.letter.id, dismissed: false, remainderCents: 500 },
  ])
})

it('shows no hint when the reminder asks for 120 or 110 euros', async () => {
  for (const amount of ['120.00', '110.00']) {
    const ctx = await setup()
    const bill = await ctx.analyse(invoice)
    await ctx.settle(bill.id)
    const letter = await ctx.analyse(reminder(amount))
    expect((await ctx.list()).crossedHints).toEqual([])
    expect((await ctx.document(letter.documentId)).crossedHint).toBeNull()
  }
})

it('opens the full 12500 cents when the crossed reminder names no principal', async () => {
  const ctx = await setup()
  const bill = await ctx.analyse(invoice)
  await ctx.settle(bill.id)
  const letter = await ctx.analyse(reminder('125.00', null))
  expect((await ctx.list()).crossedHints).toMatchObject([
    { reminderPaymentId: letter.id, remainderCents: null },
  ])
  expect(
    (
      await ctx.send('POST', `/api/payments/${letter.id}/crossed`, {
        amountCents: 12500,
        remainderCents: null,
      })
    ).statusCode,
  ).toBe(200)
  expect(await ctx.payment(letter.id)).toMatchObject({
    status: 'offen',
    payableCents: 12500,
    crossedOpened: true,
    remainder: null,
  })
  expect(await ctx.list()).toMatchObject({
    crossedHints: [],
    summary: {
      openCount: 1,
      totals: [{ currency: 'EUR', amountCents: 12500 }],
    },
  })
})

it('opens a reminder dated after the payment without a crossed hint', async () => {
  const ctx = await setup()
  const bill = await ctx.analyse(invoice)
  await ctx.settle(bill.id)
  const letter = await ctx.analyse(
    reminder('125.00', '120.00', { letter_date: '2026-11-12' }),
  )
  expect((await ctx.list()).crossedHints).toEqual([])
  expect(await ctx.payment(letter.id)).toMatchObject({
    status: 'offen',
    crossedOpened: false,
  })
})

it('drops the crossed hint when a second reminder opens the case', async () => {
  const ctx = await crossed()
  expect((await ctx.list()).crossedHints).toHaveLength(1)
  const second = await ctx.analyse(
    reminder('130.00', '120.00', {
      letter_date: '2026-11-20',
      payment: {
        ...letters.mahnung2.expected.payment!,
        amount: '130.00',
        principal_amount: '120.00',
      },
    }),
  )
  expect((await ctx.list()).crossedHints).toEqual([])
  expect(await ctx.payment(second.id)).toMatchObject({
    status: 'offen',
    amountCents: 13000,
  })
  expect((await ctx.document(ctx.letter.documentId)).crossedHint).toBeNull()
})

it('allows undoing an opening after a newer reminder supersedes it', async () => {
  const ctx = await crossed()
  expect(
    (
      await ctx.send('POST', ctx.url, {
        amountCents: 12500,
        remainderCents: 500,
      })
    ).statusCode,
  ).toBe(200)
  const second = await ctx.analyse(
    reminder('130.00', '120.00', { letter_date: '2026-11-20' }),
  )
  expect(await ctx.payment(ctx.letter.id)).toMatchObject({
    status: 'ersetzt',
    crossedOpened: true,
  })
  expect((await ctx.document(ctx.letter.documentId)).crossedOpened).toBe(true)
  expect((await ctx.send('DELETE', ctx.url)).statusCode).toBe(200)
  expect((await ctx.document(ctx.letter.documentId)).crossedOpened).toBe(false)
  expect(await ctx.payment(second.id)).toMatchObject({
    status: 'offen',
    payableCents: 13000,
  })
})

it('hides the hint in the trash, restores it, and keeps it when the invoice is trashed', async () => {
  const ctx = await crossed()
  expect(
    (await ctx.send('POST', '/api/trash', { ids: [ctx.letter.documentId] }))
      .statusCode,
  ).toBe(200)
  expect((await ctx.list()).crossedHints).toEqual([])
  expect(
    (
      await ctx.send('POST', '/api/trash/restore', {
        ids: [ctx.letter.documentId],
      })
    ).statusCode,
  ).toBe(200)
  expect((await ctx.list()).crossedHints).toMatchObject([
    { reminderPaymentId: ctx.letter.id, remainderCents: 500 },
  ])
  expect(
    (await ctx.send('POST', '/api/trash', { ids: [ctx.bill.documentId] }))
      .statusCode,
  ).toBe(200)
  expect((await ctx.list()).crossedHints).toMatchObject([
    {
      reminderPaymentId: ctx.letter.id,
      remainderCents: 500,
      paid: [{ paymentId: ctx.bill.id, documentId: null, paidCents: 12000 }],
    },
  ])
})

it('shows no crossed hint for a reminder from Altbestand', async () => {
  const ctx = await setup()
  const bill = await ctx.analyse(invoice)
  await ctx.settle(bill.id)
  const letter = await ctx.analyse(reminder(), { legacy: true })
  expect((await ctx.list()).crossedHints).toEqual([])
  expect((await ctx.document(letter.documentId)).crossedHint).toBeNull()
})

it('shows exactly one hint for two copies of the same reminder', async () => {
  const ctx = await crossed()
  await ctx.analyse(reminder())
  expect((await ctx.list()).crossedHints).toMatchObject([
    { amountCents: 12500, letterDate: '2026-11-08', remainderCents: 500 },
  ])
})

it('drops the hint after undoing the invoice settlement', async () => {
  const ctx = await crossed()
  expect(
    (
      await ctx.send('POST', '/api/payments/reopen', {
        ids: [ctx.bill.id],
        settledAt: ctx.settlement.settledAt,
      })
    ).statusCode,
  ).toBe(200)
  expect((await ctx.list()).crossedHints).toEqual([])
  expect((await ctx.document(ctx.letter.documentId)).crossedHint).toBeNull()
})

it('refuses to undo opening after the crossed reminder was paid', async () => {
  const ctx = await crossed()
  expect(
    (
      await ctx.send('POST', ctx.url, {
        amountCents: 12500,
        remainderCents: 500,
      })
    ).statusCode,
  ).toBe(200)
  await ctx.settle(ctx.letter.id, {
    paidAt: '2026-11-22',
  })
  expect((await ctx.send('DELETE', ctx.url)).statusCode).toBe(409)
  expect(await ctx.payment(ctx.letter.id)).toMatchObject({
    status: 'bezahlt',
    payableCents: 500,
    crossedOpened: false,
  })
  expect((await ctx.document(ctx.letter.documentId)).crossedOpened).toBe(false)
})

it('undoes opening after a manual correction and retains the 500-cent confirmation', async () => {
  const ctx = await crossed()
  expect(
    (
      await ctx.send('POST', ctx.url, {
        amountCents: 12500,
        remainderCents: 500,
      })
    ).statusCode,
  ).toBe(200)
  const response = await ctx.send('PUT', `/api/payments/${ctx.letter.id}`, {
    stamp: (await ctx.payment(ctx.letter.id)).stamp,
    amountCents: 12500,
    principalCents: 12000,
    currency: 'EUR',
    recipient: 'Absender A – Buchhaltung',
    iban: 'DE89370400440532013000',
    referenceText: null,
    dueDate: '2026-11-12',
    invoiceNumber: 'R-1',
  })
  expect(response.statusCode).toBe(204)
  expect((await ctx.send('DELETE', ctx.url)).statusCode).toBe(200)
  expect(await ctx.payment(ctx.letter.id)).toMatchObject({
    status: 'ersetzt',
    crossedOpened: false,
    recipient: 'Absender A – Buchhaltung',
  })
  expect(ctx.f.getPayment(ctx.letter.documentId)?.remainderCents).toBe(500)
})

it('shows no crossed hint for an invoice marked as nothing to pay', async () => {
  const ctx = await setup()
  const bill = await ctx.analyse(invoice)
  await ctx.settle(bill.id, { status: 'nicht_zu_bezahlen', paidAt: null })
  const letter = await ctx.analyse(reminder())
  expect((await ctx.list()).crossedHints).toEqual([])
  expect((await ctx.document(letter.documentId)).crossedHint).toBeNull()
})

it('shows a hint without an invoice number and suggests 500 cents only with a certain letter date', async () => {
  for (const [uncertainFields, remainderCents] of [
    [[], 500],
    [['letter_date'], null],
  ] as const) {
    const ctx = await setup()
    const bill = await ctx.analyse(invoice)
    await ctx.settle(bill.id)
    const letter = await ctx.analyse(
      reminder('125.00', '120.00', {
        invoice_number: null,
        uncertain_fields: [...uncertainFields],
      }),
    )
    expect((await ctx.list()).crossedHints).toMatchObject([
      {
        reminderPaymentId: letter.id,
        letterDate: '2026-11-08',
        remainderCents,
        invoiceNumberMatches: false,
      },
    ])
  }
})

it('shows a 500-cent hint for an invoice paid by transfer on November 10', async () => {
  const ctx = await setup()
  const bill = await ctx.analyse(invoice)
  const { transferId } = await ctx.settle(bill.id, {
    transfer: { amountCents: 12000, iban: 'DE89370400440532013000' },
  })
  expect(transferId).toEqual(expect.any(Number))
  const letter = await ctx.analyse(reminder())
  expect((await ctx.list()).crossedHints).toMatchObject([
    {
      reminderPaymentId: letter.id,
      remainderCents: 500,
      paid: [
        {
          paymentId: bill.id,
          paidAt: '2026-11-10',
          transfer: { id: transferId },
        },
      ],
    },
  ])
})

it('drops the hint when the user removes the reminder payment', async () => {
  const ctx = await crossed()
  expect(
    (
      await ctx.send(
        'DELETE',
        `/api/payments/${ctx.letter.id}`,
        removalSeen(await ctx.payment(ctx.letter.id)),
      )
    ).statusCode,
  ).toBe(204)
  expect((await ctx.list()).crossedHints).toEqual([])
  expect(await ctx.document(ctx.letter.documentId)).toMatchObject({
    crossedHint: null,
    crossedOpened: false,
    paymentDismissed: true,
  })
})

it('requires sign-in and CSRF for all crossed reminder actions', async () => {
  const ctx = await crossed()
  for (const [method, url, payload] of [
    ['POST', ctx.url, { amountCents: 12500, remainderCents: 500 }],
    ['DELETE', ctx.url, undefined],
    ['POST', `${ctx.url}/dismiss`, { amountCents: 12500, remainderCents: 500 }],
    ['DELETE', `${ctx.url}/dismiss`, undefined],
  ] as const) {
    expect((await ctx.sendSignedOut(method, url, payload)).statusCode).toBe(401)
    expect((await ctx.send(method, url, payload, null)).statusCode).toBe(403)
    expect(
      (
        await ctx.send(
          method,
          url.replace(`/${ctx.letter.id}/`, '/999999/'),
          payload,
        )
      ).statusCode,
    ).toBe(404)
  }
  for (const payload of [
    { amountCents: 12500, remainderCents: 500.5 },
    { amountCents: '12500', remainderCents: 500 },
    { amountCents: 12500 },
  ]) {
    expect((await ctx.send('POST', ctx.url, payload)).statusCode).toBe(400)
  }
  expect((await ctx.list()).crossedHints).toMatchObject([
    { reminderPaymentId: ctx.letter.id, remainderCents: 500, dismissed: false },
  ])
})

it('forgets an opening when the reminder moves into and out of Altbestand', async () => {
  const ctx = await crossed()
  expect(
    (
      await ctx.send('POST', ctx.url, {
        amountCents: 12500,
        remainderCents: 500,
      })
    ).statusCode,
  ).toBe(200)
  const legacyUrl = `/api/documents/${ctx.letter.documentId}/legacy`
  expect((await ctx.send('PUT', legacyUrl, { legacy: true })).statusCode).toBe(
    200,
  )
  expect((await ctx.send('PUT', legacyUrl, { legacy: false })).statusCode).toBe(
    200,
  )
  expect(await ctx.payment(ctx.letter.id)).toMatchObject({
    status: 'ersetzt',
    crossedOpened: false,
  })
  expect(ctx.f.getPayment(ctx.letter.documentId)).toMatchObject({
    crossedOpenedAt: null,
    remainderCents: null,
    remainderConfirmedAt: null,
  })
  expect(await ctx.list()).toMatchObject({
    items: [],
    crossedHints: [{ reminderPaymentId: ctx.letter.id, remainderCents: 500 }],
  })
})

it('keeps the paid 500 cents when the reminder moves into Altbestand', async () => {
  const ctx = await crossed()
  expect(
    (
      await ctx.send('POST', ctx.url, {
        amountCents: 12500,
        remainderCents: 500,
      })
    ).statusCode,
  ).toBe(200)
  await ctx.settle(ctx.letter.id, {
    paidAt: '2026-11-20',
  })
  const legacyUrl = `/api/documents/${ctx.letter.documentId}/legacy`
  expect((await ctx.send('PUT', legacyUrl, { legacy: true })).statusCode).toBe(
    200,
  )

  expect(ctx.f.getPayment(ctx.letter.documentId)).toMatchObject({
    status: 'bezahlt',
    remainderCents: 500,
  })
  const paid = { id: ctx.letter.id, status: 'bezahlt', payableCents: 500 }
  expect(await ctx.payment(ctx.letter.id)).toMatchObject(paid)
  expect((await ctx.settledList()).items).toContainEqual(
    expect.objectContaining(paid),
  )
})

it('does not keep an opened reminder open in another case it is moved to', async () => {
  const ctx = await crossed()
  const other = await ctx.analyse({
    ...invoice,
    invoice_number: 'R-2',
    letter_date: '2026-10-25',
    payment: { ...invoice.payment!, reference: 'R-2' },
  })
  await ctx.settle(other.id, { paidAt: '2026-11-15' })
  expect(
    (
      await ctx.send('POST', ctx.url, {
        amountCents: 12500,
        remainderCents: 500,
      })
    ).statusCode,
  ).toBe(200)
  const target = (await ctx.payment(other.id)).caseId
  expect(
    (
      await ctx.send('PUT', `/api/documents/${ctx.letter.documentId}/case`, {
        caseId: target,
      })
    ).statusCode,
  ).toBe(200)
  // Dated before the payment of 15.11 in the new case, the reminder stays
  // closed there; it names another invoice number, so no amount.
  expect(await ctx.payment(ctx.letter.id)).toMatchObject({
    caseId: target,
    status: 'ersetzt',
    crossedOpened: false,
  })
  expect(await ctx.list()).toMatchObject({
    items: [],
    crossedHints: [{ reminderPaymentId: ctx.letter.id, remainderCents: null }],
  })
})

it('counts all 12500 cents when the opened remainder moves to another case', async () => {
  const ctx = await crossed(
    reminder('125.00', '120.00', {
      invoice_number: null,
      uncertain_fields: [],
    }),
  )
  expect(
    (
      await ctx.send('POST', ctx.url, {
        amountCents: 12500,
        remainderCents: 500,
      })
    ).statusCode,
  ).toBe(200)
  const opened = await ctx.payment(ctx.letter.id)
  expect(opened).toMatchObject({
    status: 'offen',
    payableCents: 500,
    remainder: { current: true },
  })
  const other = await ctx.analyse({
    ...invoice,
    invoice_number: 'R-2',
    letter_date: '2026-10-25',
    payment: { ...invoice.payment!, reference: 'R-2' },
  })
  await ctx.settle(other.id, { paidAt: '2026-11-05' })
  const target = (await ctx.payment(other.id)).caseId
  expect(target).not.toBe(opened.caseId)
  expect(
    (
      await ctx.send('PUT', `/api/documents/${ctx.letter.documentId}/case`, {
        caseId: target,
      })
    ).statusCode,
  ).toBe(200)
  expect(await ctx.payment(ctx.letter.id)).toMatchObject({
    caseId: target,
    status: 'offen',
    payableCents: 12500,
    remainder: { current: false },
  })
})

it('shows no second hint while an earlier crossed reminder is open', async () => {
  const ctx = await setup()
  const bill = await ctx.analyse(invoice)
  await ctx.settle(bill.id)
  const first = await ctx.analyse(
    reminder('125.00', '120.00', { letter_date: '2026-11-05' }),
  )
  expect(
    (
      await ctx.send('POST', `/api/payments/${first.id}/crossed`, {
        amountCents: 12500,
        remainderCents: 500,
      })
    ).statusCode,
  ).toBe(200)
  await ctx.analyse(reminder('130.00', '120.00', { letter_date: '2026-11-09' }))
  expect(await ctx.list()).toMatchObject({
    crossedHints: [],
    items: [{ id: first.id, payableCents: 500 }],
    summary: { openCount: 1, totals: [{ currency: 'EUR', amountCents: 500 }] },
  })
})
