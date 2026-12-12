import { eq } from 'drizzle-orm'
import { expect, it, onTestFinished } from 'vitest'
import { createAnalysisWorker, createExtractor } from '../src/analysis/index.js'
import { Secret } from '../src/config.js'
import { analysisRuns, documents } from '../src/db/schema.js'
import { readDocumentPdf } from '../src/analysis/read-pdf.js'
import { releaseForAnalysis } from '../src/analysis/release.js'
import { retryDocument } from '../src/documents/queries.js'
import { reprocessDocument } from '../src/ingestion/processor.js'
import { analysisFixture, dummyKey } from './analysis-fixture.js'
import {
  apiError,
  fakeAnthropic,
  message,
  networkError,
} from './fake-anthropic.js'
import { openAiResponse } from './fake-openai.js'
import { letters } from './letters/letters.js'

const billingError = apiError(402, 'billing_error')

function rejectedFormat() {
  return Response.json(
    {
      type: 'error',
      error: {
        type: 'invalid_request_error',
        message:
          'output_config.format.schema: Too many parameters with union types (22). The maximum is 16.',
      },
    },
    { status: 400 },
  )
}

function seedBacklog(f: ReturnType<typeof analysisFixture>) {
  const first = f.seed(letters.rechnung, {
    receivedAt: '2026-11-21T08:00:00.000Z',
  })
  const waiting = f.seed(letters.info)
  return { first, waiting }
}

it('holds waiting letters until the billing retry succeeds', async () => {
  const f = analysisFixture()
  const { first, waiting } = seedBacklog(f)
  f.fake.replies.push(billingError)

  expect(await f.worker.runOnce()).toBe(1)
  expect(f.getDocument(first.id)).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'billing',
    analysisNextAttemptAt: '2026-11-21T10:01:00.000Z',
  })
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('pending')

  f.setTime('2026-11-21T10:00:30.000Z')
  expect(await f.worker.runOnce()).toBe(0)
  expect(f.fake.calls).toHaveLength(1)

  f.setTime('2026-11-21T10:01:00.000Z')
  f.fake.replies.push(
    message(letters.rechnung.expected),
    message(letters.info.expected),
  )
  expect(await f.worker.runOnce()).toBe(2)
  expect(f.getDocument(first.id)?.analysisStatus).toBe('complete')
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('complete')
  expect(f.fake.calls).toHaveLength(3)
})

it('keeps the billing hold and backs off for five minutes when the retry fails', async () => {
  const f = analysisFixture()
  const { first, waiting } = seedBacklog(f)
  f.fake.replies.push(billingError, billingError)
  expect(await f.worker.runOnce()).toBe(1)

  f.setTime('2026-11-21T10:01:00.000Z')
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.getDocument(first.id)).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'billing',
    analysisAttempts: 2,
    analysisNextAttemptAt: '2026-11-21T10:06:00.000Z',
  })
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('pending')
  expect(f.fake.calls).toHaveLength(2)
})

it.each([
  { reason: 'request_format', reply: rejectedFormat },
  { reason: 'billing', reply: billingError },
])(
  'keeps the $reason hold after a worker restart',
  async ({ reason, reply }) => {
    const f = analysisFixture()
    const { first, waiting } = seedBacklog(f)
    f.fake.replies.push(reply)
    expect(await f.worker.runOnce()).toBe(1)
    expect(f.getDocument(first.id)?.analysisErrorCode).toBe(reason)
    await f.worker.stop()

    const extractor = createExtractor('anthropic', {
      apiKey: new Secret(dummyKey),
      model: 'claude-opus-5-5',
      fetch: f.fake.fetch,
    })
    const restarted = createAnalysisWorker({
      db: f.db,
      config: f.config,
      getExtractor: () => extractor,
      logger: { info: () => undefined },
      now: () => new Date('2026-11-21T10:00:30.000Z'),
    })
    onTestFinished(() => restarted.stop())

    expect(await restarted.runOnce()).toBe(0)
    expect(f.fake.calls).toHaveLength(1)
    expect(f.getDocument(waiting.id)?.analysisStatus).toBe('pending')
  },
)

