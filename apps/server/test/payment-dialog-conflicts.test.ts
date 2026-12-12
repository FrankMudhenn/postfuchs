import {
  expectedFrom,
  removalSeen,
  withPaymentId,
} from './payment-seen-fixture.js'
import type {
  PaymentDetail,
  PaymentSettle,
  PaymentSettleResponse,
  PaymentUpdate,
  TransferDetail,
} from '@postfuchs/shared'
import { describe, expect, it, onTestFinished } from 'vitest'
import type { Extraction } from '../src/analysis/extraction-schema.js'
import { buildApp } from '../src/app.js'
import { Secret } from '../src/config.js'
import { analysisFixture, dummyKey } from './analysis-fixture.js'
import { apiClient } from './api-client.js'
import { message } from './fake-anthropic.js'
import { letters } from './letters/letters.js'
import { taskApi } from './tasks-fixture.js'

const ibanA = 'DE89370400440532013000'
const ibanB = 'DE02120300000000202051'
const sender = 'Erfundene Auenwerke GmbH'
const invoiceNumber = 'RE-AUE-26'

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
      recipient: sender,
      iban: ibanA,
      reference: invoiceNumber,
      due_date: '2026-10-15',
      dunning_level: 0,
      ...payment,
    },
  }
}

function reminder(
  fields: Partial<Extraction> = {},
  payment: Partial<ReadingPayment> = {},
): Extraction {
  return {
    ...letters.mahnung.expected,
    sender_name: sender,
    invoice_number: invoiceNumber,
    ...fields,
    payment: {
      amount: '128.45',
      principal_amount: '123.45',
      currency: 'EUR',
      recipient: sender,
      iban: ibanA,
      reference: null,
      due_date: '2026-12-20',
      dunning_level: 1,
      ...payment,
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
  let clock = new Date('2026-11-23T11:00:00Z')
  const app = buildApp(
    { ...f.config, anthropicApiKey: new Secret(dummyKey) },
    { enabled: false },
    {
      now: () => clock,
      analysis: { fetch: f.fake.fetch, start: false },
    },
  )
  onTestFinished(() => app.close())
  const client = apiClient(app)
  await client.signUp('auenwerke.test', 'synthetic-money-findings-1')
  const { send } = client
  const api = taskApi(client)

  async function secondUser() {
    const body = {
      username: 'birkenhandel.test',
      password: 'synthetic-money-findings-2',
    }
    const created = await send('POST', '/api/accounts', {
      ...body,
      currentPassword: 'synthetic-money-findings-1',
    })
    expect(created.statusCode, created.body).toBe(201)
    const other = apiClient(app)
    await other.signUp(body.username, body.password)
    return other
  }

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
        revision: f.shown(documentId),
      },
    )
    expect(queued.statusCode, queued.body).toBe(200)
    await runAnalysis(documentId, reading)
  }

  async function analyze(
    reading: Extraction,
    receivedAt = '2026-11-21T09:00:00.000Z',
  ) {
    const { id } = f.seed(
      reading.payment?.dunning_level ? letters.mahnung : letters.rechnung,
      { receivedAt },
    )
    await runAnalysis(id, reading)
    return id
  }

  async function analyzePayment(reading: Extraction, receivedAt?: string) {
    const documentId = await analyze(reading, receivedAt)
    const row = f.getPayment(documentId)
    expect(row, 'Die Analyse legt eine Zahlung an').toBeDefined()
    return { documentId, id: row!.id }
  }

  async function get<T>(path: string) {
    const response = await send('GET', path)
    expect(response.statusCode, response.body).toBe(200)
    return response.json<T>()
  }

  async function settle(id: number, overrides: Partial<PaymentSettle> = {}) {
    const response = await send('POST', '/api/payments/settle', {
      ids: [id],
      status: 'bezahlt',
      paidAt: '2026-10-20',
      note: null,
      expected: await expectedFrom(send, [id]),
      ...overrides,
    })
    expect(response.statusCode, response.body).toBe(200)
    return response.json<PaymentSettleResponse>()
  }

  async function confirmRemainder(
    id: number,
    remainderCents = 500,
    basisCents = 12845,
    submit = send,
  ) {
    const response = await submit('POST', `/api/payments/${id}/remainder`, {
      remainderCents,
      basisCents,
    })
    expect(response.statusCode, response.body).toBe(200)
  }

  return {
    sqlite: f.sqlite,
    ...api,
    setClock: (time: string) => {
      clock = new Date(time)
    },
    secondUser,
    send,
    analyze,
    analyzePayment,
    reanalyze,
    payment: (id: number) => get<PaymentDetail>(`/api/payments/${id}`),
    transfer: (id: number) => get<TransferDetail>(`/api/transfers/${id}`),
    settle,
    confirmRemainder,
  }
}

