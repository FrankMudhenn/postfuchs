import { join } from 'node:path'
import type { ContractDetail } from '@postfuchs/shared'
import Database from 'better-sqlite3'
import { describe, expect, it, onTestFinished } from 'vitest'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { apiClient } from './api-client.js'
import { tempEnvironment } from './fixtures.js'
import { startTrashApp } from './trash-fixture.js'

// Invented providers, letters and amounts throughout.

async function start() {
  const config = loadConfig(tempEnvironment())
  const app = buildApp(config, { enabled: false })
  onTestFinished(() => app.close())
  await app.ready()
  const sqlite = new Database(join(config.dataDir, 'postfuchs.sqlite'))
  onTestFinished(() => {
    sqlite.close()
  })
  const client = apiClient(app)
  await client.signUp('vertraege.test', 'synthetic-account-password-1')

  function sender(name: string) {
    return Number(
      sqlite
        .prepare(
          `INSERT INTO sender (name, normalized_name) VALUES (?, ?)
           ON CONFLICT (normalized_name) DO UPDATE SET name = name
           RETURNING id`,
        )
        .pluck()
        .get(name, name.toLowerCase()),
    )
  }
  let counter = 0
  function letter(
    fields: {
      sender?: string
      letterDate?: string | null
      docType?: string
      summary?: string
      caseId?: number | null
    } = {},
  ) {
    counter += 1
    return Number(
      sqlite
        .prepare(
          `INSERT INTO document (sha256, source, original_file_name, original_path,
             received_at, letter_date, doc_type, sender_id, summary, case_id,
             ocr_status, analysis_status)
           VALUES (?, 'scan', ?, ?, '2026-11-20 10:00:00', ?, ?, ?, ?, ?,
             'complete', 'complete')`,
        )
        .run(
          counter.toString(16).padStart(64, '0'),
          `brief-${counter}.pdf`,
          `2026/11/${counter}/original.pdf`,
          fields.letterDate === undefined ? '2026-11-01' : fields.letterDate,
          fields.docType ?? 'vertrag',
          fields.sender ? sender(fields.sender) : null,
          fields.summary ?? null,
          fields.caseId ?? null,
        ).lastInsertRowid,
    )
  }
  function contract(fields: Record<string, string | number | null>) {
    const values = { kind: 'vertrag', category: 'sonstiges', ...fields }
    const names = Object.keys(values)
    return Number(
      sqlite
        .prepare(
          `INSERT INTO contract (${names.join(', ')})
           VALUES (${names.map((name) => `@${name}`).join(', ')})`,
        )
        .run(values).lastInsertRowid,
    )
  }
  function link(contractId: number, documentId: number, origin = 'ai') {
    sqlite
      .prepare(
        'INSERT INTO contract_document (contract_id, document_id, origin) VALUES (?, ?, ?)',
      )
      .run(contractId, documentId, origin)
  }
  function caseRow(title: string) {
    return Number(
      sqlite.prepare('INSERT INTO "case" (title) VALUES (?)').run(title)
        .lastInsertRowid,
    )
  }
  function payment(
    caseId: number,
    documentId: number,
    amountCents: number,
    status = 'offen',
    dueDate: string | null = null,
  ) {
    sqlite
      .prepare(
        `INSERT INTO payment (case_id, document_id, amount_cents, status,
           recipient, due_date)
         VALUES (?, ?, ?, ?, 'Erfundener Empfänger', ?)`,
      )
      .run(caseId, documentId, amountCents, status, dueDate)
  }
  function contractRow(id: number) {
    return sqlite.prepare('SELECT * FROM contract WHERE id = ?').get(id) as
      Record<string, unknown> | undefined
  }
  function userFieldsOf(documentId: number) {
    return JSON.parse(
      sqlite
        .prepare('SELECT user_fields FROM document WHERE id = ?')
        .pluck()
        .get(documentId) as string,
    ) as string[]
  }
  function links() {
    return sqlite
      .prepare(
        `SELECT contract_id AS contractId, document_id AS documentId, origin
         FROM contract_document ORDER BY contract_id, document_id`,
      )
      .all()
  }
  return {
    ...client,
    app,
    sqlite,
    sender,
    letter,
    contract,
    link,
    caseRow,
    payment,
    contractRow,
    userFieldsOf,
    links,
  }
}

