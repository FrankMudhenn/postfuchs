import { expectedFrom } from './payment-seen-fixture.js'
// Putting payments off (#88) through the API, with the adjustable clock:
// back on the chosen day, three days before an earlier deadline, a settled
// deadline holds, a newer letter ends it, and the totals of the main list
// and of the section "Zurückgestellt". All amounts and days are fixed values.
import {
  type PaymentDetail,
  type PaymentListResponse,
  paymentDetailSchema,
  paymentListResponseSchema,
} from '@postfuchs/shared'
import { describe, expect, it } from 'vitest'
import { notesApp } from './notes-fixture.js'

process.env.TZ = 'Europe/Berlin'

// Before the clock of notesApp (2026-11-22 11:00 UTC).
const arrived = '2026-11-20 08:00:00'

async function setup() {
  const app = await notesApp()
  /** A letter of its own case with one open payment. */
  function claim(
    seed: {
      amountCents?: number
      currency?: string
      dueDate?: string | null
      status?: string
    } = {},
  ) {
    const caseId = app.newCase('Stromrechnung')
    const documentId = app.letter({ caseId, receivedAt: arrived })
    const id = app.payment(caseId, documentId, seed)
    return { id, caseId, documentId }
  }
  async function list(query = '') {
    const response = await app.client.send('GET', `/api/payments${query}`)
    expect(response.statusCode, response.body).toBe(200)
    return paymentListResponseSchema.parse(response.json())
  }
  async function detail(id: number): Promise<PaymentDetail> {
    const response = await app.client.send('GET', `/api/payments/${id}`)
    expect(response.statusCode, response.body).toBe(200)
    return paymentDetailSchema.parse(response.json())
  }
  async function defer(body: Record<string, unknown>) {
    return app.client.send('POST', '/api/payments/defer', {
      deadlineCleared: false,
      reason: null,
      ...body,
    })
  }
  async function deferOk(body: Record<string, unknown>) {
    const response = await defer(body)
    expect(response.statusCode, response.body).toBe(200)
    return response.json<{
      ids: number[]
      deferredAt: string
      backBeforeDeadline: number[]
    }>()
  }
  async function undefer(body: Record<string, unknown>) {
    return app.client.send('POST', '/api/payments/undefer', {
      undo: false,
      ...body,
    })
  }
  return { ...app, claim, list, detail, defer, deferOk, undefer }
}

const ids = (items: PaymentListResponse['items']) => items.map(({ id }) => id)

