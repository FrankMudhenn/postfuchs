import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type {
  DocumentDetail,
  SenderDetail,
  SenderList,
} from '@postfuchs/shared'
import { asc, eq } from 'drizzle-orm'
import { describe, expect, it, onTestFinished } from 'vitest'
import type { Extraction } from '../src/analysis/extraction-schema.js'
import { buildApp } from '../src/app.js'
import { Secret } from '../src/config.js'
import { analysisRuns, cases, senders } from '../src/db/schema.js'
import { analysisFixture, dummyKey } from './analysis-fixture.js'
import { apiClient, shownAiSettings } from './api-client.js'
import { message } from './fake-anthropic.js'
import { letters } from './letters/letters.js'

type Fixture = ReturnType<typeof analysisFixture>
type LetterReply = Partial<Extraction> & { sender_name: string }

function reply(extraction: LetterReply) {
  return message({ ...letters.info.expected, ...extraction })
}

async function analyze(
  f: Fixture,
  extraction: LetterReply,
  lines = [extraction.sender_name, 'Erfundener Testbrief'],
) {
  const { id } = f.seed({ lines })
  f.fake.replies.push(reply(extraction))
  await f.worker.runOnce()
  const document = f.getDocument(id)!
  expect(document).toMatchObject({
    analysisStatus: 'complete',
    senderId: expect.any(Number),
  })
  return { ...document, senderId: document.senderId! }
}

async function directory(f: Fixture) {
  const app = buildApp(
    { ...f.config, anthropicApiKey: new Secret(dummyKey) },
    { enabled: false },
    { analysis: { fetch: f.fake.fetch, start: false } },
  )
  onTestFinished(() => app.close())
  const client = apiClient(app)
  await client.signUp('absender-analyse.test', 'synthetic-senders-password-1')

  async function sender(id: number) {
    const response = await client.send('GET', `/api/senders/${id}`)
    expect(response.statusCode).toBe(200)
    return response.json<SenderDetail>()
  }
  async function list() {
    const response = await client.send('GET', '/api/senders')
    expect(response.statusCode).toBe(200)
    return response.json<SenderList>()
  }
  async function document(id: number) {
    const response = await client.send('GET', `/api/documents/${id}`)
    expect(response.statusCode).toBe(200)
    return response.json<DocumentDetail>()
  }

  return { app, send: client.send, sender, list, document }
}

function senderRows(f: Fixture) {
  return f.db.select({ id: senders.id, name: senders.name }).from(senders).all()
}

function payment(amount: string): NonNullable<Extraction['payment']> {
  return {
    amount,
    principal_amount: null,
    currency: 'EUR',
    recipient: null,
    iban: null,
    reference: null,
    due_date: null,
    dunning_level: 0,
  }
}

const invoice = {
  sender_name: 'Muster Telekom GmbH',
  document_type: 'rechnung',
  letter_date: '2026-01-10',
  invoice_number: 'RE-4711',
  payment: payment('89.90'),
} satisfies LetterReply

const reminder = {
  sender_name: 'Inkasso Muster GmbH',
  sender_kind: 'inkasso_anwalt',
  creditor_name: 'Muster Telekom',
  document_type: 'mahnung',
  letter_date: '2026-02-10',
  invoice_number: 'RE-4711',
  payment: {
    ...payment('120.40'),
    principal_amount: '89.90',
    dunning_level: 3,
  },
} satisfies LetterReply

it('uses one sender for spelling variants and keeps the spelling read from each letter', async () => {
  const f = analysisFixture()
  const first = await analyze(f, { sender_name: 'Stadtwerke Musterstadt GmbH' })
  const second = await analyze(f, { sender_name: 'STADTWERKE MUSTERSTADT' })

  expect(senderRows(f)).toEqual([
    { id: first.senderId, name: 'Stadtwerke Musterstadt GmbH' },
  ])
  expect(f.getDocument(first.id)).toMatchObject({
    senderId: first.senderId,
    senderNameRead: 'Stadtwerke Musterstadt GmbH',
  })
  expect(f.getDocument(second.id)).toMatchObject({
    senderId: first.senderId,
    senderNameRead: 'STADTWERKE MUSTERSTADT',
  })
})

