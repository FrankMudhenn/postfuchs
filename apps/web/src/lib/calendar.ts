import { formatLocale } from '@/lib/i18n'
import { wallTimeToInstant } from '@postfuchs/shared'

/**
 * Calendar days of points in time (arrival of a scan, ticking off a
 * payment), shown in the time zone the server counts its days in (#84), so
 * a day on screen is the day the server filters, sorts and decides by. The
 * session tells the zone (`/api/auth/session`); until then, or if this
 * browser does not know it, the device's own zone stands in.
 */

const dayParts = {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
} as const

const clockParts = {
  ...dayParts,
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
} as const

// eslint-disable-next-line postfuchs/no-fixed-locale -- Extracts parts in a fixed calendar and numbering system.
let formatter = new Intl.DateTimeFormat('en-US', dayParts)
// eslint-disable-next-line postfuchs/no-fixed-locale -- Extracts parts in a fixed calendar and numbering system.
let clockFormatter = new Intl.DateTimeFormat('en-US', clockParts)
let serverTimeZone: string | undefined

/** Uses the server's time zone for days and times shown from now on. */
export function setServerTimeZone(timeZone: string) {
  try {
    // eslint-disable-next-line postfuchs/no-fixed-locale -- Extracts parts in a fixed calendar and numbering system.
    formatter = new Intl.DateTimeFormat('en-US', { ...dayParts, timeZone })
    // eslint-disable-next-line postfuchs/no-fixed-locale -- Extracts parts in a fixed calendar and numbering system.
    clockFormatter = new Intl.DateTimeFormat('en-US', {
      ...clockParts,
      timeZone,
    })
    serverTimeZone = timeZone
  } catch {
    // eslint-disable-next-line postfuchs/no-fixed-locale -- Extracts parts in a fixed calendar and numbering system.
    formatter = new Intl.DateTimeFormat('en-US', dayParts)
    // eslint-disable-next-line postfuchs/no-fixed-locale -- Extracts parts in a fixed calendar and numbering system.
    clockFormatter = new Intl.DateTimeFormat('en-US', clockParts)
    serverTimeZone = undefined
  }
}

/** Formats a point in time on the server's clock, or the device's clock until known. */
export function formatServerTime(
  instant: Date,
  options: Intl.DateTimeFormatOptions,
) {
  const locale = formatLocale()
  const key = `${locale}\0${serverTimeZone ?? ''}\0${JSON.stringify(options)}`
  let format = timeFormats.get(key)
  if (!format) {
    format = new Intl.DateTimeFormat(locale, {
      ...options,
      timeZone: serverTimeZone,
    })
    timeFormats.set(key, format)
  }
  return format.format(instant)
}

/** Formatters by locale, zone and options: a handful of fixed formats in practice. */
const timeFormats = new Map<string, Intl.DateTimeFormat>()

function partsOf(format: Intl.DateTimeFormat, instant: Date) {
  return Object.fromEntries(
    format
      .formatToParts(instant)
      .filter(({ type }) => type !== 'literal')
      .map(({ type, value }) => [type, value]),
  ) as Record<string, string>
}

/** The calendar day (YYYY-MM-DD) of a point in time. */
export function dayOf(instant: Date) {
  const parts = partsOf(formatter, instant)
  return `${String(parts.year).padStart(4, '0')}-${parts.month}-${parts.day}`
}

/** Today (YYYY-MM-DD). */
export function today(now: Date = new Date()) {
  return dayOf(now)
}

/**
 * The wall clock (day YYYY-MM-DD and time HH:MM) of a point in time in the
 * server's time zone; "Jetzt" in a form is `wallClockOf(new Date())`.
 */
export function wallClockOf(instant: Date) {
  const parts = partsOf(clockFormatter, instant)
  return {
    date: `${String(parts.year).padStart(4, '0')}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
  }
}

/**
 * The point in time (UTC, ISO) at which the server's wall clock shows a day
 * (YYYY-MM-DD) and time (HH:MM), or null for an unreadable value.
 */
export function instantOf(date: string, time: string) {
  const clock = /^(\d{2}):(\d{2})$/u.exec(time)
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(date) || !clock) return null
  return wallTimeToInstant(
    clockFormatter,
    date,
    Number(clock[1]),
    Number(clock[2]),
  ).toISOString()
}
