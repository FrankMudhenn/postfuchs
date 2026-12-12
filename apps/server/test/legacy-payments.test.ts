import { expectedFor } from './payment-seen-fixture.js'
import { expect, it } from 'vitest'
import type { Extraction } from '../src/analysis/extraction-schema.js'
import { requestReanalysis } from '../src/analysis/index.js'
import { listContracts } from '../src/contracts/queries.js'
import { cases, userAccounts } from '../src/db/schema.js'
import { updateDocument } from '../src/documents/queries.js'
import { setLegacy } from '../src/documents/queries.js'
import {
  listPayments,
  openLegacyPayments,
  reopenPayments,
  settlePayments,
} from '../src/payments/queries.js'
import { analysisFixture } from './analysis-fixture.js'
import { message } from './fake-anthropic.js'
import { letters } from './letters/letters.js'

process.env.TZ = 'Europe/Berlin'

const actionTime = new Date('2026-11-21T10:00:00.000Z')

function setup() {
  const f = analysisFixture()
  const database = { db: f.db, sqlite: f.sqlite }

  async function analyze(
    letter: (typeof letters)[keyof typeof letters],
    overrides?: Parameters<typeof f.seed>[1],
    extraction: Extraction = letter.expected,
  ) {
    const { id } = f.seed(letter, overrides)
    f.fake.replies.push(message(extraction))
    await f.worker.runOnce()
    return id
  }

  const openList = () => listPayments(f.sqlite, {}, '2026-11-22')
  const caseRows = () => f.db.select().from(cases).all()

  return { f, database, analyze, openList, caseRows }
}

it('lists a legacy invoice only with completed payments and closes its case', async () => {
  const { f, analyze, openList, caseRows } = setup()
  const invoice = await analyze(letters.rechnung, { legacy: true })

  expect(f.getPayment(invoice)).toMatchObject({
    status: 'altbestand',
    amountCents: 12345,
  })
  expect(openList()).toMatchObject({ items: [], summary: { openCount: 0 } })
  expect(
    listPayments(f.sqlite, { ansicht: 'erledigt' }, '2026-11-22').items,
  ).toMatchObject([{ documentId: invoice, status: 'altbestand' }])
  expect(caseRows()).toMatchObject([{ status: 'erledigt' }])
})

it('opens the same invoice when scanned normally', async () => {
  const { f, analyze, openList, caseRows } = setup()
  const invoice = await analyze(letters.rechnung)

  expect(f.getPayment(invoice)).toMatchObject({ status: 'offen' })
  expect(openList().summary.openCount).toBe(1)
  expect(caseRows()).toMatchObject([{ status: 'offen' }])
})

it('links a legacy invoice scanned after its legacy reminder and keeps the case closed', async () => {
  const { f, analyze, openList, caseRows } = setup()
  const reminder = await analyze(letters.mahnung, { legacy: true })
  const invoice = await analyze(letters.rechnung, { legacy: true })

  const reminderCase = f.getDocument(reminder)?.caseId
  expect(reminderCase).toEqual(expect.any(Number))
  expect(f.getDocument(invoice)?.caseId).toBe(reminderCase)
  expect(f.getPayment(invoice)).toMatchObject({ status: 'ersetzt' })
  expect(f.getPayment(reminder)).toMatchObject({ status: 'altbestand' })
  expect(openList().items).toEqual([])
  expect(caseRows()).toMatchObject([{ status: 'erledigt' }])
})

it('links a legacy invoice to its legacy reminder by principal when invoice numbers are missing', async () => {
  const { f, analyze, openList, caseRows } = setup()
  const reminder = await analyze(
    letters.mahnung,
    { legacy: true },
    {
      ...letters.mahnung.expected,
      invoice_number: null,
    },
  )
  const invoice = await analyze(
    letters.rechnung,
    { legacy: true },
    {
      ...letters.rechnung.expected,
      invoice_number: null,
    },
  )

  const reminderCase = f.getDocument(reminder)?.caseId
  expect(reminderCase).toEqual(expect.any(Number))
  expect(f.getDocument(invoice)?.caseId).toBe(reminderCase)
  expect(f.getPayment(invoice)).toMatchObject({ status: 'ersetzt' })
  expect(f.getPayment(reminder)).toMatchObject({ status: 'altbestand' })
  expect(openList().items).toEqual([])
  expect(caseRows()).toMatchObject([{ status: 'erledigt' }])
})

it('keeps an older regular invoice superseded by a legacy reminder', async () => {
  const { f, analyze, openList } = setup()
  const reminder = await analyze(letters.mahnung, { legacy: true })
  const invoice = await analyze(letters.rechnung)

  const reminderCase = f.getDocument(reminder)?.caseId
  expect(reminderCase).toEqual(expect.any(Number))
  expect(f.getDocument(invoice)?.caseId).toBe(reminderCase)
  expect(f.getPayment(invoice)).toMatchObject({ status: 'ersetzt' })
  expect(f.getPayment(reminder)).toMatchObject({ status: 'altbestand' })
  expect(openList().items).toEqual([])
})

