import type { Response as OpenAiSdkResponse } from 'openai/resources/responses/responses'
import { asWireReply } from './wire-reply.js'
type Reply = (init?: RequestInit) => Response | Promise<Response>

type ResponseOptions = {
  status?: 'completed' | 'incomplete' | 'failed'
  incompleteReason?: 'max_output_tokens' | 'content_filter'
  model?: string
  content?: unknown[]
  serviceTier?: OpenAiSdkResponse['service_tier']
  usage?: { input?: number; output?: number; cached?: number } | null
}

/** An invented answer of the OpenAI Responses API. */
export function openAiResponse(
  data: unknown,
  options: ResponseOptions = {},
): Reply {
  const usage =
    options.usage === undefined
      ? { input: 1532, output: 388, cached: 0 }
      : options.usage
  return () =>
    Response.json({
      id: 'resp_fictional',
      object: 'response',
      created_at: 1795300000,
      status: options.status ?? 'completed',
      incomplete_details: options.incompleteReason
        ? { reason: options.incompleteReason }
        : null,
      error: null,
      model: options.model ?? 'gpt-6.2-astra-2026-10-01',
      service_tier: options.serviceTier,
      output: [
        { id: 'rs_fictional', type: 'reasoning', summary: [] },
        {
          id: 'msg_fictional',
          type: 'message',
          role: 'assistant',
          status: 'completed',
          content: options.content ?? [
            {
              type: 'output_text',
              text: JSON.stringify(asWireReply(data)),
              annotations: [],
            },
          ],
        },
      ],
      usage: usage && {
        input_tokens: usage.input,
        input_tokens_details: { cached_tokens: usage.cached ?? 0 },
        output_tokens: usage.output,
        output_tokens_details: { reasoning_tokens: 120 },
        total_tokens: (usage.input ?? 0) + (usage.output ?? 0),
      },
    })
}

export function openAiError(
  status: number,
  type: string,
  code: string | null = null,
): Reply {
  return () =>
    Response.json(
      {
        error: {
          message:
            'Erfundener Fehlerinhalt: Stadtwerke Musterstadt GmbH, 123.45, DE89 3704 0044 0532 0130 00.',
          type,
          param: null,
          code,
        },
      },
      { status },
    )
}

/** An invented model, as GET /v1/models/{id} returns it. */
export function openAiModel(id: string): Reply {
  return () =>
    Response.json({
      id,
      object: 'model',
      created: 1795300000,
      owned_by: 'openai',
    })
}
