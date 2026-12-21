import { z } from 'zod'

/**
 * "Fragen an deine Briefe": the household asks in its own words, PostFuchs
 * searches the letters locally and sends only matching excerpts of letters
 * the provider in use already analysed.
 *
 * Stage 2: before the search the provider may suggest search criteria from
 * the question alone (nothing of the letters goes along); sums of payments
 * are worked out by the server and never by the provider; each account
 * keeps a local history of its questions that it can delete.
 */

/** Longest question, in UTF-16 code units (what `string.length` counts). */
export const maxQuestionLength = 500

export const questionRequestSchema = z.strictObject({
  question: z.string().trim().min(1).max(maxQuestionLength),
})
export type QuestionRequest = z.infer<typeof questionRequestSchema>

/** A letter as the answer names it: never its text, only what lists show. */
export const questionLetterSchema = z.strictObject({
  documentId: z.int().positive(),
  /** The subject the analysis wrote; null if there is none. */
  subject: z.string().nullable(),
  senderName: z.string().nullable(),
  /** YYYY-MM-DD as read from the letter; null if unknown. */
  letterDate: z.string().nullable(),
})
export type QuestionLetter = z.infer<typeof questionLetterSchema>

/** What one question cost; `microUsd` is null when it cannot be known. */
export const questionCostSchema = z.strictObject({
  currency: z.literal('USD'),
  microUsd: z.int().nonnegative().nullable(),
})
export type QuestionCost = z.infer<typeof questionCostSchema>

/**
 * `excludedMatches`: how many letters matched the search but could not be
 * included (private, never analysed, or analysed by another provider than
 * the one in use). Only the number: nothing about those letters.
 */
const excludedMatchesSchema = z.int().nonnegative()

const providerSchema = z.enum(['anthropic', 'openai'])

/** Most private letters a response lists (`privateMatches`). */
export const maxPrivateMatches = 8
/** Most payments a sum lists; the sum itself covers all of them. */
export const maxSumPayments = 50
/** Most entries the history keeps per account; the oldest drop out. */
export const maxHistoryEntries = 200
/** Most entries one page of the history list returns. */
export const maxHistoryPage = 50

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u)
const periodSchema = z
  .strictObject({ from: dateSchema.nullable(), to: dateSchema.nullable() })
  .nullable()

/** Which payments a sum takes: paid, open, or both. */
export const paymentSumStatuses = ['paid', 'open', 'all'] as const
export const paymentSumStatusSchema = z.enum(paymentSumStatuses)
export type PaymentSumStatus = z.infer<typeof paymentSumStatusSchema>

/**
 * What the search used. `criteria`: whether the provider's suggestions were
 * used (false: the first step failed or was unusable, only the words of the
 * question were searched). `words` are the extra words from the provider,
 * already cleaned; the words of the question always count as well.
 * `period` is inclusive on both ends; either end may be open.
 */
export const questionSearchSchema = z.strictObject({
  criteria: z.boolean(),
  /**
   * Why the first step's suggestions were not used (`criteria: false`):
   * `error` (the request failed), `truncated` (the answer was cut off at
   * the output limit), `invalid` (an answer of the wrong form); null when
   * they were used.
   */
  fallback: z.enum(['error', 'truncated', 'invalid']).nullable(),
  words: z.array(z.string()),
  senderHint: z.string().nullable(),
  period: periodSchema,
})
export type QuestionSearch = z.infer<typeof questionSearchSchema>

/**
 * Fields every response has since stage 2 (only for the page, never sent
 * to the provider):
 * - `privateLettersExist`: the household has at least one private letter
 *   outside the trash, so the page can say "private letters are not
 *   included" under every answer and sum.
 * - `saved`: the question was written to the account's history; false if
 *   saving failed (the answer still arrives).
 * - `historyId`: the history entry, null when not saved.
 * - `search`: what the search used (see questionSearchSchema).
 */
