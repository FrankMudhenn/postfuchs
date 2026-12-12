import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import type { AiProvider } from '@postfuchs/shared'
import { createAnthropicExtractor } from '../src/analysis/index.js'
import { releaseForAnalysis } from '../src/analysis/release.js'
import { Secret } from '../src/config.js'
import { retryDocument } from '../src/documents/queries.js'
import { analysisRuns } from '../src/db/schema.js'
import { analysisFixture, dummyKey } from './analysis-fixture.js'
import { fakeAnthropic, message } from './fake-anthropic.js'
import { letters } from './letters/letters.js'

// Invented rejections in the shape of each provider's error body. The texts
// carry invented letter details so a leak into the database or logs shows.
const leak = 'Stadtwerke Musterstadt GmbH, DE89 3704 0044 0532 0130 00'

function anthropicRejection(status: number, text: string) {
  return () =>
    Response.json(
      {
        type: 'error',
        error: { type: 'invalid_request_error', message: `${text} ${leak}` },
      },
      { status },
    )
}

function openAiRejection(status: number, param: string | null, text: string) {
  return () =>
    Response.json(
      {
        error: {
          message: `${text} ${leak}`,
          type: 'invalid_request_error',
          param,
          code: null,
        },
      },
      { status },
    )
}

describe.each([
  {
    name: 'Anthropic, union limit',
    provider: 'anthropic' as AiProvider,
    reply: anthropicRejection(
      400,
      'output_config.format.schema: Too many parameters with union types (22). The maximum is 16.',
    ),
  },
  {
    name: 'Anthropic, grammar too large',
    provider: 'anthropic' as AiProvider,
    reply: anthropicRejection(400, 'Schema is too complex for compilation.'),
  },
  {
    name: 'Anthropic, 422 on the fallbacks',
    provider: 'anthropic' as AiProvider,
    reply: anthropicRejection(422, 'fallbacks: Extra inputs are not permitted'),
  },
  {
    name: 'Anthropic, the effort alone',
    provider: 'anthropic' as AiProvider,
    reply: anthropicRejection(400, 'effort is not supported by this model.'),
  },
  {
    name: 'OpenAI, the reasoning effort',
    provider: 'openai' as AiProvider,
    reply: openAiRejection(
      400,
      'reasoning.effort',
      "Unsupported value: 'medium' is not supported with this model.",
    ),
  },
  {
    name: 'OpenAI, schema parameter',
    provider: 'openai' as AiProvider,
    reply: openAiRejection(
      400,
      'text.format.schema',
      "Invalid schema for response_format 'letter_extraction'.",
    ),
  },
])('a request format rejected by $name', ({ provider, reply }) => {
  it('is sent once, kept from automatic retries and stored as a fixed kind', async () => {
    const f = analysisFixture({ provider })
    const doc = f.seed(letters.rechnung)
    f.fake.replies.push(reply)
    expect(await f.worker.runOnce()).toBe(1)
    expect(f.getDocument(doc.id)).toMatchObject({
      analysisStatus: 'error',
      analysisErrorCode: 'request_format',
      analysisAttempts: 1,
      analysisNextAttemptAt: null,
    })

    // A day later nothing has been sent again.
    f.setTime('2026-11-22T10:00:00.000Z')
    expect(await f.worker.runOnce()).toBe(0)
    expect(f.fake.calls).toHaveLength(1)

    const runs = f.db
      .select()
      .from(analysisRuns)
      .where(eq(analysisRuns.documentId, doc.id))
      .all()
    expect(runs).toMatchObject([
      { outcome: 'error', errorCode: 'request_format' },
    ])
    // The provider's own text is kept nowhere.
    const stored = JSON.stringify([f.getDocument(doc.id), runs, f.logs])
    expect(stored).not.toContain('Stadtwerke')
    expect(stored).not.toContain('DE89')
    expect(stored).not.toContain('union')
    expect(stored).not.toContain('Schema is too complex')
  })
})

