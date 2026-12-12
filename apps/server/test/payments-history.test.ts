import { expectedFrom, removalSeen } from './payment-seen-fixture.js'
import { testSetupCode } from './fixtures.js'
import { Writable } from 'node:stream'
import type {
  HistoryResponse,
  PaymentCreate,
  PaymentDetail,
  PaymentRemove,
  PaymentUpdate,
} from '@postfuchs/shared'
import { expect, it, onTestFinished } from 'vitest'
import type { Extraction } from '../src/analysis/extraction-schema.js'
import { buildApp } from '../src/app.js'
import { Secret } from '../src/config.js'
import { sweepTrash } from '../src/trash/trash.js'
import { analysisFixture, dummyKey } from './analysis-fixture.js'
import { apiClient, shownAiSettings } from './api-client.js'
import { message } from './fake-anthropic.js'
import { letters } from './letters/letters.js'
import { taskApi } from './tasks-fixture.js'

const serverTime = '2026-11-23T11:00:00.000Z'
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

const storedManual = {
  ...manualPayment,
  currency: 'EUR',
  recipient: 'Stadtwerke Musterstadt',
  iban: 'DE89370400440532013000',
}
const correctedPayment = {
  ...storedManual,
  amountCents: 13050,
  recipient: 'Wasserwerk Beispielstadt',
  dueDate: '2026-12-22',
}
const createdText =
  'Zahlung von Hand angelegt: 123,45 € an „Stadtwerke Musterstadt“, fällig am 15.12.2026, IBAN DE89 … 3000.'
const correctedText =
  'Zahlung geändert: Betrag 123,45 € → 130,50 €; Empfänger „Stadtwerke Musterstadt“ → „Wasserwerk Beispielstadt“; fällig am 15.12.2026 → 22.12.2026.'

const invoice = {
  ...letters.rechnung.expected,
  payment: {
    ...letters.rechnung.expected.payment!,
    amount: '100.00',
    reference: 'Kd 4711',
    due_date: '2026-12-01',
  },
} satisfies Extraction
const analyzedPayment = {
  ...storedManual,
  amountCents: 10000,
  recipient: 'Stadtwerke Musterstadt GmbH',
  dueDate: '2026-12-01',
  invoiceNumber: 'RE-2026-0815',
}

async function setup(logs?: string[]) {
  const f = analysisFixture()
  f.setTime(serverTime)
  const app = buildApp(
    {
      ...f.config,
      anthropicApiKey: new Secret(dummyKey),
      logLevel: logs ? 'trace' : f.config.logLevel,
    },
    { enabled: false },
    {
      now: () => new Date(serverTime),
      analysis: { fetch: f.fake.fetch, start: false },
      logStream:
        logs &&
        new Writable({
          write(chunk, _encoding, done) {
            logs.push(String(chunk))
            done()
          },
        }),
    },
  )
  onTestFinished(() => app.close())
  if (logs) {
    // Fastify's automatic request logs are disabled. Verify this stream
    // receives a log for each operation without logging the request body.
    app.addHook('onResponse', async (request) => {
      request.log.info(
        { method: request.method },
        'payment history test response',
      )
    })
  }
  await app.ready()
  const client = apiClient(app)
  const { send } = client
  const { detail } = taskApi(client)
  await client.session()
  const signedIn = await send('POST', '/api/auth/setup', {
    setupCode: testSetupCode,
    username: 'zahlung.verlauf',
    password: 'synthetic-payment-history-password-1',
    displayName: 'Testkonto Fuchsbau',
  })
  expect(signedIn.statusCode, signedIn.body).toBe(200)
  await client.session()

  async function request(
    method: Parameters<typeof send>[0],
    path: string,
    status: number,
    payload?: Parameters<typeof send>[2],
  ) {
    const response = await send(method, path, payload)
    expect(response.statusCode, response.body).toBe(status)
    return response
  }

  async function runAnalysis(documentId: number, extraction: Extraction) {
    f.fake.replies.push(message(extraction))
    expect(await f.worker.runOnce()).toBe(1)
    expect((await detail(documentId)).analysisStatus).toBe('complete')
  }

  async function analyze(extraction: Extraction = letters.info.expected) {
    const { id } = f.seed(extraction.payment ? letters.rechnung : letters.info)
    await runAnalysis(id, extraction)
    return id
  }

  async function reanalyze(documentId: number, extraction: Extraction) {
    await request('POST', `/api/documents/${documentId}/reanalyze`, 200, {
      settings: await shownAiSettings(send),
      revision: f.shown(documentId),
    })
    await runAnalysis(documentId, extraction)
  }

  async function create(documentId: number) {
    const response = await request(
      'POST',
      `/api/documents/${documentId}/payment`,
      201,
      manualPayment,
    )
    const { id } = response.json<{ id: number }>()
    expect(id).toBeTypeOf('number')
    return id
  }

  async function analyzedPaymentId(documentId: number) {
    const { payments } = await detail(documentId)
    expect(payments).toMatchObject([{ documentId }])
    return payments[0]!.id
  }

  async function history(scope: string) {
    const response = await request('GET', `/api/${scope}/history`, 200)
    return response.json<HistoryResponse>().entries
  }

  async function paymentTexts(documentId: number) {
    return (await history(`documents/${documentId}`))
      .filter(({ kind }) => kind === 'zahlung')
      .map(({ text }) => text)
  }

  async function settle(id: number) {
    await request('POST', '/api/payments/settle', 200, {
      ids: [id],
      expected: await expectedFrom(send, [id]),
      status: 'bezahlt',
      paidAt: '2026-11-20',
      note: null,
    })
  }

  return {
    analyze,
    reanalyze,
    create,
    analyzedPaymentId,
    history,
    paymentTexts,
    settle,
    request,
    update: (id: number, input: PaymentUpdate) =>
      request('PUT', `/api/payments/${id}`, 204, input),
    remove: (id: number, body: PaymentRemove) =>
      request('DELETE', `/api/payments/${id}`, 204, body),
    async payment(id: number) {
      return (
        await request('GET', `/api/payments/${id}`, 200)
      ).json<PaymentDetail>()
    },
    sweep() {
      return sweepTrash(
        f,
        f.config.archiveDir,
        new Date('2026-12-24T11:00:00.000Z'),
        app.log,
      )
    },
    sqlite: f.sqlite,
  }
}