it('sends waiting letters to OpenAI when switching away from a billing hold', async () => {
  const anthropic = fakeAnthropic(billingError)
  const openAi = fakeAnthropic(openAiResponse(letters.info.expected))
  let extractor = createExtractor('anthropic', {
    apiKey: new Secret(dummyKey),
    model: 'claude-opus-5-5',
    fetch: anthropic.fetch,
  })
  const f = analysisFixture({ getExtractor: () => extractor })
  const { waiting } = seedBacklog(f)
  expect(await f.worker.runOnce()).toBe(1)

  extractor = createExtractor('openai', {
    apiKey: new Secret(dummyKey),
    model: 'gpt-6.2-sol',
    fetch: openAi.fetch,
  })
  f.setTime('2026-11-21T10:00:30.000Z')
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('complete')
  expect(anthropic.calls).toHaveLength(1)
  expect(openAi.calls).toHaveLength(1)
  expect(openAi.calls[0]?.url).toBe('https://api.openai.com/v1/responses')
})

it('keeps the billing hold when only the model changes', async () => {
  const fake = fakeAnthropic(billingError)
  const extractorFor = (model: string) =>
    createExtractor('anthropic', {
      apiKey: new Secret(dummyKey),
      model,
      fetch: fake.fetch,
    })
  let extractor = extractorFor('claude-opus-5-5')
  const f = analysisFixture({ getExtractor: () => extractor })
  const { waiting } = seedBacklog(f)
  expect(await f.worker.runOnce()).toBe(1)

  extractor = extractorFor('claude-sonnet-5-5')
  f.setTime('2026-11-21T10:00:30.000Z')
  expect(await f.worker.runOnce()).toBe(0)
  expect(fake.calls).toHaveLength(1)
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('pending')
})

it('lifts the billing hold when the letter that caused it becomes private', async () => {
  const f = analysisFixture()
  const { first, waiting } = seedBacklog(f)
  f.fake.replies.push(billingError, message(letters.info.expected))
  expect(await f.worker.runOnce()).toBe(1)

  f.db
    .update(documents)
    .set({ source: 'privat', analysisStatus: 'skipped' })
    .where(eq(documents.id, first.id))
    .run()

  f.setTime('2026-11-21T10:00:30.000Z')
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('complete')
  expect(f.fake.calls).toHaveLength(2)
})

it('holds the queue when a billing failure cannot be stored and records one run later', async () => {
  const f = analysisFixture()
  const { first, waiting } = seedBacklog(f)
  f.fake.replies.push(() => {
    f.sqlite.exec(
      "CREATE TRIGGER block_runs BEFORE INSERT ON analysis_run BEGIN SELECT RAISE(ABORT, 'busy'); END",
    )
    return billingError()
  })

  expect(await f.worker.runOnce()).toBe(1)
  expect(f.fake.calls).toHaveLength(1)
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('pending')

  await f.worker.analyzeDocument(waiting.id)
  expect(f.fake.calls).toHaveLength(1)
  f.sqlite.exec('DROP TRIGGER block_runs')

  f.setTime('2026-11-21T10:00:30.000Z')
  expect(await f.worker.runOnce()).toBe(0)
  expect(f.fake.calls).toHaveLength(1)
  expect(f.getDocument(first.id)).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'billing',
  })
  expect(
    f.db
      .select()
      .from(analysisRuns)
      .where(eq(analysisRuns.documentId, first.id))
      .all(),
  ).toMatchObject([
    {
      outcome: 'error',
      errorCode: 'billing',
      provider: 'anthropic',
      model: 'claude-opus-5-5',
    },
  ])
})