describe.each([
  {
    name: 'Anthropic, the PDF',
    provider: 'anthropic' as AiProvider,
    reply: anthropicRejection(
      400,
      'messages.0.content.0.document: The PDF specified was not valid.',
    ),
  },
  {
    name: 'Anthropic, the PDF together with a request setting',
    provider: 'anthropic' as AiProvider,
    reply: anthropicRejection(
      400,
      'messages.0.content.0.document: The PDF does not match the expected schema.',
    ),
  },
  {
    name: 'Anthropic, a letter too long for the context',
    provider: 'anthropic' as AiProvider,
    reply: anthropicRejection(
      400,
      'input length and `max_tokens` exceed context limit: 990000 + 16000 > 1000000, decrease input length or `max_tokens` and try again',
    ),
  },
  {
    name: 'OpenAI, reasoning without a param',
    provider: 'openai' as AiProvider,
    reply: openAiRejection(
      400,
      null,
      'The input is too long for the model with reasoning and instructions.',
    ),
  },
  {
    name: 'OpenAI, a file without a param',
    provider: 'openai' as AiProvider,
    reply: openAiRejection(
      400,
      null,
      'Invalid file: it does not match the expected schema.',
    ),
  },
  {
    name: 'Anthropic, without a recognisable part',
    provider: 'anthropic' as AiProvider,
    reply: anthropicRejection(400, 'Invalid request.'),
  },
  {
    name: 'OpenAI, the file',
    provider: 'openai' as AiProvider,
    reply: openAiRejection(400, 'input', 'The file could not be read as PDF.'),
  },
  {
    name: 'OpenAI, the letter part, in words that mention the schema',
    provider: 'openai' as AiProvider,
    reply: openAiRejection(
      400,
      'input[0].content[0].file_data',
      'The value does not match the expected schema.',
    ),
  },
])('a rejection that names $name', ({ provider, reply }) => {
  it('stays a bad request with the few retries as before', async () => {
    const f = analysisFixture({ provider })
    const doc = f.seed(letters.rechnung)
    f.fake.replies.push(reply)
    expect(await f.worker.runOnce()).toBe(1)
    expect(f.getDocument(doc.id)).toMatchObject({
      analysisErrorCode: 'bad_request',
      analysisAttempts: 1,
      analysisNextAttemptAt: '2026-11-21T10:01:00.000Z',
    })
  })
})

const schemaRejected = anthropicRejection(
  400,
  'Schema is too complex for compilation.',
)

function retry(f: ReturnType<typeof analysisFixture>, id: number) {
  expect(
    retryDocument(f, id, f.shown(id), {
      analysisConfigured: true,
      now: f.now(),
    }),
  ).toBe('queued')
  f.worker.resume(id)
}

it('keeps a clicked letter waiting after a rejected request format', async () => {
  const f = analysisFixture()
  const first = f.seed(letters.rechnung)
  const older = f.seed(letters.mahnung, {
    receivedAt: '2026-11-21T09:30:00.000Z',
  })
  const clicked = f.seed(letters.info, {
    receivedAt: '2026-11-21T09:45:00.000Z',
  })
  f.fake.replies.push(schemaRejected)
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.getDocument(first.id)?.analysisErrorCode).toBe('request_format')
  expect(f.getDocument(older.id)?.analysisStatus).toBe('pending')

  // Later passes and a letter whose text was just recognised send nothing.
  f.setTime('2026-11-21T11:00:00.000Z')
  expect(await f.worker.runOnce()).toBe(0)
  await f.worker.analyzeDocument(older.id)
  expect(f.fake.calls).toHaveLength(1)

  releaseForAnalysis(
    f.db,
    [{ id: clicked.id, revision: f.shown(clicked.id) }],
    f.now(),
  )
  f.worker.resume(clicked.id)
  expect(await f.worker.runOnce()).toBe(0)
  expect(f.fake.calls).toHaveLength(1)
  expect(f.getDocument(clicked.id)).toMatchObject({
    analysisStatus: 'pending',
    analysisReleasedAt: '2026-11-21T11:00:00.000Z',
  })
  expect(f.getDocument(older.id)?.analysisStatus).toBe('pending')

  f.fake.replies.push(
    message(letters.rechnung.expected),
    message(letters.mahnung.expected),
    message(letters.info.expected),
  )
  retry(f, first.id)
  expect(await f.worker.runOnce()).toBe(3)
  expect(f.getDocument(first.id)?.analysisStatus).toBe('complete')
  expect(f.getDocument(older.id)?.analysisStatus).toBe('complete')
  expect(f.getDocument(clicked.id)?.analysisStatus).toBe('complete')
  expect(f.fake.calls).toHaveLength(4)
})