describe('Vollständiger gesehener Zahlungsstand', () => {
  it('lässt eine inzwischen auf 150 € korrigierte Zahlung ohne Vergleich offen', async () => {
    const t = await setup()
    const bill = await t.analyzePayment(invoice({}, { amount: '100.00' }))
    const before = await t.payment(bill.id)
    expect(before.amountCents).toBe(10000)
    const changed = await t.send('PUT', `/api/payments/${bill.id}`, {
      ...originalPayment,
      amountCents: 15000,
      stamp: before.stamp,
    })
    expect(changed.statusCode, changed.body).toBe(204)
    const response = await t.send('POST', '/api/payments/settle', {
      ids: [bill.id],
      status: 'bezahlt',
      paidAt: null,
      note: null,
    })
    expect.soft(response.statusCode, response.body).toBe(400)
    expect(await t.payment(bill.id)).toMatchObject({
      amountCents: 15000,
      status: 'offen',
      transfer: null,
    })
    expect(response.json()).toMatchObject({
      code: 'payment-state-required',
      message: expect.stringMatching(/neu laden/u),
    })
  })

  it.each(['sender_id', 'creditor_id'] as const)(
    'bucht 100 € nach Änderung von %s nicht auf den inzwischen anderen Empfänger',
    async (column) => {
      const t = await setup()
      const bill = await t.analyzePayment(
        invoice(
          column === 'sender_id'
            ? {
                sender_kind: 'inkasso_anwalt',
                creditor_name: 'Erfundene Lindenwerke GmbH',
              }
            : {},
          { amount: '100.00' },
        ),
      )
      const replacement = await t.analyzePayment(
        invoice({
          sender_name: 'Erfundene Erlenwerke GmbH',
          invoice_number: 'RE-ERLEN',
        }),
      )
      const before = await t.payment(bill.id)
      const otherSender = (await t.payment(replacement.id)).letterSenderId
      expect(otherSender).not.toBeNull()
      expect(otherSender).not.toBe(before.letterSenderId)
      if (column === 'sender_id')
        expect(before.claimOwnerId).not.toBe(before.letterSenderId)
      expect(before).toMatchObject({
        amountCents: 10000,
        payableCents: 10000,
        currency: 'EUR',
        iban: ibanA,
      })
      if (column === 'sender_id') {
        const other = await t.secondUser()
        const changed = await other.send(
          'PATCH',
          `/api/documents/${bill.documentId}`,
          {
            senderId: otherSender,
          },
        )
        expect(changed.statusCode, changed.body).toBe(200)
      } else {
        t.sqlite
          .prepare('UPDATE document SET creditor_id = ? WHERE id = ?')
          .run(otherSender, bill.documentId)
      }
      expect(await t.payment(bill.id)).toMatchObject({
        amountCents: 10000,
        payableCents: 10000,
        currency: 'EUR',
        iban: ibanA,
        letterSenderId:
          column === 'sender_id' ? otherSender : before.letterSenderId,
        claimOwnerId:
          column === 'sender_id' ? before.claimOwnerId : otherSender,
        caseId: before.caseId,
        recipient: before.recipient,
      })
      const response = await t.send('POST', '/api/payments/settle', {
        ids: [bill.id],
        status: 'bezahlt',
        paidAt: null,
        note: null,
        expected: [withPaymentId(before)],
        transfer: { amountCents: 10000, iban: ibanA },
      })
      expect.soft(response.statusCode, response.body).toBe(409)
      expect(await t.payment(bill.id)).toMatchObject({
        payableCents: 10000,
        status: 'offen',
        transfer: null,
      })
      expect(response.json()).toMatchObject({
        code: 'seen-changed',
        messageCode: 'changed-meanwhile',
      })
    },
  )

  it('behält die Mahnung von 105 €, wenn seit dem Entfernen-Dialog 5 € Rest bestätigt wurden', async () => {
    const t = await setup()
    const bill = await t.analyzePayment(invoice({}, { amount: '100.00' }))
    await t.settle(bill.id)
    const notice = await t.analyzePayment(
      reminder({}, { amount: '105.00', principal_amount: '100.00' }),
    )
    const before = await t.payment(notice.id)
    expect(before).toMatchObject({
      amountCents: 10500,
      payableCents: 10500,
      status: 'offen',
      remainder: null,
    })
    const beforeSeen = removalSeen(before)
    await t.confirmRemainder(notice.id, 500, 10500)
    const response = await t.send(
      'DELETE',
      `/api/payments/${notice.id}`,
      beforeSeen,
    )
    expect.soft(response.statusCode, response.body).toBe(409)
    expect((await t.detail(notice.documentId)).paymentDismissed).toBe(false)
    expect(await t.payment(notice.id)).toMatchObject({
      amountCents: 10500,
      payableCents: 500,
      status: 'offen',
      remainder: { remainderCents: 500, basisCents: 10500, current: true },
    })
    expect(response.json()).toMatchObject({
      code: 'seen-changed',
      messageCode: 'payment-changed',
    })
  })

  it('behält eine erneuerte Bestätigung derselben 5 € bei veraltetem Entfernen-Dialog', async () => {
    const t = await setup()
    const bill = await t.analyzePayment(invoice({}, { amount: '100.00' }))
    await t.settle(bill.id)
    const notice = await t.analyzePayment(
      reminder({}, { amount: '105.00', principal_amount: '100.00' }),
    )
    await t.confirmRemainder(notice.id, 500, 10500)
    const before = await t.payment(notice.id)
    const seen = removalSeen(before)
    expect(before).toMatchObject({
      payableCents: 500,
      remainder: {
        confirmedAt: '2026-11-23 11:00:00.000',
        remainderCents: 500,
      },
    })
    t.setClock('2026-11-23T11:00:01Z')
    await t.confirmRemainder(notice.id, 500, 10500)

    const response = await t.send('DELETE', `/api/payments/${notice.id}`, seen)
    expect.soft(response.statusCode, response.body).toBe(409)
    expect((await t.detail(notice.documentId)).paymentDismissed).toBe(false)
    expect(await t.payment(notice.id)).toMatchObject({
      amountCents: 10500,
      payableCents: 500,
      remainder: {
        confirmedAt: '2026-11-23 11:00:01.000',
        remainderCents: 500,
      },
    })
  })

  it('behält die zurückgestellte Forderung über 100 € bei veraltetem Entfernen-Dialog', async () => {
    const t = await setup()
    const bill = await t.analyzePayment(
      invoice({}, { amount: '100.00', due_date: '2026-12-28' }),
    )
    const before = await t.payment(bill.id)
    const seen = removalSeen(before)
    expect(before).toMatchObject({ amountCents: 10000, deferral: null })
    const deferred = await t.send('POST', '/api/payments/defer', {
      ids: [bill.id],
      until: '2026-12-18',
      deadlineCleared: false,
      reason: null,
    })
    expect(deferred.statusCode, deferred.body).toBe(200)

    const response = await t.send('DELETE', `/api/payments/${bill.id}`, seen)
    expect.soft(response.statusCode, response.body).toBe(409)
    expect((await t.detail(bill.documentId)).paymentDismissed).toBe(false)
    expect(await t.payment(bill.id)).toMatchObject({
      amountCents: 10000,
      status: 'offen',
      deferral: { until: '2026-12-18', state: 'zurueckgestellt' },
    })
    expect(response.json()).toMatchObject({
      code: 'seen-changed',
      messageCode: 'payment-changed',
    })
  })
})

