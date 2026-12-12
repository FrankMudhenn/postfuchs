import { eq } from 'drizzle-orm'
import { expect, it, onTestFinished, vi } from 'vitest'
import {
  createAnalysisWorker,
  createExtractor,
  defaultModels,
} from '../src/analysis/index.js'
import { buildApp } from '../src/app.js'
import { Secret } from '../src/config.js'
import { analysisRuns, documents } from '../src/db/schema.js'
import { retryDocument } from '../src/documents/queries.js'
import { reprocessDocument } from '../src/ingestion/processor.js'
import { analysisFixture, dummyKey } from './analysis-fixture.js'
import { apiClient, shownAiSettings } from './api-client.js'
import {
  apiError,
  fakeAnthropic,
  message,
  networkError,
  refusedConnection,
} from './fake-anthropic.js'
import { openAiResponse } from './fake-openai.js'
import { letters } from './letters/letters.js'

const overloaded = apiError(529, 'overloaded_error')
const success = message(letters.info.expected)

function restartWorker(f: ReturnType<typeof analysisFixture>) {
  const worker = createAnalysisWorker({
    db: f.db,
    config: f.config,
    getExtractor: () => f.extractor,
    logger: { info: () => undefined },
    now: f.now,
  })
  onTestFinished(() => worker.stop())
  return worker
}

async function start() {
  const f = analysisFixture()
  const app = buildApp(
    { ...f.config, anthropicApiKey: new Secret(dummyKey) },
    { enabled: false },
    { now: f.now, analysis: { fetch: f.fake.fetch, start: false } },
  )
  onTestFinished(() => app.close())
  const client = apiClient(app)
  await client.signUp('testkonto', 'synthetic-analysis-outage-password-1')
  const clickAnalysis = (id: number) =>
    client.send('POST', `/api/documents/${id}/analyze`, {
      revision: f.shown(id),
    })
  return { ...f, app, send: client.send, clickAnalysis }
}

it.each([
  ['unreachable', refusedConnection],
  ['overloaded', overloaded],
] as const)(
  'automatically retries an %s letter after one minute',
  async (code, reply) => {
    const f = analysisFixture()
    const letter = f.seed(letters.info)
    f.fake.replies.push(reply, success)

    expect(await f.worker.runOnce()).toBe(1)
    expect(f.getDocument(letter.id)).toMatchObject({
      analysisStatus: 'error',
      analysisErrorCode: code,
      analysisNextAttemptAt: '2026-11-21T10:01:00.000Z',
    })

    f.setTime('2026-11-21T10:00:59.999Z')
    expect(await f.worker.runOnce()).toBe(0)
    expect(f.fake.calls).toHaveLength(1)
    f.setTime('2026-11-21T10:01:00.000Z')
    expect(await f.worker.runOnce()).toBe(1)
    expect(f.fake.calls).toHaveLength(2)
    expect(f.getDocument(letter.id)).toMatchObject({
      analysisStatus: 'complete',
      analysisErrorCode: null,
      analysisNextAttemptAt: null,
    })
  },
)

it('keeps a manual release after a refused connection and retries with automatic analysis off', async () => {
  const f = await start()
  const letter = f.seed(letters.info)
  const settings = await f.send('PATCH', '/api/settings/ai/analysis', {
    automatic: false,
    delayMinutes: 0,
  })
  expect(settings.statusCode).toBe(200)
  f.fake.replies.push(refusedConnection, success)

  expect(await f.worker.runOnce()).toBe(0)
  expect((await f.clickAnalysis(letter.id)).statusCode).toBe(200)
  expect(f.getDocument(letter.id)?.analysisReleasedAt).toBe(
    '2026-11-21T10:00:00.000Z',
  )
  expect(await f.worker.runOnce()).toBe(1)
  expect.soft(f.getDocument(letter.id)).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'unreachable',
    analysisReleasedAt: '2026-11-21T10:00:00.000Z',
    analysisNextAttemptAt: '2026-11-21T10:01:00.000Z',
  })

  f.setTime('2026-11-21T10:01:00.000Z')
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.fake.calls).toHaveLength(2)
  expect(f.getDocument(letter.id)?.analysisStatus).toBe('complete')
})

