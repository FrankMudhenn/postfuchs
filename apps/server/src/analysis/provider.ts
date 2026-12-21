import type {
  AiKeyCheck,
  AiProvider,
  HouseholdLanguage,
} from '@postfuchs/shared'
import type { Secret } from '../config.js'
import type { AnalysisErrorCode } from './errors.js'
import type { CriteriaWire } from './criteria-prompt.js'
import type { Extraction } from './extraction-schema.js'

/** Preset models; the household can change them on the settings page. */
export const defaultModels = {
  anthropic: 'claude-opus-5-5',
  openai: 'gpt-6.2-sol',
} as const satisfies Record<AiProvider, string>

export interface Usage {
  model: string
  stopReason: string | null
  inputTokens: number
  outputTokens: number
  cacheCreationInputTokens: number
  cacheReadInputTokens: number
  usagePartial: boolean
}

export type ExtractionOutcome =
  | { result: Extraction; usage: Usage; errorCode?: never; retry?: never }
  | {
      result?: never
      usage?: Usage
      errorCode: AnalysisErrorCode
      /** The HTTP request succeeded; another send could incur more costs. */
      retry?: false
    }

/**
 * The narrow interface every provider implements: the PDF goes in together
 * with the fixed instructions, the checked extraction comes out. Everything
 * that decides whether a letter may be sent at all (private folder, the check
 * right before sending, retries, logging) lives in the queue in front of it.
 */
export interface Extractor {
  readonly provider: AiProvider
  readonly model: string
  /** Identifies provider, model and key, so a change can be noticed. */
  readonly fingerprint?: string
  /**
   * `folders`: the folder names the analysis may choose from (#113).
   * `language`: the household's language for the texts the analysis writes
   * (#133), German if not given.
   */
  extract(
    pdf: Buffer,
    signal?: AbortSignal,
    folders?: readonly string[],
    language?: HouseholdLanguage,
  ): Promise<ExtractionOutcome>
}

/** An excerpt of one letter, as it goes along with a question. */
export interface LetterExcerpt {
  /** A neutral label (B1, B2, …), never the letter's number in PostFuchs. */
  label: string
  senderName: string
  letterDate: string
  subject: string
  summary: string
  text: string
}

/** The provider's answer: its text and the labels of the letters it used. */
export interface QuestionAnswer {
  answer: string
  sources: string[]
}

export type AnswerOutcome =
  | { result: QuestionAnswer; usage: Usage; errorCode?: never }
  | { result?: never; usage?: Usage; errorCode: AnalysisErrorCode }

/**
 * The second capability of a provider: answer a question from excerpts of
 * letters. Which letters may go along is decided before (questions/).
 */
export interface Answerer {
  readonly provider: AiProvider
  readonly model: string
  answer(
    question: string,
    excerpts: readonly LetterExcerpt[],
    signal?: AbortSignal,
    language?: HouseholdLanguage,
  ): Promise<AnswerOutcome>
  /**
   * The first step (stage 2): search criteria from the question alone and
   * today's date (YYYY-MM-DD). Nothing else goes along.
   */
  criteria(
    question: string,
    today: string,
    signal?: AbortSignal,
  ): Promise<CriteriaOutcome>
}

export type CriteriaOutcome =
  | { result: CriteriaWire; usage: Usage; errorCode?: never }
  | { result?: never; usage?: Usage; errorCode: AnalysisErrorCode }

export type ProviderFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>

/**
 * The SDKs add headers from the environment (ANTHROPIC_CUSTOM_HEADERS,
 * OPENAI_CUSTOM_HEADERS), which could replace the key or pick another
 * project. Every request therefore carries exactly PostFuchs' own key and
 * none of the listed headers.
 */
export function ownCredentialsFetch(
  base: ProviderFetch | undefined,
  apiKey: Secret,
  removedHeaders: string[],
  origin: string,
): ProviderFetch {
  return (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (url.origin !== origin) throw new TypeError('Unexpected provider origin')
    const headers = new Headers(init?.headers)
    for (const name of removedHeaders) headers.delete(name)
    headers.set('authorization', `Bearer ${apiKey.reveal()}`)
    return (base ?? globalThis.fetch)(input, {
      ...init,
      headers,
      redirect: 'error',
    })
  }
}

/** Accept only usable counts from external response metadata. */
export function tokenCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined
}

/**
 * The provider declined the request before reading it: 503 (unavailable,
 * "Slow Down") and 529 (Anthropic: overloaded). Nothing was analysed, so
 * sending the letter again later costs nothing extra.
 */
export function declinedHttpStatus(status: number | undefined) {
  return status === 503 || status === 529
}

