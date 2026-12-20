import type { AiProvider, QuestionLetter } from '@postfuchs/shared'
import type { openDatabase } from '../database.js'
import { activeDocument } from '../documents/active.js'
import { textPages } from '../documents/queries.js'
import type { LetterExcerpt } from '../analysis/provider.js'
import { eligibleDocument } from './eligible.js'

type Sqlite = ReturnType<typeof openDatabase>['sqlite']

/** Hard limits on what one question may send. */
export const questionLimits = {
  /** Most search words taken from a question. */
  maxWords: 12,
  /** Most letters whose excerpts go along. */
  maxLetters: 8,
  /** Most characters of recognised text per letter. */
  maxExcerptChars: 1500,
  /** Most characters of all excerpts together, with sender, subject etc. */
  maxTotalChars: 12000,
  maxSenderChars: 120,
  maxSubjectChars: 200,
  maxSummaryChars: 600,
  /** A letter is left out rather than sent with less text than this. */
  minExcerptChars: 200,
} as const

// Words that say nothing about which letter is meant. Kept short on purpose:
// a word too many only weakens the ranking a little (bm25).
const stopWords = new Set(
  [
    // German (without umlauts: words are compared folded)
    'aber als am an auch auf aus bei bin bis da das dass dem den der ' +
      'des die dir du ein eine einem einen einer eines er es fur gibt ' +
      'habe haben hat hatte ich ihr im in ist ja kann mein meine meinem ' +
      'meinen meiner mich mir mit muss nach nicht noch nur ob oder schon ' +
      'sein sie sind so uber um und uns von vom war warum was wann welche ' +
      'welcher welches wer wie wieviel viel wir wo zu zum zur ' +
      // English
      'a about and any are did do does for from have how i is it me much ' +
      'my of on or the to was what when where which who why with you',
  ]
    .join('')
    .split(' '),
)

/** Lower case without diacritics, as the full-text index compares words. */
function fold(text: string) {
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
}

const wordPattern = /[\p{L}\p{N}]+/gu

/**
 * The search words of a question: letters and digits only (so nothing of
 * the FTS5 query syntax gets through), without stop words, at most
 * `maxWords`, each once.
 */
export function questionWords(question: string): string[] {
  const words: string[] = []
  for (const [word] of fold(question).matchAll(wordPattern)) {
    if (word.length < 2 || stopWords.has(word) || words.includes(word)) continue
    words.push(word)
    if (words.length === questionLimits.maxWords) break
  }
  return words
}

/**
 * An FTS5 query in which any word may match, as a prefix from three
 * characters on (shorter ones as a whole word), in the
 * summary or the recognised text (not the file name). Every word is quoted;
 * quotes inside are doubled, although `questionWords` never yields any.
 */
export function ftsQuery(words: readonly string[]) {
  const terms = words.map((word) => {
    const quoted = `"${word.replaceAll('"', '""')}"`
    // A prefix of one or two letters matches a large part of the index and
    // blocks the server for a noticeable time: such words match whole.
    return [...word].length >= minPrefixLength ? `${quoted}*` : quoted
  })
  return `{summary ocr_text} : (${terms.join(' OR ')})`
}

/** Shorter search words only match as a whole word. */
export const minPrefixLength = 3

const highSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff
const lowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff

/** At most `max` characters; never ends inside a surrogate pair. */
export function cut(text: string, max: number) {
  if (text.length <= max) return text
  if (max <= 1) return ''
  let end = max - 1
  if (highSurrogate(text.charCodeAt(end - 1))) end -= 1
  return `${text.slice(0, end)}…`
}

/** From `start` on; never starts inside a surrogate pair. */
function from(text: string, start: number) {
  if (start <= 0) return text
  let begin = start
  if (lowSurrogate(text.charCodeAt(begin))) begin += 1
  return `…${text.slice(begin)}`
}

function tidy(text: string) {
  return text
    .replace(/[^\S\n]+/gu, ' ')
    .replace(/\s*\n\s*/gu, '\n')
    .trim()
}

/** Where in the text words start with one of the search words. */
function hits(text: string, words: readonly string[]) {
  const found: number[] = []
  for (const match of text.matchAll(wordPattern)) {
    const folded = fold(match[0])
    if (words.some((word) => folded.startsWith(word))) found.push(match.index)
  }
  return found
}

/**
 * The recognised text around the search words, at most `budget`
 * characters: the pages with most hits first, each from a little before
 * its first hit. Without any hit (the summary matched), the first page.
 */
