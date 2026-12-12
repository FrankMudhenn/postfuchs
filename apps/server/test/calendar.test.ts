import { describe, expect, it } from 'vitest'
import {
  addDays,
  atLocalTime,
  localToday,
  setTimeZone,
} from '../src/calendar.js'

describe('addDays', () => {
  it('counts calendar days across month and year ends, leap days and clock changes', () => {
    expect(addDays('2026-11-22', 3)).toBe('2026-11-25')
    expect(addDays('2026-11-28', 7)).toBe('2026-12-05')
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29')
    // Summer time ends on 25 October 2026 and starts on 28 March 2027.
    expect(addDays('2026-10-24', 1)).toBe('2026-10-25')
    expect(addDays('2026-10-25', 1)).toBe('2026-10-26')
    expect(addDays('2027-03-27', 1)).toBe('2027-03-28')
    expect(addDays('2027-03-28', 3)).toBe('2027-03-31')
  })
})

describe('atLocalTime', () => {
  it.each([
    ['2026-12-03', 14, 30, '2026-12-03T13:30:00.000Z'],
    ['2026-07-01', 9, 15, '2026-07-01T07:15:00.000Z'],
    ['2026-03-29', 2, 30, '2026-03-29T01:30:00.000Z'],
    ['2026-10-25', 2, 30, '2026-10-25T01:30:00.000Z'],
  ])(
    'converts Berlin wall time on %s at %i:%i to %s',
    (day, hour, minute, expected) => {
      setTimeZone('Europe/Berlin')
      expect(atLocalTime(day, hour, minute).toISOString()).toBe(expected)
    },
  )
})

describe('localToday', () => {
  // The process time zone does not count (#84); time-zone.test.ts checks
  // that with the process in New York.
  it('takes the day in Berlin, just before and after midnight', () => {
    setTimeZone('Europe/Berlin')
    // 23:30 UTC is 00:30 the next day in Berlin (winter time).
    expect(localToday(new Date('2026-11-22T23:30:00.000Z'))).toBe('2026-11-23')
    expect(localToday(new Date('2026-11-22T22:59:00.000Z'))).toBe('2026-11-22')
    // Summer time: midnight in Berlin is 22:00 UTC.
    expect(localToday(new Date('2026-07-01T22:30:00.000Z'))).toBe('2026-07-02')
  })
})
