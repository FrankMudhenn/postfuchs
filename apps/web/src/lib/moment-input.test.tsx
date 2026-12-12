import { describe, expect, it } from 'vitest'
import { formatDate, parseDate, parseTime } from './moment-input'

const timeFormatError =
  'Bitte gib die Uhrzeit als vier Ziffern ein, zum Beispiel 0930.'
const timeRangeError =
  'Diese Uhrzeit gibt es nicht. Möglich ist 00:00 bis 23:59.'
const dateFormatError =
  'Bitte gib das Datum als TT.MM.JJJJ ein, zum Beispiel 23.11.2026.'
const dateRangeError = 'Diesen Tag gibt es nicht.'

describe('parseTime', () => {
  it.each([
    ['0930', '09:30'],
    ['930', '09:30'],
    ['9:30', '09:30'],
    ['9.30', '09:30'],
    ['9,30', '09:30'],
    ['9', '09:00'],
    ['0000', '00:00'],
    ['2359', '23:59'],
    [' 1745 ', '17:45'],
    ['', ''],
  ])('normalizes %j to %j', (input, value) => {
    expect(parseTime(input)).toEqual({ value })
  })

  it.each([
    ['2400', timeRangeError],
    ['2561', timeRangeError],
    ['0960', timeRangeError],
    ['abc', timeFormatError],
    ['12345', timeFormatError],
    ['9:3', timeFormatError],
  ])('rejects %j', (input, error) => {
    expect(parseTime(input)).toEqual({ error })
  })
})

describe('parseDate', () => {
  it.each([
    ['2311', '2026-11-23'],
    ['23.11.', '2026-11-23'],
    ['23.11', '2026-11-23'],
    ['23.11.2026', '2026-11-23'],
    ['231126', '2026-11-23'],
    ['23112026', '2026-11-23'],
    ['23.11.26', '2026-11-23'],
    ['23,11,2026', '2026-11-23'],
    ['1.2.', '2026-02-01'],
    ['2026-11-23', '2026-11-23'],
    ['', ''],
    ['29.02.2028', '2028-02-29'],
  ])('normalizes %j to %j', (input, value) => {
    expect(parseDate(input, '2026-11-23')).toEqual({ value })
  })

  it.each([
    ['3102', dateRangeError],
    ['29.02.2025', dateRangeError],
    ['0113', dateRangeError],
    ['00.11.2026', dateRangeError],
    ['morgen', dateFormatError],
    ['23-11-2026', dateFormatError],
    ['231', dateFormatError],
  ])('rejects %j', (input, error) => {
    expect(parseDate(input, '2026-11-23')).toEqual({ error })
  })

  it('uses the year of today for a date without a year', () => {
    expect(parseDate('2311', '2027-01-05')).toEqual({ value: '2027-11-23' })
  })
})

describe('formatDate', () => {
  it.each([
    ['2026-11-23', '23.11.2026'],
    ['', ''],
  ])('displays %j as %j', (input, display) => {
    expect(formatDate(input)).toBe(display)
  })
})

describe('parseDate with two-digit years', () => {
  it.each([
    ['01.01.98', '2026-11-23', '1998-01-01'],
    ['010198', '2026-11-23', '1998-01-01'],
    ['23.11.46', '2026-11-23', '2046-11-23'],
    ['23.11.47', '2026-11-23', '1947-11-23'],
    ['23.11.26', '2026-11-23', '2026-11-23'],
  ])('reads %j (today %s) as %s', (input, today, value) => {
    expect(parseDate(input, today)).toEqual({ value })
  })
})