describe('Änderungen am Brief ohne Bezug zur Zahlung', () => {
  it('hakt die 100 € trotz eines inzwischen vergebenen Schlagworts ab', async () => {
    const t = await setup()
    const bill = await t.analyzePayment(invoice({}, { amount: '100.00' }))
    const expected = await expectedFrom(t.send, [bill.id])
    const tagged = await t.send(
      'POST',
      `/api/documents/${bill.documentId}/tags`,
      { name: 'Versicherung' },
    )
    expect(tagged.statusCode, tagged.body).toBe(200)

    const response = await t.send('POST', '/api/payments/settle', {
      ids: [bill.id],
      status: 'bezahlt',
      paidAt: null,
      note: null,
      expected,
    })

    expect(response.statusCode, response.body).toBe(200)
    expect(await t.payment(bill.id)).toMatchObject({
      amountCents: 10000,
      status: 'bezahlt',
    })
  })
})

describe('Gesehene Zahlungsangaben bei einer Sammelzahlung', () => {
  it('lehnt die alte oder inzwischen geänderte Währungsangabe auch ohne Überweisung ab', async () => {
    const t = await setup()
    const bill = await t.analyzePayment(invoice())
    const body = {
      ids: [bill.id],
      status: 'bezahlt',
      paidAt: null,
      note: null,
    } satisfies Omit<PaymentSettle, 'expected'>
    const expected = await expectedFrom(t.send, [bill.id])
    const old = await t.send('POST', '/api/payments/settle', {
      ...body,
      expected: [{ id: bill.id }],
    })
    expect(old.statusCode).toBe(409)
    const corrected = await t.send('PUT', `/api/payments/${bill.id}`, {
      ...originalPayment,
      currency: 'CHF',
      stamp: (await t.payment(bill.id)).stamp,
    })
    expect(corrected.statusCode, corrected.body).toBe(204)
    const stale = await t.send('POST', '/api/payments/settle', {
      ...body,
      expected,
    })
    expect(stale.statusCode).toBe(409)
    expect(stale.json()).toMatchObject({
      code: 'seen-changed',
      messageCode: 'changed-meanwhile',
    })
    expect(await t.payment(bill.id)).toMatchObject({
      status: 'offen',
      currency: 'CHF',
      transfer: null,
    })
  })

  it.each([
    ['Währung', { currency: 'CHF' }],
    ['IBAN', { iban: ibanB }],
  ] as const)(
    'lehnt das Abhaken nach einer Änderung der %s ab',
    async (_, change) => {
      const t = await setup()
      const bill = await t.analyzePayment(invoice())
      expect(await t.payment(bill.id)).toMatchObject({
        status: 'offen',
        payableCents: 12345,
        currency: 'EUR',
        iban: ibanA,
      })
      const fromDialog = {
        ids: [bill.id],
        status: 'bezahlt',
        paidAt: '2026-10-20',
        note: null,
        expected: await expectedFrom(t.send, [bill.id]),
        transfer: { amountCents: 12345, iban: ibanA },
      } satisfies PaymentSettle
      const tabB = await t.secondUser()
      const corrected = await tabB.send('PUT', `/api/payments/${bill.id}`, {
        ...originalPayment,
        ...change,
        stamp: (await t.payment(bill.id)).stamp,
      })
      expect(corrected.statusCode, corrected.body).toBe(204)
      expect(await t.payment(bill.id)).toMatchObject({
        payableCents: 12345,
        ...change,
      })

      const response = await t.send('POST', '/api/payments/settle', fromDialog)
      const payment = await t.payment(bill.id)
      const transfer = payment.transfer
        ? await t.transfer(payment.transfer.id)
        : null
      expect({
        http: response.statusCode,
        status: payment.status,
        transfer: transfer && {
          amountCents: transfer.amountCents,
          currency: transfer.currency,
          iban: transfer.iban,
        },
      }).toEqual({ http: 409, status: 'offen', transfer: null })
    },
  )
})

