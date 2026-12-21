import Anthropic from '@anthropic-ai/sdk'
import type { z } from 'zod'
import { aiModelSchema } from '@postfuchs/shared'
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod'
import type { BetaMessage } from '@anthropic-ai/sdk/resources/beta/messages'
import type { AnalysisErrorCode } from '../errors.js'
import { rejectedRequestCode } from '../rejected-request.js'
import { extractionWireSchema, fromWire } from '../extraction-schema.js'
import { systemPrompt, userPrompt } from '../prompt.js'
import {
  answerSystemPrompt,
  answerUserPrompt,
  answerWireSchema,
} from '../answer-prompt.js'
import {
  criteriaSystemPrompt,
  criteriaUserPrompt,
  criteriaWireSchema,
} from '../criteria-prompt.js'
import {
  analysisTimeoutMs,
  keyCheckTimeoutMs,
  maxOutputTokens,
  ownCredentialsFetch,
  providerMaxRetries,
  readAnalysisResponse,
  tokenCount,
  declinedHttpStatus,
  neverConnected,
  uncertainHttpError,
  type Extractor,
  type Answerer,
  questionMaxOutputTokens,
  questionTimeoutMs,
  criteriaMaxOutputTokens,
  criteriaTimeoutMs,
  keyCheckOutcome,
  type KeyCheckOutcome,
  maxScannedModels,
  modelListPageSize,
  type ModelListOutcome,
  type ProviderOptions,
  type Usage,
} from '../provider.js'

// Codes Anthropic sends in `error.details.error_code` when the account may
// not spend more (platform.claude.com/docs/en/api/rate-limits, "Reaching
// your spend cap"; SDK types ContractSpendLimitReachedError and
// EnforcedSpendLimitReachedError), as of 2026-11-22. Both come as a 429
// that keeps failing until access resumes.
const spendLimitCodes = new Set([
  'enforced_spend_limit_reached',
  'contract_spend_limit_reached',
])
const stopReasons = new Set<string>([
  'end_turn',
  'max_tokens',
  'stop_sequence',
  'tool_use',
  'pause_turn',
  'compaction',
  'refusal',
  'model_context_window_exceeded',
])

// A spend limit the account set itself comes as a 400 invalid_request_error
// whose message starts like this (same page, as of 2026-11-22). An exhausted
// credit balance ("Your credit balance is too low …") has been seen as a 400
// as well; the documentation does not list it, only 402 billing_error.
const exhaustedBalance =
  /^(?:You have reached your specified (?:workspace )?API usage limits|Your credit balance is too low)/u

/** An exhausted balance or spend limit: every further letter fails alike. */
function isBilling(error: InstanceType<typeof Anthropic.APIError>) {
  if (error instanceof Anthropic.PaymentRequiredError) return true
  if (error.type === 'billing_error') return true
  if (error.errorCode !== null && spendLimitCodes.has(error.errorCode))
    return true
  return (
    error.status === 400 &&
    error.apiMessage !== null &&
    exhaustedBalance.test(error.apiMessage)
  )
}

function apiErrorCode(error: unknown): AnalysisErrorCode {
  if (error instanceof Anthropic.APIUserAbortError) return 'aborted'
  if (error instanceof Anthropic.APIConnectionTimeoutError) return 'timeout'
  if (error instanceof Anthropic.APIConnectionError)
    return neverConnected(error.cause) ? 'unreachable' : 'network'
  if (error instanceof Anthropic.APIError) {
    if (declinedHttpStatus(error.status)) return 'overloaded'
    const uncertain = uncertainHttpError(error.status)
    if (uncertain) return uncertain
  }
  // Read in memory only, like every message of the provider: never stored.
  if (error instanceof Anthropic.APIError && isBilling(error)) return 'billing'
  if (error instanceof Anthropic.RateLimitError) return 'rate_limit'
  if (
    error instanceof Anthropic.AuthenticationError ||
    error instanceof Anthropic.PermissionDeniedError
  )
    return 'auth'
  if (error instanceof Anthropic.NotFoundError) return 'model_unavailable'
  if (
    error instanceof Anthropic.BadRequestError ||
    error instanceof Anthropic.UnprocessableEntityError
  )
    return rejectedRequestCode(error.apiMessage)
  if (error instanceof Anthropic.ContentTooLargeError) return 'bad_request'
  return 'unknown'
}

