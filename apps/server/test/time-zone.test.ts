import { expectedFrom, expectedFor } from './payment-seen-fixture.js'
// Days of points in time in one fixed time zone (#84) and the arrival day
// marked as standing in for a missing letter date (#90).
//
// Europe/Berlin is UTC+1 in winter and UTC+2 in summer. In 2026 the clocks
// go forward on Sunday 2026-03-29 at 01:00 UTC and back on Sunday 2026-10-25
// at 01:00 UTC (EU rule: last Sunday of March and October). So local
// midnight is 23:00 UTC in winter and 22:00 UTC in summer; 2026-03-29 has 23
// hours and 2026-10-25 has 25.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
} from 'vitest'
import { buildApp } from '../src/app.js'
import {
  atLocalHour,
  dayOfStored,
  knownTimeZone,
  localToday,
  setTimeZone,
} from '../src/calendar.js'
import { ConfigError, loadConfig } from '../src/config.js'
import { listPayments, settlePayments } from '../src/payments/queries.js'
import { userAccounts } from '../src/db/schema.js'
import { analysisFixture } from './analysis-fixture.js'
import { apiClient } from './api-client.js'
import { message } from './fake-anthropic.js'
import { tempEnvironment } from './fixtures.js'
import { letters } from './letters/letters.js'

// The process runs in another zone on purpose: nothing may depend on it.
// New York is behind UTC, so its day near Berlin's midnight is the UTC day.
const processZone = process.env.TZ
beforeAll(() => {
  process.env.TZ = 'America/New_York'
})
afterAll(() => {
  if (processZone === undefined) delete process.env.TZ
  else process.env.TZ = processZone
})

describe('the day of a stored point in time', () => {
  it.each([
    // Winter: midnight in Berlin is 23:00 UTC.
    ['2026-01-14 22:59:59', '2026-01-14'],
    ['2026-01-14 23:00:00', '2026-01-15'],
    // Summer: midnight in Berlin is 22:00 UTC.
    ['2026-07-14 21:59:59', '2026-07-14'],
    ['2026-07-14 22:00:00', '2026-07-15'],
    // Clocks go forward on 2026-03-29: it starts at 23:00 UTC the day before
    // and ends at 22:00 UTC.
    ['2026-03-28 22:59:59', '2026-03-28'],
    ['2026-03-28 23:00:00', '2026-03-29'],
    ['2026-03-29 21:59:59', '2026-03-29'],
    ['2026-03-29 22:00:00', '2026-03-30'],
    // Clocks go back on 2026-10-25: it starts at 22:00 UTC the day before
    // and ends at 23:00 UTC.
    ['2026-10-24 21:59:59', '2026-10-24'],
    ['2026-10-24 22:00:00', '2026-10-25'],
    ['2026-10-25 22:59:59', '2026-10-25'],
    ['2026-10-25 23:00:00', '2026-10-26'],
  ])('%s UTC is %s in Berlin', (stored, day) => {
    setTimeZone('Europe/Berlin')
    expect(dayOfStored(stored)).toBe(day)
  })

  it('reads every form the server stores', () => {
    setTimeZone('Europe/Berlin')
    // SQLite's CURRENT_TIMESTAMP, JavaScript with milliseconds, ISO.
    expect(dayOfStored('2026-01-14 23:30:00')).toBe('2026-01-15')
    expect(dayOfStored('2026-01-14 23:30:00.123')).toBe('2026-01-15')
    expect(dayOfStored('2026-01-14T23:30:00.000Z')).toBe('2026-01-15')
    // 00:30 at UTC+2 is 22:30 UTC, still 23:30 on the 14th in Berlin.
    expect(dayOfStored('2026-01-15T00:30:00+02:00')).toBe('2026-01-14')
    // A bare day has no time to convert.
    expect(dayOfStored('2026-01-14')).toBe('2026-01-14')
    // Any other form keeps its leading day rather than losing it.
    expect(dayOfStored('2026-01-14 23:30 UTC')).toBe('2026-01-14')
    expect(dayOfStored('gestern')).toBeNull()
  })

  it('follows the configured zone', () => {
    setTimeZone('America/New_York')
    onTestFinished(() => setTimeZone('Europe/Berlin'))
    // 03:30 UTC is still the evening before in New York (UTC-5).
    expect(dayOfStored('2026-01-15 03:30:00')).toBe('2026-01-14')
    expect(localToday(new Date('2026-01-15T03:30:00.000Z'))).toBe('2026-01-14')
  })

  it('counts today from the same day boundaries', () => {
    setTimeZone('Europe/Berlin')
    expect(localToday(new Date('2026-10-25T22:59:59.000Z'))).toBe('2026-10-25')
    expect(localToday(new Date('2026-10-25T23:00:00.000Z'))).toBe('2026-10-26')
  })
})