it('clears a manual release after unclear delivery', async () => {
  const f = await start()
  const letter = f.seed(letters.info)
  expect(
    (
      await f.send('PATCH', '/api/settings/ai/analysis', {
        automatic: false,
        delayMinutes: 0,
      })
    ).statusCode,
  ).toBe(200)
  expect((await f.clickAnalysis(letter.id)).statusCode).toBe(200)
  expect(f.getDocument(letter.id)?.analysisReleasedAt).toBe(
    '2026-11-21T10:00:00.000Z',
  )
  f.fake.replies.push(networkError)

  expect(await f.worker.runOnce()).toBe(1)
  expect(f.getDocument(letter.id)).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'receipt_unknown',
    analysisReleasedAt: null,
    analysisNextAttemptAt: null,
  })
  f.setTime('2026-11-22T10:00:00.000Z')
  expect(await f.worker.runOnce()).toBe(0)
  expect(f.fake.calls).toHaveLength(1)
})

it('holds 19 of 20 letters after unclear delivery and completes all 20 after one retry click', async () => {
  const f = await start()
  const first = f.seed(letters.info)
  const waiting = Array.from({ length: 19 }, () => f.seed(letters.info))
  f.fake.replies.push(...Array.from({ length: 20 }, () => networkError))

  expect(await f.worker.runOnce()).toBe(1)
  for (const time of [
    '2026-11-21T10:01:00.000Z',
    '2026-11-21T10:06:00.000Z',
    '2026-11-21T10:36:00.000Z',
    '2026-11-21T12:36:00.000Z',
    '2026-11-22T12:36:00.000Z',
  ]) {
    f.setTime(time)
    expect(await f.worker.runOnce()).toBe(0)
  }
  expect(f.fake.calls).toHaveLength(1)
  expect(f.getDocument(first.id)).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'receipt_unknown',
    analysisNextAttemptAt: null,
  })
  for (const letter of waiting) {
    expect(f.getDocument(letter.id)).toMatchObject({
      analysisStatus: 'pending',
      analysisErrorCode: null,
    })
  }

  const retry = await f.send('POST', '/api/settings/ai/hold/retry', {
    run: 1,
    revision: f.shown(first.id),
  })
  expect(retry.statusCode).toBe(200)
  expect(f.getDocument(first.id)?.analysisStatus).toBe('pending')
  f.fake.replies.length = 0
  f.fake.replies.push(...Array.from({ length: 20 }, () => success))
  // The queued click must still count if the worker restarts before sending.
  await f.worker.stop()
  expect(await restartWorker(f).runOnce()).toBe(20)
  for (const letter of [first, ...waiting]) {
    expect(f.getDocument(letter.id)?.analysisStatus).toBe('complete')
  }
  expect(f.fake.calls).toHaveLength(21)
})

it('completes 20 letters without a click after three refused connections', async () => {
  const f = analysisFixture()
  const first = f.seed(letters.info)
  const waiting = Array.from({ length: 19 }, () => f.seed(letters.info))
  f.fake.replies.push(
    refusedConnection,
    refusedConnection,
    refusedConnection,
    ...Array.from({ length: 20 }, () => success),
  )

  for (const [time, retry] of [
    ['2026-11-21T10:00:00.000Z', '2026-11-21T10:01:00.000Z'],
    ['2026-11-21T10:01:00.000Z', '2026-11-21T10:06:00.000Z'],
    ['2026-11-21T10:06:00.000Z', '2026-11-21T10:36:00.000Z'],
  ] as const) {
    f.setTime(time)
    expect(await f.worker.runOnce()).toBe(1)
    expect(f.getDocument(first.id)).toMatchObject({
      analysisStatus: 'error',
      analysisErrorCode: 'unreachable',
      analysisNextAttemptAt: retry,
    })
    for (const letter of waiting) {
      expect(f.getDocument(letter.id)?.analysisStatus).toBe('pending')
    }
  }
  expect(f.fake.calls).toHaveLength(3)

  f.setTime('2026-11-21T10:36:00.000Z')
  expect(await f.worker.runOnce()).toBe(20)
  for (const letter of [first, ...waiting]) {
    expect(f.getDocument(letter.id)).toMatchObject({
      analysisStatus: 'complete',
      analysisErrorCode: null,
    })
  }
  expect(f.fake.calls).toHaveLength(23)
})