describe('putting a payment off', () => {
  it.each([
    { tab: 'stale', status: 409, until: '2026-11-23' },
    { tab: 'current', status: 200, until: '2026-12-22' },
  ])(
    'checks every deferral shown in the $tab tab for batch and single actions',
    async ({ tab, status, until }) => {
      const t = await setup()
      const { id: changedInBatch } = t.claim({ dueDate: null })
      const { id: unchangedInBatch } = t.claim({ dueDate: null })
      const { id: changedInSingle } = t.claim({ dueDate: null })
      for (const id of [changedInBatch, unchangedInBatch, changedInSingle])
        expect(await t.detail(id)).toMatchObject({
          status: 'offen',
          deferral: null,
        })

      t.setClock('2026-11-22T11:01:00.000Z')
      for (const id of [changedInBatch, changedInSingle]) {
        await t.deferOk({ ids: [id], until: '2026-11-23' })
        expect(await t.detail(id)).toMatchObject({
          deferral: {
            until: '2026-11-23',
            deferredAt: '2026-11-22 11:01:00.000',
          },
        })
      }
      const deferredAt = tab === 'stale' ? null : '2026-11-22 11:01:00.000'

      t.setClock('2026-11-22T11:02:00.000Z')
      const batch = await t.defer({
        ids: [changedInBatch, unchangedInBatch],
        until: '2026-12-22',
        reason: 'Zahlung später prüfen.',
        seen: [
          { id: changedInBatch, deferredAt },
          { id: unchangedInBatch, deferredAt: null },
        ],
      })
      const single = await t.defer({
        ids: [changedInSingle],
        until: '2026-12-22',
        seen: [{ id: changedInSingle, deferredAt }],
      })

      expect(batch.statusCode, batch.body).toBe(status)
      expect(single.statusCode, single.body).toBe(status)
      expect(await t.detail(changedInBatch)).toMatchObject({
        deferral: { until },
      })
      expect(await t.detail(changedInSingle)).toMatchObject({
        deferral: { until },
      })
      expect(await t.detail(unchangedInBatch)).toMatchObject({
        deferral: tab === 'stale' ? null : { until: '2026-12-22' },
      })
      if (tab === 'stale') {
        for (const rejected of [batch, single])
          expect(rejected.json()).toEqual({
            code: 'seen-changed',
            messageCode: 'deferral-changed',
            message:
              'Die Zurückstellung wurde inzwischen geändert. Bitte prüfe die Angaben und versuche es noch einmal.',
          })
        expect(
          (await t.history(`payments/${unchangedInBatch}`)).entries,
        ).toEqual([])
      }
    },
  )

  it('leaves the main list until the chosen day and comes back at midnight', async () => {
    const context = await setup()
    const payment = context.claim({
      amountCents: 12_345,
      dueDate: '2026-12-31',
    })
    const other = context.claim({ amountCents: 5_000, dueDate: '2026-12-20' })
    const result = await context.deferOk({
      ids: [payment.id],
      until: '2026-12-01',
    })
    expect(result.ids).toEqual([payment.id])
    expect(result.deferredAt).toBe('2026-11-22 11:00:00.000')
    expect(result.backBeforeDeadline).toEqual([])

    // 23:59:59 on 30 November in Germany.
    context.setClock('2026-11-30T22:59:59.000Z')
    let response = await context.list()
    expect(ids(response.items)).toEqual([other.id])
    expect(ids(response.deferred)).toEqual([payment.id])
    expect(response.deferred[0]!.deferral).toEqual({
      paymentId: payment.id,
      until: '2026-12-01',
      deadlineCleared: false,
      returnsOn: '2026-12-01',
      deferredAt: '2026-11-22 11:00:00.000',
      deferredBy: 'notiz.test',
      state: 'zurueckgestellt',
      newLetter: null,
    })
    expect(response.summary).toMatchObject({
      openCount: 1,
      totals: [{ currency: 'EUR', amountCents: 5_000 }],
      deferredCount: 1,
      deferredTotals: [{ currency: 'EUR', amountCents: 12_345 }],
    })
    expect(response.agenda).toEqual([{ type: 'payment', id: other.id }])

    // Midnight: 1 December in Germany.
    context.setClock('2026-11-30T23:00:00.000Z')
    response = await context.list()
    expect(ids(response.items)).toEqual([other.id, payment.id])
    expect(response.deferred).toEqual([])
    expect(response.items[1]!.deferral?.state).toBe('abgelaufen')
    expect(response.summary).toMatchObject({
      openCount: 2,
      totals: [{ currency: 'EUR', amountCents: 17_345 }],
      deferredCount: 0,
      deferredTotals: [],
    })
  })

  it('comes back three days before an earlier due date', async () => {
    const context = await setup()
    const payment = context.claim({ dueDate: '2026-12-10' })
    const result = await context.deferOk({
      ids: [payment.id],
      until: '2027-01-15',
    })
    expect(result.backBeforeDeadline).toEqual([payment.id])

    context.setClock('2026-12-06T22:59:59.000Z')
    let response = await context.list()
    expect(ids(response.deferred)).toEqual([payment.id])
    expect(response.deferred[0]!.deferral?.returnsOn).toBe('2026-12-07')

    context.setClock('2026-12-06T23:00:00.000Z')
    response = await context.list()
    expect(ids(response.items)).toEqual([payment.id])
    expect(response.items[0]!.deferral).toMatchObject({
      until: '2027-01-15',
      returnsOn: '2026-12-07',
      state: 'frist',
    })
  })

  it('stays put off past the due date when the deadline is settled, with the reason in the history', async () => {
    const context = await setup()
    const payment = context.claim({ dueDate: '2026-12-10' })
    const result = await context.deferOk({
      ids: [payment.id],
      until: '2027-01-15',
      deadlineCleared: true,
      reason: '  Stundung bis Mitte Januar vereinbart  ',
    })
    expect(result.backBeforeDeadline).toEqual([])
    expect(await context.texts(`payments/${payment.id}`)).toEqual([
      'Zahlung zurückgestellt bis 15.01.2027 (Frist ist geklärt). Grund: Stundung bis Mitte Januar vereinbart',
    ])

    for (const moment of [
      '2026-12-07T11:00:00.000Z',
      // Overdue by then, still put off.
      '2026-12-20T11:00:00.000Z',
      '2027-01-14T22:59:59.000Z',
    ]) {
      context.setClock(moment)
      expect(ids((await context.list()).deferred)).toEqual([payment.id])
    }
    const late = (await context.list()).summary
    // The overdue count is that of the main list.
    expect(late.overdueCount).toBe(0)
    context.setClock('2027-01-14T23:00:00.000Z')
    const response = await context.list()
    expect(ids(response.items)).toEqual([payment.id])
    expect(response.summary.overdueCount).toBe(1)
  })

  it('needs a reason when the deadline is settled', async () => {
    const context = await setup()
    const payment = context.claim()
    for (const reason of [null, '', '   ']) {
      const response = await context.defer({
        ids: [payment.id],
        until: '2027-01-15',
        deadlineCleared: true,
        reason,
      })
      expect(response.statusCode).toBe(400)
      expect(response.json()).toEqual({
        code: 'deferral-reason-required',
        message: 'Wenn die Frist geklärt ist, gib bitte einen Grund an.',
      })
    }
    expect((await context.detail(payment.id)).deferral).toBeNull()
  })

  it('writes no history entry without a reason', async () => {
    const context = await setup()
    const payment = context.claim()
    await context.deferOk({ ids: [payment.id], until: '2026-12-01' })
    expect(await context.texts(`payments/${payment.id}`)).toEqual([])
  })

  it('refuses a day that is not after today or too far ahead', async () => {
    const context = await setup()
    const payment = context.claim()
    const today = await context.defer({
      ids: [payment.id],
      until: '2026-11-22',
    })
    expect(today.statusCode).toBe(400)
    expect(today.json()).toEqual({
      code: 'deferral-date-past',
      message: 'Das Datum muss nach heute liegen.',
    })
    // 2026-11-22 + 1098 days is 2029-11-24.
    const tooFar = await context.defer({
      ids: [payment.id],
      until: '2029-11-25',
    })
    expect(tooFar.statusCode).toBe(400)
    expect(tooFar.json().code).toBe('deferral-date-far')
    await context.deferOk({ ids: [payment.id], until: '2029-11-24' })
    await context.deferOk({ ids: [payment.id], until: '2026-11-23' })
  })

  it('offers the days counted by the server', async () => {
    const context = await setup()
    context.setClock('2026-01-31T11:00:00.000Z')
    const response = await context.client.send(
      'GET',
      '/api/payments/defer-choices',
    )
    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({
      today: '2026-01-31',
      tomorrow: '2026-02-01',
      inAWeek: '2026-02-07',
      inAMonth: '2026-02-28',
      latest: '2029-02-02',
      daysBeforeDeadline: 3,
    })
    // Just before midnight in Germany it is still 31 January.
    context.setClock('2026-01-31T22:59:00.000Z')
    expect(
      (await context.client.send('GET', '/api/payments/defer-choices')).json(),
    ).toMatchObject({ today: '2026-01-31', tomorrow: '2026-02-01' })
    context.setClock('2026-01-31T23:00:00.000Z')
    expect(
      (await context.client.send('GET', '/api/payments/defer-choices')).json(),
    ).toMatchObject({ today: '2026-02-01', tomorrow: '2026-02-02' })
  })
})