describe('POSTFUCHS_TIME_ZONE', () => {
  it('is Europe/Berlin unless set, also when set empty', () => {
    expect(loadConfig(tempEnvironment()).timeZone).toBe('Europe/Berlin')
    expect(
      loadConfig({ ...tempEnvironment(), POSTFUCHS_TIME_ZONE: '' }).timeZone,
    ).toBe('Europe/Berlin')
  })

  it('takes a known zone as the time zone database writes it', () => {
    expect(
      loadConfig({ ...tempEnvironment(), POSTFUCHS_TIME_ZONE: 'Europe/Vienna' })
        .timeZone,
    ).toBe('Europe/Vienna')
  })

  // TZ in docker-compose.yml gets the same value: the C library does not
  // know "europe/vienna" or "europe/kyiv" (an alias the runtime may turn
  // into Europe/Kiev) and reads "+01:00" as one hour behind UTC.
  it.each(['europe/vienna', 'europe/kyiv', '+01:00'])(
    'refuses %s, which logs and helper programs would read differently',
    (zone) => {
      expect(() =>
        loadConfig({ ...tempEnvironment(), POSTFUCHS_TIME_ZONE: zone }),
      ).toThrow(
        'POSTFUCHS_TIME_ZONE ist keine bekannte Zeitzone (zum Beispiel Europe/Berlin).',
      )
    },
  )

  it('takes only zones the tzdata of the system has, as TZ does', () => {
    const zoneinfo = mkdtempSync(join(tmpdir(), 'postfuchs-zoneinfo-'))
    onTestFinished(() => rmSync(zoneinfo, { recursive: true, force: true }))
    mkdirSync(join(zoneinfo, 'Europe'))
    writeFileSync(join(zoneinfo, 'UTC'), 'erfunden')
    writeFileSync(join(zoneinfo, 'Europe', 'Berlin'), 'erfunden')
    const tzdir = process.env.TZDIR
    process.env.TZDIR = zoneinfo
    onTestFinished(() => {
      if (tzdir === undefined) delete process.env.TZDIR
      else process.env.TZDIR = tzdir
    })
    expect(knownTimeZone('Europe/Berlin')).toBe('Europe/Berlin')
    expect(knownTimeZone('Europe/Vienna')).toBeUndefined()
  })

  it('stops the start for an unknown zone', () => {
    const load = () =>
      loadConfig({
        ...tempEnvironment(),
        POSTFUCHS_TIME_ZONE: 'Europe/Atlantis',
      })
    expect(load).toThrow(ConfigError)
    expect(load).toThrow(
      'POSTFUCHS_TIME_ZONE ist keine bekannte Zeitzone (zum Beispiel Europe/Berlin).',
    )
  })
})

const credentials = {
  username: 'zeitzone.test',
  password: 'synthetic-account-password-1',
}

/** A signed-in app whose clock the test moves. */
async function start(environment: Record<string, string> = {}) {
  const config = loadConfig({ ...tempEnvironment(), ...environment })
  let clock = new Date('2026-01-14T12:00:00.000Z')
  const app = buildApp(config, { enabled: false }, { now: () => clock })
  onTestFinished(() => app.close())
  await app.ready()
  onTestFinished(() => setTimeZone('Europe/Berlin'))
  const sqlite = new Database(join(config.dataDir, 'postfuchs.sqlite'))
  onTestFinished(() => {
    sqlite.close()
  })

  const { send, session, signUp } = apiClient(app)
  await signUp(credentials.username, credentials.password, {
    setupOnly: true,
  })

  let counter = 0
  /** One letter with one open payment in its own case. */
  function payment(seed: {
    letterDate: string | null
    receivedAt: string
    dueDate?: string | null
  }) {
    counter += 1
    const caseId = Number(
      sqlite
        .prepare(`INSERT INTO "case" (title) VALUES (?)`)
        .run(`Vorgang ${counter}`).lastInsertRowid,
    )
    const documentId = Number(
      sqlite
        .prepare(
          `INSERT INTO document (sha256, source, original_file_name, original_path,
             letter_date, received_at, doc_type, case_id, ocr_status, analysis_status)
           VALUES (?, 'scan', ?, ?, ?, ?, 'rechnung', ?, 'complete', 'complete')`,
        )
        .run(
          counter.toString(16).padStart(64, '0'),
          `brief-${counter}.pdf`,
          `2026/01/${counter}/original.pdf`,
          seed.letterDate,
          seed.receivedAt,
          caseId,
        ).lastInsertRowid,
    )
    const id = Number(
      sqlite
        .prepare(
          `INSERT INTO payment (case_id, document_id, amount_cents, currency,
             recipient, due_date, status)
           VALUES (?, ?, 1000, 'EUR', 'Stadtwerke Muster GmbH', ?, 'offen')`,
        )
        .run(caseId, documentId, seed.dueDate ?? null).lastInsertRowid,
    )
    return { id, documentId }
  }

  return {
    sqlite,
    send,
    session,
    payment,
    setClock: (iso: string) => {
      clock = new Date(iso)
    },
  }
}

type Item = {
  id: number
  documentId: number
  overdue: boolean
  letterDate: string | null
}

async function items(
  context: Awaited<ReturnType<typeof start>>,
  query = '',
): Promise<Item[]> {
  const response = await context.send('GET', `/api/payments${query}`)
  expect(response.statusCode).toBe(200)
  return response.json<{ items: Item[] }>().items
}

