import { expectedFrom } from './payment-seen-fixture.js'
import { randomBytes } from 'node:crypto'
import type {
  HistoryResponse,
  PaymentDetail,
  PaymentListResponse,
  PaymentSettle,
  PaymentSettleResponse,
  SenderDetail,
  TransferCreate,
  TransferDetail,
} from '@postfuchs/shared'
import { expect, it } from 'vitest'
import { startTrashApp, type TrashApp } from './trash-fixture.js'

process.env.TZ = 'Europe/Berlin'

const municipality = 'Gemeinde Musterhausen'
const utility = 'Stadtwerke Beispiel'
const municipalityIban = 'DE02120300000000202051'
const otherIban = 'DE89370400440532013000'

type BillSeed = {
  amountCents: number
  sender?: string
  letterDate?: string
  receivedAt?: string
  invoiceNumber?: string
  caseId?: number
  iban?: string
}

function seedBill(context: TrashApp, seed: BillSeed) {
  const { sender = municipality, amountCents } = seed
  const caseId = seed.caseId ?? context.newCase('Erfundene Rechnung', sender)
  const letter = context.letter({
    sender,
    caseId,
    letterDate: seed.letterDate,
    receivedAt: seed.receivedAt,
    invoiceNumber: seed.invoiceNumber,
  })
  const paymentId = context.payment({
    caseId,
    documentId: letter.id,
    amountCents,
    recipient: sender,
    iban: seed.iban ?? municipalityIban,
  })
  return { paymentId, documentId: letter.id, caseId, amountCents }
}

type Bill = ReturnType<typeof seedBill>

async function letterHistory(context: TrashApp, documentId: number) {
  const response = await context.send(
    'GET',
    `/api/documents/${documentId}/history`,
  )
  expect(response.statusCode).toBe(200)
  return response.json<HistoryResponse>().entries
}

/** Seeds the results of analysing a reminder filed under the original claim. */
function seedReminder(
  context: TrashApp,
  seed: BillSeed & { caseId: number; principalCents: number },
) {
  const reminder = seedBill(context, seed)
  context.sqlite
    .prepare("UPDATE document SET doc_type = 'mahnung' WHERE id = ?")
    .run(reminder.documentId)
  context.sqlite
    .prepare(
      'UPDATE payment SET dunning_level = 1, principal_cents = ? WHERE id = ?',
    )
    .run(seed.principalCents, reminder.paymentId)
  return reminder
}

function seedCollective(context: TrashApp) {
  // Insert out of order so the expected letter order differs from row order.
  const third = seedBill(context, {
    amountCents: 23040,
    letterDate: '2026-10-03',
  })
  const first = seedBill(context, {
    amountCents: 12000,
    letterDate: '2026-10-01',
    invoiceNumber: 'GM-2026-001',
  })
  const fifth = seedBill(context, {
    amountCents: 20000,
    letterDate: '2026-10-05',
  })
  const second = seedBill(context, {
    amountCents: 8550,
    letterDate: '2026-10-02',
  })
  const fourth = seedBill(context, {
    amountCents: 4750,
    letterDate: '2026-10-04',
  })
  const others = [first, second, third, fifth]
  return {
    bills: [first, second, third, fourth, fifth],
    others,
    first,
    second,
    fourth,
    utilityBill: seedBill(context, { sender: utility, amountCents: 3100 }),
  }
}

function paymentIds(bills: readonly Bill[]) {
  return bills.map(({ paymentId }) => paymentId)
}

async function settlement(
  context: TrashApp,
  bills: readonly Bill[],
  overrides: Partial<PaymentSettle> = {},
) {
  return {
    ids: paymentIds(bills),
    status: 'bezahlt',
    paidAt: '2026-11-20',
    note: 'Sammelüberweisung Gemeinde',
    expected: await expectedFrom(context.send, paymentIds(bills)),
    ...overrides,
  } satisfies PaymentSettle
}

async function settleTransfer(
  context: TrashApp,
  bills: readonly Bill[],
  overrides: Partial<PaymentSettle> = {},
) {
  const response = await context.send(
    'POST',
    '/api/payments/settle',
    await settlement(context, bills, {
      transfer: { amountCents: 70000, iban: municipalityIban },
      ...overrides,
    }),
  )
  expect(response.statusCode).toBe(200)
  const { transferId } = response.json<PaymentSettleResponse>()
  expect(transferId).toBeTypeOf('number')
  return transferId!
}

function undoTransfer(context: TrashApp, id: number, ids: number[]) {
  return context.send('POST', `/api/transfers/${id}/undo`, { paymentIds: ids })
}

async function createTransfer(
  context: TrashApp,
  input: Omit<TransferCreate, 'requestId'>,
) {
  const response = await context.send('POST', '/api/transfers', {
    ...input,
    requestId: randomBytes(16).toString('hex'),
  })
  expect(response.statusCode).toBe(200)
  const { id } = response.json<{ id: number }>()
  expect(id).toBeTypeOf('number')
  return id
}

async function getJson<T>(context: TrashApp, url: string) {
  const response = await context.send('GET', url)
  expect(response.statusCode).toBe(200)
  return response.json<T>()
}

function getPayment(context: TrashApp, bill: Bill) {
  return getJson<PaymentDetail>(context, `/api/payments/${bill.paymentId}`)
}

function getTransfer(context: TrashApp, id: number) {
  return getJson<TransferDetail>(context, `/api/transfers/${id}`)
}

function getSender(context: TrashApp, id: number) {
  return getJson<SenderDetail>(context, `/api/senders/${id}`)
}

async function moveToTrash(context: TrashApp, documentId: number) {
  const response = await context.send('POST', '/api/trash', {
    ids: [documentId],
  })
  expect(response.statusCode).toBe(200)
  expect(response.json()).toEqual({ count: 1 })
}

async function purgeLetter(context: TrashApp, documentId: number) {
  await moveToTrash(context, documentId)
  const response = await context.send('POST', '/api/trash/purge', {
    ids: [documentId],
    seenAt: '2026-11-22T11:00:00.000Z',
  })
  expect(response.statusCode).toBe(200)
  expect(response.json()).toEqual({ count: 1 })
}

it('records an overpayment for five bills and leaves the other sender open', async () => {
  const context = await startTrashApp()
  const { bills, utilityBill } = seedCollective(context)
  const id = await settleTransfer(context, bills)

  const transfer = await getTransfer(context, id)
  expect(transfer).toMatchObject({
    amountCents: 70000,
    assignedCents: 68340,
    unassignedCents: 1660,
    paymentCount: 5,
    paidAt: '2026-11-20',
    note: 'Sammelüberweisung Gemeinde',
    sender: { name: 'Gemeinde Musterhausen' },
  })
  expect(transfer.payments.map(({ paidCents }) => paidCents)).toEqual([
    12000, 8550, 23040, 4750, 20000,
  ])
  for (const bill of bills) {
    expect(await getPayment(context, bill)).toMatchObject({
      status: 'bezahlt',
      paidAt: '2026-11-20',
      transfer: { id, unassignedCents: 1660 },
    })
  }
  expect(await getPayment(context, utilityBill)).toMatchObject({
    status: 'offen',
    transfer: null,
  })
})

it('shows a negative unassigned amount when all five underpaid bills are kept', async () => {
  const context = await startTrashApp()
  const { bills } = seedCollective(context)
  const id = await settleTransfer(context, bills, {
    transfer: { amountCents: 68000, iban: municipalityIban },
  })

  const transfer = await getTransfer(context, id)
  expect(transfer).toMatchObject({
    amountCents: 68000,
    assignedCents: 68340,
    unassignedCents: -340,
    paymentCount: 5,
  })
  expect(transfer.payments.map(({ paidCents }) => paidCents)).toEqual([
    12000, 8550, 23040, 4750, 20000,
  ])
})

