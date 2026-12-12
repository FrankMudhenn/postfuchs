import { asc, eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import type { Extraction } from '../src/analysis/extraction-schema.js'
import { requestReanalysis } from '../src/analysis/index.js'
import { mergeContracts, updateContract } from '../src/contracts/queries.js'
import { contracts, documents } from '../src/db/schema.js'
import { analysisFixture } from './analysis-fixture.js'
import { message } from './fake-anthropic.js'
import { letters } from './letters/letters.js'

const policy: Extraction = letters.versicherung.expected

function letter(
  date: string,
  details: Partial<NonNullable<Extraction['contract']>> = {},
): Extraction {
  return {
    ...policy,
    letter_date: date,
    contract: {
      ...policy.contract!,
      title: null,
      premium_amount: null,
      premium_interval: null,
      ...details,
    },
  }
}

const monthlyTen = letter('2026-03-01', {
  premium_amount: '10.00',
  premium_interval: 'monatlich',
})
const monthlyTwelve = letter('2026-03-01', {
  premium_amount: '12.00',
  premium_interval: 'monatlich',
})
const april = letter('2026-04-01', {
  premium_amount: '14.00',
  premium_interval: 'monatlich',
})

type Fixture = ReturnType<typeof analysisFixture>

function allContracts(f: Fixture) {
  return f.db.select().from(contracts).orderBy(asc(contracts.id)).all()
}

async function analyse(f: Fixture, reply: Extraction) {
  f.fake.replies.push(message(reply))
  expect(await f.worker.runOnce()).toBe(1)
}

async function scan(f: Fixture, reply: Extraction) {
  const document = f.seed(letters.versicherung)
  await analyse(f, reply)
  return document
}

describe('same-date contract readings (#239.1)', () => {
  it.each([
    ['10 then 12', monthlyTen, monthlyTwelve, 1200],
    ['12 then 10', monthlyTwelve, monthlyTen, 1000],
  ] as const)(
    'takes the last premium and flags it (%s)',
    async (_name, first, second, premiumCents) => {
      const f = analysisFixture()
      await scan(f, first)
      await scan(f, second)

      expect(allContracts(f)).toMatchObject([
        {
          premiumCents,
          premiumInterval: 'monatlich',
          uncertainFields: ['premium'],
        },
      ])
    },
  )

  it('takes the last notice period and flags it', async () => {
    const f = analysisFixture()
    await scan(f, letter('2026-03-01', { notice_period: '3 Monate' }))
    await scan(f, letter('2026-03-01', { notice_period: '6 Wochen' }))

    expect(allContracts(f)).toMatchObject([
      { noticePeriod: '6 Wochen', uncertainFields: ['notice_period'] },
    ])
  })

  it('flags a changed interval at the same amount and clears the flag for a newer premium', async () => {
    const f = analysisFixture()
    await scan(f, monthlyTen)
    await scan(
      f,
      letter('2026-03-01', {
        premium_amount: '10.00',
        premium_interval: 'jährlich',
      }),
    )
    expect(allContracts(f)).toMatchObject([
      {
        premiumCents: 1000,
        premiumInterval: 'jährlich',
        uncertainFields: ['premium'],
      },
    ])

    await scan(f, april)
    expect(allContracts(f)).toMatchObject([
      { premiumCents: 1400, premiumInterval: 'monatlich', uncertainFields: [] },
    ])
  })

  it('counts a same-date letter in the trash even with a newer letter attached', async () => {
    const f = analysisFixture()
    const original = await scan(f, monthlyTen)
    await scan(f, letter('2026-04-01'))
    f.db
      .update(documents)
      .set({ deletedAt: '2026-11-22T10:00:00.000Z' })
      .where(eq(documents.id, original.id))
      .run()

    await scan(f, monthlyTwelve)
    expect(allContracts(f)).toMatchObject([
      { premiumCents: 1200, uncertainFields: ['premium'] },
    ])
  })

  it('leaves equal premiums unflagged', async () => {
    const f = analysisFixture()
    await scan(f, monthlyTen)
    await scan(f, monthlyTen)

    expect(allContracts(f)).toMatchObject([
      { premiumCents: 1000, premiumInterval: 'monatlich', uncertainFields: [] },
    ])
  })

  it.each([
    ['March then April', monthlyTen, april],
    ['April then March', april, monthlyTen],
  ] as const)(
    'keeps the newer premium without a flag (%s)',
    async (_name, first, second) => {
      const f = analysisFixture()
      await scan(f, first)
      await scan(f, second)

      expect(allContracts(f)).toMatchObject([
        { premiumCents: 1400, uncertainFields: [] },
      ])
    },
  )

  it('leaves a changed premium from the only letter unflagged on reanalysis', async () => {
    const f = analysisFixture()
    const original = await scan(f, monthlyTen)

    expect(requestReanalysis(f.db, original.id)).toBe(true)
    await analyse(f, monthlyTwelve)

    expect(allContracts(f)).toMatchObject([
      { premiumCents: 1200, uncertainFields: [] },
    ])
  })

  it('preserves a manually edited premium without flagging it', async () => {
    const f = analysisFixture()
    await scan(f, monthlyTen)
    const [created] = allContracts(f)
    expect(
      updateContract(f.sqlite, created!.id, {
        premiumCents: 1600,
        premiumInterval: 'jährlich',
      }),
    ).toBe('ok')

    await scan(f, monthlyTwelve)
    await scan(f, monthlyTen)

    expect(allContracts(f)).toMatchObject([
      { premiumCents: 1600, premiumInterval: 'jährlich', uncertainFields: [] },
    ])
  })
})

describe('contract title comes from the newest letter that names it (#239.3)', () => {
  const january = letter('2026-01-10', { title: 'Hausrat Komfort' })
  const february = letter('2026-02-10', { title: 'Hausrat Plus' })
  const march = letter('2026-03-10')

  it.each([
    ['January, February, March', january, february, march],
    ['January, March, February', january, march, february],
    ['February, January, March', february, january, march],
    ['February, March, January', february, march, january],
    ['March, January, February', march, january, february],
    ['March, February, January', march, february, january],
  ] as const)('%s', async (_name, first, second, third) => {
    const f = analysisFixture()
    for (const reply of [first, second, third]) await scan(f, reply)

    expect(allContracts(f)).toMatchObject([
      {
        title: 'Hausrat Plus',
        fieldDates: { title: '2026-02-10' },
        uncertainFields: [],
      },
    ])
  })

  it('takes the last title at the same date without flagging it', async () => {
    const f = analysisFixture()
    await scan(f, january)
    await scan(f, letter('2026-01-10', { title: 'Hausrat Basis' }))

    expect(allContracts(f)).toMatchObject([
      {
        title: 'Hausrat Basis',
        fieldDates: { title: '2026-01-10' },
        uncertainFields: [],
      },
    ])
  })

  it('uses the newest other letter for a title without a stored date', async () => {
    const f = analysisFixture()
    await scan(f, january)
    await scan(f, march)
    const [created] = allContracts(f)
    f.sqlite
      .prepare("UPDATE contract SET field_dates = '{}' WHERE id = ?")
      .run(created!.id)

    await scan(f, february)
    expect(allContracts(f)).toMatchObject([
      { title: 'Hausrat Komfort', fieldDates: {}, uncertainFields: [] },
    ])
  })

  it('preserves a manually edited title without flagging it', async () => {
    const f = analysisFixture()
    await scan(f, january)
    const [created] = allContracts(f)
    expect(
      updateContract(f.sqlite, created!.id, { title: 'Meine Hausrat' }),
    ).toBe('ok')

    await scan(f, february)
    await scan(f, letter('2026-04-10', { title: 'Hausrat Extra' }))

    expect(allContracts(f)).toMatchObject([
      {
        title: 'Meine Hausrat',
        fieldDates: { title: '2026-01-10' },
        uncertainFields: [],
      },
    ])
  })

  it('carries the source date of an adopted title through a merge', async () => {
    const f = analysisFixture()
    await scan(f, march)
    await scan(
      f,
      letter('2026-02-10', {
        contract_number: 'HR-998878',
        title: 'Hausrat Plus',
      }),
    )
    const before = allContracts(f)
    expect(before).toMatchObject([
      { title: null },
      { title: 'Hausrat Plus', fieldDates: { title: '2026-02-10' } },
    ])
    const [target, source] = before

    expect(mergeContracts(f.sqlite, target!.id, source!.id)).toBe('ok')
    expect(allContracts(f)).toMatchObject([
      {
        title: 'Hausrat Plus',
        fieldDates: { title: '2026-02-10' },
        uncertainFields: [],
      },
    ])
  })
})