describe('Gesehener Stand beim Löschen und Rücknehmen', () => {
  it('behält eine in der Zwischenzeit auf 88,00 € korrigierte Zahlung', async () => {
    const t = await setup()
    const bill = await t.analyzePayment(invoice())
    expect(await t.payment(bill.id)).toMatchObject({
      amountCents: 12345,
      status: 'offen',
    })
    const url = `/api/payments/${bill.id}`
    const seen = removalSeen(await t.payment(bill.id))
    const other = await t.secondUser()
    const corrected = await other.send('PUT', url, {
      ...originalPayment,
      amountCents: 8800,
      stamp: seen.stamp,
    })
    expect(corrected.statusCode, corrected.body).toBe(204)
    expect((await t.payment(bill.id)).amountCents).toBe(8800)

    const response = await t.send('DELETE', url, seen)
    const letter = await t.detail(bill.documentId)
    expect.soft(response.statusCode).toBe(409)
    expect(letter).toMatchObject({
      paymentDismissed: false,
      payments: expect.arrayContaining([
        expect.objectContaining({
          id: bill.id,
          amountCents: 8800,
          status: 'offen',
        }),
      ]),
    })
    expect(response.json()).toMatchObject({
      code: 'seen-changed',
      messageCode: 'payment-changed',
    })
    const fresh = await t.send(
      'DELETE',
      url,
      removalSeen(await t.payment(bill.id)),
    )
    expect(fresh.statusCode, fresh.body).toBe(204)
    expect((await t.detail(bill.documentId)).paymentDismissed).toBe(true)
  })

  it('behält eine Bestätigung desselben Betrags, die nach dem Öffnen des Dialogs neu gesetzt wurde', async () => {
    const t = await setup()
    const bill = await t.analyzePayment(invoice())
    await t.settle(bill.id)
    const notice = await t.analyzePayment(reminder())
    await t.confirmRemainder(notice.id)
    const url = `/api/payments/${notice.id}/remainder`
    const initial = await t.payment(notice.id)
    expect(initial.remainder).toMatchObject({
      confirmedAt: '2026-11-23 11:00:00.000',
      remainderCents: 500,
      basisCents: 12845,
    })
    t.setClock('2026-11-23T11:00:01Z')
    const other = await t.secondUser()
    await t.confirmRemainder(notice.id, 500, 12845, other.send)
    const stale = await t.send('DELETE', url, { stamp: initial.stamp })
    expect(stale.statusCode).toBe(409)
    expect((await t.payment(notice.id)).remainder).toMatchObject({
      confirmedAt: '2026-11-23 11:00:01.000',
      remainderCents: 500,
    })
  })

  it('behält eine bei der Bestätigung inzwischen ersetzte Zahlung', async () => {
    const t = await setup()
    const bill = await t.analyzePayment(invoice())
    const seen = removalSeen(await t.payment(bill.id))
    await t.analyzePayment(reminder())
    expect((await t.payment(bill.id)).status).toBe('ersetzt')
    const stale = await t.send('DELETE', `/api/payments/${bill.id}`, seen)
    expect(stale.statusCode).toBe(409)
    expect(stale.json()).toMatchObject({
      code: 'seen-changed',
      messageCode: 'payment-changed',
    })
    expect((await t.payment(bill.id)).status).toBe('ersetzt')
  })

  it('behält eine neuere Bestätigung über 6,00 € beim Zurücknehmen aus altem Dialog', async () => {
    const t = await setup()
    const bill = await t.analyzePayment(invoice())
    await t.settle(bill.id)
    const notice = await t.analyzePayment(reminder())
    await t.confirmRemainder(notice.id)
    expect((await t.payment(notice.id)).remainder).toMatchObject({
      remainderCents: 500,
      current: true,
    })
    const url = `/api/payments/${notice.id}/remainder`
    const other = await t.secondUser()
    const firstSeen = removalSeen(await t.payment(notice.id))
    const withdrawn = await other.send('DELETE', url, firstSeen)
    expect(withdrawn.statusCode, withdrawn.body).toBe(200)
    await t.reanalyze(notice.documentId, reminder({}, { amount: '129.45' }))
    await t.confirmRemainder(notice.id, 600, 12945, other.send)
    expect((await t.payment(notice.id)).remainder).toMatchObject({
      remainderCents: 600,
      current: true,
    })

    const stale = await t.send('DELETE', url, firstSeen)
    expect.soft(stale.statusCode).toBe(409)
    expect(await t.payment(notice.id)).toMatchObject({
      payableCents: 600,
      remainder: { remainderCents: 600, current: true },
    })
    expect(stale.json()).toMatchObject({
      code: 'seen-changed',
      messageCode: 'remainder-changed',
    })
    const fresh = await t.send(
      'DELETE',
      url,
      removalSeen(await t.payment(notice.id)),
    )
    expect(fresh.statusCode, fresh.body).toBe(200)
    expect(await t.payment(notice.id)).toMatchObject({
      payableCents: 12945,
      remainder: null,
    })
  })
})