it('records a rejected request format as such for the hold, even if storing it fails', async () => {
  const f = analysisFixture()
  const first = f.seed(letters.rechnung)
  const second = f.seed(letters.mahnung)
  f.fake.replies.push(() => {
    // The database is busy right when the answer comes back.
    f.sqlite.exec(
      "CREATE TRIGGER block_runs BEFORE INSERT ON analysis_run BEGIN SELECT RAISE(ABORT, 'belegt'); END",
    )
    return schemaRejected()
  })
  await f.worker.runOnce()
  f.sqlite.exec('DROP TRIGGER block_runs')
  expect(f.getDocument(second.id)?.analysisStatus).toBe('pending')
  f.setTime('2026-11-22T10:00:00.000Z')
  await f.worker.runOnce()
  expect(f.fake.calls).toHaveLength(1)
  // Recorded later, still as a rejected format that is never retried alone.
  expect(f.getDocument(first.id)).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'request_format',
    analysisNextAttemptAt: null,
  })
})

it('keeps the hold when only the key changes or the settings cannot be read', async () => {
  let fingerprint = 'erster-schluessel'
  let unreadable = false
  const fake = fakeAnthropic()
  const base = createAnthropicExtractor({
    apiKey: new Secret(dummyKey),
    model: 'claude-opus-5-5',
    fetch: fake.fetch,
  })
  const f = analysisFixture({
    getExtractor: () => {
      if (unreadable) {
        unreadable = false
        throw new Error('Datenbank belegt')
      }
      return { ...base, fingerprint }
    },
  })
  const first = f.seed(letters.rechnung)
  const waiting = f.seed(letters.mahnung)
  const clicked = f.seed(letters.info)
  fake.replies.push(schemaRejected)
  expect(await f.worker.runOnce()).toBe(1)

  fingerprint = 'zweiter-schluessel'
  expect(await f.worker.runOnce()).toBe(0)

  // Settings that cannot be read for a moment send nothing. Once they are
  // readable, a click on another letter still leaves it waiting.
  unreadable = true
  releaseForAnalysis(
    f.db,
    [{ id: clicked.id, revision: f.shown(clicked.id) }],
    f.now(),
  )
  f.worker.resume(clicked.id)
  expect(await f.worker.runOnce()).toBe(0)
  expect(await f.worker.runOnce()).toBe(0)
  expect(fake.calls).toHaveLength(1)
  expect(f.getDocument(clicked.id)).toMatchObject({
    analysisStatus: 'pending',
    analysisReleasedAt: '2026-11-21T10:00:00.000Z',
  })

  retry(f, first.id)
  fake.replies.push(schemaRejected)
  expect(await f.worker.runOnce()).toBe(1)
  expect(fake.calls).toHaveLength(2)
  expect(f.getDocument(first.id)?.analysisErrorCode).toBe('request_format')
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('pending')
  expect(f.getDocument(clicked.id)).toMatchObject({
    analysisStatus: 'pending',
    analysisReleasedAt: '2026-11-21T10:00:00.000Z',
  })

  retry(f, first.id)
  fake.replies.push(
    message(letters.rechnung.expected),
    message(letters.mahnung.expected),
    message(letters.info.expected),
  )
  expect(await f.worker.runOnce()).toBe(3)
  expect(f.getDocument(first.id)?.analysisStatus).toBe('complete')
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('complete')
  expect(f.getDocument(clicked.id)?.analysisStatus).toBe('complete')
  expect(fake.calls).toHaveLength(5)
})

it('sends letters again after a rejected request format once the model changes', async () => {
  let model = 'claude-opus-5-5'
  const fake = fakeAnthropic()
  const base = createAnthropicExtractor({
    apiKey: new Secret(dummyKey),
    model: 'claude-opus-5-5',
    fetch: fake.fetch,
  })
  const f = analysisFixture({
    getExtractor: () => ({ ...base, model, fingerprint: model }),
  })
  const first = f.seed(letters.rechnung)
  const second = f.seed(letters.mahnung)
  fake.replies.push(schemaRejected)
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.getDocument(second.id)?.analysisStatus).toBe('pending')
  expect(await f.worker.runOnce()).toBe(0)
  expect(fake.calls).toHaveLength(1)

  model = 'claude-sonnet-5-5'
  fake.replies.push(message(letters.mahnung.expected))
  expect(await f.worker.runOnce()).toBe(1)
  expect(fake.calls).toHaveLength(2)
  expect(f.getDocument(second.id)?.analysisStatus).toBe('complete')
  expect(f.getDocument(first.id)).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'request_format',
  })
})