it('covers the four selected bills and leaves the excluded bill whole', async () => {
  const context = await startTrashApp()
  const { others, fourth } = seedCollective(context)
  const id = await settleTransfer(context, others, {
    transfer: { amountCents: 64000, iban: municipalityIban },
  })

  expect(await getTransfer(context, id)).toMatchObject({
    assignedCents: 63590,
    unassignedCents: 410,
    paymentCount: 4,
  })
  expect(await getPayment(context, fourth)).toMatchObject({
    status: 'offen',
    payableCents: 4750,
    amountCents: 4750,
    transfer: null,
  })
})

it('undoes the whole transfer and restores the six open payments', async () => {
  const context = await startTrashApp()
  const { bills, utilityBill } = seedCollective(context)
  const id = await settleTransfer(context, bills)

  const response = await undoTransfer(context, id, paymentIds(bills))
  expect(response.statusCode).toBe(200)
  expect(response.json()).toEqual({ superseded: [] })
  for (const bill of bills) {
    expect(await getPayment(context, bill)).toMatchObject({
      status: 'offen',
      paidAt: null,
      transfer: null,
    })
  }
  expect((await context.send('GET', `/api/transfers/${id}`)).statusCode).toBe(
    404,
  )
  const { items } = await getJson<PaymentListResponse>(context, '/api/payments')
  expect(items.map(({ id }) => id)).toHaveLength(6)
  expect(new Set(items.map(({ id }) => id))).toEqual(
    new Set(paymentIds([...bills, utilityBill])),
  )
})

it('rejects undo with a missing or extra payment and keeps the transfer intact', async () => {
  const context = await startTrashApp()
  const { bills, others, utilityBill } = seedCollective(context)
  const id = await settleTransfer(context, bills)

  for (const selection of [others, [...bills, utilityBill]]) {
    const response = await undoTransfer(context, id, paymentIds(selection))
    expect(response.statusCode).toBe(409)
    expect(await getTransfer(context, id)).toMatchObject({
      paymentCount: 5,
      assignedCents: 68340,
    })
    for (const bill of bills) {
      expect(await getPayment(context, bill)).toMatchObject({
        status: 'bezahlt',
        transfer: { id },
      })
    }
  }
})

it('takes one bill out of a transfer and then undoes the remaining four', async () => {
  const context = await startTrashApp()
  const { bills, others, fourth } = seedCollective(context)
  const id = await settleTransfer(context, bills)
  const { settledAt } = await getPayment(context, fourth)
  expect(settledAt).toBe('2026-11-22 11:00:00.000')

  const reopened = await context.send('POST', '/api/payments/reopen', {
    ids: [fourth.paymentId],
    settledAt,
  })
  expect(reopened.statusCode).toBe(200)
  expect(await getTransfer(context, id)).toMatchObject({
    paymentCount: 4,
    assignedCents: 63590,
    unassignedCents: 6410,
  })
  expect(await getPayment(context, fourth)).toMatchObject({
    status: 'offen',
    transfer: null,
  })

  const undone = await undoTransfer(context, id, paymentIds(others))
  expect(undone.statusCode).toBe(200)
  for (const bill of bills) {
    expect(await getPayment(context, bill)).toMatchObject({
      status: 'offen',
      transfer: null,
    })
  }
  expect((await context.send('GET', `/api/transfers/${id}`)).statusCode).toBe(
    404,
  )
})

it('rejects undo when a covered letter is in the trash', async () => {
  const context = await startTrashApp()
  const { bills, second } = seedCollective(context)
  const id = await settleTransfer(context, bills)
  await moveToTrash(context, second.documentId)

  const response = await undoTransfer(context, id, paymentIds(bills))
  expect(response.statusCode).toBe(409)
  expect(response.json().code).toBe('transfer-letter-deleted')
  expect(await getTransfer(context, id)).toMatchObject({
    paymentCount: 5,
    assignedCents: 68340,
    unassignedCents: 1660,
  })
  for (const bill of bills) {
    expect(await getPayment(context, bill)).toMatchObject({
      status: 'bezahlt',
      transfer: { id },
    })
  }
})

it('keeps the paid amount and other letter links after permanently deleting a letter', async () => {
  const context = await startTrashApp()
  const { bills, second } = seedCollective(context)
  const id = await settleTransfer(context, bills)
  await purgeLetter(context, second.documentId)

  const transfer = await getTransfer(context, id)
  expect(transfer).toMatchObject({
    paymentCount: 5,
    assignedCents: 68340,
    unassignedCents: 1660,
  })
  expect(transfer.payments).toHaveLength(5)
  expect(
    transfer.payments.find(({ paidCents }) => paidCents === 8550),
  ).toMatchObject({
    paymentId: second.paymentId,
    documentId: null,
    letterDeletedAt: expect.any(String),
  })
  for (const bill of bills.filter((bill) => bill !== second)) {
    expect(
      transfer.payments.find(({ paymentId }) => paymentId === bill.paymentId),
    ).toMatchObject({ documentId: bill.documentId })
  }
})

it('requires one sender and one IBAN only when settling with a transfer', async () => {
  const context = await startTrashApp()
  const { first, second, utilityBill } = seedCollective(context)
  const differentIban = seedBill(context, {
    amountCents: 5000,
    iban: otherIban,
  })
  const selections = [
    [first, utilityBill],
    [second, differentIban],
  ]

  for (const selection of selections) {
    const response = await context.send(
      'POST',
      '/api/payments/settle',
      await settlement(context, selection, {
        transfer: { amountCents: 16000, iban: municipalityIban },
      }),
    )
    expect(response.statusCode).toBe(409)
    expect(response.json<{ message: string }>().message).toContain(
      'einen einzigen Empfänger',
    )
    expect(response.json()).toMatchObject({
      code: 'seen-changed',
      messageCode: 'different-payees',
    })
    for (const bill of selection) {
      expect(await getPayment(context, bill)).toMatchObject({
        status: 'offen',
        transfer: null,
      })
    }
    expect(
      context.sqlite.prepare('SELECT count(*) FROM transfer').pluck().get(),
    ).toBe(0)
  }

  for (const selection of selections) {
    const response = await context.send(
      'POST',
      '/api/payments/settle',
      await settlement(context, selection),
    )
    expect(response.statusCode).toBe(200)
    expect(response.json()).not.toHaveProperty('transferId')
    for (const bill of selection) {
      expect(await getPayment(context, bill)).toMatchObject({
        status: 'bezahlt',
        transfer: null,
      })
    }
  }
})

it('rejects transfers without stamps, with a non-payment status, or with zero cents', async () => {
  const context = await startTrashApp()
  const { first } = seedCollective(context)
  const input = await settlement(context, [first], {
    transfer: { amountCents: 12000, iban: municipalityIban },
  })

  const missingExpected = await context.send('POST', '/api/payments/settle', {
    ...input,
    expected: undefined,
  })
  expect(missingExpected.statusCode).toBe(400)
  expect(missingExpected.json().code).toBe('payment-state-required')
  const missingStamp = await context.send('POST', '/api/payments/settle', {
    ...input,
    expected: [],
  })
  expect(missingStamp.statusCode).toBe(400)
  const wrongStatus = await context.send('POST', '/api/payments/settle', {
    ...input,
    status: 'nicht_zu_bezahlen',
    paidAt: null,
  })
  expect(wrongStatus.statusCode).toBe(400)
  const zeroAmount = await context.send('POST', '/api/payments/settle', {
    ...input,
    transfer: { amountCents: 0, iban: municipalityIban },
  })
  expect(zeroAmount.statusCode).toBe(400)
  expect(zeroAmount.json().code).toBe('invalid-input')
  expect(await getPayment(context, first)).toMatchObject({
    status: 'offen',
    transfer: null,
  })
})