const stageTwoFields = {
  privateLettersExist: z.boolean(),
  saved: z.boolean(),
  historyId: z.int().positive().nullable(),
  search: questionSearchSchema,
}

/**
 * The date a payment counts on for the period of a sum: the day it was paid
 * (`paid`), else its due date (`due`), else the letter's date or, without
 * one, the day the letter arrived (`letter`).
 */
export const paymentDateKinds = ['paid', 'due', 'letter'] as const

export const questionSumPaymentSchema = z.strictObject({
  paymentId: z.int().positive(),
  letter: questionLetterSchema,
  recipient: z.string(),
  /** For an open payment what is still to pay, for a paid one what was paid. */
  amountCents: z.int(),
  currency: z.string(),
  status: z.enum(['bezahlt', 'offen']),
  date: dateSchema,
  dateKind: z.enum(paymentDateKinds),
})
export type QuestionSumPayment = z.infer<typeof questionSumPaymentSchema>

/** One total per currency; amounts in different currencies never add up. */
export const questionSumTotalSchema = z.strictObject({
  currency: z.string(),
  amountCents: z.int(),
  count: z.int().nonnegative(),
})
export type QuestionSumTotal = z.infer<typeof questionSumTotalSchema>

/** A sender the local search matched the provider's sender hint with. */
export const questionSumSenderSchema = z.strictObject({
  senderId: z.int().positive(),
  name: z.string(),
})

/**
 * What a sum was narrowed by: the matched senders, the letters matching
 * the content words of the question, both, or nothing but the period and
 * status (`all`, only when the question names neither a sender nor a
 * subject). `none`: nothing was summed (see `unclear`).
 */
export const sumBases = [
  'sender',
  'words',
  'sender-and-words',
  'all',
  'none',
] as const

/** The sum as the server worked it out; also kept in the history. */
const sumFields = {
  status: paymentSumStatusSchema,
  /**
   * The hint the sum was filtered by (matched against sender names, their
   * other spellings and a payment's recipient); null: no filter by sender.
   */
  senderHint: z.string().nullable(),
  /** The senders the hint matched; empty with a hint: none matched. */
  senders: z.array(questionSumSenderSchema),
  /** Whether payments matched by their recipient alone were included. */
  recipientMatched: z.boolean(),
  period: periodSchema,
  totals: z.array(questionSumTotalSchema),
  /** All payments in the sum (also those beyond the listed ones). */
  paymentCount: z.int().nonnegative(),
  payments: z.array(questionSumPaymentSchema).max(maxSumPayments),
  /** Payments in the sum but not listed (over `maxSumPayments`). */
  morePayments: z.int().nonnegative(),
  /** Matching payments of private letters, left out of the sum. */
  privatePaymentsExcluded: z.int().nonnegative(),
  /** Matching payments of "Altbestand" letters (count as settled), left out. */
  legacyPaymentsExcluded: z.int().nonnegative(),
  // Added after a0cf350 ("Stufe 2 – Nachtrag"):
  basis: z.enum(sumBases),
  /** The content words payments were matched by (their letters' text). */
  words: z.array(z.string()),
  /**
   * The provider named a sender or a period PostFuchs could not use (no
   * sender matched, the hint was unusable, the dates were invalid). Then
   * nothing is summed (`basis: 'none'`, no totals): ask more precisely.
   */
  unclear: z.array(z.enum(['sender', 'period'])),
  /**
   * Paid and open apart: for `status: 'all'` `totals` stays empty, because
   * a paid invoice and an open reminder of the same claim must never add
   * up. For `paid` or `open` the other list is empty.
   */
  paidTotals: z.array(questionSumTotalSchema),
  openTotals: z.array(questionSumTotalSchema),
  /**
   * Bank transfers that cover no payment (entered without a letter) in the
   * period, of the matched sender if there is one: not in the sum.
   */
  transfersWithoutLetterNotCounted: z.int().nonnegative(),
  /**
   * Transfers paying payments of this sum whose amount differs from what
   * the payments add up to: the sum uses the payments' amounts.
   */
  transfersWithDifferentAmount: z.int().nonnegative(),
}