describe('a newer letter of the case', () => {
  it('ends putting the payment off at once, naming the letter', async () => {
    const context = await setup()
    const payment = context.claim({ dueDate: '2026-12-31' })
    await context.deferOk({ ids: [payment.id], until: '2027-01-15' })
    context.setClock('2026-11-25T09:00:00.000Z')
    expect(ids((await context.list()).deferred)).toEqual([payment.id])

    // An answer of the sender, without a payment of its own.
    const answer = context.letter({
      caseId: payment.caseId,
      docType: 'info',
      receivedAt: '2026-11-25 08:30:00',
    })
    const response = await context.list()
    expect(response.deferred).toEqual([])
    expect(ids(response.items)).toEqual([payment.id])
    expect(response.items[0]!.deferral).toMatchObject({
      paymentId: payment.id,
      state: 'neuer-brief',
      newLetter: { documentId: answer, arrivedAt: '2026-11-25 08:30:00' },
    })
    expect(response.summary.deferredCount).toBe(0)
  })

  it('shows the earlier deferral on the payment of a new reminder', async () => {
    const context = await setup()
    const invoice = context.claim({
      amountCents: 10_000,
      dueDate: '2026-12-31',
    })
    await context.deferOk({
      ids: [invoice.id],
      until: '2027-01-15',
    })
    // A reminder of the case: its payment is open, the invoice superseded
    // (the case rules, here written as they leave the rows).
    const reminder = context.letter({
      caseId: invoice.caseId,
      docType: 'mahnung',
      receivedAt: '2026-11-24 10:00:00',
    })
    const reminderPayment = context.payment(invoice.caseId, reminder, {
      amountCents: 10_500,
      dunningLevel: 1,
    })
    context.sqlite
      .prepare(`UPDATE payment SET status = 'ersetzt' WHERE id = ?`)
      .run(invoice.id)
    context.setClock('2026-11-25T09:00:00.000Z')
    const response = await context.list()
    expect(ids(response.items)).toEqual([reminderPayment])
    expect(response.items[0]!.deferral).toEqual({
      paymentId: invoice.id,
      until: '2027-01-15',
      deadlineCleared: false,
      // Due on 31 December: three days before.
      returnsOn: '2026-12-28',
      deferredAt: '2026-11-22 11:00:00.000',
      deferredBy: 'notiz.test',
      state: 'neuer-brief',
      newLetter: { documentId: reminder, arrivedAt: '2026-11-24 10:00:00' },
    })
    expect(response.summary.totals).toEqual([
      { currency: 'EUR', amountCents: 10_500 },
    ])
  })

  it('does not end it with an old letter scanned later ("Altbestand") or one known before', async () => {
    const context = await setup()
    const payment = context.claim({ dueDate: '2026-12-31' })
    await context.deferOk({ ids: [payment.id], until: '2027-01-15' })
    context.letter({
      caseId: payment.caseId,
      legacy: true,
      receivedAt: '2026-11-24 10:00:00',
    })
    context.letter({
      caseId: payment.caseId,
      receivedAt: '2026-11-22 10:59:59',
    })
    context.setClock('2026-11-25T09:00:00.000Z')
    expect(ids((await context.list()).deferred)).toEqual([payment.id])
  })

  it('counts a letter that waited for its first analysis from when it was read', async () => {
    const context = await setup()
    const payment = context.claim({ dueDate: '2026-12-31' })
    // Arrived before, but read only after the payment was put off.
    const waited = context.letter({
      caseId: payment.caseId,
      receivedAt: '2026-11-21 08:00:00',
    })
    context.sqlite
      .prepare(
        `INSERT INTO analysis_run (document_id, started_at, finished_at, outcome)
         VALUES (?, ?, ?, ?)`,
      )
      .run(
        waited,
        '2026-11-21T08:00:00.000Z',
        '2026-11-21T08:01:00.000Z',
        'error',
      )
    await context.deferOk({ ids: [payment.id], until: '2027-01-15' })
    context.setClock('2026-11-25T09:00:00.000Z')
    expect(ids((await context.list()).deferred)).toEqual([payment.id])
    context.sqlite
      .prepare(
        `INSERT INTO analysis_run (document_id, started_at, finished_at, outcome)
         VALUES (?, ?, ?, ?)`,
      )
      .run(
        waited,
        '2026-11-24T07:00:00.000Z',
        '2026-11-24T07:01:00.000Z',
        'complete',
      )
    const response = await context.list()
    expect(ids(response.items)).toEqual([payment.id])
    expect(response.items[0]!.deferral?.newLetter).toEqual({
      documentId: waited,
      arrivedAt: '2026-11-24T07:01:00.000Z',
    })
  })

  it('ignores a letter in the trash', async () => {
    const context = await setup()
    const payment = context.claim({ dueDate: '2026-12-31' })
    await context.deferOk({ ids: [payment.id], until: '2027-01-15' })
    const answer = context.letter({
      caseId: payment.caseId,
      receivedAt: '2026-11-24 10:00:00',
    })
    context.sqlite
      .prepare(`UPDATE document SET deleted_at = ? WHERE id = ?`)
      .run('2026-11-24 11:00:00', answer)
    context.setClock('2026-11-25T09:00:00.000Z')
    expect(ids((await context.list()).deferred)).toEqual([payment.id])
  })
})