it.each([
  ['overloaded', overloaded],
  ['unreachable', refusedConnection],
] as const)(
  'keeps the hold when the clicked retry is %s',
  async (code, reply) => {
    const f = analysisFixture()
    const first = f.seed(letters.info)
    const waiting = f.seed(letters.info)
    f.fake.replies.push(networkError, reply, success, success)
    expect(await f.worker.runOnce()).toBe(1)
    expect(f.getDocument(first.id)?.analysisErrorCode).toBe('receipt_unknown')

    f.setTime('2026-11-21T10:10:00.000Z')
    expect(
      retryDocument(f, first.id, f.shown(first.id), {
        analysisConfigured: true,
        now: f.now(),
      }),
    ).toBe('queued')
    f.worker.resume(first.id)
    expect(await f.worker.runOnce()).toBe(1)
    expect(f.getDocument(first.id)).toMatchObject({
      analysisStatus: 'error',
      analysisErrorCode: code,
      analysisNextAttemptAt: '2026-11-21T10:11:00.000Z',
    })
    f.setTime('2026-11-21T10:10:59.999Z')
    expect(await f.worker.runOnce()).toBe(0)
    expect(f.getDocument(waiting.id)?.analysisStatus).toBe('pending')
    expect(f.fake.calls).toHaveLength(2)

    f.setTime('2026-11-21T10:11:00.000Z')
    expect(await f.worker.runOnce()).toBe(2)
    expect(f.getDocument(first.id)?.analysisStatus).toBe('complete')
    expect(f.getDocument(waiting.id)?.analysisStatus).toBe('complete')
    expect(f.fake.calls).toHaveLength(4)
  },
)

it.each([
  { outcome: 'complete', error: null, reply: success },
  {
    outcome: 'error',
    error: 'refusal',
    reply: message(null, { stopReason: 'refusal', content: [] }),
  },
])(
  'lifts the hold when the retried letter gets a provider answer ($outcome)',
  async ({ outcome, error, reply }) => {
    const f = analysisFixture()
    const first = f.seed(letters.info)
    const waiting = f.seed(letters.info)
    f.fake.replies.push(networkError, reply, success)

    expect(await f.worker.runOnce()).toBe(1)
    expect(f.getDocument(first.id)?.analysisErrorCode).toBe('receipt_unknown')
    expect(await f.worker.runOnce()).toBe(0)
    f.setTime('2026-11-21T10:00:30.000Z')
    expect(
      retryDocument(f, first.id, f.shown(first.id), {
        analysisConfigured: true,
        now: f.now(),
      }),
    ).toBe('queued')
    f.worker.resume(first.id)
    expect(await f.worker.runOnce()).toBe(2)
    expect(f.getDocument(first.id)).toMatchObject({
      analysisStatus: outcome,
      analysisErrorCode: error,
    })
    expect(f.getDocument(waiting.id)?.analysisStatus).toBe('complete')
    expect(
      f.db
        .select()
        .from(analysisRuns)
        .where(eq(analysisRuns.documentId, first.id))
        .orderBy(analysisRuns.id)
        .all(),
    ).toMatchObject([
      { outcome: 'error', errorCode: 'receipt_unknown' },
      { outcome, errorCode: error },
    ])
    expect(f.fake.calls).toHaveLength(3)
  },
)

it('keeps the unclear-delivery hold after a worker restart', async () => {
  const f = analysisFixture()
  const first = f.seed(letters.info)
  const waiting = f.seed(letters.info)
  f.fake.replies.push(networkError, success)
  expect(await f.worker.runOnce()).toBe(1)
  await f.worker.stop()

  f.setTime('2026-11-22T10:00:00.000Z')
  expect(await restartWorker(f).runOnce()).toBe(0)
  expect(f.getDocument(first.id)?.analysisErrorCode).toBe('receipt_unknown')
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('pending')
  expect(f.fake.calls).toHaveLength(1)
})