export function excerptOf(
  ocrText: string | null,
  words: readonly string[],
  budget: number,
) {
  const pages = textPages(ocrText)
    .map(tidy)
    .map((text, index) => ({ text, index, hits: hits(text, words) }))
    .filter((page) => page.text !== '')
  const ranked = pages
    .filter((page) => page.hits.length > 0)
    .sort((a, b) => b.hits.length - a.hits.length || a.index - b.index)
  const chosen = ranked.length > 0 ? ranked : pages.slice(0, 1)
  const separator = '\n…\n'
  let text = ''
  for (const page of chosen) {
    const room = budget - text.length - (text ? separator.length : 0)
    if (room < questionLimits.minExcerptChars / 2) break
    const start = Math.max(0, (page.hits[0] ?? 0) - 200)
    const part = cut(from(page.text, start), room)
    text = text ? `${text}${separator}${part}` : part
  }
  return text
}

export interface FoundLetter {
  documentId: number
  letter: QuestionLetter
  excerpt: LetterExcerpt
}

export interface SearchResult {
  letters: FoundLetter[]
  /** Matching letters the rule in eligible.ts kept out. */
  excludedMatches: number
}

type Row = {
  id: number
  subject: string | null
  summary: string | null
  letterDate: string | null
  ocrText: string | null
  senderName: string | null
  /** What goes to the provider: only what the analysis read from it. */
  readSender: string | null
  readSummary: string | null
  readLetterDate: string | null
}

/** Whether the household set this field of the letter by hand. */
function setByHand(field: 'summary' | 'letter_date') {
  return `(NOT json_valid(d.user_fields) OR EXISTS (
    SELECT 1 FROM json_each(d.user_fields) f WHERE f.value = '${field}'))`
}

function excerptSize(excerpt: LetterExcerpt) {
  return (
    excerpt.senderName.length +
    excerpt.letterDate.length +
    excerpt.subject.length +
    excerpt.summary.length +
    excerpt.text.length
  )
}

/**
 * Searches the letters for a question and builds the excerpts that may go
 * to `provider`, best match first, within `questionLimits`.
 */
export function searchLetters(
  sqlite: Sqlite,
  provider: AiProvider,
  question: string,
): SearchResult {
  const words = questionWords(question)
  if (words.length === 0) return { letters: [], excludedMatches: 0 }
  const match = ftsQuery(words)
  // The summary weighs more than the recognised text; the file name, also
  // in the index, does not count.
  const matches = `(SELECT rowid AS id, bm25(document_fts, 2.0, 1.0, 0.0) AS rank
    FROM document_fts WHERE document_fts MATCH @match)`
  const excludedMatches = sqlite
    .prepare<{ match: string; provider: AiProvider }, number>(
      `SELECT count(*) FROM ${matches} m
       JOIN ${activeDocument} d ON d.id = m.id
       WHERE d.id NOT IN (SELECT x.id FROM ${eligibleDocument} x)`,
    )
    .pluck()
    .get({ match, provider })!
  const rows = sqlite
    .prepare<{ match: string; provider: AiProvider; limit: number }, Row>(
      `SELECT d.id, d.subject, d.letter_date AS letterDate,
         d.ocr_text AS ocrText, s.name AS senderName, d.summary,
         -- Sent along is only what the analysis read from this very letter.
         -- The sender's name in the directory may have been typed, renamed
         -- or merged with another sender (also one of a private letter), so
         -- it stays here; a summary or a date set by hand is the household's
         -- own text, like a note; a date taken from the arrival day was
         -- never read from the letter.
         d.sender_name_read AS readSender,
         CASE WHEN NOT ${setByHand('summary')} THEN d.summary END
           AS readSummary,
         CASE WHEN NOT ${setByHand('letter_date')}
             AND coalesce(d.letter_date_from_arrival, 0) = 0
           THEN d.letter_date END AS readLetterDate
       FROM ${matches} m
       JOIN ${eligibleDocument} d ON d.id = m.id
       LEFT JOIN sender s ON s.id = d.sender_id
       ORDER BY m.rank, d.id
       LIMIT @limit`,
    )
    .all({ match, provider, limit: questionLimits.maxLetters })

  const letters: FoundLetter[] = []
  let total = 0
  for (const row of rows) {
    const excerpt: LetterExcerpt = {
      label: `B${letters.length + 1}`,
      senderName: cut(row.readSender ?? '', questionLimits.maxSenderChars),
      letterDate: row.readLetterDate ?? '',
      subject: cut(row.subject ?? '', questionLimits.maxSubjectChars),
      summary: cut(row.readSummary ?? '', questionLimits.maxSummaryChars),
      text: '',
    }
    const room = Math.min(
      questionLimits.maxExcerptChars,
      questionLimits.maxTotalChars - total - excerptSize(excerpt),
    )
    if (room < questionLimits.minExcerptChars) break
    excerpt.text = excerptOf(row.ocrText, words, room)
    total += excerptSize(excerpt)
    letters.push({
      documentId: row.id,
      letter: {
        documentId: row.id,
        subject: row.subject,
        senderName: row.senderName,
        letterDate: row.letterDate,
      },
      excerpt,
    })
  }
  return { letters, excludedMatches }
}
