import { randomUUID } from 'node:crypto'
import type {
  AiProvider,
  ApiErrorCode,
  QuestionCost,
  QuestionLetter,
  QuestionResponse,
} from '@postfuchs/shared'
import type { Database } from '../auth/accounts.js'
import type { AnalysisErrorCode } from '../analysis/errors.js'
import { runCost, type RunCost } from '../analysis/prices.js'
import { localToday } from '../calendar.js'
import type {
  Answerer,
  ProviderFetch,
  ProviderOptions,
  Usage,
} from '../analysis/provider.js'
import { createAnswerer } from '../analysis/providers/index.js'
import { questionRuns } from '../db/schema.js'
import type { AiSettingsStore } from '../settings/ai-settings.js'
import { householdLanguage } from '../settings/household.js'
import { eligibleIds } from './eligible.js'
import type { InstanceLimit } from './limit.js'
import {
  cleanCriteria,
  matchSenders,
  noCriteria,
  searchInfo,
} from './criteria.js'
import { saveHistory, shownLetters } from './history.js'
import {
  privateLettersExist,
  questionWords,
  searchLetters,
  searchPrivateLetters,
} from './search.js'
import { contentWords, sumPayments } from './sum.js'

export interface QuestionOptions {
  database: Database
  aiSettings: Pick<AiSettingsStore, 'resolve' | 'hold'>
  fetch?: ProviderFetch
  now?: () => Date
  answerer?: (provider: AiProvider, options: ProviderOptions) => Answerer
  /** The limit for the whole instance (questions/limit.ts). */
  limit?: InstanceLimit
  /** Tests only: runs between the search and the check before sending. */
  beforeSend?: () => void
  /** Tests only: entries kept per account (default maxHistoryEntries). */
  historyLimit?: number
}

export type QuestionOutcome =
  | { response: QuestionResponse; error?: never }
  | { response?: never; error: { status: number; code: ApiErrorCode } }

/** How a failed request to the provider is reported to the page. */
export function questionErrorOf(code: AnalysisErrorCode): {
  status: number
  code: ApiErrorCode
} {
  switch (code) {
    case 'auth':
      return { status: 502, code: 'question-provider-auth' }
    case 'billing':
      return { status: 502, code: 'question-provider-billing' }
    case 'rate_limit':
    case 'overloaded':
      return { status: 503, code: 'question-provider-busy' }
    case 'network':
    case 'unreachable':
    case 'timeout':
    case 'server_error':
    case 'receipt_unknown':
    case 'aborted':
      return { status: 503, code: 'question-provider-unreachable' }
    case 'refusal':
      return { status: 502, code: 'question-provider-refused' }
    case 'model_unavailable':
      return { status: 502, code: 'question-model-unavailable' }
    default:
      return { status: 502, code: 'question-provider-failed' }
  }
}

/**
 * Failures of the first step after which nothing can work: the key is
 * refused, there is no balance, the model is unavailable, or the page gave
 * up. Any other failure falls back to the words of the question.
 */
const stopsAtCriteria: readonly AnalysisErrorCode[] = [
  'auth',
  'billing',
  'model_unavailable',
  'aborted',
]

/** The cost of all requests of one question; unknown if any is. */
function totalCost(costs: readonly RunCost[]): QuestionCost {
  let microUsd = 0
  for (const cost of costs) {
    if (cost.kind === 'unknown') return { currency: 'USD', microUsd: null }
    if (cost.kind === 'known') microUsd += cost.microUsd
  }
  return { currency: 'USD', microUsd }
}

/**
 * Answers a question from the letters. Reads only: no letter, payment or
 * task changes. Kept are the cost of each request and, for `accountId`,
 * the account's history entry.
 */
