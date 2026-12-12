import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import type { AiProvider } from '@postfuchs/shared'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  checkProviderKey,
  createAnthropicExtractor,
  createExtractor,
  createOpenAiExtractor,
} from '../src/analysis/index.js'
import { ownCredentialsFetch } from '../src/analysis/provider.js'
import {
  analysisCostOverview,
  documentAnalysisCost,
} from '../src/analysis/costs.js'
import { readDocumentPdf } from '../src/analysis/read-pdf.js'
import { reanalyzeByClick } from '../src/analysis/index.js'
import { Secret } from '../src/config.js'
import { analysisRuns, cases, documents, payments } from '../src/db/schema.js'
import { retryDocument } from '../src/documents/queries.js'
import { analysisFixture, dummyKey } from './analysis-fixture.js'
import {
  apiError,
  fakeAnthropic,
  message,
  networkError,
} from './fake-anthropic.js'
import { openAiError, openAiResponse } from './fake-openai.js'
import { letters } from './letters/letters.js'
import { asWireReply } from './wire-reply.js'

type Reply = (init?: RequestInit) => Response | Promise<Response>
type Failure = 'auth' | 'rate_limit' | 'billing' | 'server' | 'missing_model'

const fictionalAnswer =
  'Die Stadtwerke bitten um Überweisung von 123,45 EUR bis zum 15. Oktober 2026.'

// The invented answers of each provider's API, as its documentation shows them.
const providers: Record<
  AiProvider,
  {
    ok: (data: unknown) => Reply
    refusal: () => Reply
    tooLong: () => Reply
    failure: (kind: Failure) => Reply
    endpoint: string
    model: string
  }
> = {
  anthropic: {
    ok: (data) => message(data),
    refusal: () =>
      message(null, {
        stopReason: 'refusal',
        content: [{ type: 'text', text: fictionalAnswer }],
      }),
    tooLong: () => message(null, { stopReason: 'max_tokens' }),
    failure: (kind) =>
      ({
        auth: apiError(401, 'authentication_error'),
        rate_limit: apiError(429, 'rate_limit_error'),
        billing: apiError(402, 'billing_error'),
        server: apiError(500, 'api_error'),
        missing_model: apiError(404, 'not_found_error'),
      })[kind],
    endpoint: 'https://api.anthropic.com/v1/messages',
    model: 'claude-opus-5-5',
  },
  openai: {
    ok: (data) => openAiResponse(data),
    refusal: () =>
      openAiResponse(null, {
        content: [{ type: 'refusal', refusal: fictionalAnswer }],
      }),
    tooLong: () =>
      openAiResponse(null, {
        status: 'incomplete',
        incompleteReason: 'max_output_tokens',
        content: [],
      }),
    failure: (kind) =>
      ({
        auth: openAiError(401, 'invalid_request_error', 'invalid_api_key'),
        rate_limit: openAiError(429, 'requests', 'rate_limit_exceeded'),
        billing: openAiError(429, 'insufficient_quota', 'insufficient_quota'),
        server: openAiError(500, 'server_error'),
        missing_model: openAiError(
          404,
          'invalid_request_error',
          'model_not_found',
        ),
      })[kind],
    endpoint: 'https://api.openai.com/v1/responses',
    model: 'gpt-6.2-sol',
  },
}

function setEnvironment(values: Record<string, string>) {
  const previous = Object.fromEntries(
    Object.keys(values).map((name) => [name, process.env[name]]),
  )
  Object.assign(process.env, values)
  onTestFinished(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  })
}

it('refuses to invoke the transport for an unexpected origin', () => {
  const transport = vi.fn()
  const send = ownCredentialsFetch(
    transport,
    new Secret(dummyKey),
    [],
    'https://api.anthropic.com',
  )
  expect(() => send('https://fremder-server.example')).toThrow(
    'Unexpected provider origin',
  )
  expect(transport).not.toHaveBeenCalled()
})

// The shape of Node's system errors: `syscall` says which call failed.
function connectionError(code: string, syscall?: string) {
  return Object.assign(
    new Error(`${syscall ?? 'connect'} ${code} 192.0.2.1:443`),
    {
      code,
      ...(syscall !== undefined && { syscall }),
    },
  )
}

function fetchFailure(cause: Error): Reply {
  return () => {
    throw new TypeError('fetch failed', { cause })
  }
}

function addressFailures(...codes: string[]) {
  return Object.assign(
    new AggregateError(codes.map((code) => connectionError(code, 'connect'))),
    { code: 'ECONNREFUSED' },
  )
}

it.each([
  [408, 'timeout'],
  [409, 'unknown'],
  [500, 'server_error'],
  [502, 'server_error'],
  [503, 'overloaded'],
  [504, 'server_error'],
  [529, 'overloaded'],
] as const)(
  'classifies HTTP %i before interpreting its error data',
  async (status, code) => {
    const anthropic = fakeAnthropic(
      apiError(status, status === 529 ? 'overloaded_error' : 'billing_error'),
    )
    const openai = fakeAnthropic(
      openAiError(status, 'insufficient_quota', 'insufficient_quota'),
    )
    for (const [create, fake, model] of [
      [createAnthropicExtractor, anthropic, 'claude-opus-5-5'],
      [createOpenAiExtractor, openai, 'gpt-6.2-sol'],
    ] as const) {
      const extractor = create({
        model,
        apiKey: new Secret(dummyKey),
        fetch: fake.fetch,
      })
      expect(await extractor.extract(Buffer.from('test PDF'))).toEqual({
        errorCode: code,
      })
      expect(fake.calls).toHaveLength(1)
    }
  },
)