describe('Zugang', () => {
  it('requires a sign-in for every contract route and CSRF for changes', async () => {
    const t = await start()
    const id = t.contract({ provider_id: t.sender('Erfundene Versicherung') })
    const doc = t.letter()
    const other = t.contract({ provider_id: t.sender('Erfundene Bank') })
    const linked = t.letter()
    t.link(id, linked, 'user')
    const outside = await t.app.inject({ method: 'GET', url: '/api/contracts' })
    expect(outside.statusCode).toBe(401)
    for (const [method, url] of [
      ['GET', `/api/contracts/${id}`],
      ['POST', '/api/contracts'],
      ['PATCH', `/api/contracts/${id}`],
      ['POST', `/api/contracts/${id}/merge`],
      ['PUT', `/api/documents/${doc}/contracts/${id}`],
      ['DELETE', `/api/documents/${doc}/contracts/${id}`],
    ] as const) {
      const response = await t.app.inject({ method, url, payload: {} })
      expect(response.statusCode, `${method} ${url}`).toBe(401)
    }
    for (const [method, url, payload] of [
      ['POST', '/api/contracts', { category: 'bank', providerName: 'Bank' }],
      ['PATCH', `/api/contracts/${id}`, { title: 'Neu' }],
      ['PUT', `/api/documents/${doc}/contracts/${id}`, undefined],
      ['POST', `/api/contracts/${id}/merge`, { sourceId: other }],
      ['DELETE', `/api/documents/${linked}/contracts/${id}`, undefined],
    ] as const) {
      const response = await t.send(method, url, payload, null)
      expect(response.statusCode, `${method} ${url}`).toBe(403)
    }
    expect(t.links()).toEqual([
      { contractId: id, documentId: linked, origin: 'user' },
    ])
    expect(t.contractRow(id)).toMatchObject({ title: null })
    expect(t.contractRow(other)).toBeDefined()
  })
})

describe('Übersicht und Detail', () => {
  it('lists contracts with provider, premium, letters and open payments', async () => {
    const t = await start()
    const insurer = t.sender('Erfundene Versicherung')
    const utility = t.sender('Stadtwerke Erfunden')
    const household = t.contract({
      provider_id: insurer,
      kind: 'versicherung',
      category: 'versicherung',
      title: 'Hausrat',
      contract_number: 'HR-1',
      premium_cents: 990,
      premium_interval: 'monatlich',
      end_date: '2027-12-31',
      notice_period: '3 Monate zum Ablauf',
      uncertain_fields: '["end_date"]',
    })
    const power = t.contract({
      provider_id: utility,
      category: 'energie',
      title: 'Strom',
      ended_on: '2026-06-30',
    })
    const policy = t.letter({
      sender: 'Erfundene Versicherung',
      letterDate: '2026-01-10',
    })
    const premiumInvoice = t.letter({
      sender: 'Erfundene Versicherung',
      letterDate: '2026-03-01',
      docType: 'rechnung',
    })
    t.link(household, policy)
    t.link(household, premiumInvoice)
    // A reminder in the invoice's case names no contract, but its payment counts.
    const claim = t.caseRow('Beitrag März')
    t.sqlite
      .prepare('UPDATE document SET case_id = ? WHERE id = ?')
      .run(claim, premiumInvoice)
    const reminder = t.letter({
      sender: 'Erfundene Versicherung',
      letterDate: '2026-04-01',
      docType: 'mahnung',
      caseId: claim,
    })
    t.payment(claim, premiumInvoice, 2970, 'ersetzt')
    t.payment(claim, reminder, 3470, 'offen', '2026-04-15')
    // Paid and other contracts' payments do not count.
    const other = t.caseRow('Strom alt')
    const powerLetter = t.letter({
      sender: 'Stadtwerke Erfunden',
      caseId: other,
    })
    t.link(power, powerLetter)
    t.payment(other, powerLetter, 5000, 'bezahlt')

    const list = await t.send('GET', '/api/contracts')
    expect(list.statusCode).toBe(200)
    expect(list.json()).toEqual([
      {
        id: household,
        category: 'versicherung',
        title: 'Hausrat',
        provider: { id: insurer, name: 'Erfundene Versicherung' },
        contractNumber: 'HR-1',
        premiumCents: 990,
        premiumInterval: 'monatlich',
        endDate: '2027-12-31',
        noticePeriod: '3 Monate zum Ablauf',
        nextPremiumChange: null,
        endedOn: null,
        documentCount: 2,
        openPaymentCount: 1,
        userFields: [],
        uncertainFields: ['end_date'],
      },
      {
        id: power,
        category: 'energie',
        title: 'Strom',
        provider: { id: utility, name: 'Stadtwerke Erfunden' },
        contractNumber: null,
        premiumCents: null,
        premiumInterval: null,
        endDate: null,
        noticePeriod: null,
        nextPremiumChange: null,
        endedOn: '2026-06-30',
        documentCount: 1,
        openPaymentCount: 0,
        userFields: [],
        uncertainFields: [],
      },
    ])

    const detail = await t.send('GET', `/api/contracts/${household}`)
    expect(detail.statusCode).toBe(200)
    expect(detail.json()).toMatchObject({
      id: household,
      notes: null,
      documents: [
        { id: premiumInvoice, letterDate: '2026-03-01', docType: 'rechnung' },
        { id: policy, letterDate: '2026-01-10', docType: 'vertrag' },
      ],
      openPayments: [
        {
          documentId: reminder,
          amountCents: 3470,
          currency: 'EUR',
          recipient: 'Erfundener Empfänger',
          dueDate: '2026-04-15',
          dunningLevel: 0,
        },
      ],
    })
    expect((await t.send('GET', '/api/contracts/999')).statusCode).toBe(404)
    expect((await t.send('GET', '/api/contracts/abc')).statusCode).toBe(404)
  })
})

