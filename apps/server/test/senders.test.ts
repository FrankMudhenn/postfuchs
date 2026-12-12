import type {
  ContractSummary,
  DocumentListResponse,
  PaymentDetail,
  SenderDetail,
  SenderList,
} from '@postfuchs/shared'
import { describe, expect, it } from 'vitest'
import type { Extraction } from '../src/analysis/extraction-schema.js'
import { letters } from './letters/letters.js'
import { analysisTasksApp } from './tasks-fixture.js'
import { apiClient } from './api-client.js'
import { startTestApp } from './app-fixture.js'
import { startTrashApp } from './trash-fixture.js'

// Invented accounts with valid check digits.
const ibanA = 'DE89370400440532013000'
const ibanB = 'DE02120300000000202051'
const ibanC = 'DE12500105170648489890'

type LetterSeed = {
  sender: number | null
  letterDate: string
  caseId?: number
  iban?: string | null
  amountCents?: number
  status?: string
  paidAt?: string | null
  senderNameRead?: string | null
  userFields?: string[]
  customerNumber?: string | null
  creditorId?: number | null
  summary?: string
}

async function start() {
  const { app, sqlite } = await startTestApp(
    () => new Date('2026-11-22T11:00:00.000Z'),
  )
  sqlite.pragma('foreign_keys = ON')
  const { send, signUp } = apiClient(app)
  await signUp('absender.test', 'synthetic-account-password-1', {
    setupOnly: true,
  })

  function sender(name: string, normalizedName: string) {
    return Number(
      sqlite
        .prepare('INSERT INTO sender (name, normalized_name) VALUES (?, ?)')
        .run(name, normalizedName).lastInsertRowid,
    )
  }
  let counter = 0
  /** One letter with one payment, in a case of its own unless one is given. */
  function letter(seed: LetterSeed) {
    counter += 1
    const caseId =
      seed.caseId ??
      Number(
        sqlite
          .prepare(`INSERT INTO "case" (title, sender_id) VALUES (?, ?)`)
          .run(`Vorgang ${counter}`, seed.sender).lastInsertRowid,
      )
    const documentId = Number(
      sqlite
        .prepare(
          `INSERT INTO document (sha256, source, original_file_name,
             original_path, letter_date, doc_type, sender_id, case_id, summary,
             customer_number, sender_name_read, creditor_id, user_fields,
             ocr_status, analysis_status)
           VALUES (?, 'scan', 'brief.pdf', ?, ?, 'rechnung', ?, ?, ?, ?, ?, ?, ?,
             'complete', 'complete')`,
        )
        .run(
          `sha-${counter}`,
          `2026/11/sha-${counter}/original.pdf`,
          seed.letterDate,
          seed.sender,
          caseId,
          seed.summary ?? `Rechnung ${counter}`,
          seed.customerNumber ?? null,
          seed.senderNameRead ?? null,
          seed.creditorId ?? null,
          JSON.stringify(seed.userFields ?? []),
        ).lastInsertRowid,
    )
    const paymentId = Number(
      sqlite
        .prepare(
          `INSERT INTO payment (case_id, document_id, amount_cents, status,
             recipient, iban, paid_at, settled_at)
           VALUES (?, ?, ?, ?, 'Empfänger', ?, ?, ?)`,
        )
        .run(
          caseId,
          documentId,
          seed.amountCents ?? 1000,
          seed.status ?? 'offen',
          seed.iban === undefined ? ibanA : seed.iban,
          seed.paidAt ?? null,
          (seed.status ?? 'offen') === 'offen'
            ? null
            : '2026-11-20 10:00:00.000',
        ).lastInsertRowid,
    )
    return { caseId, documentId, paymentId }
  }
  async function warning(paymentId: number) {
    const response = await send('GET', `/api/payments/${paymentId}`)
    expect(response.statusCode).toBe(200)
    return response.json<{ ibanWarning: unknown }>().ibanWarning
  }
  async function listedWarnings() {
    const response = await send('GET', '/api/payments')
    expect(response.statusCode).toBe(200)
    return Object.fromEntries(
      response
        .json<{ items: { id: number; ibanWarning: unknown }[] }>()
        .items.map((item) => [item.id, item.ibanWarning]),
    )
  }
  return { app, sqlite, send, sender, letter, warning, listedWarnings }
}