export async function askQuestion(
  options: QuestionOptions,
  question: string,
  /** Aborted when the page gives up (closed connection). */
  signal?: AbortSignal,
  /** The asking account; its history gets the entry. */
  accountId?: number,
): Promise<QuestionOutcome> {
  const { database, aiSettings } = options
  const { sqlite } = database
  const now = options.now ?? (() => new Date())
  const resolved = aiSettings.resolve()
  if (!resolved)
    return { error: { status: 409, code: 'question-ai-key-missing' } }
  // Like the analysis: while it is held (balance, request format, unclear
  // delivery), nothing goes to the provider.
  if (aiSettings.hold() !== undefined)
    return { error: { status: 409, code: 'question-held' } }
  // Before the search and the requests: each question may cost money. One
  // question counts once, however many requests it makes.
  if (options.limit && !options.limit.take())
    return { error: { status: 429, code: 'rate-limited' } }
  // The page is gone already: nothing goes out.
  if (signal?.aborted)
    return { error: { status: 503, code: 'question-provider-unreachable' } }

  const { provider, model } = resolved
  const answerer = (options.answerer ?? createAnswerer)(provider, {
    apiKey: resolved.apiKey,
    model,
    fetch: options.fetch,
  })
  const questionId = randomUUID()
  const costs: RunCost[] = []
  let answeredBy: string = model
  const askedAt = now().toISOString()

  // Step 1: search criteria from the question alone (criteria.ts).
  const ownWords = questionWords(question)
  let criteria = noCriteria
  {
    const startedAt = now().toISOString()
    const outcome = await answerer.criteria(question, localToday(now()), signal)
    costs.push(
      recordRun(options, {
        startedAt,
        finishedAt: now().toISOString(),
        provider,
        requestedModel: model,
        usage: outcome.usage,
        errorCode: outcome.errorCode,
        step: 'criteria',
        questionId,
      }),
    )
    if (outcome.usage) answeredBy = outcome.usage.model
    if (outcome.errorCode !== undefined) {
      if (signal?.aborted || stopsAtCriteria.includes(outcome.errorCode))
        return { error: questionErrorOf(outcome.errorCode) }
      // Cut off at the output limit: shown apart, as it may need a change.
      if (outcome.errorCode === 'max_tokens')
        criteria = { ...noCriteria, fallback: 'truncated' }
    } else criteria = cleanCriteria(outcome.result, ownWords)
  }
  if (signal?.aborted)
    return { error: { status: 503, code: 'question-provider-unreachable' } }

  const senders = matchSenders(sqlite, criteria.senderHint)
  const search = searchInfo(criteria)
  const privateExist = privateLettersExist(sqlite)

  // A sum is worked out here and goes nowhere: no second request.
  if (criteria.kind === 'sum') {
    const { letterIds, ...sum } = sumPayments(sqlite, {
      status: criteria.paymentStatus,
      senderHint: criteria.senderHint,
      senders,
      period: criteria.period,
      words: contentWords(question, [
        ...(criteria.senderHint === null ? [] : [criteria.senderHint]),
        ...senders.map((sender) => sender.name),
      ]),
      rejected: criteria.rejected,
    })
    const cost = totalCost(costs)
    const historyId = save(options, accountId, {
      askedAt,
      question,
      stored: {
        provider,
        model: answeredBy,
        cost,
        privateMatchCount: 0,
        outcome: {
          ...sum,
          result: 'sum',
          payments: sum.payments.map(({ letter, ...payment }) => ({
            ...payment,
            documentId: letter.documentId,
          })),
        },
      },
      letters: letterIds,
    })
    return {
      response: {
        result: 'sum',
        ...sum,
        provider,
        model: answeredBy,
        cost,
        privateLettersExist: privateExist,
        saved: historyId !== null,
        historyId,
        search,
      },
    }
  }

  const filters = {
    words: criteria.words,
    senderIds: senders.map((sender) => sender.senderId),
    period: criteria.period,
  }
  const found = searchLetters(sqlite, provider, question, filters)
  // For the page only: never part of the request below, not even as a count.
  const privates = searchPrivateLetters(sqlite, question, filters)
  options.beforeSend?.()
  // Right before sending, the rule once more: a letter that became private
  // or went to the trash meanwhile stays here.
  const allowed = eligibleIds(
    sqlite,
    provider,
    found.letters.map((letter) => letter.documentId),
  )
  const letters = found.letters.filter((letter) =>
    allowed.has(letter.documentId),
  )
  const excludedMatches =
    found.excludedMatches + found.letters.length - letters.length
  const pageOnly = {
    privateMatches: privates.letters,
    privateLettersExist: privateExist,
    search,
  }
  if (letters.length === 0) {
    const cost = totalCost(costs)
    const historyId = save(options, accountId, {
      askedAt,
      question,
      stored: {
        provider,
        model: answeredBy,
        cost,
        privateMatchCount: privates.count,
        outcome: { result: 'no-matches', excludedMatches },
      },
      letters: [],
    })
    return {
      response: {
        result: 'no-matches',
        excludedMatches,
        provider,
        model: answeredBy,
        cost,
        ...pageOnly,
        saved: historyId !== null,
        historyId,
      },
    }
  }

  // Step 2: the answer from the excerpts.
  const startedAt = now().toISOString()
  const outcome = await answerer.answer(
    question,
    letters.map((letter) => letter.excerpt),
    signal,
    householdLanguage(database.db),
  )
  costs.push(
    recordRun(options, {
      startedAt,
      finishedAt: now().toISOString(),
      provider,
      requestedModel: model,
      usage: outcome.usage,
      errorCode: outcome.errorCode,
      step: 'answer',
      questionId,
    }),
  )
  if (outcome.errorCode !== undefined)
    return { error: questionErrorOf(outcome.errorCode) }

  // Only letters that went along can be sources; anything else the
  // provider names is dropped.
  const byLabel = new Map(
    letters.map((letter) => [letter.excerpt.label, letter.letter]),
  )
  const sources: QuestionLetter[] = []
  for (const label of outcome.result.sources) {
    const letter = byLabel.get(label)
    if (letter && !sources.includes(letter)) sources.push(letter)
  }
  const cost = totalCost(costs)
  const sentIds = letters.map((letter) => letter.documentId)
  // A letter that became private, went to the trash or was deleted while
  // the provider worked is no longer named (the entry is not kept either:
  // saveHistory checks the same).
  const stillShown = shownLetters(sqlite, sentIds)
  const named = (letter: QuestionLetter) => stillShown.has(letter.documentId)
  const historyId = save(options, accountId, {
    askedAt,
    question,
    stored: {
      provider,
      model: outcome.usage.model,
      cost,
      privateMatchCount: privates.count,
      outcome: {
        result: 'answer',
        answer: outcome.result.answer,
        sourceIds: sources.map((letter) => letter.documentId),
        usedIds: sentIds,
        excludedMatches,
      },
    },
    letters: sentIds,
  })
  return {
    response: {
      result: 'answer',
      answer: outcome.result.answer,
      sources: sources.filter(named),
      usedLetters: letters.map((letter) => letter.letter).filter(named),
      excludedMatches,
      provider,
      model: outcome.usage.model,
      cost,
      ...pageOnly,
      saved: historyId !== null,
      historyId,
    },
  }
}

