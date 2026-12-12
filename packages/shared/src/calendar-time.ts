const dayMs = 24 * 60 * 60 * 1000

/** How far the clock in the time zone is ahead of UTC at `time` (ms). */
function offsetAt(formatter: Intl.DateTimeFormat, time: number) {
  const parts = Object.fromEntries(
    formatter
      .formatToParts(new Date(time))
      .filter(({ type }) => type !== 'literal')
      .map(({ type, value }) => [type, value]),
  )
  const wall = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  )
  return wall - (time - (((time % 1000) + 1000) % 1000))
}

/**
 * The point in time when the clock shows `hour:minute` on `day` (YYYY-MM-DD).
 * A time skipped when summer time starts is moved forward by the gap
 * (02:30 becomes 03:30). A repeated time gives its second occurrence.
 */
export function wallTimeToInstant(
  formatter: Intl.DateTimeFormat,
  day: string,
  hour: number,
  minute: number,
) {
  const [year, month, date] = day.split('-').map(Number)
  const wall = Date.UTC(year!, month! - 1, date!, hour, minute)
  // The offsets a day before and after: equal unless the clocks change.
  const before = offsetAt(formatter, wall - dayMs)
  const after = offsetAt(formatter, wall + dayMs)
  const shown = [wall - before, wall - after].filter(
    (time) => offsetAt(formatter, time) === wall - time,
  )
  // Shown twice: the later one. Not at all (skipped): counted with the
  // offset before the change, which lands as far after the gap as the time
  // was into it.
  return new Date(shown.length > 0 ? Math.max(...shown) : wall - before)
}