function createClient(
  { apiKey, fetch }: Omit<ProviderOptions, 'model'>,
  timeout: number,
) {
  const origin = 'https://api.anthropic.com'
  return new Anthropic({
    apiKey: apiKey.reveal(),
    // Only PostFuchs' own key: never a token from the environment.
    authToken: null,
    // Fixed on purpose: an ANTHROPIC_BASE_URL in the environment must never
    // redirect letters and the key to another server.
    baseURL: origin,
    fetch: ownCredentialsFetch(fetch, apiKey, ['x-api-key'], origin),
    maxRetries: providerMaxRetries,
    timeout,
    logLevel: 'off',
    // No tracing spans, so no response text can end up in a trace export.
    openTelemetry: false,
  })
}

/** Usage of an answer, and whether it is partial (see #38). */
function messageUsage(response: BetaMessage, model: string) {
  const serviceTier = response.usage?.service_tier
  const iterations = response.usage?.iterations ?? []
  const malformedIterations =
    !Array.isArray(iterations) ||
    iterations.some((iteration) => typeof iteration?.type !== 'string')
  const input = tokenCount(response.usage?.input_tokens)
  const output = tokenCount(response.usage?.output_tokens)
  const cacheWrite = tokenCount(
    response.usage?.cache_creation_input_tokens ?? 0,
  )
  const cacheRead = tokenCount(response.usage?.cache_read_input_tokens ?? 0)
  const responseModel = aiModelSchema.safeParse(response.model)
  const usage: Usage = {
    model: responseModel.data ?? model,
    stopReason:
      response.stop_reason && stopReasons.has(response.stop_reason)
        ? response.stop_reason
        : null,
    inputTokens: input ?? 0,
    outputTokens: output ?? 0,
    cacheCreationInputTokens: cacheWrite ?? 0,
    cacheReadInputTokens: cacheRead ?? 0,
    usagePartial:
      !responseModel.success ||
      input === undefined ||
      output === undefined ||
      cacheWrite === undefined ||
      cacheRead === undefined ||
      malformedIterations ||
      iterations.length > 1 ||
      iterations.some((iteration) => iteration.type === 'fallback_message') ||
      response.stop_reason === 'refusal' ||
      (serviceTier != null && serviceTier !== 'standard'),
  }
  return { usage, malformedIterations }
}