describe('warning about a changed bank account', () => {
  it('warns for an unknown account of a known sender, not for the known one', async () => {
    const { sender, letter, warning, listedWarnings } = await start()
    const stadtwerke = sender('Stadtwerke Muster', 'stadtwerke muster')
    letter({ sender: stadtwerke, letterDate: '2026-01-10', iban: ibanA })
    const known = letter({
      sender: stadtwerke,
      letterDate: '2026-05-10',
      iban: ibanA,
    })
    const changed = letter({
      sender: stadtwerke,
      letterDate: '2026-09-10',
      iban: ibanB,
    })

    expect(await warning(known.paymentId)).toBeNull()
    expect(await warning(changed.paymentId)).toEqual({
      senderId: stadtwerke,
      trustedIbans: [ibanA],
      enteredByHand: false,
    })
    const listed = await listedWarnings()
    expect(listed[known.paymentId]).toBeNull()
    expect(listed[changed.paymentId]).toEqual({
      senderId: stadtwerke,
      trustedIbans: [ibanA],
      enteredByHand: false,
    })
  })

  it('trusts no account by itself when the oldest letter did not come in first', async () => {
    const { send, sender, letter, warning } = await start()
    const versicherung = sender('Muster Versicherung', 'muster versicherung')
    // An old pile in any order: the newer letter with another account is
    // scanned first, the older one later.
    const newer = letter({
      sender: versicherung,
      letterDate: '2026-08-01',
      iban: ibanB,
    })
    const older = letter({
      sender: versicherung,
      letterDate: '2025-03-01',
      iban: ibanA,
    })
    expect(await warning(older.paymentId)).toEqual({
      senderId: versicherung,
      trustedIbans: [],
      enteredByHand: false,
    })
    expect(await warning(newer.paymentId)).toEqual({
      senderId: versicherung,
      trustedIbans: [],
      enteredByHand: false,
    })
    // One confirmation settles it for this account.
    await send('POST', `/api/senders/${versicherung}/ibans`, { iban: ibanA })
    expect(await warning(older.paymentId)).toBeNull()
    expect(await warning(newer.paymentId)).toEqual({
      senderId: versicherung,
      trustedIbans: [ibanA],
      enteredByHand: false,
    })
  })

  it('never trusts the account of a forged letter dated back and scanned later', async () => {
    const { send, sender, letter, warning } = await start()
    const stadtwerke = sender('Stadtwerke Muster', 'stadtwerke muster')
    const real = letter({
      sender: stadtwerke,
      letterDate: '2026-02-01',
      iban: ibanA,
    })
    // Scanned after the real letter, but dated before it.
    const forged = letter({
      sender: stadtwerke,
      letterDate: '2025-01-15',
      iban: ibanC,
    })
    expect(await warning(forged.paymentId)).toEqual({
      senderId: stadtwerke,
      trustedIbans: [],
      enteredByHand: false,
    })
    // Even with the real account confirmed, the forged one still warns.
    await send('POST', `/api/senders/${stadtwerke}/ibans`, { iban: ibanA })
    expect(await warning(real.paymentId)).toBeNull()
    expect(await warning(forged.paymentId)).toEqual({
      senderId: stadtwerke,
      trustedIbans: [ibanA],
      enteredByHand: false,
    })
  })

  it('keeps warning for a second letter with the same new account until the user confirms it', async () => {
    const { send, sender, letter, warning } = await start()
    const verein = sender('Musterverein', 'musterverein')
    letter({ sender: verein, letterDate: '2026-01-05', iban: ibanA })
    const first = letter({
      sender: verein,
      letterDate: '2026-06-05',
      iban: ibanB,
    })
    const second = letter({
      sender: verein,
      letterDate: '2026-07-05',
      iban: ibanB,
    })
    expect(await warning(first.paymentId)).toEqual({
      senderId: verein,
      trustedIbans: [ibanA],
      enteredByHand: false,
    })
    expect(await warning(second.paymentId)).toEqual({
      senderId: verein,
      trustedIbans: [ibanA],
      enteredByHand: false,
    })

    const confirmed = await send('POST', `/api/senders/${verein}/ibans`, {
      iban: 'DE02 1203 0000 0000 2020 51',
    })
    expect(confirmed.statusCode).toBe(200)
    expect(await warning(first.paymentId)).toBeNull()
    expect(await warning(second.paymentId)).toBeNull()

    // Taking the confirmation back brings the warning back.
    expect(
      (await send('DELETE', `/api/senders/${verein}/ibans/${ibanB}`))
        .statusCode,
    ).toBe(200)
    expect(await warning(second.paymentId)).toEqual({
      senderId: verein,
      trustedIbans: [ibanA],
      enteredByHand: false,
    })
  })

  it('does not trust an account only because a payment to it was marked as paid', async () => {
    const { sender, letter, warning } = await start()
    const vermieter = sender('Muster Immobilien', 'muster immobilien')
    letter({ sender: vermieter, letterDate: '2026-01-01', iban: ibanA })
    letter({
      sender: vermieter,
      letterDate: '2026-02-01',
      iban: ibanB,
      status: 'bezahlt',
      paidAt: '2026-02-10',
    })
    const open = letter({
      sender: vermieter,
      letterDate: '2026-03-01',
      iban: ibanB,
    })
    expect(await warning(open.paymentId)).toEqual({
      senderId: vermieter,
      trustedIbans: [ibanA],
      enteredByHand: false,
    })
  })

  it('shows no warning on settled payments, on the first letter of a sender, or because of another sender', async () => {
    const { sender, letter, warning } = await start()
    const one = sender('Muster Telekom', 'muster telekom')
    const other = sender('Muster Strom', 'muster strom')
    letter({ sender: one, letterDate: '2026-01-01', iban: ibanA })
    const settled = letter({
      sender: one,
      letterDate: '2026-02-01',
      iban: ibanB,
      status: 'bezahlt',
      paidAt: '2026-02-03',
    })
    // The other sender's only account is B: its first letter never warns.
    const firstOfOther = letter({
      sender: other,
      letterDate: '2026-04-01',
      iban: ibanB,
    })
    expect(await warning(settled.paymentId)).toBeNull()
    expect(await warning(firstOfOther.paymentId)).toBeNull()
  })

  it('refuses an invalid account to confirm', async () => {
    const { send, sender } = await start()
    const id = sender('Muster Bank', 'muster bank')
    const response = await send('POST', `/api/senders/${id}/ibans`, {
      iban: 'DE89370400440532013001',
    })
    expect(response.statusCode).toBe(400)
    expect(response.json().code).toBe('sender-invalid-iban')
  })
})