it('keeps a merged spelling with the surviving sender after reanalysis', async () => {
  const f = analysisFixture()
  const api = await directory(f)
  const first = await analyze(f, { sender_name: 'Stadtwerke Musterstadt GmbH' })
  const secondReply = { sender_name: 'SWM Versorgung GmbH' }
  const second = await analyze(f, secondReply)
  expect(second.senderId).not.toBe(first.senderId)

  const merge = await api.send('POST', `/api/senders/${first.senderId}/merge`, {
    sourceId: second.senderId,
  })
  expect(merge.statusCode).toBe(200)
  expect(f.getDocument(second.id)?.senderId).toBe(first.senderId)
  expect(senderRows(f)).toHaveLength(1)

  f.fake.replies.push(reply(secondReply))
  const queued = await api.send(
    'POST',
    `/api/documents/${second.id}/reanalyze`,
    {
      settings: await shownAiSettings(api.send),
      revision: f.shown(second.id),
    },
  )
  expect(queued.statusCode).toBe(200)
  expect(queued.json<DocumentDetail>().analysisStatus).toBe('pending')
  await api.app.analysisWorker.runOnce()

  expect(
    f.db
      .select({ outcome: analysisRuns.outcome })
      .from(analysisRuns)
      .where(eq(analysisRuns.documentId, second.id))
      .orderBy(asc(analysisRuns.id))
      .all(),
  ).toEqual([{ outcome: 'complete' }, { outcome: 'complete' }])
  expect(f.getDocument(second.id)).toMatchObject({
    senderId: first.senderId,
    senderNameRead: 'SWM Versorgung GmbH',
  })
  expect(senderRows(f)).toEqual([
    { id: first.senderId, name: 'Stadtwerke Musterstadt GmbH' },
  ])
})

it('keeps a renamed sender when another letter uses its old name', async () => {
  const f = analysisFixture()
  const api = await directory(f)
  const first = await analyze(f, { sender_name: 'Muster Verlag GmbH' })
  const renamed = await api.send('PATCH', `/api/senders/${first.senderId}`, {
    name: 'Muster Verlagshaus',
  })
  expect(renamed.statusCode).toBe(200)

  const second = await analyze(f, { sender_name: 'Muster Verlag' })

  expect(second.senderId).toBe(first.senderId)
  expect(senderRows(f)).toEqual([
    { id: first.senderId, name: 'Muster Verlagshaus' },
  ])
})

it('joins a debt collector letter to the earlier invoice and shows it for the creditor', async () => {
  const f = analysisFixture()
  const api = await directory(f)
  const bill = await analyze(f, invoice)
  const collection = await analyze(f, reminder)

  expect(bill.caseId).toEqual(expect.any(Number))
  expect(collection).toMatchObject({
    caseId: bill.caseId,
    creditorId: bill.senderId,
  })
  expect((await api.document(collection.id)).onBehalf).toEqual({
    creditor: { id: bill.senderId, name: 'Muster Telekom GmbH' },
    creditorCaseFound: true,
  })
  expect((await api.sender(bill.senderId)).onBehalfLetters).toEqual([
    {
      id: collection.id,
      letterDate: '2026-02-10',
      sender: { id: collection.senderId, name: 'Inkasso Muster GmbH' },
      caseId: bill.caseId,
      letterState: { kind: 'payment_open', paymentId: 2, deferredUntil: null },
    },
  ])
})

it('joins an earlier invoice to the debt collection case when scanned later', async () => {
  const f = analysisFixture()
  const collection = await analyze(f, reminder)
  const bill = await analyze(f, invoice)

  expect(collection.caseId).toEqual(expect.any(Number))
  expect(bill.caseId).toBe(collection.caseId)
})

