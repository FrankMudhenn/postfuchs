import { describe, expect, it } from 'vitest'
import { standsToKeep, type Retention } from '../src/backup/retention.js'

// All expected lists below are worked out by hand from the calendar
// (Europe/Berlin: UTC+1 in winter, UTC+2 in summer), not with the code.
const berlin = 'Europe/Berlin'

function kept(
  stands: string[],
  newStand: string,
  now: string,
  retention: Retention,
) {
  const decision = standsToKeep(
    stands,
    newStand,
    new Date(now),
    retention,
    berlin,
  )
  if (decision.kind === 'hold') return 'hold'
  return [...decision.keep].sort()
}

describe('which stands stay (#254)', () => {
  // The user's backup today: one stand a day at 03:00 Berlin time.
  const fourteenDays = [
    '2026-11-23T02-00-00Z',
    '2026-11-24T02-00-00Z',
    '2026-11-25T02-00-00Z',
    '2026-11-26T02-00-00Z',
    '2026-11-27T02-00-00Z',
    '2026-11-28T02-00-00Z',
    '2026-11-29T02-00-00Z',
    '2026-11-30T02-00-00Z',
    '2026-12-01T02-00-00Z',
    '2026-12-02T02-00-00Z',
    '2026-12-03T02-00-00Z',
    '2026-12-04T02-00-00Z',
    '2026-12-05T02-00-00Z',
    '2026-12-06T02-00-00Z',
  ]

  it('keeps all 14 daily stands after switching from "14 stands" to 14 days', () => {
    expect(
      kept(fourteenDays, '2026-12-06T02-00-00Z', '2026-12-06T02:30:00Z', {
        days: 14,
        weeks: 4,
        months: 12,
        years: 3,
      }),
    ).toEqual([
      '2026-11-23T02-00-00Z',
      '2026-11-24T02-00-00Z',
      '2026-11-25T02-00-00Z',
      '2026-11-26T02-00-00Z',
      '2026-11-27T02-00-00Z',
      '2026-11-28T02-00-00Z',
      '2026-11-29T02-00-00Z',
      '2026-11-30T02-00-00Z',
      '2026-12-01T02-00-00Z',
      '2026-12-02T02-00-00Z',
      '2026-12-03T02-00-00Z',
      '2026-12-04T02-00-00Z',
      '2026-12-05T02-00-00Z',
      '2026-12-06T02-00-00Z',
    ])
  })

  it('with 7 days keeps the last week and Sunday 29 November for its week and November', () => {
    // 6 December 2026 is a Sunday; its week began on Monday 30 November.
    expect(
      kept(fourteenDays, '2026-12-06T02-00-00Z', '2026-12-06T02:30:00Z', {
        days: 7,
        weeks: 4,
        months: 12,
        years: 3,
      }),
    ).toEqual([
      '2026-11-29T02-00-00Z',
      '2026-11-30T02-00-00Z',
      '2026-12-01T02-00-00Z',
      '2026-12-02T02-00-00Z',
      '2026-12-03T02-00-00Z',
      '2026-12-04T02-00-00Z',
      '2026-12-05T02-00-00Z',
      '2026-12-06T02-00-00Z',
    ])
  })

  it('counts weeks and years across New Year', () => {
    // 1 January 2027 is a Friday: the week of Monday 28 December holds
    // 28 December to 3 January, the week before ends on Sunday 27 December.
    const stands = [
      '2026-12-27T02-00-00Z',
      '2026-12-28T02-00-00Z',
      '2026-12-29T02-00-00Z',
      '2026-12-30T02-00-00Z',
      '2026-12-31T02-00-00Z',
      '2027-01-01T02-00-00Z',
      '2027-01-02T02-00-00Z',
      '2027-01-03T02-00-00Z',
    ]
    expect(
      kept(stands, '2027-01-03T02-00-00Z', '2027-01-03T02:30:00Z', {
        days: 2,
        weeks: 2,
        months: 0,
        years: 2,
      }),
    ).toEqual([
      '2026-12-27T02-00-00Z',
      '2026-12-31T02-00-00Z',
      '2027-01-02T02-00-00Z',
      '2027-01-03T02-00-00Z',
    ])
  })

  it('takes the day in Berlin, not in UTC, at New Year', () => {
    // 23:30 UTC on 31 December is already 00:30 on 1 January in Berlin.
    expect(
      kept(
        ['2026-12-31T22-30-00Z', '2026-12-31T23-30-00Z'],
        '2027-01-01T02-00-00Z',
        '2027-01-01T02:30:00Z',
        { days: 1, weeks: 0, months: 0, years: 0 },
      ),
    ).toEqual(['2026-12-31T23-30-00Z', '2027-01-01T02-00-00Z'])
  })

  it('counts a week that crosses the end of a month once', () => {
    // Monday 31 August to Sunday 6 September 2026; summer time, so
    // 01:00 UTC is 03:00 in Berlin.
    const stands = [
      '2026-08-29T01-00-00Z',
      '2026-08-30T01-00-00Z',
      '2026-08-31T01-00-00Z',
      '2026-09-01T01-00-00Z',
      '2026-09-02T01-00-00Z',
      '2026-09-03T01-00-00Z',
      '2026-09-04T01-00-00Z',
      '2026-09-05T01-00-00Z',
      '2026-09-06T01-00-00Z',
      '2026-09-07T01-00-00Z',
      '2026-09-08T01-00-00Z',
    ]
    expect(
      kept(stands, '2026-09-08T01-00-00Z', '2026-09-08T01:30:00Z', {
        days: 1,
        weeks: 3,
        months: 2,
        years: 0,
      }),
    ).toEqual([
      '2026-08-30T01-00-00Z',
      '2026-08-31T01-00-00Z',
      '2026-09-06T01-00-00Z',
      '2026-09-08T01-00-00Z',
    ])
  })

  describe('end of summer time on Sunday 25 October 2026 (01:00 UTC)', () => {
    const stands = [
      '2026-10-24T21-30-00Z', // 24 October, 23:30 summer time
      '2026-10-24T22-30-00Z', // 25 October, 00:30 summer time
      '2026-10-25T22-30-00Z', // 25 October, 23:30 winter time
    ]
    const now = '2026-10-26T00:00:00Z'

    it('keeps all stands of the two newest Berlin days', () => {
      expect(
        kept(stands, '2026-10-25T23-30-00Z', now, {
          days: 2,
          weeks: 0,
          months: 0,
          years: 0,
        }),
      ).toEqual([
        '2026-10-24T22-30-00Z',
        '2026-10-25T22-30-00Z',
        '2026-10-25T23-30-00Z', // 26 October, 00:30 winter time
      ])
    })

    it('starts a new week at Monday midnight in winter time', () => {
      expect(
        kept(stands, '2026-10-25T23-30-00Z', now, {
          days: 1,
          weeks: 2,
          months: 0,
          years: 0,
        }),
      ).toEqual(['2026-10-25T22-30-00Z', '2026-10-25T23-30-00Z'])
    })
  })

  it('keeps every stand of a day while it counts, and only the newest of a week', () => {
    const stands = [
      '2026-12-01T02-00-00Z',
      '2026-12-02T02-00-00Z',
      '2026-12-02T09-15-00Z',
      '2026-12-02T14-40-00Z',
      '2026-12-02T14-40-00Z-2',
      '2026-12-08T02-00-00Z',
    ]
    // 9 December 2026 is a Wednesday (week of Monday 7 December).
    expect(
      kept(stands, '2026-12-09T02-00-00Z', '2026-12-09T02:30:00Z', {
        days: 2,
        weeks: 0,
        months: 0,
        years: 0,
      }),
    ).toEqual(['2026-12-08T02-00-00Z', '2026-12-09T02-00-00Z'])
    expect(
      kept(stands, '2026-12-09T02-00-00Z', '2026-12-09T02:30:00Z', {
        days: 1,
        weeks: 2,
        months: 0,
        years: 0,
      }),
    ).toEqual(['2026-12-02T14-40-00Z-2', '2026-12-09T02-00-00Z'])
    expect(
      kept(
        stands.slice(0, 5),
        '2026-12-02T14-40-00Z-2',
        '2026-12-02T15:00:00Z',
        {
          days: 1,
          weeks: 0,
          months: 0,
          years: 0,
        },
      ),
    ).toEqual([
      '2026-12-02T02-00-00Z',
      '2026-12-02T09-15-00Z',
      '2026-12-02T14-40-00Z',
      '2026-12-02T14-40-00Z-2',
    ])
  })

  it('counts only days and weeks that have a stand, so a pause removes nothing extra', () => {
    // Monday 20 July and Tuesday 1 September 2026 (week of Monday 31 August).
    const stands = [
      '2026-06-01T01-00-00Z',
      '2026-06-02T01-00-00Z',
      '2026-07-20T01-00-00Z',
    ]
    expect(
      kept(stands, '2026-09-01T01-00-00Z', '2026-09-01T01:30:00Z', {
        days: 3,
        weeks: 0,
        months: 0,
        years: 0,
      }),
    ).toEqual([
      '2026-06-02T01-00-00Z',
      '2026-07-20T01-00-00Z',
      '2026-09-01T01-00-00Z',
    ])
    expect(
      kept(stands, '2026-09-01T01-00-00Z', '2026-09-01T01:30:00Z', {
        days: 1,
        weeks: 2,
        months: 0,
        years: 0,
      }),
    ).toEqual(['2026-07-20T01-00-00Z', '2026-09-01T01-00-00Z'])
  })

  it('keeps the newest stand of each of the newest months and years', () => {
    const stands = [
      '2023-06-30T01-00-00Z',
      '2023-12-31T02-00-00Z',
      '2024-12-30T02-00-00Z',
      '2025-03-15T02-00-00Z',
      '2025-12-31T02-00-00Z',
      '2026-10-31T02-00-00Z',
      '2026-11-15T02-00-00Z',
      '2026-11-30T02-00-00Z',
    ]
    expect(
      kept(stands, '2026-12-06T02-00-00Z', '2026-12-06T02:30:00Z', {
        days: 1,
        weeks: 0,
        months: 3,
        years: 3,
      }),
    ).toEqual([
      '2024-12-30T02-00-00Z',
      '2025-12-31T02-00-00Z',
      '2026-10-31T02-00-00Z',
      '2026-11-30T02-00-00Z',
      '2026-12-06T02-00-00Z',
    ])
  })

  it('drops a stand that was only kept for its week about three weeks later', () => {
    // A letter first backed up at 03:00 on Sunday 6 December and deleted at
    // noon is only in that stand. It stays as the stand of its week (Monday
    // 30 November) until the run of Monday 28 December counts a fifth week.
    const daily = (until: number) =>
      Array.from({ length: until }, (_, index) => {
        const day = new Date(Date.UTC(2026, 10, 1 + index, 2))
        return day
          .toISOString()
          .replace(/\.\d{3}Z$/u, 'Z')
          .replaceAll(':', '-')
      })
    const defaults = { days: 7, weeks: 4, months: 12, years: 3 }
    const sunday = kept(
      daily(57),
      '2026-12-27T02-00-00Z',
      '2026-12-27T02:30:00Z',
      defaults,
    )
    expect(sunday).toContain('2026-12-06T02-00-00Z')
    const monday = kept(
      daily(58),
      '2026-12-28T02-00-00Z',
      '2026-12-28T02:30:00Z',
      defaults,
    )
    expect(monday).not.toContain('2026-12-06T02-00-00Z')
    expect(monday).toContain('2026-12-13T02-00-00Z')
  })

  describe('removes nothing while a time cannot be right', () => {
    const every = { days: 1, weeks: 0, months: 0, years: 0 }

    it('a stand from the future (clock was ahead)', () => {
      expect(
        kept(
          ['2036-01-01T00-00-00Z', '2026-12-05T02-00-00Z'],
          '2026-12-06T02-00-00Z',
          '2026-12-06T02:30:00Z',
          every,
        ),
      ).toBe('hold')
    })

    it('a stand newer than the new one, though not later than now', () => {
      expect(
        kept(
          ['2026-12-06T02-03-00Z', '2026-12-05T02-00-00Z'],
          '2026-12-06T02-00-00Z',
          '2026-12-06T02:05:00Z',
          every,
        ),
      ).toBe('hold')
    })

    it('the new stand itself more than ten minutes after now', () => {
      expect(
        kept(
          ['2026-12-05T02-00-00Z'],
          '2026-12-06T02-20-00Z',
          '2026-12-06T02:05:00Z',
          every,
        ),
      ).toBe('hold')
    })

    it('but not a few minutes ahead', () => {
      expect(
        kept(
          ['2026-12-05T02-00-00Z'],
          '2026-12-06T02-10-00Z',
          '2026-12-06T02:05:00Z',
          every,
        ),
      ).toEqual(['2026-12-06T02-10-00Z'])
    })

    it('a stand named after a day that does not exist', () => {
      expect(
        kept(
          ['2026-02-30T00-00-00Z', '2026-12-05T02-00-00Z'],
          '2026-12-06T02-00-00Z',
          '2026-12-06T02:30:00Z',
          every,
        ),
      ).toBe('hold')
    })

    it('a stand whose name is no real date', () => {
      expect(
        kept(
          ['2026-13-01T00-00-00Z', '2026-12-05T02-00-00Z'],
          '2026-12-06T02-00-00Z',
          '2026-12-06T02:30:00Z',
          every,
        ),
      ).toBe('hold')
    })
  })

  it('always keeps a superset of the newest N stands, for many made-up backups', () => {
    // Fixed seed: the same backups on every run (mulberry32).
    let seed = 254
    const random = () => {
      seed = (seed + 0x6d2b79f5) | 0
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
    const pick = (below: number) => Math.floor(random() * below)
    const name = (time: number) =>
      new Date(time)
        .toISOString()
        .replace(/\.\d{3}Z$/u, 'Z')
        .replaceAll(':', '-')
    const start = Date.parse('2024-01-01T00:00:00Z')
    const span = 3 * 365 * 24 * 3600_000

    for (let round = 0; round < 500; round++) {
      const times = new Set<number>()
      const count = 1 + pick(60)
      for (let index = 0; index < count; index++)
        times.add(start + pick(span / 60_000) * 60_000)
      const newest = Math.max(...times)
      const newStand = name(newest + 60_000)
      const stands = [...times].map(name)
      const days = 1 + pick(30)
      const retention = {
        days,
        weeks: pick(7),
        months: pick(16),
        years: pick(5),
      }
      const decision = standsToKeep(
        stands,
        newStand,
        new Date(newest + 120_000),
        retention,
        berlin,
      )
      expect(decision.kind).toBe('keep')
      if (decision.kind !== 'keep') continue
      // The rule before #254: the newest N stands, the new one first.
      // Sorted by the numbers the names were made from, not by the code.
      const newestTimes = [...times].sort((first, second) => second - first)
      const before = [newStand, ...newestTimes.map(name)].slice(0, days)
      for (const stand of before) expect(decision.keep.has(stand)).toBe(true)
      expect(decision.keep.size).toBeGreaterThanOrEqual(1)
      expect(decision.keep.has(newStand)).toBe(true)
    }
  })
})