describe('merging senders', () => {
  it('moves letters, cases, contracts, accounts and hand-made details without losing anything', async () => {
    const { send, sqlite, sender, letter } = await start()
    const keep = sender('Stadtwerke Musterstadt', 'stadtwerke musterstadt')
    const duplicate = sender('SWM Versorgung', 'swm versorgung')
    sqlite
      .prepare(
        `UPDATE sender SET phone = '0123 456', notes = 'Notiz A',
           user_fields = '["notes"]' WHERE id = ?`,
      )
      .run(keep)
    sqlite
      .prepare(
        `UPDATE sender SET phone = '0999', email = 'kontakt@swm.example',
           notes = 'Notiz B', user_fields = '["email","notes"]' WHERE id = ?`,
      )
      .run(duplicate)
    const first = letter({
      sender: keep,
      letterDate: '2026-01-10',
      iban: ibanA,
      senderNameRead: 'Stadtwerke Musterstadt GmbH',
    })
    const second = letter({
      sender: duplicate,
      letterDate: '2026-03-10',
      iban: ibanB,
      senderNameRead: 'SWM Versorgung GmbH',
    })
    const contract = Number(
      sqlite
        .prepare(
          `INSERT INTO contract (kind, provider_id, title) VALUES ('vertrag', ?, 'Strom')`,
        )
        .run(duplicate).lastInsertRowid,
    )
    expect(
      (await send('POST', `/api/senders/${duplicate}/ibans`, { iban: ibanB }))
        .statusCode,
    ).toBe(200)
    expect(
      (
        await send('POST', `/api/senders/${duplicate}/references`, {
          kind: 'customer',
          value: 'KD-778899',
        })
      ).statusCode,
    ).toBe(200)

    const merged = await send('POST', `/api/senders/${keep}/merge`, {
      sourceId: duplicate,
    })
    expect(merged.statusCode).toBe(200)
    const detail = merged.json<{
      name: string
      phone: string
      email: string
      notes: string
      userFields: string[]
      aliases: string[]
      documents: { id: number }[]
      cases: { id: number }[]
      contracts: { id: number }[]
      ibans: { iban: string; confirmed: boolean; trusted: boolean }[]
      references: { kind: string; value: string; origin: string }[]
    }>()
    expect(detail.name).toBe('Stadtwerke Musterstadt')
    expect(detail.aliases).toEqual(['SWM Versorgung'])
    expect(detail.phone).toBe('0123 456')
    expect(detail.email).toBe('kontakt@swm.example')
    expect(detail.notes).toBe('Notiz A\n\nNotiz B')
    expect(detail.userFields).toEqual(['email', 'notes'])
    expect(detail.documents.map(({ id }) => id).sort()).toEqual(
      [first.documentId, second.documentId].sort(),
    )
    expect(detail.cases.map(({ id }) => id).sort()).toEqual(
      [first.caseId, second.caseId].sort(),
    )
    expect(detail.contracts.map(({ id }) => id)).toEqual([contract])
    expect(detail.ibans).toEqual([
      expect.objectContaining({
        iban: ibanA,
        confirmed: false,
        trusted: false,
      }),
      expect.objectContaining({ iban: ibanB, confirmed: true, trusted: true }),
    ])
    expect(detail.references).toContainEqual({
      id: expect.any(Number),
      kind: 'customer',
      value: 'KD-778899',
      origin: 'user',
    })
    expect(
      sqlite
        .prepare('SELECT count(*) FROM sender WHERE id = ?')
        .pluck()
        .get(duplicate),
    ).toBe(0)
    expect((await send('GET', `/api/senders/${duplicate}`)).statusCode).toBe(
      404,
    )
  })

  it('assigns a letter under the merged spelling to the kept sender', async () => {
    const { send, sender, letter } = await start()
    const keep = sender('Muster Krankenkasse', 'muster krankenkasse')
    const duplicate = sender('MKK', 'mkk')
    letter({ sender: duplicate, letterDate: '2026-02-01' })
    await send('POST', `/api/senders/${keep}/merge`, { sourceId: duplicate })

    // A new letter (here corrected by hand) under the old spelling.
    const another = letter({ sender: null, letterDate: '2026-04-01' })
    const corrected = await send(
      'PATCH',
      `/api/documents/${another.documentId}`,
      { senderName: 'MKK' },
    )
    expect(corrected.statusCode).toBe(200)
    expect(corrected.json<{ sender: unknown }>().sender).toEqual({
      id: keep,
      name: 'Muster Krankenkasse',
    })
  })

  it('refuses to merge a sender with itself or with an unknown one', async () => {
    const { send, sender } = await start()
    const id = sender('Muster Amt', 'muster amt')
    expect(
      (await send('POST', `/api/senders/${id}/merge`, { sourceId: id }))
        .statusCode,
    ).toBe(400)
    expect(
      (await send('POST', `/api/senders/${id}/merge`, { sourceId: 999999 }))
        .statusCode,
    ).toBe(400)
  })

  it('remembers the dismissal when sender A becomes part of sender C', async () => {
    const t = await startTrashApp()
    const a = t.senderId('Muster Waldkauz GmbH')
    const b = t.senderId('Muster Igel GmbH')
    const c = t.senderId('Muster Biber GmbH')
    for (const id of [a, b]) {
      const reference = await t.send('POST', `/api/senders/${id}/references`, {
        kind: 'contract',
        value: 'VERTRAG-16014',
      })
      expect(reference.statusCode, reference.body).toBe(200)
    }
    const before = await t.send('GET', `/api/senders/${a}`)
    expect(before.statusCode, before.body).toBe(200)
    expect(before.json<SenderDetail>().suggestions).toMatchObject([
      { other: { id: b }, reasons: ['reference'] },
    ])
    const dismissed = await t.send(
      'POST',
      `/api/senders/${a}/suggestions/${b}/dismiss`,
    )
    expect(dismissed.statusCode, dismissed.body).toBe(200)
    expect(dismissed.json<SenderDetail>().suggestions).toEqual([])

    const merged = await t.send('POST', `/api/senders/${c}/merge`, {
      sourceId: a,
    })
    expect(merged.statusCode, merged.body).toBe(200)
    const after = await t.send('GET', `/api/senders/${c}`)
    expect(after.statusCode, after.body).toBe(200)
    expect(after.json<SenderDetail>().suggestions).toEqual([])
  })

  it('keeps dismissal pairs ordered and skips duplicates and self-pairs', async () => {
    const t = await startTrashApp()
    const first = t.senderId('Muster Albatros GmbH', 'user')
    const source = t.senderId('Muster Elster GmbH', 'user')
    const keep = t.senderId('Muster Reiher GmbH', 'user')
    const last = t.senderId('Muster Sperling GmbH', 'user')
    for (const [left, right] of [
      [first, source],
      [source, keep],
      [source, last],
      [keep, last],
    ]) {
      const response = await t.send(
        'POST',
        `/api/senders/${left}/suggestions/${right}/dismiss`,
      )
      expect(response.statusCode, response.body).toBe(200)
    }
    const merged = await t.send('POST', `/api/senders/${keep}/merge`, {
      sourceId: source,
    })
    expect(merged.statusCode, merged.body).toBe(200)
    expect(
      t.sqlite
        .prepare(
          'SELECT sender_id, other_sender_id FROM sender_suggestion_dismissed ORDER BY sender_id',
        )
        .all(),
    ).toEqual([
      { sender_id: first, other_sender_id: keep },
      { sender_id: keep, other_sender_id: last },
    ])
  })
})

