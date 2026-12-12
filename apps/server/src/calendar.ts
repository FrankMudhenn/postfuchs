import { shiftCalendarDay, wallTimeToInstant } from '@postfuchs/shared'
import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type Database from 'better-sqlite3'
import { sql, type SQLWrapper } from 'drizzle-orm'
import { payments } from './db/schema.js'

/**
 * The one place that turns a point in time into a calendar day (#84).
 *
 * Points in time (arrival of a scan, ticking off a payment) are stored in UTC.
 * Every business rule that asks "which day is that?" or "what is today?"
 * (overdue, dated before or after a payment, when a follow-up is due (#87),
 * sorting by letter date, the arrival day standing in for a missing letter
 * date) asks here, in the time
 * zone set with POSTFUCHS_TIME_ZONE (Europe/Berlin by default). It never
 * depends on the time zone of the process or the container (`TZ`).
 *
 * Calendar dates read from a letter (letter date, due date, end of a
 * contract) are days already and are never converted. The archive folders
 * (year/month) deliberately stay in UTC (ingestion/archive.ts).
 */

export const defaultTimeZone = 'Europe/Berlin'

/**
 * The name of a time zone the runtime knows, exactly as written in the time
 * zone database (e.g. "Europe/Berlin"), or undefined. The same name goes to
 * TZ in docker-compose.yml, so spellings the C library reads differently are
 * refused: another case ("europe/berlin"), offsets ("+01:00", read with the
 * opposite sign there) and names its tzdata lacks (old aliases such as
 * "US/Eastern" when tzdata-legacy is missing). Where no tzdata can be found,
 * only the exact name the runtime itself uses passes.
 */
export function knownTimeZone(name: string): string | undefined {
  if (!/^[A-Za-z]/u.test(name)) return undefined
  let resolved: string
  try {
    resolved = new Intl.DateTimeFormat('en-US', {
      timeZone: name,
    }).resolvedOptions().timeZone
  } catch {
    return undefined
  }
  const zoneinfo = process.env.TZDIR || '/usr/share/zoneinfo'
  if (!existsSync(join(zoneinfo, 'UTC'))) {
    return resolved === name ? name : undefined
  }
  // Names with "." or ".." parts never get here: the runtime refuses them.
  try {
    return statSync(join(zoneinfo, name)).isFile() ? name : undefined
  } catch {
    return undefined
  }
}

let formatter = dayFormatter(defaultTimeZone)
let clockFormatter = wallClockFormatter(defaultTimeZone)
let current = defaultTimeZone

function dayFormatter(timeZone: string) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
}

function wallClockFormatter(timeZone: string) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
    hourCycle: 'h23',
  })
}

function partsOf(format: Intl.DateTimeFormat, instant: Date) {
  return Object.fromEntries(
    format
      .formatToParts(instant)
      .filter(({ type }) => type !== 'literal')
      .map(({ type, value }) => [type, value]),
  )
}

/**
 * Sets the time zone of all business days; called once at start with the
 * checked setting (config.ts). Throws for a zone the runtime does not know.
 */
export function setTimeZone(name: string) {
  const known = knownTimeZone(name)
  if (known === undefined)
    throw new RangeError('Unbekannte Zeitzone für PostFuchs.')
  formatter = dayFormatter(known)
  clockFormatter = wallClockFormatter(known)
  current = known
}

/** The time zone of all business days. */
export function timeZone() {
  return current
}

/** The calendar day (YYYY-MM-DD) of a point in time. */
export function dayOf(instant: Date): string {
  const parts = partsOf(formatter, instant)
  return `${String(parts.year).padStart(4, '0')}-${parts.month}-${parts.day}`
}

/** Today (YYYY-MM-DD). */
export function localToday(now: Date = new Date()) {
  return dayOf(now)
}

const pad = (value: number) => String(value).padStart(2, '0')

/**
 * The calendar day `days` days after `day` (YYYY-MM-DD). Counts calendar
 * days, not 24-hour steps, so a change to or from summer time never shifts
 * the result.
 */
export function addDays(day: string, days: number) {
  // The same arithmetic the web page uses for putting payments off (#88).
  return shiftCalendarDay(day, days)
}

/**
 * The calendar day `months` months after `day` (YYYY-MM-DD), e.g. "in a
 * month" when putting a payment off (#88). A day the target month lacks
 * becomes its last day (31 January + 1 month = 28 or 29 February).
 */
export function addMonths(day: string, months: number) {
  const [year, month, date] = day.split('-').map(Number)
  const lastDay = new Date(Date.UTC(year!, month! - 1 + months + 1, 0))
  const result = new Date(
    Date.UTC(year!, month! - 1 + months, Math.min(date!, lastDay.getUTCDate())),
  )
  return `${result.getUTCFullYear()}-${pad(result.getUTCMonth() + 1)}-${pad(result.getUTCDate())}`
}