describe('Zuordnung zu einer Überweisung', () => {
  async function prepareAssignment() {
    const t = await setup()
    const paid = await t.analyzePayment(
      invoice({ invoice_number: 'RE-AUE-100' }, { amount: '100.00' }),
    )
    const { transferId } = await t.settle(paid.id, {
      transfer: { amountCents: 15000, iban: ibanA },
    })
    expect(transferId).toBeDefined()
    const bill = await t.analyzePayment(invoice({}, { amount: '50.00' }))
    const fields = { ...originalPayment, amountCents: 5000 }
    const url = `/api/transfers/${transferId}/payments`
    const body = { paymentId: bill.id, unassignedCents: 5000 }
    async function changeDueDate() {
      const other = await t.secondUser()
      const corrected = await other.send('PUT', `/api/payments/${bill.id}`, {
        ...fields,
        dueDate: '2026-12-15',
        stamp: (await t.payment(bill.id)).stamp,
      })
      expect(corrected.statusCode, corrected.body).toBe(204)
    }
    return { t, bill, transferId: transferId!, url, body, changeDueDate }
  }

  it('lehnt die Zuordnung nach einer Änderung der Frist ab', async () => {
    const { t, bill, transferId, url, body, changeDueDate } =
      await prepareAssignment()
    const { stamp } = await t.payment(bill.id)
    await changeDueDate()

    const stale = await t.send('POST', url, { ...body, stamp })
    expect(stale.statusCode, stale.body).toBe(409)
    expect(stale.json()).toMatchObject({
      code: 'seen-changed',
      messageCode: 'changed-meanwhile',
    })
    expect(await t.payment(bill.id)).toMatchObject({
      status: 'offen',
      amountCents: 5000,
      payableCents: 5000,
      dueDate: '2026-12-15',
      transfer: null,
    })
    const transfer = await t.transfer(transferId)
    expect(transfer).toMatchObject({
      paymentCount: 1,
      assignedCents: 10000,
      unassignedCents: 5000,
    })
    expect(transfer.payments).toHaveLength(1)
  })

  it('ordnet die Zahlung nach der Friständerung mit frisch geladenem Stempel zu', async () => {
    const { t, bill, transferId, url, body, changeDueDate } =
      await prepareAssignment()
    await changeDueDate()
    const { stamp } = await t.payment(bill.id)

    const assigned = await t.send('POST', url, { ...body, stamp })
    expect(assigned.statusCode, assigned.body).toBe(200)
    expect(await t.payment(bill.id)).toMatchObject({
      status: 'bezahlt',
      amountCents: 5000,
      dueDate: '2026-12-15',
    })
    expect(await t.transfer(transferId)).toMatchObject({
      paymentCount: 2,
      assignedCents: 15000,
      unassignedCents: 0,
    })
  })

  it('verlangt bei der Zuordnung einen nicht leeren Stempel', async () => {
    const { t, url, body } = await prepareAssignment()
    for (const payload of [body, { ...body, stamp: '' }]) {
      const response = await t.send('POST', url, payload)
      expect(response.statusCode, response.body).toBe(400)
    }
  })
})

