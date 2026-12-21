import {
  questionHistoryDeletedSchema,
  questionHistoryListSchema,
  type QuestionCost,
  type QuestionHistoryEntry,
  type QuestionHistoryList,
  type QuestionLetter,
  type QuestionResponse,
  type QuestionSearch,
} from '@postfuchs/shared'
import type { InfiniteData, QueryClient } from '@tanstack/react-query'
import i18n from 'i18next'
import { apiFetch, parseResponse } from './api'
import { formatDate } from './documents'
import { formatAmount } from './payments'

export const questionsPath = '/api/questions'
const historyPath = '/api/questions/history'
/** Entries per page of the history; the server allows up to 50. */
export const historyPageSize = 20

/**
 * The account's own history. It lives only in the query cache, which
 * `endPage` empties on every sign-out and account change; nothing of it
 * goes to browser storage.
 */
export const questionHistoryKey = ['questions', 'history'] as const

export type HistoryPages = InfiniteData<QuestionHistoryList, number | undefined>

export async function fetchHistoryPage(
  client: QueryClient,
  before: number | undefined,
  signal: AbortSignal,
) {
  const params = new URLSearchParams({ limit: String(historyPageSize) })
  if (before !== undefined) params.set('before', String(before))
  return parseResponse(
    questionHistoryListSchema,
    await apiFetch(client, `${historyPath}?${params}`, { signal }),
  )
}

export async function deleteHistoryEntry(client: QueryClient, id: number) {
  return parseResponse(
    questionHistoryDeletedSchema,
    await apiFetch(client, `${historyPath}/${id}`, { method: 'DELETE' }),
  )
}

export async function deleteWholeHistory(client: QueryClient) {
  return parseResponse(
    questionHistoryDeletedSchema,
    await apiFetch(client, historyPath, { method: 'DELETE' }),
  )
}

export type QuestionOutcome = QuestionHistoryEntry['outcome']

/**
 * What a card shows of a finished question, fresh or from the history.
 * Fresh answers know more than the history keeps: what the search used,
 * the private letters that matched and whether private letters exist.
 */
export type AnsweredQuestion = {
  question: string
  /** ISO time from the history; null for an answer just given. */
  askedAt: string | null
  outcome: QuestionOutcome
  provider: QuestionResponse['provider']
  model: string
  cost: QuestionCost
  historyId: number | null
  /** False: the answer could not be written to the history. */
  saved: boolean
  search: QuestionSearch | null
  privateMatches: QuestionLetter[] | null
  /** History only: how many private letters matched then. */
  privateMatchCount: number
  /** Null in the history, which does not keep it. */
  privateLettersExist: boolean | null
  hiddenLetters: number
}

export function answeredFromResponse(
  question: string,
  response: QuestionResponse,
): AnsweredQuestion {
  const common = {
    question,
    askedAt: null,
    provider: response.provider,
    model: response.model,
    cost: response.cost,
    historyId: response.historyId,
    saved: response.saved,
    search: response.search,
    privateLettersExist: response.privateLettersExist,
    hiddenLetters: 0,
  }
  switch (response.result) {
    case 'answer': {
      const { answer, sources, usedLetters, excludedMatches } = response
      return {
        ...common,
        outcome: {
          result: 'answer',
          answer,
          sources,
          usedLetters,
          excludedMatches,
        },
        privateMatches: response.privateMatches,
        privateMatchCount: response.privateMatches.length,
      }
    }
    case 'no-matches':
      return {
        ...common,
        outcome: {
          result: 'no-matches',
          excludedMatches: response.excludedMatches,
        },
        privateMatches: response.privateMatches,
        privateMatchCount: response.privateMatches.length,
      }
    case 'sum': {
      // Only the fields of the sum, as the history keeps them.
      const sum: Extract<QuestionOutcome, { result: 'sum' }> = {
        result: 'sum',
        status: response.status,
        senderHint: response.senderHint,
        senders: response.senders,
        recipientMatched: response.recipientMatched,
        period: response.period,
        totals: response.totals,
        paymentCount: response.paymentCount,
        payments: response.payments,
        morePayments: response.morePayments,
        privatePaymentsExcluded: response.privatePaymentsExcluded,
        legacyPaymentsExcluded: response.legacyPaymentsExcluded,
        basis: response.basis,
        words: response.words,
        unclear: response.unclear,
        paidTotals: response.paidTotals,
        openTotals: response.openTotals,
        transfersWithoutLetterNotCounted:
          response.transfersWithoutLetterNotCounted,
        transfersWithDifferentAmount: response.transfersWithDifferentAmount,
      }
      return {
        ...common,
        outcome: sum,
        privateMatches: null,
        privateMatchCount: 0,
      }
    }
  }
}

export function answeredFromHistory(
  entry: QuestionHistoryEntry,
): AnsweredQuestion {
  return {
    question: entry.question,
    askedAt: entry.askedAt,
    outcome: entry.outcome,
    provider: entry.provider,
    model: entry.model,
    cost: entry.cost,
    historyId: entry.id,
    saved: true,
    search: null,
    privateMatches: null,
    privateMatchCount: entry.privateMatchCount,
    privateLettersExist: null,
    hiddenLetters: entry.hiddenLetters,
  }
}

/** A period with either end open, e.g. "01.01.2026 bis 31.12.2026". */
export function periodText(period: QuestionSearch['period']) {
  if (!period || (period.from === null && period.to === null)) return null
  const from = formatDate(period.from)
  const to = formatDate(period.to)
  if (from && to) return i18n.t('questions:period.both', { from, to })
  if (from) return i18n.t('questions:period.from', { from })
  return i18n.t('questions:period.to', { to })
}

type Sum = Extract<QuestionOutcome, { result: 'sum' }>
type Totals = Sum['totals']

function amounts(totals: Totals) {
  return totals
    .map((total) => formatAmount(total.amountCents, total.currency))
    .join(', ')
}

/** What PostFuchs could not use; the sum then has no amounts at all. */
export function unclearText(unclear: Sum['unclear']) {
  const sender = unclear.includes('sender')
  const period = unclear.includes('period')
  const what =
    sender && period ? 'both' : sender ? 'sender' : period ? 'period' : null
  return what === null ? null : i18n.t(`questions:sum.unclear.${what}`)
}

/** The sum in one sentence for the live region. */
export function sumAnnouncement(sum: Sum) {
  const unclear = unclearText(sum.unclear)
  if (unclear !== null) return unclear
  if (sum.status === 'all')
    return i18n.t('questions:sum.announceApart', {
      paid:
        sum.paidTotals.length > 0
          ? amounts(sum.paidTotals)
          : i18n.t('questions:sum.nothing'),
      open:
        sum.openTotals.length > 0
          ? amounts(sum.openTotals)
          : i18n.t('questions:sum.nothing'),
    })
  return sum.totals.length > 0
    ? i18n.t('questions:sum.announce', { amounts: amounts(sum.totals) })
    : i18n.t('questions:sum.none')
}

/** What the live region says when a question is answered. */
export function announcementOf(answered: AnsweredQuestion) {
  const { outcome } = answered
  if (outcome.result === 'answer') return outcome.answer
  if (outcome.result === 'sum') return sumAnnouncement(outcome)
  return i18n.t(
    outcome.excludedMatches > 0
      ? 'questions:entry.noAllowedMatches'
      : 'questions:entry.noMatches',
  )
}