it('shows a newly discovered creditor without a matching case in the directory', async () => {
  const f = analysisFixture()
  const api = await directory(f)
  const collection = await analyze(f, {
    ...reminder,
    creditor_name: 'Muster Fitness GmbH',
  })

  expect(collection.creditorId).toEqual(expect.any(Number))
  expect(collection.creditorId).not.toBe(collection.senderId)
  expect((await api.document(collection.id)).onBehalf).toEqual({
    creditor: { id: collection.creditorId, name: 'Muster Fitness GmbH' },
    creditorCaseFound: false,
  })
  expect((await api.list()).items).toContainEqual(
    expect.objectContaining({
      id: collection.creditorId,
      name: 'Muster Fitness GmbH',
      documentCount: 0,
    }),
  )
})

it('shows the missing creditor hint only for the debt collector letter', async () => {
  const f = analysisFixture()
  const api = await directory(f)
  const collection = await analyze(f, { ...reminder, creditor_name: '' })
  const ordinary = await analyze(f, {
    sender_name: 'Muster Verlag GmbH',
    sender_kind: 'firma',
  })

  expect((await api.document(collection.id)).onBehalf).toEqual({
    creditor: null,
    creditorCaseFound: false,
  })
  expect((await api.document(ordinary.id)).onBehalf).toBeNull()
})

it('uses the newest dated contact details and fills gaps from older letters', async () => {
  const f = analysisFixture()
  const api = await directory(f)
  const recent = await analyze(f, {
    sender_name: 'Muster Verlag GmbH',
    letter_date: '2026-03-01',
    sender_phone: '0123 111',
    sender_address: null,
  })
  await analyze(f, {
    sender_name: 'Muster Verlag GmbH',
    letter_date: '2025-01-01',
    sender_phone: '0999 222',
    sender_address: 'Musterweg 1, 12345 Musterstadt',
  })

  expect(await api.sender(recent.senderId)).toMatchObject({
    phone: '0123 111',
    address: 'Musterweg 1, 12345 Musterstadt',
  })
})

it('protects the email and kind entered by hand from newer letters', async () => {
  const f = analysisFixture()
  const api = await directory(f)
  const initial = await analyze(f, {
    sender_name: 'Muster Verlag GmbH',
    letter_date: '2026-01-01',
    sender_kind: 'firma',
  })
  const path = `/api/senders/${initial.senderId}`
  const email = await api.send('PATCH', path, { email: 'post@muster.example' })
  expect(email.statusCode).toBe(200)
  await analyze(f, {
    sender_name: 'Muster Verlag GmbH',
    letter_date: '2026-02-01',
    sender_email: 'info@muster.example',
  })
  const afterEmail = await api.sender(initial.senderId)
  expect(afterEmail.email).toBe('post@muster.example')
  expect(afterEmail.userFields).toContain('email')

  const kind = await api.send('PATCH', path, { kind: 'bank' })
  expect(kind.statusCode).toBe(200)
  await analyze(f, {
    sender_name: 'Muster Verlag GmbH',
    letter_date: '2026-03-01',
    sender_kind: 'firma',
  })
  const afterKind = await api.sender(initial.senderId)
  expect(afterKind.kind).toBe('bank')
  expect(afterKind.userFields).toContain('kind')
})

it('keeps a known sender kind when a newer letter is classified as miscellaneous', async () => {
  const f = analysisFixture()
  const api = await directory(f)
  const known = await analyze(f, {
    sender_name: 'Muster Vorsorge GmbH',
    letter_date: '2026-01-01',
    sender_kind: 'versicherung',
  })
  const newer = await analyze(f, {
    sender_name: 'Muster Vorsorge GmbH',
    letter_date: '2026-02-01',
    sender_kind: 'sonstiges',
  })

  expect(newer.senderId).toBe(known.senderId)
  expect((await api.sender(known.senderId)).kind).toBe('versicherung')
})

