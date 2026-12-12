import { shiftCalendarDay } from '@postfuchs/shared'
import { newestFirst, standTime } from './layout.js'

/**
 * How long stands stay (#254): every stand of the newest `days` days that
 * have a stand, and the newest stand of each of the newest `weeks` weeks
 * (Monday to Sunday), `months` months and `years` years that have a stand.
 * 0 switches a level off; `days` is at least 1.
 */
export type Retention = {
  days: number
  weeks: number
  months: number
  years: number
}

/** A stand may be this much younger than the clock (clocks drift a little). */
export const futureToleranceMs = 10 * 60_000

export type RetentionDecision =
  | { kind: 'keep'; keep: ReadonlySet<string> }
  /**
   * A stand bears a time that cannot be right (after the new stand, after
   * now, or no valid time at all): nothing is removed.
   */
  | { kind: 'hold' }

const formatters = new Map<string, Intl.DateTimeFormat>()

function dayIn(timeZone: string, instant: Date) {
  let formatter = formatters.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
    formatters.set(timeZone, formatter)
  }
  const parts = Object.fromEntries(
    formatter
      .formatToParts(instant)
      .filter(({ type }) => type !== 'literal')
      .map(({ type, value }) => [type, value]),
  )
  return `${String(parts.year).padStart(4, '0')}-${parts.month}-${parts.day}`
}

/** The Monday (YYYY-MM-DD) of the week of a day. */
function mondayOf(day: string) {
  const [year, month, date] = day.split('-').map(Number)
  const weekday = new Date(Date.UTC(year!, month! - 1, date!)).getUTCDay()
  return shiftCalendarDay(day, -((weekday + 6) % 7))
}

/**
 * Which complete stands stay. `stands` are the names of all complete stands
 * including `newStand`, the one this run just published. Days, weeks,
 * months and years are those of `timeZone`. Pure: the same input always
 * gives the same answer.
 */
export function standsToKeep(
  stands: readonly string[],
  newStand: string,
  now: Date,
  retention: Retention,
  timeZone: string,
): RetentionDecision {
  const all = [...new Set([newStand, ...stands])]
  const latest = now.getTime() + futureToleranceMs
  for (const name of all) {
    const time = standTime(name)
    if (time === undefined || time.getTime() > latest) return { kind: 'hold' }
  }
  const sorted = all.sort(newestFirst)
  // The stand this run just made is the newest, unless the clock is wrong.
  if (sorted[0] !== newStand) return { kind: 'hold' }

  const days = sorted.map((name) => dayIn(timeZone, standTime(name)!))
  const keep = new Set<string>([newStand])

  const seenDays = new Set<string>()
  sorted.forEach((name, index) => {
    seenDays.add(days[index]!)
    if (seenDays.size <= Math.max(1, retention.days)) keep.add(name)
  })

  const levels: [number, (day: string) => string][] = [
    [retention.weeks, mondayOf],
    [retention.months, (day) => day.slice(0, 7)],
    [retention.years, (day) => day.slice(0, 4)],
  ]
  for (const [count, period] of levels) {
    const seen = new Set<string>()
    sorted.forEach((name, index) => {
      const key = period(days[index]!)
      if (seen.has(key)) return
      seen.add(key)
      // Sorted newest first: the first stand of a period is its newest.
      if (seen.size <= count) keep.add(name)
    })
  }
  return { kind: 'keep', keep }
}
