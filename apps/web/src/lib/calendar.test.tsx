import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  formatServerTime,
  instantOf,
  setServerTimeZone,
  today,
  wallClockOf,
} from './calendar'
import { formatTime } from './ingestion'

describe('server calendar', () => {
  beforeEach(() => setServerTimeZone('Europe/Berlin'))
  afterEach(() => setServerTimeZone('Europe/Berlin'))

  it('shows the last scan on the server clock in Berlin and New York', () => {
    const instant = '2026-11-22T23:05:00Z'
    expect(formatTime(instant)).toBe('23.11.2026, 00:05')
    setServerTimeZone('America/New_York')
    expect(formatTime(instant)).toBe('22.11.2026, 18:05')
  })

  it('throws for an unreadable scan timestamp', () => {
    expect(() => formatTime('unreadable')).toThrow(RangeError)
  })

  it('falls back to the device clock when the server zone is unknown', () => {
    // A device zone that is neither the earlier server zone nor UTC.
    const deviceZone = process.env.TZ
    process.env.TZ = 'Asia/Tokyo'
    try {
      setServerTimeZone('Gibt/Es/Nicht')
      expect(
        formatServerTime(new Date('2026-11-22T23:05:00Z'), {
          dateStyle: 'medium',
          timeStyle: 'short',
        }),
      ).toBe('23.11.2026, 08:05')
    } finally {
      if (deviceZone === undefined) delete process.env.TZ
      else process.env.TZ = deviceZone
    }
  })

  it.each([
    ['2026-11-23T22:59:00Z', '2026-11-23', '23:59'],
    ['2026-11-23T23:00:00Z', '2026-11-24', '00:00'],
    ['2026-07-01T21:59:00Z', '2026-07-01', '23:59'],
    ['2026-07-01T22:00:00Z', '2026-07-02', '00:00'],
  ])('shows the Berlin wall clock for %s', (utc, date, time) => {
    expect(wallClockOf(new Date(utc))).toEqual({ date, time })
  })

  it('updates the wall clock and day when the server uses New York time', () => {
    setServerTimeZone('America/New_York')
    const instant = new Date('2026-11-24T03:30:00Z')
    expect(wallClockOf(instant)).toEqual({ date: '2026-11-23', time: '22:30' })
    expect(today(instant)).toBe('2026-11-23')
  })

  it.each([
    ['2026-11-24', '00:00', '2026-11-23T23:00:00.000Z'],
    ['2026-07-02', '00:00', '2026-07-01T22:00:00.000Z'],
    ['2026-03-29', '02:30', '2026-03-29T01:30:00.000Z'],
    ['2026-10-25', '02:30', '2026-10-25T01:30:00.000Z'],
    ['2026-11-23', '', null],
    ['', '09:00', null],
  ])('converts the Berlin date %j and time %j to UTC', (date, time, utc) => {
    expect(instantOf(date, time)).toBe(utc)
  })

  it('matches the calendar export for both clock changes in New York', () => {
    setServerTimeZone('America/New_York')

    const instant = instantOf('2026-03-08', '02:30')
    expect(instant).not.toBeNull()
    expect.soft(instant).toBe('2026-03-08T07:30:00.000Z')
    expect.soft(wallClockOf(new Date(instant!))).toEqual({
      date: '2026-03-08',
      time: '03:30',
    })
    expect(instantOf('2026-11-01', '01:30')).toBe('2026-11-01T06:30:00.000Z')
  })
})