describe('splitting a wrongly merged sender', () => {
  it('moves the letters read under the spelling, keeps letters set by hand', async () => {
    const { send, sqlite, sender, letter } = await start()
    const keep = sender('Muster Energie', 'muster energie')
    const wrong = sender('Muster Entsorgung', 'muster entsorgung')
    const energie = letter({
      sender: keep,
      letterDate: '2026-01-01',
      senderNameRead: 'Muster Energie AG',
    })
    const entsorgung = letter({
      sender: wrong,
      letterDate: '2026-02-01',
      iban: ibanC,
      senderNameRead: 'Muster Entsorgung GmbH',
    })
    const byHand = letter({
      sender: wrong,
      letterDate: '2026-03-01',
      senderNameRead: 'Muster Entsorgung',
      userFields: ['sender'],
    })
    await send('POST', `/api/senders/${wrong}/ibans`, { iban: ibanC })
    await send('POST', `/api/senders/${keep}/merge`, { sourceId: wrong })

    const split = await send('POST', `/api/senders/${keep}/split`, {
      spelling: 'Muster Entsorgung',
    })
    expect(split.statusCode).toBe(201)
    const newId = split.json<{ id: number }>().id

    const senderOf = (id: number) =>
      sqlite
        .prepare('SELECT sender_id FROM document WHERE id = ?')
        .pluck()
        .get(id)
    expect(senderOf(energie.documentId)).toBe(keep)
    expect(senderOf(entsorgung.documentId)).toBe(newId)
    // The user chose this letter's sender by hand: it stays.
    expect(senderOf(byHand.documentId)).toBe(keep)

    const kept = (await send('GET', `/api/senders/${keep}`)).json<{
      aliases: string[]
    }>()
    expect(kept.aliases).toEqual([])
    const separated = (await send('GET', `/api/senders/${newId}`)).json<{
      name: string
      ibans: { iban: string; confirmed: boolean }[]
    }>()
    expect(separated.name).toBe('Muster Entsorgung')
    expect(separated.ibans).toEqual([
      expect.objectContaining({ iban: ibanC, confirmed: true }),
    ])
  })

  it('refuses to split off the sender’s own name', async () => {
    const { send, sender, letter } = await start()
    const id = sender('Muster Bau', 'muster bau')
    letter({
      sender: id,
      letterDate: '2026-01-01',
      senderNameRead: 'Muster Bau GmbH',
    })
    const response = await send('POST', `/api/senders/${id}/split`, {
      spelling: 'MUSTER BAU KG',
    })
    expect(response.statusCode).toBe(400)
    expect(response.json().code).toBe('main-sender-name')
  })
})

describe('renaming a sender', () => {
  it('keeps the old name as a spelling and refuses a name of another sender', async () => {
    const { send, sender } = await start()
    const id = sender('Muster Verlag', 'muster verlag')
    const other = sender('Muster Druck', 'muster druck')
    const renamed = await send('PATCH', `/api/senders/${id}`, {
      name: 'Muster Verlagshaus',
    })
    expect(renamed.statusCode).toBe(200)
    expect(
      renamed.json<{ name: string; aliases: string[]; userFields: string[] }>(),
    ).toMatchObject({
      name: 'Muster Verlagshaus',
      aliases: ['Muster Verlag'],
      userFields: ['name'],
    })
    const conflict = await send('PATCH', `/api/senders/${id}`, {
      name: 'Muster Druck GmbH',
    })
    expect(conflict.statusCode).toBe(409)
    expect(conflict.json<{ senderId: number }>().senderId).toBe(other)
    expect(conflict.json().code).toBe('sender-name-taken')
  })
})

describe('payment history of a sender', () => {
  it('lists three paid and one open payment with the yearly sum of what was paid', async () => {
    const { send, sender, letter } = await start()
    const id = sender('Muster Wasserwerk', 'muster wasserwerk')
    letter({
      sender: id,
      letterDate: '2025-11-01',
      amountCents: 4550,
      status: 'bezahlt',
      paidAt: '2025-11-15',
    })
    letter({
      sender: id,
      letterDate: '2026-02-01',
      amountCents: 12000,
      status: 'bezahlt',
      paidAt: '2026-02-10',
    })
    letter({
      sender: id,
      letterDate: '2026-05-01',
      amountCents: 8999,
      status: 'bezahlt',
      paidAt: '2026-05-20',
    })
    letter({ sender: id, letterDate: '2026-10-01', amountCents: 3001 })
    // Neither a superseded nor a "nothing to pay" payment is history.
    letter({ sender: id, letterDate: '2026-03-01', status: 'ersetzt' })
    letter({
      sender: id,
      letterDate: '2026-04-01',
      status: 'nicht_zu_bezahlen',
    })

    const detail = (await send('GET', `/api/senders/${id}`)).json<{
      history: {
        entries: {
          status: string
          amountCents: number
          paidAt: string | null
        }[]
        yearTotals: { year: string; currency: string; amountCents: number }[]
      }
    }>()
    expect(
      detail.history.entries.map(({ status, amountCents, paidAt }) => ({
        status,
        amountCents,
        paidAt,
      })),
    ).toEqual([
      { status: 'offen', amountCents: 3001, paidAt: null },
      { status: 'bezahlt', amountCents: 8999, paidAt: '2026-05-20' },
      { status: 'bezahlt', amountCents: 12000, paidAt: '2026-02-10' },
      { status: 'bezahlt', amountCents: 4550, paidAt: '2025-11-15' },
    ])
    expect(detail.history.yearTotals).toEqual([
      { year: '2026', currency: 'EUR', amountCents: 20999 },
      { year: '2025', currency: 'EUR', amountCents: 4550 },
    ])
  })
})