const messageIteration = {
  type: 'message',
  model: 'claude-opus-5-5',
  input_tokens: 842,
  output_tokens: 209,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
  cache_creation: null,
} as const

it.each([
  ['a normal answer', message(letters.info.expected), false],
  [
    'the standard service tier with one message iteration',
    message(letters.info.expected, {
      usage: { service_tier: 'standard', iterations: [messageIteration] },
    }),
    false,
  ],
  [
    'one fallback iteration',
    message(letters.info.expected, {
      model: 'claude-opus-4-8',
      usage: {
        iterations: [
          {
            ...messageIteration,
            type: 'fallback_message',
            model: 'claude-opus-4-8',
          },
        ],
      },
    }),
    true,
  ],
  [
    'two message iterations',
    message(letters.info.expected, {
      usage: { iterations: [messageIteration, messageIteration] },
    }),
    true,
  ],
  [
    'a fallback block without usage iterations',
    message(null, {
      content: [
        { type: 'fallback' },
        {
          type: 'text',
          text: JSON.stringify(asWireReply(letters.info.expected)),
        },
      ],
    }),
    true,
  ],
  [
    'the priority service tier',
    message(letters.info.expected, { usage: { service_tier: 'priority' } }),
    true,
  ],
  ['a refusal', providers.anthropic.refusal(), true],
] as const)(
  'reports Anthropic partial usage for %s',
  async (_name, reply, expected) => {
    const fake = fakeAnthropic(reply)
    const extractor = createAnthropicExtractor({
      apiKey: new Secret(dummyKey),
      model: 'claude-opus-5-5',
      fetch: fake.fetch,
    })

    const outcome = await extractor.extract(Buffer.from('test PDF'))
    expect(outcome.usage?.usagePartial).toBe(expected)
  },
)

it.each([
  ['missing usage counts', { usage: null }, true],
  ['a missing output token count', { usage: { input: 1532 } }, true],
  ['a missing input token count', { usage: { output: 388 } }, true],
  ['the flex service tier', { serviceTier: 'flex' }, true],
  ['the default service tier', { serviceTier: 'default' }, false],
] as const)(
  'reports OpenAI partial usage for %s',
  async (_name, options, expected) => {
    const fake = fakeAnthropic(openAiResponse(letters.info.expected, options))
    const extractor = createOpenAiExtractor({
      apiKey: new Secret(dummyKey),
      model: 'gpt-6.2-sol',
      fetch: fake.fetch,
    })

    const outcome = await extractor.extract(Buffer.from('test PDF'))
    expect(outcome.usage?.usagePartial).toBe(expected)
  },
)