it('counts only the confirmed remainder of a reminder as assigned', async () => {
  const context = await startTrashApp()
  const bill = seedBill(context, {
    amountCents: 10000,
    letterDate: '2026-10-01',
    invoiceNumber: 'GM-2026-035',
  })
  const paid = await context.send(
    'POST',
    '/api/payments/settle',
    await settlement(context, [bill], { paidAt: '2026-10-10', note: null }),
  )
  expect(paid.statusCode).toBe(200)
  const reminder = seedReminder(context, {
    caseId: bill.caseId,
    amountCents: 12000,
    principalCents: 10000,
    letterDate: '2026-10-20',
    invoiceNumber: 'GM-2026-035',
  })
  const confirmed = await context.send(
    'POST',
    `/api/payments/${reminder.paymentId}/remainder`,
    { basisCents: 12000, remainderCents: 2000 },
  )
  expect(confirmed.statusCode).toBe(200)
  expect(await getPayment(context, reminder)).toMatchObject({
    status: 'offen',
    amountCents: 12000,
    payableCents: 2000,
  })

  const id = await settleTransfer(context, [reminder], {
    transfer: { amountCents: 2000, iban: municipalityIban },
    paidAt: '2026-10-25',
  })
  expect(await getTransfer(context, id)).toMatchObject({
    assignedCents: 2000,
    unassignedCents: 0,
    paymentCount: 1,
    payments: [{ paymentId: reminder.paymentId, paidCents: 2000 }],
  })
})

it('records a payment without a letter and suggests it until fully assigned', async () => {
  const context = await startTrashApp()
  const senderId = context.senderId(municipality)
  const id = await createTransfer(context, {
    senderId,
    amountCents: 8990,
    paidAt: '2026-11-10',
    note: 'Hundesteuer 2026',
  })

  const { history } = await getSender(context, senderId)
  expect(history.transfers).toMatchObject([
    {
      id,
      amountCents: 8990,
      assignedCents: 0,
      unassignedCents: 8990,
      paymentCount: 0,
      date: '2026-11-10',
      payments: [],
    },
  ])
  const matching = seedBill(context, { amountCents: 8990 })
  const differentAmount = seedBill(context, { amountCents: 9000 })
  const differentSender = seedBill(context, {
    sender: utility,
    amountCents: 8990,
  })

  expect((await getPayment(context, matching)).possibleTransfers).toMatchObject(
    [{ id, unassignedCents: 8990 }],
  )
  expect(
    (await getPayment(context, differentAmount)).possibleTransfers,
  ).toEqual([])
  expect(
    (await getPayment(context, differentSender)).possibleTransfers,
  ).toEqual([])

  const assigned = await context.send('POST', `/api/transfers/${id}/payments`, {
    paymentId: matching.paymentId,
    stamp: await assignmentStamp(context, matching.paymentId),
    unassignedCents: 8990,
  })
  expect(assigned.statusCode).toBe(200)
  expect(await getPayment(context, matching)).toMatchObject({
    status: 'bezahlt',
    paidAt: '2026-11-10',
    transfer: { id },
  })
  const later = seedBill(context, { amountCents: 8990 })
  expect((await getPayment(context, later)).possibleTransfers).toEqual([])
})

it('matches a normalized invoice number in the note and ignores a short number', async () => {
  const context = await startTrashApp()
  const id = await createTransfer(context, {
    senderId: context.senderId(municipality),
    amountCents: 5000,
    paidAt: '2026-11-10',
    note: 'Rechnung RE-2026-0042',
  })
  const matching = seedBill(context, {
    amountCents: 7000,
    invoiceNumber: 'RE 2026/0042',
  })
  const short = seedBill(context, { amountCents: 7000, invoiceNumber: '042' })

  expect((await getPayment(context, matching)).possibleTransfers).toMatchObject(
    [{ id, amountCents: 5000 }],
  )
  expect((await getPayment(context, short)).possibleTransfers).toEqual([])
})

it('rejects future payment dates and accepts an unknown date on both routes', async () => {
  const context = await startTrashApp()
  const { first } = seedCollective(context)
  const standalone = {
    senderId: context.senderId(municipality),
    amountCents: 8990,
    paidAt: '2026-11-23',
    note: null,
  }
  const collective = await settlement(context, [first], {
    transfer: { amountCents: 12000, iban: municipalityIban },
    paidAt: '2026-11-23',
  })

  expect(
    (
      await context.send('POST', '/api/transfers', {
        ...standalone,
        requestId: '16a153e76da74fe28c99d77239244ab7',
      })
    ).statusCode,
  ).toBe(400)
  expect(
    (await context.send('POST', '/api/payments/settle', collective)).statusCode,
  ).toBe(400)

  const standaloneId = await createTransfer(context, {
    ...standalone,
    paidAt: null,
  })
  const collectiveId = await settleTransfer(context, [first], {
    ...collective,
    paidAt: null,
  })
  expect((await getTransfer(context, standaloneId)).paidAt).toBeNull()
  expect((await getTransfer(context, collectiveId)).paidAt).toBeNull()
})

async function assignmentStamp(
  context: Awaited<ReturnType<typeof startTrashApp>>,
  id: number,
) {
  const [payment] = await expectedFrom(context.send, [id])
  return payment!.stamp
}

it('rejects assigning a wrong sender, stale amount, wrong currency, paid bill, or missing transfer', async () => {
  const context = await startTrashApp()
  const { first, second, utilityBill } = seedCollective(context)
  const id = await createTransfer(context, {
    senderId: context.senderId(municipality),
    amountCents: 8990,
    paidAt: '2026-11-10',
    note: 'Hundesteuer 2026',
  })
  const foreignCurrency = seedBill(context, { amountCents: 8990 })
  context.sqlite
    .prepare("UPDATE payment SET currency = 'CHF' WHERE id = ?")
    .run(foreignCurrency.paymentId)
  const settled = await context.send(
    'POST',
    '/api/payments/settle',
    await settlement(context, [second], { note: null }),
  )
  expect(settled.statusCode).toBe(200)

  const assign = async (transferId: number, bill: Bill, stamp?: string) =>
    context.send('POST', `/api/transfers/${transferId}/payments`, {
      paymentId: bill.paymentId,
      stamp: stamp ?? (await assignmentStamp(context, bill.paymentId)),
      unassignedCents: 8990,
    })

  const staleStamp = await assignmentStamp(context, first.paymentId)
  context.sqlite
    .prepare('UPDATE payment SET amount_cents = ? WHERE id = ?')
    .run(11999, first.paymentId)
  expect((await assign(id, utilityBill)).statusCode).toBe(409)
  expect((await assign(id, first, staleStamp)).statusCode).toBe(409)
  expect((await assign(id, foreignCurrency)).statusCode).toBe(409)
  expect((await assign(id, second)).statusCode).toBe(409)
  const missing = await assign(999999, first)
  expect(missing.statusCode).toBe(404)
  expect(missing.json().code).toBe('transfer-or-payment-not-found')
  expect(await getTransfer(context, id)).toMatchObject({
    paymentCount: 0,
    assignedCents: 0,
    unassignedCents: 8990,
    payments: [],
  })
  expect(await getPayment(context, second)).toMatchObject({
    status: 'bezahlt',
    paidAt: '2026-11-20',
    transfer: null,
  })
  for (const bill of [utilityBill, first, foreignCurrency]) {
    expect(await getPayment(context, bill)).toMatchObject({
      status: 'offen',
      transfer: null,
    })
  }
})