it('keeps sender directory data out of the provider request', async () => {
  const f = analysisFixture()
  const api = await directory(f)
  const utilities = await analyze(f, {
    sender_name: 'Stadtwerke Musterstadt GmbH',
  })
  const telecom = await analyze(f, { sender_name: 'Muster Telekom GmbH' })
  for (const id of [utilities.senderId, telecom.senderId]) {
    const patched = await api.send('PATCH', `/api/senders/${id}`, {
      address: 'Musterweg 1, 12345 Musterstadt',
      notes: 'Erfundene interne Notiz zur Absenderkartei',
    })
    expect(patched.statusCode).toBe(200)
    expect(patched.json<SenderDetail>()).toMatchObject({
      address: 'Musterweg 1, 12345 Musterstadt',
      notes: 'Erfundene interne Notiz zur Absenderkartei',
    })
  }

  const lines = ['Muster Verlag GmbH', 'Erfundener Briefinhalt zum Datenschutz']
  const letter = await analyze(f, { sender_name: 'Muster Verlag GmbH' }, lines)
  const ocrPdf = readFileSync(join(f.config.archiveDir, letter.ocrPath!))

  expect(f.fake.calls).toHaveLength(3)
  const body = f.fake.calls[2]!.body
  expect(body).toMatchObject({
    messages: [
      {
        role: 'user',
        content: expect.arrayContaining([
          {
            type: 'document',
            source: {
              type: 'base64',
              media_type: 'application/pdf',
              data: ocrPdf.toString('base64'),
            },
          },
        ]),
      },
    ],
  })
  const json = JSON.stringify(body)
  expect(json).not.toContain('Stadtwerke Musterstadt')
  expect(json).not.toContain('Muster Telekom')
  expect(json).not.toContain('Musterweg')
  expect(json).not.toContain('Erfundene interne Notiz zur Absenderkartei')
  expect(json).not.toContain('Erfundener Briefinhalt zum Datenschutz')
})

