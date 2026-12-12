import { describe, expect, it } from 'vitest'
import { backBeforeDeadline, shiftCalendarDay } from './calendar-days.js'

describe('shiftCalendarDay', () => {
  it('moves across month and year ends and leap days', () => {
    expect(shiftCalendarDay('2026-12-10', -3)).toBe('2026-12-07')
    expect(shiftCalendarDay('2027-01-02', -3)).toBe('2026-12-30')
    expect(shiftCalendarDay('2028-03-01', -1)).toBe('2028-02-29')
    expect(shiftCalendarDay('2026-12-31', 1)).toBe('2027-01-01')
  })
})

describe('backBeforeDeadline', () => {
  it('is true exactly when three days before the due date lies before the chosen day', () => {
    expect(backBeforeDeadline('2026-12-12', '2026-12-09', 3)).toBe(false)
    expect(backBeforeDeadline('2026-12-12', '2026-12-10', 3)).toBe(true)
    expect(backBeforeDeadline(null, '2026-12-10', 3)).toBe(false)
  })
})