it('counts transfers once in yearly totals and lists their bills under the transfers', async () => {
  const context = await startTrashApp()
  const { bills } = seedCollective(context)
  const senderId = context.senderId(municipality)
  await createTransfer(context, {
    senderId,
    amountCents: 1000,
    paidAt: '2025-12-30',
    note: null,
  })
  await settleTransfer(context, bills)
  const single = seedBill(context, {
    amountCents: 4550,
    letterDate: '2026-02-23',
  })
  const paid = await context.send(
    'POST',
    '/api/payments/settle',
    await settlement(context, [single], { paidAt: '2026-03-01', note: null }),
  )
  expect(paid.statusCode).toBe(200)
  await createTransfer(context, {
    senderId,
    amountCents: 8990,
    paidAt: '2026-02-01',
    note: null,
  })
  const open = seedBill(context, { amountCents: 6100 })

  const { history } = await getSender(context, senderId)
  expect(history.yearTotals).toEqual([
    {
      year: '2026',
      currency: 'EUR',
      amountCents: 83540,
      unassignedCents: 10650,
    },
    { year: '2025', currency: 'EUR', amountCents: 1000, unassignedCents: 1000 },
  ])
  expect(history.entries).toMatchObject([
    { paymentId: open.paymentId, status: 'offen' },
    { paymentId: single.paymentId, status: 'bezahlt', amountCents: 4550 },
  ])
  expect(history.transfers.map(({ date }) => date)).toEqual([
    '2026-11-20',
    '2026-02-01',
    '2025-12-30',
  ])
  expect(
    history.transfers[0]?.payments.map(({ paidCents }) => paidCents),
  ).toEqual([12000, 8550, 23040, 4750, 20000])
})

it('keeps an analysis-created sender with a standalone transfer when its only letter is purged', async () => {
  const context = await startTrashApp()
  const kept = context.senderId(municipality, 'ai')
  const unusedName = 'Gemeinde Probebach'
  const unused = context.senderId(unusedName, 'ai')
  const keptLetter = context.letter({ sender: municipality })
  const unusedLetter = context.letter({ sender: unusedName })
  await createTransfer(context, {
    senderId: kept,
    amountCents: 8990,
    paidAt: '2026-11-10',
    note: null,
  })

  await purgeLetter(context, keptLetter.id)
  await purgeLetter(context, unusedLetter.id)

  const senderCount = context.sqlite
    .prepare('SELECT count(*) FROM sender WHERE id = ?')
    .pluck()
  expect(senderCount.get(kept)).toBe(1)
  expect((await context.send('GET', `/api/senders/${kept}`)).statusCode).toBe(
    200,
  )
  expect(senderCount.get(unused)).toBe(0)
})

it('moves a standalone transfer to the kept sender during a merge', async () => {
  const context = await startTrashApp()
  const sourceId = context.senderId('Musterhausener Gemeindekasse')
  const targetId = context.senderId(municipality)
  const id = await createTransfer(context, {
    senderId: sourceId,
    amountCents: 8990,
    paidAt: '2026-11-10',
    note: null,
  })
  const merged = await context.send('POST', `/api/senders/${targetId}/merge`, {
    sourceId,
  })
  expect(merged.statusCode).toBe(200)
  expect((await getTransfer(context, id)).sender.id).toBe(targetId)
})

it('includes the collective transfer in the paid history of a later reminder', async () => {
  const context = await startTrashApp()
  const { bills, first } = seedCollective(context)
  const id = await settleTransfer(context, bills)
  const reminder = seedReminder(context, {
    caseId: first.caseId,
    amountCents: 13000,
    principalCents: 12000,
    letterDate: '2026-11-21',
    invoiceNumber: 'GM-2026-001',
  })

  expect(await getPayment(context, reminder)).toMatchObject({
    status: 'offen',
    paidInCase: {
      payments: [
        {
          paymentId: first.paymentId,
          paidCents: 12000,
          transfer: { id, amountCents: 70000, paymentCount: 5 },
        },
      ],
    },
  })
})

it('does not confirm an unknown IBAN when settling bills with that IBAN', async () => {
  const context = await startTrashApp()
  seedBill(context, {
    amountCents: 4200,
    iban: otherIban,
    letterDate: '2026-09-01',
    receivedAt: '2026-09-02 09:00:00',
  })
  const { bills, first } = seedCollective(context)

  expect((await getPayment(context, first)).ibanWarning).toMatchObject({
    trustedIbans: [otherIban],
  })
  await settleTransfer(context, bills)

  expect(
    context.sqlite
      .prepare('SELECT count(*) FROM sender_iban WHERE iban = ?')
      .pluck()
      .get(municipalityIban),
  ).toBe(0)
})

it('assigns no more than 500 payments, so undo can always name them all', async () => {
  const context = await startTrashApp()
  const { bills, first } = seedCollective(context)
  const id = await settleTransfer(context, [first])
  // 499 more paid payments of the transfer, written directly.
  const insert = context.sqlite.prepare(
    `INSERT INTO payment (case_id, document_id, amount_cents, recipient, iban,
       status, transfer_id)
     VALUES (?, ?, 100, ?, ?, 'bezahlt', ?)`,
  )
  for (let index = 0; index < 499; index += 1)
    insert.run(
      first.caseId,
      first.documentId,
      municipality,
      municipalityIban,
      id,
    )
  expect((await getTransfer(context, id)).paymentCount).toBe(500)

  const second = bills[1]!
  const response = await context.send('POST', `/api/transfers/${id}/payments`, {
    paymentId: second.paymentId,
    stamp: await assignmentStamp(context, second.paymentId),
    unassignedCents: 8100,
  })
  expect(response.statusCode).toBe(409)
  // A full transfer is no longer suggested, though its rest would fit.
  const fitting = seedBill(context, { amountCents: 8100 })
  expect((await getPayment(context, fitting)).possibleTransfers).toEqual([])
  expect(response.json<{ message: string }>().message).toContain(
    'höchstens 500 Zahlungen',
  )
  expect(response.json()).toMatchObject({
    code: 'transfer-full',
    params: { maxPayments: 500 },
  })
  expect((await getPayment(context, second)).status).toBe('offen')
})

it('rejects undo naming as many payments as the transfer, but one of them another', async () => {
  const context = await startTrashApp()
  const { bills, others, utilityBill } = seedCollective(context)
  const id = await settleTransfer(context, bills)

  const response = await undoTransfer(
    context,
    id,
    paymentIds([...others, utilityBill]),
  )
  expect(response.statusCode).toBe(409)
  expect(await getTransfer(context, id)).toMatchObject({ paymentCount: 5 })
  expect((await getPayment(context, utilityBill)).status).toBe('offen')
})