describe('overdue', () => {
  it('starts at midnight in Berlin in winter', async () => {
    const context = await start()
    const { id } = context.payment({
      letterDate: '2026-01-02',
      receivedAt: '2026-01-03 09:00:00',
      dueDate: '2026-01-14',
    })
    context.setClock('2026-01-14T22:59:59.000Z')
    expect(await items(context)).toMatchObject([{ id, overdue: false }])
    context.setClock('2026-01-14T23:00:00.000Z')
    expect(await items(context)).toMatchObject([{ id, overdue: true }])
  })

  it('starts at midnight in Berlin in summer', async () => {
    const context = await start()
    const { id } = context.payment({
      letterDate: '2026-07-01',
      receivedAt: '2026-07-02 09:00:00',
      dueDate: '2026-07-14',
    })
    context.setClock('2026-07-14T21:59:59.000Z')
    expect(await items(context)).toMatchObject([{ id, overdue: false }])
    context.setClock('2026-07-14T22:00:00.000Z')
    expect(await items(context)).toMatchObject([{ id, overdue: true }])
  })

  it('starts at midnight in Berlin after the clocks went forward', async () => {
    const context = await start()
    const { id } = context.payment({
      letterDate: '2026-03-15',
      receivedAt: '2026-03-16 09:00:00',
      dueDate: '2026-03-29',
    })
    // 2026-03-29 ends at 22:00 UTC (CEST), an hour earlier than it began.
    context.setClock('2026-03-29T21:59:59.000Z')
    expect(await items(context)).toMatchObject([{ id, overdue: false }])
    context.setClock('2026-03-29T22:00:00.000Z')
    expect(await items(context)).toMatchObject([{ id, overdue: true }])
  })

  it('follows another configured zone', async () => {
    const context = await start({ POSTFUCHS_TIME_ZONE: 'America/New_York' })
    const { id } = context.payment({
      letterDate: '2026-01-02',
      receivedAt: '2026-01-03 15:00:00',
      dueDate: '2026-01-14',
    })
    // Midnight in New York (UTC-5) is 05:00 UTC.
    context.setClock('2026-01-15T04:59:59.000Z')
    expect(await items(context)).toMatchObject([{ id, overdue: false }])
    context.setClock('2026-01-15T05:00:00.000Z')
    expect(await items(context)).toMatchObject([{ id, overdue: true }])
    // The web client counts its days in the same zone.
    expect((await context.session()).timeZone).toBe('America/New_York')
  })
})

describe('the latest payment date', () => {
  it('is today in Berlin, also on the night the clocks go back', async () => {
    const context = await start()
    const { id } = context.payment({
      letterDate: '2026-10-01',
      receivedAt: '2026-10-02 09:00:00',
      dueDate: '2026-10-30',
    })
    const settle = async () =>
      context.send('POST', '/api/payments/settle', {
        expected: await expectedFrom(context.send, [id]),
        ids: [id],
        status: 'bezahlt',
        paidAt: '2026-10-26',
        note: null,
      })
    // Still 2026-10-25, 23:59:59 in Berlin (CET).
    context.setClock('2026-10-25T22:59:59.000Z')
    expect((await settle()).statusCode).toBe(400)
    // 2026-10-26 has begun in Berlin; in UTC it is still 2026-10-25.
    context.setClock('2026-10-25T23:00:00.000Z')
    expect((await settle()).statusCode).toBe(200)
  })
})

describe('sorting and filtering by letter date', () => {
  it('takes the Berlin arrival day for a letter without a date', async () => {
    const context = await start()
    // Arrived 2026-03-29 00:30 in Berlin, the night the clocks go forward.
    const undated = context.payment({
      letterDate: null,
      receivedAt: '2026-03-28 23:30:00',
    })
    // Dated the day before, scanned later.
    const dated = context.payment({
      letterDate: '2026-03-28',
      receivedAt: '2026-03-30 08:00:00',
    })
    const order = async (sort: string) =>
      (await items(context, `?sortierung=${sort}`)).map(({ id }) => id)
    expect(await order('briefdatum-auf')).toEqual([dated.id, undated.id])
    expect(await order('briefdatum-ab')).toEqual([undated.id, dated.id])
    expect(
      (await items(context, '?von=2026-03-29&bis=2026-03-29')).map(
        ({ id }) => id,
      ),
    ).toEqual([undated.id])
    expect(
      (await items(context, '?von=2026-03-28&bis=2026-03-28')).map(
        ({ id }) => id,
      ),
    ).toEqual([dated.id])
  })
})

/** An analysis fixture with an account that ticks off payments at `when`. */
function analysis() {
  const f = analysisFixture()
  const account = f.db
    .insert(userAccounts)
    .values({ username: 'muster', passwordHash: 'test', displayName: 'Muster' })
    .returning()
    .get()
  function settle(documentId: number, paidAt: string | null, when: Date) {
    const payment = f.getPayment(documentId)!
    settlePayments(
      { db: f.db, sqlite: f.sqlite },
      {
        expected: expectedFor(f.sqlite, [payment.id], when),
        ids: [payment.id],
        status: 'bezahlt',
        paidAt,
        note: null,
      },
      account.id,
      when,
    )
  }
  const open = () =>
    listPayments(f.sqlite, {}, '2026-12-31').items.map(
      ({ documentId }) => documentId,
    )
  return { f, settle, open }
}