describe('merge suggestions', () => {
  it('suggests a shared payment IBAN and dismisses the suggestion for both senders', async () => {
    const f = analysisFixture()
    const api = await directory(f)
    const a = await analyze(f, {
      sender_name: 'Muster Papierhandel GmbH',
      document_type: 'rechnung',
      payment: { ...payment('10.00'), iban: 'DE12500105170648489890' },
    })
    const b = await analyze(f, {
      sender_name: 'Beispiel Buchladen GmbH',
      document_type: 'rechnung',
      payment: { ...payment('15.00'), iban: 'DE12500105170648489890' },
    })

    expect((await api.sender(a.senderId)).suggestions).toEqual([
      {
        other: { id: b.senderId, name: 'Beispiel Buchladen GmbH' },
        reasons: ['iban'],
      },
    ])
    expect((await api.sender(b.senderId)).suggestions).toEqual([
      {
        other: { id: a.senderId, name: 'Muster Papierhandel GmbH' },
        reasons: ['iban'],
      },
    ])
    const before = await api.list()
    expect(before.suggestionCount).toBe(1)
    expect(before.items.map((item) => item.suggestionCount)).toEqual([1, 1])

    const dismissal = await api.send(
      'POST',
      `/api/senders/${a.senderId}/suggestions/${b.senderId}/dismiss`,
    )
    expect(dismissal.statusCode).toBe(200)
    expect((await api.sender(a.senderId)).suggestions).toEqual([])
    expect((await api.sender(b.senderId)).suggestions).toEqual([])
    const after = await api.list()
    expect(after.suggestionCount).toBe(0)
    expect(after.items.map((item) => item.suggestionCount)).toEqual([0, 0])
  })

  it('suggests a name that continues a distinctive sender name', async () => {
    const f = analysisFixture()
    const api = await directory(f)
    const a = await analyze(f, { sender_name: 'Stadtwerke Musterstadt' })
    const b = await analyze(f, {
      sender_name: 'Stadtwerke Musterstadt Netz GmbH',
    })

    expect((await api.sender(a.senderId)).suggestions).toEqual([
      {
        other: { id: b.senderId, name: 'Stadtwerke Musterstadt Netz GmbH' },
        reasons: ['name'],
      },
    ])
  })

  it('ignores a short one-word name prefix', async () => {
    const f = analysisFixture()
    const api = await directory(f)
    const a = await analyze(f, { sender_name: 'AOK' })
    const b = await analyze(f, { sender_name: 'AOK Bayern' })

    expect(a.senderId).not.toBe(b.senderId)
    expect((await api.sender(a.senderId)).suggestions).toEqual([])
    expect((await api.sender(b.senderId)).suggestions).toEqual([])
    expect((await api.list()).suggestionCount).toBe(0)
  })

  it('suggests a shared distinctive customer number', async () => {
    const f = analysisFixture()
    const api = await directory(f)
    const a = await analyze(f, {
      sender_name: 'Muster Papierhandel GmbH',
      customer_number: 'KD-123456',
    })
    const b = await analyze(f, {
      sender_name: 'Beispiel Buchladen GmbH',
      customer_number: 'KD-123456',
    })

    expect((await api.sender(a.senderId)).suggestions).toEqual([
      {
        other: { id: b.senderId, name: 'Beispiel Buchladen GmbH' },
        reasons: ['reference'],
      },
    ])
  })

  it('ignores a shared short customer number', async () => {
    const f = analysisFixture()
    const api = await directory(f)
    const a = await analyze(f, {
      sender_name: 'Muster Papierhandel GmbH',
      customer_number: '4711',
    })
    const b = await analyze(f, {
      sender_name: 'Beispiel Buchladen GmbH',
      customer_number: '4711',
    })

    expect((await api.sender(a.senderId)).suggestions).toEqual([])
    expect((await api.sender(b.senderId)).suggestions).toEqual([])
    expect((await api.list()).suggestionCount).toBe(0)
  })
})

it('assigns a known sender by ID and rejects invalid sender updates atomically', async () => {
  const f = analysisFixture()
  const api = await directory(f)
  const toEdit = await analyze(f, { sender_name: 'Muster Verlag GmbH' })
  const target = await analyze(f, { sender_name: 'Beispiel Buchladen GmbH' })
  const path = `/api/documents/${toEdit.id}`
  const updated = await api.send('PATCH', path, { senderId: target.senderId })
  expect(updated.statusCode).toBe(200)
  expect(updated.json<DocumentDetail>()).toMatchObject({
    sender: { id: target.senderId, name: 'Beispiel Buchladen GmbH' },
    userFields: ['sender'],
  })
  const saved = f.getDocument(toEdit.id)
  expect(saved).toMatchObject({
    senderId: target.senderId,
    userFields: ['sender'],
  })

  const unknown = await api.send('PATCH', path, { senderId: 999999 })
  expect(unknown.statusCode).toBe(400)
  expect(f.getDocument(toEdit.id)).toEqual(saved)

  const conflicting = await api.send('PATCH', path, {
    senderId: toEdit.senderId,
    senderName: 'Neuer Musterabsender GmbH',
  })
  expect(conflicting.statusCode).toBe(400)
  expect(f.getDocument(toEdit.id)).toEqual(saved)
})

it('replaces a kind read as miscellaneous by an older letter with a concrete kind', async () => {
  const f = analysisFixture()
  const api = await directory(f)
  const newer = await analyze(f, {
    sender_name: 'Muster Vorsorge GmbH',
    letter_date: '2026-02-01',
    sender_kind: 'sonstiges',
  })
  await analyze(f, {
    sender_name: 'Muster Vorsorge GmbH',
    letter_date: '2026-01-01',
    sender_kind: 'versicherung',
  })
  expect((await api.sender(newer.senderId)).kind).toBe('versicherung')
})