describe('merging, listing and splitting senders', () => {
  it('keeps a detail the user set on the merged duplicate over a reading of the kept sender', async () => {
    const { send, sqlite, sender } = await start()
    const keep = sender('Muster Gas', 'muster gas')
    const duplicate = sender('Muster Gasversorgung', 'muster gasversorgung')
    sqlite.prepare(`UPDATE sender SET phone = '0123 1' WHERE id = ?`).run(keep)
    sqlite
      .prepare(
        `UPDATE sender SET phone = '0999 9', user_fields = '["phone"]' WHERE id = ?`,
      )
      .run(duplicate)
    for (const id of [keep, duplicate])
      await send('POST', `/api/senders/${id}/references`, {
        kind: 'customer',
        value: 'KD-778899',
      })
    const merged = (
      await send('POST', `/api/senders/${keep}/merge`, { sourceId: duplicate })
    ).json<{
      phone: string
      userFields: string[]
      references: { value: string; origin: string }[]
    }>()
    expect(merged.phone).toBe('0999 9')
    expect(merged.userFields).toEqual(['phone'])
    expect(
      sqlite
        .prepare('SELECT count(*) FROM sender_reference WHERE sender_id = ?')
        .pluck()
        .get(keep),
    ).toBe(1)
  })

  it('lists a sender without letters that has a confirmed account', async () => {
    const { send, sender } = await start()
    const id = sender('Muster Hausverwaltung', 'muster hausverwaltung')
    const before = (await send('GET', '/api/senders')).json<{
      items: { name: string }[]
    }>()
    expect(before.items.map(({ name }) => name)).toEqual([])
    await send('POST', `/api/senders/${id}/ibans`, { iban: ibanA })
    const after = (await send('GET', '/api/senders')).json<{
      items: { name: string }[]
    }>()
    expect(after.items.map(({ name }) => name)).toEqual([
      'Muster Hausverwaltung',
    ])
  })

  it('counts the confirmed remainder of a paid reminder in the history', async () => {
    const { send, sqlite, sender, letter } = await start()
    const id = sender('Muster Wasserwerk', 'muster wasserwerk')
    letter({
      sender: id,
      letterDate: '2026-03-01',
      amountCents: 10000,
      status: 'bezahlt',
      paidAt: '2026-03-10',
    })
    const reminder = letter({
      sender: id,
      letterDate: '2026-04-01',
      amountCents: 12000,
      status: 'bezahlt',
      paidAt: '2026-04-10',
    })
    sqlite
      .prepare('UPDATE payment SET remainder_cents = 2000 WHERE id = ?')
      .run(reminder.paymentId)
    const detail = (await send('GET', `/api/senders/${id}`)).json<{
      history: {
        entries: { amountCents: number }[]
        yearTotals: { year: string; amountCents: number }[]
      }
    }>()
    expect(detail.history.entries.map((e) => e.amountCents)).toEqual([
      2000, 10000,
    ])
    expect(detail.history.yearTotals).toEqual([
      { year: '2026', currency: 'EUR', amountCents: 12000 },
    ])
  })

  it('refuses to split off a spelling that belongs to another sender', async () => {
    const { send, sender, letter } = await start()
    const id = sender('Muster Bahn', 'muster bahn')
    const other = sender('Muster Reisen', 'muster reisen')
    letter({
      sender: id,
      letterDate: '2026-01-01',
      senderNameRead: 'Muster Reisen GmbH',
    })
    const response = await send('POST', `/api/senders/${id}/split`, {
      spelling: 'Muster Reisen GmbH',
    })
    expect(response.statusCode).toBe(409)
    expect(response.json<{ senderId: number }>().senderId).toBe(other)
    expect(response.json().code).toBe('alias-taken')
  })

  it('gives a letter back to the creditor that is split off again', async () => {
    const { send, sqlite, sender, letter } = await start()
    const telekom = sender('Muster Telekom', 'muster telekom')
    const fitness = sender('Muster Fitness', 'muster fitness')
    const collector = sender('Muster Inkasso', 'muster inkasso')
    letter({
      sender: fitness,
      letterDate: '2026-01-01',
      senderNameRead: 'Muster Fitness GmbH',
    })
    const collection = letter({
      sender: collector,
      letterDate: '2026-02-01',
      creditorId: fitness,
    })
    sqlite
      .prepare(
        `UPDATE document SET creditor_name_read = 'Muster Fitness GmbH' WHERE id = ?`,
      )
      .run(collection.documentId)
    await send('POST', `/api/senders/${telekom}/merge`, { sourceId: fitness })
    const split = await send('POST', `/api/senders/${telekom}/split`, {
      spelling: 'Muster Fitness',
    })
    expect(split.statusCode).toBe(201)
    const newId = split.json<{ id: number }>().id
    expect(
      sqlite
        .prepare('SELECT creditor_id FROM document WHERE id = ?')
        .pluck()
        .get(collection.documentId),
    ).toBe(newId)
  })

  it('never shows a sender as its own creditor', async () => {
    const { send, sender, letter } = await start()
    const telekom = sender('Muster Telekom', 'muster telekom')
    const own = letter({
      sender: telekom,
      letterDate: '2026-01-01',
      creditorId: telekom,
    })
    const detail = (
      await send('GET', `/api/documents/${own.documentId}`)
    ).json<{
      onBehalf: unknown
    }>()
    expect(detail.onBehalf).toBeNull()
  })
})