it('keeps a clicked letter waiting until the billing hold ends', async () => {
  const f = analysisFixture()
  const { first, waiting } = seedBacklog(f)
  f.fake.replies.push(billingError)
  expect(await f.worker.runOnce()).toBe(1)

  const next = f.seed(letters.mahnung, {
    receivedAt: '2026-11-21T08:30:00.000Z',
  })
  f.setTime('2026-11-21T10:00:30.000Z')
  releaseForAnalysis(
    f.db,
    [{ id: waiting.id, revision: f.shown(waiting.id) }],
    f.now(),
  )
  f.worker.resume(waiting.id)
  expect(await f.worker.runOnce()).toBe(0)
  expect(f.fake.calls).toHaveLength(1)
  expect(f.getDocument(waiting.id)).toMatchObject({
    analysisStatus: 'pending',
    analysisReleasedAt: '2026-11-21T10:00:30.000Z',
  })
  expect(f.getDocument(next.id)?.analysisStatus).toBe('pending')

  f.setTime('2026-11-21T10:01:00.000Z')
  f.fake.replies.push(
    message(letters.rechnung.expected),
    message(letters.mahnung.expected),
    message(letters.info.expected),
  )
  expect(await f.worker.runOnce()).toBe(3)
  expect(f.getDocument(first.id)?.analysisStatus).toBe('complete')
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('complete')
  expect(f.getDocument(next.id)?.analysisStatus).toBe('complete')
  expect(f.fake.calls).toHaveLength(4)
})

it('automatically retries another due billing failure during the billing hold', async () => {
  const f = analysisFixture()
  const { first, waiting } = seedBacklog(f)
  const retrying = f.seed(letters.info, {
    analysisStatus: 'error',
    analysisErrorCode: 'billing',
    analysisAttempts: 1,
    analysisNextAttemptAt: '2026-11-21T10:00:30.000Z',
  })
  f.fake.replies.push(billingError, billingError)
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.getDocument(first.id)).toMatchObject({
    analysisErrorCode: 'billing',
    analysisNextAttemptAt: '2026-11-21T10:01:00.000Z',
  })

  f.setTime('2026-11-21T10:00:30.000Z')
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.fake.calls).toHaveLength(2)
  expect(f.getDocument(retrying.id)).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'billing',
    analysisAttempts: 2,
    analysisNextAttemptAt: '2026-11-21T10:05:30.000Z',
  })
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('pending')
})

it('applies the hold again when the model changes back while the PDF is read', async () => {
  const fake = fakeAnthropic(rejectedFormat)
  const extractorFor = (model: string) =>
    createExtractor('anthropic', {
      apiKey: new Secret(dummyKey),
      model,
      fetch: fake.fetch,
    })
  let extractor = extractorFor('claude-opus-5-5')
  const f = analysisFixture({
    getExtractor: () => extractor,
    readPdf: async (config, document) => {
      // Back to the model that rejected the request format, mid-read.
      extractor = extractorFor('claude-opus-5-5')
      return readDocumentPdf(config, document)
    },
  })
  const { waiting } = seedBacklog(f)
  expect(await f.worker.runOnce()).toBe(1)
  expect(fake.calls).toHaveLength(1)

  extractor = extractorFor('claude-sonnet-5-5')
  expect(await f.worker.runOnce()).toBe(0)
  expect(fake.calls).toHaveLength(1)
  expect(f.getDocument(waiting.id)).toMatchObject({
    analysisStatus: 'pending',
    analysisAttempts: 0,
  })
})