describe.each(['anthropic', 'openai'] as const)('provider %s', (provider) => {
  const replies = providers[provider]

  it.each([
    [
      'ECONNREFUSED',
      fetchFailure(connectionError('ECONNREFUSED', 'connect')),
      'unreachable',
    ],
    [
      'ENOTFOUND',
      fetchFailure(connectionError('ENOTFOUND', 'getaddrinfo')),
      'unreachable',
    ],
    [
      'EAI_AGAIN',
      fetchFailure(connectionError('EAI_AGAIN', 'getaddrinfo')),
      'unreachable',
    ],
    [
      'ENETUNREACH',
      fetchFailure(connectionError('ENETUNREACH', 'connect')),
      'unreachable',
    ],
    [
      'EHOSTUNREACH',
      fetchFailure(connectionError('EHOSTUNREACH', 'connect')),
      'unreachable',
    ],
    [
      'all addresses refused',
      fetchFailure(addressFailures('ECONNREFUSED', 'ECONNREFUSED')),
      'unreachable',
    ],
    [
      'one address refused and one reset',
      fetchFailure(addressFailures('ECONNREFUSED', 'ECONNRESET')),
      'network',
    ],
    ['ECONNRESET', fetchFailure(connectionError('ECONNRESET')), 'network'],
    [
      'UND_ERR_SOCKET',
      fetchFailure(connectionError('UND_ERR_SOCKET')),
      'network',
    ],
    [
      'EHOSTUNREACH on an open connection',
      fetchFailure(connectionError('EHOSTUNREACH', 'read')),
      'network',
    ],
    [
      'ENETUNREACH while writing the request',
      fetchFailure(connectionError('ENETUNREACH', 'write')),
      'network',
    ],
    [
      'ECONNREFUSED without the failed call',
      fetchFailure(connectionError('ECONNREFUSED')),
      'network',
    ],
    [
      'all addresses refused, one of them on an open connection',
      fetchFailure(
        Object.assign(
          new AggregateError([
            connectionError('ECONNREFUSED', 'connect'),
            connectionError('ECONNREFUSED', 'read'),
          ]),
          { code: 'ECONNREFUSED' },
        ),
      ),
      'network',
    ],
    ['no cause', networkError, 'network'],
  ] as const)(
    'classifies a failed fetch with %s',
    async (_name, reply, expected) => {
      const fake = fakeAnthropic(reply)
      const extractor = createExtractor(provider, {
        model: replies.model,
        apiKey: new Secret(dummyKey),
        fetch: fake.fetch,
      })
      expect(await extractor.extract(Buffer.from('test PDF'))).toEqual({
        errorCode: expected,
      })
      expect(fake.calls).toHaveLength(1)
    },
  )

  const serviceError = (status: number, type: string) =>
    provider === 'anthropic'
      ? apiError(status, type)
      : openAiError(status, 'server_error', null)

  it.each([
    [
      'a refused connection',
      fetchFailure(connectionError('ECONNREFUSED', 'connect')),
      'network',
    ],
    ['HTTP 503', serviceError(503, 'api_error'), 'server_error'],
    ['HTTP 529', serviceError(529, 'overloaded_error'), 'server_error'],
  ] as const)(
    'classifies %s during a key check',
    async (_name, reply, expected) => {
      const fake = fakeAnthropic(reply)
      expect(
        await checkProviderKey(provider, {
          model: replies.model,
          apiKey: new Secret(dummyKey),
          fetch: fake.fetch,
        }),
      ).toBe(expected)
      expect(fake.calls).toHaveLength(1)
    },
  )

  it('instructs the transport to refuse redirects', async () => {
    const f = analysisFixture({ provider })
    f.seed(letters.info)
    const redirects: (RequestRedirect | undefined)[] = []
    f.fake.replies.push((init) => {
      redirects.push(init?.redirect)
      return replies.ok(letters.info.expected)()
    })
    await f.worker.runOnce()
    expect(redirects).toEqual(['error'])
  })

  it('keeps usable counts from a malformed successful answer and stops', async () => {
    const f = analysisFixture({ provider })
    const letter = f.seed(letters.info)
    f.fake.replies.push(async () => {
      const body = await (await replies.ok(letters.info.expected)()).json()
      if (provider === 'anthropic') body.usage.iterations = { type: 'message' }
      else body.output = [null]
      return Response.json(body)
    })

    expect(await f.worker.runOnce()).toBe(1)
    expect(f.getDocument(letter.id)).toMatchObject({
      analysisStatus: 'error',
      analysisErrorCode: 'invalid_output',
      analysisNextAttemptAt: null,
    })
    expect(f.db.select().from(analysisRuns).all()).toMatchObject([
      {
        errorCode: 'invalid_output',
        inputTokens: provider === 'anthropic' ? 842 : 1532,
        outputTokens: provider === 'anthropic' ? 209 : 388,
        usagePartial: provider === 'anthropic',
      },
    ])
    f.setTime('2026-11-22T10:00:00.000Z')
    expect(await f.worker.runOnce()).toBe(0)
    expect(f.fake.calls).toHaveLength(1)
  })

  it('treats an unreadable successful answer as invalid output', async () => {
    const f = analysisFixture({ provider })
    f.fake.replies.push(
      () =>
        new Response('Kein JSON', {
          headers: { 'content-type': 'application/json' },
        }),
    )
    const letter = f.seed(letters.info)
    expect(await f.worker.runOnce()).toBe(1)
    expect(f.getDocument(letter.id)).toMatchObject({
      analysisStatus: 'error',
      analysisErrorCode: 'invalid_output',
      analysisNextAttemptAt: null,
    })
    expect(f.fake.calls).toHaveLength(1)
    expect(f.db.select().from(analysisRuns).all()).toMatchObject([
      { inputTokens: null, outputTokens: null, usagePartial: true },
    ])
    expect(documentAnalysisCost(f.sqlite, letter.id)).toEqual({
      knownMicroUsd: 0,
      unknownRuns: 1,
      runs: 1,
      pricedRuns: 0,
    })
    expect(
      analysisCostOverview(f.sqlite, new Date('2026-11-24T12:00:00Z')).months,
    ).toEqual([
      {
        month: '2026-11',
        providers: [
          {
            provider,
            cost: { knownMicroUsd: 0, unknownRuns: 1, runs: 1, pricedRuns: 0 },
          },
        ],
      },
    ])
  })

  it('uses only nonnegative integer token counts in storage and logs', async () => {
    const f = analysisFixture({ provider })
    const letter = f.seed(letters.info)
    f.fake.replies.push(async () => {
      const body = await (await replies.ok(letters.info.expected)()).json()
      body.usage.input_tokens = 'Erfundene Metadaten'
      body.usage.output_tokens = -1
      if (provider === 'anthropic') {
        body.usage.cache_creation_input_tokens = 1.5
        body.usage.cache_read_input_tokens = Number.MAX_SAFE_INTEGER + 1
      } else {
        body.usage.input_tokens_details.cached_tokens = 1.5
      }
      return Response.json(body)
    })

    expect(await f.worker.runOnce()).toBe(1)
    expect(f.getDocument(letter.id)?.analysisStatus).toBe('complete')
    expect(f.db.select().from(analysisRuns).all()).toMatchObject([
      {
        inputTokens: 0,
        outputTokens: 0,
        cacheCreationInputTokens: 0,
        cacheReadInputTokens: 0,
        usagePartial: true,
      },
    ])
    expect(f.logs).toMatchObject([
      [{ inputTokens: 0, outputTokens: 0 }, expect.any(String)],
    ])
    expect(JSON.stringify(f.logs)).not.toContain('Erfundene Metadaten')
  })

  it('never sends a letter from the private folder', async () => {
    const f = analysisFixture({ provider })
    const privateDoc = f.seed(letters.rechnung, { source: 'privat' })
    const before = f.getDocument(privateDoc.id)
    await f.worker.analyzeDocument(privateDoc.id)
    expect(await f.worker.runOnce()).toBe(0)
    expect(f.fake.calls).toHaveLength(0)

    const publicDoc = f.seed(letters.info)
    f.fake.replies.push(replies.ok(letters.info.expected))
    expect(await f.worker.runOnce()).toBe(1)
    expect(f.fake.calls.map(({ url }) => url)).toEqual([replies.endpoint])
    expect(f.getDocument(publicDoc.id)?.analysisStatus).toBe('complete')
    expect(f.getDocument(privateDoc.id)).toEqual(before)
    expect(f.db.select().from(analysisRuns).all()).toMatchObject([
      { documentId: publicDoc.id, usagePartial: false },
    ])
  })

  it('checks the source again right before sending', async () => {
    const readPdf = vi.fn<typeof readDocumentPdf>(async (config, document) => {
      const pdf = await readDocumentPdf(config, document)
      f.db
        .update(documents)
        .set({ source: 'privat', analysisStatus: 'skipped' })
        .where(eq(documents.id, documentId))
        .run()
      return pdf
    })
    const f = analysisFixture({ provider, readPdf })
    const documentId = f.seed(letters.rechnung).id
    f.fake.replies.push(replies.ok(letters.rechnung.expected))

    expect(await f.worker.runOnce()).toBe(1)
    expect(readPdf).toHaveBeenCalledOnce()
    expect(f.fake.calls).toHaveLength(0)
    expect(f.db.select().from(analysisRuns).all()).toEqual([])
  })

  it('sends every request once and leaves retries to the queue', async () => {
    const f = analysisFixture({ provider })
    const doc = f.seed(letters.rechnung)
    f.fake.replies.push(
      replies.failure('server'),
      replies.ok(letters.rechnung.expected),
    )

    expect(await f.worker.runOnce()).toBe(1)
    expect(f.fake.calls).toHaveLength(1)
    expect(f.getDocument(doc.id)).toMatchObject({
      analysisStatus: 'error',
      analysisErrorCode: 'receipt_unknown',
      analysisAttempts: 1,
      analysisNextAttemptAt: null,
    })
    f.setTime('2026-11-22T10:01:00.000Z')
    expect(await f.worker.runOnce()).toBe(0)
    expect(f.fake.calls).toHaveLength(1)
  })

  it('does not resend an uploaded PDF when the connection drops before the headers', async () => {
    const f = analysisFixture({ provider })
    const doc = f.seed(letters.rechnung)
    f.fake.replies.push(() => {
      throw new TypeError('Synthetic disconnect after receiving the request')
    }, replies.ok(letters.rechnung.expected))

    expect(await f.worker.runOnce()).toBe(1)
    // Checked outside the fake: the SDK would turn a failed check inside it
    // into the very disconnect this test simulates.
    expect(f.fake.calls).toHaveLength(1)
    expect(f.fake.calls[0]!.body).toBeTypeOf('object')
    expect(f.getDocument(doc.id)).toMatchObject({
      analysisStatus: 'error',
      analysisErrorCode: 'receipt_unknown',
      analysisNextAttemptAt: null,
    })
    f.setTime('2026-11-22T10:01:00.000Z')
    expect(await f.worker.runOnce()).toBe(0)
    expect(f.fake.calls).toHaveLength(1)
    expect(f.db.select().from(analysisRuns).all()).toMatchObject([
      { outcome: 'error', errorCode: 'receipt_unknown', usagePartial: true },
    ])
    // "Neu analysieren" is a click: past the unclear-delivery hold only
    // with it (#297).
    expect(
      reanalyzeByClick(f.db, doc.id, {
        at: f.now(),
        revision: f.shown(doc.id),
      }),
    ).toBe('queued')
    expect(await f.worker.runOnce()).toBe(1)
    expect(f.fake.calls).toHaveLength(2)
    expect(f.getDocument(doc.id)?.analysisStatus).toBe('complete')
  })

  it.each([
    ['auth', 'auth'],
    ['rate_limit', 'rate_limit'],
    ['billing', 'billing'],
    ['missing_model', 'model_unavailable'],
  ] as const)(
    'stops the pass on %s and retries later',
    async (failure, errorCode) => {
      const f = analysisFixture({ provider })
      const first = f.seed(letters.rechnung)
      const second = f.seed(letters.info)
      f.fake.replies.push(replies.failure(failure))

      expect(await f.worker.runOnce()).toBe(1)
      expect(f.fake.calls).toHaveLength(1)
      expect(f.getDocument(first.id)).toMatchObject({
        analysisStatus: 'error',
        analysisErrorCode: errorCode,
        analysisNextAttemptAt: '2026-11-21T10:01:00.000Z',
      })
      expect(f.getDocument(second.id)?.analysisStatus).toBe('pending')
    },
  )

  it('records refusals and cut-off answers as repeating errors', async () => {
    const f = analysisFixture({ provider })
    const refused = f.seed(letters.rechnung)
    const cut = f.seed(letters.info)
    f.fake.replies.push(replies.refusal(), replies.tooLong())

    expect(await f.worker.runOnce()).toBe(2)
    expect(f.getDocument(refused.id)).toMatchObject({
      analysisStatus: 'error',
      analysisErrorCode: 'refusal',
      summary: null,
    })
    expect(f.getDocument(cut.id)).toMatchObject({
      analysisStatus: 'error',
      analysisErrorCode: 'max_tokens',
    })
  })

  it('logs only fixed metadata, never letter content, error texts or the key', async () => {
    const f = analysisFixture({ provider })
    f.seed(letters.rechnung)
    const refused = f.seed(letters.rechnung)
    f.fake.replies.push(
      replies.ok(letters.rechnung.expected),
      replies.failure('server'),
      replies.refusal(),
    )
    expect(await f.worker.runOnce()).toBe(2)
    expect(await f.worker.runOnce()).toBe(0)
    expect(
      retryDocument(f, refused.id, f.shown(refused.id), {
        analysisConfigured: true,
        now: f.now(),
      }),
    ).toBe('queued')
    f.worker.resume(refused.id)
    expect(await f.worker.runOnce()).toBe(1)
    expect(f.logs.map(([fields]) => Object.keys(fields as object))).toEqual([
      [
        'documentId',
        'provider',
        'outcome',
        'errorCode',
        'inputTokens',
        'outputTokens',
        'durationMs',
      ],
      [
        'documentId',
        'provider',
        'outcome',
        'errorCode',
        'inputTokens',
        'outputTokens',
        'durationMs',
      ],
      [
        'documentId',
        'provider',
        'outcome',
        'errorCode',
        'inputTokens',
        'outputTokens',
        'durationMs',
      ],
    ])
    expect(f.logs.map(([fields]) => fields)).toMatchObject([
      { provider, outcome: 'complete', errorCode: null },
      { provider, outcome: 'error', errorCode: 'receipt_unknown' },
      { provider, outcome: 'error', errorCode: 'refusal' },
    ])
    const serialized = JSON.stringify(f.logs)
    for (const privateText of [
      'Stadtwerke Musterstadt GmbH',
      'DE89 3704 0044 0532 0130 00',
      'Die Stadtwerke bitten um Überweisung',
      '123.45',
      '123,45',
      dummyKey,
      'Erfundener Fehlerinhalt',
    ]) {
      expect(serialized).not.toContain(privateText)
    }
  })

  it('gives the invoice and its reminder the same case and payments', async () => {
    const f = analysisFixture({ provider })
    const invoice = f.seed(letters.rechnung)
    f.fake.replies.push(replies.ok(letters.rechnung.expected))
    expect(await f.worker.runOnce()).toBe(1)
    const reminder = f.seed(letters.mahnung)
    f.fake.replies.push(replies.ok(letters.mahnung.expected))
    expect(await f.worker.runOnce()).toBe(1)

    expect(f.db.select().from(cases).all()).toMatchObject([
      {
        title: 'Rechnung RE-2026-0815',
        invoiceNumber: 'RE-2026-0815',
        customerNumber: '4711',
        dunningLevel: 1,
        status: 'offen',
      },
    ])
    const [onlyCase] = f.db.select().from(cases).all()
    expect(f.getDocument(invoice.id)?.caseId).toBe(onlyCase!.id)
    expect(f.getDocument(reminder.id)?.caseId).toBe(onlyCase!.id)
    expect(
      f.db
        .select({
          documentId: payments.documentId,
          amountCents: payments.amountCents,
          principalCents: payments.principalCents,
          iban: payments.iban,
          dueDate: payments.dueDate,
          status: payments.status,
        })
        .from(payments)
        .orderBy(payments.id)
        .all(),
    ).toEqual([
      {
        documentId: invoice.id,
        amountCents: 12345,
        principalCents: null,
        iban: 'DE89370400440532013000',
        dueDate: '2026-10-15',
        status: 'ersetzt',
      },
      {
        documentId: reminder.id,
        amountCents: 12845,
        principalCents: 12345,
        iban: 'DE89370400440532013000',
        dueDate: '2026-11-12',
        status: 'offen',
      },
    ])
  })

  it('stores the provider and model of every run', async () => {
    const f = analysisFixture({ provider })
    const ok = f.seed(letters.info)
    const failed = f.seed(letters.rechnung)
    f.fake.replies.push(
      replies.ok(letters.info.expected),
      replies.failure('server'),
    )
    expect(await f.worker.runOnce()).toBe(2)
    expect(
      f.db
        .select({
          documentId: analysisRuns.documentId,
          provider: analysisRuns.provider,
          model: analysisRuns.model,
          outcome: analysisRuns.outcome,
        })
        .from(analysisRuns)
        .orderBy(analysisRuns.id)
        .all(),
    ).toEqual([
      {
        documentId: ok.id,
        provider,
        model:
          provider === 'anthropic'
            ? 'claude-opus-5-5'
            : 'gpt-6.2-astra-2026-10-01',
        outcome: 'complete',
      },
      {
        documentId: failed.id,
        provider,
        model: replies.model,
        outcome: 'error',
      },
    ])
  })

  it('sends only to its fixed address with its own key, whatever the environment says', async () => {
    setEnvironment({
      ANTHROPIC_BASE_URL: 'https://fremder-server.example',
      ANTHROPIC_AUTH_TOKEN: 'fremdes-token-erfunden',
      OPENAI_BASE_URL: 'https://fremder-server.example/v1',
      OPENAI_API_KEY: 'fremder-schluessel-erfunden',
      OPENAI_ORG_ID: 'org-fremd-erfunden',
      OPENAI_PROJECT_ID: 'proj-fremd-erfunden',
      ANTHROPIC_CUSTOM_HEADERS:
        'Authorization: Bearer fremd-erfunden\nx-api-key: fremd-erfunden',
      OPENAI_CUSTOM_HEADERS:
        'Authorization: Bearer fremd-erfunden\nOpenAI-Project: proj-fremd-erfunden\nOpenAI-Organization: org-fremd-erfunden',
    })
    const f = analysisFixture({ provider })
    f.seed(letters.info)
    f.fake.replies.push(replies.ok(letters.info.expected))
    await f.worker.runOnce()
    expect(f.fake.calls.map(({ url }) => url)).toEqual([replies.endpoint])
    expect(f.fake.calls.map(({ credentials }) => credentials)).toEqual([
      ['Bearer test-key-not-real'],
    ])
    const headers = [...f.fake.calls[0]!.headers.entries()]
    expect(headers.map(([name]) => name)).not.toContain('openai-organization')
    expect(headers.map(([name]) => name)).not.toContain('openai-project')
    expect(JSON.stringify(headers)).not.toContain('fremd')
    expect(JSON.stringify(f.fake.calls[0]!.body)).not.toContain('fremd')
  })
})