it('records exactly one manual creation with the display name, server time and masked IBAN', async () => {
  const t = await setup()
  const documentId = await t.analyze()
  await t.create(documentId)

  const history = await t.history(`documents/${documentId}`)
  expect(history.filter(({ kind }) => kind === 'zahlung')).toMatchObject([
    {
      letter: { id: documentId },
      kind: 'zahlung',
      text: createdText,
      event: {
        event: 'payment-created',
        params: {
          amountCents: 12345,
          currency: 'EUR',
          recipient: 'Stadtwerke Musterstadt',
          dueDate: '2026-12-15',
          iban: 'DE89 … 3000',
        },
      },
      createdBy: 'Testkonto Fuchsbau',
      occurredAt: '2026-11-23T11:00:00.000Z',
    },
  ])
  const texts = history.map(({ text }) => text).join('\n')
  expect(texts).not.toContain('DE89370400440532013000')
  expect(texts).not.toContain('DE89 3704 0044 0532 0130 00')
})

it('records the old and new amount, recipient and due date in one entry', async () => {
  const t = await setup()
  const documentId = await t.analyze()
  const id = await t.create(documentId)

  await t.update(id, {
    ...correctedPayment,
    stamp: (await t.payment(id)).stamp,
  })

  expect(await t.paymentTexts(documentId)).toEqual([correctedText, createdText])
  expect((await t.history(`documents/${documentId}`))[0]).toMatchObject({
    text: correctedText,
    event: {
      event: 'payment-changed',
      params: {
        changes: [
          {
            field: 'amount',
            from: 12345,
            to: 13050,
            fromCurrency: 'EUR',
            toCurrency: 'EUR',
          },
          {
            field: 'recipient',
            from: 'Stadtwerke Musterstadt',
            to: 'Wasserwerk Beispielstadt',
          },
          { field: 'due_date', from: '2026-12-15', to: '2026-12-22' },
        ],
        checked: [],
      },
    },
  })
})

it('adds no payment entry when saving the seen values with no fields checked', async () => {
  const t = await setup()
  const documentId = await t.analyze({
    ...invoice,
    uncertain_fields: ['payment.amount'],
  })
  const id = await t.analyzedPaymentId(documentId)
  expect((await t.payment(id)).uncertain).toContain('amount')

  await t.update(id, {
    ...analyzedPayment,
    stamp: (await t.payment(id)).stamp,
    confirmed: [],
  })

  expect(await t.paymentTexts(documentId)).toEqual([])
  expect((await t.payment(id)).uncertain).toContain('amount')
})

