import { expectedFrom } from './payment-seen-fixture.js'
import type { PaymentDetail, PaymentUpdate } from '@postfuchs/shared'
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
  await client.signUp('auenwerke.test', 'synthetic-money-findings-1')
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

  async function settle(id: number) {
    const response = await send('POST', '/api/payments/settle', {
      expected: await expectedFrom(send, [id]),
      ids: [id],
      status: 'bezahlt',
      paidAt: '2026-10-20',
      note: null,
    })
    expect(response.statusCode, response.body).toBe(200)
  }

  async function confirmRemainder(id: number) {
    const response = await send('POST', `/api/payments/${id}/remainder`, {
      remainderCents: 500,
      basisCents: 12845,
    })
    expect(response.statusCode, response.body).toBe(200)
  }

  return {
    ...api,
    send,
    analyze,
    analyzePayment,
    reanalyze,
    payment: (id: number) => get<PaymentDetail>(`/api/payments/${id}`),
    settle,
    confirmRemainder,
  }
}

describe('Unsicher gelesene IBAN des ersten Briefs', () => {
  it('warnt am zweiten Brief auch nach unsicherer Neuanalyse des ersten', async () => {
    const t = await setup()
    const first = await t.analyzePayment(invoice(), '2026-11-20T09:00:00.000Z')
    const second = await t.analyzePayment(
      invoice(
        { invoice_number: 'RE-AUE-27', letter_date: '2026-10-12' },
        { iban: ibanB },
      ),
    )
    expect((await t.payment(first.id)).ibanWarning).toBeNull()
    expect((await t.payment(second.id)).ibanWarning).toMatchObject({
      trustedIbans: [ibanA],
    })

    await t.reanalyze(
      first.documentId,
      invoice({ uncertain_fields: ['payment.iban'] }, { iban: ibanB }),
    )
    expect(await t.payment(first.id)).toMatchObject({
      iban: ibanB,
      uncertain: ['iban'],
    })
    expect(await t.payment(second.id)).toMatchObject({
      iban: ibanB,
      uncertain: [],
      ibanWarning: expect.objectContaining({ enteredByHand: false }),
    })
    expect((await t.payment(first.id)).ibanWarning).toMatchObject({
      trustedIbans: [],
    })
  })
})

describe('Unsichere IBAN des ersten Briefs bei abgehakter Zahlung', () => {
  it('warnt am zweiten Brief auch nach sicherer Neuanalyse des ersten', async () => {
    const t = await setup()
    const first = await t.analyzePayment(
      invoice({ uncertain_fields: ['payment.iban'] }),
      '2026-11-20T09:00:00.000Z',
    )
    const second = await t.analyzePayment(
      invoice(
        { invoice_number: 'RE-AUE-27', letter_date: '2026-10-12' },
        { iban: ibanA },
      ),
    )
    expect((await t.payment(second.id)).ibanWarning).toMatchObject({
      trustedIbans: [],
    })

    await t.settle(first.id)
    const edited = await t.send('PATCH', `/api/documents/${first.documentId}`, {
      summary: 'Von Hand ergänzt.',
    })
    expect(edited.statusCode, edited.body).toBe(200)

    await t.reanalyze(
      first.documentId,
      invoice({ uncertain_fields: [] }, { iban: ibanB }),
    )

    expect.soft((await t.payment(first.id)).iban).toBe(ibanA)
    expect((await t.payment(second.id)).ibanWarning).toMatchObject({
      trustedIbans: [],
    })
  })
})

describe('„Geprüft“ an der unsicheren IBAN des ersten Briefs', () => {
  it('hebt die IBAN-Warnung am zweiten Brief auf', async () => {
    const t = await setup()
    const first = await t.analyzePayment(invoice(), '2026-11-20T09:00:00.000Z')
    const second = await t.analyzePayment(
      invoice(
        { invoice_number: 'RE-AUE-27', letter_date: '2026-10-12' },
        { iban: ibanB },
      ),
    )
    await t.reanalyze(
      first.documentId,
      invoice({ uncertain_fields: ['payment.iban'] }, { iban: ibanB }),
    )
    expect((await t.payment(second.id)).ibanWarning).not.toBeNull()

    const stored = await t.payment(first.id)
    expect(stored.uncertain).toEqual(['iban'])
    const seen = {
      amountCents: stored.amountCents,
      principalCents: stored.principalCents,
      currency: stored.currency,
      recipient: stored.recipient,
      iban: stored.iban,
      referenceText: stored.referenceText,
      dueDate: stored.dueDate,
      invoiceNumber: stored.letterInvoiceNumber,
    }
    const confirmed = await t.send('PUT', `/api/payments/${first.id}`, {
      ...seen,
      stamp: stored.stamp,
      confirmed: ['iban'],
    } satisfies PaymentUpdate)
    expect(confirmed.statusCode, confirmed.body).toBe(204)

    expect.soft((await t.payment(first.id)).uncertain).toEqual([])
    expect((await t.payment(second.id)).ibanWarning).toBeNull()
  })
})

describe('Unsicher-Markierungen nach Bearbeitung von Hand', () => {
  it('warnt vor den neu gelesenen 900,00 € nach einer Änderung der Zusammenfassung', async () => {
    const t = await setup()
    const bill = await t.analyzePayment(invoice())
    expect(await t.payment(bill.id)).toMatchObject({
      amountCents: 12345,
      uncertain: [],
    })
    const edited = await t.send('PATCH', `/api/documents/${bill.documentId}`, {
      summary: 'Korrigierte Zusammenfassung der Abrechnung.',
    })
    expect(edited.statusCode, edited.body).toBe(200)

    await t.reanalyze(
      bill.documentId,
      invoice({ uncertain_fields: ['payment.amount'] }, { amount: '900.00' }),
    )

    expect
      .soft((await t.detail(bill.documentId)).summary)
      .toBe('Korrigierte Zusammenfassung der Abrechnung.')
    expect(await t.payment(bill.id)).toMatchObject({
      amountCents: 90000,
      iban: ibanA,
      uncertain: ['amount'],
    })
  })
})