describe('totals', () => {
  it('counts the main list and the section on their own, per currency', async () => {
    const context = await setup()
    const shown = context.claim({ amountCents: 10_000, dueDate: '2026-12-20' })
    const deferredEur = context.claim({ amountCents: 25_050, dueDate: null })
    const deferredChf = context.claim({
      amountCents: 4_200,
      currency: 'CHF',
      dueDate: null,
    })
    const overdue = context.claim({ amountCents: 1_999, dueDate: '2026-11-01' })
    await context.deferOk({
      ids: [deferredEur.id, deferredChf.id],
      until: '2026-12-01',
    })
    const response = await context.list()
    expect(ids(response.items)).toEqual([overdue.id, shown.id])
    expect(ids(response.deferred)).toEqual([deferredEur.id, deferredChf.id])
    expect(response.summary).toMatchObject({
      openCount: 2,
      overdueCount: 1,
      totals: [{ currency: 'EUR', amountCents: 11_999 }],
      deferredCount: 2,
      deferredTotals: [
        { currency: 'EUR', amountCents: 25_050 },
        { currency: 'CHF', amountCents: 4_200 },
      ],
    })
  })

  it('applies the filters to the section, but not to the summary', async () => {
    const context = await setup()
    const deferred = context.claim({ amountCents: 3_000 })
    await context.deferOk({ ids: [deferred.id], until: '2026-12-01' })
    const response = await context.list('?von=2026-11-02')
    expect(response.deferred).toEqual([])
    expect(response.summary.deferredCount).toBe(1)
    expect(ids((await context.list('?bis=2026-11-01')).deferred)).toEqual([
      deferred.id,
    ])
  })

  it('orders the section by the day each comes back', async () => {
    const context = await setup()
    const late = context.claim({ dueDate: null })
    const early = context.claim({ dueDate: null })
    const deadline = context.claim({ dueDate: '2026-12-05' })
    await context.deferOk({ ids: [late.id], until: '2027-02-01' })
    await context.deferOk({ ids: [early.id], until: '2026-12-15' })
    await context.deferOk({ ids: [deadline.id], until: '2027-03-01' })
    const response = await context.list()
    // Back on 2 December (three days before 5 December), 15 December, 1 February.
    expect(ids(response.deferred)).toEqual([deadline.id, early.id, late.id])
  })
})

