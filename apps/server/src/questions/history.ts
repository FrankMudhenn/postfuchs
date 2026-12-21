// The local history of questions (stage 2): per account, newest first, at
// most `maxHistoryEntries` per account, deletable one by one or all at once.
// It never goes to a provider and never into a log.
//
// An entry names letters (sources, letters sent along, letters of the
// payments in a sum) only by number; titles, senders and dates are read
// from the current state when the list is shown, and letters now in the
// trash or private are left out there. An answer may repeat a letter's
// content, so an entry goes entirely when a letter it names is deleted for
// good (trash/trash.ts) or becomes private (analysis/release.ts):
// `forgetLetter`.
import {
  maxHistoryEntries,
  paymentDateKinds,
  paymentSumStatusSchema,
  questionCostSchema,
  questionSumSenderSchema,
  questionSumTotalSchema,
  sumBases,
  type QuestionHistoryEntry,
  type QuestionHistoryList,
  type QuestionLetter,
} from '@postfuchs/shared'
import { z } from 'zod'
import type { openDatabase } from '../database.js'
import { activeDocument } from '../documents/active.js'

type Database = ReturnType<typeof openDatabase>
type Sqlite = Database['sqlite']

const ids = z.array(z.int().positive())
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u)
const period = z
  .strictObject({ from: date.nullable(), to: date.nullable() })
  .nullable()

/** What is kept of a sum: the payments only with their letter's number. */
const storedSumSchema = z.strictObject({
  result: z.literal('sum'),
  status: paymentSumStatusSchema,
  senderHint: z.string().nullable(),
  senders: z.array(questionSumSenderSchema),
  recipientMatched: z.boolean(),
  period,
  totals: z.array(questionSumTotalSchema),
  paymentCount: z.int().nonnegative(),
  payments: z.array(
    z.strictObject({
      paymentId: z.int().positive(),
      documentId: z.int().positive(),
      recipient: z.string(),
      amountCents: z.int(),
      currency: z.string(),
      status: z.enum(['bezahlt', 'offen']),
      date,
      dateKind: z.enum(paymentDateKinds),
    }),
  ),
  morePayments: z.int().nonnegative(),
  privatePaymentsExcluded: z.int().nonnegative(),
  legacyPaymentsExcluded: z.int().nonnegative(),
  basis: z.enum(sumBases),
  words: z.array(z.string()),
  unclear: z.array(z.enum(['sender', 'period'])),
  paidTotals: z.array(questionSumTotalSchema),
  openTotals: z.array(questionSumTotalSchema),
  transfersWithoutLetterNotCounted: z.int().nonnegative(),
  transfersWithDifferentAmount: z.int().nonnegative(),
})

/** The stored JSON of an entry; checked when written and when read. */
export const storedOutcomeSchema = z.strictObject({
  provider: z.enum(['anthropic', 'openai']),
  model: z.string(),
  cost: questionCostSchema,
  privateMatchCount: z.int().nonnegative(),
  outcome: z.discriminatedUnion('result', [
    z.strictObject({
      result: z.literal('answer'),
      answer: z.string(),
      sourceIds: ids,
      usedIds: ids,
      excludedMatches: z.int().nonnegative(),
    }),
    z.strictObject({
      result: z.literal('no-matches'),
      excludedMatches: z.int().nonnegative(),
    }),
    storedSumSchema,
  ]),
})
export type StoredOutcome = z.infer<typeof storedOutcomeSchema>

/**
 * Saves an entry and drops the account's oldest beyond `max`. `letters`:
 * every letter the entry names or whose data went into it (for a sum all
 * letters of its payments, also those not listed).
 */
export function saveHistory(
  database: Database,
  entry: {
    accountId: number
    askedAt: string
    question: string
    stored: StoredOutcome
    letters: readonly number[]
  },
  max: number = maxHistoryEntries,
): number | null {
  const stored = storedOutcomeSchema.parse(entry.stored)
  const { sqlite } = database
  const letters = [...new Set(entry.letters)]
  return sqlite
    .transaction(() => {
      // The question may have taken minutes: in the meantime the account
      // may be gone, and a letter named may have become private or gone to
      // the trash (or been deleted for good). Then nothing is kept: the
      // clean-up of those steps has already run and would miss this entry.
      const accountActive = sqlite
        .prepare<[number], number>(
          'SELECT 1 FROM user_account WHERE id = ? AND deleted_at IS NULL',
        )
        .pluck()
        .get(entry.accountId)
      if (accountActive !== 1) return null
      if (shownLetters(sqlite, letters).size !== letters.length) return null
      const id = Number(
        sqlite
          .prepare(
            `INSERT INTO question_history (account_id, asked_at, question, outcome)
             VALUES (?, ?, ?, ?)`,
          )
          .run(
            entry.accountId,
            entry.askedAt,
            entry.question,
            JSON.stringify(stored),
          ).lastInsertRowid,
      )
      sqlite
        .prepare(
          `INSERT OR IGNORE INTO question_history_document (history_id, document_id)
           SELECT ?, value FROM json_each(?)`,
        )
        .run(id, JSON.stringify(letters))
      sqlite
        .prepare(
          `DELETE FROM question_history WHERE account_id = @account
             AND id NOT IN (SELECT id FROM question_history
               WHERE account_id = @account ORDER BY id DESC LIMIT @max)`,
        )
        .run({ account: entry.accountId, max })
      return id
    })
    .immediate()
}