// Failures of the operating system while opening a connection: the name
// could not be resolved, or no connection came about. Not a single byte of
// the request left the computer. Linux reports some of these codes also on
// a connection that was already open (e.g. a router's "unreachable" after
// the upload), so only a failure of the connect or the name lookup itself
// counts, as Node marks it in `syscall`.
const connectFailures = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
])
const openingCalls = new Set(['connect', 'getaddrinfo'])

function failedToOpen(error: unknown) {
  if (typeof error !== 'object' || error === null) return false
  const { code, syscall } = error as { code?: unknown; syscall?: unknown }
  return (
    typeof code === 'string' &&
    connectFailures.has(code) &&
    typeof syscall === 'string' &&
    openingCalls.has(syscall)
  )
}

/**
 * Whether a failed fetch (the `cause` of the SDK's connection error) proves
 * that no connection was opened, so the letter cannot have arrived. Node's
 * fetch reports such a failure as `TypeError('fetch failed')` whose cause
 * is the system error with `code` and `syscall`; when several addresses were
 * tried, an AggregateError with one such error per address, all of which
 * must have failed to open. Anything else (a reset or closed connection, a
 * timeout, an error on an open connection, no code at all) leaves delivery
 * open.
 */
export function neverConnected(fetchError: unknown): boolean {
  let current = fetchError
  for (let depth = 0; depth < 4; depth += 1) {
    if (typeof current !== 'object' || current === null) return false
    const { code, errors, cause } = current as {
      code?: unknown
      errors?: unknown
      cause?: unknown
    }
    if (Array.isArray(errors))
      return errors.length > 0 && errors.every(failedToOpen)
    if (code !== undefined) return failedToOpen(current)
    current = cause
  }
  return false
}

/** HTTP errors that do not prove the request was rejected before analysis. */
export function uncertainHttpError(
  status: number | undefined,
): AnalysisErrorCode | undefined {
  if (status === undefined) return undefined
  if (status >= 500) return 'server_error'
  if (status === 408) return 'timeout'
  if (![400, 401, 402, 403, 404, 413, 422, 429].includes(status))
    return 'unknown'
  return undefined
}

/** A successful HTTP response can still have an unreadable body. */
export async function readAnalysisResponse<T extends object>(
  response: Response,
): Promise<T | undefined> {
  try {
    const body: unknown = await response.json()
    if (typeof body === 'object' && body !== null && !Array.isArray(body))
      return body as T
  } catch {
    // The request was sent and accepted. Leave a failed analysis for review.
  }
  return undefined
}

export interface ProviderOptions {
  apiKey: Secret
  model: string
  fetch?: ProviderFetch
}

/** The result of a key check that never sends letter content. */
export type KeyCheckOutcome = Exclude<AiKeyCheck['result'], 'no_key'>

// Every provider request is sent once: a retry goes through the queue again,
// which checks first that the letter may still be sent.
export const providerMaxRetries = 0
export const analysisTimeoutMs = 5 * 60 * 1000
export const keyCheckTimeoutMs = 15 * 1000
export const maxOutputTokens = 16000
/** A question waits in the page: it gets less time than a letter. */
export const questionTimeoutMs = 2 * 60 * 1000
export const questionMaxOutputTokens = 2000
/** The first step of a question: short, so a fault costs little time. */
export const criteriaTimeoutMs = 20 * 1000
// Room for models that think before answering; a cut-off answer falls back.
export const criteriaMaxOutputTokens = 1200

/** A provider's models that can analyse letters, or why it could not say. */
export type ModelListOutcome =
  | { models: string[]; failure?: never }
  | { models?: never; failure: KeyCheckOutcome }

/** Entries per page of a paged model list (Anthropic). */
export const modelListPageSize = 100
/**
 * Bounds the reading of a model list: Anthropic stops after this many
 * entries (each page is a request); OpenAI answers with one page that is
 * already loaded, so there only suitable models count towards it.
 */
export const maxScannedModels = 1000
/** The whole model list, all pages together, must arrive within this time. */
export const modelListTimeoutMs = 10 * 1000

/** Maps a failed check to what the settings page can explain. */
export function keyCheckOutcome(
  code: AnalysisErrorCode,
  permissionDenied: boolean,
): KeyCheckOutcome {
  // A key restricted to analysis requests may not read model details.
  if (permissionDenied) return 'no_permission'
  switch (code) {
    case 'model_unavailable':
      return 'model_missing'
    case 'auth':
    case 'billing':
    case 'rate_limit':
    case 'network':
    case 'server_error':
      return code
    case 'timeout':
    case 'aborted':
    case 'unreachable':
      return 'network'
    case 'overloaded':
      return 'server_error'
    default:
      return 'unknown'
  }
}