describe('a reminder before or after the payment', () => {
  it('counts the Berlin day of ticking off, the night the clocks go forward', async () => {
    const { f, settle, open } = analysis()
    const invoice = f.seed(letters.rechnung)
    // The invoice is older than the reminders (none joins a newer claim).
    f.fake.replies.push(
      message({ ...letters.rechnung.expected, letter_date: '2026-03-02' }),
    )
    await f.worker.runOnce()
    // Ticked off without a payment date on 2026-03-30 at 00:30 in Berlin
    // (CEST); in UTC it is still 2026-03-29.
    settle(invoice.id, null, new Date('2026-03-29T22:30:00.000Z'))

    // A reminder dated that same day crossed with the payment.
    const sameDay = f.seed(letters.mahnung)
    f.fake.replies.push(
      message({ ...letters.mahnung.expected, letter_date: '2026-03-30' }),
    )
    await f.worker.runOnce()
    expect(f.getPayment(sameDay.id)).toMatchObject({ status: 'ersetzt' })
    expect(open()).toEqual([])

    // One dated the next day reopens the case.
    const later = f.seed(letters.mahnung)
    f.fake.replies.push(
      message({
        ...letters.mahnung.expected,
        letter_date: '2026-03-31',
        payment: { ...letters.mahnung.expected.payment!, dunning_level: 2 },
      }),
    )
    await f.worker.runOnce()
    expect(f.getPayment(later.id)).toMatchObject({ status: 'offen' })
    expect(open()).toEqual([later.id])
  })

  it('dates an undated reminder by its Berlin arrival day, the night the clocks go back', async () => {
    const { f, settle, open } = analysis()
    const invoice = f.seed(letters.rechnung)
    f.fake.replies.push(message(letters.rechnung.expected))
    await f.worker.runOnce()
    settle(invoice.id, '2026-10-25', new Date('2026-10-25T12:00:00.000Z'))

    // Scanned 2026-10-25 23:59:59 in Berlin (CET): the day of the payment.
    const before = f.seed(letters.mahnung, {
      receivedAt: '2026-10-25T22:59:59.000Z',
    })
    f.fake.replies.push(
      message({ ...letters.mahnung.expected, letter_date: null }),
    )
    await f.worker.runOnce()
    expect(f.getDocument(before.id)?.letterDate).toBe('2026-10-25')
    expect(f.getPayment(before.id)).toMatchObject({ status: 'ersetzt' })
    expect(open()).toEqual([])

    // Scanned at 00:00 on 2026-10-26 in Berlin, still 2026-10-25 in UTC:
    // after the payment, so it reopens the case.
    const after = f.seed(letters.mahnung, {
      receivedAt: '2026-10-25T23:00:00.000Z',
    })
    f.fake.replies.push(
      message({
        ...letters.mahnung.expected,
        letter_date: null,
        payment: { ...letters.mahnung.expected.payment!, dunning_level: 2 },
      }),
    )
    await f.worker.runOnce()
    expect(f.getDocument(after.id)?.letterDate).toBe('2026-10-26')
    expect(f.getPayment(after.id)).toMatchObject({ status: 'offen' })
    expect(open()).toEqual([after.id])
  })
})