describe('several at once and undo', () => {
  it('puts five off and "Rückgängig" brings back exactly these', async () => {
    const context = await setup()
    const amounts = [1_000, 2_000, 3_000, 4_000, 5_050]
    const five = amounts.map((amountCents) =>
      context.claim({ amountCents, dueDate: '2026-12-31' }),
    )
    const before = context.claim({ amountCents: 777 })
    context.setClock('2026-11-22T10:00:00.000Z')
    await context.deferOk({
      ids: [before.id],
      until: '2026-12-01',
    })
    context.setClock('2026-11-22T11:00:00.000Z')
    const result = await context.deferOk({
      ids: five.map(({ id }) => id),
      until: '2026-12-15',
      reason: 'Erst nach dem Gehalt',
    })
    let response = await context.list()
    expect(response.items).toEqual([])
    expect(response.summary.deferredCount).toBe(6)
    expect(response.summary.deferredTotals).toEqual([
      { currency: 'EUR', amountCents: 15_827 },
    ])
    expect(await context.texts(`payments/${five[0]!.id}`)).toEqual([
      'Zahlung zurückgestellt bis 15.12.2026. Grund: Erst nach dem Gehalt',
    ])

    const undo = await context.undefer({
      ids: five.map(({ id }) => id),
      deferredAt: result.deferredAt,
      undo: true,
    })
    expect(undo.statusCode, undo.body).toBe(200)
    response = await context.list()
    expect(ids(response.items).sort((a, b) => a - b)).toEqual(
      five.map(({ id }) => id),
    )
    for (const item of response.items) expect(item.deferral).toBeNull()
    expect(ids(response.deferred)).toEqual([before.id])
    expect(response.deferred[0]!.deferral?.deferredAt).toBe(
      '2026-11-22 10:00:00.000',
    )
    expect(response.summary.totals).toEqual([
      { currency: 'EUR', amountCents: 15_050 },
    ])
    // The reason goes with "Rückgängig".
    expect(await context.texts(`payments/${five[0]!.id}`)).toEqual([])
  })

  it('"Zurückstellen aufheben" keeps the reason in the history', async () => {
    const context = await setup()
    const payment = context.claim()
    const result = await context.deferOk({
      ids: [payment.id],
      until: '2026-12-15',
      reason: 'Rückfrage beim Vermieter',
    })
    const response = await context.undefer({
      ids: [payment.id],
      deferredAt: result.deferredAt,
    })
    expect(response.statusCode).toBe(200)
    expect((await context.detail(payment.id)).deferral).toBeNull()
    expect(await context.texts(`payments/${payment.id}`)).toEqual([
      'Zahlung zurückgestellt bis 15.12.2026. Grund: Rückfrage beim Vermieter',
    ])
  })

  it('refuses an outdated undo and changes nothing then', async () => {
    const context = await setup()
    const first = context.claim()
    const second = context.claim()
    const old = await context.deferOk({
      ids: [first.id, second.id],
      until: '2026-12-15',
    })
    // Another account puts the first off again meanwhile.
    context.setClock('2026-11-22T11:05:00.000Z')
    await context.deferOk({ ids: [first.id], until: '2027-01-10' })
    const response = await context.undefer({
      ids: [first.id, second.id],
      deferredAt: old.deferredAt,
      undo: true,
    })
    expect(response.statusCode).toBe(409)
    const list = await context.list()
    expect(ids(list.deferred).sort((a, b) => a - b)).toEqual([
      first.id,
      second.id,
    ])
    expect((await context.detail(first.id)).deferral?.until).toBe('2027-01-10')
  })

  it('puts off only open payments, all or none', async () => {
    const context = await setup()
    const open = context.claim()
    const paid = context.claim({ status: 'bezahlt' })
    const response = await context.defer({
      ids: [open.id, paid.id],
      until: '2026-12-15',
    })
    expect(response.statusCode).toBe(409)
    expect((await context.detail(open.id)).deferral).toBeNull()
  })

  it('leaves a payment of a letter in the trash as it is', async () => {
    const context = await setup()
    const payment = context.claim()
    context.sqlite
      .prepare(`UPDATE document SET deleted_at = ? WHERE id = ?`)
      .run('2026-11-22 10:00:00', payment.documentId)
    const response = await context.defer({
      ids: [payment.id],
      until: '2026-12-15',
    })
    expect(response.statusCode).toBe(409)
    expect(response.json<{ message: string }>().message).toContain('Papierkorb')
    expect(response.json().code).toBe('letter-deleted')
  })
})

describe('what stays as it is', () => {
  it('keeps everything else of the payment and lets it be settled and undone', async () => {
    const context = await setup()
    const payment = context.claim({
      amountCents: 12_845,
      dueDate: '2026-12-31',
    })
    const { stamp: beforeStamp, ...before } = await context.detail(payment.id)
    const result = await context.deferOk({
      ids: [payment.id],
      until: '2026-12-15',
    })
    const { stamp: afterStamp, ...after } = await context.detail(payment.id)
    expect(after.status).toBe('offen')
    expect(after.deferral?.state).toBe('zurueckgestellt')
    expect(afterStamp).not.toBe(beforeStamp)
    // Amount, bank details and hints as before (GiroCode, remainder, duplicates).
    expect({ ...after, deferral: null }).toEqual(before)
    expect(after).toMatchObject({
      amountCents: 12_845,
      payableCents: 12_845,
      iban: null,
      recipient: 'Stadtwerke Muster GmbH',
    })

    // Settled from the section: gone from both lists. Undoing the settle
    // brings back exactly what it was: put off (decision of the user, after
    // an earlier version put it into the main list).
    const settle = await context.client.send('POST', '/api/payments/settle', {
      expected: await expectedFrom(context.client.send, [payment.id]),
      ids: [payment.id],
      status: 'bezahlt',
      paidAt: null,
      note: null,
    })
    expect(settle.statusCode, settle.body).toBe(200)
    let list = await context.list()
    expect(list.deferred).toEqual([])
    expect(list.summary.deferredCount).toBe(0)
    const settled = (await context.list('?ansicht=erledigt')).items
    expect(ids(settled)).toEqual([payment.id])
    expect(settled[0]!.deferral).toBeNull()
    // Ending it is refused while paid.
    expect(
      (
        await context.undefer({
          ids: [payment.id],
          deferredAt: result.deferredAt,
        })
      ).statusCode,
    ).toBe(409)
    const reopen = await context.client.send('POST', '/api/payments/reopen', {
      ids: [payment.id],
      settledAt: settle.json<{ settledAt: string }>().settledAt,
    })
    expect(reopen.statusCode, reopen.body).toBe(200)
    list = await context.list()
    expect(ids(list.deferred)).toEqual([payment.id])
    expect(list.items).toEqual([])
    expect(list.deferred[0]!.deferral).toMatchObject({
      until: '2026-12-15',
      deferredAt: '2026-11-22 11:00:00.000',
      state: 'zurueckgestellt',
    })
  })

  it('keeps the hint about paying twice on a payment put off', async () => {
    const context = await setup()
    const paidCase = context.newCase('Alte Rechnung')
    const paidLetter = context.letter({ caseId: paidCase, receivedAt: arrived })
    const paidPayment = context.payment(paidCase, paidLetter, {
      amountCents: 4_990,
      status: 'bezahlt',
    })
    const payment = context.claim({ amountCents: 4_990 })
    context.sqlite
      .prepare(
        `UPDATE payment SET reference_text = 'Kundennr 4711' WHERE id IN (?, ?)`,
      )
      .run(paidPayment, payment.id)
    await context.deferOk({ ids: [payment.id], until: '2026-12-15' })
    const [item] = (await context.list()).deferred
    expect(item!.duplicates.map(({ paymentId }) => paymentId)).toEqual([
      paidPayment,
    ])
  })
})