describe('account warnings and splitting', () => {
  it('warns for the first account of a sender known from letters without one', async () => {
    const { sender, letter, warning } = await start()
    const stadtwerke = sender('Stadtwerke Muster', 'stadtwerke muster')
    // Paid by direct debit so far: the letters name no account.
    letter({ sender: stadtwerke, letterDate: '2026-01-10', iban: null })
    const invoice = letter({
      sender: stadtwerke,
      letterDate: '2026-06-10',
      iban: ibanC,
    })
    expect(await warning(invoice.paymentId)).toEqual({
      senderId: stadtwerke,
      trustedIbans: [],
      enteredByHand: false,
    })
  })

  it('keeps a contract whose provider the user set by hand when splitting', async () => {
    const { send, sqlite, sender, letter } = await start()
    const keep = sender('Muster Energie', 'muster energie')
    const moved = letter({
      sender: keep,
      letterDate: '2026-01-01',
      senderNameRead: 'Muster Netze GmbH',
    })
    sqlite
      .prepare(
        `INSERT INTO sender_alias (sender_id, name, normalized_name) VALUES (?, 'Muster Netze', 'muster netze')`,
      )
      .run(keep)
    const byHand = Number(
      sqlite
        .prepare(
          `INSERT INTO contract (kind, provider_id, title, origin, user_fields)
           VALUES ('vertrag', ?, 'Strom', 'user', '["provider"]')`,
        )
        .run(keep).lastInsertRowid,
    )
    const read = Number(
      sqlite
        .prepare(
          `INSERT INTO contract (kind, provider_id, title) VALUES ('vertrag', ?, 'Netz')`,
        )
        .run(keep).lastInsertRowid,
    )
    for (const contract of [byHand, read])
      sqlite
        .prepare(
          'INSERT INTO contract_document (contract_id, document_id) VALUES (?, ?)',
        )
        .run(contract, moved.documentId)
    const split = await send('POST', `/api/senders/${keep}/split`, {
      spelling: 'Muster Netze',
    })
    expect(split.statusCode).toBe(201)
    const newId = split.json<{ id: number }>().id
    const providerOf = (id: number) =>
      sqlite
        .prepare('SELECT provider_id FROM contract WHERE id = ?')
        .pluck()
        .get(id)
    expect(providerOf(byHand)).toBe(keep)
    expect(providerOf(read)).toBe(newId)
  })

  it('gives a collector letter its creditor back after the collector is split off the creditor', async () => {
    const { send, sqlite, sender, letter } = await start()
    const creditor = sender('Muster Telekom', 'muster telekom')
    const collector = sender('Muster Inkasso', 'muster inkasso')
    const collection = letter({
      sender: collector,
      letterDate: '2026-02-01',
      creditorId: creditor,
      senderNameRead: 'Muster Inkasso GmbH',
    })
    sqlite
      .prepare(
        `UPDATE document SET creditor_name_read = 'Muster Telekom GmbH',
           creditor_name_used = 1 WHERE id = ?`,
      )
      .run(collection.documentId)
    await send('POST', `/api/senders/${creditor}/merge`, {
      sourceId: collector,
    })
    const split = await send('POST', `/api/senders/${creditor}/split`, {
      spelling: 'Muster Inkasso',
    })
    expect(split.statusCode).toBe(201)
    const newId = split.json<{ id: number }>().id
    expect(
      sqlite
        .prepare('SELECT sender_id, creditor_id FROM document WHERE id = ?')
        .get(collection.documentId),
    ).toEqual({ sender_id: newId, creditor_id: creditor })
  })

  it('gives a moved ordinary letter no creditor for a name it merely mentions after a split', async () => {
    const { send, sqlite, sender, letter } = await start()
    const telekom = sender('Muster Telekom', 'muster telekom')
    const shop = sender('Muster Shop', 'muster shop')
    const versand = sender('Muster Versand', 'muster versand')
    const order = letter({
      sender: versand,
      letterDate: '2026-02-01',
      senderNameRead: 'Muster Versand GmbH',
    })
    sqlite
      .prepare(
        `UPDATE document SET creditor_name_read = 'Muster Telekom GmbH' WHERE id = ?`,
      )
      .run(order.documentId)
    await send('POST', `/api/senders/${shop}/merge`, { sourceId: versand })
    const split = await send('POST', `/api/senders/${shop}/split`, {
      spelling: 'Muster Versand',
    })
    expect(split.statusCode).toBe(201)
    const newId = split.json<{ id: number }>().id
    expect(telekom).toBeGreaterThan(0)
    expect(
      sqlite
        .prepare('SELECT sender_id, creditor_id FROM document WHERE id = ?')
        .get(order.documentId),
    ).toEqual({ sender_id: newId, creditor_id: null })
  })

  it('never makes a split-off collector the creditor of its own letter', async () => {
    const { send, sqlite, sender, letter } = await start()
    const kept = sender('Muster Forderung', 'muster forderung')
    const collector = sender('Muster Inkasso', 'muster inkasso')
    const own = letter({
      sender: collector,
      letterDate: '2026-02-01',
      senderNameRead: 'Muster Inkasso GmbH',
    })
    sqlite
      .prepare(
        `UPDATE document SET creditor_name_read = 'Muster Inkasso GmbH',
           creditor_name_used = 1 WHERE id = ?`,
      )
      .run(own.documentId)
    await send('POST', `/api/senders/${kept}/merge`, { sourceId: collector })
    const split = await send('POST', `/api/senders/${kept}/split`, {
      spelling: 'Muster Inkasso',
    })
    expect(split.statusCode).toBe(201)
    const newId = split.json<{ id: number }>().id
    expect(
      sqlite
        .prepare('SELECT sender_id, creditor_id FROM document WHERE id = ?')
        .get(own.documentId),
    ).toEqual({ sender_id: newId, creditor_id: null })
  })

  it('suggests no merge for a pair the user just split', async () => {
    const { send, sqlite, sender, letter } = await start()
    const keep = sender('Muster Bank', 'muster bank')
    letter({
      sender: keep,
      letterDate: '2026-01-01',
      senderNameRead: 'Muster Bank AG',
      customerNumber: 'KD-445566',
    })
    letter({
      sender: keep,
      letterDate: '2026-02-01',
      senderNameRead: 'Muster Bausparkasse',
      customerNumber: 'KD-445566',
    })
    sqlite
      .prepare(
        `INSERT INTO sender_alias (sender_id, name, normalized_name) VALUES (?, 'Muster Bausparkasse', 'muster bausparkasse')`,
      )
      .run(keep)
    const split = await send('POST', `/api/senders/${keep}/split`, {
      spelling: 'Muster Bausparkasse',
    })
    const newId = split.json<{ id: number }>().id
    expect(
      (await send('GET', `/api/senders/${newId}`)).json<{
        suggestions: unknown[]
      }>().suggestions,
    ).toEqual([])
  })

  it('replaces the placeholder kind of the kept sender when merging', async () => {
    const { send, sqlite, sender } = await start()
    const keep = sender('Muster Service', 'muster service')
    const duplicate = sender('Muster Service Center', 'muster service center')
    sqlite
      .prepare(`UPDATE sender SET kind = 'sonstiges' WHERE id = ?`)
      .run(keep)
    sqlite
      .prepare(`UPDATE sender SET kind = 'firma' WHERE id = ?`)
      .run(duplicate)
    const merged = await send('POST', `/api/senders/${keep}/merge`, {
      sourceId: duplicate,
    })
    expect(merged.json<{ kind: string }>().kind).toBe('firma')
  })

  it('suggests a merge for the same name with other word breaks', async () => {
    const { send, sender, letter } = await start()
    const a = sender('Stadtwerke Musterstadt', 'stadtwerke musterstadt')
    const b = sender('Stadtwerke Muster-Stadt', 'stadtwerke muster stadt')
    letter({ sender: a, letterDate: '2026-01-01', iban: null })
    letter({ sender: b, letterDate: '2026-02-01', iban: null })
    expect(
      (await send('GET', `/api/senders/${a}`)).json<{
        suggestions: unknown[]
      }>().suggestions,
    ).toEqual([
      { other: { id: b, name: 'Stadtwerke Muster-Stadt' }, reasons: ['name'] },
    ])
  })
})