it('refuses one transfer for letters of two collectors writing for the same creditor', async () => {
  const context = await startTrashApp()
  const creditor = context.senderId('Erfundene Versicherung AG')
  const one = seedBill(context, {
    sender: 'Inkasso Eins GmbH',
    amountCents: 5000,
  })
  const two = seedBill(context, {
    sender: 'Inkasso Zwei GmbH',
    amountCents: 6000,
  })
  context.sqlite
    .prepare('UPDATE document SET creditor_id = ? WHERE id IN (?, ?)')
    .run(creditor, one.documentId, two.documentId)

  const response = await context.send(
    'POST',
    '/api/payments/settle',
    await settlement(context, [one, two], {
      transfer: { amountCents: 11000, iban: municipalityIban },
    }),
  )
  expect(response.statusCode).toBe(409)
  expect(
    context.sqlite.prepare('SELECT count(*) FROM transfer').pluck().get(),
  ).toBe(0)
})

it('gives no hint from a fully assigned transfer whose note names the invoice number', async () => {
  const context = await startTrashApp()
  const id = await createTransfer(context, {
    senderId: context.senderId(municipality),
    amountCents: 5000,
    paidAt: '2026-11-10',
    note: 'Rechnung RE-2026-0042',
  })
  const paid = seedBill(context, { amountCents: 5000 })
  expect(
    (
      await context.send('POST', `/api/transfers/${id}/payments`, {
        paymentId: paid.paymentId,
        stamp: await assignmentStamp(context, paid.paymentId),
        unassignedCents: 5000,
      })
    ).statusCode,
  ).toBe(200)
  const later = seedBill(context, {
    amountCents: 7000,
    invoiceNumber: 'RE 2026/0042',
  })

  expect(await getTransfer(context, id)).toMatchObject({ unassignedCents: 0 })
  expect((await getPayment(context, later)).possibleTransfers).toEqual([])
})

it('moves a transfer with its letters to another sender, counted there once', async () => {
  const context = await startTrashApp()
  const { bills } = seedCollective(context)
  const id = await settleTransfer(context, bills)
  const oldSender = context.senderId(municipality)
  const newSender = context.senderId('Gemeindekasse Musterhausen')
  // A correction by hand moves all five letters (as splitting a sender does).
  for (const bill of bills)
    context.sqlite
      .prepare('UPDATE document SET sender_id = ? WHERE id = ?')
      .run(newSender, bill.documentId)

  const moved = (await getSender(context, newSender)).history
  expect(moved.transfers.map((transfer) => transfer.id)).toEqual([id])
  expect(moved.entries).toEqual([])
  expect(moved.yearTotals).toEqual([
    {
      year: '2026',
      currency: 'EUR',
      amountCents: 70000,
      unassignedCents: 1660,
    },
  ])
  expect((await getTransfer(context, id)).sender.id).toBe(newSender)
  expect((await getSender(context, oldSender)).history.transfers).toEqual([])
})

it('dates a transfer without payment date by the newest letter of its bills', async () => {
  const context = await startTrashApp()
  const older = seedBill(context, {
    amountCents: 10000,
    letterDate: '2024-03-01',
  })
  const newer = seedBill(context, {
    amountCents: 5000,
    letterDate: '2024-05-10',
  })
  await settleTransfer(context, [older, newer], {
    paidAt: null,
    transfer: { amountCents: 15000, iban: municipalityIban },
  })

  const history = (await getSender(context, context.senderId(municipality)))
    .history
  expect(history.transfers.map(({ date }) => date)).toEqual(['2024-05-10'])
  expect(history.yearTotals).toEqual([
    { year: '2024', currency: 'EUR', amountCents: 15000 },
  ])
})

it('neither suggests nor assigns a collector’s letter to a transfer to the creditor', async () => {
  const context = await startTrashApp()
  const creditor = context.senderId(municipality)
  const id = await createTransfer(context, {
    senderId: creditor,
    amountCents: 6000,
    paidAt: '2026-11-10',
    note: null,
  })
  const collected = seedBill(context, {
    sender: 'Inkasso Eins GmbH',
    amountCents: 6000,
  })
  context.sqlite
    .prepare('UPDATE document SET creditor_id = ? WHERE id = ?')
    .run(creditor, collected.documentId)

  expect((await getPayment(context, collected)).possibleTransfers).toEqual([])
  const response = await context.send('POST', `/api/transfers/${id}/payments`, {
    paymentId: collected.paymentId,
    stamp: await assignmentStamp(context, collected.paymentId),
    unassignedCents: 6000,
  })
  expect(response.statusCode).toBe(409)
})

it('names the account of a transfer and marks a covered letter in the trash at the sender', async () => {
  const context = await startTrashApp()
  const { bills, second } = seedCollective(context)
  const id = await settleTransfer(context, bills)
  await moveToTrash(context, second.documentId)

  expect((await getTransfer(context, id)).iban).toBe('DE02120300000000202051')
  const [entry] = (await getSender(context, context.senderId(municipality)))
    .history.transfers
  expect(
    entry!.payments.map(({ paidCents, letterInTrash, letterDeletedAt }) => ({
      paidCents,
      letterInTrash,
      letterDeletedAt,
    })),
  ).toEqual([
    { paidCents: 12000, letterInTrash: false, letterDeletedAt: null },
    {
      paidCents: 8550,
      letterInTrash: true,
      letterDeletedAt: '2026-11-22T11:00:00.000Z',
    },
    { paidCents: 23040, letterInTrash: false, letterDeletedAt: null },
    { paidCents: 4750, letterInTrash: false, letterDeletedAt: null },
    { paidCents: 20000, letterInTrash: false, letterDeletedAt: null },
  ])
})

it('counts a transfer whose payments now have two senders once, at the sender it went to', async () => {
  const context = await startTrashApp()
  const { bills, second } = seedCollective(context)
  const id = await settleTransfer(context, bills)
  const municipalityId = context.senderId(municipality)
  const cashOffice = context.senderId('Gemeindekasse Musterhausen')
  context.sqlite
    .prepare('UPDATE document SET sender_id = ? WHERE id = ?')
    .run(cashOffice, second.documentId)

  const went = (await getSender(context, municipalityId)).history
  expect(
    went.transfers.map(({ id, countedHere }) => ({ id, countedHere })),
  ).toEqual([{ id, countedHere: true }])
  expect(went.yearTotals).toEqual([
    {
      year: '2026',
      currency: 'EUR',
      amountCents: 70000,
      unassignedCents: 1660,
    },
  ])
  const moved = (await getSender(context, cashOffice)).history
  expect(
    moved.transfers.map(({ id, countedHere }) => ({ id, countedHere })),
  ).toEqual([{ id, countedHere: false }])
  expect(moved.entries).toEqual([])
  expect(moved.yearTotals).toEqual([])
})

it('shows more and less of two transfers in one year apart, never offset', async () => {
  const context = await startTrashApp()
  const { bills } = seedCollective(context)
  await settleTransfer(context, bills)
  const short = seedBill(context, {
    amountCents: 5000,
    letterDate: '2026-09-01',
  })
  await settleTransfer(context, [short], {
    transfer: { amountCents: 4000, iban: municipalityIban },
  })

  expect(
    (await getSender(context, context.senderId(municipality))).history
      .yearTotals,
  ).toEqual([
    {
      year: '2026',
      currency: 'EUR',
      amountCents: 74000,
      unassignedCents: 1660,
      overassignedCents: 1000,
    },
  ])
})