describe('follow-ups (#87)', () => {
  // Since #104 a follow-up is a task of its note.
  type Todo = {
    tasks: { note: { id: number }; dueOn: string; overdue: boolean }[]
  }

  async function note(
    context: Awaited<ReturnType<typeof start>>,
    documentId: number,
    followUp: Record<string, unknown>,
  ) {
    return context.send('POST', '/api/notes', {
      documentId,
      kind: 'notiz',
      text: 'Erfundene Notiz',
      followUp,
    })
  }

  async function followUpOn(
    context: Awaited<ReturnType<typeof start>>,
    documentId: number,
  ) {
    const response = await context.send(
      'GET',
      `/api/documents/${documentId}/history`,
    )
    expect(response.statusCode).toBe(200)
    return response.json<{ entries: { followUp: { on: string } | null }[] }>()
      .entries[0]?.followUp?.on
  }

  async function due(context: Awaited<ReturnType<typeof start>>) {
    const response = await context.send('GET', '/api/payments')
    expect(response.statusCode).toBe(200)
    return response.json<Todo>().tasks.map(({ note, dueOn, overdue }) => ({
      noteId: note.id,
      on: dueOn,
      overdue,
    }))
  }

  it('counts "in 1 day" from the Berlin day, the night the clocks go forward', async () => {
    const context = await start()
    const before = context.payment({
      letterDate: '2026-03-02',
      receivedAt: '2026-03-03 09:00:00',
    })
    const after = context.payment({
      letterDate: '2026-03-02',
      receivedAt: '2026-03-03 09:00:00',
    })
    // 23:59:59 on 2026-03-28 in Berlin (CET).
    context.setClock('2026-03-28T22:59:59.000Z')
    expect(
      (await note(context, before.documentId, { inDays: 1 })).statusCode,
    ).toBe(201)
    expect(await followUpOn(context, before.documentId)).toBe('2026-03-29')
    // 00:30 on 2026-03-29 in Berlin, still the 28th in UTC.
    context.setClock('2026-03-28T23:30:00.000Z')
    expect(
      (await note(context, after.documentId, { inDays: 1 })).statusCode,
    ).toBe(201)
    expect(await followUpOn(context, after.documentId)).toBe('2026-03-30')
  })

  it('refuses a past day from midnight in Berlin, the night the clocks go back', async () => {
    const context = await start()
    const { documentId } = context.payment({
      letterDate: '2026-10-02',
      receivedAt: '2026-10-03 09:00:00',
    })
    // 2026-10-25 begins at 22:00 UTC the day before (CEST).
    context.setClock('2026-10-24T22:00:00.000Z')
    const late = await note(context, documentId, { on: '2026-10-24' })
    expect(late.statusCode).toBe(400)
    expect(late.json<{ message: string }>().message).toBe(
      'Die Wiedervorlage darf nicht in der Vergangenheit liegen.',
    )
    expect(late.json().code).toBe('follow-up-past')
    context.setClock('2026-10-24T21:59:59.000Z')
    expect(
      (await note(context, documentId, { on: '2026-10-24' })).statusCode,
    ).toBe(201)
  })

  it('is due and overdue from midnight in Berlin, in winter and in summer', async () => {
    const context = await start()
    const winter = context.payment({
      letterDate: '2026-01-02',
      receivedAt: '2026-01-03 09:00:00',
    })
    context.setClock('2026-01-14T12:00:00.000Z')
    const winterNote = (
      await note(context, winter.documentId, { on: '2026-01-15' })
    ).json<{ id: number }>().id
    context.setClock('2026-01-14T22:59:59.000Z')
    expect(await due(context)).toEqual([])
    context.setClock('2026-01-14T23:00:00.000Z')
    expect(await due(context)).toEqual([
      { noteId: winterNote, on: '2026-01-15', overdue: false },
    ])
    context.setClock('2026-01-15T23:00:00.000Z')
    expect(await due(context)).toEqual([
      { noteId: winterNote, on: '2026-01-15', overdue: true },
    ])

    const summer = context.payment({
      letterDate: '2026-07-02',
      receivedAt: '2026-07-03 09:00:00',
    })
    context.setClock('2026-07-14T12:00:00.000Z')
    const summerNote = (
      await note(context, summer.documentId, { on: '2026-07-15' })
    ).json<{ id: number }>().id
    const summerOnly = async () =>
      (await due(context)).filter(({ noteId }) => noteId === summerNote)
    context.setClock('2026-07-14T21:59:59.000Z')
    expect(await summerOnly()).toEqual([])
    context.setClock('2026-07-14T22:00:00.000Z')
    expect(await summerOnly()).toEqual([
      { noteId: summerNote, on: '2026-07-15', overdue: false },
    ])
    context.setClock('2026-07-15T21:59:59.000Z')
    expect(await summerOnly()).toEqual([
      { noteId: summerNote, on: '2026-07-15', overdue: false },
    ])
    context.setClock('2026-07-15T22:00:00.000Z')
    expect(await summerOnly()).toEqual([
      { noteId: summerNote, on: '2026-07-15', overdue: true },
    ])
  })
})

describe('the Berlin arrival day of an undated letter', () => {
  it('filters follow-ups by it', async () => {
    const context = await start()
    // 00:30 on 2026-03-29 in Berlin, still the 28th in UTC.
    const { documentId } = context.payment({
      letterDate: null,
      receivedAt: '2026-03-28 23:30:00',
    })
    context.setClock('2026-04-01T10:00:00.000Z')
    const created = await context.send('POST', '/api/notes', {
      documentId,
      kind: 'notiz',
      text: 'Erfundene Notiz',
      followUp: { on: '2026-04-01' },
    })
    expect(created.statusCode).toBe(201)
    const noteIds = async (query: string) => {
      const response = await context.send('GET', `/api/payments${query}`)
      expect(response.statusCode).toBe(200)
      return response
        .json<{ tasks: { note: { id: number } }[] }>()
        .tasks.map(({ note }) => note.id)
    }
    const id = created.json<{ id: number }>().id
    expect(await noteIds('?von=2026-03-29&bis=2026-03-29')).toEqual([id])
    expect(await noteIds('?bis=2026-03-28')).toEqual([])
  })

  it('stays with a paid payment once its letter is in the trash', async () => {
    const context = await start()
    const { id, documentId } = context.payment({
      letterDate: null,
      receivedAt: '2026-03-28 23:30:00',
    })
    context.sqlite
      .prepare(
        `UPDATE payment SET status = 'bezahlt', paid_at = '2026-04-01',
           settled_at = '2026-04-01 10:00:00' WHERE id = ?`,
      )
      .run(id)
    context.setClock('2026-04-02T10:00:00.000Z')
    const moved = await context.send('POST', '/api/trash', {
      ids: [documentId],
    })
    expect(moved.statusCode).toBe(200)
    expect(await items(context, '?ansicht=erledigt')).toMatchObject([
      { id, letterDate: '2026-03-29' },
    ])
  })
})

