import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLanguage } from './i18n'
import { parseDate, parseTime } from './moment-input'

afterEach(async () => {
  vi.restoreAllMocks()
  await setLanguage('de')
  localStorage.clear()
})

describe('en-GB', () => {
  beforeEach(async () => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-GB'])
    await setLanguage('en')
  })

  it.each([
    ['23/11', '2026-11-23'],
    ['23/11/26', '2026-11-23'],
    ['23/11/2026', '2026-11-23'],
    ['3/4/26', '2026-04-03'],
    ['2311', '2026-11-23'],
    ['231126', '2026-11-23'],
    ['23112026', '2026-11-23'],
    ['23.11.', '2026-11-23'],
    ['23.11', '2026-11-23'],
    ['23,11', '2026-11-23'],
    ['2026-11-23', '2026-11-23'],
  ])('reads %j as %s', (input, value) => {
    expect(parseDate(input, '2026-11-23')).toEqual({ value })
  })

  it('explains the regional date format', () => {
    expect(parseDate('tomorrow', '2026-11-23')).toEqual({
      error: 'Enter the date as DD/MM/YYYY, for example 23/11/2026.',
    })
  })

  it('uses the existing 24-hour time input', () => {
    expect(parseTime('0930')).toEqual({ value: '09:30' })
    expect(parseTime('9:30 pm')).toEqual({
      error: 'Enter the time as four digits, for example 0930.',
    })
  })
})

describe('en-US', () => {
  beforeEach(async () => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US'])
    await setLanguage('en')
  })

  it.each([
    ['11/23', '2026-11-23'],
    ['11/23/26', '2026-11-23'],
    ['11/23/2026', '2026-11-23'],
    ['4/3/26', '2026-04-03'],
    ['2026-11-23', '2026-11-23'],
  ])('reads %j as %s', (input, value) => {
    expect(parseDate(input, '2026-11-23')).toEqual({ value })
  })

  it.each(['2311', '231126', '23112026', '23.11.', '23.11', '23,11'])(
    'rejects the legacy date %j with the regional format message',
    (input) => {
      expect(parseDate(input, '2026-11-23')).toEqual({
        error: 'Enter the date as MM/DD/YYYY, for example 11/23/2026.',
      })
    },
  )

  it('rejects a date with 23 in the month position', () => {
    expect(parseDate('23/11/2026', '2026-11-23')).toEqual({
      error: 'That day does not exist.',
    })
  })

  it.each([
    ['9:30 am', '09:30'],
    ['9:30 pm', '21:30'],
    ['9:30pm', '21:30'],
    ['9AM', '09:00'],
    ['930pM', '21:30'],
    ['12am', '00:00'],
    ['12pm', '12:00'],
    ['0930', '09:30'],
    ['21:30', '21:30'],
    ['09:30 PM', '21:30'],
  ])('reads the time %j as %s', (input, value) => {
    expect(parseTime(input)).toEqual({ value })
  })

  it.each(['0am', '13pm', '9:60am'])('rejects the time %j', (input) => {
    expect(parseTime(input)).toEqual({
      error: 'That time does not exist. Use a time from 00:00 to 23:59.',
    })
  })
})