it('opens a case for a newer regular reminder after a legacy invoice', async () => {
  const { f, analyze, openList, caseRows } = setup()
  const invoice = await analyze(letters.rechnung, { legacy: true })
  const reminder = await analyze(letters.mahnung)

  expect(f.getPayment(invoice)).toMatchObject({ status: 'ersetzt' })
  expect(f.getPayment(reminder)).toMatchObject({ status: 'offen' })
  expect(caseRows()).toMatchObject([{ status: 'offen' }])
  expect(openList().items).toMatchObject([
    { documentId: reminder, status: 'offen' },
  ])
})

it('keeps a regular copy of a legacy invoice superseded', async () => {
  const { f, analyze, openList } = setup()
  const invoice = await analyze(letters.rechnung, { legacy: true })
  const copy = await analyze(letters.rechnung)

  const invoiceCase = f.getDocument(invoice)?.caseId
  expect(invoiceCase).toEqual(expect.any(Number))
  expect(f.getDocument(copy)?.caseId).toBe(invoiceCase)
  expect(f.getPayment(copy)).toMatchObject({ status: 'ersetzt' })
  expect(f.getPayment(invoice)).toMatchObject({ status: 'altbestand' })
  expect(openList().items).toEqual([])
})

it('opens a legacy invoice by hand once and records the opening time', async () => {
  const { f, database, analyze, openList, caseRows } = setup()
  const invoice = await analyze(letters.rechnung, { legacy: true })
  const { id } = f.getPayment(invoice)!

  expect(openLegacyPayments(database, [id], actionTime)).toEqual({
    superseded: [],
  })
  expect(f.getPayment(invoice)).toMatchObject({
    status: 'offen',
    legacyOpenedAt: '2026-11-21 10:00:00.000',
  })
  expect(caseRows()).toMatchObject([{ status: 'offen' }])
  expect(openList().summary.openCount).toBe(1)
  expect(openLegacyPayments(database, [id], actionTime)).toBe('conflict')
})

it('rejects a superseded legacy payment alone or in a batch without changing either payment', async () => {
  const { f, database, analyze } = setup()
  const invoice = await analyze(letters.rechnung, { legacy: true })
  const reminder = await analyze(letters.mahnung, { legacy: true })
  const invoicePayment = f.getPayment(invoice)!
  const reminderPayment = f.getPayment(reminder)!

  expect(openLegacyPayments(database, [invoicePayment.id], actionTime)).toBe(
    'conflict',
  )
  expect(f.getPayment(invoice)).toMatchObject({
    status: 'ersetzt',
    legacyOpenedAt: null,
  })
  expect(f.getPayment(reminder)).toMatchObject({
    status: 'altbestand',
    legacyOpenedAt: null,
  })

  expect(
    openLegacyPayments(
      database,
      [reminderPayment.id, invoicePayment.id],
      actionTime,
    ),
  ).toBe('conflict')
  expect(f.getPayment(invoice)).toMatchObject({
    status: 'ersetzt',
    legacyOpenedAt: null,
  })
  expect(f.getPayment(reminder)).toMatchObject({
    status: 'altbestand',
    legacyOpenedAt: null,
  })

  expect(
    openLegacyPayments(database, [reminderPayment.id], actionTime),
  ).toEqual({
    superseded: [],
  })
  expect(f.getPayment(reminder)).toMatchObject({ status: 'offen' })
  expect(f.getPayment(invoice)).toMatchObject({ status: 'ersetzt' })
})

it('preserves a manual opening when the legacy invoice is analyzed again', async () => {
  const { f, database, analyze } = setup()
  const invoice = await analyze(letters.rechnung, { legacy: true })
  const { id } = f.getPayment(invoice)!
  expect(openLegacyPayments(database, [id], actionTime)).toEqual({
    superseded: [],
  })

  expect(requestReanalysis(f.db, invoice)).toBe(true)
  f.fake.replies.push(message(letters.rechnung.expected))
  await f.worker.runOnce()

  expect(f.fake.calls).toHaveLength(2)
  expect(f.getDocument(invoice)).toMatchObject({ analysisStatus: 'complete' })
  expect(f.getPayment(invoice)).toMatchObject({
    status: 'offen',
    legacyOpenedAt: '2026-11-21 10:00:00.000',
  })
})

