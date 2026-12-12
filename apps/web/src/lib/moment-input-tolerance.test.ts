import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as i18n from './i18n'
import { parseDate, parseTime } from './moment-input'

afterEach(async () => {
  vi.restoreAllMocks()
  await i18n.setLanguage('de')
})

describe('regional date input', () => {
  it.each([
    ['ko-KR', '2026. 11. 23.'],
    ['ko-KR', '2026.11.23'],
    ['bg-BG', '23.11.2026'],
    ['bg-BG', '23.11.2026 г.'],
    ['bg-BG', '23.11.2026 г'],
  ])(
    'accepts %s input %j with optional whitespace and suffix',
    (locale, input) => {
      // The formatting regions need no matching UI translation.
      vi.spyOn(i18n, 'formatLocale').mockReturnValue(locale)
      expect(parseDate(input, '2026-01-01')).toEqual({ value: '2026-11-23' })
    },
  )

  it('accepts February 29 in a two-digit leap year and rejects it in a common year', async () => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US'])
    await i18n.setLanguage('en')
    expect(parseDate('2/29/28', '2026-01-01')).toEqual({ value: '2028-02-29' })
    expect(parseDate('2/29/26', '2026-01-01')).toEqual({
      error: 'That day does not exist.',
    })
  })

  it.each([
    [
      'en-US',
      '11/23/',
      'Enter the date as MM/DD/YYYY, for example 11/23/2026.',
    ],
    [
      'en-GB',
      '23/11/',
      'Enter the date as DD/MM/YYYY, for example 23/11/2026.',
    ],
  ])(
    'rejects a trailing slash in %s input %j',
    async (locale, input, error) => {
      vi.spyOn(navigator, 'languages', 'get').mockReturnValue([locale])
      await i18n.setLanguage('en')
      expect(parseDate(input, '2026-01-01')).toEqual({ error })
    },
  )
})

describe('en-US time input', () => {
  beforeEach(async () => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US'])
    await i18n.setLanguage('en')
  })

  it('reads 12:30am as 00:30', () => {
    expect(parseTime('12:30am')).toEqual({ value: '00:30' })
  })

  it.each(['0:30pm', '12:60pm'])('rejects the time %j', (input) => {
    expect(parseTime(input)).toEqual({
      error: 'That time does not exist. Use a time from 00:00 to 23:59.',
    })
  })

  it('mentions am/pm in the format error', () => {
    expect(parseTime('noon')).toEqual({
      error:
        'Enter the time as four digits or with am/pm, for example 0930 or 9:30 pm.',
    })
  })
})
