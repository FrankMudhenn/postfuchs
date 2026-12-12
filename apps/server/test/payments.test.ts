import { expectedFrom } from './payment-seen-fixture.js'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import type { InjectOptions } from 'fastify'
import { describe, expect, it, onTestFinished } from 'vitest'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { testSetupCode, tempEnvironment } from './fixtures.js'

const credentials = {
  username: 'zahlung.test',
  password: 'synthetic-account-password-1',
}

type PaymentSeed = {
  sender?: string | null
  caseId?: number
  legacy?: boolean
  letterDate?: string | null
  /** When the letter arrived (UTC, "YYYY-MM-DD HH:MM:SS"). */
  receivedAt?: string
  docType?: string
  summary?: string | null
  invoiceNumber?: string | null
  uncertain?: string[]
  amountCents?: number
  principalCents?: number | null
  currency?: string
  recipient?: string
  iban?: string | null
  invalidIban?: string | null
  referenceText?: string | null
  dueDate?: string | null
  dunningLevel?: number
  status?: string
  paidAt?: string | null
  settledAt?: string | null
}

/** A signed-in app whose clock stands at 2026-11-22 11:00 UTC (a Sunday, midday in Germany). */
async function start() {
  const config = loadConfig(tempEnvironment())
  const app = buildApp(
    config,
    { enabled: false },
    { now: () => new Date('2026-11-22T11:00:00.000Z') },
  )
  onTestFinished(() => app.close())
  await app.ready()
  const sqlite = new Database(join(config.dataDir, 'postfuchs.sqlite'))
  onTestFinished(() => {
    sqlite.close()
  })

  const cookies: Record<string, string> = {}
  let token: string | undefined
  // The account the page belongs to, named on API requests like the web client (#209).
  let accountId: number | undefined
  async function send(
    method: NonNullable<InjectOptions['method']>,
    url: string,
    options: { payload?: unknown; csrf?: boolean; signedIn?: boolean } = {},
  ) {
    const { csrf = true, signedIn = true } = options
    const response = await app.inject({
      method,
      url,
      payload: options.payload as InjectOptions['payload'],
      cookies: signedIn ? cookies : {},
      headers: {
        ...(signedIn &&
        accountId !== undefined &&
        !['/api/auth/session', '/api/auth/login', '/api/auth/setup'].includes(
          url,
        )
          ? { 'x-postfuchs-account': String(accountId) }
          : {}),
        ...(csrf && token ? { 'x-csrf-token': token } : {}),
      },
    })
    for (const cookie of response.cookies) {
      if (cookie.maxAge === 0) delete cookies[cookie.name]
      else cookies[cookie.name] = cookie.value
    }
    return response
  }
  async function refreshToken() {
    const session = await send('GET', '/api/auth/session')
    const data = session.json<{
      csrfToken: string
      account: { id: number } | null
    }>()
    token = data.csrfToken
    accountId = data.account?.id
  }
  await refreshToken()
  expect(
    (
      await send('POST', '/api/auth/setup', {
        payload: { ...credentials, setupCode: testSetupCode },
      })
    ).statusCode,
  ).toBe(200)
  await refreshToken()

  let counter = 0
  function senderId(name: string) {
    const normalized = name.toLowerCase()
    const existing = sqlite
      .prepare('SELECT id FROM sender WHERE normalized_name = ?')
      .pluck()
      .get(normalized) as number | undefined
    return (
      existing ??
      Number(
        sqlite
          .prepare('INSERT INTO sender (name, normalized_name) VALUES (?, ?)')
          .run(name, normalized).lastInsertRowid,
      )
    )
  }
  /** One letter with one payment; a new case unless one is given. */
  function payment(seed: PaymentSeed = {}) {
    counter += 1
    const sender =
      seed.sender === null ? null : senderId(seed.sender ?? 'Stadtwerke Muster')
    const caseId =
      seed.caseId ??
      Number(
        sqlite
          .prepare(
            `INSERT INTO "case" (title, sender_id, invoice_number) VALUES (?, ?, ?)`,
          )
          .run(`Vorgang ${counter}`, sender, seed.invoiceNumber ?? null)
          .lastInsertRowid,
      )
    const documentId = Number(
      sqlite
        .prepare(
          `INSERT INTO document (sha256, source, original_file_name, original_path,
             letter_date, doc_type, sender_id, case_id, summary, invoice_number,
             uncertain_fields, ocr_status, analysis_status, legacy)
           VALUES (?, 'scan', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'complete', 'complete', ?)`,
        )
        .run(
          counter.toString(16).padStart(64, '0'),
          `brief-${counter}.pdf`,
          `2026/11/${counter}/original.pdf`,
          seed.letterDate === undefined ? '2026-11-01' : seed.letterDate,
          seed.docType ?? 'rechnung',
          sender,
          caseId,
          seed.summary === undefined ? `Anlass ${counter}` : seed.summary,
          seed.invoiceNumber ?? null,
          JSON.stringify(seed.uncertain ?? []),
          seed.legacy ? 1 : 0,
        ).lastInsertRowid,
    )
    if (seed.receivedAt !== undefined)
      sqlite
        .prepare('UPDATE document SET received_at = ? WHERE id = ?')
        .run(seed.receivedAt, documentId)
    const id = Number(
      sqlite
        .prepare(
          `INSERT INTO payment (case_id, document_id, amount_cents, currency,
             recipient, iban, invalid_iban, reference_text, due_date,
             dunning_level, status, paid_at, settled_at, principal_cents)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          caseId,
          documentId,
          seed.amountCents ?? 1000,
          seed.currency ?? 'EUR',
          seed.recipient ?? 'Stadtwerke Muster GmbH',
          seed.iban === undefined ? 'DE89370400440532013000' : seed.iban,
          seed.invalidIban ?? null,
          seed.referenceText ?? null,
          seed.dueDate === undefined ? '2026-12-15' : seed.dueDate,
          seed.dunningLevel ?? 0,
          seed.status ?? 'offen',
          seed.paidAt ?? null,
          seed.settledAt ?? null,
          seed.principalCents ?? null,
        ).lastInsertRowid,
    )
    return { id, caseId, documentId }
  }

  return { sqlite, send, payment, refreshToken }
}

type Context = Awaited<ReturnType<typeof start>>

type ListResponse = {
  items: {
    id: number
    status: string
    overdue: boolean
    occasion: string | null
    paidAt: string | null
    note: string | null
    settledBy: string | null
    reopenedAfter: { paymentId: number; paidAt: string | null } | null
    duplicates: { paymentId: number; documentId: number }[]
  }[]
  summary: {
    openCount: number
    overdueCount: number
    totals: { currency: string; amountCents: number }[]
  }
  senders: { id: number; name: string }[]
}

async function list(context: Context, query = '') {
  const response = await context.send('GET', `/api/payments${query}`)
  expect(response.statusCode).toBe(200)
  return response.json<ListResponse>()
}

async function openIds(context: Context, query = '') {
  return (await list(context, query)).items.map(({ id }) => id)
}

describe('to-do list', () => {
  it('shows overdue payments and reminders first, then by due date, with the totals', async () => {
    const context = await start()
    const later = context.payment({ dueDate: '2026-12-10', amountCents: 5000 })
    const overdue = context.payment({
      dueDate: '2026-11-01',
      amountCents: 12345,
    })
    const reminder = context.payment({
      dueDate: '2026-12-01',
      dunningLevel: 1,
      docType: 'mahnung',
      amountCents: 12845,
    })
    const undated = context.payment({ dueDate: null, amountCents: 999 })
    const soon = context.payment({ dueDate: '2026-11-30', amountCents: 2000 })
    // Due today is not overdue yet.
    const today = context.payment({ dueDate: '2026-11-22', amountCents: 100 })
    const francs = context.payment({
      dueDate: '2026-12-20',
      amountCents: 4200,
      currency: 'CHF',
    })
    context.payment({ status: 'ersetzt', dueDate: '2026-10-01' })
    context.payment({ status: 'bezahlt', paidAt: '2026-11-02' })
    context.payment({ status: 'nicht_zu_bezahlen' })

    const result = await list(context)
    expect(result.items.map(({ id }) => id)).toEqual([
      overdue.id,
      reminder.id,
      today.id,
      soon.id,
      later.id,
      francs.id,
      undated.id,
    ])
    expect(
      result.items.filter((item) => item.overdue).map(({ id }) => id),
    ).toEqual([overdue.id])
    expect(result.summary).toEqual({
      openCount: 7,
      overdueCount: 1,
      // 50.00 + 123.45 + 128.45 + 9.99 + 20.00 + 1.00 EUR = 332.89 EUR
      totals: [
        { currency: 'EUR', amountCents: 33289 },
        { currency: 'CHF', amountCents: 4200 },
      ],
      deferredCount: 0,
      deferredTotals: [],
      taskDeferredCount: 0,
      unreadLetters: 0,
      pageLimitHeldLetters: 0,
      waitingForKey: false,
      taskCount: 0,
      taskOverdueCount: 0,
    })
  })

  it('filters by sender and letter date, and lists settled payments separately', async () => {
    const context = await start()
    const march = context.payment({
      sender: 'Stadtwerke Muster',
      letterDate: '2026-03-31',
    })
    const april = context.payment({
      sender: 'Stadtwerke Muster',
      letterDate: '2026-04-01',
    })
    const february = context.payment({
      sender: 'Stadtwerke Muster',
      letterDate: '2026-02-01',
    })
    const other = context.payment({
      sender: 'Wasserverband Beispiel',
      letterDate: '2026-03-01',
    })
    const paid = context.payment({ status: 'bezahlt', paidAt: '2026-05-01' })
    const stadtwerke = context.sqlite
      .prepare("SELECT id FROM sender WHERE name = 'Stadtwerke Muster'")
      .pluck()
      .get() as number

    expect(
      (await openIds(context, `?absender=${stadtwerke}&bis=2026-03-31`)).sort(
        (a, b) => a - b,
      ),
    ).toEqual([march.id, february.id].sort((a, b) => a - b))
    expect(await openIds(context, '?von=2026-03-01&bis=2026-03-31')).toEqual(
      [march.id, other.id].sort((a, b) => a - b),
    )
    expect(await openIds(context, '?von=2026-04-01')).toEqual([april.id])
    expect(await openIds(context, '?ansicht=erledigt')).toEqual([paid.id])
    expect((await list(context)).senders.map(({ name }) => name)).toEqual([
      'Stadtwerke Muster',
      'Wasserverband Beispiel',
    ])
    for (const query of ['?von=2026-13-01', '?ansicht=alle', '?absender=x'])
      expect(
        (await context.send('GET', `/api/payments${query}`)).statusCode,
      ).toBe(400)
  })
})

describe('order of the to-do list', () => {
  /**
   * Six open payments; a and d have the same due date and the same letter
   * date, c and f have no due date, e has no letter date (arrived 04.11.).
   */
  async function seed() {
    const context = await start()
    const a = context.payment({
      dueDate: '2026-12-10',
      letterDate: '2026-10-05',
    })
    const b = context.payment({
      dueDate: '2026-11-01',
      letterDate: '2026-09-15',
      uncertain: ['letter_date'],
    })
    const c = context.payment({ dueDate: null, letterDate: '2026-11-03' })
    const d = context.payment({
      dueDate: '2026-12-10',
      letterDate: '2026-10-05',
    })
    const e = context.payment({
      dueDate: '2026-11-30',
      letterDate: null,
      receivedAt: '2026-11-04 07:30:00',
    })
    const f = context.payment({
      dueDate: null,
      letterDate: '2026-08-01',
      dunningLevel: 1,
      docType: 'mahnung',
    })
    const names = new Map(
      Object.entries({ a, b, c, d, e, f }).map(([name, { id }]) => [id, name]),
    )
    const order = async (query: string) =>
      (await openIds(context, query)).map((id) => names.get(id))
    return { context, order }
  }

  it('sorts by due date, overdue and reminders first, by default', async () => {
    const { order } = await seed()
    expect(await order('')).toEqual(['b', 'f', 'e', 'a', 'd', 'c'])
    expect(await order('?sortierung=frist-auf')).toEqual([
      'b',
      'f',
      'e',
      'a',
      'd',
      'c',
    ])
  })

  it('sorts by due date descending, payments without one last', async () => {
    const { order } = await seed()
    expect(await order('?sortierung=frist-ab')).toEqual([
      'd',
      'a',
      'e',
      'b',
      'f',
      'c',
    ])
  })

  it('sorts by letter date, the arrival day standing in for a missing one', async () => {
    const { order } = await seed()
    expect(await order('?sortierung=briefdatum-auf')).toEqual([
      'f',
      'b',
      'a',
      'd',
      'c',
      'e',
    ])
    expect(await order('?sortierung=briefdatum-ab')).toEqual([
      'e',
      'c',
      'd',
      'a',
      'b',
      'f',
    ])
  })

  it('keeps the order with filters and rejects an unknown order', async () => {
    const { context, order } = await seed()
    expect(
      await order('?sortierung=briefdatum-ab&von=2026-09-01&bis=2026-10-31'),
    ).toEqual(['d', 'a', 'b'])
    expect(
      (await context.send('GET', '/api/payments?sortierung=betrag')).statusCode,
    ).toBe(400)
  })

  it('returns the letter date, where it comes from, and the arrival', async () => {
    const { context } = await seed()
    // The analysis put in the arrival day for an unreadable date (uncertain).
    const standIn = context.payment({
      dueDate: '2027-01-15',
      letterDate: '2026-11-06',
      receivedAt: '2026-11-06 21:00:00',
      uncertain: ['letter_date'],
    })
    const items = (
      await context.send('GET', '/api/payments?sortierung=briefdatum-ab')
    ).json<{
      items: {
        id: number
        letterDate: string | null
        letterDateState: string
        receivedAt: string
      }[]
    }>().items
    expect(items[0]).toMatchObject({
      id: standIn.id,
      letterDate: '2026-11-06',
      letterDateState: 'eingang',
      receivedAt: '2026-11-06 21:00:00',
    })
    expect(items[1]).toMatchObject({
      letterDate: null,
      letterDateState: 'eingang',
      receivedAt: '2026-11-04 07:30:00',
    })
    expect(
      items.map(({ letterDate, letterDateState }) => [
        letterDate,
        letterDateState,
      ]),
    ).toEqual([
      ['2026-11-06', 'eingang'],
      [null, 'eingang'],
      ['2026-11-03', 'gelesen'],
      ['2026-10-05', 'gelesen'],
      ['2026-10-05', 'gelesen'],
      ['2026-09-15', 'unsicher'],
      ['2026-08-01', 'gelesen'],
    ])
  })

  it('puts the letter that arrived first first when values are equal', async () => {
    const context = await start()
    // The later payment id belongs to the letter that arrived earlier (e.g.
    // its payment came only with a new analysis).
    const late = context.payment({
      dueDate: '2026-12-10',
      letterDate: '2026-10-05',
      receivedAt: '2026-10-08 10:00:00',
    })
    const early = context.payment({
      dueDate: '2026-12-10',
      letterDate: '2026-10-05',
      receivedAt: '2026-10-07 10:00:00',
    })
    for (const sort of ['frist-auf', 'briefdatum-auf'])
      expect(await openIds(context, `?sortierung=${sort}`)).toEqual([
        early.id,
        late.id,
      ])
    for (const sort of ['frist-ab', 'briefdatum-ab'])
      expect(await openIds(context, `?sortierung=${sort}`)).toEqual([
        late.id,
        early.id,
      ])
  })
})

describe('payments from "Altbestand"', () => {
  it('opens a legacy payment and returns it in the open list', async () => {
    const context = await start()
    const { id } = context.payment({ legacy: true, status: 'altbestand' })

    const response = await context.send('POST', '/api/payments/open-legacy', {
      payload: { ids: [id] },
    })

    expect(response.statusCode).toBe(200)
    expect(response.json<unknown>()).toEqual({ ids: [id], superseded: [] })
    expect((await list(context)).items).toMatchObject([{ id, status: 'offen' }])
  })

  it('rejects opening a payment that is already open', async () => {
    const context = await start()
    const { id } = context.payment({ status: 'offen' })

    const response = await context.send('POST', '/api/payments/open-legacy', {
      payload: { ids: [id] },
    })

    expect(response.statusCode).toBe(409)
  })

  it('rejects an empty selection of payments', async () => {
    const context = await start()

    const response = await context.send('POST', '/api/payments/open-legacy', {
      payload: { ids: [] },
    })

    expect(response.statusCode).toBe(400)
  })

  it('requires a CSRF token to open a legacy payment', async () => {
    const context = await start()
    const { id } = context.payment({ legacy: true, status: 'altbestand' })

    const response = await context.send('POST', '/api/payments/open-legacy', {
      payload: { ids: [id] },
      csrf: false,
    })

    expect(response.statusCode).toBe(403)
  })

  it('lists legacy payments as completed and excludes them from the open count', async () => {
    const context = await start()
    const legacy = context.payment({ legacy: true, status: 'altbestand' })
    const open = context.payment({ status: 'offen' })

    expect((await list(context, '?ansicht=erledigt')).items).toMatchObject([
      { id: legacy.id, status: 'altbestand' },
    ])
    expect(await list(context)).toMatchObject({
      items: [{ id: open.id, status: 'offen' }],
      summary: { openCount: 1 },
    })
  })
})

describe('settling payments', () => {
  it('names the display name of the settling account, also after a rename and once the account is removed (#92)', async () => {
    const context = await start()
    const paid = context.payment()
    const renamed = await context.send('PUT', '/api/account/display-name', {
      payload: { displayName: 'Frieda Fuchs' },
    })
    expect(renamed.statusCode).toBe(200)
    expect(
      (
        await context.send('POST', '/api/payments/settle', {
          payload: {
            expected: await expectedFrom(context.send, [paid.id]),
            ids: [paid.id],
            status: 'bezahlt',
            paidAt: null,
            note: null,
          },
        })
      ).statusCode,
    ).toBe(200)
    expect((await list(context, '?ansicht=erledigt')).items).toMatchObject([
      { id: paid.id, settledBy: 'Frieda Fuchs' },
    ])
    expect(
      (await context.send('GET', `/api/payments/${paid.id}`)).json(),
    ).toMatchObject({ id: paid.id, settledBy: 'Frieda Fuchs' })

    // The payment keeps the account, not the text: a new name shows at once.
    await context.send('PUT', '/api/account/display-name', {
      payload: { displayName: 'Frieda F.' },
    })
    expect((await list(context, '?ansicht=erledigt')).items).toMatchObject([
      { id: paid.id, settledBy: 'Frieda F.' },
    ])

    // A removed account keeps its last name on what it settled.
    const second = {
      username: 'otto.o',
      password: 'synthetic-account-password-2',
    }
    expect(
      (
        await context.send('POST', '/api/accounts', {
          payload: { ...second, currentPassword: credentials.password },
        })
      ).statusCode,
    ).toBe(201)
    expect(
      (
        await context.send('DELETE', '/api/accounts/1', {
          payload: { currentPassword: credentials.password },
        })
      ).statusCode,
    ).toBe(204)
    await context.refreshToken()
    const login = await context.send('POST', '/api/auth/login', {
      payload: second,
    })
    expect(login.statusCode).toBe(200)
    await context.refreshToken()
    expect((await list(context, '?ansicht=erledigt')).items).toMatchObject([
      { id: paid.id, settledBy: 'Frieda F.' },
    ])
  })

  it('adds the username while another account has the same display name (#92)', async () => {
    const context = await start()
    const paid = context.payment()
    await context.send('PUT', '/api/account/display-name', {
      payload: { displayName: 'Frieda Fuchs' },
    })
    await context.send('POST', '/api/payments/settle', {
      payload: {
        expected: await expectedFrom(context.send, [paid.id]),
        ids: [paid.id],
        status: 'bezahlt',
        paidAt: null,
        note: null,
      },
    })
    expect(
      (
        await context.send('POST', '/api/accounts', {
          payload: {
            currentPassword: credentials.password,
            username: 'otto.o',
            password: 'synthetic-account-password-2',
            displayName: 'Frieda Fuchs',
          },
        })
      ).statusCode,
    ).toBe(201)
    expect((await list(context, '?ansicht=erledigt')).items).toMatchObject([
      { id: paid.id, settledBy: 'Frieda Fuchs (zahlung.test)' },
    ])
    expect(
      (await context.send('GET', `/api/payments/${paid.id}`)).json(),
    ).toMatchObject({ settledBy: 'Frieda Fuchs (zahlung.test)' })

    // Also while the namesake is removed: it still names its own old actions.
    expect(
      (
        await context.send('DELETE', '/api/accounts/2', {
          payload: { currentPassword: credentials.password },
        })
      ).statusCode,
    ).toBe(204)
    expect((await list(context, '?ansicht=erledigt')).items).toMatchObject([
      { id: paid.id, settledBy: 'Frieda Fuchs (zahlung.test)' },
    ])

    // A unique name again shows alone.
    await context.send('PUT', '/api/account/display-name', {
      payload: { displayName: 'Frieda F.' },
    })
    expect((await list(context, '?ansicht=erledigt')).items).toMatchObject([
      { id: paid.id, settledBy: 'Frieda F.' },
    ])
  })

  it('tells a removed account from a new one with its username and display name (#92)', async () => {
    const context = await start()
    const second = {
      username: 'otto.o',
      password: 'synthetic-account-password-2',
    }
    expect(
      (
        await context.send('POST', '/api/accounts', {
          payload: { ...second, currentPassword: credentials.password },
        })
      ).statusCode,
    ).toBe(201)
    // The first account settles as "Frieda Fuchs" and is removed.
    const paid = context.payment()
    await context.send('PUT', '/api/account/display-name', {
      payload: { displayName: 'Frieda Fuchs' },
    })
    await context.send('POST', '/api/payments/settle', {
      payload: {
        expected: await expectedFrom(context.send, [paid.id]),
        ids: [paid.id],
        status: 'bezahlt',
        paidAt: null,
        note: null,
      },
    })
    expect(
      (
        await context.send('DELETE', '/api/accounts/1', {
          payload: { currentPassword: credentials.password },
        })
      ).statusCode,
    ).toBe(204)
    await context.refreshToken()
    expect(
      (await context.send('POST', '/api/auth/login', { payload: second }))
        .statusCode,
    ).toBe(200)
    await context.refreshToken()
    // A new account takes the freed username and the same display name.
    expect(
      (
        await context.send('POST', '/api/accounts', {
          payload: {
            currentPassword: second.password,
            username: 'zahlung.test',
            password: 'synthetic-account-password-3',
            displayName: 'Frieda Fuchs',
          },
        })
      ).statusCode,
    ).toBe(201)

    expect((await list(context, '?ansicht=erledigt')).items).toMatchObject([
      { id: paid.id, settledBy: 'Frieda Fuchs (zahlung.test, entfernt)' },
    ])
  })

  it('settles five payments at once and undoes exactly these five', async () => {
    const context = await start()
    const chosen = [1, 2, 3, 4, 5].map((index) =>
      context.payment({ amountCents: index * 1000 }),
    )
    const untouched = context.payment()
    const ids = chosen.map(({ id }) => id)

    const settle = await context.send('POST', '/api/payments/settle', {
      payload: {
        expected: await expectedFrom(context.send, ids),
        ids,
        status: 'bezahlt',
        paidAt: null,
        note: 'vor PostFuchs',
      },
    })
    expect(settle.statusCode).toBe(200)
    expect(settle.json()).toEqual({ ids, settledAt: '2026-11-22 11:00:00.000' })
    expect(await openIds(context)).toEqual([untouched.id])
    const settled = await list(context, '?ansicht=erledigt')
    expect(settled.items.map(({ id }) => id).sort((a, b) => a - b)).toEqual(ids)
    expect(settled.items[0]).toMatchObject({
      status: 'bezahlt',
      paidAt: null,
      note: 'vor PostFuchs',
      settledBy: credentials.username,
    })
    // Each case of a settled payment is done.
    expect(
      context.sqlite
        .prepare(`SELECT status FROM "case" WHERE id = ?`)
        .pluck()
        .get(chosen[0]!.caseId),
    ).toBe('erledigt')

    const undo = await context.send('POST', '/api/payments/reopen', {
      payload: { ids, settledAt: '2026-11-22 11:00:00.000' },
    })
    expect(undo.statusCode).toBe(200)
    expect(undo.json()).toEqual({ ids, superseded: [] })
    expect(await openIds(context)).toEqual([...ids, untouched.id])
    expect((await list(context, '?ansicht=erledigt')).items).toEqual([])
    expect(
      context.sqlite
        .prepare(
          `SELECT count(*) FROM payment WHERE paid_at IS NULL AND note IS NULL
             AND settled_at IS NULL AND paid_by_account_id IS NULL AND status = 'offen'`,
        )
        .pluck()
        .get(),
    ).toBe(6)
  })

  it('records payment date, note, who and when, and "nothing to pay"', async () => {
    const context = await start()
    const paid = context.payment()
    const debit = context.payment()
    expect(
      (
        await context.send('POST', '/api/payments/settle', {
          payload: {
            expected: await expectedFrom(context.send, [paid.id]),
            ids: [paid.id],
            status: 'bezahlt',
            paidAt: '2026-11-20',
            note: '  Online-Banking  ',
          },
        })
      ).statusCode,
    ).toBe(200)
    expect(
      (
        await context.send('POST', '/api/payments/settle', {
          payload: {
            expected: await expectedFrom(context.send, [debit.id]),
            ids: [debit.id],
            status: 'nicht_zu_bezahlen',
            paidAt: null,
            note: 'Lastschrift',
          },
        })
      ).statusCode,
    ).toBe(200)
    const rows = context.sqlite
      .prepare(
        `SELECT p.status, p.paid_at AS paidAt, p.note, p.settled_at AS settledAt,
           a.username FROM payment p JOIN user_account a ON a.id = p.paid_by_account_id
         ORDER BY p.id`,
      )
      .all()
    // The fixed clock of start(), stored in UTC.
    const settledAt = '2026-11-22 11:00:00.000'
    expect(rows).toEqual([
      {
        status: 'bezahlt',
        paidAt: '2026-11-20',
        note: 'Online-Banking',
        settledAt,
        username: credentials.username,
      },
      {
        status: 'nicht_zu_bezahlen',
        paidAt: null,
        note: 'Lastschrift',
        settledAt,
        username: credentials.username,
      },
    ])
  })

  it('changes nothing when one payment is no longer open', async () => {
    const context = await start()
    const open = context.payment()
    const superseded = context.payment({ status: 'ersetzt' })
    const paid = context.payment({ status: 'bezahlt', paidAt: '2026-11-01' })

    // Each payment's own current stamp: only its status refuses the action.
    const seen = await expectedFrom(context.send, [
      open.id,
      superseded.id,
      paid.id,
    ])
    const stampOf = (id: number) =>
      seen.find((entry) => entry.id === id)?.stamp ?? seen[0]!.stamp
    for (const ids of [
      [open.id, superseded.id],
      [open.id, paid.id],
      [open.id, 999],
    ]) {
      const response = await context.send('POST', '/api/payments/settle', {
        payload: {
          expected: ids.map((id) => ({ id, stamp: stampOf(id) })),
          ids,
          status: 'bezahlt',
          paidAt: null,
          note: null,
        },
      })
      expect(response.statusCode).toBe(409)
    }
    expect(await openIds(context)).toEqual([open.id])
    // Undo only reopens settled payments, and all of them or none.
    const undo = await context.send('POST', '/api/payments/reopen', {
      payload: { ids: [paid.id, open.id], settledAt: null },
    })
    expect(undo.statusCode).toBe(409)
    expect(
      context.sqlite
        .prepare('SELECT status FROM payment WHERE id = ?')
        .pluck()
        .get(paid.id),
    ).toBe('bezahlt')
  })

  it('rejects invalid input, a future payment date, and requests without CSRF token or session', async () => {
    const context = await start()
    const open = context.payment()
    const base = {
      ids: [open.id],
      status: 'bezahlt',
      paidAt: null,
      note: null,
      expected: await expectedFrom(context.send, [open.id]),
    }
    for (const payload of [
      { ...base, ids: [] },
      { ...base, ids: [open.id, open.id] },
      { ...base, status: 'offen' },
      { ...base, paidAt: '2026-11-31' },
      { ...base, status: 'nicht_zu_bezahlen', paidAt: '2026-11-20' },
      { ...base, note: 'x'.repeat(501) },
      { ...base, extra: true },
    ]) {
      const response = await context.send('POST', '/api/payments/settle', {
        payload,
      })
      expect(response.statusCode, JSON.stringify(payload)).toBe(400)
    }
    const future = await context.send('POST', '/api/payments/settle', {
      payload: { ...base, paidAt: '2026-11-23' },
    })
    expect(future.statusCode).toBe(400)
    expect(future.json()).toEqual({
      code: 'future-payment-date',
      message: 'Das Zahlungsdatum darf nicht in der Zukunft liegen.',
    })
    expect(
      (
        await context.send('POST', '/api/payments/settle', {
          payload: base,
          csrf: false,
        })
      ).statusCode,
    ).toBe(403)
    for (const [method, url] of [
      ['GET', '/api/payments'],
      ['GET', `/api/payments/${open.id}`],
      ['POST', '/api/payments/settle'],
      ['POST', '/api/payments/reopen'],
    ] as const) {
      const response = await context.send(method, url, {
        payload: method === 'POST' ? base : undefined,
        signedIn: false,
      })
      expect(response.statusCode, url).toBe(401)
    }
    expect(await openIds(context)).toEqual([open.id])
  })
})

describe('payment details', () => {
  it('passes amount, IBAN, recipient and reference on unchanged and marks uncertain fields', async () => {
    const context = await start()
    const { id, documentId } = context.payment({
      amountCents: 12845,
      recipient: 'Stadtwerke Muster GmbH',
      iban: 'DE89370400440532013000',
      referenceText: 'RE-2026-0815 Kd 4711',
      uncertain: ['payment.iban', 'payment.due_date', 'sender_name'],
    })
    const response = await context.send('GET', `/api/payments/${id}`)
    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({
      id,
      documentId,
      amountCents: 12845,
      currency: 'EUR',
      recipient: 'Stadtwerke Muster GmbH',
      iban: 'DE89370400440532013000',
      invalidIban: null,
      referenceText: 'RE-2026-0815 Kd 4711',
      uncertain: ['iban', 'due_date'],
    })
    const invalid = context.payment({
      iban: null,
      invalidIban: 'DE89 3704 0044 0532 0130 01',
    })
    expect(
      (await context.send('GET', `/api/payments/${invalid.id}`)).json(),
    ).toMatchObject({ iban: null, invalidIban: 'DE89 3704 0044 0532 0130 01' })
    expect((await context.send('GET', '/api/payments/999')).statusCode).toBe(
      404,
    )
    expect((await context.send('GET', '/api/payments/abc')).statusCode).toBe(
      404,
    )
  })
})

describe('protection against paying twice', () => {
  it('points to a paid payment of the same sender with the same invoice number', async () => {
    const context = await start()
    const paid = context.payment({
      invoiceNumber: 'RE-2026-0815',
      status: 'bezahlt',
      paidAt: '2026-10-10',
    })
    // Another case, other amount, number written differently.
    const second = context.payment({
      invoiceNumber: 're 2026/0815',
      amountCents: 4321,
    })
    const otherNumber = context.payment({ invoiceNumber: 'RE-2026-0816' })
    const otherSender = context.payment({
      sender: 'Wasserverband Beispiel',
      invoiceNumber: 'RE-2026-0815',
    })

    const items = (await list(context)).items
    const byId = (id: number) => items.find((item) => item.id === id)!
    expect(byId(second.id).duplicates).toEqual([
      expect.objectContaining({
        paymentId: paid.id,
        documentId: paid.documentId,
        paidAt: '2026-10-10',
      }),
    ])
    expect(byId(otherNumber.id).duplicates).toEqual([])
    expect(byId(otherSender.id).duplicates).toEqual([])
    expect(
      (await context.send('GET', `/api/payments/${second.id}`)).json(),
    ).toMatchObject({ duplicates: [{ paymentId: paid.id }] })
  })

  it('points to a paid payment with the same amount and payment reference', async () => {
    const context = await start()
    const paid = context.payment({
      amountCents: 4999,
      referenceText: 'Kd 4711 Abschlag Mai',
      status: 'bezahlt',
      paidAt: '2026-05-10',
    })
    const same = context.payment({
      amountCents: 4999,
      referenceText: 'KD 4711 ABSCHLAG MAI',
    })
    const otherAmount = context.payment({
      amountCents: 5000,
      referenceText: 'Kd 4711 Abschlag Mai',
    })
    const otherText = context.payment({
      amountCents: 4999,
      referenceText: 'Kd 4711 Abschlag Juni',
    })
    // "Nothing to pay" was never paid, so it is no reason to warn.
    context.payment({
      amountCents: 4999,
      referenceText: 'Kd 4711 Abschlag Juni',
      status: 'nicht_zu_bezahlen',
    })

    const items = (await list(context)).items
    const byId = (id: number) => items.find((item) => item.id === id)!
    expect(byId(same.id).duplicates.map(({ paymentId }) => paymentId)).toEqual([
      paid.id,
    ])
    expect(byId(otherAmount.id).duplicates).toEqual([])
    expect(byId(otherText.id).duplicates).toEqual([])
  })

  it('names the earlier payment of a reopened case', async () => {
    const context = await start()
    const invoice = context.payment({
      status: 'bezahlt',
      paidAt: '2026-10-20',
      letterDate: '2026-10-01',
    })
    const reminder = context.payment({
      caseId: invoice.caseId,
      letterDate: '2026-11-05',
      dunningLevel: 1,
      docType: 'mahnung',
    })
    const item = (await list(context)).items.find(
      ({ id }) => id === reminder.id,
    )!
    expect(item.reopenedAfter).toMatchObject({
      paymentId: invoice.id,
      paidAt: '2026-10-20',
    })
    // Shown once, as the reopened case, not again as a duplicate.
    expect(item.duplicates).toEqual([])
  })
})

describe('reopening', () => {
  it('names a reopened payment that a newer letter of its case supersedes', async () => {
    const context = await start()
    const invoice = context.payment({
      status: 'bezahlt',
      paidAt: '2026-10-20',
      letterDate: '2026-10-01',
    })
    const reminder = context.payment({
      caseId: invoice.caseId,
      letterDate: '2026-11-05',
      dunningLevel: 1,
    })
    const response = await context.send('POST', '/api/payments/reopen', {
      payload: { ids: [invoice.id], settledAt: null },
    })
    expect(response.json()).toEqual({
      ids: [invoice.id],
      superseded: [invoice.id],
    })
    expect(await openIds(context)).toEqual([reminder.id])
  })
})

describe('outdated undo', () => {
  it('leaves a payment alone that was reopened and settled again meanwhile', async () => {
    const context = await start()
    // Settled at 11:00:00.200 (the undo button the first account still sees)
    // and still so; the second was reopened and settled again within the
    // same second, at 11:00:00.700.
    const unchanged = context.payment({
      status: 'bezahlt',
      settledAt: '2026-11-22 11:00:00.200',
    })
    const settledAgain = context.payment({
      status: 'bezahlt',
      paidAt: '2026-11-21',
      settledAt: '2026-11-22 11:00:00.700',
    })
    const undo = (ids: number[]) =>
      context.send('POST', '/api/payments/reopen', {
        payload: { ids, settledAt: '2026-11-22 11:00:00.200' },
      })
    expect((await undo([unchanged.id, settledAgain.id])).statusCode).toBe(409)
    expect((await undo([settledAgain.id])).statusCode).toBe(409)
    expect(
      context.sqlite
        .prepare(
          'SELECT id, status, paid_at, settled_at FROM payment ORDER BY id',
        )
        .all(),
    ).toEqual([
      {
        id: unchanged.id,
        status: 'bezahlt',
        paid_at: null,
        settled_at: '2026-11-22 11:00:00.200',
      },
      {
        id: settledAgain.id,
        status: 'bezahlt',
        paid_at: '2026-11-21',
        settled_at: '2026-11-22 11:00:00.700',
      },
    ])
    expect((await undo([unchanged.id])).statusCode).toBe(200)
  })
})

describe('payments settled before settled_at existed', () => {
  it('reopens one only while it is still in that state', async () => {
    const context = await start()
    // Settled before migration 0011: no settled_at.
    const legacy = context.payment({ status: 'bezahlt', paidAt: '2026-09-01' })
    const reopen = () =>
      context.send('POST', '/api/payments/reopen', {
        payload: { ids: [legacy.id], settledAt: null },
      })
    expect((await reopen()).statusCode).toBe(200)
    // Another account settles it again: the outdated "Wieder öffnen" of the
    // old entry no longer matches.
    expect(
      (
        await context.send('POST', '/api/payments/settle', {
          payload: {
            expected: await expectedFrom(context.send, [legacy.id]),
            ids: [legacy.id],
            status: 'bezahlt',
            paidAt: '2026-11-20',
            note: 'neu',
          },
        })
      ).statusCode,
    ).toBe(200)
    expect((await reopen()).statusCode).toBe(409)
    expect(
      context.sqlite
        .prepare('SELECT status, paid_at, note, settled_at FROM payment')
        .get(),
    ).toEqual({
      status: 'bezahlt',
      paid_at: '2026-11-20',
      note: 'neu',
      settled_at: '2026-11-22 11:00:00.000',
    })
  })
})

describe('recipient placeholder', () => {
  it('marks the recipient "Unbekannt" of the analysis as uncertain', async () => {
    const context = await start()
    const { id } = context.payment({ recipient: 'Unbekannt' })
    expect(
      (await context.send('GET', `/api/payments/${id}`)).json(),
    ).toMatchObject({ recipient: 'Unbekannt', uncertain: ['recipient'] })
  })

  it('marks the sender taken as recipient as uncertain when the sender was', async () => {
    const context = await start()
    const fromSender = context.payment({
      sender: 'Wasserverband Muster',
      recipient: 'Wasserverband Muster',
      uncertain: ['sender_name'],
    })
    const named = context.payment({
      sender: 'Wasserverband Muster',
      recipient: 'Kasse Wasserverband',
      uncertain: ['sender_name'],
    })
    const certain = context.payment({
      sender: 'Wasserverband Muster',
      recipient: 'Wasserverband Muster',
    })
    const uncertain = async (id: number) =>
      (await context.send('GET', `/api/payments/${id}`)).json<{
        uncertain: string[]
      }>().uncertain
    expect(await uncertain(fromSender.id)).toEqual(['recipient'])
    expect(await uncertain(named.id)).toEqual([])
    expect(await uncertain(certain.id)).toEqual([])
  })
})

describe('cases', () => {
  it('leaves the status of a case the user created as it is', async () => {
    const context = await start()
    const own = context.payment()
    context.sqlite
      .prepare(
        `UPDATE "case" SET origin = 'user', status = 'offen' WHERE id = ?`,
      )
      .run(own.caseId)
    await context.send('POST', '/api/payments/settle', {
      payload: {
        expected: await expectedFrom(context.send, [own.id]),
        ids: [own.id],
        status: 'bezahlt',
        paidAt: null,
        note: null,
      },
    })
    expect(
      context.sqlite
        .prepare('SELECT status FROM "case" WHERE id = ?')
        .pluck()
        .get(own.caseId),
    ).toBe('offen')
  })

  it('never warns about paying twice for the earlier payments of the same case', async () => {
    const context = await start()
    const invoice = context.payment({
      invoiceNumber: 'RE-1',
      status: 'bezahlt',
      paidAt: '2026-10-05',
      letterDate: '2026-10-01',
    })
    context.payment({
      caseId: invoice.caseId,
      invoiceNumber: 'RE-1',
      status: 'bezahlt',
      paidAt: '2026-10-20',
      letterDate: '2026-10-15',
      dunningLevel: 1,
    })
    const second = context.payment({
      caseId: invoice.caseId,
      invoiceNumber: 'RE-1',
      letterDate: '2026-11-05',
      dunningLevel: 2,
    })
    const item = (await list(context)).items.find(({ id }) => id === second.id)!
    expect(item.reopenedAfter).toMatchObject({ paidAt: '2026-10-20' })
    expect(item.duplicates).toEqual([])
  })
})

describe('letters not read yet', () => {
  it('counts letters waiting for the analysis and says when the key is missing', async () => {
    // start() runs without an API key.
    const context = await start()
    context.payment()
    const insert = context.sqlite.prepare(
      `INSERT INTO document (sha256, source, original_file_name, original_path,
         ocr_status, analysis_status) VALUES (?, ?, 'x.pdf', ?, ?, ?)`,
    )
    insert.run('a'.repeat(64), 'scan', 'a/original.pdf', 'complete', 'pending')
    insert.run('b'.repeat(64), 'scan', 'b/original.pdf', 'pending', 'pending')
    // Not waiting: failed text recognition, private, done.
    insert.run('c'.repeat(64), 'scan', 'c/original.pdf', 'error', 'pending')
    insert.run(
      'd'.repeat(64),
      'privat',
      'd/original.pdf',
      'complete',
      'skipped',
    )
    insert.run('e'.repeat(64), 'scan', 'e/original.pdf', 'complete', 'complete')
    expect((await list(context)).summary).toMatchObject({
      unreadLetters: 2,
      pageLimitHeldLetters: 0,
      waitingForKey: true,
    })
  })

  it('counts page-limit holds separately and reports a missing key only for other unread letters', async () => {
    const context = await start()
    context.sqlite.exec(`
      INSERT INTO document (sha256, source, original_file_name, original_path,
        ocr_status, analysis_status, held_page_count)
      VALUES
        ('a', 'scan', 'a.pdf', 'a/original.pdf', 'pending', 'pending', 51),
        ('b', 'scan', 'b.pdf', 'b/original.pdf', 'pending', 'error', 61),
        ('c', 'privat', 'c.pdf', 'c/original.pdf', 'pending', 'skipped', 71),
        ('d', 'scan', 'd.pdf', 'd/original.pdf', 'error', 'pending', 81);
    `)
    expect((await list(context)).summary).toMatchObject({
      unreadLetters: 2,
      pageLimitHeldLetters: 2,
      waitingForKey: false,
    })

    context.sqlite.exec(`
      UPDATE document SET page_limit_released_at = '2026-11-22T10:00:00.000Z'
      WHERE sha256 = 'a'
    `)
    expect((await list(context)).summary).toMatchObject({
      unreadLetters: 2,
      pageLimitHeldLetters: 1,
      waitingForKey: true,
    })
  })
})

describe('contracts', () => {
  it('lists only open payments at the contract, for both settled statuses', async () => {
    const context = await start()
    const paid = context.payment({ amountCents: 1100 })
    const nothingToPay = context.payment({ amountCents: 2200 })
    const open = context.payment({ amountCents: 3300 })
    const contractId = Number(
      context.sqlite
        .prepare(
          `INSERT INTO contract (kind, provider_id, category)
           VALUES ('vertrag', (SELECT id FROM sender LIMIT 1), 'energie')`,
        )
        .run().lastInsertRowid,
    )
    const link = context.sqlite.prepare(
      'INSERT INTO contract_document (contract_id, document_id) VALUES (?, ?)',
    )
    for (const { documentId } of [paid, nothingToPay, open])
      link.run(contractId, documentId)

    const settle = async (id: number, status: string) =>
      (
        await context.send('POST', '/api/payments/settle', {
          payload: {
            expected: await expectedFrom(context.send, [id]),
            ids: [id],
            status,
            paidAt: null,
            note: null,
          },
        })
      ).statusCode
    expect(await settle(paid.id, 'bezahlt')).toBe(200)
    expect(await settle(nothingToPay.id, 'nicht_zu_bezahlen')).toBe(200)

    const detail = (
      await context.send('GET', `/api/contracts/${contractId}`)
    ).json<{ openPaymentCount: number; openPayments: { id: number }[] }>()
    expect(detail.openPaymentCount).toBe(1)
    expect(detail.openPayments.map((payment) => payment.id)).toEqual([open.id])

    const reopened = await context.send('POST', '/api/payments/reopen', {
      payload: { ids: [paid.id], settledAt: '2026-11-22 11:00:00.000' },
    })
    expect(reopened.statusCode).toBe(200)
    const after = (
      await context.send('GET', `/api/contracts/${contractId}`)
    ).json<{ openPayments: { id: number }[] }>()
    expect(after.openPayments.map((payment) => payment.id)).toEqual([
      paid.id,
      open.id,
    ])
  })
})

describe('reminder after a payment (#35)', () => {
  /** Invoice of 100 € paid, then a reminder of 120 € with principal 100 €. */
  async function crossed() {
    const context = await start()
    const paid = context.payment({
      invoiceNumber: 'RE-35',
      letterDate: '2026-10-01',
      amountCents: 10000,
      status: 'bezahlt',
      paidAt: '2026-10-10',
      settledAt: '2026-10-10 18:00:00.000',
    })
    const reminder = context.payment({
      caseId: paid.caseId,
      invoiceNumber: 'RE-35',
      letterDate: '2026-10-20',
      docType: 'mahnung',
      dunningLevel: 1,
      amountCents: 12000,
      principalCents: 10000,
    })
    return { context, paid, reminder }
  }

  it('confirms the suggested remainder, counts it in the total and withdraws it again', async () => {
    const { context, reminder } = await crossed()
    const url = `/api/payments/${reminder.id}/remainder`
    expect((await list(context)).summary.totals).toEqual([
      { currency: 'EUR', amountCents: 12000 },
    ])

    const confirmed = await context.send('POST', url, {
      payload: { remainderCents: 2000, basisCents: 12000 },
    })
    expect(confirmed.statusCode).toBe(200)
    expect((await list(context)).summary.totals).toEqual([
      { currency: 'EUR', amountCents: 2000 },
    ])
    const detail = await context.send('GET', `/api/payments/${reminder.id}`)
    expect(detail.json()).toMatchObject({
      amountCents: 12000,
      payableCents: 2000,
      remainder: {
        remainderCents: 2000,
        basisCents: 12000,
        confirmedAt: '2026-11-22 11:00:00.000',
        confirmedBy: 'zahlung.test',
        current: true,
      },
    })

    // The contract page shows the same amount as the to-do page.
    const contractId = Number(
      context.sqlite
        .prepare(
          `INSERT INTO contract (kind, provider_id, category)
           VALUES ('vertrag', (SELECT id FROM sender LIMIT 1), 'energie')`,
        )
        .run().lastInsertRowid,
    )
    context.sqlite
      .prepare(
        'INSERT INTO contract_document (contract_id, document_id) VALUES (?, ?)',
      )
      .run(contractId, reminder.documentId)
    const contractAmounts = async () =>
      (await context.send('GET', `/api/contracts/${contractId}`))
        .json<{ openPayments: { id: number; amountCents: number }[] }>()
        .openPayments.map(({ id, amountCents }) => [id, amountCents])
    expect(await contractAmounts()).toEqual([[reminder.id, 2000]])

    expect(
      (
        await context.send('DELETE', url, {
          payload: { stamp: detail.json<{ stamp: string }>().stamp },
        })
      ).statusCode,
    ).toBe(200)
    expect((await list(context)).summary.totals).toEqual([
      { currency: 'EUR', amountCents: 12000 },
    ])
    expect(await contractAmounts()).toEqual([[reminder.id, 12000]])
  })

  it('settles only while the amount the user saw still counts', async () => {
    const { context, reminder } = await crossed()
    const [before] = await expectedFrom(context.send, [reminder.id])
    expect(
      (
        await context.send('POST', `/api/payments/${reminder.id}/remainder`, {
          payload: { remainderCents: 2000, basisCents: 12000 },
        })
      ).statusCode,
    ).toBe(200)
    const [after] = await expectedFrom(context.send, [reminder.id])
    const settle = (expected: unknown) =>
      context.send('POST', '/api/payments/settle', {
        payload: {
          ids: [reminder.id],
          status: 'bezahlt',
          paidAt: null,
          note: null,
          expected,
        },
      })
    // The page still showed the full amount: refused, nothing changes.
    expect((await settle([before])).statusCode).toBe(409)
    // An entry for another payment than the chosen one is invalid input.
    expect(
      (
        await settle([
          {
            ...after,
            id: reminder.id + 1,
          },
        ])
      ).statusCode,
    ).toBe(400)
    expect((await list(context)).items.map(({ id }) => id)).toEqual([
      reminder.id,
    ])

    expect((await settle([after])).statusCode).toBe(200)
    expect((await list(context)).items).toEqual([])
  })

  it('refuses another value, invalid input, unknown payments and requests without CSRF token', async () => {
    const { context, paid, reminder } = await crossed()
    const url = `/api/payments/${reminder.id}/remainder`
    const other = await context.send('POST', url, {
      payload: { remainderCents: 1999, basisCents: 12000 },
    })
    expect(other.statusCode).toBe(409)
    expect(other.json()).toEqual({
      code: 'remainder-changed',
      message:
        'Die Angaben zu dieser Zahlung haben sich inzwischen geändert. Bitte lade die Seite neu und prüfe den Restbetrag noch einmal.',
    })
    for (const payload of [
      { remainderCents: 0, basisCents: 12000 },
      { remainderCents: 20.5, basisCents: 12000 },
      { remainderCents: '2000', basisCents: 12000 },
      { remainderCents: 2000, basisCents: 12000, extra: true },
      { remainderCents: 2000 },
    ])
      expect((await context.send('POST', url, { payload })).statusCode).toBe(
        400,
      )
    expect(
      (
        await context.send('POST', '/api/payments/999999/remainder', {
          payload: { remainderCents: 2000, basisCents: 12000 },
        })
      ).statusCode,
    ).toBe(404)
    // A paid payment has no remainder to confirm.
    expect(
      (
        await context.send('POST', `/api/payments/${paid.id}/remainder`, {
          payload: { remainderCents: 2000, basisCents: 12000 },
        })
      ).statusCode,
    ).toBe(409)
    expect(
      (
        await context.send('POST', url, {
          payload: { remainderCents: 2000, basisCents: 12000 },
          csrf: false,
        })
      ).statusCode,
    ).toBe(403)
    expect(
      (await context.send('DELETE', url, { csrf: false })).statusCode,
    ).toBe(403)
    expect(
      (
        await context.send('POST', url, {
          payload: { remainderCents: 2000, basisCents: 12000 },
          signedIn: false,
        })
      ).statusCode,
    ).toBe(401)
    expect((await list(context)).summary.totals).toEqual([
      { currency: 'EUR', amountCents: 12000 },
    ])
  })
})

describe('letters lead to their payments (#86)', () => {
  type LetterPayments = {
    payments: {
      id: number
      documentId: number
      status: string
      amountCents: number
      currency: string
      recipient: string
      dueDate: string | null
    }[]
  }
  async function letter(context: Context, documentId: number) {
    const response = await context.send('GET', `/api/documents/${documentId}`)
    expect(response.statusCode).toBe(200)
    return response.json<LetterPayments>()
  }
  async function filing(context: Context) {
    const response = await context.send('GET', '/api/documents')
    expect(response.statusCode).toBe(200)
    return new Map(
      response
        .json<{ items: { id: number; openPaymentId: number | null }[] }>()
        .items.map((item) => [item.id, item.openPaymentId]),
    )
  }

  it("shows the letter's payments in any status and the open one of its case", async () => {
    const context = await start()
    const paid = context.payment({
      letterDate: '2026-10-01',
      amountCents: 4590,
      recipient: 'Wasserwerk Beispielstadt',
      dueDate: '2026-10-15',
      status: 'bezahlt',
      paidAt: '2026-10-10',
      settledAt: '2026-10-10 18:00:00.000',
    })
    const open = context.payment({
      caseId: paid.caseId,
      letterDate: '2026-11-05',
      docType: 'mahnung',
      dunningLevel: 1,
      amountCents: 6290,
      recipient: 'Wasserwerk Beispielstadt',
      dueDate: '2026-11-30',
    })
    // Created after the open one: its own letter still lists it first.
    const superseded = context.payment({
      caseId: paid.caseId,
      letterDate: '2026-10-20',
      amountCents: 5000,
      status: 'ersetzt',
    })
    // Another case: never shown on these letters.
    const elsewhere = context.payment({ amountCents: 777 })

    expect((await letter(context, paid.documentId)).payments).toEqual([
      {
        id: paid.id,
        documentId: paid.documentId,
        status: 'bezahlt',
        amountCents: 4590,
        currency: 'EUR',
        recipient: 'Wasserwerk Beispielstadt',
        dueDate: '2026-10-15',
      },
      {
        id: open.id,
        documentId: open.documentId,
        status: 'offen',
        amountCents: 6290,
        currency: 'EUR',
        recipient: 'Wasserwerk Beispielstadt',
        dueDate: '2026-11-30',
      },
    ])
    // A superseded payment shows on its own letter, the open one after it.
    expect(
      (await letter(context, superseded.documentId)).payments.map(
        ({ id, status }) => [id, status],
      ),
    ).toEqual([
      [superseded.id, 'ersetzt'],
      [open.id, 'offen'],
    ])
    expect(
      (await letter(context, open.documentId)).payments.map(({ id }) => id),
    ).toEqual([open.id])
    expect(
      (await letter(context, elsewhere.documentId)).payments.map(
        ({ id }) => id,
      ),
    ).toEqual([elsewhere.id])

    // The filing list marks only letters with an open payment of their own.
    const marks = await filing(context)
    expect(marks.get(paid.documentId)).toBeNull()
    expect(marks.get(superseded.documentId)).toBeNull()
    expect(marks.get(open.documentId)).toBe(open.id)
    expect(marks.get(elsewhere.documentId)).toBe(elsewhere.id)
  })

  it('shows no payment for a letter without one, also in a case with only settled payments', async () => {
    const context = await start()
    const settled = context.payment({ status: 'nicht_zu_bezahlen' })
    const legacy = context.payment({ status: 'altbestand', legacy: true })
    const withoutPayment = Number(
      context.sqlite
        .prepare(
          `INSERT INTO document (sha256, source, original_file_name, original_path,
             case_id, ocr_status, analysis_status)
           VALUES (?, 'scan', 'ohne-zahlung.pdf', '2026/11/99/original.pdf', ?,
             'complete', 'complete')`,
        )
        .run('f'.repeat(64), settled.caseId).lastInsertRowid,
    )
    expect((await letter(context, withoutPayment)).payments).toEqual([])
    expect(
      (await letter(context, legacy.documentId)).payments.map(
        ({ id, status }) => [id, status],
      ),
    ).toEqual([[legacy.id, 'altbestand']])
    const marks = await filing(context)
    expect(marks.get(withoutPayment)).toBeNull()
    expect(marks.get(settled.documentId)).toBeNull()
    expect(marks.get(legacy.documentId)).toBeNull()
  })

  it('shows the confirmed remainder of a reminder, as on the to-do page', async () => {
    const context = await start()
    const paid = context.payment({
      invoiceNumber: 'RE-86',
      letterDate: '2026-10-01',
      amountCents: 10000,
      status: 'bezahlt',
      paidAt: '2026-10-10',
      settledAt: '2026-10-10 18:00:00.000',
    })
    const reminder = context.payment({
      caseId: paid.caseId,
      invoiceNumber: 'RE-86',
      letterDate: '2026-10-20',
      docType: 'mahnung',
      dunningLevel: 1,
      amountCents: 12000,
      principalCents: 10000,
    })
    const amounts = async () =>
      (await letter(context, reminder.documentId)).payments.map(
        ({ id, amountCents }) => [id, amountCents],
      )
    expect(await amounts()).toEqual([[reminder.id, 12000]])
    const confirmed = await context.send(
      'POST',
      `/api/payments/${reminder.id}/remainder`,
      { payload: { remainderCents: 2000, basisCents: 12000 } },
    )
    expect(confirmed.statusCode).toBe(200)
    expect(await amounts()).toEqual([[reminder.id, 2000]])
  })
})