it('records just the checked fields of an analyzed payment', async () => {
  const t = await setup()
  const documentId = await t.analyze({
    ...invoice,
    uncertain_fields: ['payment.amount', 'payment.due_date'],
  })
  const id = await t.analyzedPaymentId(documentId)
  expect((await t.payment(id)).uncertain).toEqual(['amount', 'due_date'])

  await t.update(id, {
    ...analyzedPayment,
    stamp: (await t.payment(id)).stamp,
    confirmed: ['due_date', 'amount'],
  })

  expect(await t.paymentTexts(documentId)).toEqual([
    'Zahlung geprüft: Betrag, Fälligkeit.',
  ])
  expect((await t.history(`documents/${documentId}`))[0]).toMatchObject({
    text: 'Zahlung geprüft: Betrag, Fälligkeit.',
    event: {
      event: 'payment-checked',
      params: { checked: ['amount', 'due_date'] },
    },
  })
  expect((await t.payment(id)).uncertain).toEqual([])
  // Ticked again: already checked, so nothing new for the history.
  await t.update(id, {
    ...analyzedPayment,
    stamp: (await t.payment(id)).stamp,
    confirmed: ['due_date', 'amount'],
  })
  expect(await t.paymentTexts(documentId)).toEqual([
    'Zahlung geprüft: Betrag, Fälligkeit.',
  ])
})

it('records manual removal and keeps the original creation and correction texts', async () => {
  const t = await setup()
  const documentId = await t.analyze()
  const id = await t.create(documentId)
  await t.update(id, {
    ...correctedPayment,
    stamp: (await t.payment(id)).stamp,
  })

  await t.remove(id, removalSeen(await t.payment(id)))

  const removed = await t.request('GET', `/api/payments/${id}`, 404)
  expect(removed.json().code).toBe('payment-not-found')
  expect(await t.paymentTexts(documentId)).toEqual([
    'Zahlung entfernt: 130,50 € an „Wasserwerk Beispielstadt“.',
    correctedText,
    createdText,
  ])
  expect((await t.history(`documents/${documentId}`))[0]).toMatchObject({
    text: 'Zahlung entfernt: 130,50 € an „Wasserwerk Beispielstadt“.',
    event: {
      event: 'payment-removed',
      params: {
        amountCents: 13050,
        currency: 'EUR',
        recipient: 'Wasserwerk Beispielstadt',
      },
    },
  })
})

it('preserves the first correction text after a second correction', async () => {
  const t = await setup()
  const documentId = await t.analyze()
  const id = await t.create(documentId)
  await t.update(id, {
    ...correctedPayment,
    stamp: (await t.payment(id)).stamp,
  })
  expect(await t.paymentTexts(documentId)).toEqual([correctedText, createdText])

  await t.update(id, {
    ...correctedPayment,
    amountCents: 14075,
    stamp: (await t.payment(id)).stamp,
  })

  expect(await t.paymentTexts(documentId)).toEqual([
    'Zahlung geändert: Betrag 130,50 € → 140,75 €.',
    correctedText,
    createdText,
  ])
})

it('adds no payment entry on analysis, reanalysis, settling, reopening or deferring', async () => {
  const t = await setup()
  const documentId = await t.analyze(invoice)
  const id = await t.analyzedPaymentId(documentId)
  expect(await t.payment(id)).toMatchObject({
    origin: 'ai',
    amountCents: 10000,
  })
  expect(await t.paymentTexts(documentId), 'analysis').toEqual([])

  await t.reanalyze(documentId, {
    ...invoice,
    payment: { ...invoice.payment, amount: '105.00' },
  })
  expect(await t.payment(id)).toMatchObject({
    origin: 'ai',
    amountCents: 10500,
  })
  expect(await t.paymentTexts(documentId), 'reanalysis').toEqual([])

  await t.settle(id)
  expect((await t.payment(id)).status).toBe('bezahlt')
  expect(await t.paymentTexts(documentId), 'settling').toEqual([])

  await t.request('POST', '/api/payments/reopen', 200, {
    ids: [id],
    settledAt: '2026-11-23 11:00:00.000',
  })
  expect((await t.payment(id)).status).toBe('offen')
  expect(await t.paymentTexts(documentId), 'reopening').toEqual([])

  await t.request('POST', '/api/payments/defer', 200, {
    ids: [id],
    until: '2026-11-27',
    deadlineCleared: false,
    reason: 'Überweisung geplant.',
  })
  expect((await t.payment(id)).deferral).toMatchObject({
    until: '2026-11-27',
    state: 'zurueckgestellt',
  })
  expect(await t.paymentTexts(documentId), 'deferring').toEqual([])
  expect(await t.history(`documents/${documentId}`)).toMatchObject([
    {
      kind: 'notiz',
      text: 'Zahlung zurückgestellt bis 27.11.2026. Grund: Überweisung geplant.',
      event: {
        event: 'payment-deferred',
        params: {
          until: '2026-11-27',
          deadlineCleared: false,
          reason: 'Überweisung geplant.',
        },
      },
    },
  ])
})