it('tries a letter again at once if the model changed while its request format was rejected', async () => {
  let model = 'claude-opus-5-5'
  const fake = fakeAnthropic()
  const base = createAnthropicExtractor({
    apiKey: new Secret(dummyKey),
    model: 'claude-opus-5-5',
    fetch: fake.fetch,
  })
  const f = analysisFixture({
    getExtractor: () => ({ ...base, model, fingerprint: model }),
  })
  const doc = f.seed(letters.rechnung)
  fake.replies.push(() => {
    // The model changes while this request is on its way.
    model = 'claude-sonnet-5-5'
    return schemaRejected()
  })
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.getDocument(doc.id)).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'request_format',
    analysisNextAttemptAt: '2026-11-21T10:00:00.000Z',
  })

  fake.replies.push(message(letters.rechnung.expected))
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.getDocument(doc.id)?.analysisStatus).toBe('complete')
})

it('keeps a clicked retry waiting when an older letter causes the hold in the same pass', async () => {
  const f = analysisFixture()
  const older = f.seed(letters.rechnung, {
    receivedAt: '2026-11-21T08:00:00.000Z',
  })
  const clicked = f.seed(letters.mahnung, {
    analysisStatus: 'error',
    analysisErrorCode: 'server_error',
    analysisAttempts: 3,
    analysisNextAttemptAt: null,
  })
  retry(f, clicked.id)
  f.fake.replies.push(schemaRejected)
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.fake.calls).toHaveLength(1)
  expect(f.getDocument(older.id)?.analysisErrorCode).toBe('request_format')
  expect(f.getDocument(clicked.id)).toMatchObject({
    analysisStatus: 'pending',
    analysisReleasedAt: '2026-11-21T10:00:00.000Z',
  })

  retry(f, older.id)
  f.fake.replies.push(
    message(letters.rechnung.expected),
    message(letters.mahnung.expected),
  )
  expect(await f.worker.runOnce()).toBe(2)
  expect(f.fake.calls).toHaveLength(3)
  expect(f.getDocument(older.id)?.analysisStatus).toBe('complete')
  expect(f.getDocument(clicked.id)?.analysisStatus).toBe('complete')
})

it('tries a letter again at once after a model change during its request, even if storing failed first', async () => {
  let model = 'claude-opus-5-5'
  const fake = fakeAnthropic()
  const base = createAnthropicExtractor({
    apiKey: new Secret(dummyKey),
    model: 'claude-opus-5-5',
    fetch: fake.fetch,
  })
  const f = analysisFixture({
    getExtractor: () => ({ ...base, model, fingerprint: model }),
  })
  const doc = f.seed(letters.rechnung)
  fake.replies.push(() => {
    // The model changes and the database is busy while the request runs.
    model = 'claude-sonnet-5-5'
    f.sqlite.exec(
      "CREATE TRIGGER block_runs BEFORE INSERT ON analysis_run BEGIN SELECT RAISE(ABORT, 'belegt'); END",
    )
    return schemaRejected()
  })
  await f.worker.runOnce()
  f.sqlite.exec('DROP TRIGGER block_runs')
  expect(f.getDocument(doc.id)?.analysisStatus).toBe('running')

  fake.replies.push(message(letters.rechnung.expected))
  await f.worker.runOnce()
  expect(fake.calls).toHaveLength(2)
  expect(f.getDocument(doc.id)?.analysisStatus).toBe('complete')
})

it('lifts the format hold when the provider answers its retried letter with a refusal', async () => {
  const f = analysisFixture()
  const first = f.seed(letters.rechnung)
  const waiting = f.seed(letters.mahnung)
  f.fake.replies.push(schemaRejected)
  expect(await f.worker.runOnce()).toBe(1)

  retry(f, first.id)
  f.fake.replies.push(
    message(null, { stopReason: 'refusal', content: [] }),
    message(letters.mahnung.expected),
  )
  await f.worker.analyzeDocument(first.id)
  expect(f.getDocument(first.id)?.analysisErrorCode).toBe('refusal')
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('complete')
  expect(f.fake.calls).toHaveLength(3)
})

it('lifts the format hold when the provider rejects the PDF of its retried letter', async () => {
  const f = analysisFixture()
  const first = f.seed(letters.rechnung)
  const waiting = f.seed(letters.mahnung)
  f.fake.replies.push(schemaRejected)
  expect(await f.worker.runOnce()).toBe(1)

  retry(f, first.id)
  f.fake.replies.push(
    anthropicRejection(
      400,
      'messages.0.content.0.document: The PDF specified was not valid.',
    ),
    message(letters.mahnung.expected),
  )
  await f.worker.analyzeDocument(first.id)
  expect(f.getDocument(first.id)?.analysisErrorCode).toBe('bad_request')
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('complete')
})
