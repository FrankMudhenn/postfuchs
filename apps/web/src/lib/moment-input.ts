import i18n from 'i18next'
import { formatDate as displayDate } from '@/lib/documents'
import { formatLocale } from '@/lib/i18n'

/**
 * Understanding typed dates and times (#117). People type "0930" or "2311"
 * instead of clicking through a picker; these functions turn such input into
 * the values the forms send (HH:MM, YYYY-MM-DD) or say what is wrong. The
 * server checks every value again on its own.
 */

export type Parsed = { value: string } | { error: string }

const pad = (value: number) => String(value).padStart(2, '0')

const timeFormats = new Map<string, Intl.DateTimeFormat>()

function timeFormat() {
  const locale = formatLocale()
  let format = timeFormats.get(locale)
  if (!format) {
    format = new Intl.DateTimeFormat(locale, {
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'UTC',
    })
    timeFormats.set(locale, format)
  }
  return format
}

export function usesTwelveHourClock() {
  const { hourCycle } = timeFormat().resolvedOptions()
  return hourCycle === 'h11' || hourCycle === 'h12'
}

/** HH:MM as shown on the regional clock, without a time zone conversion. */
export function formatTime(value: string) {
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(value)) return value
  return timeFormat().format(new Date(`2000-01-01T${value}:00Z`))
}

/**
 * A typed time as HH:MM: "0930", "930", "9:30", "9.30" and "9" all mean
 * 09:30 (or 09:00). Twelve-hour regions also accept a day period.
 */
export function parseTime(input: string): Parsed {
  let text = input.trim()
  if (text === '') return { value: '' }
  const twelveHourClock = usesTwelveHourClock()
  const period = twelveHourClock ? /\s*([ap])\.?m\.?$/iu.exec(text) : null
  if (period) text = text.slice(0, period.index)
  let hours: string
  let minutes: string
  const digits = /^\d{1,4}$/.exec(text)
  const separated = /^(\d{1,2})[:.,](\d{2})$/.exec(text)
  if (digits) {
    hours = text.length <= 2 ? text : text.slice(0, -2)
    minutes = text.length <= 2 ? '0' : text.slice(-2)
  } else if (separated) {
    hours = separated[1] ?? ''
    minutes = separated[2] ?? ''
  } else {
    return {
      error: twelveHourClock
        ? i18n.t('tasks:moment.timeFormatTwelveHour')
        : i18n.t('tasks:moment.timeFormat'),
    }
  }
  const h = Number(hours)
  const m = Number(minutes)
  if (m > 59 || (period ? h < 1 || h > 12 : h > 23))
    return { error: i18n.t('tasks:moment.invalidTime') }
  const hour = period
    ? (h % 12) + (period[1]?.toLowerCase() === 'p' ? 12 : 0)
    : h
  return { value: `${pad(hour)}:${pad(m)}` }
}

const dateExample = '2026-11-23'
const dateFormats = new Map<
  string,
  { parts: Intl.DateTimeFormatPart[]; dayFirst: boolean; pattern: RegExp }
>()

function dateInputFormat() {
  const locale = formatLocale()
  let format = dateFormats.get(locale)
  if (!format) {
    const parts = new Intl.DateTimeFormat(locale, {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      timeZone: 'UTC',
    }).formatToParts(new Date(`${dateExample}T00:00:00Z`))
    const day = parts.findIndex(({ type }) => type === 'day')
    const month = parts.findIndex(({ type }) => type === 'month')
    const year = parts.findIndex(({ type }) => type === 'year')
    const first = Math.min(day, month)
    const last = Math.max(day, month)
    const end = Math.max(last, year) + 1
    const groups = parts.map(({ type, value }) => {
      if (type === 'year') return '(?<year>\\d{2}|\\d{4})'
      if (type === 'day' || type === 'month') return `(?<${type}>\\d{1,2})`
      return value
        .replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
        .replace(/\s+/gu, '\\s*')
    })
    // The year and its separator can precede or follow the day and month.
    const before = groups.slice(0, first).join('')
    const between = groups.slice(first, last + 1).join('')
    const after = groups.slice(last + 1, end).join('')
    // Keep trailing literals independent of the optional year.
    const suffix = groups.slice(end).join('').replace(/\\\.$/u, '\\.?')
    format = {
      parts,
      dayFirst: day < month,
      pattern: new RegExp(
        `^(?:${before})?${between}(?:${after})?(?:${suffix})?$`,
        'u',
      ),
    }
    dateFormats.set(locale, format)
  }
  return format
}

export function dateInputPlaceholder() {
  const labels = {
    day: i18n.t('tasks:moment.dateParts.day'),
    month: i18n.t('tasks:moment.dateParts.month'),
    year: i18n.t('tasks:moment.dateParts.year'),
  }
  return dateInputFormat()
    .parts.map(({ type, value }) =>
      type === 'day' || type === 'month' || type === 'year'
        ? labels[type]
        : value,
    )
    .join('')
}

/** A regional or ISO date as YYYY-MM-DD. A missing year comes from today. */
export function parseDate(input: string, today: string): Parsed {
  const text = input.trim()
  if (text === '') return { value: '' }
  const { dayFirst, pattern } = dateInputFormat()
  const match =
    /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})$/u.exec(text) ??
    pattern.exec(text) ??
    (dayFirst
      ? (/^(?<day>\d{2})(?<month>\d{2})(?<year>\d{2}|\d{4})?$/u.exec(text) ??
        /^(?<day>\d{1,2})[.,](?<month>\d{1,2})(?:[.,](?<year>\d{2}|\d{4})?)?$/u.exec(
          text,
        ))
      : null)
  if (!match?.groups)
    return {
      error: i18n.t('tasks:moment.dateFormat', {
        format: dateInputPlaceholder(),
        example: formatDate(dateExample),
      }),
    }
  const { day, month, year } = match.groups
  // A group the pattern did not fill (e.g. no year) is undefined.
  const fullYear =
    year === undefined
      ? Number(today.slice(0, 4))
      : year.length === 2
        ? twoDigitYear(Number(year), Number(today.slice(0, 4)))
        : Number(year)
  const d = Number(day)
  const m = Number(month)
  const check = new Date(Date.UTC(fullYear, m - 1, d))
  if (
    m < 1 ||
    m > 12 ||
    check.getUTCMonth() !== m - 1 ||
    check.getUTCDate() !== d
  )
    return { error: i18n.t('tasks:moment.invalidDay') }
  return { value: `${String(fullYear).padStart(4, '0')}-${pad(m)}-${pad(d)}` }
}

/**
 * A two-digit year as the nearest fitting one: up to 20 years ahead of
 * `current`, otherwise in the past ("98" in 2026 is 1998, "46" is 2046).
 */
function twoDigitYear(year: number, current: number) {
  const candidate = Math.floor(current / 100) * 100 + year
  return candidate > current + 20 ? candidate - 100 : candidate
}

/** YYYY-MM-DD as it is shown elsewhere in the active region. */
export function formatDate(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/u.test(value) ? (displayDate(value) ?? '') : value
}