it('counts an interrupted transmission on restart and waits for a successful retry', async () => {
  const f = await start()
  const first = f.seed(letters.info)
  const waiting = f.seed(letters.info)
  let fallbackReached = false
  f.fake.replies.push(
    (init) =>
      new Promise<Response>((resolve, reject) => {
        const fallback = setTimeout(() => {
          fallbackReached = true
          resolve(success())
        }, 3_000)
        init?.signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(fallback)
            reject(new DOMException('Abgebrochen', 'AbortError'))
          },
          { once: true },
        )
      }),
  )

  const sending = f.worker.runOnce()
  try {
    await vi.waitFor(() => expect(f.fake.calls).toHaveLength(1))
    expect(f.getDocument(first.id)).toMatchObject({
      analysisDispatch: 'sending',
      analysisDispatchProvider: 'anthropic',
      analysisDispatchModel: 'claude-opus-5-5',
    })
  } finally {
    await f.worker.stop()
    await sending
  }
  expect(fallbackReached).toBe(false)
  expect(f.db.select().from(analysisRuns).all()).toEqual([])

  const restarted = f.app.analysisWorker
  restarted.start()
  expect(await restarted.runOnce()).toBe(0)
  expect(f.fake.calls).toHaveLength(1)
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('pending')
  expect(f.getDocument(first.id)).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'request_interrupted',
    analysisNextAttemptAt: null,
  })
  expect(f.db.select().from(analysisRuns).all()).toMatchObject([
    {
      documentId: 1,
      outcome: 'error',
      errorCode: 'request_interrupted',
      usagePartial: true,
      provider: 'anthropic',
      model: 'claude-opus-5-5',
      startedAt: '2026-11-21T10:00:00.000Z',
      inputTokens: null,
      outputTokens: null,
    },
  ])
  const settings = await f.send('GET', '/api/settings/ai')
  expect(settings.statusCode).toBe(200)
  expect(settings.json<unknown>()).toMatchObject({
    analysisHold: { reason: 'request_interrupted', run: 1, retrying: false },
  })

  const detail = await f.send('GET', `/api/documents/${first.id}`)
  expect(detail.statusCode).toBe(200)
  expect(detail.json<unknown>()).toMatchObject({
    analysisCost: { knownMicroUsd: 0, unknownRuns: 1, runs: 1, pricedRuns: 0 },
  })
  const costs = await f.send('GET', '/api/settings/ai/costs')
  expect(costs.statusCode).toBe(200)
  expect(costs.json<{ months: unknown }>().months).toEqual([
    {
      month: '2026-11',
      providers: [
        {
          provider: 'anthropic',
          cost: { knownMicroUsd: 0, unknownRuns: 1, runs: 1, pricedRuns: 0 },
        },
      ],
    },
  ])

  f.fake.replies.push(success, success)
  expect(
    (
      await f.send('POST', '/api/settings/ai/hold/retry', {
        run: 1,
        revision: f.shown(first.id),
      })
    ).statusCode,
  ).toBe(200)
  await restarted.runOnce()
  expect(f.fake.calls).toHaveLength(3)
  expect(f.getDocument(first.id)?.analysisStatus).toBe('complete')
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('complete')
  const cleared = await f.send('GET', '/api/settings/ai')
  expect(cleared.statusCode).toBe(200)
  expect(cleared.json<unknown>()).toMatchObject({ analysisHold: null })
})

it('lifts the unclear-delivery hold when a completed retry is discarded after text recognition restarts', async () => {
  const f = await start()
  const first = f.seed(letters.info)
  const waiting = f.seed(letters.info)
  const worker = f.app.analysisWorker
  f.fake.replies.push(networkError)
  expect(await worker.runOnce()).toBe(1)
  expect(f.getDocument(first.id)?.analysisErrorCode).toBe('receipt_unknown')
  expect(await worker.runOnce()).toBe(0)

  expect(
    (
      await f.send('POST', '/api/settings/ai/hold/retry', {
        run: 1,
        revision: f.shown(first.id),
      })
    ).statusCode,
  ).toBe(200)
  let answer!: (response: Response | PromiseLike<Response>) => void
  const response = new Promise<Response>((resolve) => {
    answer = resolve
  })
  f.fake.replies.push(() => response)
  const running = worker.analyzeDocument(first.id)
  try {
    await vi.waitFor(() => expect(f.fake.calls).toHaveLength(2))
    expect(reprocessDocument(f.db, first.id, f.now())).toBe('queued')
    const held = await f.send('GET', '/api/settings/ai')
    expect(held.statusCode).toBe(200)
    // Its request is still out (the answer is held above): a second click
    // must not send the letter again (#297).
    expect(held.json<unknown>()).toMatchObject({
      analysisHold: { reason: 'receipt_unknown', run: 1, retrying: true },
    })
    // A second click now releases nothing; only the letter's state
    // changes, like after any click (#293).
    const { updatedAt: beforeUpdatedAt, ...before } = f.getDocument(first.id)!
    expect(before.analysisRevision).toBe(2)
    const again = await f.send('POST', '/api/settings/ai/hold/retry', {
      run: 1,
      revision: f.shown(first.id),
    })
    expect(again.statusCode).toBe(200)
    const { updatedAt, ...after } = f.getDocument(first.id)!
    expect(after).toEqual({ ...before, analysisRevision: 3 })
    // SQLite's real UTC clock has one-second resolution, so equality is valid.
    expect(
      Date.parse(`${updatedAt.replace(' ', 'T')}Z`),
    ).toBeGreaterThanOrEqual(
      Date.parse(`${beforeUpdatedAt.replace(' ', 'T')}Z`),
    )
  } finally {
    answer(success())
    await running
  }

  expect(f.getDocument(first.id)).toMatchObject({
    ocrStatus: 'pending',
    analysisStatus: 'error',
    analysisErrorCode: 'request_interrupted',
    analyzedAt: null,
  })
  expect(
    f.db.select().from(analysisRuns).orderBy(analysisRuns.id).all(),
  ).toMatchObject([
    { documentId: 1, outcome: 'error', errorCode: 'receipt_unknown' },
    { documentId: 1, outcome: 'discarded', errorCode: null },
  ])
  const cleared = await f.send('GET', '/api/settings/ai')
  expect(cleared.statusCode).toBe(200)
  expect(cleared.json<unknown>()).toMatchObject({ analysisHold: null })

  f.fake.replies.push(success)
  expect(await worker.runOnce()).toBe(1)
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('complete')
  expect(f.fake.calls).toHaveLength(3)
})