describe('Von Hand pflegen', () => {
  it('creates a contract by hand that belongs to the user', async () => {
    const t = await start()
    const response = await t.send('POST', '/api/contracts', {
      category: 'telekommunikation',
      providerName: 'Erfundenes Netz',
      title: 'Internet zu Hause',
      contractNumber: '  ',
      premiumCents: 3999,
      premiumInterval: 'monatlich',
      noticePeriod: '1 Monat',
    })
    expect(response.statusCode).toBe(201)
    const created = response.json<{ id: number }>()
    expect(created).toMatchObject({
      category: 'telekommunikation',
      title: 'Internet zu Hause',
      provider: { name: 'Erfundenes Netz' },
      contractNumber: null,
      premiumCents: 3999,
      premiumInterval: 'monatlich',
      noticePeriod: '1 Monat',
      documents: [],
      openPayments: [],
    })
    expect(t.contractRow(created.id)).toMatchObject({
      origin: 'user',
      kind: 'vertrag',
    })

    expect(
      (
        await t.send('POST', '/api/contracts', {
          category: 'bank',
          providerName: 'GmbH',
        })
      ).statusCode,
    ).toBe(400)
    for (const payload of [
      { category: 'tarif', providerName: 'Erfundene Bank' },
      { category: 'bank' },
      { category: 'bank', providerName: 'Bank', premiumCents: -1 },
      { category: 'bank', providerName: 'Bank', endDate: '31.12.2027' },
      { category: 'bank', providerName: 'Bank', origin: 'ai' },
    ]) {
      const invalid = await t.send('POST', '/api/contracts', payload)
      expect(invalid.statusCode, JSON.stringify(payload)).toBe(400)
      expect(invalid.json().code).toBe('invalid-input')
    }
    expect(
      t.sqlite.prepare('SELECT count(*) FROM contract').pluck().get(),
    ).toBe(1)
  })

  it('records corrected details, clears their uncertainty and marks contracts as ended', async () => {
    const t = await start()
    const id = t.contract({
      provider_id: t.sender('Erfundene Versicherung'),
      kind: 'versicherung',
      category: 'versicherung',
      title: 'Haftpflicht',
      premium_cents: 500,
      premium_interval: 'jährlich',
      end_date: '2027-01-01',
      uncertain_fields: '["premium","end_date"]',
    })
    const response = await t.send('PATCH', `/api/contracts/${id}`, {
      premiumCents: 650,
      category: 'sonstiges',
      providerName: 'Erfundene Assekuranz',
    })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({
      premiumCents: 650,
      premiumInterval: 'jährlich',
      category: 'sonstiges',
      provider: { name: 'Erfundene Assekuranz' },
      userFields: ['category', 'provider', 'premium'],
      uncertainFields: ['end_date'],
      endedOn: null,
    })
    // The kind stays, so the analysis still finds the contract by it.
    expect(t.contractRow(id)).toMatchObject({
      kind: 'versicherung',
      origin: 'ai',
    })
    const insurance = await t.send('PATCH', `/api/contracts/${id}`, {
      category: 'versicherung',
    })
    expect(insurance.json()).toMatchObject({ category: 'versicherung' })
    const other = t.contract({ provider_id: t.sender('Erfundene Bank') })
    await t.send('PATCH', `/api/contracts/${other}`, {
      category: 'versicherung',
    })
    expect(t.contractRow(other)).toMatchObject({ kind: 'versicherung' })

    const ended = await t.send('PATCH', `/api/contracts/${id}`, {
      endedOn: '2026-10-31',
    })
    expect(ended.json()).toMatchObject({
      endedOn: '2026-10-31',
      userFields: ['category', 'provider', 'premium'],
    })
    const running = await t.send('PATCH', `/api/contracts/${id}`, {
      endedOn: null,
    })
    expect(running.json()).toMatchObject({ endedOn: null })

    expect((await t.send('PATCH', `/api/contracts/${id}`, {})).statusCode).toBe(
      400,
    )
    expect(
      (await t.send('PATCH', '/api/contracts/999', { title: 'X' })).statusCode,
    ).toBe(404)
    expect(
      (await t.send('PATCH', `/api/contracts/${id}`, { providerName: 'AG' }))
        .statusCode,
    ).toBe(400)
  })
})