describe('Brief ohne Vorgang behält die Unsicher-Markierungen seiner Zahlung', () => {
  it('behält den unsicher gelesenen Betrag bei einer Neuanalyse', async () => {
    const t = await setup()
    const bill = await t.analyzePayment(
      invoice({ uncertain_fields: ['payment.amount'] }),
    )
    expect(await t.payment(bill.id)).toMatchObject({
      amountCents: 12345,
      uncertain: ['amount'],
    })
    const detached = await t.send(
      'PUT',
      `/api/documents/${bill.documentId}/case`,
      { caseId: null },
    )
    expect(detached.statusCode, detached.body).toBe(200)

    await t.reanalyze(
      bill.documentId,
      invoice({ uncertain_fields: [] }, { amount: '900.00' }),
    )

    expect(await t.payment(bill.id)).toMatchObject({
      amountCents: 12345,
      uncertain: ['amount'],
    })
  })
})

describe('Mahnung mit anderem Aktenzeichen', () => {
  it('hält Rechnung A und die unnummerierte Mahnung zu Akte B offen', async () => {
    const t = await setup()
    const bill = await t.analyzePayment(invoice({ file_number: 'AKTE-A-2026' }))
    const notice = await t.analyzePayment(
      reminder({ file_number: 'AKTE-B-2026', invoice_number: null }),
    )

    expect
      .soft((await t.payment(notice.id)).caseId)
      .not.toBe((await t.payment(bill.id)).caseId)
    expect.soft((await t.payment(bill.id)).status).toBe('offen')
    expect.soft((await t.payment(notice.id)).status).toBe('offen')
    // It may still be about that claim: the user is asked to check.
    expect.soft((await t.payment(notice.id)).caseUncertain).toBe(true)
    expect((await t.payments()).summary.totals).toEqual([
      { currency: 'EUR', amountCents: 25190 },
    ])
  })
})