// The text was read again while the letter was out: the letter shows a
// failed analysis, but its request is still out (#297).
it('refuses retrying or reanalyzing a letter at the letter while its request is still out', async () => {
  const f = await start()
  const first = f.seed(letters.info)
  const worker = f.app.analysisWorker
  f.fake.replies.push(networkError)
  expect(await worker.runOnce()).toBe(1)
  expect(
    (
      await f.send('POST', '/api/settings/ai/hold/retry', {
        run: 1,
        revision: f.shown(first.id),
      })
    ).statusCode,
  ).toBe(200)
  let answer!: (response: Response | PromiseLike<Response>) => void
  const response = new Promise<Response>((resolve) => {
    answer = resolve
  })
  f.fake.replies.push(() => response)
  const running = worker.analyzeDocument(first.id)
  try {
    await vi.waitFor(() => expect(f.fake.calls).toHaveLength(2))
    expect(reprocessDocument(f.db, first.id, f.now())).toBe('queued')
    f.db
      .update(documents)
      .set({ ocrStatus: 'complete' })
      .where(eq(documents.id, first.id))
      .run()
    const before = f.getDocument(first.id)
    expect(before).toMatchObject({
      ocrStatus: 'complete',
      analysisStatus: 'error',
      analysisErrorCode: 'request_interrupted',
    })
    const retry = await f.send('POST', `/api/documents/${first.id}/retry`, {
      revision: f.getDocument(first.id)!.analysisRevision,
    })
    expect(retry.statusCode).toBe(409)
    expect(retry.json<unknown>()).toEqual({
      code: 'letter-processing',
      message: 'Der Brief wird gerade verarbeitet. Bitte versuche es später.',
    })
    const reanalyze = await f.send(
      'POST',
      `/api/documents/${first.id}/reanalyze`,
      {
        settings: await shownAiSettings(f.send),
        revision: f.getDocument(first.id)!.analysisRevision,
      },
    )
    expect(reanalyze.statusCode).toBe(409)
    expect(reanalyze.json<unknown>()).toEqual({
      code: 'letter-analyzing',
      message: 'Der Brief wird gerade ausgewertet.',
    })
    expect(f.getDocument(first.id)).toEqual(before)

    // The restarted text recognition failed meanwhile: the retry would start
    // it again, which waits for the request, too.
    f.db
      .update(documents)
      .set({ ocrStatus: 'error' })
      .where(eq(documents.id, first.id))
      .run()
    const failedOcr = f.getDocument(first.id)
    const again = await f.send('POST', `/api/documents/${first.id}/retry`, {
      revision: f.getDocument(first.id)!.analysisRevision,
    })
    expect(again.statusCode).toBe(409)
    expect(again.json<unknown>()).toEqual({
      code: 'letter-processing',
      message: 'Der Brief wird gerade verarbeitet. Bitte versuche es später.',
    })
    expect(f.getDocument(first.id)).toEqual(failedOcr)
  } finally {
    answer(success())
    await running
  }
  expect(f.getDocument(first.id)).toMatchObject({
    ocrStatus: 'error',
    analysisStatus: 'error',
    analysisErrorCode: 'request_interrupted',
  })
  expect(f.fake.calls).toHaveLength(2)
})