describe('Zusammenführen', () => {
  it('moves every letter to the kept contract and removes the duplicate', async () => {
    const t = await start()
    const insurer = t.sender('Erfundene Versicherung')
    const kept = t.contract({
      provider_id: insurer,
      kind: 'versicherung',
      category: 'versicherung',
      title: 'Hausrat',
      notes: 'Ordner 3',
    })
    const duplicate = t.contract({
      provider_id: t.sender('Erfundene Versicherung Service'),
      kind: 'versicherung',
      category: 'versicherung',
      title: 'Hausratversicherung',
      contract_number: 'HR-77',
      premium_cents: 1200,
      premium_interval: 'monatlich',
      notes: 'Police im Regal',
      uncertain_fields: '["premium"]',
      user_fields: '["notes"]',
    })
    const first = t.letter({ letterDate: '2025-01-01' })
    const second = t.letter({ letterDate: '2026-01-01' })
    const shared = t.letter({ letterDate: '2026-02-01' })
    t.link(kept, first)
    t.link(duplicate, second)
    t.link(duplicate, shared, 'user')
    t.link(kept, shared)

    const response = await t.send('POST', `/api/contracts/${kept}/merge`, {
      sourceId: duplicate,
    })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({
      id: kept,
      title: 'Hausrat',
      provider: { id: insurer },
      contractNumber: 'HR-77',
      premiumCents: 1200,
      premiumInterval: 'monatlich',
      notes: 'Ordner 3\n\nPolice im Regal',
      documentCount: 3,
      userFields: ['notes'],
      uncertainFields: ['premium'],
      documents: [{ id: shared }, { id: second }, { id: first }],
    })
    expect(t.contractRow(duplicate)).toBeUndefined()
    expect(t.links()).toEqual([
      { contractId: kept, documentId: first, origin: 'user' },
      { contractId: kept, documentId: second, origin: 'user' },
      { contractId: kept, documentId: shared, origin: 'user' },
    ])
    for (const documentId of [first, second, shared])
      expect(t.userFieldsOf(documentId)).toEqual(['contract'])

    expect(
      (
        await t.send('POST', `/api/contracts/${kept}/merge`, {
          sourceId: kept,
        })
      ).statusCode,
    ).toBe(400)
    expect(
      (
        await t.send('POST', `/api/contracts/${kept}/merge`, {
          sourceId: duplicate,
        })
      ).statusCode,
    ).toBe(400)
    expect(
      (await t.send('POST', `/api/contracts/999/merge`, { sourceId: kept }))
        .statusCode,
    ).toBe(404)
    expect(t.contractRow(kept)).toBeDefined()
  })

  it('keeps the June 30 termination recorded on the removed duplicate', async () => {
    const t = await startTrashApp()
    const sender = 'Muster Hausrat AG'
    const keep = t.contract('Hausrat', sender, [t.letter({ sender }).id])
    const duplicateLetter = t.letter({ sender }).id
    const source = t.contract('Hausrat Kopie', sender, [duplicateLetter])
    const edited = await t.send('PATCH', `/api/contracts/${source}`, {
      endedOn: '2026-06-30',
    })
    expect(edited.statusCode, edited.body).toBe(200)
    expect(edited.json<ContractDetail>().endedOn).toBe('2026-06-30')

    const merged = await t.send('POST', `/api/contracts/${keep}/merge`, {
      sourceId: source,
    })
    expect(merged.statusCode, merged.body).toBe(200)
    const result = merged.json<ContractDetail>()
    expect(result.documents.map(({ id }) => id)).toContain(duplicateLetter)
    expect((await t.send('GET', `/api/contracts/${source}`)).statusCode).toBe(
      404,
    )
    expect(result.endedOn).toBe('2026-06-30')
  })

  it('keeps the termination date of the retained contract when both have one', async () => {
    const t = await start()
    const provider = t.sender('Erfundene Versicherung')
    const keep = t.contract({ provider_id: provider })
    const source = t.contract({ provider_id: provider })
    const kept = await t.send('PATCH', `/api/contracts/${keep}`, {
      endedOn: '2026-05-31',
    })
    const duplicate = await t.send('PATCH', `/api/contracts/${source}`, {
      endedOn: '2026-06-30',
    })
    expect(kept.statusCode, kept.body).toBe(200)
    expect(duplicate.statusCode, duplicate.body).toBe(200)

    const merged = await t.send('POST', `/api/contracts/${keep}/merge`, {
      sourceId: source,
    })
    expect(merged.statusCode, merged.body).toBe(200)
    expect(merged.json<ContractDetail>().endedOn).toBe('2026-05-31')
  })
})