it('suggests no transfer to another account of the sender, as assigning would refuse it', async () => {
  const context = await startTrashApp()
  const { first } = seedCollective(context)
  const id = await settleTransfer(context, [first], {
    transfer: { amountCents: 16500, iban: municipalityIban },
  })
  const otherAccount = seedBill(context, { amountCents: 4500, iban: otherIban })
  const sameAccount = seedBill(context, { amountCents: 4500 })

  expect((await getTransfer(context, id)).unassignedCents).toBe(4500)
  expect((await getPayment(context, otherAccount)).possibleTransfers).toEqual(
    [],
  )
  expect(
    (
      await context.send('POST', `/api/transfers/${id}/payments`, {
        paymentId: otherAccount.paymentId,
        stamp: await assignmentStamp(context, otherAccount.paymentId),
        unassignedCents: 4500,
      })
    ).statusCode,
  ).toBe(409)
  expect(
    (await getPayment(context, sameAccount)).possibleTransfers,
  ).toMatchObject([{ id, unassignedCents: 4500 }])
})

it('removes a sender the letters of its transfer moved away from when its last letter is deleted', async () => {
  const context = await startTrashApp()
  const misread = context.senderId('Gemeinde Musterhausn')
  const caseId = context.newCase('Erfundene Rechnung', null)
  const paidLetter = context.letter({ sender: 'Gemeinde Musterhausn', caseId })
  const paid = context.payment({
    caseId,
    documentId: paidLetter.id,
    amountCents: 9000,
    recipient: 'Gemeinde Musterhausn',
    iban: municipalityIban,
  })
  const other = context.letter({ sender: 'Gemeinde Musterhausn' })
  const settle = await context.send('POST', '/api/payments/settle', {
    ids: [paid],
    status: 'bezahlt',
    paidAt: '2026-11-20',
    note: null,
    expected: await expectedFrom(context.send, [paid]),
    transfer: { amountCents: 9000, iban: municipalityIban },
  })
  expect(settle.statusCode).toBe(200)
  const { transferId } = settle.json<PaymentSettleResponse>()
  const corrected = context.senderId(municipality)
  // The user corrects the misread sender of the paid letter.
  expect(
    (
      await context.send('PATCH', `/api/documents/${paidLetter.id}`, {
        senderId: corrected,
      })
    ).statusCode,
  ).toBe(200)

  // Only the transfer is to hold the misread sender, not the case.
  context.sqlite
    .prepare('UPDATE "case" SET sender_id = ? WHERE id = ?')
    .run(corrected, caseId)

  await purgeLetter(context, other.id)

  expect(
    context.sqlite
      .prepare('SELECT count(*) FROM sender WHERE id = ?')
      .pluck()
      .get(misread),
  ).toBe(0)
  expect(
    context.sqlite
      .prepare('SELECT sender_id FROM transfer WHERE id = ?')
      .pluck()
      .get(transferId),
  ).toBe(corrected)
})

it('reports a reopened payment a newer letter of its case supersedes when undoing', async () => {
  const context = await startTrashApp()
  const { bills, first } = seedCollective(context)
  const id = await settleTransfer(context, bills)
  seedReminder(context, {
    caseId: first.caseId,
    amountCents: 13000,
    principalCents: 12000,
    letterDate: '2026-11-21',
    invoiceNumber: 'GM-2026-001',
  })

  const response = await undoTransfer(context, id, paymentIds(bills))
  expect(response.statusCode).toBe(200)
  expect(response.json()).toEqual({ superseded: [first.paymentId] })
  expect((await getPayment(context, first)).status).toBe('ersetzt')
  expect((await letterHistory(context, first.documentId))[0]).toMatchObject({
    text: 'Sammelzahlung rückgängig gemacht: Überweisung 1 entfernt, die Zahlung ist ersetzt, weil ein neuerer Brief im Vorgang steht.',
    event: {
      event: 'transfer-undone',
      params: { transferId: 1, reopenedAs: 'replaced' },
    },
  })
})

it('writes the collective payment into the history of each covered letter, and none for a payment without a letter', async () => {
  const context = await startTrashApp()
  const { bills, utilityBill } = seedCollective(context)
  const id = await settleTransfer(context, bills)
  const notes = () =>
    context.sqlite
      .prepare<[], { documentId: number; kind: string; text: string }>(
        'SELECT document_id AS documentId, kind, text FROM note ORDER BY document_id',
      )
      .all()

  const text = `Sammelzahlung: Überweisung ${id} über 700,00\u00a0€ am 20.11.2026. Notiz: Sammelüberweisung Gemeinde`
  expect(notes()).toEqual(
    bills
      .map(({ documentId }) => documentId)
      .sort((a, b) => a - b)
      .map((documentId) => ({ documentId, kind: 'notiz', text })),
  )

  const standalone = await createTransfer(context, {
    senderId: context.senderId(utility),
    amountCents: 3100,
    paidAt: null,
    note: null,
  })
  expect(notes()).toHaveLength(5)
  const response = await context.send(
    'POST',
    `/api/transfers/${standalone}/payments`,
    {
      paymentId: utilityBill.paymentId,
      stamp: await assignmentStamp(context, utilityBill.paymentId),
      unassignedCents: 3100,
    },
  )
  expect(response.statusCode).toBe(200)
  expect(
    notes().filter((note) => note.documentId === utilityBill.documentId),
  ).toEqual([
    {
      documentId: utilityBill.documentId,
      kind: 'notiz',
      text: `Sammelzahlung: Überweisung ${standalone} über 31,00\u00a0€ ohne Datum.`,
    },
  ])
  expect(await letterHistory(context, utilityBill.documentId)).toMatchObject([
    {
      text: 'Sammelzahlung: Überweisung 2 über 31,00\u00a0€ ohne Datum.',
      event: {
        event: 'transfer-paid',
        params: {
          transferId: 2,
          amountCents: 3100,
          currency: 'EUR',
          paidAt: null,
          note: null,
        },
      },
    },
  ])
})

it('refuses an assignment when the rest the user saw was taken meanwhile, e.g. in another tab', async () => {
  const context = await startTrashApp()
  const id = await createTransfer(context, {
    senderId: context.senderId(municipality),
    amountCents: 10000,
    paidAt: '2026-11-10',
    note: null,
  })
  const one = seedBill(context, { amountCents: 10000 })
  const two = seedBill(context, { amountCents: 10000 })
  const assign = async (bill: Bill) =>
    context.send('POST', `/api/transfers/${id}/payments`, {
      paymentId: bill.paymentId,
      stamp: await assignmentStamp(context, bill.paymentId),
      unassignedCents: 10000,
    })

  expect((await assign(one)).statusCode).toBe(200)
  expect((await assign(two)).statusCode).toBe(409)
  expect(await getTransfer(context, id)).toMatchObject({
    paymentCount: 1,
    unassignedCents: 0,
  })
  expect((await getPayment(context, two)).status).toBe('offen')
})

it('keeps the account of a transfer when its only payment is taken out', async () => {
  const context = await startTrashApp()
  const { first } = seedCollective(context)
  const id = await settleTransfer(context, [first], {
    transfer: { amountCents: 12000, iban: municipalityIban },
  })
  const { settledAt } = await getPayment(context, first)
  expect(
    (
      await context.send('POST', '/api/payments/reopen', {
        ids: [first.paymentId],
        settledAt,
      })
    ).statusCode,
  ).toBe(200)
  expect(await getTransfer(context, id)).toMatchObject({
    paymentCount: 0,
    iban: 'DE02120300000000202051',
  })

  const elsewhere = seedBill(context, { amountCents: 12000, iban: otherIban })
  const assign = async (bill: Bill) =>
    context.send('POST', `/api/transfers/${id}/payments`, {
      paymentId: bill.paymentId,
      stamp: await assignmentStamp(context, bill.paymentId),
      unassignedCents: 12000,
    })
  expect((await getPayment(context, elsewhere)).possibleTransfers).toEqual([])
  expect((await assign(elsewhere)).statusCode).toBe(409)
  expect((await assign(first)).statusCode).toBe(200)
})

