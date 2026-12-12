// Calendar arithmetic on days (YYYY-MM-DD), without any time zone: the same
// counting as addDays in apps/server/src/calendar.ts. What "today" is, only
// the server decides; this only moves a given day.

const pad = (value: number) => String(value).padStart(2, '0')

/** The calendar day `days` days after `day` (negative: before). */
export function shiftCalendarDay(day: string, days: number) {
  const [year, month, date] = day.split('-').map(Number)
  const result = new Date(Date.UTC(year!, month! - 1, date! + days))
  return `${result.getUTCFullYear()}-${pad(result.getUTCMonth() + 1)}-${pad(result.getUTCDate())}`
}

/**
 * Whether a payment put off until `until` comes back earlier because of its
 * due date (#88): the dialog warns exactly when the server's rule applies.
 */
export function backBeforeDeadline(
  dueDate: string | null,
  until: string,
  daysBeforeDeadline: number,
) {
  return (
    dueDate !== null && shiftCalendarDay(dueDate, -daysBeforeDeadline) < until
  )
}