it('does not send the rejected letter by itself after a new text recognition, only after a click', async () => {
  const fake = fakeAnthropic(rejectedFormat)
  const extractor = createExtractor('anthropic', {
    apiKey: new Secret(dummyKey),
    model: 'claude-opus-5-5',
    fetch: fake.fetch,
  })
  const f = analysisFixture({ getExtractor: () => extractor })
  const { first, waiting } = seedBacklog(f)
  expect(await f.worker.runOnce()).toBe(1)

  // Text recognition ran again: the letter waits for its analysis anew.
  f.db
    .update(documents)
    .set({ analysisStatus: 'pending', analysisErrorCode: null })
    .where(eq(documents.id, first.id))
    .run()
  expect(await f.worker.runOnce()).toBe(0)
  expect(fake.calls).toHaveLength(1)

  fake.replies.push(
    message(letters.rechnung.expected),
    message(letters.info.expected),
  )
  // The click, as "Analysieren" at the letter does it.
  expect(
    releaseForAnalysis(
      f.db,
      [{ id: first.id, revision: f.shown(first.id) }],
      f.now(),
    ),
  ).toEqual([first.id])
  f.worker.resume(first.id)
  expect(await f.worker.runOnce()).toBe(2)
  expect(f.getDocument(first.id)?.analysisStatus).toBe('complete')
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('complete')
})

it('tries the letter of a billing hold again by itself after a new text recognition', async () => {
  const fake = fakeAnthropic(billingError)
  const extractor = createExtractor('anthropic', {
    apiKey: new Secret(dummyKey),
    model: 'claude-opus-5-5',
    fetch: fake.fetch,
  })
  const f = analysisFixture({ getExtractor: () => extractor })
  const { first, waiting } = seedBacklog(f)
  expect(await f.worker.runOnce()).toBe(1)

  f.db
    .update(documents)
    .set({ analysisStatus: 'pending', analysisErrorCode: null })
    .where(eq(documents.id, first.id))
    .run()
  fake.replies.push(
    message(letters.rechnung.expected),
    message(letters.info.expected),
  )
  f.setTime('2026-11-21T10:00:30.000Z')
  expect(await f.worker.runOnce()).toBe(2)
  expect(f.getDocument(first.id)?.analysisStatus).toBe('complete')
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('complete')
})

it('sends only the letter that caused the hold after a model change that is rejected as well', async () => {
  const fake = fakeAnthropic(rejectedFormat)
  const extractorFor = (model: string) =>
    createExtractor('anthropic', {
      apiKey: new Secret(dummyKey),
      model,
      fetch: fake.fetch,
    })
  let extractor = extractorFor('claude-opus-5-5')
  const f = analysisFixture({ getExtractor: () => extractor })
  const { first, waiting } = seedBacklog(f)
  expect(await f.worker.runOnce()).toBe(1)
  extractor = extractorFor('claude-haiku-5')
  fake.replies.push(rejectedFormat)
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.getDocument(waiting.id)?.analysisErrorCode).toBe('request_format')

  // A new model: both rejected letters are due again (as after saving it).
  extractor = extractorFor('claude-sonnet-5-5')
  f.db
    .update(documents)
    .set({ analysisNextAttemptAt: '2026-11-21T10:00:00.000Z' })
    .run()
  fake.replies.push(rejectedFormat, rejectedFormat)
  expect(await f.worker.runOnce()).toBe(1)
  expect(fake.calls).toHaveLength(3)
  expect(f.getDocument(first.id)?.analysisErrorCode).toBe('request_format')
  expect(f.getDocument(waiting.id)).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'request_format',
    analysisNextAttemptAt: '2026-11-21T10:00:00.000Z',
  })
})

it('tries the letter of a format hold again after its click hit a rate limit', async () => {
  const fake = fakeAnthropic(rejectedFormat)
  const extractor = createExtractor('anthropic', {
    apiKey: new Secret(dummyKey),
    model: 'claude-opus-5-5',
    fetch: fake.fetch,
  })
  const f = analysisFixture({ getExtractor: () => extractor })
  const { first, waiting } = seedBacklog(f)
  expect(await f.worker.runOnce()).toBe(1)

  // "Erneut versuchen" (which releases the letter, as retryDocument does):
  // the provider rejects the request on its rate limit.
  f.db
    .update(documents)
    .set({
      analysisStatus: 'pending',
      analysisErrorCode: null,
      analysisAttempts: 0,
      analysisReleasedAt: f.now().toISOString(),
    })
    .where(eq(documents.id, first.id))
    .run()
  f.worker.resume(first.id)
  fake.replies.push(apiError(429, 'rate_limit_error'))
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.getDocument(first.id)).toMatchObject({
    analysisErrorCode: 'rate_limit',
    analysisNextAttemptAt: '2026-11-21T10:01:00.000Z',
  })

  f.setTime('2026-11-21T10:01:00.000Z')
  fake.replies.push(
    message(letters.rechnung.expected),
    message(letters.info.expected),
  )
  expect(await f.worker.runOnce()).toBe(2)
  expect(f.getDocument(first.id)?.analysisStatus).toBe('complete')
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('complete')
})

