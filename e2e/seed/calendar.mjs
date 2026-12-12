/**
 * A calendar day (YYYY-MM-DD) in Berlin, `days` from today: the server counts
 * its days there (POSTFUCHS_TIME_ZONE, #84), whatever zone this process has.
 */
export function localDay(days, now = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'Europe/Berlin',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
      .formatToParts(now)
      .map(({ type, value }) => [type, value]),
  )
  const date = new Date(
    Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day) + days,
    ),
  )
  return date.toISOString().slice(0, 10)
}