describe('Rest zurücknehmen', () => {
  async function prepareWithdrawal() {
    const t = await setup()
    const bill = await t.analyzePayment(invoice({}, { amount: '100.00' }))
    await t.settle(bill.id)
    const notice = await t.analyzePayment(
      reminder({}, { amount: '120.00', principal_amount: '100.00' }),
    )
    await t.confirmRemainder(notice.id, 2000, 12000)
    const fields = {
      ...originalPayment,
      amountCents: 12000,
      principalCents: 10000,
      referenceText: null,
      dueDate: '2026-12-20',
    }
    const url = `/api/payments/${notice.id}/remainder`
    async function changeReminderAmount() {
      const other = await t.secondUser()
      const corrected = await other.send('PUT', `/api/payments/${notice.id}`, {
        ...fields,
        amountCents: 13000,
        stamp: (await t.payment(notice.id)).stamp,
      })
      expect(corrected.statusCode, corrected.body).toBe(204)
    }
    return { t, notice, url, changeReminderAmount }
  }

  it('behält den bestätigten Rest nach einer Änderung des Mahnbetrags', async () => {
    const { t, notice, url, changeReminderAmount } = await prepareWithdrawal()
    const initial = await t.payment(notice.id)
    expect(initial).toMatchObject({
      amountCents: 12000,
      payableCents: 2000,
      remainder: { remainderCents: 2000, basisCents: 12000, current: true },
    })
    await changeReminderAmount()

    const stale = await t.send('DELETE', url, { stamp: initial.stamp })
    expect(stale.statusCode, stale.body).toBe(409)
    expect(stale.json()).toEqual({
      code: 'seen-changed',
      messageCode: 'remainder-changed',
      message:
        'Die Angaben zu dieser Zahlung haben sich inzwischen geändert. Bitte lade die Seite neu und prüfe den Restbetrag noch einmal.',
    })
    expect(await t.payment(notice.id)).toMatchObject({
      status: 'offen',
      amountCents: 13000,
      payableCents: 13000,
      remainder: { remainderCents: 2000, basisCents: 12000, current: false },
    })
  })

  it('nimmt den Rest nach der Betragsänderung mit frisch geladenem Stempel zurück', async () => {
    const { t, notice, url, changeReminderAmount } = await prepareWithdrawal()
    await changeReminderAmount()
    const { stamp } = await t.payment(notice.id)

    const withdrawn = await t.send('DELETE', url, { stamp })
    expect(withdrawn.statusCode, withdrawn.body).toBe(200)
    expect(await t.payment(notice.id)).toMatchObject({
      status: 'offen',
      amountCents: 13000,
      payableCents: 13000,
      remainder: null,
    })
  })

  it('verlangt beim Zurücknehmen einen nicht leeren Stempel', async () => {
    const { t, url } = await prepareWithdrawal()
    for (const payload of [{}, { stamp: '' }]) {
      const response = await t.send('DELETE', url, payload)
      expect(response.statusCode, response.body).toBe(400)
    }
  })
})