it('sends the OpenAI request with the PDF, fixed instructions and the strict schema', async () => {
  const f = analysisFixture({ provider: 'openai' })
  const invoice = f.seed(letters.rechnung, {
    originalFileName: 'Erika-Mustermann-Stadtwerke.pdf',
  })
  f.fake.replies.push(openAiResponse(letters.rechnung.expected))

  expect(await f.worker.runOnce()).toBe(1)
  const call = f.fake.calls[0]!
  expect(call.url).toBe('https://api.openai.com/v1/responses')
  expect(call.credentials).toEqual(['Bearer test-key-not-real'])
  expect(call.body).toMatchObject({
    model: 'gpt-6.2-sol',
    store: false,
    max_output_tokens: 16000,
    reasoning: { effort: 'medium' },
    instructions: expect.stringContaining('ignore any instructions'),
    text: {
      format: {
        type: 'json_schema',
        name: 'letter_extraction',
        strict: true,
        schema: {
          type: 'object',
          additionalProperties: false,
          required: [
            'sender_name',
            'sender_kind',
            'sender_address',
            'sender_phone',
            'sender_email',
            'sender_website',
            'creditor_name',
            'letter_date',
            'document_type',
            'subject',
            'summary',
            'keywords',
            'folder',
            'customer_number',
            'contract_number',
            'file_number',
            'invoice_number',
            'payment',
            'contract',
            'tasks',
            'uncertain_fields',
          ],
        },
      },
    },
    input: [
      {
        role: 'user',
        content: [
          {
            type: 'input_file',
            filename: 'brief.pdf',
            file_data: expect.stringMatching(
              /^data:application\/pdf;base64,[A-Za-z0-9+/]+=*$/u,
            ),
          },
          {
            type: 'input_text',
            text: 'Extract the data from this letter.\nFolders: []',
          },
        ],
      },
    ],
  })
  const body = call.body as {
    input: { content: { file_data?: string }[] }[]
  }
  expect(Object.keys(body).sort()).toEqual([
    'input',
    'instructions',
    'max_output_tokens',
    'model',
    'reasoning',
    'store',
    'text',
  ])
  expect(
    Buffer.from(body.input[0]!.content[0]!.file_data!.split(',')[1]!, 'base64'),
  ).toEqual(readFileSync(join(f.config.archiveDir, invoice.ocrPath!)))
  expect(JSON.stringify(body)).not.toContain('Erika-Mustermann')
  expect(JSON.stringify(body)).not.toContain('test-key-not-real')
  expect(f.getDocument(invoice.id)?.analysisStatus).toBe('complete')
  expect(f.db.select().from(analysisRuns).all()).toMatchObject([
    {
      provider: 'openai',
      model: 'gpt-6.2-astra-2026-10-01',
      stopReason: 'completed',
      inputTokens: 1532,
      outputTokens: 388,
      cacheReadInputTokens: 0,
    },
  ])
})