it('keeps the format hold after the retry loses its reply, until the model accepts a letter', async () => {
  const f = analysisFixture()
  const { first, waiting } = seedBacklog(f)
  f.fake.replies.push(rejectedFormat)
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.getDocument(first.id)?.analysisErrorCode).toBe('request_format')

  const retryFirst = () => {
    expect(
      retryDocument(f, first.id, f.shown(first.id), {
        analysisConfigured: true,
        now: f.now(),
      }),
    ).toBe('queued')
    f.worker.resume(first.id)
  }
  retryFirst()
  f.fake.replies.push(networkError)
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.getDocument(first.id)).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'receipt_unknown',
    analysisNextAttemptAt: null,
  })

  f.setTime('2026-11-21T10:10:00.000Z')
  expect(await f.worker.runOnce()).toBe(0)
  expect(f.fake.calls).toHaveLength(2)
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('pending')

  retryFirst()
  f.fake.replies.push(
    message(letters.rechnung.expected),
    message(letters.info.expected),
  )
  expect(await f.worker.runOnce()).toBe(2)
  expect(f.fake.calls).toHaveLength(4)
  expect(f.getDocument(first.id)?.analysisStatus).toBe('complete')
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('complete')
})

it('lets a letter accepted meanwhile outrank a balance failure stored only later', async () => {
  const f = analysisFixture()
  const first = f.seed(letters.rechnung, {
    receivedAt: '2026-11-21T07:00:00.000Z',
  })
  const accepted = f.seed(letters.mahnung, {
    receivedAt: '2026-11-21T08:00:00.000Z',
  })
  const waiting = f.seed(letters.info)
  f.sqlite.exec(
    "CREATE TRIGGER block_runs BEFORE INSERT ON analysis_run BEGIN SELECT RAISE(ABORT, 'belegt'); END",
  )
  f.fake.replies.push(billingError)
  expect(await f.worker.runOnce()).toBe(1)

  // Another worker can accept a letter before the first worker saves its
  // balance failure. Save the two answers in reverse order.
  const otherWorker = createAnalysisWorker({
    db: f.db,
    config: f.config,
    getExtractor: () => f.extractor,
    logger: { info: () => undefined },
    now: f.now,
  })
  onTestFinished(() => otherWorker.stop())
  f.setTime('2026-11-21T10:00:10.000Z')
  expect(await f.worker.runOnce()).toBe(0)
  f.fake.replies.push(() => {
    f.sqlite.exec('DROP TRIGGER block_runs')
    return message(letters.mahnung.expected)()
  })
  await otherWorker.analyzeDocument(accepted.id)
  expect(f.getDocument(accepted.id)?.analysisStatus).toBe('complete')
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('pending')

  f.setTime('2026-11-21T10:00:20.000Z')
  const arrived = f.seed(letters.info)
  f.fake.replies.push(
    message(letters.info.expected),
    message(letters.info.expected),
  )
  expect(await f.worker.runOnce()).toBe(2)
  expect(f.getDocument(first.id)?.analysisErrorCode).toBe('billing')
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('complete')
  expect(f.getDocument(arrived.id)?.analysisStatus).toBe('complete')
  expect(f.fake.calls).toHaveLength(4)
  expect(
    f.db.select().from(analysisRuns).orderBy(analysisRuns.id).all().slice(0, 2),
  ).toMatchObject([
    {
      documentId: 2,
      outcome: 'complete',
      finishedAt: '2026-11-21T10:00:10.000Z',
    },
    {
      documentId: 1,
      errorCode: 'billing',
      finishedAt: '2026-11-21T10:00:00.000Z',
    },
  ])
})