describe('remainders, accounts and wrongly joined cases', () => {
  it('shows the confirmed remainder of an open reminder on the sender page', async () => {
    const { send, sqlite, sender, letter } = await start()
    const id = sender('Muster Wasserwerk', 'muster wasserwerk')
    const bill = letter({
      sender: id,
      letterDate: '2026-03-01',
      amountCents: 10000,
      status: 'bezahlt',
      paidAt: '2026-03-10',
    })
    const reminder = letter({
      sender: id,
      letterDate: '2026-04-01',
      amountCents: 12000,
      caseId: bill.caseId,
    })
    sqlite
      .prepare(
        `UPDATE document SET invoice_number = 'RE-77' WHERE id IN (?, ?)`,
      )
      .run(bill.documentId, reminder.documentId)
    sqlite
      .prepare(`UPDATE document SET doc_type = 'mahnung' WHERE id = ?`)
      .run(reminder.documentId)
    sqlite
      .prepare(
        `UPDATE payment SET principal_cents = 10000, dunning_level = 1,
           remainder_cents = 2000, remainder_basis_cents = 12000,
           remainder_confirmed_at = '2026-04-02 10:00:00.000'
         WHERE id = ?`,
      )
      .run(reminder.paymentId)
    const detail = (await send('GET', `/api/senders/${id}`)).json<{
      openPayments: { id: number; amountCents: number }[]
      history: { entries: { status: string; amountCents: number }[] }
    }>()
    expect(detail.openPayments).toEqual([
      expect.objectContaining({ id: reminder.paymentId, amountCents: 2000 }),
    ])
    expect(detail.history.entries[0]).toEqual(
      expect.objectContaining({ status: 'offen', amountCents: 2000 }),
    )
  })

  it('checks the account against the letter’s own sender, not one inherited from the case', async () => {
    const { sender, letter, warning } = await start()
    const stadtwerke = sender('Stadtwerke Muster', 'stadtwerke muster')
    const first = letter({
      sender: stadtwerke,
      letterDate: '2026-01-01',
      iban: ibanA,
    })
    // A letter without a recognised sender, in the same case.
    const unknown = letter({
      sender: null,
      letterDate: '2026-02-01',
      caseId: first.caseId,
      iban: ibanB,
    })
    expect(await warning(unknown.paymentId)).toBeNull()
  })

  it('gives letters split off a wrongly joined case a case of their own', async () => {
    const { send, sqlite, sender, letter } = await start()
    const keep = sender('Muster Energie', 'muster energie')
    const kept = letter({
      sender: keep,
      letterDate: '2026-01-01',
      senderNameRead: 'Muster Energie AG',
      amountCents: 5000,
    })
    // Joined into the same case while the two were wrongly merged.
    const moved = letter({
      sender: keep,
      letterDate: '2026-02-01',
      caseId: kept.caseId,
      senderNameRead: 'Muster Entsorgung GmbH',
      amountCents: 7000,
    })
    sqlite
      .prepare(
        `INSERT INTO sender_alias (sender_id, name, normalized_name) VALUES (?, 'Muster Entsorgung', 'muster entsorgung')`,
      )
      .run(keep)
    const split = await send('POST', `/api/senders/${keep}/split`, {
      spelling: 'Muster Entsorgung',
    })
    expect(split.statusCode).toBe(201)
    const caseOf = (documentId: number) =>
      sqlite
        .prepare('SELECT case_id FROM document WHERE id = ?')
        .pluck()
        .get(documentId)
    expect(caseOf(kept.documentId)).toBe(kept.caseId)
    expect(caseOf(moved.documentId)).not.toBe(kept.caseId)
    expect(
      sqlite
        .prepare('SELECT status FROM payment WHERE id IN (?, ?) ORDER BY id')
        .pluck()
        .all(kept.paymentId, moved.paymentId),
    ).toEqual(['offen', 'offen'])
  })
})

describe('cases held by a collector for a creditor', () => {
  it('lists a case of a collector holding a letter on the creditor’s behalf on the creditor’s page', async () => {
    const { send, sqlite, sender, letter } = await start()
    const creditor = sender('Muster Telekom', 'muster telekom')
    const collector = sender('Muster Inkasso', 'muster inkasso')
    // A case the user set up for the collector.
    const collection = letter({
      sender: collector,
      letterDate: '2026-02-01',
      creditorId: creditor,
    })
    sqlite
      .prepare(`UPDATE "case" SET origin = 'user' WHERE id = ?`)
      .run(collection.caseId)
    const detail = (await send('GET', `/api/senders/${creditor}`)).json<{
      cases: { id: number }[]
    }>()
    expect(detail.cases.map(({ id }) => id)).toEqual([collection.caseId])
  })
})

describe('no creditor read uncertainly after a move or split', () => {
  it('gives a moved collector letter no creditor read uncertainly', async () => {
    const { send, sqlite, sender, letter } = await start()
    const creditor = sender('Muster Telekom', 'muster telekom')
    const collector = sender('Muster Inkasso', 'muster inkasso')
    const collection = letter({
      sender: collector,
      letterDate: '2026-02-01',
      senderNameRead: 'Muster Inkasso GmbH',
    })
    sqlite
      .prepare(
        `UPDATE document SET creditor_name_read = 'Muster Telekom GmbH',
           uncertain_fields = '["creditor_name"]' WHERE id = ?`,
      )
      .run(collection.documentId)
    await send('POST', `/api/senders/${creditor}/merge`, {
      sourceId: collector,
    })
    const split = await send('POST', `/api/senders/${creditor}/split`, {
      spelling: 'Muster Inkasso',
    })
    expect(split.statusCode).toBe(201)
    expect(
      sqlite
        .prepare('SELECT creditor_id FROM document WHERE id = ?')
        .pluck()
        .get(collection.documentId),
    ).toBeNull()
  })

  it('gives no creditor read uncertainly to a sender split off again', async () => {
    const { send, sqlite, sender, letter } = await start()
    const telekom = sender('Muster Telekom', 'muster telekom')
    const fitness = sender('Muster Fitness', 'muster fitness')
    const collector = sender('Muster Inkasso', 'muster inkasso')
    letter({
      sender: fitness,
      letterDate: '2026-01-01',
      senderNameRead: 'Muster Fitness GmbH',
    })
    const collection = letter({ sender: collector, letterDate: '2026-02-01' })
    sqlite
      .prepare(
        `UPDATE document SET creditor_name_read = 'Muster Fitness GmbH',
           uncertain_fields = '["creditor_name"]' WHERE id = ?`,
      )
      .run(collection.documentId)
    await send('POST', `/api/senders/${telekom}/merge`, { sourceId: fitness })
    const split = await send('POST', `/api/senders/${telekom}/split`, {
      spelling: 'Muster Fitness',
    })
    expect(split.statusCode).toBe(201)
    expect(
      sqlite
        .prepare('SELECT creditor_id FROM document WHERE id = ?')
        .pluck()
        .get(collection.documentId),
    ).toBeNull()
  })
})