async function letterDateConflict() {
  const t = await setup()
  const small = await t.analyzePayment(
    invoice(
      {
        invoice_number: 'RE-AUE-100',
        file_number: 'AZ-AUE-11',
        letter_date: '2026-10-01',
      },
      { amount: '100.00' },
    ),
  )
  const large = await t.analyzePayment(
    invoice(
      {
        invoice_number: 'RE-AUE-900',
        file_number: 'AZ-AUE-11',
        letter_date: '2026-10-10',
      },
      { amount: '900.00' },
    ),
  )

  async function redate() {
    const response = await t.send(
      'PATCH',
      `/api/documents/${large.documentId}`,
      {
        letterDate: '2026-09-25',
      },
    )
    expect(response.statusCode, response.body).toBe(200)
    expect((await t.detail(large.documentId)).letterDate).toBe('2026-09-25')
  }

  return { ...t, small, large, redate }
}

type LetterDateConflict = Awaited<ReturnType<typeof letterDateConflict>>

describe.each([
  {
    action: 'Entfernen',
    messageCode: 'payment-changed',
    async prepare(t: LetterDateConflict) {
      const body = removalSeen(await t.payment(t.large.id))
      return () => t.send('DELETE', `/api/payments/${t.large.id}`, body)
    },
    statusCode: 204,
    async check(t: LetterDateConflict) {
      expect(await t.payment(t.small.id)).toMatchObject({
        status: 'offen',
        amountCents: 10000,
      })
      expect(
        (await t.send('GET', `/api/payments/${t.large.id}`)).statusCode,
      ).toBe(404)
      expect(await t.detail(t.large.documentId)).toMatchObject({
        paymentDismissed: true,
        payments: [],
      })
    },
  },
  {
    action: 'Abhaken',
    messageCode: 'changed-meanwhile',
    async prepare(t: LetterDateConflict) {
      const expected = await expectedFrom(t.send, [t.large.id])
      return () =>
        t.send('POST', '/api/payments/settle', {
          ids: [t.large.id],
          status: 'bezahlt',
          paidAt: null,
          note: null,
          expected,
        })
    },
    statusCode: 200,
    async check(t: LetterDateConflict) {
      expect(await t.payment(t.small.id)).toMatchObject({
        status: 'offen',
        amountCents: 10000,
      })
      expect(await t.payment(t.large.id)).toMatchObject({
        status: 'bezahlt',
        amountCents: 90000,
      })
    },
  },
])(
  '$action nach geändertem Briefdatum',
  ({ prepare, statusCode, check, messageCode }) => {
    it('lehnt den vor der Änderung geladenen Stempel ab', async () => {
      const t = await letterDateConflict()
      const submit = await prepare(t)
      await t.redate()

      const response = await submit()
      expect.soft(response.statusCode, response.body).toBe(409)
      expect(await t.payment(t.small.id)).toMatchObject({
        status: 'offen',
        amountCents: 10000,
      })
      expect(await t.payment(t.large.id)).toMatchObject({
        status: 'offen',
        amountCents: 90000,
      })
      expect(response.json()).toMatchObject({
        code: 'seen-changed',
        messageCode,
      })
    })

    it('akzeptiert den nach der Änderung geladenen Stempel', async () => {
      const t = await letterDateConflict()
      await t.redate()
      const submit = await prepare(t)

      const response = await submit()
      expect(response.statusCode, response.body).toBe(statusCode)
      await check(t)
    })
  },
)