describe('claims in different currencies', () => {
  it.each(['invoice', 'reminder'])(
    'keeps both amounts open for one file number (%s first)',
    async (firstLetter) => {
      const t = await setup()
      const fields = { file_number: 'AKTE-GELD', invoice_number: null }
      const bill = invoice(fields, { amount: '100.00', reference: null })
      const notice = reminder(fields, {
        amount: '500.00',
        principal_amount: null,
        currency: 'USD',
      })
      const [first, second] =
        firstLetter === 'invoice' ? [bill, notice] : [notice, bill]
      const a = await t.analyzePayment(first)
      const b = await t.analyzePayment(second)
      const original = await t.payment(a.id)
      const incoming = await t.payment(b.id)
      expect.soft(original.status).toBe('offen')
      expect
        .soft(incoming)
        .toMatchObject({ status: 'offen', caseUncertain: true })
      expect.soft(incoming.caseId).not.toBe(original.caseId)
      expect((await t.payments()).summary.totals).toEqual([
        { currency: 'EUR', amountCents: 10000 },
        { currency: 'USD', amountCents: 50000 },
      ])
    },
  )

  it.each([false, true])(
    'keeps a reminder open despite a matching invoice number and payment date (trashed: %s)',
    async (trashed) => {
      const t = await setup()
      const bill = await t.analyzePayment(invoice())
      await t.settle(bill.id)
      if (trashed) {
        const moved = await t.send('POST', '/api/trash', {
          ids: [bill.documentId],
        })
        expect(moved.statusCode).toBe(200)
      }
      const notice = await t.analyzePayment(
        reminder({ letter_date: '2026-10-15' }, { currency: 'USD' }),
      )
      const first = await t.payment(bill.id)
      const second = await t.payment(notice.id)
      expect(first).toMatchObject({
        status: 'bezahlt',
        currency: 'EUR',
        amountCents: 12345,
      })
      expect(second.caseId).not.toBe(first.caseId)
      expect(second).toMatchObject({
        status: 'offen',
        caseUncertain: true,
        paidInCase: null,
        reopenedAfter: null,
      })
      expect((await t.payments()).summary.totals).toEqual([
        { currency: 'USD', amountCents: 12845 },
      ])
    },
  )

  it.each([sender, null])(
    'splits a changed currency on re-analysis (sender: %s) and joins a corrected reading again',
    async (sender_name) => {
      const t = await setup()
      const bill = await t.analyzePayment(invoice())
      const notice = await t.analyzePayment(reminder())
      const { caseId } = await t.payment(bill.id)
      expect(await t.payment(bill.id)).toMatchObject({ status: 'ersetzt' })
      expect(await t.payment(notice.id)).toMatchObject({
        caseId,
        status: 'offen',
      })
      await t.reanalyze(
        notice.documentId,
        reminder({ sender_name }, { currency: 'USD' }),
      )
      const dollar = await t.payment(notice.id)
      expect(dollar.caseId).not.toBe(caseId)
      expect(dollar.caseUncertain).toBe(true)
      expect((await t.payments()).summary.totals).toEqual([
        { currency: 'EUR', amountCents: 12345 },
        { currency: 'USD', amountCents: 12845 },
      ])
      await t.reanalyze(notice.documentId, reminder())
      expect(await t.payment(notice.id)).toMatchObject({
        caseId,
        caseUncertain: false,
      })
      expect((await t.payments()).summary.totals).toEqual([
        { currency: 'EUR', amountCents: 12845 },
      ])
    },
  )

  it('keeps a collection letter separate from the original invoice', async () => {
    const t = await setup()
    const bill = await t.analyzePayment(invoice())
    const collection = await t.analyzePayment(
      invoice(
        {
          sender_name: 'Erfundenes Inkasso Kontor GmbH',
          sender_kind: 'inkasso_anwalt',
          creditor_name: sender,
          letter_date: '2026-10-29',
        },
        { currency: 'USD' },
      ),
    )
    const original = await t.payment(bill.id)
    const incoming = await t.payment(collection.id)
    expect(original).toMatchObject({ status: 'offen', currency: 'EUR' })
    expect(incoming).toMatchObject({
      status: 'offen',
      currency: 'USD',
      caseUncertain: true,
    })
    expect(incoming.caseId).not.toBe(original.caseId)
  })

  it.each(['RE-A', invoiceNumber])(
    'keeps the paid claim and its copy together when a new reading gives a different currency (%s)',
    async (number) => {
      const t = await setup()
      const original = await t.analyzePayment(
        invoice({ invoice_number: 'RE-A' }),
      )
      const paid = await t.analyzePayment(invoice({ invoice_number: 'RE-A' }))
      await t.settle(paid.id)
      const { caseId } = await t.payment(paid.id)
      const bill = await t.analyzePayment(invoice({}, { currency: 'USD' }))
      await t.reanalyze(
        paid.documentId,
        invoice({ invoice_number: number }, { currency: 'USD' }),
      )
      expect(await t.payment(paid.id)).toMatchObject({
        caseId,
        status: 'bezahlt',
        currency: 'EUR',
        amountCents: 12345,
      })
      expect(await t.payment(original.id)).toMatchObject({
        caseId,
        status: 'ersetzt',
      })
      expect(await t.payment(bill.id)).toMatchObject({
        status: 'offen',
        amountCents: 12345,
        currency: 'USD',
      })
      expect((await t.payments()).summary.totals).toEqual([
        { currency: 'USD', amountCents: 12345 },
      ])
    },
  )

  it('keeps an unreadable payment apart from a new reference in another currency', async () => {
    const t = await setup()
    const bill = await t.analyzePayment(invoice())
    const notice = await t.analyzePayment(
      reminder({ invoice_number: 'RE-B' }, { currency: 'USD' }),
    )
    await t.reanalyze(notice.documentId, reminder({}, { amount: 'unreadable' }))
    const first = await t.payment(bill.id)
    const second = await t.payment(notice.id)
    expect(second.caseId).not.toBe(first.caseId)
    expect(second).toMatchObject({
      status: 'offen',
      amountCents: 12845,
      currency: 'USD',
    })
    expect(first.status).toBe('offen')
  })

  it.each([
    { paid: 'EUR', open: 'USD', amountCents: 12845 },
    { paid: 'USD', open: 'EUR', amountCents: 12345 },
  ])(
    'keeps a manual assignment and the $open claim open after settling the $paid claim',
    async ({ paid, open, amountCents }) => {
      const t = await setup()
      const bill = await t.analyzePayment(invoice())
      const { caseId } = await t.payment(bill.id)
      const reading = reminder(
        { letter_date: '2026-10-15' },
        { currency: 'USD' },
      )
      const notice = await t.analyzePayment(reading)
      const assigned = await t.send(
        'PUT',
        `/api/documents/${notice.documentId}/case`,
        { caseId },
      )
      expect(assigned.statusCode).toBe(200)
      expect((await t.payments()).summary.totals).toEqual([
        { currency: 'EUR', amountCents: 12345 },
        { currency: 'USD', amountCents: 12845 },
      ])
      const [settled, remaining] =
        paid === 'EUR' ? [bill, notice] : [notice, bill]
      await t.settle(settled.id)
      await t.reanalyze(notice.documentId, reading)
      await t.reanalyze(bill.documentId, invoice())
      expect((await t.detail(notice.documentId)).case).toMatchObject({
        id: caseId,
        status: 'offen',
        documentCount: 2,
      })
      expect(await t.payment(settled.id)).toMatchObject({
        caseId,
        status: 'bezahlt',
        currency: paid,
      })
      expect(await t.payment(remaining.id)).toMatchObject({
        caseId,
        status: 'offen',
        currency: open,
        paidInCase: null,
        reopenedAfter: null,
      })
      expect((await t.payments()).summary.totals).toEqual([
        { currency: open, amountCents },
      ])

      // Re-scanning either paid letter must not open another claim.
      const duplicate = paid === 'EUR' ? invoice() : reading
      const copy = await t.analyzePayment(duplicate)
      expect(await t.payment(copy.id)).toMatchObject({
        caseId,
        status: 'ersetzt',
        currency: paid,
        amountCents: paid === 'EUR' ? 12345 : 12845,
      })
      await t.reanalyze(copy.documentId, duplicate)
      expect(await t.payment(copy.id)).toMatchObject({
        caseId,
        status: 'ersetzt',
      })
      await t.reanalyze(bill.documentId, invoice())
      expect((await t.payment(bill.id)).caseId).toBe(caseId)
      expect((await t.payment(settled.id)).status).toBe('bezahlt')
      expect((await t.payment(remaining.id)).status).toBe('offen')
      expect((await t.payments()).summary.totals).toEqual([
        { currency: open, amountCents },
      ])
    },
  )

  it('compares the currency of the matching invoice in a mixed case', async () => {
    const t = await setup()
    const euro = await t.analyzePayment(invoice({ invoice_number: 'RE-A' }))
    const { caseId } = await t.payment(euro.id)
    const dollars = await t.analyzePayment(
      invoice(
        { invoice_number: 'RE-B' },
        { amount: '500.00', currency: 'USD' },
      ),
    )
    const assigned = await t.send(
      'PUT',
      `/api/documents/${dollars.documentId}/case`,
      { caseId },
    )
    expect(assigned.statusCode).toBe(200)
    const notice = await t.analyzePayment(
      reminder(
        { invoice_number: 'RE-B' },
        { amount: '510.00', principal_amount: '500.00' },
      ),
    )
    expect(await t.payment(notice.id)).toMatchObject({
      status: 'offen',
      caseUncertain: true,
    })
    expect((await t.payment(euro.id)).status).toBe('offen')
    expect((await t.payments()).summary.totals).toEqual([
      { currency: 'EUR', amountCents: 63345 },
      { currency: 'USD', amountCents: 50000 },
    ])
  })

  it('still matches copies and confirms only the remainder in the matching currency', async () => {
    const t = await setup()
    const original = await t.analyzePayment(invoice())
    const copy = await t.analyzePayment(invoice())
    const dollars = await t.analyzePayment(invoice({}, { currency: 'USD' }))
    const { caseId } = await t.payment(original.id)
    expect(await t.payment(original.id)).toMatchObject({ status: 'ersetzt' })
    expect(await t.payment(copy.id)).toMatchObject({ caseId, status: 'offen' })
    await t.settle(copy.id)
    const notice = await t.analyzePayment(reminder())
    expect(await t.payment(notice.id)).toMatchObject({
      caseId,
      status: 'offen',
      caseUncertain: false,
      paidInCase: { suggestedRemainderCents: 500 },
    })
    await t.confirmRemainder(notice.id)
    expect(await t.payment(dollars.id)).toMatchObject({
      status: 'offen',
      amountCents: 12345,
    })
    expect((await t.payments()).summary.totals).toEqual([
      { currency: 'EUR', amountCents: 500 },
      { currency: 'USD', amountCents: 12345 },
    ])
  })
})