it('keeps the unclear-delivery hold when the retried letter meets an overloaded provider', async () => {
  const f = await start()
  const first = f.seed(letters.info)
  const waiting = f.seed(letters.info)
  const worker = f.app.analysisWorker
  f.fake.replies.push(networkError, overloaded)
  expect(await worker.runOnce()).toBe(1)
  expect(f.getDocument(first.id)?.analysisErrorCode).toBe('receipt_unknown')

  expect(
    (
      await f.send('POST', '/api/settings/ai/hold/retry', {
        run: 1,
        revision: f.shown(first.id),
      })
    ).statusCode,
  ).toBe(200)
  expect(await worker.runOnce()).toBe(1)
  expect(
    f.db.select().from(analysisRuns).orderBy(analysisRuns.id).all(),
  ).toMatchObject([
    { documentId: 1, outcome: 'error', errorCode: 'receipt_unknown' },
    { documentId: 1, outcome: 'error', errorCode: 'overloaded' },
  ])
  const settings = await f.send('GET', '/api/settings/ai')
  expect(settings.statusCode).toBe(200)
  expect(settings.json<unknown>()).toMatchObject({
    analysisHold: { reason: 'receipt_unknown', run: 1, retrying: false },
  })
  expect(await worker.runOnce()).toBe(0)
  expect(f.fake.calls).toHaveLength(2)
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('pending')
})

it.each([
  {
    interruption: 'worker restart',
    hold: { reason: 'request_interrupted', run: 2, retrying: false },
  },
  {
    interruption: 'new text recognition',
    hold: { reason: 'receipt_unknown', run: 2, retrying: false },
  },
])(
  'keeps the unclear-delivery hold when a clicked retry is interrupted by $interruption',
  async ({ interruption, hold }) => {
    const f = await start()
    const first = f.seed(letters.info)
    const waiting = f.seed(letters.info)
    f.fake.replies.push(networkError)
    expect(await f.worker.runOnce()).toBe(1)
    expect(f.getDocument(first.id)?.analysisErrorCode).toBe('receipt_unknown')
    expect(await f.worker.runOnce()).toBe(0)
    expect(f.fake.calls).toHaveLength(1)

    f.setTime('2026-11-21T10:10:00.000Z')
    const retry = await f.send('POST', '/api/settings/ai/hold/retry', {
      run: 1,
      revision: f.shown(first.id),
    })
    expect(retry.statusCode).toBe(200)
    let finishRequest!: () => void
    f.fake.replies.push(
      (init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('aborted', 'AbortError'))
          })
          finishRequest = () => reject(new TypeError('fetch failed'))
        }),
      success,
    )

    let worker = f.worker
    const pass = worker.runOnce()
    await vi.waitFor(() => expect(f.fake.calls).toHaveLength(2))
    expect(f.getDocument(first.id)).toMatchObject({
      analysisStatus: 'running',
      analysisSentAt: '2026-11-21T10:10:00.000Z',
    })
    expect(f.getDocument(waiting.id)?.analysisStatus).toBe('pending')

    if (interruption === 'worker restart') {
      await worker.stop()
      expect(await pass).toBe(1)
      worker = restartWorker(f)
      worker.start()
    } else {
      expect(reprocessDocument(f.db, first.id, f.now())).toBe('queued')
      finishRequest()
      expect(await pass).toBe(1)
      expect(f.getDocument(first.id)?.ocrStatus).toBe('pending')
    }

    expect(f.getDocument(first.id)).toMatchObject({
      analysisStatus: 'error',
      analysisErrorCode: 'request_interrupted',
      analysisNextAttemptAt: null,
    })
    const settings = await f.send('GET', '/api/settings/ai')
    expect(settings.statusCode).toBe(200)
    expect.soft(settings.json<unknown>()).toMatchObject({
      analysisHold: hold,
    })

    for (const time of [
      '2026-11-21T10:11:00.000Z',
      '2026-11-21T10:40:00.000Z',
      '2026-11-22T10:10:00.000Z',
    ]) {
      f.setTime(time)
      expect.soft(await worker.runOnce()).toBe(0)
    }
    expect(f.fake.calls).toHaveLength(2)
    expect(f.getDocument(waiting.id)?.analysisStatus).toBe('pending')
  },
)

