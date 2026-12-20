import type {
  AiProvider,
  ApiErrorCode,
  QuestionLetter,
  QuestionResponse,
} from '@postfuchs/shared'
import type { Database } from '../auth/accounts.js'
import type { AnalysisErrorCode } from '../analysis/errors.js'
import { runCost } from '../analysis/prices.js'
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
import { searchLetters } from './search.js'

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
 * Answers a question from the letters. Reads only: no letter, payment or
 * task changes, and nothing is kept but the cost of the request.
 */
export async function askQuestion(
  options: QuestionOptions,
  question: string,
  /** Aborted when the page gives up (closed connection). */
  signal?: AbortSignal,
): Promise<QuestionOutcome> {
  const { database, aiSettings } = options
  const now = options.now ?? (() => new Date())
  const resolved = aiSettings.resolve()
  if (!resolved)
    return { error: { status: 409, code: 'question-ai-key-missing' } }
  // Like the analysis: while it is held (balance, request format, unclear
  // delivery), nothing goes to the provider.
  if (aiSettings.hold() !== undefined)
    return { error: { status: 409, code: 'question-held' } }
  // Before the search and the request: each question may cost money.
  if (options.limit && !options.limit.take())
    return { error: { status: 429, code: 'rate-limited' } }

  const { provider, model } = resolved
  const found = searchLetters(database.sqlite, provider, question)
  options.beforeSend?.()
  // Right before sending, the rule once more: a letter that became private
  // or went to the trash meanwhile stays here.
  const allowed = eligibleIds(
    database.sqlite,
    provider,
    found.letters.map((letter) => letter.documentId),
  )
  const letters = found.letters.filter((letter) =>
    allowed.has(letter.documentId),
  )
  const excludedMatches =
    found.excludedMatches + found.letters.length - letters.length
  if (letters.length === 0)
    return { response: { result: 'no-matches', excludedMatches } }

  // The page is gone already: nothing goes out.
  if (signal?.aborted)
    return { error: { status: 503, code: 'question-provider-unreachable' } }
  const answerer = (options.answerer ?? createAnswerer)(provider, {
    apiKey: resolved.apiKey,
    model,
    fetch: options.fetch,
  })
  const startedAt = now().toISOString()
  const outcome = await answerer.answer(
    question,
    letters.map((letter) => letter.excerpt),
    signal,
    householdLanguage(database.db),
  )
  recordRun(options, {
    startedAt,
    finishedAt: now().toISOString(),
    provider,
    requestedModel: model,
    usage: outcome.usage,
    errorCode: outcome.errorCode,
  })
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
  const cost = runCost({ provider, ...outcome.usage })
  return {
    response: {
      result: 'answer',
      answer: outcome.result.answer,
      sources,
      usedLetters: letters.map((letter) => letter.letter),
      excludedMatches,
      provider,
      model: outcome.usage.model,
      cost: {
        currency: 'USD',
        microUsd: cost.kind === 'known' ? cost.microUsd : null,
      },
    },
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
  },
) {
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
      // Without reported usage the provider may still have billed the
      // request (e.g. it was cut off): its cost is then unknown, not zero.
      usagePartial:
        run.usage?.usagePartial ??
        (run.errorCode !== undefined && !surelyNotBilled(run.errorCode)),
    })
    .run()
}
