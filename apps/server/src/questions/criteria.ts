// The first step of a question (stage 2): what the provider suggested,
// cleaned. Nothing of it is trusted: the words become quoted full-text
// words like those of the question, the sender hint is only compared with
// names here, the dates only bound a parameter of the query. Anything that
// does not fit is dropped; an answer of the wrong form drops all of it.
import type { PaymentSumStatus, QuestionSearch } from '@postfuchs/shared'
import { criteriaWireSchema } from '../analysis/criteria-prompt.js'
import type { openDatabase } from '../database.js'
import { fold, isStopWord, wordPattern } from './search.js'

type Sqlite = ReturnType<typeof openDatabase>['sqlite']

export const criteriaLimits = {
  /** Most extra words taken from the provider. */
  maxWords: 12,
  /** Longest word; longer ones are dropped, not cut. */
  maxWordChars: 40,
  /** Most entries of the provider's list looked at. */
  maxListed: 40,
  /** Longest sender hint; longer ones are dropped. */
  maxSenderChars: 80,
  /** Shortest sender hint compared with names (as a whole word below 3). */
  minSenderChars: 2,
} as const

export interface Criteria {
  /** False: only the words of the question are searched. */
  applied: boolean
  kind: 'letters' | 'sum'
  /** Extra words, folded, not among the words of the question. */
  words: string[]
  senderHint: string | null
  period: { from: string | null; to: string | null } | null
  paymentStatus: PaymentSumStatus
  /** A sender or period was named but could not be used. */
  rejected: ('sender' | 'period')[]
  /** Why nothing was applied; null when applied. */
  fallback: 'error' | 'truncated' | 'invalid' | null
}

export const noCriteria: Criteria = {
  applied: false,
  kind: 'letters',
  words: [],
  senderHint: null,
  period: null,
  paymentStatus: 'all',
  rejected: [],
  fallback: 'error',
}

/** A real calendar day as YYYY-MM-DD between 1900 and 2199, else null. */
function calendarDay(value: string | null): string | null {
  if (value === null || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return null
  const [year, month, day] = value.split('-').map(Number) as [
    number,
    number,
    number,
  ]
  if (year < 1900 || year > 2199) return null
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    ? value
    : null
}

/** Letters, digits, spaces and a few signs of company names only. */
function cleanSender(value: string | null): string | null {
  if (value === null || value.length > criteriaLimits.maxSenderChars * 2)
    return null
  const cleaned = value
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N} .&'-]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
  if (
    cleaned.length > criteriaLimits.maxSenderChars ||
    fold(cleaned).replace(/[^\p{L}\p{N}]/gu, '').length <
      criteriaLimits.minSenderChars
  )
    return null
  return cleaned
}

/**
 * The provider's answer, cleaned and limited. `questionWords`: the words of
 * the question, which count anyway and are not repeated.
 */
export function cleanCriteria(
  raw: unknown,
  questionWords: readonly string[],
): Criteria {
  const parsed = criteriaWireSchema.safeParse(raw)
  if (!parsed.success) return { ...noCriteria, fallback: 'invalid' }
  const wire = parsed.data
  const words: string[] = []
  for (const entry of wire.words.slice(0, criteriaLimits.maxListed)) {
    if (words.length === criteriaLimits.maxWords) break
    if (entry.length > criteriaLimits.maxWordChars) continue
    // Only letters and digits survive; "a OR b" or "x*" become plain words.
    for (const [word] of fold(entry).matchAll(wordPattern)) {
      if (
        word.length < 2 ||
        word.length > criteriaLimits.maxWordChars ||
        isStopWord(word) ||
        questionWords.includes(word) ||
        words.includes(word)
      )
        continue
      words.push(word)
      if (words.length === criteriaLimits.maxWords) break
    }
  }
  let from = calendarDay(wire.from)
  let to = calendarDay(wire.to)
  // A named end that is no real day, or an end before the start.
  let periodRejected =
    (wire.from !== null && wire.from.trim() !== '' && from === null) ||
    (wire.to !== null && wire.to.trim() !== '' && to === null)
  if (from !== null && to !== null && from > to) periodRejected = true
  if (periodRejected) {
    from = null
    to = null
  }
  const senderHint = cleanSender(wire.sender)
  const senderRejected =
    wire.sender !== null && wire.sender.trim() !== '' && senderHint === null
  const rejected: Criteria['rejected'] = []
  if (senderRejected) rejected.push('sender')
  if (periodRejected) rejected.push('period')
  const kind = wire.kind === 'sum_payments' ? 'sum' : 'letters'
  return {
    applied: true,
    kind,
    words,
    senderHint,
    period: from === null && to === null ? null : { from, to },
    paymentStatus: wire.payment_status ?? 'all',
    rejected,
    fallback: null,
  }
}

/** What the page learns about the search. */
export function searchInfo(criteria: Criteria): QuestionSearch {
  return {
    criteria: criteria.applied,
    fallback: criteria.fallback,
    words: criteria.words,
    senderHint: criteria.senderHint,
    period: criteria.period,
  }
}

/** Compared without case, accents, spaces and punctuation. */
function compact(text: string) {
  return fold(text).replace(/[^\p{L}\p{N}]/gu, '')
}

/**
 * Whether a name fits the hint: contained in it (without case, accents,
 * spaces and punctuation), or for a hint shorter than 3 characters ("DB",
 * "O2") only as a whole word of the name.
 */
export function nameMatches(name: string, hint: string) {
  const wanted = compact(hint)
  if (wanted.length < criteriaLimits.minSenderChars) return false
  if (wanted.length >= 3) return compact(name).includes(wanted)
  return [...fold(name).matchAll(wordPattern)].some(([word]) => word === wanted)
}

/**
 * Senders whose name or another spelling (sender_alias) contains the hint,
 * compared here and never sent anywhere. All matches count; the page
 * names them.
 */
export function matchSenders(
  sqlite: Sqlite,
  hint: string | null,
): { senderId: number; name: string }[] {
  if (hint === null) return []
  const rows = sqlite
    .prepare<[], { senderId: number; name: string; spelling: string }>(
      `SELECT s.id AS senderId, s.name, s.name AS spelling FROM sender s
       UNION ALL
       SELECT s.id, s.name, a.name FROM sender_alias a
       JOIN sender s ON s.id = a.sender_id`,
    )
    .all()
  const found = new Map<number, string>()
  for (const row of rows)
    if (nameMatches(row.spelling, hint)) found.set(row.senderId, row.name)
  return [...found]
    .map(([senderId, name]) => ({ senderId, name }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.senderId - b.senderId)
}