/**
 * Writes the history entry; a failure loses only the entry, never the
 * answer. Nothing of it is logged.
 */
function save(
  options: QuestionOptions,
  accountId: number | undefined,
  entry: Omit<Parameters<typeof saveHistory>[1], 'accountId'>,
): number | null {
  if (accountId === undefined) return null
  try {
    return saveHistory(
      options.database,
      { ...entry, accountId },
      options.historyLimit,
    )
  } catch {
    return null
  }
}

/**
 * Failures where the provider declined before working on the request, or
 * the request never left: nothing can have been billed. Any other failure
 * without usage (timeout, broken connection, server error, an unreadable
 * answer, an abort) may have cost something.
 */
const notBilled: readonly AnalysisErrorCode[] = [
  'unreachable',
  'overloaded',
  'auth',
  'billing',
  'rate_limit',
  'bad_request',
  'request_format',
  'model_unavailable',
]

function surelyNotBilled(code: AnalysisErrorCode) {
  return notBilled.includes(code)
}

function recordRun(
  { database }: QuestionOptions,
  run: {
    startedAt: string
    finishedAt: string
    provider: AiProvider
    requestedModel: string
    usage: Usage | undefined
    errorCode: AnalysisErrorCode | undefined
    step: 'criteria' | 'answer'
    questionId: string
  },
): RunCost {
  // Without reported usage the provider may still have billed the request
  // (e.g. it was cut off): its cost is then unknown, not zero.
  const usagePartial =
    run.usage?.usagePartial ??
    (run.errorCode !== undefined && !surelyNotBilled(run.errorCode))
  database.db
    .insert(questionRuns)
    .values({
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      outcome: run.errorCode === undefined ? 'complete' : 'error',
      errorCode: run.errorCode ?? null,
      provider: run.provider,
      requestedModel: run.requestedModel,
      model: run.usage?.model ?? null,
      inputTokens: run.usage?.inputTokens ?? null,
      outputTokens: run.usage?.outputTokens ?? null,
      cacheCreationInputTokens: run.usage?.cacheCreationInputTokens ?? null,
      cacheReadInputTokens: run.usage?.cacheReadInputTokens ?? null,
      usagePartial,
      step: run.step,
      questionId: run.questionId,
    })
    .run()
  return runCost({
    provider: run.provider,
    model: run.usage?.model ?? null,
    inputTokens: run.usage?.inputTokens ?? null,
    outputTokens: run.usage?.outputTokens ?? null,
    cacheCreationInputTokens: run.usage?.cacheCreationInputTokens ?? null,
    cacheReadInputTokens: run.usage?.cacheReadInputTokens ?? null,
    usagePartial,
  })
}