/** The point in time when the server clock shows `hour:minute` on `day`. */
export function atLocalTime(day: string, hour: number, minute: number) {
  return wallTimeToInstant(clockFormatter, day, hour, minute)
}

/** The point in time when the clock shows `hour` o'clock on `day`. */
export function atLocalHour(day: string, hour: number) {
  return atLocalTime(day, hour, 0)
}

// How points in time are stored: "YYYY-MM-DD HH:MM:SS" from SQLite's
// CURRENT_TIMESTAMP, with milliseconds from JavaScript; ISO forms with "T"
// and "Z" or an offset are accepted too. Without an offset: UTC.
const storedInstant =
  /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?)(Z|[+-]\d{2}:\d{2})?$/u
const leadingDay = /^\d{4}-\d{2}-\d{2}/u

/** A stored point in time, or null when it is in no known form (#88). */
export function instantOfStored(value: string): Date | null {
  const match = storedInstant.exec(value)
  if (!match) return null
  const instant = new Date(`${match[1]}T${match[2]}${match[3] ?? 'Z'}`)
  return Number.isNaN(instant.getTime()) ? null : instant
}

/**
 * The calendar day of a stored point in time. A bare day has no time to
 * convert and stays as it is; so does the leading day of a value in any
 * other form (as before #84), rather than losing the day altogether.
 * Anything without a leading day gives null.
 */
export function dayOfStored(value: string): string | null {
  const match = storedInstant.exec(value)
  if (match) {
    const instant = new Date(`${match[1]}T${match[2]}${match[3] ?? 'Z'}`)
    if (!Number.isNaN(instant.getTime())) return dayOf(instant)
  }
  return leadingDay.exec(value)?.[0] ?? null
}

/**
 * Name of the SQL function giving the calendar day of a stored point in
 * time: `local_day(received_at)`. Registered on every connection that runs
 * business queries (database.ts).
 */
export const localDaySql = 'local_day'

export function registerCalendarFunctions(sqlite: Database.Database) {
  // Not deterministic: the result follows the configured time zone, so it
  // must never end up in an index or a generated column.
  sqlite.function(localDaySql, (value: unknown) =>
    typeof value === 'string' ? dayOfStored(value) : null,
  )
}

/**
 * SQL for a letter's date when known, otherwise the day its scan arrived:
 * used to filter, sort and order a case's letters. `alias` is the table alias
 * of the document row (`d.`), empty for the bare table.
 */
export function effectiveLetterDateSql(alias = 'd.') {
  return `coalesce(${alias}letter_date, ${localDaySql}(${alias}received_at))`
}

/**
 * SQL for a letter's date only when it was read with certainty: NULL when the
 * date is missing, read uncertainly or the scan day standing in for it (#90),
 * and for a letter no longer there (`alias` as in effectiveLetterDateSql).
 */
export function sureLetterDateSql(alias = 'd.') {
  return `CASE WHEN ${alias}letter_date IS NULL OR 'letter_date' IN (SELECT value FROM json_each(${alias}uncertain_fields)) THEN NULL ELSE ${alias}letter_date END`
}

/**
 * The same as effectiveLetterDateSql for Drizzle queries, given the columns of
 * the letter (usually `activeDocuments`, documents/active.ts).
 */
export function letterDateOf(letter: {
  letterDate: SQLWrapper
  receivedAt: SQLWrapper
}) {
  return sql<string>`coalesce(${letter.letterDate}, ${sql.raw(localDaySql)}(${letter.receivedAt}))`
}

/**
 * The same as sureLetterDateSql for Drizzle queries, given the columns of the
 * letter (usually `activeDocuments`).
 */
export function sureLetterDateOf(letter: {
  letterDate: SQLWrapper
  uncertainFields: SQLWrapper
}) {
  return sql<
    string | null
  >`CASE WHEN ${letter.letterDate} IS NULL OR 'letter_date' IN (SELECT value FROM json_each(${letter.uncertainFields})) THEN NULL ELSE ${letter.letterDate} END`
}

/**
 * SQL for the day a payment was settled: the payment date when given,
 * otherwise the day it was ticked off (`p.` is the payment's alias).
 */
export function settledOnSql(alias = 'p.') {
  return `coalesce(${alias}paid_at, ${localDaySql}(${alias}settled_at))`
}

/** The same as settledOnSql for Drizzle queries on the payment table. */
export const settledOnOfPayment = sql<
  string | null
>`coalesce(${payments.paidAt}, ${sql.raw(localDaySql)}(${payments.settledAt}))`