it('writes undoing and taking out into the history of the letters', async () => {
  const context = await startTrashApp()
  const { bills, first, second } = seedCollective(context)
  const id = await settleTransfer(context, bills)
  const texts = (documentId: number) =>
    context.sqlite
      .prepare<[number], string>(
        'SELECT text FROM note WHERE document_id = ? ORDER BY id',
      )
      .pluck()
      .all(documentId)
  const paidText = `Sammelzahlung: Überweisung ${id} über 700,00\u00a0€ am 20.11.2026. Notiz: Sammelüberweisung Gemeinde`
  expect(await letterHistory(context, first.documentId)).toMatchObject([
    {
      text: 'Sammelzahlung: Überweisung 1 über 700,00\u00a0€ am 20.11.2026. Notiz: Sammelüberweisung Gemeinde',
      event: {
        event: 'transfer-paid',
        params: {
          transferId: 1,
          amountCents: 70000,
          currency: 'EUR',
          paidAt: '2026-11-20',
          note: 'Sammelüberweisung Gemeinde',
        },
      },
    },
  ])

  const { settledAt } = await getPayment(context, second)
  expect(
    (
      await context.send('POST', '/api/payments/reopen', {
        ids: [second.paymentId],
        settledAt,
      })
    ).statusCode,
  ).toBe(200)
  expect(texts(second.documentId)).toEqual([
    paidText,
    `Zahlung aus Überweisung ${id} genommen, sie ist wieder offen.`,
  ])
  expect((await letterHistory(context, second.documentId))[0]).toMatchObject({
    text: 'Zahlung aus Überweisung 1 genommen, sie ist wieder offen.',
    event: {
      event: 'transfer-payment-removed',
      params: { transferId: 1, reopenedAs: 'open' },
    },
  })

  const rest = bills.filter((bill) => bill !== second)
  expect((await undoTransfer(context, id, paymentIds(rest))).statusCode).toBe(
    200,
  )
  expect(texts(first.documentId)).toEqual([
    paidText,
    `Sammelzahlung rückgängig gemacht: Überweisung ${id} entfernt, die Zahlung ist wieder offen.`,
  ])
  expect((await letterHistory(context, first.documentId))[0]).toMatchObject({
    text: 'Sammelzahlung rückgängig gemacht: Überweisung 1 entfernt, die Zahlung ist wieder offen.',
    event: {
      event: 'transfer-undone',
      params: { transferId: 1, reopenedAs: 'open' },
    },
  })
  expect(texts(second.documentId)).toHaveLength(2)
})

it('takes no transfer for a collector’s letter whose own sender is unknown, even if its case names one', async () => {
  const context = await startTrashApp()
  const creditor = context.senderId(municipality)
  const caseId = context.newCase('Erfundene Forderung', municipality)
  const unknown = context.letter({ sender: null, caseId })
  const paymentId = context.payment({
    caseId,
    documentId: unknown.id,
    amountCents: 6000,
    recipient: 'Unbekannt',
    iban: municipalityIban,
  })
  const id = await createTransfer(context, {
    senderId: creditor,
    amountCents: 6000,
    paidAt: '2026-11-10',
    note: null,
  })

  const bill = { paymentId, documentId: unknown.id, caseId, amountCents: 6000 }
  expect(await getPayment(context, bill)).toMatchObject({
    sender: { id: creditor },
    letterSenderId: null,
    possibleTransfers: [],
  })
  const settle = await context.send(
    'POST',
    '/api/payments/settle',
    await settlement(context, [bill], {
      transfer: { amountCents: 6000, iban: municipalityIban },
    }),
  )
  expect(settle.statusCode).toBe(409)
  const assign = await context.send('POST', `/api/transfers/${id}/payments`, {
    paymentId,
    stamp: await assignmentStamp(context, paymentId),
    unassignedCents: 6000,
  })
  expect(assign.statusCode).toBe(409)
})

it('keeps a covered payment whose letter is in the trash in the transfer, without its letter', async () => {
  const context = await startTrashApp()
  const { bills, second } = seedCollective(context)
  const id = await settleTransfer(context, bills)
  await moveToTrash(context, second.documentId)

  const transfer = await getTransfer(context, id)
  expect(transfer).toMatchObject({ assignedCents: 68340, paymentCount: 5 })
  expect(
    transfer.payments.find(({ paymentId }) => paymentId === second.paymentId),
  ).toMatchObject({ documentId: null, letterInTrash: true, paidCents: 8550 })
})

it('leaves every bill open when one payment stamp in a collective transfer is stale', async () => {
  const context = await startTrashApp()
  const { first, second } = seedCollective(context)
  const input = await settlement(context, [first, second], {
    transfer: { amountCents: 20550, iban: municipalityIban },
  })

  context.sqlite
    .prepare('UPDATE payment SET due_date = ? WHERE id = ?')
    .run('2026-12-01', second.paymentId)
  const response = await context.send('POST', '/api/payments/settle', input)

  expect(response.statusCode, response.body).toBe(409)
  expect(response.json()).toMatchObject({
    code: 'seen-changed',
    messageCode: 'changed-meanwhile',
  })
  expect(await getPayment(context, first)).toMatchObject({
    status: 'offen',
    amountCents: 12000,
    transfer: null,
  })
  expect(await getPayment(context, second)).toMatchObject({
    status: 'offen',
    amountCents: 8550,
    transfer: null,
  })
})

it('rejects a collective transfer with a different IBAN even when the payment stamps still match', async () => {
  const context = await startTrashApp()
  const { first, second } = seedCollective(context)
  const input = await settlement(context, [first, second], {
    transfer: { amountCents: 20550, iban: otherIban },
  })

  const response = await context.send('POST', '/api/payments/settle', input)

  expect(response.statusCode, response.body).toBe(409)
  expect(response.json()).toMatchObject({
    code: 'seen-changed',
    messageCode: 'changed-meanwhile',
  })
  for (const bill of [first, second]) {
    expect(await getPayment(context, bill)).toMatchObject({
      status: 'offen',
      transfer: null,
    })
  }
})

it('refuses a collective transfer without the seen IBAN as a malformed request, not as a change', async () => {
  const context = await startTrashApp()
  const { first, second } = seedCollective(context)
  const input = await settlement(context, [first, second], {
    transfer: { amountCents: 20550, iban: null },
  })
  // As an outdated client sends it: without the account it showed.
  delete (input.transfer as { iban?: string | null }).iban

  const response = await context.send('POST', '/api/payments/settle', input)

  expect(response.statusCode, response.body).toBe(400)
  for (const bill of [first, second]) {
    expect(await getPayment(context, bill)).toMatchObject({
      status: 'offen',
      transfer: null,
    })
  }
})