describe('transfers (#93)', () => {
  function withSender(
    context: Awaited<ReturnType<typeof start>>,
    documentId: number,
  ) {
    const senderId = Number(
      context.sqlite
        .prepare(
          `INSERT INTO sender (name, normalized_name)
           VALUES ('Stadtwerke Muster', 'stadtwerke muster') RETURNING id`,
        )
        .pluck()
        .get(),
    )
    context.sqlite
      .prepare('UPDATE document SET sender_id = ? WHERE id = ?')
      .run(senderId, documentId)
    return senderId
  }

  it('count a transfer without a date in the year of the Berlin arrival day', async () => {
    const context = await start()
    // 00:30 on 2026-01-01 in Berlin, still 2025 in UTC.
    const { id, documentId } = context.payment({
      letterDate: null,
      receivedAt: '2025-12-31 23:30:00',
    })
    const senderId = withSender(context, documentId)
    context.setClock('2026-01-14T12:00:00.000Z')
    const settled = await context.send('POST', '/api/payments/settle', {
      ids: [id],
      status: 'bezahlt',
      paidAt: null,
      note: null,
      expected: await expectedFrom(context.send, [id]),
      transfer: { amountCents: 1000, iban: null },
    })
    expect(settled.statusCode, settled.body).toBe(200)
    const sender = await context.send('GET', `/api/senders/${senderId}`)
    expect(sender.statusCode).toBe(200)
    expect(
      sender
        .json<{ history: { yearTotals: { year: string }[] } }>()
        .history.yearTotals.map(({ year }) => year),
    ).toEqual(['2026'])
  })

  it('orders covered payments by letter date or Berlin arrival day', async () => {
    const context = await start()
    const a = context.payment({
      letterDate: '2026-03-11',
      receivedAt: '2026-03-11 08:00:00',
    })
    const b = context.payment({
      letterDate: null,
      receivedAt: '2026-03-10 08:00:00',
    })
    const c = context.payment({
      letterDate: '2026-03-12',
      receivedAt: '2026-03-12 08:00:00',
    })
    const d = context.payment({
      letterDate: null,
      receivedAt: '2026-03-11 23:30:00',
    })
    const senderId = withSender(context, a.documentId)
    const assignSender = context.sqlite.prepare(
      'UPDATE document SET sender_id = ? WHERE id = ?',
    )
    for (const { documentId } of [b, c, d]) {
      assignSender.run(senderId, documentId)
    }

    const ids = [a.id, b.id, c.id, d.id]
    context.setClock('2026-03-13T12:00:00.000Z')
    const settled = await context.send('POST', '/api/payments/settle', {
      ids,
      status: 'bezahlt',
      paidAt: null,
      note: null,
      expected: await expectedFrom(context.send, ids),
      transfer: { amountCents: 4000, iban: null },
    })
    expect(settled.statusCode, settled.body).toBe(200)
    const sender = await context.send('GET', `/api/senders/${senderId}`)
    expect(sender.statusCode).toBe(200)
    const { transfers } = sender.json<{
      history: { transfers: { payments: { paymentId: number }[] }[] }
    }>().history
    // UTC days would give B, A, D, C; undated letters last would give A, C, B, D.
    expect(
      transfers.map(({ payments }) =>
        payments.map(({ paymentId }) => paymentId),
      ),
    ).toEqual([[b.id, a.id, c.id, d.id]])
  })

  it('refuse a payment date after today in Berlin, from midnight on', async () => {
    const context = await start()
    const { documentId } = context.payment({
      letterDate: '2026-01-02',
      receivedAt: '2026-01-03 09:00:00',
    })
    const senderId = withSender(context, documentId)
    const enter = () =>
      context.send('POST', '/api/transfers', {
        requestId: 'c3afc65399a44b43b12bdec50ec651a8',
        senderId,
        amountCents: 1000,
        paidAt: '2026-01-15',
        note: null,
      })
    context.setClock('2026-01-14T22:59:59.000Z')
    const early = await enter()
    expect(early.statusCode).toBe(400)
    expect(early.json<{ message: string }>().message).toBe(
      'Das Zahlungsdatum darf nicht in der Zukunft liegen.',
    )
    expect(early.json().code).toBe('future-payment-date')
    context.setClock('2026-01-14T23:00:00.000Z')
    expect((await enter()).statusCode).toBe(200)
  })
})

describe('the hour of the daily backup', () => {
  it.each([
    // Winter (CET, UTC+1) and summer (CEST, UTC+2).
    ['2026-11-23', 3, '2026-11-23T02:00:00.000Z'],
    ['2026-07-14', 3, '2026-07-14T01:00:00.000Z'],
    // 2026-03-29: the clocks jump from 02:00 to 03:00, so 02:00 is 03:00.
    ['2026-03-29', 1, '2026-03-29T00:00:00.000Z'],
    ['2026-03-29', 2, '2026-03-29T01:00:00.000Z'],
    ['2026-03-29', 3, '2026-03-29T01:00:00.000Z'],
    // 2026-10-25: 02:00 to 03:00 comes twice; the second time counts.
    ['2026-10-25', 0, '2026-10-24T22:00:00.000Z'],
    ['2026-10-25', 2, '2026-10-25T01:00:00.000Z'],
    ['2026-10-25', 3, '2026-10-25T02:00:00.000Z'],
  ])("%s at %i o'clock in Berlin is %s", (day, hour, instant) => {
    setTimeZone('Europe/Berlin')
    expect(atLocalHour(day, hour).toISOString()).toBe(instant)
  })

  it('follows the configured zone', () => {
    setTimeZone('America/New_York')
    onTestFinished(() => setTimeZone('Europe/Berlin'))
    expect(atLocalHour('2026-01-15', 3).toISOString()).toBe(
      '2026-01-15T08:00:00.000Z',
    )
  })

  // West of UTC the clocks change too. New York: forward on 2026-03-08 at
  // 02:00 EST (07:00 UTC), back on 2026-11-01 at 02:00 EDT (06:00 UTC).
  it.each([
    ['America/New_York', '2026-03-08', 2, '2026-03-08T07:00:00.000Z'],
    ['America/New_York', '2026-03-08', 3, '2026-03-08T07:00:00.000Z'],
    ['America/New_York', '2026-11-01', 1, '2026-11-01T06:00:00.000Z'],
    ['America/New_York', '2026-11-01', 2, '2026-11-01T07:00:00.000Z'],
    // Santiago goes from -04 to -03 at midnight on 2026-09-06, so that day
    // has no 00:00 and starts at 01:00 (04:00 UTC).
    ['America/Santiago', '2026-09-06', 0, '2026-09-06T04:00:00.000Z'],
    ['America/Santiago', '2026-09-07', 0, '2026-09-07T03:00:00.000Z'],
  ])("in %s, %s at %i o'clock is %s", (zone, day, hour, instant) => {
    setTimeZone(zone)
    onTestFinished(() => setTimeZone('Europe/Berlin'))
    expect(atLocalHour(day, hour).toISOString()).toBe(instant)
  })
})