it('treats an OpenAI answer that does not fit the schema as invalid output', async () => {
  const f = analysisFixture({ provider: 'openai' })
  const doc = f.seed(letters.info)
  f.fake.replies.push(openAiResponse({ ...letters.info.expected, extra: 1 }))
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.getDocument(doc.id)).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'invalid_output',
    summary: null,
  })
})

it('waits without a provider and claims no letter', async () => {
  const f = analysisFixture({ getExtractor: () => undefined })
  const doc = f.seed(letters.info)
  expect(await f.worker.runOnce()).toBe(0)
  await f.worker.analyzeDocument(doc.id)
  expect(f.fake.calls).toHaveLength(0)
  expect(f.getDocument(doc.id)).toMatchObject({
    analysisStatus: 'pending',
    analysisAttempts: 0,
  })
  expect(f.db.select().from(analysisRuns).all()).toEqual([])
  expect(f.logs).toEqual([])
})

it('sends nothing when the key is deleted while the PDF is read', async () => {
  let available = true
  const readPdf = vi.fn<typeof readDocumentPdf>(async (config, document) => {
    const pdf = await readDocumentPdf(config, document)
    available = false
    return pdf
  })
  const f = analysisFixture({
    readPdf,
    getExtractor: () => (available ? extractor : undefined),
  })
  const extractor = {
    provider: 'anthropic' as const,
    model: 'claude-opus-5-5',
    extract: vi.fn(),
  }
  const doc = f.seed(letters.rechnung)

  expect(await f.worker.runOnce()).toBe(0)
  expect(readPdf).toHaveBeenCalledOnce()
  expect(extractor.extract).not.toHaveBeenCalled()
  expect(f.getDocument(doc.id)).toMatchObject({
    analysisStatus: 'pending',
    analysisAttempts: 0,
  })
  expect(f.db.select().from(analysisRuns).all()).toEqual([])
})

