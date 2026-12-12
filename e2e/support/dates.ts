import { localDay } from '../seed/calendar.mjs'

/** A day in Berlin, where the server counts its days (#84), as shown. */
export function dateInDays(days: number) {
  const [year, month, day] = localDay(days).split('-')
  return `${day}.${month}.${year}`
}