describe('Briefe zuordnen', () => {
  it('assigns and detaches letters by hand and shows the contracts on the letter', async () => {
    const t = await start()
    const insurer = t.sender('Erfundene Versicherung')
    const id = t.contract({
      provider_id: insurer,
      kind: 'versicherung',
      category: 'versicherung',
      title: 'Hausrat',
    })
    const other = t.contract({ provider_id: insurer, title: 'Rechtsschutz' })
    const doc = t.letter({ sender: 'Erfundene Versicherung' })
    t.link(other, doc)

    const assigned = await t.send(
      'PUT',
      `/api/documents/${doc}/contracts/${id}`,
    )
    expect(assigned.statusCode).toBe(200)
    expect(assigned.json()).toMatchObject({
      id: doc,
      userFields: ['contract'],
      contracts: [
        {
          id,
          category: 'versicherung',
          title: 'Hausrat',
          providerName: 'Erfundene Versicherung',
          endedOn: null,
        },
        { id: other, category: 'sonstiges', title: 'Rechtsschutz' },
      ],
    })
    expect(t.links()).toEqual([
      { contractId: id, documentId: doc, origin: 'user' },
      { contractId: other, documentId: doc, origin: 'ai' },
    ])

    const detached = await t.send(
      'DELETE',
      `/api/documents/${doc}/contracts/${other}`,
    )
    expect(detached.statusCode).toBe(200)
    expect(detached.json()).toMatchObject({ contracts: [{ id }] })
    // The contract stays, even without letters.
    expect(t.contractRow(other)).toBeDefined()
    expect(
      (await t.send('DELETE', `/api/documents/${doc}/contracts/${other}`))
        .statusCode,
    ).toBe(200)

    expect(
      (await t.send('PUT', `/api/documents/${doc}/contracts/999`)).statusCode,
    ).toBe(400)
    expect(
      (await t.send('PUT', `/api/documents/999/contracts/${id}`)).statusCode,
    ).toBe(404)
    expect(
      (await t.send('DELETE', `/api/documents/999/contracts/${id}`)).statusCode,
    ).toBe(404)
  })
})

describe('Zusammenführen mit Handeingaben', () => {
  it('keeps details the user set or cleared on the kept contract', async () => {
    const t = await start()
    const insurer = t.sender('Erfundene Versicherung')
    const kept = t.contract({
      provider_id: insurer,
      title: 'Strom',
      premium_interval: 'monatlich',
      user_fields: '["end_date"]',
    })
    const duplicate = t.contract({
      provider_id: insurer,
      title: 'Strom alt',
      end_date: '2019-12-31',
      premium_cents: 4200,
      premium_interval: 'jährlich',
    })
    const response = await t.send('POST', `/api/contracts/${kept}/merge`, {
      sourceId: duplicate,
    })
    expect(response.json()).toMatchObject({
      title: 'Strom',
      endDate: null,
      // The duplicate's premium comes as a whole: 42,00 € a year.
      premiumCents: 4200,
      premiumInterval: 'jährlich',
      userFields: ['end_date'],
    })
  })
})

describe('Zusammenführen: Beitrag als Ganzes', () => {
  it('never gives a kept amount the interval of another contract', async () => {
    const t = await start()
    const insurer = t.sender('Erfundene Versicherung')
    const kept = t.contract({ provider_id: insurer, premium_cents: 1000 })
    const duplicate = t.contract({
      provider_id: insurer,
      premium_cents: 12000,
      premium_interval: 'jährlich',
    })
    const response = await t.send('POST', `/api/contracts/${kept}/merge`, {
      sourceId: duplicate,
    })
    expect(response.json()).toMatchObject({
      premiumCents: 1000,
      premiumInterval: null,
    })
  })
})