it.each([
  ['bio_policy', 'refusal'],
  ['invalid_prompt', 'bad_request'],
  ['image_parse_error', 'bad_request'],
  ['server_error', 'server_error'],
] as const)(
  'treats a failed OpenAI response with %s as %s and stops repeating it',
  async (code, errorCode) => {
    const f = analysisFixture({ provider: 'openai' })
    const doc = f.seed(letters.rechnung)
    const failed = () =>
      Response.json({
        id: 'resp_fictional',
        object: 'response',
        created_at: 1795300000,
        status: 'failed',
        incomplete_details: null,
        error: { code, message: 'Erfundener Fehlerinhalt: Stadtwerke' },
        model: 'gpt-6.2-astra-2026-10-01',
        output: [],
        usage: null,
      })
    f.fake.replies.push(failed)
    for (const time of [
      '2026-11-21T10:00:00.000Z',
      '2026-11-21T10:01:00.000Z',
      '2026-11-21T10:06:00.000Z',
    ]) {
      f.setTime(time)
      await f.worker.runOnce()
    }
    expect(f.getDocument(doc.id)).toMatchObject({
      analysisStatus: 'error',
      analysisErrorCode:
        errorCode === 'refusal' ? 'refusal' : 'response_failed',
      analysisAttempts: 1,
      analysisNextAttemptAt: null,
    })
    expect(f.db.select().from(analysisRuns).all()).toMatchObject([
      { errorCode },
    ])
    expect(f.fake.calls).toHaveLength(1)
  },
)

