import OpenAI from 'openai'
import type { z } from 'zod'
import { aiModelSchema } from '@postfuchs/shared'
import { zodTextFormat } from 'openai/helpers/zod'
import type { Response as OpenAiResponse } from 'openai/resources/responses/responses'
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
  keyCheckOutcome,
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
  type KeyCheckOutcome,
  maxScannedModels,
  type ModelListOutcome,
  type ProviderOptions,
  type Usage,
} from '../provider.js'

// OpenAI reports exhausted credits and reached spend or usage limits as a 429
// with one of these codes, and says the broader `error.type` can still be
// `insufficient_quota` (developers.openai.com/api/docs/guides/error-codes,
// as of 2026-11-22). `insufficient_quota` as a code is the older form.
const billingCodes = new Set([
  'credit_balance_exhausted',
  'organization_spend_limit_exceeded',
  'project_spend_limit_exceeded',
  'organization_usage_limit_exceeded',
  'insufficient_quota',
])
const responseStatuses = new Set<string>([
  'completed',
  'failed',
  'in_progress',
  'cancelled',
  'queued',
])

function apiErrorCode(error: unknown): AnalysisErrorCode {
  if (error instanceof OpenAI.APIUserAbortError) return 'aborted'
  if (error instanceof OpenAI.APIConnectionTimeoutError) return 'timeout'
  if (error instanceof OpenAI.APIConnectionError)
    return neverConnected(error.cause) ? 'unreachable' : 'network'
  if (error instanceof OpenAI.APIError) {
    if (declinedHttpStatus(error.status)) return 'overloaded'
    const uncertain = uncertainHttpError(error.status)
    if (uncertain) return uncertain
    if (error.status === 402) return 'billing'
  }
  if (
    error instanceof OpenAI.APIError &&
    ((typeof error.code === 'string' && billingCodes.has(error.code)) ||
      error.type === 'insufficient_quota')
  )
    return 'billing'
  if (error instanceof OpenAI.RateLimitError) return 'rate_limit'
  if (
    error instanceof OpenAI.AuthenticationError ||
    error instanceof OpenAI.PermissionDeniedError
  )
    return 'auth'
  if (
    error instanceof OpenAI.NotFoundError ||
    (error instanceof OpenAI.APIError && error.code === 'model_not_found')
  )
    return 'model_unavailable'
  if (
    error instanceof OpenAI.BadRequestError ||
    error instanceof OpenAI.UnprocessableEntityError
  )
    return rejectedRequestCode(error.message, error.param)
  // Only the explicitly recognized rejection statuses reach this branch.
  if (error instanceof OpenAI.APIError && error.status !== undefined)
    return 'bad_request'
  return 'unknown'
}

/**
 * A response that failed on OpenAI's side despite HTTP success. The code
 * explains why it stopped, while the received reply prevents another send.
 */
function failedResponseCode(code: string | undefined): AnalysisErrorCode {
  if (code === 'server_error') return 'server_error'
  if (code === 'rate_limit_exceeded') return 'rate_limit'
  if (typeof code === 'string' && /policy/u.test(code)) return 'refusal'
  return 'bad_request'
}

function createClient(
  { apiKey, fetch }: Omit<ProviderOptions, 'model'>,
  timeout: number,
) {
  const origin = 'https://api.openai.com'
  return new OpenAI({
    apiKey: apiKey.reveal(),
    // Nothing from the environment: no other key, organisation or project.
    adminAPIKey: null,
    organization: null,
    project: null,
    webhookSecret: null,
    // Fixed on purpose: an OPENAI_BASE_URL in the environment must never
    // redirect letters and the key to another server.
    baseURL: `${origin}/v1`,
    fetch: ownCredentialsFetch(
      fetch,
      apiKey,
      ['openai-organization', 'openai-project'],
      origin,
    ),
    maxRetries: providerMaxRetries,
    timeout,
    logLevel: 'off',
  })
}