function switchable(fake: ReturnType<typeof fakeAnthropic>) {
  let model = 'claude-opus-5-5'
  const extractorFor = () => ({
    ...createExtractor('anthropic', {
      apiKey: new Secret(dummyKey),
      model,
      fetch: fake.fetch,
    }),
    fingerprint: model,
  })
  return {
    getExtractor: extractorFor,
    setModel: (next: string) => {
      model = next
    },
  }
}

it('keeps a rejected letter back when the model changes and changes back before it goes out', async () => {
  const fake = fakeAnthropic(rejectedFormat)
  const settings = switchable(fake)
  const f = analysisFixture({ getExtractor: settings.getExtractor })
  const { first, waiting } = seedBacklog(f)
  expect(await f.worker.runOnce()).toBe(1)

  // Another model makes the letter due at once; back to the old one before
  // the next pass.
  settings.setModel('claude-sonnet-5-5')
  f.db
    .update(documents)
    .set({ analysisNextAttemptAt: '2026-11-21T10:00:00.000Z' })
    .where(eq(documents.id, first.id))
    .run()
  settings.setModel('claude-opus-5-5')
  expect(await f.worker.runOnce()).toBe(0)
  expect(fake.calls).toHaveLength(1)
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('pending')
})

it('keeps the hold when text recognition starts again during the rejected request', async () => {
  const f = analysisFixture()
  const { first, waiting } = seedBacklog(f)
  f.fake.replies.push(() => {
    reprocessDocument(f.db, first.id)
    return rejectedFormat()
  })
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.fake.calls).toHaveLength(1)
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('pending')
  expect(
    f.db
      .select()
      .from(analysisRuns)
      .where(eq(analysisRuns.documentId, first.id))
      .all(),
  ).toMatchObject([
    {
      outcome: 'discarded',
      errorCode: 'request_format',
      provider: 'anthropic',
      model: 'claude-opus-5-5',
    },
  ])
})

it('keeps the balance hold of one provider when another provider analysed letters meanwhile', async () => {
  const fake = fakeAnthropic(billingError)
  const anthropic = createExtractor('anthropic', {
    apiKey: new Secret(dummyKey),
    model: 'claude-opus-5-5',
    fetch: fake.fetch,
  })
  const openAi = fakeAnthropic(openAiResponse(letters.info.expected))
  const openAiExtractor = createExtractor('openai', {
    apiKey: new Secret(dummyKey),
    model: 'gpt-6.2-sol',
    fetch: openAi.fetch,
  })
  let extractor = anthropic
  const f = analysisFixture({ getExtractor: () => extractor })
  const { waiting } = seedBacklog(f)
  expect(await f.worker.runOnce()).toBe(1)

  extractor = openAiExtractor
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('complete')

  // Back to Anthropic, whose balance is still used up: a new letter waits.
  extractor = anthropic
  f.setTime('2026-11-21T10:00:30.000Z')
  const arrived = f.seed(letters.mahnung)
  expect(await f.worker.runOnce()).toBe(0)
  expect(fake.calls).toHaveLength(1)
  expect(f.getDocument(arrived.id)?.analysisStatus).toBe('pending')
})