export function createAnthropicExtractor(options: ProviderOptions): Extractor {
  const { model } = options
  const client = createClient(options, analysisTimeoutMs)
  const format = betaZodOutputFormat(extractionWireSchema)

  return {
    provider: 'anthropic',
    model,
    async extract(pdf, signal, folders = [], language = 'de') {
      let received = false
      let usage: Usage | undefined
      try {
        const raw = await client.beta.messages
          .create(
            {
              model,
              max_tokens: maxOutputTokens,
              betas: ['server-side-fallback-2026-07-01'],
              fallbacks: 'default',
              output_config: { effort: 'medium', format },
              system: systemPrompt(language),
              messages: [
                {
                  role: 'user',
                  content: [
                    {
                      type: 'document',
                      source: {
                        type: 'base64',
                        media_type: 'application/pdf',
                        data: pdf.toString('base64'),
                      },
                    },
                    { type: 'text', text: userPrompt(folders) },
                  ],
                },
              ],
            },
            { signal },
          )
          .asResponse()
        received = true
        const response = await readAnalysisResponse<BetaMessage>(raw)
        if (response === undefined)
          return { errorCode: 'invalid_output', retry: false }

        const read = messageUsage(response, model)
        usage = read.usage
        const { malformedIterations } = read
        if (malformedIterations) return { errorCode: 'invalid_output', usage }

        const content = response.content
        if (
          !Array.isArray(content) ||
          content.some((block) => typeof block?.type !== 'string')
        )
          return { errorCode: 'invalid_output', usage }
        // Text before the last fallback block came from a declining model.
        let lastFallback = -1
        for (const [index, block] of content.entries()) {
          if (block.type === 'fallback') lastFallback = index
        }
        if (lastFallback >= 0) usage.usagePartial = true

        if (
          response.stop_reason === 'refusal' ||
          response.stop_reason === 'max_tokens'
        ) {
          return { errorCode: response.stop_reason, usage, retry: false }
        }

        try {
          const blocks = content
            .slice(lastFallback + 1)
            .filter((block) => block.type === 'text')
          if (
            blocks.length === 0 ||
            blocks.some((block) => typeof block.text !== 'string')
          )
            return { errorCode: 'invalid_output', usage }
          return {
            result: fromWire(
              format.parse(blocks.map((block) => block.text).join('')),
            ),
            usage,
          }
        } catch {
          return { errorCode: 'invalid_output', usage }
        }
      } catch (error) {
        if (received)
          return { errorCode: 'invalid_output', usage, retry: false }
        return { errorCode: apiErrorCode(error) }
      }
    },
  }
}

/**
 * One request with fixed instructions and one text, answered in a fixed
 * structure: shared by the two steps of a question (see questions/).
 */
async function structuredRequest<T>(
  client: Anthropic,
  model: string,
  request: {
    system: string
    text: string
    format: ReturnType<typeof betaZodOutputFormat<z.ZodType<T>>>
    maxTokens: number
    effort: 'low' | 'medium'
  },
  signal: AbortSignal | undefined,
): Promise<
  | { result: T; usage: Usage; errorCode?: never }
  | { result?: never; usage?: Usage; errorCode: AnalysisErrorCode }
> {
  let received = false
  let usage: Usage | undefined
  try {
    const raw = await client.beta.messages
      .create(
        {
          model,
          max_tokens: request.maxTokens,
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
          output_config: { effort: request.effort, format: request.format },
          system: request.system,
          messages: [
            {
              role: 'user',
              content: [{ type: 'text', text: request.text }],
            },
          ],
        },
        { signal },
      )
      .asResponse()
    received = true
    const response = await readAnalysisResponse<BetaMessage>(raw)
    if (response === undefined) return { errorCode: 'invalid_output' }
    const read = messageUsage(response, model)
    usage = read.usage
    if (read.malformedIterations) return { errorCode: 'invalid_output', usage }
    const content = response.content
    if (
      !Array.isArray(content) ||
      content.some((block) => typeof block?.type !== 'string')
    )
      return { errorCode: 'invalid_output', usage }
    let lastFallback = -1
    for (const [index, block] of content.entries()) {
      if (block.type === 'fallback') lastFallback = index
    }
    if (lastFallback >= 0) usage.usagePartial = true
    if (
      response.stop_reason === 'refusal' ||
      response.stop_reason === 'max_tokens'
    )
      return { errorCode: response.stop_reason, usage }
    const blocks = content
      .slice(lastFallback + 1)
      .filter((block) => block.type === 'text')
    if (
      blocks.length === 0 ||
      blocks.some((block) => typeof block.text !== 'string')
    )
      return { errorCode: 'invalid_output', usage }
    try {
      return {
        result: request.format.parse(
          blocks.map((block) => block.text).join(''),
        ) as T,
        usage,
      }
    } catch {
      return { errorCode: 'invalid_output', usage }
    }
  } catch (error) {
    if (received) return { errorCode: 'invalid_output', usage }
    return { errorCode: apiErrorCode(error) }
  }
}