it('records an invoice number correction on a paid payment', async () => {
  const t = await setup()
  const documentId = await t.analyze(invoice)
  const id = await t.analyzedPaymentId(documentId)
  await t.settle(id)

  // Saved unchanged: no entry.
  await t.update(id, { ...analyzedPayment, stamp: (await t.payment(id)).stamp })
  expect(await t.paymentTexts(documentId)).toEqual([])

  await t.update(id, {
    ...analyzedPayment,
    invoiceNumber: 'R-99',
    stamp: (await t.payment(id)).stamp,
  })

  expect(await t.payment(id)).toMatchObject({
    status: 'bezahlt',
    letterInvoiceNumber: 'R-99',
  })
  expect(await t.paymentTexts(documentId)).toEqual([
    'Zahlung geändert: Rechnungsnummer RE-2026-0815 → R-99.',
  ])
  expect((await t.history(`documents/${documentId}`))[0]).toMatchObject({
    text: 'Zahlung geändert: Rechnungsnummer RE-2026-0815 → R-99.',
    event: {
      event: 'payment-changed',
      params: {
        changes: [
          { field: 'invoice_number', from: 'RE-2026-0815', to: 'R-99' },
        ],
        checked: [],
      },
    },
  })
})

it('keeps a deferral event when editing contact or time and clears it when editing text', async () => {
  const t = await setup()
  const documentId = await t.analyze(invoice)
  const id = await t.analyzedPaymentId(documentId)
  await t.request('POST', '/api/payments/defer', 200, {
    ids: [id],
    until: '2026-12-15',
    deadlineCleared: true,
    reason: 'Rückfrage beim Amt',
  })
  const scope = `documents/${documentId}`
  const [entry] = await t.history(scope)
  const original =
    'Zahlung zurückgestellt bis 15.12.2026 (Frist ist geklärt). Grund: Rückfrage beim Amt'
  const expected = {
    text: original,
    event: {
      event: 'payment-deferred',
      params: {
        until: '2026-12-15',
        deadlineCleared: true,
        reason: 'Rückfrage beim Amt',
      },
    },
  }
  expect(entry).toMatchObject(expected)
  const path = `/api/notes/${entry!.id}`
  const note = {
    kind: 'notiz',
    text: original,
    occurredAt: '2026-11-23T11:00:00.000Z',
  }
  await t.request('PUT', path, 200, { ...note, contactName: 'Übungsstelle' })
  expect((await t.history(scope))[0]).toMatchObject({
    ...expected,
    contactName: 'Übungsstelle',
  })
  const moved = {
    ...note,
    contactName: 'Übungsstelle',
    occurredAt: '2026-11-23T10:00:00.000Z',
  }
  await t.request('PUT', path, 200, moved)
  expect((await t.history(scope))[0]).toMatchObject({
    ...expected,
    occurredAt: '2026-11-23T10:00:00.000Z',
  })
  await t.request('PUT', path, 200, { ...moved, text: 'Rückruf am Freitag.' })
  expect((await t.history(scope))[0]).toMatchObject({
    text: 'Rückruf am Freitag.',
    event: null,
  })
})