/**
 * Removes every entry that names the letter; called in the same
 * transaction that deletes it for good or makes it private.
 */
export function forgetLetter(sqlite: Sqlite, documentId: number) {
  sqlite
    .prepare(
      `DELETE FROM question_history WHERE id IN (
         SELECT history_id FROM question_history_document WHERE document_id = ?)`,
    )
    .run(documentId)
}

export function deleteHistoryEntry(
  sqlite: Sqlite,
  accountId: number,
  id: number,
): number {
  return sqlite
    .prepare('DELETE FROM question_history WHERE id = ? AND account_id = ?')
    .run(id, accountId).changes
}

export function deleteAllHistory(sqlite: Sqlite, accountId: number): number {
  return sqlite
    .prepare('DELETE FROM question_history WHERE account_id = ?')
    .run(accountId).changes
}

/**
 * Letters as lists show them, only those outside the trash that are not
 * private; the others are missing from the map.
 */
export function shownLetters(
  sqlite: Sqlite,
  documentIds: readonly number[],
): Map<number, QuestionLetter> {
  if (documentIds.length === 0) return new Map()
  const rows = sqlite
    .prepare<[string], QuestionLetter>(
      `SELECT d.id AS documentId, d.subject, s.name AS senderName,
         d.letter_date AS letterDate
       FROM ${activeDocument} d LEFT JOIN sender s ON s.id = d.sender_id
       WHERE d.source <> 'privat'
         AND d.id IN (SELECT value FROM json_each(?))`,
    )
    .all(JSON.stringify([...new Set(documentIds)]))
  return new Map(rows.map((row) => [row.documentId, row]))
}

type HistoryRow = {
  id: number
  askedAt: string
  question: string
  outcome: string
}

function toEntry(sqlite: Sqlite, row: HistoryRow): QuestionHistoryEntry | null {
  const parsed = storedOutcomeSchema.safeParse(JSON.parse(row.outcome))
  if (!parsed.success) return null
  const stored = parsed.data
  const { outcome } = stored
  const named =
    outcome.result === 'answer'
      ? [...outcome.usedIds, ...outcome.sourceIds]
      : outcome.result === 'sum'
        ? outcome.payments.map((payment) => payment.documentId)
        : []
  const letters = shownLetters(sqlite, named)
  const hidden = new Set(named.filter((id) => !letters.has(id)))
  const pick = (list: number[]) =>
    list.flatMap((id) => {
      const letter = letters.get(id)
      return letter ? [letter] : []
    })
  const base = {
    id: row.id,
    askedAt: row.askedAt,
    question: row.question,
    provider: stored.provider,
    model: stored.model,
    cost: stored.cost,
    privateMatchCount: stored.privateMatchCount,
    hiddenLetters: hidden.size,
  }
  if (outcome.result === 'answer')
    return {
      ...base,
      outcome: {
        result: 'answer',
        answer: outcome.answer,
        sources: pick(outcome.sourceIds),
        usedLetters: pick(outcome.usedIds),
        excludedMatches: outcome.excludedMatches,
      },
    }
  if (outcome.result === 'no-matches')
    return {
      ...base,
      outcome: {
        result: 'no-matches',
        excludedMatches: outcome.excludedMatches,
      },
    }
  const { payments, ...sum } = outcome
  return {
    ...base,
    outcome: {
      ...sum,
      payments: payments.flatMap(({ documentId, ...payment }) => {
        const letter = letters.get(documentId)
        return letter ? [{ ...payment, letter }] : []
      }),
    },
  }
}

/** The account's own entries, newest first. */
export function listHistory(
  sqlite: Sqlite,
  accountId: number,
  query: { before?: number; limit: number },
): QuestionHistoryList {
  const rows = sqlite
    .prepare<
      { account: number; before: number | null; limit: number },
      HistoryRow
    >(
      `SELECT id, asked_at AS askedAt, question, outcome
       FROM question_history
       WHERE account_id = @account AND (@before IS NULL OR id < @before)
       ORDER BY id DESC LIMIT @limit`,
    )
    .all({
      account: accountId,
      before: query.before ?? null,
      limit: query.limit + 1,
    })
  const entries = rows
    .slice(0, query.limit)
    .flatMap((row) => toEntry(sqlite, row) ?? [])
  return { entries, hasMore: rows.length > query.limit }
}
