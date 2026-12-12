import type { ClientOptions } from '@anthropic-ai/sdk'
import type { BetaUsage } from '@anthropic-ai/sdk/resources/beta/messages'
import { asWireReply } from './wire-reply.js'

type Reply = (init?: RequestInit) => Response | Promise<Response>

export function fakeAnthropic(...initialReplies: Reply[]) {
  const calls: {
    url: string
    method: string
    body: unknown
    headers: Headers
    apiKey: string | null
    credentials: string[]
  }[] = []
  const replies = [...initialReplies]

  const fetch: NonNullable<ClientOptions['fetch']> = async (url, init) => {
    const headers = new Headers(init?.headers)
    // Checked separately; kept out of the headers other assertions print.
    const apiKey =
      headers.get('x-api-key') ??
      headers.get('authorization')?.replace(/^Bearer /u, '') ??
      null
    const credentials = ['x-api-key', 'authorization'].flatMap(
      (name) => headers.get(name) ?? [],
    )
    headers.delete('x-api-key')
    headers.delete('authorization')
    calls.push({
      url: String(url),
      method: init?.method ?? 'GET',
      body:
        init?.body === undefined || init.body === null
          ? undefined
          : JSON.parse(String(init.body)),
      headers,
      apiKey,
      credentials,
    })
    const reply = replies.shift()
    if (!reply) throw new Error('Keine Testantwort für die Analyse vorhanden.')
    return reply(init)
  }

  return { fetch, calls, replies }
}

type MessageOptions = {
  stopReason?: 'end_turn' | 'refusal' | 'max_tokens'
  model?: string
  content?: unknown[]
  usage?: Partial<
    Pick<
      BetaUsage,
      | 'input_tokens'
      | 'output_tokens'
      | 'cache_creation_input_tokens'
      | 'cache_read_input_tokens'
      | 'iterations'
      | 'service_tier'
    >
  >
}

export function message(data: unknown, options: MessageOptions = {}): Reply {
  return () =>
    Response.json({
      id: 'msg_fictional',
      type: 'message',
      role: 'assistant',
      model: options.model ?? 'claude-opus-5-5',
      content: options.content ?? [
        { type: 'text', text: JSON.stringify(asWireReply(data)) },
      ],
      stop_reason: options.stopReason ?? 'end_turn',
      stop_details:
        options.stopReason === 'refusal'
          ? { type: 'refusal', category: null, explanation: null }
          : null,
      usage: {
        input_tokens: 842,
        output_tokens: 209,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
        ...options.usage,
      },
    })
}

export function apiError(status: number, type: string): Reply {
  return () =>
    Response.json(
      {
        type: 'error',
        error: {
          type,
          message:
            'Erfundener Fehlerinhalt: Stadtwerke Musterstadt GmbH, 123.45, DE89 3704 0044 0532 0130 00.',
        },
      },
      { status },
    )
}

export function networkError(): Response {
  throw new TypeError('fetch failed')
}

export function refusedConnection(): Response {
  const cause = Object.assign(new Error('connect ECONNREFUSED 192.0.2.1:443'), {
    code: 'ECONNREFUSED',
    syscall: 'connect',
  })
  throw new TypeError('fetch failed', { cause })
}

/** An invented model, as GET /v1/models/{id} returns it. */
export function anthropicModel(id: string): Reply {
  return () =>
    Response.json({
      type: 'model',
      id,
      display_name: id,
      created_at: '2026-10-01T00:00:00Z',
    })
}