it('adds no payment entry when a stale, invalid, settled or missing correction is rejected', async () => {
  const t = await setup()
  const documentId = await t.analyze()
  const id = await t.create(documentId)
  const path = `/api/payments/${id}`
  const { stamp } = await t.payment(id)
  await t.reanalyze(documentId, {
    ...letters.info.expected,
    summary: 'Neu gelesene Zusammenfassung.',
  })

  const stale = await t.request('PUT', path, 409, {
    ...correctedPayment,
    stamp,
  })
  expect(stale.json()).toEqual({
    code: 'payment-changed',
    message:
      'Die Zahlung wurde inzwischen geändert, etwa durch eine neue Analyse. Bitte lade die Seite neu und prüfe die Angaben noch einmal.',
  })
  expect(await t.paymentTexts(documentId)).toEqual([createdText])

  // Zero passes the update shape for legacy values but is invalid as a new amount.
  const invalid = await t.request('PUT', path, 400, {
    ...storedManual,
    amountCents: 0,
    stamp: (await t.payment(id)).stamp,
  })
  expect(invalid.json()).toEqual({
    code: 'invalid-input',
    message: 'Bitte überprüfe deine Eingaben.',
  })
  expect(await t.paymentTexts(documentId)).toEqual([createdText])

  await t.settle(id)
  const settled = await t.request('PUT', path, 409, {
    ...correctedPayment,
    stamp: (await t.payment(id)).stamp,
  })
  expect(settled.json()).toEqual({
    code: 'payment-settled',
    message:
      'Diese Zahlung ist schon abgehakt. Betrag, Bankverbindung und die übrigen Angaben lassen sich erst nach „Wieder öffnen“ ändern.',
  })
  expect(await t.paymentTexts(documentId)).toEqual([createdText])

  await t.request('PUT', '/api/payments/9999', 404, {
    ...correctedPayment,
    stamp: 'fehlende-zahlung',
  })
  expect(await t.paymentTexts(documentId)).toEqual([createdText])
})

it('restores the payment entry with the letter and deletes it for good with the note', async () => {
  const t = await setup()
  const documentId = await t.analyze()
  await t.create(documentId)
  await t.request('POST', '/api/notes', 201, {
    documentId,
    kind: 'notiz',
    text: 'Rückruf vereinbart.',
  })
  const path = `/api/documents/${documentId}/history`
  const expected = [
    { kind: 'notiz', text: 'Rückruf vereinbart.' },
    { kind: 'zahlung', text: createdText },
  ]
  expect(await t.history(`documents/${documentId}`)).toMatchObject(expected)

  await t.request('POST', '/api/trash', 200, { ids: [documentId] })
  await t.request('GET', path, 404)
  await t.request('POST', '/api/trash/restore', 200, { ids: [documentId] })
  expect(await t.history(`documents/${documentId}`)).toMatchObject(expected)

  await t.request('POST', '/api/trash', 200, { ids: [documentId] })
  expect(await t.sweep()).toBe(1)
  expect(
    t.sqlite
      .prepare('SELECT kind FROM note WHERE document_id = ?')
      .all(documentId),
  ).toEqual([])
})

it('shows the payment entry alongside a note on the case and the payment', async () => {
  const t = await setup()
  const documentId = await t.analyze()
  const id = await t.create(documentId)
  const { caseId } = await t.payment(id)
  await t.request('POST', '/api/notes', 201, {
    documentId,
    kind: 'notiz',
    text: 'Rückruf vereinbart.',
  })

  const expected = [
    { kind: 'notiz', text: 'Rückruf vereinbart.', letter: { id: documentId } },
    { kind: 'zahlung', text: createdText, letter: { id: documentId } },
  ]
  expect(await t.history(`cases/${caseId}`)).toMatchObject(expected)
  expect(await t.history(`payments/${id}`)).toMatchObject(expected)
})

it('keeps recipient, IBAN and reference out of server logs on create, edit and remove', async () => {
  const logs: string[] = []
  const t = await setup(logs)
  const documentId = await t.analyze()
  logs.length = 0

  const id = await t.create(documentId)
  const changed = {
    ...correctedPayment,
    iban: 'DE02120300000000202051',
    referenceText: 'Neue Buchung 8751',
  }
  await t.update(id, { ...changed, stamp: (await t.payment(id)).stamp })
  await t.remove(id, removalSeen(await t.payment(id)))

  const output = logs.join('')
  expect(output).toContain(
    '"method":"POST","msg":"payment history test response"',
  )
  expect(output).toContain(
    '"method":"PUT","msg":"payment history test response"',
  )
  expect(output).toContain(
    '"method":"DELETE","msg":"payment history test response"',
  )
  for (const value of [
    'Stadtwerke Musterstadt',
    'Wasserwerk Beispielstadt',
    'DE89370400440532013000',
    'DE89 3704 0044 0532 0130 00',
    'DE02120300000000202051',
    'DE89 … 3000',
    'DE02 … 2051',
    'Kd 4711',
    'Neue Buchung 8751',
  ]) {
    expect(output).not.toContain(value)
  }
})