describe('Mahnung in einem bezahlten Vorgang liest ein anderes Aktenzeichen', () => {
  it('öffnet die Mahnung in einem eigenen, unsicheren Vorgang', async () => {
    const t = await setup()
    const bill = await t.analyzePayment(invoice({ file_number: 'AKTE-A-2026' }))
    await t.settle(bill.id)
    const notice = await t.analyzePayment(
      reminder({
        invoice_number: null,
        file_number: null,
        letter_date: '2026-10-15',
      }),
    )
    const billCaseId = (await t.payment(bill.id)).caseId
    expect(await t.payment(notice.id)).toMatchObject({
      caseId: billCaseId,
      status: 'ersetzt',
    })

    await t.reanalyze(
      notice.documentId,
      reminder({
        invoice_number: null,
        file_number: 'AKTE-B-2026',
        letter_date: '2026-10-15',
      }),
    )

    const noticePayment = await t.payment(notice.id)
    expect.soft(noticePayment.caseId).not.toBe(billCaseId)
    expect.soft(noticePayment).toMatchObject({
      status: 'offen',
      caseUncertain: true,
    })
    expect((await t.payments()).summary.totals).toEqual([
      { currency: 'EUR', amountCents: 12845 },
    ])
  })
})

describe('Inkassobrief mit eigenem Aktenzeichen', () => {
  it('ordnet den Inkassobrief der Forderung des Gläubigers zu', async () => {
    const t = await setup()
    const bill = await t.analyzePayment(invoice({ file_number: 'AZ-AUE-1' }))
    const notice = await t.analyzePayment(
      reminder({
        sender_name: 'Erfundenes Inkasso Kontor GmbH',
        sender_kind: 'inkasso_anwalt',
        creditor_name: sender,
        invoice_number: null,
        file_number: 'INK-4242',
      }),
    )

    const billPayment = await t.payment(bill.id)
    const noticePayment = await t.payment(notice.id)
    expect.soft(noticePayment.caseId).toBe(billPayment.caseId)
    expect.soft(billPayment.status).toBe('ersetzt')
    expect.soft(noticePayment).toMatchObject({
      status: 'offen',
      caseUncertain: false,
    })
    expect((await t.payments()).summary.totals).toEqual([
      { currency: 'EUR', amountCents: 12845 },
    ])
  })
})

describe('Rechnung des Gläubigers nach einem Inkassobrief mit eigenem Aktenzeichen', () => {
  it('ordnet die später eingegangene Rechnung dem offenen Inkassobrief zu', async () => {
    const t = await setup()
    const collection = await t.analyzePayment(
      reminder({
        sender_name: 'Erfundenes Inkasso Kontor GmbH',
        sender_kind: 'inkasso_anwalt',
        creditor_name: sender,
        invoice_number: null,
        file_number: 'INK-4242',
        letter_date: '2026-10-29',
      }),
      '2026-11-19T09:00:00.000Z',
    )
    const bill = await t.analyzePayment(
      invoice({ invoice_number: null, file_number: 'AZ-AUE-1' }),
      '2026-11-20T09:00:00.000Z',
    )

    const collectionPayment = await t.payment(collection.id)
    expect.soft(await t.payment(bill.id)).toMatchObject({
      caseId: collectionPayment.caseId,
      status: 'ersetzt',
    })
    expect.soft(collectionPayment.status).toBe('offen')
    expect((await t.payments()).summary.totals).toEqual([
      { currency: 'EUR', amountCents: 12845 },
    ])
  })
})