it.each([true, false])(
  'records the Altbestand status after reopening a transfer payment (undo entire transfer: %s)',
  async (undoAll) => {
    const context = await startTrashApp()
    const { first } = seedCollective(context)
    const transferId = await settleTransfer(context, [first], {
      transfer: { amountCents: 12000, iban: municipalityIban },
    })
    const { settledAt } = await getPayment(context, first)
    const moved = await context.send(
      'PUT',
      `/api/documents/${first.documentId}/legacy`,
      {
        legacy: true,
      },
    )
    expect(moved.statusCode, moved.body).toBe(200)

    const result = undoAll
      ? await undoTransfer(context, transferId, [first.paymentId])
      : await context.send('POST', '/api/payments/reopen', {
          ids: [first.paymentId],
          settledAt,
        })
    expect(result.statusCode, result.body).toBe(200)
    expect(await getPayment(context, first)).toMatchObject({
      status: 'altbestand',
    })
    const texts = context.sqlite
      .prepare('SELECT text FROM note WHERE document_id = ?')
      .pluck()
      .all(first.documentId)
    expect(texts).toContain(
      undoAll
        ? `Sammelzahlung rückgängig gemacht: Überweisung ${transferId} entfernt, die Zahlung zählt weiterhin zum Altbestand.`
        : `Zahlung aus Überweisung ${transferId} genommen, sie zählt weiterhin zum Altbestand.`,
    )
    expect((await letterHistory(context, first.documentId))[0]).toMatchObject({
      text: undoAll
        ? 'Sammelzahlung rückgängig gemacht: Überweisung 1 entfernt, die Zahlung zählt weiterhin zum Altbestand.'
        : 'Zahlung aus Überweisung 1 genommen, sie zählt weiterhin zum Altbestand.',
      event: {
        event: undoAll ? 'transfer-undone' : 'transfer-payment-removed',
        params: { transferId: 1, reopenedAs: 'backlog' },
      },
    })
  },
)

it('keeps a standalone transfer unique when the same request is retried, even concurrently', async () => {
  const context = await startTrashApp()
  const senderId = context.senderId(municipality)
  const body = {
    senderId,
    amountCents: 8990,
    paidAt: '2026-11-10',
    note: 'Hundesteuer 2026',
    requestId: '6e846c05b6b142cfa661650130a15891',
  }
  const result = await context.send('POST', '/api/transfers', body)
  expect(result.statusCode, result.body).toBe(200)
  const { id } = result.json<{ id: number }>()
  const retries = await Promise.all(
    [0, 1].map(() => context.send('POST', '/api/transfers', body)),
  )
  for (const retry of retries) {
    expect(retry.statusCode, retry.body).toBe(200)
    expect(retry.json()).toEqual({ id })
  }
  const changed = await context.send('POST', '/api/transfers', {
    ...body,
    amountCents: 9000,
  })
  expect(changed.statusCode, changed.body).toBe(409)
  expect(changed.json()).toMatchObject({
    code: 'seen-changed',
    messageCode: 'transfer-changed',
  })
  expect((await getSender(context, senderId)).history.transfers).toMatchObject([
    { id, amountCents: 8990 },
  ])
  const other = await context.send('POST', '/api/transfers', {
    ...body,
    requestId: 'd8238f56e32545339d286cf7492de90d',
  })
  expect(other.statusCode, other.body).toBe(200)
  expect(other.json<{ id: number }>().id).not.toBe(id)
  expect((await getSender(context, senderId)).history.transfers).toHaveLength(2)
})

async function seedDeferredRemainder() {
  const context = await startTrashApp()
  const bill = seedBill(context, {
    amountCents: 12345,
    letterDate: '2026-10-01',
    invoiceNumber: 'RE-MS-01',
  })
  const paid = await context.send(
    'POST',
    '/api/payments/settle',
    await settlement(context, [bill], {
      paidAt: '2026-10-20',
    }),
  )
  expect(paid.statusCode, paid.body).toBe(200)
  const reminder = seedReminder(context, {
    caseId: bill.caseId,
    principalCents: 12345,
    amountCents: 12845,
    letterDate: '2026-11-01',
    invoiceNumber: 'RE-MS-01',
  })
  const confirmed = await context.send(
    'POST',
    `/api/payments/${reminder.paymentId}/remainder`,
    {
      remainderCents: 500,
      basisCents: 12845,
    },
  )
  expect(confirmed.statusCode, confirmed.body).toBe(200)
  const deferred = await context.send('POST', '/api/payments/defer', {
    ids: [reminder.paymentId],
    until: '2026-12-01',
    deadlineCleared: false,
    reason: null,
  })
  expect(deferred.statusCode, deferred.body).toBe(200)
  const list = await context.send('GET', '/api/payments')
  expect(list.statusCode, list.body).toBe(200)
  expect(list.json<PaymentListResponse>().summary.deferredTotals).toEqual([
    { currency: 'EUR', amountCents: 500 },
  ])
  return { context, reminder, senderId: context.senderId(municipality) }
}

it('shows only the confirmed open remainder in the sender history while deferred', async () => {
  const { context, reminder, senderId } = await seedDeferredRemainder()
  expect(
    (await getSender(context, senderId)).history.entries.find(
      ({ paymentId }) => paymentId === reminder.paymentId,
    ),
  ).toMatchObject({ status: 'offen', amountCents: 500, currency: 'EUR' })
})

it('accepts assignment of a deferred remainder and settles only the confirmed amount', async () => {
  const { context, reminder, senderId } = await seedDeferredRemainder()
  const id = await createTransfer(context, {
    senderId,
    amountCents: 500,
    paidAt: '2026-11-21',
    note: null,
  })
  const assigned = await context.send('POST', `/api/transfers/${id}/payments`, {
    paymentId: reminder.paymentId,
    stamp: await assignmentStamp(context, reminder.paymentId),
    unassignedCents: 500,
  })
  expect(assigned.statusCode, assigned.body).toBe(200)
  const transfer = await context.send('GET', `/api/transfers/${id}`)
  expect(transfer.statusCode, transfer.body).toBe(200)
  expect(transfer.json<TransferDetail>()).toMatchObject({
    assignedCents: 500,
    unassignedCents: 0,
  })
  expect(await getPayment(context, reminder)).toMatchObject({
    status: 'bezahlt',
    deferral: null,
  })
})

it('rejects old clients without a request ID before creating a transfer', async () => {
  const context = await startTrashApp()
  seedBill(context, { amountCents: 20000 })
  const senderId = context.senderId(municipality)
  const body = {
    senderId,
    amountCents: 8990,
    paidAt: '2026-11-10',
    note: 'Hundesteuer 2026',
  }
  for (const attempt of [1, 2]) {
    const response = await context.send('POST', '/api/transfers', body)
    expect(response.statusCode, `attempt ${attempt}: ${response.body}`).toBe(
      409,
    )
    expect(response.json()).toMatchObject({
      code: 'seen-changed',
      messageCode: 'transfer-page-outdated',
      message: expect.stringContaining('Bitte lade die Seite neu'),
    })
  }
  expect((await getSender(context, senderId)).history.transfers).toEqual([])
})

it('rejects retrying an undone standalone transfer without restoring it', async () => {
  const context = await startTrashApp()
  seedBill(context, { amountCents: 20000 })
  const senderId = context.senderId(municipality)
  const data = {
    senderId,
    amountCents: 8990,
    paidAt: null,
    note: null,
    requestId: '7e846c05b6b142cfa661650130a15891',
  }
  const first = await context.send('POST', '/api/transfers', data)
  expect(first.statusCode, first.body).toBe(200)
  const { id } = first.json<{ id: number }>()
  const undo = await undoTransfer(context, id, [])
  expect(undo.statusCode, undo.body).toBe(200)

  const retry = await context.send('POST', '/api/transfers', data)
  expect(retry.statusCode, retry.body).toBe(409)
  expect(retry.json()).toMatchObject({
    code: 'seen-changed',
    messageCode: 'transfer-undone',
    message: expect.stringContaining('rückgängig gemacht'),
  })
  expect((await getSender(context, senderId)).history.transfers).toEqual([])
})