it('keeps claims of two creditors apart when one collector uses the same invoice number', async () => {
  const f = analysisFixture()
  const first = await analyze(f, reminder)
  const second = await analyze(f, {
    ...reminder,
    creditor_name: 'Muster Fitness GmbH',
    letter_date: '2026-03-01',
    payment: {
      ...payment('55.00'),
      principal_amount: '40.00',
      dunning_level: 3,
    },
  })
  expect(first.caseId).toEqual(expect.any(Number))
  expect(second.caseId).toEqual(expect.any(Number))
  expect(second.caseId).not.toBe(first.caseId)
})

it('joins a second collector letter for the same creditor to the claim of the first', async () => {
  const f = analysisFixture()
  const first = await analyze(f, reminder)
  const other = await analyze(f, {
    ...reminder,
    sender_name: 'Anwaltskanzlei Muster',
    letter_date: '2026-03-01',
  })
  expect(first.caseId).toEqual(expect.any(Number))
  expect(other.caseId).toBe(first.caseId)
})

describe('lawyers, collectors and uncertain creditors', () => {
  it('keeps a claim of a lawyer apart from a case the lawyer runs for another creditor', async () => {
    const f = analysisFixture()
    // The law firm writes for Muster Telekom: its case has the firm as sender.
    const forTelekom = await analyze(f, {
      ...reminder,
      sender_name: 'Kanzlei Muster',
    })
    // Another collector writes about the firm's own claim, same number.
    const ownClaim = await analyze(f, {
      ...reminder,
      sender_name: 'Inkasso Beispiel GmbH',
      creditor_name: 'Kanzlei Muster',
      letter_date: '2026-03-01',
      payment: { ...payment('300.00'), dunning_level: 3 },
    })
    expect(forTelekom.caseId).toEqual(expect.any(Number))
    expect(ownClaim.caseId).toEqual(expect.any(Number))
    expect(ownClaim.caseId).not.toBe(forTelekom.caseId)
  })

  it('joins no claim on a creditor read uncertainly and shows the hint', async () => {
    const f = analysisFixture()
    const api = await directory(f)
    const bill = await analyze(f, invoice)
    const collection = await analyze(f, {
      ...reminder,
      tasks: [],
      uncertain_fields: ['creditor_name'],
    })
    expect(bill.caseId).toEqual(expect.any(Number))
    expect(collection.caseId).not.toBe(bill.caseId)
    expect(collection.creditorId).toBeNull()
    expect((await api.document(collection.id)).onBehalf).toEqual({
      creditor: null,
      creditorCaseFound: false,
    })
  })

  it('counts a letter of another collector for the same creditor as the creditor’s case', async () => {
    const f = analysisFixture()
    const api = await directory(f)
    await analyze(f, reminder)
    const other = await analyze(f, {
      ...reminder,
      sender_name: 'Anwaltskanzlei Muster',
      letter_date: '2026-03-01',
    })
    expect((await api.document(other.id)).onBehalf).toEqual({
      creditor: { id: other.creditorId, name: 'Muster Telekom' },
      creditorCaseFound: true,
    })
  })

  it('drops the creditor when the user picks it as the letter’s own sender', async () => {
    const f = analysisFixture()
    const api = await directory(f)
    const bill = await analyze(f, invoice)
    const collection = await analyze(f, reminder)
    const response = await api.send(
      'PATCH',
      `/api/documents/${collection.id}`,
      {
        senderId: bill.senderId,
      },
    )
    expect(response.statusCode).toBe(200)
    expect(f.getDocument(collection.id)!.creditorId).toBeNull()
    expect((await api.sender(bill.senderId)).onBehalfLetters).toEqual([])
  })
})