describe('Verlauf nach Rücknahme einer Sammelzahlung', () => {
  it.each([
    ['Sammelzahlung rückgängig gemacht', true],
    ['Zahlung aus Überweisung', false],
  ])(
    'bezeichnet eine verdrängte Rechnung als ersetzt (%s)',
    async (prefix, undo) => {
      const t = await setup()
      const bill = await t.analyzePayment(invoice({}, { amount: '100.00' }))
      const { transferId, settledAt } = await t.settle(bill.id, {
        expected: await expectedFrom(t.send, [bill.id]),
        transfer: { amountCents: 10000, iban: ibanA },
      })
      const notice = await t.analyzePayment(
        reminder({}, { amount: '105.00', principal_amount: '100.00' }),
      )
      const undone = undo
        ? await t.send('POST', `/api/transfers/${transferId}/undo`, {
            paymentIds: [bill.id],
          })
        : await t.send('POST', '/api/payments/reopen', {
            ids: [bill.id],
            settledAt,
          })
      expect(undone.statusCode, undone.body).toBe(200)
      expect(undone.json()).toEqual(
        undo
          ? { superseded: [bill.id] }
          : { ids: [bill.id], superseded: [bill.id] },
      )
      expect((await t.payment(bill.id)).status).toBe('ersetzt')
      expect((await t.payment(notice.id)).status).toBe('offen')

      const history = await t.history(bill.documentId)
      const entry = history.entries.find(
        ({ letter, text }) =>
          letter.id === bill.documentId && text.startsWith(prefix),
      )
      expect(entry?.text).toContain('ersetzt')
      expect(entry?.text).not.toContain('wieder offen')
    },
  )
})
