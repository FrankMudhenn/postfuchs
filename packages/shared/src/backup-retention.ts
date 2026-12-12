import { shiftCalendarDay } from './calendar-days.js'

/**
 * Estimate when a letter deleted today falls out of the backup (#254). A
 * weekly, monthly or yearly stand is the last stand of its period. Usually
 * the current period still ends with a stand without the letter, so the
 * previous period's stand is the last that may hold it; it falls out when
 * the period `count` after it begins. On the last day of a period, though,
 * today's stand may already be that period's stand and still hold the
 * letter: then it is one period later.
 */
export function deletedLetterHorizon(
  retention: { days: number; weeks: number; months: number; years: number },
  today: string,
): { day: string; precision: 'day' | 'month' } {
  const { days, weeks, months, years } = retention
  const tomorrow = shiftCalendarDay(today, 1)
  let latest = shiftCalendarDay(today, days)
  let precision: 'day' | 'month' = 'day'

  if (weeks > 0) {
    const weekday = new Date(`${today}T00:00:00Z`).getUTCDay()
    const monday = shiftCalendarDay(today, -((weekday + 6) % 7))
    const periods = weekday === 0 ? weeks : weeks - 1
    const week = shiftCalendarDay(monday, 7 * periods)
    if (week > latest) latest = week
  }
  if (months > 0) {
    const lastDay = tomorrow.slice(0, 7) !== today.slice(0, 7)
    const first = new Date(`${today.slice(0, 7)}-01T00:00:00Z`)
    first.setUTCMonth(first.getUTCMonth() + (lastDay ? months : months - 1))
    const month = first.toISOString().slice(0, 10)
    if (month > latest) {
      latest = month
      precision = 'month'
    }
  }
  if (years > 0) {
    const lastDay = tomorrow.slice(0, 4) !== today.slice(0, 4)
    const year = Number(today.slice(0, 4)) + (lastDay ? years : years - 1)
    const first = `${year}-01-01`
    if (first > latest) {
      latest = first
      precision = 'month'
    }
  }
  return { day: latest, precision }
}