describe('handing on deferrals', () => {
  it('hands on no deferral of a payment that was settled, not superseded', async () => {
    const context = await setup()
    const first = context.claim({ amountCents: 4_000, dueDate: '2027-01-31' })
    await context.deferOk({ ids: [first.id], until: '2027-01-31' })
    const settle = await context.client.send('POST', '/api/payments/settle', {
      expected: await expectedFrom(context.client.send, [first.id]),
      ids: [first.id],
      status: 'bezahlt',
      paidAt: '2026-11-22',
      note: null,
    })
    expect(settle.statusCode, settle.body).toBe(200)
    // The next invoice of the same case.
    const next = context.letter({
      caseId: first.caseId,
      receivedAt: '2026-11-24 10:00:00',
    })
    const nextPayment = context.payment(first.caseId, next, {
      amountCents: 4_100,
    })
    context.setClock('2026-11-25T09:00:00.000Z')
    const response = await context.list()
    expect(ids(response.items)).toEqual([nextPayment])
    expect(response.items[0]!.deferral).toBeNull()
  })

  it('hands nothing on to a second open payment of the case', async () => {
    const context = await setup()
    const first = context.claim({ amountCents: 4_000, dueDate: null })
    await context.deferOk({ ids: [first.id], until: '2027-01-31' })
    // A new letter with a payment of its own, while the first stays open.
    const second = context.letter({
      caseId: first.caseId,
      receivedAt: '2026-11-24 10:00:00',
    })
    const secondPayment = context.payment(first.caseId, second, {
      amountCents: 4_100,
      dueDate: null,
    })
    context.setClock('2026-11-25T09:00:00.000Z')
    const response = await context.list()
    expect(ids(response.items).sort((a, b) => a - b)).toEqual([
      first.id,
      secondPayment,
    ])
    const byId = new Map(response.items.map((item) => [item.id, item]))
    expect(byId.get(first.id)!.deferral?.state).toBe('neuer-brief')
    expect(byId.get(secondPayment)!.deferral).toBeNull()
  })

  it("shows no earlier deferral once the open payment's own was lifted", async () => {
    const context = await setup()
    const invoice = context.claim({ amountCents: 10_000, dueDate: null })
    await context.deferOk({ ids: [invoice.id], until: '2027-01-15' })
    const reminder = context.letter({
      caseId: invoice.caseId,
      docType: 'mahnung',
      receivedAt: '2026-11-24 10:00:00',
    })
    const reminderPayment = context.payment(invoice.caseId, reminder, {
      amountCents: 10_500,
      dueDate: null,
    })
    context.sqlite
      .prepare(`UPDATE payment SET status = 'ersetzt' WHERE id = ?`)
      .run(invoice.id)
    context.setClock('2026-11-25T09:00:00.000Z')
    expect((await context.list()).items[0]!.deferral?.state).toBe('neuer-brief')
    await context.deferOk({ ids: [reminderPayment], until: '2026-12-01' })
    const lift = await context.undefer({
      ids: [reminderPayment],
      deferredAt: '2026-11-25 09:00:00.000',
    })
    expect(lift.statusCode, lift.body).toBe(200)
    const response = await context.list()
    expect(ids(response.items)).toEqual([reminderPayment])
    expect(response.items[0]!.deferral).toBeNull()
    // Lifted already: a second "aufheben" or a late undo changes nothing.
    expect(
      (
        await context.undefer({
          ids: [reminderPayment],
          deferredAt: '2026-11-25 09:00:00.000',
          undo: true,
        })
      ).statusCode,
    ).toBe(409)
  })

  it('ends the hint about a new letter on the chosen day', async () => {
    const context = await setup()
    const payment = context.claim({ dueDate: null })
    await context.deferOk({ ids: [payment.id], until: '2026-12-01' })
    context.letter({
      caseId: payment.caseId,
      receivedAt: '2026-11-24 10:00:00',
    })
    context.setClock('2026-11-30T22:59:59.000Z')
    expect((await context.list()).items[0]!.deferral?.state).toBe('neuer-brief')
    context.setClock('2026-11-30T23:00:00.000Z')
    expect((await context.list()).items[0]!.deferral?.state).toBe('abgelaufen')
  })

  it('"Rückgängig" after a change brings back the deferral before it', async () => {
    const context = await setup()
    const payment = context.claim({ dueDate: '2026-12-10' })
    await context.deferOk({
      ids: [payment.id],
      until: '2027-03-01',
      deadlineCleared: true,
      reason: 'Stundung vereinbart',
    })
    context.setClock('2026-11-23T08:00:00.000Z')
    const changed = await context.deferOk({
      ids: [payment.id],
      until: '2026-11-30',
      reason: 'Doch früher',
    })
    expect(changed.deferredAt).toBe('2026-11-23 08:00:00.000')
    expect((await context.detail(payment.id)).deferral?.until).toBe(
      '2026-11-30',
    )
    const undo = await context.undefer({
      ids: [payment.id],
      deferredAt: '2026-11-23 08:00:00.000',
      undo: true,
    })
    expect(undo.statusCode, undo.body).toBe(200)
    expect((await context.detail(payment.id)).deferral).toEqual({
      paymentId: payment.id,
      until: '2027-03-01',
      deadlineCleared: true,
      returnsOn: '2027-03-01',
      deferredAt: '2026-11-22 11:00:00.000',
      deferredBy: 'notiz.test',
      state: 'zurueckgestellt',
      newLetter: null,
    })
    // Only the entry of the undone change goes.
    expect(await context.texts(`payments/${payment.id}`)).toEqual([
      'Zahlung zurückgestellt bis 01.03.2027 (Frist ist geklärt). Grund: Stundung vereinbart',
    ])
    // The restored deferral can still be lifted with its own time.
    expect(
      (
        await context.undefer({
          ids: [payment.id],
          deferredAt: '2026-11-22 11:00:00.000',
        })
      ).statusCode,
    ).toBe(200)
  })

  it('"Rückgängig" keeps a reason the user edited meanwhile', async () => {
    const context = await setup()
    const payment = context.claim()
    const result = await context.deferOk({
      ids: [payment.id],
      until: '2026-12-15',
      reason: 'Erst nach dem Urlaub',
    })
    const noteId = context.sqlite
      .prepare('SELECT deferred_note_id FROM payment WHERE id = ?')
      .pluck()
      .get(payment.id) as number
    const edit = await context.client.send('PUT', `/api/notes/${noteId}`, {
      kind: 'notiz',
      text: 'Erst nach dem Urlaub, Rechnung liegt auf dem Schreibtisch',
      occurredAt: '2026-11-22T11:00:00.000Z',
    })
    expect(edit.statusCode, edit.body).toBe(200)
    await context.undefer({
      ids: [payment.id],
      deferredAt: result.deferredAt,
      undo: true,
    })
    expect((await context.detail(payment.id)).deferral).toBeNull()
    expect(await context.texts(`payments/${payment.id}`)).toEqual([
      'Erst nach dem Urlaub, Rechnung liegt auf dem Schreibtisch',
    ])
  })

  it('says that a reason is too long, not that it is missing', async () => {
    const context = await setup()
    const payment = context.claim()
    const response = await context.defer({
      ids: [payment.id],
      until: '2026-12-15',
      reason: 'x'.repeat(2001),
    })
    expect(response.statusCode).toBe(400)
    expect(response.json()).toEqual({
      code: 'invalid-input',
      message: 'Bitte überprüfe deine Eingaben.',
    })
  })
})