/** Usage of a response, and whether it is partial (see #38). */
function responseUsage(response: OpenAiResponse, model: string) {
  const reason = response.incomplete_details?.reason ?? null
  const serviceTier = response.service_tier
  const input = tokenCount(response.usage?.input_tokens)
  const output = tokenCount(response.usage?.output_tokens)
  const cacheRead = tokenCount(
    response.usage?.input_tokens_details?.cached_tokens ?? 0,
  )
  const responseModel = aiModelSchema.safeParse(response.model)
  let stopReason: string | null = null
  if (response.status === 'incomplete') {
    if (reason === 'max_output_tokens' || reason === 'content_filter')
      stopReason = reason
  } else if (response.status && responseStatuses.has(response.status)) {
    stopReason = response.status
  }
  const usage: Usage = {
    model: responseModel.data ?? model,
    stopReason,
    inputTokens: input ?? 0,
    outputTokens: output ?? 0,
    cacheCreationInputTokens: 0,
    cacheReadInputTokens: cacheRead ?? 0,
    usagePartial:
      !responseModel.success ||
      input === undefined ||
      output === undefined ||
      cacheRead === undefined ||
      (serviceTier != null && serviceTier !== 'default'),
  }
  return usage
}

export function createOpenAiExtractor(options: ProviderOptions): Extractor {
  const { model } = options
  const client = createClient(options, analysisTimeoutMs)
  const format = zodTextFormat(extractionWireSchema, 'letter_extraction')

  return {
    provider: 'openai',
    model,
    async extract(pdf, signal, folders = [], language = 'de') {
      let received = false
      let usage: Usage | undefined
      try {
        const raw = await client.responses
          .create(
            {
              model,
              // Not kept as application state at OpenAI (the default would
              // store the response for 30 days).
              store: false,
              max_output_tokens: maxOutputTokens,
              reasoning: { effort: 'medium' },
              instructions: systemPrompt(language),
              text: { format },
              input: [
                {
                  role: 'user',
                  content: [
                    {
                      type: 'input_file',
                      // A fixed name: the scanned file name never leaves the server.
                      filename: 'brief.pdf',
                      file_data: `data:application/pdf;base64,${pdf.toString('base64')}`,
                    },
                    { type: 'input_text', text: userPrompt(folders) },
                  ],
                },
              ],
            },
            { signal },
          )
          .asResponse()
        received = true
        // Read the body ourselves so SDK output normalization cannot turn a
        // malformed success into a transport failure before we record usage.
        const response = await readAnalysisResponse<OpenAiResponse>(raw)
        if (response === undefined)
          return { errorCode: 'invalid_output', retry: false }

        const reason = response.incomplete_details?.reason ?? null
        usage = responseUsage(response, model)
        if (response.status === 'incomplete') {
          return {
            errorCode:
              reason === 'max_output_tokens'
                ? 'max_tokens'
                : reason === 'content_filter'
                  ? 'refusal'
                  : 'invalid_output',
            usage,
            retry: false,
          }
        }
        if (response.status !== 'completed')
          return {
            errorCode:
              response.status === 'failed'
                ? failedResponseCode(response.error?.code)
                : 'invalid_output',
            usage,
            retry: false,
          }

        try {
          const parts = response.output.flatMap((item) => {
            if (typeof item.type !== 'string') throw new Error()
            if (item.type !== 'message') return []
            if (!Array.isArray(item.content)) throw new Error()
            return item.content
          })
          if (parts.some((part) => part.type === 'refusal'))
            return { errorCode: 'refusal', usage, retry: false }
          const chunks = parts.filter((part) => part.type === 'output_text')
          if (
            chunks.length === 0 ||
            chunks.some((part) => typeof part.text !== 'string')
          )
            return { errorCode: 'invalid_output', usage }
          return {
            result: fromWire(
              extractionWireSchema.parse(
                JSON.parse(chunks.map((part) => part.text).join('')),
              ),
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
  client: OpenAI,
  model: string,
  request: {
    instructions: string
    text: string
    format: ReturnType<typeof zodTextFormat>
    schema: z.ZodType<T>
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
    const raw = await client.responses
      .create(
        {
          model,
          // Not kept as application state at OpenAI.
          store: false,
          max_output_tokens: request.maxTokens,
          reasoning: { effort: request.effort },
          instructions: request.instructions,
          text: { format: request.format },
          input: [
            {
              role: 'user',
              content: [{ type: 'input_text', text: request.text }],
            },
          ],
        },
        { signal },
      )
      .asResponse()
    received = true
    const response = await readAnalysisResponse<OpenAiResponse>(raw)
    if (response === undefined) return { errorCode: 'invalid_output' }
    const reason = response.incomplete_details?.reason ?? null
    usage = responseUsage(response, model)
    if (response.status === 'incomplete')
      return {
        errorCode:
          reason === 'max_output_tokens'
            ? 'max_tokens'
            : reason === 'content_filter'
              ? 'refusal'
              : 'invalid_output',
        usage,
      }
    if (response.status !== 'completed')
      return {
        errorCode:
          response.status === 'failed'
            ? failedResponseCode(response.error?.code)
            : 'invalid_output',
        usage,
      }
    try {
      const parts = response.output.flatMap((item) => {
        if (typeof item.type !== 'string') throw new Error()
        if (item.type !== 'message') return []
        if (!Array.isArray(item.content)) throw new Error()
        return item.content
      })
      if (parts.some((part) => part.type === 'refusal'))
        return { errorCode: 'refusal', usage }
      const chunks = parts.filter((part) => part.type === 'output_text')
      if (
        chunks.length === 0 ||
        chunks.some((part) => typeof part.text !== 'string')
      )
        return { errorCode: 'invalid_output', usage }
      return {
        result: request.schema.parse(
          JSON.parse(chunks.map((part) => part.text).join('')),
        ),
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
export function createOpenAiAnswerer(options: ProviderOptions): Answerer {
  const { model } = options
  const client = createClient(options, questionTimeoutMs)
  const criteriaClient = createClient(options, criteriaTimeoutMs)
  const answerFormat = zodTextFormat(answerWireSchema, 'letter_answer')
  const criteriaFormat = zodTextFormat(criteriaWireSchema, 'search_criteria')

  return {
    provider: 'openai',
    model,
    answer(question, excerpts, signal, language = 'de') {
      return structuredRequest(
        client,
        model,
        {
          instructions: answerSystemPrompt(language),
          text: answerUserPrompt(question, excerpts),
          format: answerFormat,
          schema: answerWireSchema,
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
          instructions: criteriaSystemPrompt(),
          text: criteriaUserPrompt(question, today),
          format: criteriaFormat,
          schema: criteriaWireSchema,
          maxTokens: criteriaMaxOutputTokens,
          effort: 'low',
        },
        signal,
      )
    },
  }
}

/** Looks up the configured model: no letter content, no token costs. */
export async function checkOpenAiKey(
  options: ProviderOptions,
  signal?: AbortSignal,
): Promise<KeyCheckOutcome> {
  const client = createClient(options, keyCheckTimeoutMs)
  try {
    await client.models.retrieve(options.model, { signal })
    return 'ok'
  } catch (error) {
    return keyCheckOutcome(
      apiErrorCode(error),
      error instanceof OpenAI.PermissionDeniedError,
    )
  }
}

/**
 * Models whose documentation confirms everything the analysis request above
 * uses: the PDF as `input_file`, a strict `json_schema` answer and the
 * reasoning effort "medium" (developers.openai.com/api/docs/models/<id>, as
 * of 2026-11-22). OpenAI's model list names no capabilities (API reference,
 * "List models"), so only these models and their dated snapshots are
 * offered; any other model can still be entered by name.
 */
export const analysisModels = [
  'gpt-6.2-astra',
  'gpt-6.2-sol',
  'gpt-6.1-terra',
  'gpt-6-luna',
] as const

export function suitsLetters(id: string) {
  const model = id.replace(/-\d{4}-\d{2}-\d{2}$/u, '')
  return analysisModels.some((known) => known === model)
}

/** The provider's models that can analyse letters; nothing about letters is sent. */
export async function listOpenAiModels(
  options: Omit<ProviderOptions, 'model'>,
  signal?: AbortSignal,
): Promise<ModelListOutcome> {
  const client = createClient(options, keyCheckTimeoutMs)
  try {
    const models: string[] = []
    let seen = 0
    // One page holds the whole list; only suitable models count towards
    // the limit, so many fine-tuned models cannot push them out.
    for await (const model of client.models.list({ signal })) {
      if (typeof model.id !== 'string' || !suitsLetters(model.id)) continue
      if (++seen > maxScannedModels) break
      models.push(model.id)
    }
    return { models }
  } catch (error) {
    return {
      failure: keyCheckOutcome(
        apiErrorCode(error),
        error instanceof OpenAI.PermissionDeniedError,
      ),
    }
  }
}