describe('Inkassobrief ohne Mahnstufe vor der Rechnung', () => {
  it('ordnet die später eingegangene Rechnung dem offenen Inkassobrief zu', async () => {
    const t = await setup()
    const collection = await t.analyzePayment(
      invoice(
        {
          sender_name: 'Erfundenes Inkasso Kontor GmbH',
          sender_kind: 'inkasso_anwalt',
          creditor_name: sender,
          document_type: 'rechnung',
          invoice_number: null,
          file_number: null,
          letter_date: '2026-10-29',
        },
        { amount: '128.45', principal_amount: '123.45', reference: null },
      ),
      '2026-11-19T09:00:00.000Z',
    )
    const bill = await t.analyzePayment(
      invoice({ invoice_number: null }),
      '2026-11-20T09:00:00.000Z',
    )

    const billPayment = await t.payment(bill.id)
    const collectionPayment = await t.payment(collection.id)
    expect.soft(billPayment.caseId).toBe(collectionPayment.caseId)
    expect.soft(billPayment.status).toBe('ersetzt')
    expect.soft(collectionPayment.status).toBe('offen')
    expect((await t.payments()).summary.totals).toEqual([
      { currency: 'EUR', amountCents: 12845 },
    ])
  })
})

describe('Aktenzeichen eines Inkassobriefs ohne Mahnstufe', () => {
  it('ordnet die eigene Mahnung des Gläubigers sicher der Rechnung zu', async () => {
    const t = await setup()
    const bill = await t.analyzePayment(
      invoice({ invoice_number: null, file_number: null }),
    )
    await t.analyzePayment(
      invoice(
        {
          sender_name: 'Erfundenes Inkasso Kontor GmbH',
          sender_kind: 'inkasso_anwalt',
          creditor_name: sender,
          document_type: 'rechnung',
          invoice_number: null,
          file_number: 'INK-4242',
          letter_date: '2026-10-29',
        },
        { amount: '128.45', principal_amount: '123.45', reference: null },
      ),
    )
    const notice = await t.analyzePayment(
      reminder({
        invoice_number: null,
        file_number: 'AZ-AUE-1',
        letter_date: '2026-11-05',
      }),
    )

    const noticePayment = await t.payment(notice.id)
    expect.soft(noticePayment.caseUncertain).toBe(false)
    expect.soft(noticePayment.caseId).toBe((await t.payment(bill.id)).caseId)
    expect((await t.payments()).summary.totals).toEqual([
      { currency: 'EUR', amountCents: 12845 },
    ])
  })
})

describe('Eigene Mahnung des Gläubigers nach einem Inkassobrief', () => {
  it('ordnet die eigene Mahnung trotz des anderen Aktenzeichens demselben Vorgang zu', async () => {
    const t = await setup()
    const collection = await t.analyzePayment(
      reminder(
        {
          sender_name: 'Erfundenes Inkasso Kontor GmbH',
          sender_kind: 'inkasso_anwalt',
          creditor_name: sender,
          invoice_number: null,
          file_number: 'INK-4242',
          letter_date: '2026-10-29',
        },
        { amount: '150.00' },
      ),
    )
    const notice = await t.analyzePayment(
      reminder({
        invoice_number: null,
        file_number: 'AZ-AUE-1',
        letter_date: '2026-11-05',
      }),
    )

    const collectionPayment = await t.payment(collection.id)
    expect.soft(await t.payment(notice.id)).toMatchObject({
      caseId: collectionPayment.caseId,
      status: 'offen',
      caseUncertain: false,
    })
    expect.soft(collectionPayment.status).toBe('ersetzt')
    expect((await t.payments()).summary.totals).toEqual([
      { currency: 'EUR', amountCents: 12845 },
    ])
  })
})

describe('Hinweis „Vorgang unsicher“ nach Bearbeitung von Hand', () => {
  it('behält den Hinweis und beide offenen Beträge bei einer Neuanalyse', async () => {
    const t = await setup()
    await t.analyzePayment(invoice({ file_number: 'AKTE-A-2026' }))
    const reading = reminder({
      file_number: 'AKTE-B-2026',
      invoice_number: null,
    })
    const notice = await t.analyzePayment(reading)
    expect((await t.payment(notice.id)).caseUncertain).toBe(true)

    const edited = await t.send(
      'PATCH',
      `/api/documents/${notice.documentId}`,
      {
        summary: 'Von Hand ergänzte Zusammenfassung.',
      },
    )
    expect(edited.statusCode, edited.body).toBe(200)

    await t.reanalyze(notice.documentId, reading)

    expect.soft(await t.payment(notice.id)).toMatchObject({
      caseUncertain: true,
      status: 'offen',
    })
    expect((await t.payments()).summary.totals).toEqual([
      { currency: 'EUR', amountCents: 25190 },
    ])
  })
})

describe('Hinweis „Vorgang unsicher“ an einem bezahlten Brief', () => {
  it('behält den Hinweis bei einer Neuanalyse ohne gelesene Zahlung', async () => {
    const t = await setup()
    await t.analyzePayment(invoice({ file_number: 'AKTE-A-2026' }))
    const reading = reminder({
      file_number: 'AKTE-B-2026',
      invoice_number: null,
    })
    const notice = await t.analyzePayment(reading)
    expect((await t.payment(notice.id)).caseUncertain).toBe(true)
    await t.settle(notice.id)

    await t.reanalyze(notice.documentId, { ...reading, payment: null })

    const noticePayment = await t.payment(notice.id)
    expect.soft(noticePayment.status).toBe('bezahlt')
    expect(noticePayment.caseUncertain).toBe(true)
  })
})

