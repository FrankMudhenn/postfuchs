import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setServerTimeZone } from './calendar'
import { formatMoment, fromLocalInput, toLocalInput } from './notes'

describe('note timestamps', () => {
  beforeEach(() => setServerTimeZone('Europe/Berlin'))
  afterEach(() => setServerTimeZone('Europe/Berlin'))

  it.each([
    ['2026-11-22T23:05:00Z', '23.11.2026, 00:05', '22.11.2026, 18:05'],
    ['2026-03-29T00:59:00Z', '29.03.2026, 01:59', '28.03.2026, 20:59'],
    ['2026-03-29T01:00:00Z', '29.03.2026, 03:00', '28.03.2026, 21:00'],
    ['2026-10-25T00:30:00Z', '25.10.2026, 02:30', '24.10.2026, 20:30'],
    ['2026-10-25T01:30:00Z', '25.10.2026, 02:30', '24.10.2026, 21:30'],
    ['2026-07-01T21:59:00Z', '01.07.2026, 23:59', '01.07.2026, 17:59'],
    ['2026-07-01T22:00:00Z', '02.07.2026, 00:00', '01.07.2026, 18:00'],
  ])(
    'shows %s on the server clock in Berlin and New York',
    (utc, berlin, newYork) => {
      expect(formatMoment(utc)).toBe(berlin)
      setServerTimeZone('America/New_York')
      expect(formatMoment(utc)).toBe(newYork)
    },
  )

  it('keeps an unreadable timestamp as given', () => {
    expect(formatMoment('unreadable')).toBe('unreadable')
  })

  it('fills the next calendar day at Berlin midnight', () => {
    expect(toLocalInput('2026-11-23T23:00:00.000Z')).toBe('2026-11-24T00:00')
  })

  it.each([
    ['2026-11-24T00:00', '2026-11-23T23:00:00.000Z'],
    ['', null],
    ['2026-11-24T', null],
  ])('converts note input %j to a timestamp or null', (input, timestamp) => {
    expect(fromLocalInput(input)).toBe(timestamp)
  })
})