it('keeps a balance hold from memory although the model changed during the request', async () => {
  const fake = fakeAnthropic()
  const settings = switchable(fake)
  const f = analysisFixture({ getExtractor: settings.getExtractor })
  const { waiting } = seedBacklog(f)
  fake.replies.push(() => {
    // The model changes and the database is busy while the request runs.
    settings.setModel('claude-sonnet-5-5')
    f.sqlite.exec(
      "CREATE TRIGGER block_runs BEFORE INSERT ON analysis_run BEGIN SELECT RAISE(ABORT, 'belegt'); END",
    )
    return billingError()
  })
  expect(await f.worker.runOnce()).toBe(1)

  // Its attempt is still unrecorded (the letter stays "running"); the
  // waiting letter must not go to the same provider meanwhile.
  f.setTime('2026-11-21T10:00:10.000Z')
  expect(await f.worker.runOnce()).toBe(0)
  expect(fake.calls).toHaveLength(1)
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('pending')
  f.sqlite.exec('DROP TRIGGER block_runs')
})

it('lifts a balance hold once its letter failed for good on PostFuchs’ side', async () => {
  const f = analysisFixture()
  const { first, waiting } = seedBacklog(f)
  f.fake.replies.push(billingError)
  expect(await f.worker.runOnce()).toBe(1)

  // Its next try was refused before sending (e.g. its archive path).
  f.db
    .update(documents)
    .set({
      analysisErrorCode: 'file_path_rejected',
      analysisNextAttemptAt: null,
    })
    .where(eq(documents.id, first.id))
    .run()
  f.fake.replies.push(message(letters.info.expected))
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('complete')
})

it('stores the dated model from a response that failed after OpenAI accepted the request', async () => {
  const f = analysisFixture({ provider: 'openai' })
  const doc = f.seed(letters.rechnung)
  f.fake.replies.push(
    openAiResponse(null, { status: 'failed', model: 'gpt-6.2-sol-2026-10-01' }),
  )
  expect(await f.worker.runOnce()).toBe(1)
  expect(
    f.db
      .select()
      .from(analysisRuns)
      .where(eq(analysisRuns.documentId, doc.id))
      .all(),
  ).toMatchObject([
    {
      outcome: 'error',
      errorCode: 'bad_request',
      model: 'gpt-6.2-sol-2026-10-01',
    },
  ])
})

it('keeps a rejected format stored later although text recognition started again meanwhile', async () => {
  const f = analysisFixture()
  const { first, waiting } = seedBacklog(f)
  f.sqlite.exec(
    "CREATE TRIGGER block_runs BEFORE INSERT ON analysis_run BEGIN SELECT RAISE(ABORT, 'belegt'); END",
  )
  f.fake.replies.push(rejectedFormat)
  expect(await f.worker.runOnce()).toBe(1)

  // Before the attempt can be stored, its text recognition starts again.
  f.db
    .update(documents)
    .set({ ocrStatus: 'pending', analysisStatus: 'pending' })
    .where(eq(documents.id, first.id))
    .run()
  f.sqlite.exec('DROP TRIGGER block_runs')
  f.setTime('2026-11-21T10:00:10.000Z')
  expect(await f.worker.runOnce()).toBe(0)
  expect(f.fake.calls).toHaveLength(1)
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('pending')
  expect(
    f.db
      .select()
      .from(analysisRuns)
      .where(eq(analysisRuns.documentId, first.id))
      .all(),
  ).toMatchObject([
    {
      outcome: 'discarded',
      errorCode: 'request_format',
      provider: 'anthropic',
      model: 'claude-opus-5-5',
    },
  ])
})

it('keeps the format hold of a model when another model of the provider analysed letters meanwhile', async () => {
  const fake = fakeAnthropic(rejectedFormat)
  const settings = switchable(fake)
  const f = analysisFixture({ getExtractor: settings.getExtractor })
  const { waiting } = seedBacklog(f)
  expect(await f.worker.runOnce()).toBe(1)

  settings.setModel('claude-sonnet-5-5')
  fake.replies.push(
    message(letters.info.expected, { model: 'claude-sonnet-5-5' }),
  )
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('complete')

  // Back to the model that rejected the format: a new letter waits.
  settings.setModel('claude-opus-5-5')
  const arrived = f.seed(letters.mahnung)
  expect(await f.worker.runOnce()).toBe(0)
  expect(fake.calls).toHaveLength(2)
  expect(f.getDocument(arrived.id)?.analysisStatus).toBe('pending')
})

