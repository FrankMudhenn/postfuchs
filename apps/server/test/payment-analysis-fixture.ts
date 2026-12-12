import type { PaymentDetail, TransferDetail } from '@postfuchs/shared'
import { expect } from 'vitest'
import type { Extraction } from '../src/analysis/extraction-schema.js'
import type { analysisFixture } from './analysis-fixture.js'
import { type apiClient, shownAiSettings } from './api-client.js'
import { message } from './fake-anthropic.js'
import { letters } from './letters/letters.js'
import { taskApi } from './tasks-fixture.js'

export const ibanA = 'DE89370400440532013000'
export const ibanB = 'DE02120300000000202051'
export const sender = 'Erfundene Auenwerke GmbH'
export const invoiceNumber = 'RE-AUE-26'

type ReadingPayment = NonNullable<Extraction['payment']>

export function invoice(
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

export function reminder(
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

/** Run the supplied readings through this test's worker and signed-in client. */
export function paymentAnalysis(
  fixture: ReturnType<typeof analysisFixture>,
  client: ReturnType<typeof apiClient>,
) {
  const api = taskApi(client)
  const { send } = client

  async function runAnalysis(documentId: number, reading: Extraction) {
    fixture.fake.replies.push(message(reading))
    expect(await fixture.worker.runOnce()).toBe(1)
    expect((await api.detail(documentId)).analysisStatus).toBe('complete')
  }

  async function reanalyze(documentId: number, reading: Extraction) {
    const queued = await send(
      'POST',
      `/api/documents/${documentId}/reanalyze`,
      {
        settings: await shownAiSettings(send),
        revision: fixture.shown(documentId),
      },
    )
    expect(queued.statusCode, queued.body).toBe(200)
    await runAnalysis(documentId, reading)
  }

  async function analyze(
    reading: Extraction,
    receivedAt = '2026-11-21T09:00:00.000Z',
  ) {
    const { id } = fixture.seed(
      reading.payment?.dunning_level ? letters.mahnung : letters.rechnung,
      { receivedAt },
    )
    await runAnalysis(id, reading)
    return id
  }

  async function analyzePayment(reading: Extraction, receivedAt?: string) {
    const documentId = await analyze(reading, receivedAt)
    const row = fixture.getPayment(documentId)
    expect(row, 'Die Analyse legt eine Zahlung an').toBeDefined()
    return { documentId, id: row!.id }
  }

  async function get<T>(path: string) {
    const response = await send('GET', path)
    expect(response.statusCode, response.body).toBe(200)
    return response.json<T>()
  }

  return {
    ...api,
    analyze,
    analyzePayment,
    reanalyze,
    payment: (id: number) => get<PaymentDetail>(`/api/payments/${id}`),
    transfer: (id: number) => get<TransferDetail>(`/api/transfers/${id}`),
  }
}