it('recomputes an invoice when moving it into and out of legacy without changing its source', async () => {
  const { f, database, analyze, openList } = setup()
  const invoice = await analyze(letters.rechnung)
  expect(f.getPayment(invoice)).toMatchObject({ status: 'offen' })

  expect(setLegacy(database, invoice, true)).toBe(true)
  expect(f.getPayment(invoice)).toMatchObject({ status: 'altbestand' })
  expect(openList().summary.openCount).toBe(0)
  expect(f.getDocument(invoice)).toMatchObject({ legacy: true, source: 'scan' })

  expect(setLegacy(database, invoice, false)).toBe(true)
  expect(f.getPayment(invoice)).toMatchObject({ status: 'offen' })
  expect(setLegacy(database, 9999, true)).toBe(false)
})

it('clears a manual opening when moving a legacy invoice out and back in', async () => {
  const { f, database, analyze } = setup()
  const invoice = await analyze(letters.rechnung, { legacy: true })
  const { id } = f.getPayment(invoice)!
  expect(openLegacyPayments(database, [id], actionTime)).toEqual({
    superseded: [],
  })

  expect(setLegacy(database, invoice, false)).toBe(true)
  expect(f.getPayment(invoice)).toMatchObject({
    status: 'offen',
    legacyOpenedAt: null,
  })
  expect(setLegacy(database, invoice, true)).toBe(true)
  expect(f.getPayment(invoice)).toMatchObject({ status: 'altbestand' })
})

it('preserves a manual settlement when moving a paid invoice into legacy', async () => {
  const { f, database, analyze } = setup()
  const invoice = await analyze(letters.rechnung)
  const { id } = f.getPayment(invoice)!
  const account = f.db
    .insert(userAccounts)
    .values({ username: 'muster', passwordHash: 'test', displayName: 'Muster' })
    .returning()
    .get()
  expect(
    settlePayments(
      database,
      {
        expected: expectedFor(database.sqlite, [id], actionTime),
        ids: [id],
        status: 'bezahlt',
        paidAt: '2026-10-10',
        note: 'Überwiesen',
      },
      account.id,
      actionTime,
    ),
  ).toEqual({ settledAt: '2026-11-21 10:00:00.000' })

  expect(setLegacy(database, invoice, true)).toBe(true)
  expect(f.getPayment(invoice)).toMatchObject({
    status: 'bezahlt',
    paidAt: '2026-10-10',
    note: 'Überwiesen',
    settledAt: '2026-11-21 10:00:00.000',
  })
})

it('reopens a completed legacy case for a newer regular second reminder', async () => {
  const { f, analyze, caseRows } = setup()
  const invoice = await analyze(letters.rechnung, { legacy: true })
  const reminder = await analyze(letters.mahnung, { legacy: true })
  expect(caseRows()).toMatchObject([{ status: 'erledigt' }])

  const secondReminder = await analyze(letters.mahnung2)

  expect(f.getPayment(invoice)).toMatchObject({ status: 'ersetzt' })
  expect(f.getPayment(reminder)).toMatchObject({ status: 'ersetzt' })
  expect(f.getPayment(secondReminder)).toMatchObject({ status: 'offen' })
  expect(caseRows()).toMatchObject([{ status: 'offen' }])
})

it('creates a contract from a legacy insurance letter', async () => {
  const { f, analyze } = setup()
  await analyze(letters.versicherung, { legacy: true })

  expect(listContracts(f.sqlite)).toMatchObject([
    {
      contractNumber: 'HR-998877',
      category: 'versicherung',
      documentCount: 1,
    },
  ])
})

it('skips analysis for a private legacy letter without calling the provider', async () => {
  const f = analysisFixture()
  const { id } = f.seed(letters.rechnung, { source: 'privat', legacy: true })
  await f.worker.runOnce()

  expect(f.fake.calls).toHaveLength(0)
  expect(f.getDocument(id)).toMatchObject({ analysisStatus: 'skipped' })
})

it('keeps a manually opened invoice open when a newer legacy reminder is scanned', async () => {
  const { f, database, analyze, openList } = setup()
  const invoice = await analyze(letters.rechnung, { legacy: true })
  const { id } = f.getPayment(invoice)!
  expect(openLegacyPayments(database, [id], actionTime)).toEqual({
    superseded: [],
  })

  const reminder = await analyze(letters.mahnung, { legacy: true })

  expect(f.getPayment(invoice)).toMatchObject({ status: 'offen' })
  expect(f.getPayment(reminder)).toMatchObject({ status: 'altbestand' })
  expect(openList().items).toMatchObject([
    { documentId: invoice, status: 'offen' },
  ])
})

