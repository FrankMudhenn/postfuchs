import { expect, it } from 'vitest'
import { deletedLetterHorizon } from './backup-retention.js'

it.each([
  ['2026-12-06', 7, 4, 12, 3, '2028-01-01', 'month'],
  ['2026-12-06', 14, 4, 12, 3, '2028-01-01', 'month'],
  ['2026-12-06', 7, 4, 12, 0, '2027-11-01', 'month'],
  ['2026-12-06', 7, 4, 12, 1, '2027-11-01', 'month'],
  // Sunday, the last day of its week: its own stand may hold the letter.
  ['2026-12-06', 7, 4, 0, 0, '2026-12-28', 'day'],
  ['2026-12-05', 7, 4, 0, 0, '2026-12-21', 'day'],
  ['2026-12-06', 7, 0, 0, 0, '2026-12-13', 'day'],
  ['2026-12-06', 30, 1, 0, 0, '2027-01-05', 'day'],
  ['2027-01-15', 7, 4, 12, 3, '2029-01-01', 'month'],
  // Last day of the year and of the month.
  ['2026-12-31', 7, 4, 12, 3, '2029-01-01', 'month'],
  ['2026-11-30', 7, 0, 12, 0, '2027-11-01', 'month'],
  ['2026-11-29', 7, 0, 12, 0, '2027-10-01', 'month'],
])(
  'estimates retention for %s with %i days, %i weeks, %i months and %i years',
  (today, days, weeks, months, years, day, precision) => {
    expect(deletedLetterHorizon({ days, weeks, months, years }, today)).toEqual(
      { day, precision },
    )
  },
)