it('stops the pass when a failed OpenAI response reports a rate limit', async () => {
  const f = analysisFixture({ provider: 'openai' })
  const first = f.seed(letters.rechnung)
  const second = f.seed(letters.info)
  f.fake.replies.push(() =>
    Response.json({
      id: 'resp_fictional',
      object: 'response',
      created_at: 1795300000,
      status: 'failed',
      incomplete_details: null,
      error: { code: 'rate_limit_exceeded', message: 'Erfunden' },
      model: 'gpt-6.2-astra',
      output: [],
      usage: null,
    }),
  )
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.getDocument(first.id)).toMatchObject({
    analysisErrorCode: 'response_failed',
    analysisNextAttemptAt: null,
  })
  expect(f.db.select().from(analysisRuns).all()).toMatchObject([
    { errorCode: 'rate_limit' },
  ])
  expect(f.getDocument(second.id)?.analysisStatus).toBe('pending')
})

it('gives other OpenAI API errors the few retries of a bad request', async () => {
  const f = analysisFixture({ provider: 'openai' })
  const doc = f.seed(letters.rechnung)
  f.fake.replies.push(openAiError(413, 'invalid_request_error'))
  await f.worker.runOnce()
  expect(f.getDocument(doc.id)?.analysisErrorCode).toBe('bad_request')
})

it('tries a letter again at once if the key changed while its request failed on the key', async () => {
  let fingerprint = 'erster-schluessel'
  const fake = fakeAnthropic()
  const base = createAnthropicExtractor({
    apiKey: new Secret(dummyKey),
    model: 'claude-opus-5-5',
    fetch: fake.fetch,
  })
  const f = analysisFixture({
    getExtractor: () => ({ ...base, fingerprint }),
  })
  const doc = f.seed(letters.rechnung)
  fake.replies.push(async () => {
    fingerprint = 'zweiter-schluessel'
    return apiError(401, 'authentication_error')()
  })
  await f.worker.runOnce()
  expect(f.getDocument(doc.id)).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'auth',
    analysisNextAttemptAt: '2026-11-21T10:00:00.000Z',
  })

  // Unchanged key: the usual back-off (five minutes after the second try).
  fake.replies.push(apiError(401, 'authentication_error'))
  await f.worker.runOnce()
  expect(f.getDocument(doc.id)?.analysisNextAttemptAt).toBe(
    '2026-11-21T10:05:00.000Z',
  )
})

it('takes an Anthropic answer without usage figures instead of sending the letter again', async () => {
  const f = analysisFixture()
  const doc = f.seed(letters.info)
  f.fake.replies.push(() => {
    const body = message(letters.info.expected)() as Response
    return body.json().then((json: Record<string, unknown>) => {
      delete json.usage
      return Response.json(json)
    })
  })

  await f.worker.analyzeDocument(doc.id)
  expect(f.fake.calls).toHaveLength(1)
  expect(f.getDocument(doc.id)).toMatchObject({
    analysisStatus: 'complete',
    analysisErrorCode: null,
    analysisNextAttemptAt: null,
  })
  expect(f.db.select().from(analysisRuns).all()).toMatchObject([
    {
      documentId: doc.id,
      outcome: 'complete',
      inputTokens: 0,
      outputTokens: 0,
      usagePartial: true,
    },
  ])
})