it('never lets an undated legacy letter hide a current claim', async () => {
  const { f, analyze, openList, caseRows } = setup()
  const reminder = await analyze(letters.mahnung)
  // Read without a letter date: the scan day (2026-11-21) stands in for it.
  const invoice = await analyze(
    letters.rechnung,
    { legacy: true },
    { ...letters.rechnung.expected, letter_date: null },
  )

  expect(f.getDocument(invoice)?.caseId).toBe(f.getDocument(reminder)?.caseId)
  expect(f.getPayment(reminder)).toMatchObject({ status: 'offen' })
  expect(f.getPayment(invoice)).toMatchObject({ status: 'altbestand' })
  expect(caseRows()).toMatchObject([{ status: 'offen' }])
  expect(openList().items).toMatchObject([
    { documentId: reminder, amountCents: 12845 },
  ])
})

it('never takes an undated legacy letter for a copy of a new letter from its scan day', async () => {
  const { f, analyze, openList } = setup()
  // Scanned on 2026-11-21 without a readable date: the scan day stands in.
  const old = await analyze(
    letters.bescheid,
    { legacy: true },
    { ...letters.bescheid.expected, letter_date: null },
  )
  const current = await analyze(
    letters.bescheid,
    {},
    { ...letters.bescheid.expected, letter_date: '2026-11-21' },
  )

  expect(f.getDocument(current)?.caseId).toBe(f.getDocument(old)?.caseId)
  expect(f.getPayment(current)).toMatchObject({ status: 'offen' })
  expect(openList().items).toMatchObject([
    { documentId: current, amountCents: 25000 },
  ])
})

it('opens the chosen legacy payment rather than its copy of the same day', async () => {
  const { f, database, analyze, openList } = setup()
  const invoice = await analyze(letters.rechnung, { legacy: true })
  const copy = await analyze(letters.rechnung)
  expect(f.getPayment(copy)).toMatchObject({ status: 'ersetzt' })

  expect(
    openLegacyPayments(database, [f.getPayment(invoice)!.id], actionTime),
  ).toEqual({ superseded: [] })
  expect(f.getPayment(invoice)).toMatchObject({ status: 'offen' })
  expect(f.getPayment(copy)).toMatchObject({ status: 'ersetzt' })
  expect(openList().items).toMatchObject([{ documentId: invoice }])
})

it('reports an undone settlement as not open when the letter went into legacy meanwhile', async () => {
  const { f, database, analyze, openList } = setup()
  const invoice = await analyze(letters.rechnung)
  const { id } = f.getPayment(invoice)!
  const account = f.db
    .insert(userAccounts)
    .values({ username: 'muster', passwordHash: 'test', displayName: 'Muster' })
    .returning()
    .get()
  expect(
    settlePayments(
      database,
      {
        expected: expectedFor(database.sqlite, [id], actionTime),
        ids: [id],
        status: 'bezahlt',
        paidAt: null,
        note: null,
      },
      account.id,
      actionTime,
    ),
  ).toEqual({ settledAt: '2026-11-21 10:00:00.000' })
  expect(setLegacy(database, invoice, true)).toBe(true)

  expect(reopenPayments(database, [id], '2026-11-21 10:00:00.000')).toEqual({
    superseded: [id],
  })
  expect(f.getPayment(invoice)).toMatchObject({ status: 'altbestand' })
  expect(openList().items).toEqual([])
})

it('opens a new notice with the same amount in a later year', async () => {
  const { f, analyze, openList } = setup()
  const notice2024 = {
    ...letters.bescheid.expected,
    letter_date: '2024-09-20',
    payment: { ...letters.bescheid.expected.payment!, due_date: '2024-10-23' },
  }
  const old = await analyze(letters.bescheid, { legacy: true }, notice2024)
  const current = await analyze(letters.bescheid)

  // Same file number, but a new claim: a case of its own since #75 (one
  // claim per case), so the old notice keeps its state.
  expect(f.getDocument(current)?.caseId).not.toBe(f.getDocument(old)?.caseId)
  expect(f.getPayment(current)).toMatchObject({ status: 'offen' })
  expect(f.getPayment(old)).toMatchObject({ status: 'altbestand' })
  expect(openList().items).toMatchObject([
    { documentId: current, amountCents: 25000 },
  ])
})

it('never lets a legacy letter whose date was removed by hand hide a current claim', async () => {
  const { f, database, analyze, openList } = setup()
  const invoice = await analyze(letters.rechnung, { legacy: true })
  const reminder = await analyze(letters.mahnung)
  expect(f.getPayment(reminder)).toMatchObject({ status: 'offen' })

  expect(updateDocument(database, invoice, { letterDate: null })).toBe('ok')

  expect(f.getDocument(invoice)).toMatchObject({ letterDate: null })
  expect(f.getPayment(reminder)).toMatchObject({ status: 'offen' })
  expect(openList().items).toMatchObject([
    { documentId: reminder, amountCents: 12845 },
  ])
})