describe('creditor named by a collector letter', () => {
  it('gives a case opened by a collector letter to the creditor it names', async () => {
    const f = analysisFixture()
    const api = await directory(f)
    const collection = await analyze(f, reminder)
    const creditorId = collection.creditorId!
    expect(creditorId).toEqual(expect.any(Number))
    expect((await api.document(collection.id)).case).toEqual(
      expect.objectContaining({ id: collection.caseId }),
    )
    const creditor = await api.sender(creditorId)
    expect(creditor.name).toBe('Muster Telekom')
    expect(creditor.cases.map(({ id }) => id)).toEqual([collection.caseId])
    expect(
      f.db
        .select({ senderId: cases.senderId })
        .from(cases)
        .where(eq(cases.id, collection.caseId!))
        .get(),
    ).toEqual({ senderId: creditorId })
  })
})

describe('creditor only from a collector or lawyer letter', () => {
  it('takes no creditor from a letter that is not by a collector or lawyer', async () => {
    const f = analysisFixture()
    const bill = await analyze(f, invoice)
    const ordinary = await analyze(f, {
      ...reminder,
      sender_name: 'Muster Versand GmbH',
      sender_kind: 'firma',
    })
    expect(bill.caseId).toEqual(expect.any(Number))
    expect(ordinary.creditorId).toBeNull()
    expect(ordinary.caseId).not.toBe(bill.caseId)
  })
})

it('does not assign a creditor to an ordinary company letter after a sender split', async () => {
  const f = analysisFixture()
  const api = await directory(f)
  const spelling = 'Muster Eisvogel GmbH'
  const ordinary = await analyze(f, {
    sender_name: 'Muster Otter GmbH',
    sender_kind: 'firma',
    creditor_name: spelling,
  })
  const keep = await analyze(f, {
    sender_name: 'Muster Luchs GmbH',
    sender_kind: 'firma',
  })
  const source = await analyze(f, {
    sender_name: spelling,
    sender_kind: 'firma',
  })
  expect(ordinary).toMatchObject({
    creditorId: null,
    creditorNameRead: 'Muster Eisvogel GmbH',
    uncertainFields: expect.not.arrayContaining(['creditor_name']),
  })
  expect((await api.document(ordinary.id)).onBehalf).toBeNull()
  const merged = await api.send('POST', `/api/senders/${keep.senderId}/merge`, {
    sourceId: source.senderId,
  })
  expect(merged.statusCode, merged.body).toBe(200)
  const split = await api.send('POST', `/api/senders/${keep.senderId}/split`, {
    spelling,
  })
  expect(split.statusCode, split.body).toBe(201)
  expect((await api.document(source.id)).sender).toMatchObject({
    name: 'Muster Eisvogel GmbH',
  })
  expect
    .soft(f.getDocument(ordinary.id), 'stored creditor')
    .toMatchObject({ creditorId: null })
  expect((await api.document(ordinary.id)).onBehalf).toBeNull()
})

it('assigns the creditor read while the collector and creditor shared a sender', async () => {
  const f = analysisFixture()
  const api = await directory(f)
  const creditor = await analyze(f, { sender_name: 'Muster Eisvogel GmbH' })
  const collector = await analyze(f, {
    sender_name: 'Muster Luchs Inkasso',
    sender_kind: 'inkasso_anwalt',
  })
  const path = `/api/senders/${collector.senderId}`
  const merge = await api.send('POST', `${path}/merge`, {
    sourceId: creditor.senderId,
  })
  expect(merge.statusCode).toBe(200)

  const letter = await analyze(f, {
    sender_name: 'Muster Luchs Inkasso',
    sender_kind: 'inkasso_anwalt',
    creditor_name: 'Muster Eisvogel GmbH',
  })
  expect(letter.creditorId).toBeNull()
  const split = await api.send('POST', `${path}/split`, {
    spelling: 'Muster Eisvogel GmbH',
  })
  expect(split.statusCode).toBe(201)
  expect((await api.document(letter.id)).onBehalf).toMatchObject({
    creditor: { name: 'Muster Eisvogel GmbH' },
  })
})