describe('Mahnstufe beim Betragsabgleich', () => {
  const unnumbered = reminder({
    document_type: 'rechnung',
    invoice_number: null,
  })

  it.each([
    {
      order: 'Mahnung zuerst',
      readings: [unnumbered, invoice()],
      billIndex: 1,
      noticeIndex: 0,
    },
    {
      order: 'Original zuerst',
      readings: [invoice(), unnumbered],
      billIndex: 0,
      noticeIndex: 1,
    },
  ])(
    'zählt nur 128,45 € bei Scanreihenfolge „$order“',
    async ({ readings, billIndex, noticeIndex }) => {
      const t = await setup()
      const first = await t.analyzePayment(
        readings[0]!,
        '2026-11-19T09:00:00.000Z',
      )
      const second = await t.analyzePayment(
        readings[1]!,
        '2026-11-20T09:00:00.000Z',
      )
      const scanned = [first, second]
      const bill = scanned[billIndex]!
      const notice = scanned[noticeIndex]!
      expect.soft((await t.payment(bill.id)).status).toBe('ersetzt')
      expect
        .soft(await t.payment(notice.id))
        .toMatchObject({ dunningLevel: 1, status: 'offen' })
      expect((await t.payments()).summary.totals).toEqual([
        { currency: 'EUR', amountCents: 12845 },
      ])
    },
  )
})

describe('Endgültig gelöschter erster Brief mit unsicherer IBAN', () => {
  it('warnt am zweiten Brief nach sicherer Neuanalyse seiner IBAN', async () => {
    const t = await setup()
    const first = await t.analyzePayment(
      invoice({ uncertain_fields: ['payment.iban'] }),
      '2026-11-20T09:00:00.000Z',
    )
    const second = await t.analyzePayment(
      invoice(
        {
          invoice_number: 'RE-AUE-27',
          letter_date: '2026-10-12',
          uncertain_fields: ['payment.iban'],
        },
        { iban: ibanB },
      ),
      '2026-11-21T09:00:00.000Z',
    )
    const moved = await t.send('POST', '/api/trash', {
      ids: [first.documentId],
    })
    expect(moved.statusCode, moved.body).toBe(200)
    const purged = await t.send('POST', '/api/trash/purge', {
      ids: [first.documentId],
      seenAt: '2026-11-23T11:00:00.000Z',
    })
    expect(purged.statusCode, purged.body).toBe(200)
    expect(purged.json()).toEqual({ count: 1 })

    await t.reanalyze(
      second.documentId,
      invoice(
        {
          invoice_number: 'RE-AUE-27',
          letter_date: '2026-10-12',
          uncertain_fields: [],
        },
        { iban: ibanB },
      ),
    )

    expect((await t.payment(second.id)).ibanWarning).toMatchObject({
      trustedIbans: [],
    })
  })
})

describe('Wiederverwendete Rechnungsnummer nach Papierkorb', () => {
  it('zählt die neue Forderung über 87,21 € trotz der bezahlten Vorgängerin', async () => {
    const t = await setup()
    const old = await t.analyzePayment(invoice(), '2026-11-19T09:00:00.000Z')
    await t.settle(old.id)
    const moved = await t.send('POST', '/api/trash', { ids: [old.documentId] })
    expect(moved.statusCode, moved.body).toBe(200)
    const current = await t.analyzePayment(
      invoice(
        { letter_date: '2026-10-15' },
        { amount: '87.21', due_date: '2026-11-15' },
      ),
    )

    expect
      .soft((await t.payment(current.id)).caseId)
      .not.toBe((await t.payment(old.id)).caseId)
    expect.soft((await t.payment(current.id)).status).toBe('offen')
    expect((await t.payments()).summary.totals).toEqual([
      { currency: 'EUR', amountCents: 8721 },
    ])
  })
})

describe('Erneut eingelesene Rechnung, deren bezahltes Original im Papierkorb liegt', () => {
  it('hält die neue Zahlung offen und verweist auf die bezahlte Zahlung', async () => {
    const t = await setup()
    const old = await t.analyzePayment(invoice(), '2026-11-19T09:00:00.000Z')
    await t.settle(old.id)
    const moved = await t.send('POST', '/api/trash', { ids: [old.documentId] })
    expect(moved.statusCode, moved.body).toBe(200)
    const current = await t.analyzePayment(invoice())

    const payment = await t.payment(current.id)
    expect.soft(payment.status).toBe('offen')
    expect
      .soft(payment.duplicates)
      .toEqual([expect.objectContaining({ paymentId: old.id })])
    expect((await t.payments()).summary.totals).toEqual([
      { currency: 'EUR', amountCents: 12345 },
    ])
  })
})

describe('Kopie eines bezahlten Briefs im Papierkorb bei Neuanalyse', () => {
  it('lässt den verbliebenen Brief im bisherigen Vorgang und seine Zahlung ersetzt', async () => {
    const t = await setup()
    const original = await t.analyzePayment(
      invoice(),
      '2026-11-19T09:00:00.000Z',
    )
    const copy = await t.analyzePayment(invoice(), '2026-11-20T09:00:00.000Z')
    const originalPayment = await t.payment(original.id)
    const copyPayment = await t.payment(copy.id)
    const caseId = originalPayment.caseId
    expect(caseId).toEqual(expect.any(Number))
    expect(copyPayment.caseId).toBe(caseId)
    expect(
      [originalPayment, copyPayment].filter(({ status }) => status === 'offen'),
    ).toHaveLength(1)

    const [open, remaining] =
      originalPayment.status === 'offen' ? [original, copy] : [copy, original]
    await t.settle(open.id)
    const moved = await t.send('POST', '/api/trash', { ids: [open.documentId] })
    expect(moved.statusCode, moved.body).toBe(200)
    expect((await t.payment(remaining.id)).status).toBe('ersetzt')
    expect((await t.payments()).summary.totals).toEqual([])

    await t.reanalyze(remaining.documentId, invoice())

    expect.soft(await t.payment(remaining.id)).toMatchObject({
      caseId,
      status: 'ersetzt',
    })
    expect((await t.payments()).summary.totals).toEqual([])
  })
})