it('drops a suggestion whose contract number on one side is no longer visible', async () => {
  const t = await startTrashApp()
  const left = 'Muster Eichhorn GmbH'
  const right = 'Muster Rotkehlchen GmbH'
  const leftId = t.senderId(left)
  const rightId = t.senderId(right)
  t.letter({ sender: left })
  t.letter({ sender: right })
  const contractLetter = t.letter({ sender: left })
  const contractId = t.contract('Laufzeit', left, [contractLetter.id])
  t.sqlite
    .prepare('UPDATE contract SET contract_number = ? WHERE id = ?')
    .run('VERTRAG-16013', contractId)
  const reference = await t.send('POST', `/api/senders/${rightId}/references`, {
    kind: 'contract',
    value: 'VERTRAG-16013',
  })
  expect(reference.statusCode, reference.body).toBe(200)
  expect(reference.json<SenderDetail>().suggestions).toMatchObject([
    { other: { id: leftId }, reasons: ['reference'] },
  ])

  const trash = await t.send('POST', '/api/trash', {
    ids: [contractLetter.id],
  })
  expect(trash.statusCode, trash.body).toBe(200)
  const contracts = await t.send('GET', '/api/contracts')
  expect(contracts.statusCode, contracts.body).toBe(200)
  expect(contracts.json<ContractSummary[]>()).toEqual([])
  const directory = await t.send('GET', '/api/senders')
  expect(directory.statusCode, directory.body).toBe(200)
  const { items } = directory.json<SenderList>()
  expect(items.map(({ name }) => name)).toEqual([
    'Muster Eichhorn GmbH',
    'Muster Rotkehlchen GmbH',
  ])
  expect(items.map(({ suggestionCount }) => suggestionCount)).toEqual([0, 0])
})

it('finds MÜLLER with müller in the sender directory and filing list', async () => {
  const t = await startTrashApp()
  const { id } = t.letter({ sender: 'MÜLLER' })
  const query = encodeURIComponent('müller')
  const directory = await t.send('GET', `/api/senders?q=${query}`)
  const filing = await t.send('GET', `/api/documents?q=${query}`)
  expect(directory.statusCode, directory.body).toBe(200)
  expect(filing.statusCode, filing.body).toBe(200)
  expect
    .soft(directory.json<SenderList>().items)
    .toMatchObject([{ name: 'MÜLLER' }])
  expect(filing.json<DocumentListResponse>().items).toMatchObject([{ id }])
})

it('finds lowercase umlauts with uppercase and matches uppercase umlauts in aliases', async () => {
  const t = await startTrashApp()
  const name = 'Muster sägemühle am höhenweg'
  const { id } = t.letter({ sender: name })
  t.sqlite
    .prepare(
      'INSERT INTO sender_alias (sender_id, name, normalized_name) VALUES (?, ?, ?)',
    )
    .run(t.senderId(name), 'ÄÖÜ Muster', 'äöü muster')

  const query = encodeURIComponent('SÄGEMÜHLE AM HÖHENWEG')
  const directory = await t.send('GET', `/api/senders?q=${query}`)
  const filing = await t.send('GET', `/api/documents?q=${query}`)
  const alias = await t.send('GET', '/api/senders?q=%C3%A4%C3%B6%C3%BC')
  expect(directory.statusCode, directory.body).toBe(200)
  expect(filing.statusCode, filing.body).toBe(200)
  expect(alias.statusCode, alias.body).toBe(200)
  expect
    .soft(directory.json<SenderList>().items)
    .toMatchObject([{ name: 'Muster sägemühle am höhenweg' }])
  expect.soft(filing.json<DocumentListResponse>().items).toMatchObject([{ id }])
  expect(alias.json<SenderList>().items).toMatchObject([
    { name: 'Muster sägemühle am höhenweg' },
  ])
})

it.each([
  ['%', 'Muster % Versand'],
  ['_', 'Muster _ Versand'],
])(
  'searches for %s literally in the sender directory and filing list',
  async (character, name) => {
    const t = await startTrashApp()
    const percent = t.letter({ sender: 'Muster % Versand' })
    const underscore = t.letter({ sender: 'Muster _ Versand' })
    t.letter({ sender: 'Muster X Versand' })
    const query = encodeURIComponent(character)
    const directory = await t.send('GET', `/api/senders?q=${query}`)
    const filing = await t.send('GET', `/api/documents?q=${query}`)
    expect(directory.statusCode, directory.body).toBe(200)
    expect(filing.statusCode, filing.body).toBe(200)
    expect
      .soft(directory.json<SenderList>().items.map((item) => item.name))
      .toEqual([name])
    expect(
      filing.json<DocumentListResponse>().items.map((item) => item.id),
    ).toEqual([character === '%' ? percent.id : underscore.id])
  },
)

it('warns about the 250 euro IBAN of the remaining sender whose first letter was split off', async () => {
  const t = await analysisTasksApp()
  const { send } = t.client
  const bill: Extraction = {
    ...letters.rechnung.expected,
    invoice_number: null,
    file_number: null,
    payment: { ...letters.rechnung.expected.payment!, due_date: '2026-10-22' },
  }
  async function analyse(reading: Extraction) {
    const letter = t.seed(letters.rechnung)
    await t.runAnalysis(letter.id, reading, [])
    return letter.id
  }
  const sender = 'Erfundene Quellwald Werke'
  const spelling = 'Erfundene Quellenwald Energie'
  const firstIban = 'DE89370400440532013000'
  const laterIban = 'DE02120300000000202051'
  const first = await analyse({
    ...bill,
    sender_name: sender,
    letter_date: '2026-09-01',
    payment: { ...bill.payment!, iban: firstIban },
  })
  const senderId = t.getDocument(first)!.senderId!
  const later = await analyse({
    ...bill,
    sender_name: sender,
    invoice_number: 'RE-QW-2',
    letter_date: '2026-10-01',
    payment: { ...bill.payment!, amount: '110.00', iban: laterIban },
  })
  expect(t.getDocument(later)?.senderId).toBe(senderId)
  t.sqlite
    .prepare('UPDATE document SET sender_name_read = ? WHERE id = ?')
    .run(spelling, first)
  const split = await send('POST', `/api/senders/${senderId}/split`, {
    spelling,
  })
  expect(split.statusCode, split.body).toBe(201)

  const latest = await analyse({
    ...bill,
    sender_name: sender,
    invoice_number: 'RE-QW-3',
    letter_date: '2026-11-01',
    payment: { ...bill.payment!, amount: '250.00', iban: laterIban },
  })
  expect(t.getDocument(latest)?.senderId).toBe(senderId)
  const paymentId = t.getPayment(latest)!.id
  const response = await send('GET', `/api/payments/${paymentId}`)
  expect(response.statusCode, response.body).toBe(200)
  expect(response.json<PaymentDetail>()).toMatchObject({
    amountCents: 25000,
    ibanWarning: { senderId, trustedIbans: [], enteredByHand: false },
  })
  const splitId = split.json<{ id: number }>().id
  expect(t.getDocument(first)?.senderId).toBe(splitId)
  for (const id of [senderId, splitId]) {
    expect(
      t.sqlite
        .prepare(
          'SELECT iban_anchor_fixed, iban_anchor FROM sender WHERE id = ?',
        )
        .get(id),
    ).toEqual({ iban_anchor_fixed: 1, iban_anchor: null })
  }
})