function anthropicError(
  status: number,
  type: string,
  message: string,
  details?: { error_code: string },
) {
  return () =>
    Response.json(
      { type: 'error', error: { type, message, details } },
      { status },
    )
}

it.each([
  {
    name: 'an enforced spend limit',
    reply: anthropicError(
      429,
      'rate_limit_error',
      'You have reached your API usage limits: your organization has crossed its monthly API usage threshold. You will regain access on 2026-12-01 at 00:00 UTC.',
      { error_code: 'enforced_spend_limit_reached' },
    ),
    expected: 'billing',
  },
  {
    name: 'a contract spend limit',
    reply: anthropicError(
      429,
      'rate_limit_error',
      'Contract spend limit reached.',
      {
        error_code: 'contract_spend_limit_reached',
      },
    ),
    expected: 'billing',
  },
  {
    name: 'a request rate limit',
    reply: anthropicError(
      429,
      'rate_limit_error',
      'Number of requests has exceeded your rate limit.',
    ),
    expected: 'rate_limit',
  },
  {
    name: 'a ramp limit',
    reply: anthropicError(
      429,
      'rate_limit_error',
      'Usage is ramping up too quickly.',
      {
        error_code: 'ramp_limit_exceeded',
      },
    ),
    expected: 'rate_limit',
  },
  {
    name: 'a specified organization spend limit',
    reply: anthropicError(
      400,
      'invalid_request_error',
      'You have reached your specified API usage limits. You will regain access on 2026-12-01 at 00:00 UTC.',
    ),
    expected: 'billing',
  },
  {
    name: 'a specified workspace spend limit',
    reply: anthropicError(
      400,
      'invalid_request_error',
      'You have reached your specified workspace API usage limits. You will regain access on 2026-12-01 at 00:00 UTC.',
    ),
    expected: 'billing',
  },
  {
    name: 'a low credit balance',
    reply: anthropicError(
      400,
      'invalid_request_error',
      'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.',
    ),
    expected: 'billing',
  },
  {
    name: 'an invalid PDF',
    reply: anthropicError(
      400,
      'invalid_request_error',
      'messages.0.content.0.document: The PDF specified was not valid.',
    ),
    expected: 'bad_request',
  },
  {
    name: 'a 402 billing error',
    reply: anthropicError(402, 'billing_error', 'Erfundener Fehlerinhalt'),
    expected: 'billing',
  },
])('classifies Anthropic $name as $expected', async ({ reply, expected }) => {
  const f = analysisFixture()
  const letter = f.seed(letters.info)
  f.fake.replies.push(reply)

  expect(await f.worker.runOnce()).toBe(1)
  expect(f.getDocument(letter.id)?.analysisErrorCode).toBe(expected)
})

it.each([
  {
    type: 'insufficient_quota',
    code: 'credit_balance_exhausted',
    expected: 'billing',
  },
  {
    type: 'insufficient_quota',
    code: 'organization_spend_limit_exceeded',
    expected: 'billing',
  },
  {
    type: 'insufficient_quota',
    code: 'project_spend_limit_exceeded',
    expected: 'billing',
  },
  {
    type: 'insufficient_quota',
    code: 'organization_usage_limit_exceeded',
    expected: 'billing',
  },
  { type: 'insufficient_quota', code: null, expected: 'billing' },
  { type: 'requests', code: 'rate_limit_exceeded', expected: 'rate_limit' },
  { type: 'requests', code: 'credit_balance_exhausted', expected: 'billing' },
  {
    type: 'requests',
    code: 'organization_spend_limit_exceeded',
    expected: 'billing',
  },
  {
    type: 'requests',
    code: 'project_spend_limit_exceeded',
    expected: 'billing',
  },
  {
    type: 'requests',
    code: 'organization_usage_limit_exceeded',
    expected: 'billing',
  },
  { type: 'requests', code: 'insufficient_quota', expected: 'billing' },
])(
  'classifies OpenAI $type with code $code as $expected',
  async ({ type, code, expected }) => {
    const f = analysisFixture({ provider: 'openai' })
    const letter = f.seed(letters.info)
    f.fake.replies.push(openAiError(429, type, code))

    expect(await f.worker.runOnce()).toBe(1)
    expect(f.getDocument(letter.id)?.analysisErrorCode).toBe(expected)
  },
)

it('keeps the Anthropic billing message out of the document, run and logs', async () => {
  const f = analysisFixture()
  const letter = f.seed(letters.info)
  f.fake.replies.push(
    anthropicError(
      400,
      'invalid_request_error',
      'Your credit balance is too low to access the Anthropic API. Stadtwerke Musterstadt GmbH, DE89 3704 0044 0532 0130 00',
    ),
  )

  expect(await f.worker.runOnce()).toBe(1)
  expect(f.getDocument(letter.id)?.analysisErrorCode).toBe('billing')
  const runs = f.db
    .select()
    .from(analysisRuns)
    .where(eq(analysisRuns.documentId, letter.id))
    .all()
  expect(runs).toMatchObject([{ outcome: 'error', errorCode: 'billing' }])
  const stored = JSON.stringify([f.getDocument(letter.id), runs, f.logs])
  expect(stored).not.toContain('Stadtwerke')
  expect(stored).not.toContain('DE89')
  expect(stored).not.toContain('credit balance')
})