describe('collective payments (#93)', () => {
  it('a payment put off can be assigned to a transfer, which ends putting it off', async () => {
    const context = await setup()
    const payment = context.claim({ amountCents: 2_500, dueDate: null })
    await context.deferOk({ ids: [payment.id], until: '2026-12-15' })
    const senderId = context.sqlite
      .prepare('SELECT id FROM sender WHERE name = ?')
      .pluck()
      .get('Stadtwerke Muster') as number
    const created = await context.client.send('POST', '/api/transfers', {
      requestId: 'c3afc65399a44b43b12bdec50ec651a8',
      senderId,
      amountCents: 2_500,
      currency: 'EUR',
      paidAt: '2026-11-21',
      note: null,
    })
    expect(created.statusCode, created.body).toBe(200)
    const transferId = created.json<{ id: number }>().id
    const [seen] = await expectedFrom(context.client.send, [payment.id])
    const assigned = await context.client.send(
      'POST',
      `/api/transfers/${transferId}/payments`,
      { paymentId: payment.id, stamp: seen!.stamp, unassignedCents: 2_500 },
    )
    expect(assigned.statusCode, assigned.body).toBe(200)
    const response = await context.list()
    expect(response.deferred).toEqual([])
    expect(response.summary.deferredCount).toBe(0)
    const settled = await context.list('?ansicht=erledigt')
    expect(ids(settled.items)).toEqual([payment.id])
    // Undoing the transfer brings back what it was: put off (decision of the user).
    const undo = await context.client.send(
      'POST',
      `/api/transfers/${transferId}/undo`,
      { paymentIds: [payment.id] },
    )
    expect(undo.statusCode, undo.body).toBe(200)
    const after = await context.list()
    expect(after.items).toEqual([])
    expect(ids(after.deferred)).toEqual([payment.id])
    expect(after.deferred[0]!.deferral?.until).toBe('2026-12-15')
  })
})