describe('Absenderkorrektur von Hand', () => {
  it('lässt die korrigierte Rechnung bei B offen, wenn A dieselbe Nummer mahnt', async () => {
    const t = await setup()
    const bill = await t.analyzePayment(invoice())
    const otherLetter = await t.analyze({
      ...letters.info.expected,
      sender_name: 'Erfundener Birkenhandel GmbH',
    })
    const senderB = (await t.detail(otherLetter)).sender!
    const patched = await t.send('PATCH', `/api/documents/${bill.documentId}`, {
      senderId: senderB.id,
    })
    expect(patched.statusCode, patched.body).toBe(200)
    expect((await t.detail(bill.documentId)).sender).toEqual(senderB)

    const notice = await t.analyzePayment(reminder())
    expect
      .soft((await t.payment(notice.id)).caseId)
      .not.toBe((await t.payment(bill.id)).caseId)
    expect.soft((await t.payment(bill.id)).status).toBe('offen')
    expect((await t.payment(notice.id)).status).toBe('offen')
  })

  it('lässt die Rechnung nach Korrektur per neuem Absendernamen getrennt offen', async () => {
    const t = await setup()
    const bill = await t.analyzePayment(invoice())
    const patched = await t.send('PATCH', `/api/documents/${bill.documentId}`, {
      senderName: 'Erfundener Birkenhandel GmbH',
    })
    expect(patched.statusCode, patched.body).toBe(200)
    expect((await t.detail(bill.documentId)).sender?.name).toBe(
      'Erfundener Birkenhandel GmbH',
    )

    const notice = await t.analyzePayment(reminder())
    const billPayment = await t.payment(bill.id)
    const noticePayment = await t.payment(notice.id)
    expect.soft(noticePayment.caseId).not.toBe(billPayment.caseId)
    expect.soft(billPayment.status).toBe('offen')
    expect(noticePayment.status).toBe('offen')
  })
})

describe('Unsichere Hauptforderung bei bestätigtem Rest', () => {
  it('behält die Prüfpflicht bei einer Neuanalyse ohne gelesene Zahlung', async () => {
    const t = await setup()
    const bill = await t.analyzePayment(invoice())
    await t.settle(bill.id)
    const reading = reminder({ uncertain_fields: ['payment.principal_amount'] })
    const notice = await t.analyzePayment(reading)
    await t.confirmRemainder(notice.id)
    expect(await t.payment(notice.id)).toMatchObject({
      payableCents: 500,
      uncertain: ['principal_amount'],
    })

    await t.reanalyze(notice.documentId, {
      ...reading,
      uncertain_fields: [],
      payment: null,
    })

    expect(await t.payment(notice.id)).toMatchObject({
      status: 'offen',
      amountCents: 12845,
      payableCents: 500,
      remainder: { remainderCents: 500, current: true },
      uncertain: ['principal_amount'],
    })
  })
})

describe('Bestätigter Rest wandert mit dem Brief', () => {
  it('zählt im neuen Vorgang weiterhin genau 5,00 €', async () => {
    const t = await setup()
    const first = await t.analyzePayment(
      invoice({ invoice_number: 'RE-AUE-R1' }, { reference: 'RE-AUE-R1' }),
    )
    await t.settle(first.id)
    const second = await t.analyzePayment(
      invoice(
        { invoice_number: 'RE-AUE-R2', letter_date: '2026-10-02' },
        { reference: 'RE-AUE-R2', due_date: '2026-10-16' },
      ),
    )
    await t.settle(second.id)
    const firstCaseId = (await t.payment(first.id)).caseId
    const secondCaseId = (await t.payment(second.id)).caseId
    expect(firstCaseId).not.toBe(secondCaseId)

    const notice = await t.analyzePayment(
      reminder({ invoice_number: 'RE-AUE-R1' }),
    )
    expect((await t.payment(notice.id)).caseId).toBe(firstCaseId)
    await t.confirmRemainder(notice.id)

    await t.reanalyze(notice.documentId, {
      ...reminder({ invoice_number: 'RE-AUE-R2' }),
      payment: null,
    })

    expect.soft(await t.payment(notice.id)).toMatchObject({
      caseId: secondCaseId,
      status: 'offen',
      payableCents: 500,
    })
    expect((await t.payments()).summary.totals).toEqual([
      { currency: 'EUR', amountCents: 500 },
    ])
  })
})

describe('Bestätigter Rest, der im neuen Vorgang nicht gilt', () => {
  it('bleibt im bisherigen Vorgang und lässt die offenen 900,00 € stehen', async () => {
    const t = await setup()
    const first = await t.analyzePayment(
      invoice({ invoice_number: 'RE-AUE-R1' }, { reference: 'RE-AUE-R1' }),
    )
    await t.settle(first.id)
    const second = await t.analyzePayment(
      invoice(
        { invoice_number: 'RE-AUE-R2', letter_date: '2026-10-02' },
        { amount: '900.00', reference: 'RE-AUE-R2', due_date: '2026-10-16' },
      ),
    )
    const firstCaseId = (await t.payment(first.id)).caseId
    const secondCaseId = (await t.payment(second.id)).caseId
    expect(firstCaseId).not.toBe(secondCaseId)

    const notice = await t.analyzePayment(
      reminder({ invoice_number: 'RE-AUE-R1' }),
    )
    expect((await t.payment(notice.id)).caseId).toBe(firstCaseId)
    await t.confirmRemainder(notice.id)

    // The re-analysis reads the number of the open 900 € invoice.
    await t.reanalyze(notice.documentId, {
      ...reminder({ invoice_number: 'RE-AUE-R2' }),
      payment: null,
    })

    expect.soft(await t.payment(second.id)).toMatchObject({
      caseId: secondCaseId,
      status: 'offen',
      amountCents: 90000,
    })
    // The letter now names R2, so the confirmation no longer fits: rather
    // the full 128,45 € open (with the hint) than a lost claim.
    expect.soft(await t.payment(notice.id)).toMatchObject({
      caseId: firstCaseId,
      status: 'offen',
      amountCents: 12845,
      payableCents: 12845,
      remainder: { remainderCents: 500, current: false },
    })
    expect((await t.detail(notice.documentId)).case?.id).toBe(firstCaseId)
    expect((await t.payments()).summary.totals).toEqual([
      { currency: 'EUR', amountCents: 102845 },
    ])
  })
})