export const questionResponseSchema = z.discriminatedUnion('result', [
  z.strictObject({
    result: z.literal('answer'),
    /** Written by the provider in the household's language. */
    answer: z.string(),
    /** Letters the answer is based on: always among `usedLetters`. */
    sources: z.array(questionLetterSchema),
    /** Letters whose excerpts went to the provider for this question. */
    usedLetters: z.array(questionLetterSchema),
    excludedMatches: excludedMatchesSchema,
    provider: providerSchema,
    model: z.string(),
    /** Both requests together (search criteria and answer). */
    cost: questionCostSchema,
    /** Private letters matching the search: shown only, never sent. */
    privateMatches: z.array(questionLetterSchema).max(maxPrivateMatches),
    ...stageTwoFields,
  }),
  // No letter that may go to the provider matched: no letter was sent. The
  // question itself went out for the search criteria (cost of that step).
  z.strictObject({
    result: z.literal('no-matches'),
    excludedMatches: excludedMatchesSchema,
    provider: providerSchema,
    model: z.string(),
    cost: questionCostSchema,
    privateMatches: z.array(questionLetterSchema).max(maxPrivateMatches),
    ...stageTwoFields,
  }),
  // A sum of stored payments, worked out by the server. Neither the sum nor
  // the payments went to the provider; the cost is that of the first step.
  z.strictObject({
    result: z.literal('sum'),
    ...sumFields,
    provider: providerSchema,
    model: z.string(),
    cost: questionCostSchema,
    ...stageTwoFields,
  }),
])
export type QuestionResponse = z.infer<typeof questionResponseSchema>

/**
 * A history entry as the page shows it. Letters are checked against the
 * current state when the list is read: letters now in the trash or private
 * are left out (no link, no title) and only counted in `hiddenLetters`;
 * payments of such letters are left out of `payments` the same way (the
 * totals stay as they were).
 */
export const questionHistoryEntrySchema = z.strictObject({
  id: z.int().positive(),
  /** ISO timestamp (UTC). */
  askedAt: z.string(),
  question: z.string(),
  provider: providerSchema,
  model: z.string(),
  cost: questionCostSchema,
  /** How many private letters matched then (only the number is kept). */
  privateMatchCount: z.int().nonnegative(),
  hiddenLetters: z.int().nonnegative(),
  outcome: z.discriminatedUnion('result', [
    z.strictObject({
      result: z.literal('answer'),
      answer: z.string(),
      sources: z.array(questionLetterSchema),
      usedLetters: z.array(questionLetterSchema),
      excludedMatches: excludedMatchesSchema,
    }),
    z.strictObject({
      result: z.literal('no-matches'),
      excludedMatches: excludedMatchesSchema,
    }),
    z.strictObject({ result: z.literal('sum'), ...sumFields }),
  ]),
})
export type QuestionHistoryEntry = z.infer<typeof questionHistoryEntrySchema>

/** GET /api/questions/history?before=<id>&limit=<n>: newest first. */
export const questionHistoryQuerySchema = z.strictObject({
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(maxHistoryPage).default(20),
})
export type QuestionHistoryQuery = z.infer<typeof questionHistoryQuerySchema>

export const questionHistoryListSchema = z.strictObject({
  entries: z.array(questionHistoryEntrySchema),
  /** Older entries exist: ask again with `before` = the last entry's id. */
  hasMore: z.boolean(),
})
export type QuestionHistoryList = z.infer<typeof questionHistoryListSchema>

/** DELETE of one entry or of the whole own history. */
export const questionHistoryDeletedSchema = z.strictObject({
  deleted: z.int().nonnegative(),
})
export type QuestionHistoryDeleted = z.infer<
  typeof questionHistoryDeletedSchema
>