it('lifts the format hold for a legacy answer from the same model under a dated name', async () => {
  const fake = fakeAnthropic(rejectedFormat)
  const settings = switchable(fake)
  const f = analysisFixture({ getExtractor: settings.getExtractor })
  const { first, waiting } = seedBacklog(f)
  expect(await f.worker.runOnce()).toBe(1)
  const rejected = {
    analysisStatus: 'error',
    analysisErrorCode: 'request_format',
    analysisNextAttemptAt: null,
  }
  expect(f.getDocument(first.id)).toMatchObject(rejected)
  expect(await f.worker.runOnce()).toBe(0)
  expect(fake.calls).toHaveLength(1)
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('pending')

  // An answer to another letter arrived after the rejection. Legacy runs
  // stored only the response model, so its dated name decides which hold ends.
  const answered = f.seed(letters.mahnung, { analysisStatus: 'complete' })
  f.db
    .insert(analysisRuns)
    .values({
      documentId: answered.id,
      startedAt: '2026-11-21T09:59:59.000Z',
      finishedAt: '2026-11-21T10:00:01.000Z',
      outcome: 'complete',
      provider: 'anthropic',
      model: 'claude-opus-5-5-20261101',
      requestedModel: null,
    })
    .run()

  f.setTime('2026-11-21T10:00:02.000Z')
  fake.replies.push(message(letters.info.expected))
  expect(await f.worker.runOnce()).toBe(1)
  expect(fake.calls).toHaveLength(2)
  expect(f.getDocument(first.id)).toMatchObject(rejected)
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('complete')
})

it('sends waiting letters after switching to a model with a shorter matching name', async () => {
  const fake = fakeAnthropic(rejectedFormat)
  const extractorFor = (model: string) =>
    createExtractor('anthropic', {
      apiKey: new Secret(dummyKey),
      model,
      fetch: fake.fetch,
    })
  let extractor = extractorFor('claude-opus-5-5')
  const f = analysisFixture({ getExtractor: () => extractor })
  const { first, waiting } = seedBacklog(f)

  expect(await f.worker.runOnce()).toBe(1)
  expect(f.getDocument(first.id)?.analysisErrorCode).toBe('request_format')
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('pending')

  extractor = extractorFor('claude-opus-5')
  fake.replies.push(message(letters.info.expected))
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('complete')
  expect(fake.calls).toHaveLength(2)
})

it('lifts the format hold for the requested model when a differently named fallback provides unusable output', async () => {
  const fake = fakeAnthropic(rejectedFormat)
  const settings = switchable(fake)
  const f = analysisFixture({ getExtractor: settings.getExtractor })
  const { first, waiting } = seedBacklog(f)
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.getDocument(first.id)?.analysisErrorCode).toBe('request_format')

  f.setTime('2026-11-21T10:01:00.000Z')
  expect(
    retryDocument(f, first.id, f.shown(first.id), {
      analysisConfigured: true,
      now: f.now(),
    }),
  ).toBe('queued')
  f.worker.resume(first.id)
  fake.replies.push(
    message(null, {
      model: 'claude-sonnet-5-5-20261101',
      content: [{ type: 'text', text: 'Keine Auswertung' }],
    }),
  )
  await f.worker.analyzeDocument(first.id)
  expect(f.getDocument(first.id)).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'invalid_output',
  })
  fake.replies.push(message(letters.info.expected))
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('complete')
  expect(fake.calls).toHaveLength(3)
  expect(f.db.select().from(analysisRuns).all().slice(0, 2)).toMatchObject([
    { model: 'claude-opus-5-5', requestedModel: 'claude-opus-5-5' },
    {
      errorCode: 'invalid_output',
      requestedModel: 'claude-opus-5-5',
      model: 'claude-sonnet-5-5-20261101',
      inputTokens: 842,
      outputTokens: 209,
    },
  ])
})