describe('Bezahlter Brief bei Neuanalyse ohne Zahlung', () => {
  it('hält Brief und bezahlte Forderung im ursprünglichen Vorgang', async () => {
    const t = await setup()
    const bill = await t.analyzePayment(invoice({ invoice_number: 'R1' }))
    await t.settle(bill.id)
    const second = await t.analyzePayment(
      invoice(
        { invoice_number: 'R2', letter_date: '2026-10-15' },
        { amount: '87.21' },
      ),
    )
    const r1 = (await t.detail(bill.documentId)).case!.id
    const r2 = (await t.detail(second.documentId)).case!.id
    expect(r1).not.toBe(r2)

    await t.reanalyze(bill.documentId, {
      ...invoice({ invoice_number: 'R2' }),
      payment: null,
    })

    expect.soft((await t.detail(bill.documentId)).case?.id).toBe(r1)
    expect.soft(await t.payment(bill.id)).toMatchObject({
      caseId: r1,
      status: 'bezahlt',
      amountCents: 12345,
    })
    expect.soft(await t.payment(second.id)).toMatchObject({
      caseId: r2,
      status: 'offen',
      amountCents: 8721,
    })
    expect((await t.payments()).summary.totals).toEqual([
      { currency: 'EUR', amountCents: 8721 },
    ])
  })
})

describe('Bezahlte Rechnung, neu als Mahnung ohne Zahlung gelesen', () => {
  it('behält die bezahlte Rechnung im eigenen Vorgang und die ältere Rechnung offen', async () => {
    const t = await setup()
    const billB = await t.analyzePayment(
      invoice(
        { invoice_number: null, letter_date: '2026-09-15' },
        { reference: null, due_date: '2026-09-30' },
      ),
    )
    const billA = await t.analyzePayment(
      invoice(
        { invoice_number: null, letter_date: '2026-10-01' },
        { reference: null, due_date: '2026-10-15' },
      ),
    )
    await t.settle(billA.id)
    const caseA = (await t.detail(billA.documentId)).case!.id
    const caseB = (await t.detail(billB.documentId)).case!.id
    expect(caseA).not.toBe(caseB)
    expect((await t.payment(billB.id)).status).toBe('offen')

    await t.reanalyze(billA.documentId, {
      ...invoice({ invoice_number: null, letter_date: '2026-10-01' }),
      document_type: 'mahnung',
      payment: null,
    })

    expect.soft(await t.payment(billB.id)).toMatchObject({
      caseId: caseB,
      status: 'offen',
    })
    expect.soft(await t.payment(billA.id)).toMatchObject({
      caseId: caseA,
      status: 'bezahlt',
    })
    expect.soft((await t.detail(billA.documentId)).case?.id).toBe(caseA)
    expect((await t.payments()).summary.totals).toEqual([
      { currency: 'EUR', amountCents: 12345 },
    ])
  })
})

describe('Aktenzeichen eines Begleitschreibens', () => {
  it('ordnet die Mahnung trotz abweichendem Aktenzeichen des Begleitschreibens der Rechnung zu', async () => {
    const t = await setup()
    const bill = await t.analyzePayment(invoice({ file_number: null }))
    const billCaseId = (await t.payment(bill.id)).caseId
    const information = await t.analyze({
      ...letters.info.expected,
      sender_name: sender,
      invoice_number: invoiceNumber,
      file_number: 'AKTE-A-2026',
      letter_date: '2026-10-02',
    })
    expect((await t.detail(information)).case?.id).toBe(billCaseId)

    const notice = await t.analyzePayment(
      reminder({ file_number: 'AKTE-B-2026', invoice_number: null }),
    )

    expect.soft(await t.payment(notice.id)).toMatchObject({
      caseId: billCaseId,
      status: 'offen',
    })
    expect.soft((await t.payment(bill.id)).status).toBe('ersetzt')
    expect((await t.payments()).summary.totals).toEqual([
      { currency: 'EUR', amountCents: 12845 },
    ])
  })
})

describe('Aktenzeichen eines Begleitschreibens bei einer Kopie der Rechnung', () => {
  it('legt die Kopie zur Rechnung, statt sie doppelt offen zu zeigen', async () => {
    const t = await setup()
    const bill = await t.analyzePayment(invoice({ file_number: null }))
    const billCaseId = (await t.payment(bill.id)).caseId
    const information = await t.analyze({
      ...letters.info.expected,
      sender_name: sender,
      invoice_number: invoiceNumber,
      file_number: 'INFO-AKTE-1',
      letter_date: '2026-10-02',
    })
    expect((await t.detail(information)).case?.id).toBe(billCaseId)

    // The same invoice again, read without its number but with a file
    // number: a copy by amount, date and payment reference.
    const copy = await t.analyzePayment(
      invoice({ invoice_number: null, file_number: 'AKTE-A-2026' }),
    )

    expect.soft((await t.payment(copy.id)).caseId).toBe(billCaseId)
    expect((await t.payments()).summary.totals).toEqual([
      { currency: 'EUR', amountCents: 12345 },
    ])
  })
})