describe('the arrival day standing in for a missing letter date (#90)', () => {
  function states(f: ReturnType<typeof analysis>['f']) {
    return listPayments(f.sqlite, {}, '2026-12-31')
      .items.map(({ documentId, letterDate, letterDateState }) => ({
        documentId,
        letterDate,
        letterDateState,
      }))
      .sort((a, b) => (a.documentId ?? 0) - (b.documentId ?? 0))
  }

  it('is the Berlin day of arrival and marked as such', async () => {
    const { f } = analysis()
    // 2026-07-15 00:30 in Berlin (CEST).
    const undated = f.seed(letters.rechnung, {
      receivedAt: '2026-07-14T22:30:00.000Z',
    })
    f.fake.replies.push(
      message({ ...letters.rechnung.expected, letter_date: null }),
    )
    await f.worker.runOnce()
    expect(f.getDocument(undated.id)).toMatchObject({
      letterDate: '2026-07-15',
      letterDateFromArrival: true,
    })
    expect(states(f)).toEqual([
      {
        documentId: undated.id,
        letterDate: '2026-07-15',
        letterDateState: 'eingang',
      },
    ])
  })

  it('keeps a letter really dated on its arrival day and read uncertainly apart', async () => {
    const { f } = analysis()
    // Arrived 2026-01-15 08:00 in Berlin and dated that day, read unsure.
    const unsure = f.seed(letters.rechnung, {
      receivedAt: '2026-01-15T07:00:00.000Z',
    })
    f.fake.replies.push(
      message({
        ...letters.rechnung.expected,
        letter_date: '2026-01-15',
        uncertain_fields: ['letter_date'],
      }),
    )
    await f.worker.runOnce()
    expect(f.getDocument(unsure.id)).toMatchObject({
      letterDate: '2026-01-15',
      letterDateFromArrival: false,
    })
    expect(states(f)).toEqual([
      {
        documentId: unsure.id,
        letterDate: '2026-01-15',
        letterDateState: 'unsicher',
      },
    ])
  })

  it('is no longer the arrival day once the user types a date', async () => {
    const context = await start()
    const { documentId } = context.payment({
      letterDate: null,
      receivedAt: '2026-01-14 23:30:00',
    })
    // As the analysis leaves it: the Berlin arrival day put in and marked.
    context.sqlite
      .prepare(
        `UPDATE document SET letter_date = '2026-01-15',
           uncertain_fields = '["letter_date"]', letter_date_from_arrival = 1
         WHERE id = ?`,
      )
      .run(documentId)
    const letter = async () =>
      (await context.send('GET', `/api/documents/${documentId}`)).json<{
        letterDate: string | null
        letterDateState: string
      }>()
    const mark = () =>
      context.sqlite
        .prepare('SELECT letter_date_from_arrival FROM document WHERE id = ?')
        .pluck()
        .get(documentId)
    expect(await letter()).toMatchObject({
      letterDate: '2026-01-15',
      letterDateState: 'eingang',
    })
    expect(
      (
        await context.send('PATCH', `/api/documents/${documentId}`, {
          letterDate: '2026-01-15',
        })
      ).statusCode,
    ).toBe(200)
    expect(await letter()).toMatchObject({
      letterDate: '2026-01-15',
      letterDateState: 'gelesen',
    })
    // The same day, now typed by the user: no longer the stand-in.
    expect(mark()).toBe(0)
  })

  it('stays empty and is not uncertain once the user emptied it, the Berlin arrival day placing the letter (#109)', async () => {
    const { f } = analysis()
    // An invoice dated 2026-10-26: a reminder from before that day cannot
    // belong to its claim.
    const invoice = f.seed(letters.rechnung)
    f.fake.replies.push(
      message({ ...letters.rechnung.expected, letter_date: '2026-10-26' }),
    )
    await f.worker.runOnce()

    // The user emptied the reminder's date. Scanned at 00:00 on 2026-10-26
    // in Berlin (CET), still 2026-10-25 in UTC: not before the invoice. The
    // date the analysis reads (before the invoice) does not count.
    const emptied = f.seed(letters.mahnung, {
      receivedAt: '2026-10-25T23:00:00.000Z',
      letterDate: null,
      userFields: ['letter_date'],
    })
    f.fake.replies.push(
      message({
        ...letters.mahnung.expected,
        letter_date: '2026-10-20',
        uncertain_fields: ['letter_date'],
      }),
    )
    await f.worker.runOnce()
    const document = f.getDocument(emptied.id)
    expect(document).toMatchObject({
      letterDate: null,
      letterDateFromArrival: null,
    })
    expect(document?.uncertainFields).not.toContain('letter_date')
    expect(document?.caseId).not.toBeNull()
    expect(document?.caseId).toBe(f.getDocument(invoice.id)?.caseId)
  })

  it('places a letter with an emptied date before a younger invoice by its Berlin arrival day, at midnight (#109)', async () => {
    const { f } = analysis()
    const invoice = f.seed(letters.rechnung)
    f.fake.replies.push(
      message({ ...letters.rechnung.expected, letter_date: '2026-10-26' }),
    )
    await f.worker.runOnce()

    // Scanned 2026-10-25 23:59 in Berlin (CET): a day before the invoice, so
    // the reminder cannot belong to it.
    const emptied = f.seed(letters.mahnung, {
      receivedAt: '2026-10-25T22:59:00.000Z',
      letterDate: null,
      userFields: ['letter_date'],
    })
    f.fake.replies.push(
      message({ ...letters.mahnung.expected, letter_date: '2026-10-28' }),
    )
    await f.worker.runOnce()
    const cases = f.sqlite
      .prepare('SELECT id, case_id AS caseId FROM document ORDER BY id')
      .all() as { id: number; caseId: number | null }[]
    expect(cases).toHaveLength(2)
    expect(cases[0]!.caseId).not.toBeNull()
    expect(cases[1]!.caseId).not.toBeNull()
    expect(cases[1]!.caseId).not.toBe(cases[0]!.caseId)
    expect(f.getDocument(emptied.id)?.letterDate).toBeNull()
    expect(f.getDocument(invoice.id)?.letterDate).toBe('2026-10-26')
  })

  it('never takes the arrival day of a letter with an emptied date as proof of a copy (#109)', async () => {
    const { f } = analysis()
    // A yearly invoice under the same number and amount, dated 2026-10-26.
    f.seed(letters.rechnung)
    f.fake.replies.push(
      message({ ...letters.rechnung.expected, letter_date: '2026-10-26' }),
    )
    await f.worker.runOnce()

    // Next year's, its date emptied by hand, scanned 2026-10-26 08:00 in
    // Berlin: the same day, but a different due date. Not a copy.
    const emptied = f.seed(letters.rechnung, {
      receivedAt: '2026-10-26T07:00:00.000Z',
      letterDate: null,
      userFields: ['letter_date'],
    })
    f.fake.replies.push(
      message({
        ...letters.rechnung.expected,
        letter_date: '2027-10-01',
        payment: {
          ...letters.rechnung.expected.payment!,
          due_date: '2027-10-15',
        },
      }),
    )
    await f.worker.runOnce()
    const caseIds = f.sqlite
      .prepare('SELECT case_id FROM document ORDER BY id')
      .pluck()
      .all() as (number | null)[]
    expect(caseIds).toHaveLength(2)
    expect(caseIds[0]).not.toBeNull()
    expect(caseIds[1]).not.toBeNull()
    expect(caseIds[1]).not.toBe(caseIds[0])
    expect(f.getDocument(emptied.id)?.uncertainFields).not.toContain(
      'letter_date',
    )
    expect(
      f.sqlite
        .prepare(`SELECT count(*) FROM payment WHERE status = 'offen'`)
        .pluck()
        .get(),
    ).toBe(2)
  })

  it('keeps the old reading for letters analysed before the mark existed', () => {
    const { f } = analysis()
    // Analysed before #90: the analysis stored the UTC day of arrival
    // (2026-01-14 for 2026-01-14 23:30 UTC) and no mark.
    const old = f.seed(letters.rechnung, {
      receivedAt: '2026-01-14 23:30:00',
      letterDate: '2026-01-14',
      uncertainFields: ['letter_date'],
      analysisStatus: 'complete',
    })
    const dated = f.seed(letters.rechnung, {
      receivedAt: '2026-01-14 23:30:00',
      letterDate: '2026-01-12',
      uncertainFields: ['letter_date'],
      analysisStatus: 'complete',
    })
    for (const document of [old, dated]) {
      const caseId = Number(
        f.sqlite.prepare(`INSERT INTO "case" (title) VALUES ('Alt')`).run()
          .lastInsertRowid,
      )
      f.sqlite
        .prepare('UPDATE document SET case_id = ? WHERE id = ?')
        .run(caseId, document.id)
      f.sqlite
        .prepare(
          `INSERT INTO payment (case_id, document_id, amount_cents, currency,
             recipient, status)
           VALUES (?, ?, 1000, 'EUR', 'Stadtwerke Muster GmbH', 'offen')`,
        )
        .run(caseId, document.id)
    }
    expect(f.getDocument(old.id)?.letterDateFromArrival).toBeNull()
    expect(states(f)).toEqual([
      {
        documentId: old.id,
        letterDate: '2026-01-14',
        letterDateState: 'eingang',
      },
      {
        documentId: dated.id,
        letterDate: '2026-01-12',
        letterDateState: 'unsicher',
      },
    ])
  })
})