it('holds both Anthropic models and sends waiting letters after switching to OpenAI', async () => {
  const anthropic = fakeAnthropic(networkError)
  const openAi = fakeAnthropic(openAiResponse(letters.info.expected))
  let extractor = createExtractor('anthropic', {
    apiKey: new Secret(dummyKey),
    model: defaultModels.anthropic,
    fetch: anthropic.fetch,
  })
  const f = analysisFixture({ getExtractor: () => extractor })
  const first = f.seed(letters.info)
  const waiting = f.seed(letters.info)
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.getDocument(first.id)?.analysisErrorCode).toBe('receipt_unknown')

  f.setTime('2026-11-21T10:00:30.000Z')
  extractor = createExtractor('anthropic', {
    apiKey: new Secret(dummyKey),
    model: 'test-alternate-model',
    fetch: anthropic.fetch,
  })
  expect(await f.worker.runOnce()).toBe(0)
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('pending')
  expect(anthropic.calls).toHaveLength(1)

  extractor = createExtractor('openai', {
    apiKey: new Secret(dummyKey),
    model: 'gpt-6.2-sol',
    fetch: openAi.fetch,
  })
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('complete')
  expect(f.getDocument(first.id)?.analysisErrorCode).toBe('receipt_unknown')
  expect(openAi.calls).toHaveLength(1)
  expect(openAi.calls[0]?.url).toBe('https://api.openai.com/v1/responses')
})

it('reports unclear delivery in settings and lists and filters held letters', async () => {
  const f = await start()
  const first = f.seed(letters.info)
  const waiting = f.seed(letters.info)
  f.fake.replies.push(networkError)
  expect(await f.worker.runOnce()).toBe(1)

  const settings = await f.send('GET', '/api/settings/ai')
  expect(settings.statusCode).toBe(200)
  expect(settings.json<unknown>()).toMatchObject({
    analysisHold: { reason: 'receipt_unknown', run: 1, retrying: false },
  })
  const list = await f.send('GET', '/api/documents')
  expect(list.statusCode).toBe(200)
  expect(list.json<{ items: unknown[] }>().items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: first.id, status: 'fehler' }),
      expect.objectContaining({ id: waiting.id, status: 'analyse-angehalten' }),
    ]),
  )
  const filtered = await f.send(
    'GET',
    '/api/documents?status=analyse-angehalten',
  )
  expect(filtered.statusCode).toBe(200)
  expect(filtered.json<{ items: unknown[] }>().items).toMatchObject([
    { id: waiting.id, status: 'analyse-angehalten' },
  ])
})

it.each(['private', 'trash'] as const)(
  'lifts the hold when the failed letter goes to %s',
  async (destination) => {
    const f = await start()
    const first = f.seed(letters.info)
    const waiting = f.seed(letters.info)
    f.fake.replies.push(networkError, success)
    expect(await f.worker.runOnce()).toBe(1)
    expect(await f.worker.runOnce()).toBe(0)

    const response =
      destination === 'private'
        ? await f.send('POST', `/api/documents/${first.id}/private`)
        : await f.send('POST', '/api/trash', { ids: [first.id] })
    expect(response.statusCode).toBe(200)
    expect(await f.worker.runOnce()).toBe(1)
    expect(f.getDocument(waiting.id)?.analysisStatus).toBe('complete')
    expect(f.fake.calls).toHaveLength(2)
  },
)

it('lifts the unclear-delivery hold when text recognition of its letter fails for good', async () => {
  const f = await start()
  const first = f.seed(letters.info)
  const waiting = f.seed(letters.info)
  f.fake.replies.push(networkError, success)
  expect(await f.worker.runOnce()).toBe(1)
  expect(await f.worker.runOnce()).toBe(0)
  expect(f.fake.calls).toHaveLength(1)

  // A new text recognition of the letter failed for good: no click can
  // send it again, so the other letters must not wait for it.
  f.db
    .update(documents)
    .set({ ocrStatus: 'error' })
    .where(eq(documents.id, first.id))
    .run()
  const settings = await f.send('GET', '/api/settings/ai')
  expect(settings.json<unknown>()).toMatchObject({ analysisHold: null })
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.fake.calls).toHaveLength(2)
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('complete')
})
