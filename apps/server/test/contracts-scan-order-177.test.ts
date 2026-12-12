import { asc, eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import type { Extraction } from '../src/analysis/extraction-schema.js'
import { requestReanalysis } from '../src/analysis/index.js'
import { mergeContracts, updateContract } from '../src/contracts/queries.js'
import { contractDocuments, contracts } from '../src/db/schema.js'
import { analysisFixture } from './analysis-fixture.js'
import { message } from './fake-anthropic.js'
import { letters } from './letters/letters.js'

// Invented letters only (see letters/letters.ts): one insurance contract,
// HR-998877, read from three letters of the same provider (#177).
const policy: Extraction = letters.versicherung.expected
const contract = policy.contract!

const withoutDetails = {
  ...contract,
  premium_amount: null,
  end_date: null,
  notice_period: null,
  next_premium_change: null,
}

// January names all four details, February names newer ones, March names none.
const january: Extraction = {
  ...policy,
  letter_date: '2026-01-10',
  contract: {
    ...withoutDetails,
    premium_amount: '9.90',
    end_date: '2026-06-30',
    notice_period: '3 Monate zum Ablauf',
    next_premium_change: '2026-04-01',
  },
}
const february: Extraction = {
  ...policy,
  letter_date: '2026-02-10',
  contract: {
    ...withoutDetails,
    premium_amount: '12.50',
    end_date: '2027-06-30',
    notice_period: '1 Monat zum Ablauf',
    next_premium_change: '2027-04-01',
  },
}
const march: Extraction = {
  ...policy,
  letter_date: '2026-03-10',
  contract: withoutDetails,
}
const undated: Extraction = {
  ...policy,
  letter_date: null,
  contract: {
    ...withoutDetails,
    notice_period: '3 Monate zum Ablauf',
    end_date: '2026-06-30',
  },
}

const orders: [string, Extraction[]][] = [
  ['January, February, March', [january, february, march]],
  ['January, March, February', [january, march, february]],
  ['February, January, March', [february, january, march]],
  ['February, March, January', [february, march, january]],
  ['March, January, February', [march, january, february]],
  ['March, February, January', [march, february, january]],
]

type Fixture = ReturnType<typeof analysisFixture>

function allContracts(f: Fixture) {
  return f.db.select().from(contracts).orderBy(asc(contracts.id)).all()
}

async function analyse(f: Fixture, reply: Extraction) {
  f.fake.replies.push(message(reply))
  expect(await f.worker.runOnce()).toBe(1)
}

async function scan(
  f: Fixture,
  reply: Extraction,
  overrides?: Parameters<Fixture['seed']>[1],
) {
  const letter = f.seed(letters.versicherung, overrides)
  await analyse(f, reply)
  return letter
}

describe('contract details come from the newest letter that names them, whatever the scan order (#177)', () => {
  it.each(orders)('%s', async (_name, order) => {
    const f = analysisFixture()
    for (const reply of order) await scan(f, reply)
    expect(allContracts(f)).toMatchObject([
      {
        contractNumber: 'HR-998877',
        premiumCents: 1250,
        endDate: '2027-06-30',
        noticePeriod: '1 Monat zum Ablauf',
        nextPremiumChange: '2027-04-01',
      },
    ])
  })

  it('carries the source date of an adopted notice period through a merge', async () => {
    const f = analysisFixture()
    await scan(f, march)
    await scan(f, {
      ...february,
      contract_number: 'HR-998878',
      contract: {
        ...withoutDetails,
        contract_number: 'HR-998878',
        notice_period: '1 Monat zum Ablauf',
      },
    })
    const before = allContracts(f)
    const [target, source] = before
    expect(before).toMatchObject([
      { contractNumber: 'HR-998877', noticePeriod: null },
      {
        contractNumber: 'HR-998878',
        noticePeriod: '1 Monat zum Ablauf',
        fieldDates: { notice_period: '2026-02-10' },
      },
    ])

    expect(mergeContracts(f.sqlite, target!.id, source!.id)).toBe('ok')
    expect(allContracts(f)).toMatchObject([
      {
        id: target!.id,
        noticePeriod: '1 Monat zum Ablauf',
        fieldDates: { notice_period: '2026-02-10' },
      },
    ])

    const older = await scan(f, january)
    expect(
      f.db
        .select()
        .from(contractDocuments)
        .where(eq(contractDocuments.documentId, older.id))
        .all(),
    ).toEqual([{ contractId: target!.id, documentId: older.id, origin: 'ai' }])
    expect(allContracts(f)).toMatchObject([
      {
        id: target!.id,
        noticePeriod: '1 Monat zum Ablauf',
        fieldDates: { notice_period: '2026-02-10' },
      },
    ])
  })

  it('preserves a manually edited notice period and takes the newer term end', async () => {
    const f = analysisFixture()
    await scan(f, january)
    const [created] = allContracts(f)
    expect(
      updateContract(f.sqlite, created!.id, {
        noticePeriod: '6 Wochen zum Monatsende',
      }),
    ).toBe('ok')

    await scan(f, {
      ...policy,
      letter_date: '2026-05-10',
      contract: {
        ...withoutDetails,
        notice_period: '1 Monat zum Ablauf',
        end_date: '2028-06-30',
      },
    })

    expect(allContracts(f)).toMatchObject([
      {
        id: created!.id,
        userFields: ['notice_period'],
        noticePeriod: '6 Wochen zum Monatsende',
        endDate: '2028-06-30',
        fieldDates: { end_date: '2026-05-10' },
      },
    ])
  })

  it('uses the newest other letter for legacy details and dates their replacements', async () => {
    const f = analysisFixture()
    await scan(f, january)
    await scan(f, march)
    const [created] = allContracts(f)
    f.sqlite
      .prepare("UPDATE contract SET field_dates = '{}' WHERE id = ?")
      .run(created!.id)

    await scan(f, february)
    expect(allContracts(f)).toEqual([
      expect.objectContaining({
        id: created!.id,
        premiumCents: 990,
        premiumInterval: 'monatlich',
        endDate: '2026-06-30',
        noticePeriod: '3 Monate zum Ablauf',
        nextPremiumChange: '2026-04-01',
        fieldDates: {},
      }),
    ])

    await scan(f, {
      ...policy,
      letter_date: '2026-04-10',
      contract: {
        ...withoutDetails,
        premium_amount: '149.90',
        premium_interval: 'jährlich',
        end_date: '2029-06-30',
        notice_period: '2 Monate zum Ablauf',
        next_premium_change: '2029-04-01',
      },
    })
    expect(allContracts(f)).toEqual([
      expect.objectContaining({
        id: created!.id,
        premiumCents: 14990,
        premiumInterval: 'jährlich',
        endDate: '2029-06-30',
        noticePeriod: '2 Monate zum Ablauf',
        nextPremiumChange: '2029-04-01',
        fieldDates: {
          title: '2026-04-10',
          premium: '2026-04-10',
          end_date: '2026-04-10',
          notice_period: '2026-04-10',
          next_premium_change: '2026-04-10',
        },
      }),
    ])
  })

  const undatedScan = [
    undated,
    { receivedAt: '2026-01-20T09:00:00.000Z' },
  ] as const
  const datedScan = [
    {
      ...february,
      contract: { ...withoutDetails, notice_period: '1 Monat zum Ablauf' },
    },
  ] as const

  it.each([
    ['undated letter, dated letter', undatedScan, datedScan],
    ['dated letter, undated letter', datedScan, undatedScan],
  ] as const)(
    'uses the receipt day when the letter date is missing (%s)',
    async (_name, [first, firstOverrides], [second, secondOverrides]) => {
      const f = analysisFixture()
      await scan(f, first, firstOverrides)
      await scan(f, second, secondOverrides)

      expect(allContracts(f)).toMatchObject([
        {
          noticePeriod: '1 Monat zum Ablauf',
          endDate: '2026-06-30',
          fieldDates: { notice_period: '2026-02-10', end_date: '2026-01-20' },
        },
      ])
    },
  )

  it('updates a detail reread from its source letter at the same date', async () => {
    const f = analysisFixture()
    const original = await scan(f, january)
    await scan(f, march)
    expect(allContracts(f)).toMatchObject([
      {
        noticePeriod: '3 Monate zum Ablauf',
        fieldDates: { notice_period: '2026-01-10' },
      },
    ])

    expect(requestReanalysis(f.db, original.id)).toBe(true)
    await analyse(f, {
      ...january,
      contract: {
        ...january.contract!,
        notice_period: '6 Wochen zum Monatsende',
      },
    })

    expect(allContracts(f)).toMatchObject([
      {
        noticePeriod: '6 Wochen zum Monatsende',
        fieldDates: { notice_period: '2026-01-10' },
      },
    ])
  })
})

describe('premium and interval come from the same letter (#177)', () => {
  // January: 10.00 monthly. February: 120.00 without an interval.
  const monthly: Extraction = {
    ...policy,
    letter_date: '2026-01-10',
    contract: {
      ...withoutDetails,
      premium_amount: '10.00',
      premium_interval: 'monatlich',
    },
  }
  const withoutInterval: Extraction = {
    ...policy,
    letter_date: '2026-02-10',
    contract: {
      ...withoutDetails,
      premium_amount: '120.00',
      premium_interval: null,
    },
  }
  // March: only an interval, no amount.
  const intervalOnly: Extraction = {
    ...policy,
    letter_date: '2026-03-10',
    contract: {
      ...withoutDetails,
      premium_amount: null,
      premium_interval: 'jährlich',
    },
  }
  it.each([
    ['January, February', [monthly, withoutInterval]],
    ['February, January', [withoutInterval, monthly]],
    ['February, March', [withoutInterval, intervalOnly]],
    ['March, February', [intervalOnly, withoutInterval]],
  ] as const)('%s', async (_name, order) => {
    const f = analysisFixture()
    for (const reply of order) await scan(f, reply)
    expect(allContracts(f)).toMatchObject([
      { premiumCents: 12000, premiumInterval: null },
    ])
  })
})