/** Answers questions from letter excerpts (see questions/). */
export function createAnthropicAnswerer(options: ProviderOptions): Answerer {
  const { model } = options
  const client = createClient(options, questionTimeoutMs)
  const criteriaClient = createClient(options, criteriaTimeoutMs)
  const answerFormat = betaZodOutputFormat(answerWireSchema)
  const criteriaFormat = betaZodOutputFormat(criteriaWireSchema)

  return {
    provider: 'anthropic',
    model,
    answer(question, excerpts, signal, language = 'de') {
      return structuredRequest(
        client,
        model,
        {
          system: answerSystemPrompt(language),
          text: answerUserPrompt(question, excerpts),
          format: answerFormat,
          maxTokens: questionMaxOutputTokens,
          effort: 'medium',
        },
        signal,
      )
    },
    criteria(question, today, signal) {
      return structuredRequest(
        criteriaClient,
        model,
        {
          system: criteriaSystemPrompt(),
          text: criteriaUserPrompt(question, today),
          format: criteriaFormat,
          maxTokens: criteriaMaxOutputTokens,
          effort: 'low',
        },
        signal,
      )
    },
  }
}

/** Looks up the configured model: no letter content, no token costs. */
export async function checkAnthropicKey(
  options: ProviderOptions,
  signal?: AbortSignal,
): Promise<KeyCheckOutcome> {
  const client = createClient(options, keyCheckTimeoutMs)
  try {
    await client.models.retrieve(options.model, null, { signal })
    return 'ok'
  } catch (error) {
    return keyCheckOutcome(
      apiErrorCode(error),
      error instanceof Anthropic.PermissionDeniedError,
    )
  }
}

/**
 * Models documented for the server-side fallback the analysis request sends
 * (`fallbacks: 'default'`; platform.claude.com/docs/en/build-with-claude/
 * refusals-and-fallback, as of 2026-11-22). Claude Haiku 5.5 takes the
 * parameter without having a fallback, so a refusal there simply stands. The
 * Models API does not report this, so other models are not offered; they can
 * still be entered by name.
 */
export const fallbackModels: readonly string[] = [
  'claude-fable-5-2',
  'claude-mythos-5-2',
  'claude-fable-5-1',
  'claude-mythos-5-1',
  'claude-fable-5',
  'claude-mythos-5',
  'claude-opus-5-5',
  'claude-opus-5',
  'claude-sonnet-5-5',
  'claude-haiku-5-5',
]

/**
 * The provider's models that can analyse letters: they read PDFs, answer in
 * the fixed structure, accept the effort and the fallback PostFuchs sends.
 * The Models API reports the capabilities per model; nothing about letters
 * is sent.
 */
export async function listAnthropicModels(
  options: Omit<ProviderOptions, 'model'>,
  signal?: AbortSignal,
): Promise<ModelListOutcome> {
  const client = createClient(options, keyCheckTimeoutMs)
  try {
    const models: string[] = []
    let seen = 0
    let page = await client.models.list(
      { limit: modelListPageSize },
      { signal },
    )
    for (;;) {
      for (const model of page.data) {
        if (++seen > maxScannedModels) return { models }
        const capabilities = model.capabilities
        if (
          fallbackModels.includes(model.id) &&
          model.lifecycle === 'active' &&
          capabilities?.pdf_input?.supported === true &&
          capabilities.structured_outputs?.supported === true &&
          capabilities.effort?.medium?.supported === true
        )
          models.push(model.id)
      }
      if (!page.hasNextPage()) return { models }
      // The cursor for the next page comes from the provider and goes into
      // the next URL: it must look like a model name and never hold the key.
      const cursor = page.last_id
      if (
        cursor === null ||
        !aiModelSchema.safeParse(cursor).success ||
        cursor.includes(options.apiKey.reveal())
      )
        return { models }
      page = await page.getNextPage()
    }
  } catch (error) {
    return {
      failure: keyCheckOutcome(
        apiErrorCode(error),
        error instanceof Anthropic.PermissionDeniedError,
      ),
    }
  }
}
