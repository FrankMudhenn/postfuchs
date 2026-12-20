import { z } from 'zod'

/**
 * "Fragen an deine Briefe": the household asks in its own words, PostFuchs
 * searches the letters locally and sends only matching excerpts of letters
 * the provider in use already analysed. Nothing is stored apart from the
 * cost of each question (no question, no answer, no history).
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
    provider: z.enum(['anthropic', 'openai']),
    model: z.string(),
    cost: questionCostSchema,
  }),
  // No letter that may go to the provider matched: nothing was sent.
  z.strictObject({
    result: z.literal('no-matches'),
    excludedMatches: excludedMatchesSchema,
  }),
])
export type QuestionResponse = z.infer<typeof questionResponseSchema>