describe('copies (decision of the user)', () => {
  it('a letter that is only a copy is no news, one with a new claim beside the copy is', async () => {
    const context = await setup()
    const payment = context.claim({ amountCents: 1_000, dueDate: '2026-12-31' })
    await context.deferOk({ ids: [payment.id], until: '2027-01-15' })
    // The same letter again (same date, amount and due date).
    const copy = context.letter({
      caseId: payment.caseId,
      receivedAt: '2026-11-24 10:00:00',
    })
    context.payment(payment.caseId, copy, {
      amountCents: 1_000,
      dueDate: '2026-12-31',
      status: 'ersetzt',
    })
    context.setClock('2026-11-25T09:00:00.000Z')
    expect(ids((await context.list()).deferred)).toEqual([payment.id])

    // A letter with the copy and a new claim of 50,00 €.
    const both = context.letter({
      caseId: payment.caseId,
      receivedAt: '2026-11-25 08:00:00',
    })
    context.payment(payment.caseId, both, {
      amountCents: 1_000,
      dueDate: '2026-12-31',
      status: 'ersetzt',
    })
    context.payment(payment.caseId, both, {
      amountCents: 5_000,
      dueDate: '2026-12-31',
      status: 'ersetzt',
    })
    const response = await context.list()
    expect(response.deferred).toEqual([])
    expect(response.items[0]!.deferral).toMatchObject({
      state: 'neuer-brief',
      newLetter: { documentId: both, arrivedAt: '2026-11-25 08:00:00' },
    })
  })
})

describe('stale pages and undoing deferrals', () => {
  it('refuses a change from a page that saw another deferral', async () => {
    const context = await setup()
    const payment = context.claim({ dueDate: null })
    await context.deferOk({ ids: [payment.id], until: '2027-01-15' })
    context.setClock('2026-11-22T12:00:00.000Z')
    // Changed in another tab meanwhile.
    await context.deferOk({
      ids: [payment.id],
      until: '2027-02-01',
      expectedDeferredAt: '2026-11-22 11:00:00.000',
    })
    context.setClock('2026-11-22T12:05:00.000Z')
    const stale = await context.defer({
      ids: [payment.id],
      until: '2026-12-01',
      expectedDeferredAt: '2026-11-22 11:00:00.000',
    })
    expect(stale.statusCode).toBe(409)
    expect(stale.json()).toEqual({
      code: 'seen-changed',
      messageCode: 'deferral-changed',
      message:
        'Die Zurückstellung wurde inzwischen geändert. Bitte prüfe die Angaben und versuche es noch einmal.',
    })
    expect((await context.detail(payment.id)).deferral?.until).toBe(
      '2027-02-01',
    )
  })

  it('undoes changes one after another, back to the first deferral', async () => {
    const context = await setup()
    const payment = context.claim({ dueDate: null })
    await context.deferOk({ ids: [payment.id], until: '2027-01-15' })
    context.setClock('2026-11-22T12:00:00.000Z')
    await context.deferOk({ ids: [payment.id], until: '2027-02-01' })
    context.setClock('2026-11-22T13:00:00.000Z')
    await context.deferOk({ ids: [payment.id], until: '2027-03-01' })
    for (const [deferredAt, until] of [
      ['2026-11-22 13:00:00.000', '2027-02-01'],
      ['2026-11-22 12:00:00.000', '2027-01-15'],
    ]) {
      const undo = await context.undefer({
        ids: [payment.id],
        deferredAt,
        undo: true,
      })
      expect(undo.statusCode, undo.body).toBe(200)
      expect((await context.detail(payment.id)).deferral?.until).toBe(until)
    }
    const last = await context.undefer({
      ids: [payment.id],
      deferredAt: '2026-11-22 11:00:00.000',
      undo: true,
    })
    expect(last.statusCode).toBe(200)
    expect((await context.detail(payment.id)).deferral).toBeNull()
  })

  it('refuses to lift a deferral that ended meanwhile, keeping its hint', async () => {
    const context = await setup()
    const payment = context.claim({ dueDate: null })
    await context.deferOk({ ids: [payment.id], until: '2027-01-15' })
    context.letter({
      caseId: payment.caseId,
      receivedAt: '2026-11-24 10:00:00',
    })
    context.setClock('2026-11-25T09:00:00.000Z')
    const lift = await context.undefer({
      ids: [payment.id],
      deferredAt: '2026-11-22 11:00:00.000',
    })
    expect(lift.statusCode).toBe(409)
    expect((await context.detail(payment.id)).deferral?.state).toBe(
      'neuer-brief',
    )
  })
})

describe('a letter with a copy and a new claim', () => {
  it('the copy holds the deferral, the new claim stays in the main list', async () => {
    const context = await setup()
    const first = context.claim({ amountCents: 50_000, dueDate: '2027-01-31' })
    await context.deferOk({ ids: [first.id], until: '2027-01-15' })
    const letter = context.letter({
      caseId: first.caseId,
      receivedAt: '2026-11-21 08:00:00',
    })
    const copyPayment = context.payment(first.caseId, letter, {
      amountCents: 50_000,
      dueDate: '2027-01-31',
    })
    const newClaim = context.payment(first.caseId, letter, {
      amountCents: 12_000,
      dueDate: '2026-12-31',
    })
    // The case rules keep the newer copy open (here written as they leave the rows).
    context.sqlite
      .prepare(`UPDATE payment SET status = 'ersetzt' WHERE id = ?`)
      .run(first.id)
    const response = await context.list()
    expect(ids(response.deferred)).toEqual([copyPayment])
    expect(ids(response.items)).toEqual([newClaim])
    expect(response.items[0]!.deferral).toBeNull()
    expect(response.summary.totals).toEqual([
      { currency: 'EUR', amountCents: 12_000 },
    ])
  })
})
