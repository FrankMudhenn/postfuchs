import { readFileSync, renameSync, truncateSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AiSettings } from '@postfuchs/shared'
import { eq } from 'drizzle-orm'
import type { LightMyRequestResponse } from 'fastify'
import { expect, it, onTestFinished, vi } from 'vitest'
import {
  fileWithoutAnalysis,
  markPrivate,
  undoFileWithoutAnalysis,
} from '../src/analysis/release.js'
import { readDocumentPdf } from '../src/analysis/read-pdf.js'
import { buildApp } from '../src/app.js'
import type { openDatabase } from '../src/database.js'
import { analysisRuns, documents } from '../src/db/schema.js'
import { reprocessDocument } from '../src/ingestion/processor.js'
import { moveToTrash, restoreFromTrash } from '../src/trash/trash.js'
import { analysisFixture } from './analysis-fixture.js'
import { apiClient } from './api-client.js'
import { apiError, message, refusedConnection } from './fake-anthropic.js'
import { letters } from './letters/letters.js'

const settingsUrl = '/api/settings/ai'
const keyUrl = '/api/settings/ai/keys/anthropic'
const retryUrl = '/api/settings/ai/hold/retry'
const firstKey = 'sk-ant-erfunden-Mohn7Klee8-A1B2'

type Fixture = ReturnType<typeof analysisFixture>

async function start(f: Fixture) {
  const app = buildApp(
    f.config,
    { enabled: false },
    { now: f.now, analysis: { fetch: f.fake.fetch, start: false } },
  )
  onTestFinished(() => app.close())
  const client = apiClient(app)
  await client.signUp('testkonto', 'synthetic-hold-retry-password-1')
  return { app, send: client.send }
}

function settings(response: LightMyRequestResponse) {
  expect(response.statusCode).toBe(200)
  return response.json<AiSettings>()
}

function useSettingsClock(f: Fixture) {
  vi.useFakeTimers({ toFake: ['Date'] })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  vi.setSystemTime(f.now())
  return (time: string) => {
    f.setTime(time)
    vi.setSystemTime(f.now())
  }
}

type HoldReason = 'request_format' | 'receipt_unknown' | 'request_interrupted'

/** A letter whose last run holds the queue for the given reason. */
function seedHold(
  f: Fixture,
  reason: HoldReason,
  values: Partial<typeof documents.$inferInsert> = {},
) {
  const letter = f.seed(letters.info, {
    analysisStatus: 'error',
    analysisAttempts: 1,
    analysisErrorCode: reason,
    ...values,
  })
  f.db
    .insert(analysisRuns)
    .values({
      id: 1,
      documentId: letter.id,
      startedAt: '2026-11-21T09:30:00.000Z',
      finishedAt: '2026-11-21T09:30:01.000Z',
      outcome: 'error',
      errorCode: reason,
      provider: 'anthropic',
      model: 'claude-opus-5-5',
    })
    .run()
  return letter.id
}

/**
 * The way of #321 up to the failed retry: a click at a format hold sends the
 * letter, the provider answers with a rate limit (the click is used up), and
 * the planned retry starts without a click and fails before anything reaches
 * the provider. Returns with the PDF intact again.
 */
async function failedRetryAfterUsedClick(
  failure: 'file_invalid' | 'file_too_large' | 'unreachable',
  { automatic = true } = {},
) {
  const f = analysisFixture()
  const setTime = useSettingsClock(f)
  const { app, send } = await start(f)
  const worker = app.analysisWorker
  expect((await send('PUT', keyUrl, { apiKey: firstKey })).statusCode).toBe(200)
  expect(
    settings(
      await send('PATCH', '/api/settings/ai/analysis', {
        automatic,
        delayMinutes: 0,
      }),
    ).analysis.automatic,
  ).toBe(automatic)
  const letter = seedHold(f, 'request_format')
  const database = { db: f.db, sqlite: f.sqlite } as unknown as ReturnType<
    typeof openDatabase
  >

  expect(
    settings(
      await send('POST', retryUrl, {
        run: 1,
        revision: f.getDocument(letter)!.analysisRevision,
      }),
    ).analysisHold,
  ).toMatchObject({ reason: 'request_format', run: 1, retrying: true })
  f.fake.replies.push(apiError(429, 'rate_limit_error'))
  expect(await worker.runOnce()).toBe(1)
  expect(f.fake.calls).toHaveLength(1)
  expect(f.getDocument(letter)).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'rate_limit',
    analysisReleasedAt: null,
    analysisNextAttemptAt: expect.any(String),
    analysisRevision: 1,
  })
  if (!automatic) return { f, setTime, send, worker, letter, database }

  setTime('2026-11-22T12:00:00.000Z')
  const pdf = join(f.config.archiveDir, f.getDocument(letter)!.ocrPath!)
  const intact = readFileSync(pdf)
  if (failure === 'file_invalid')
    writeFileSync(pdf, 'Erfundene Datei ohne PDF-Kopf')
  else if (failure === 'file_too_large') truncateSync(pdf, 20_971_521)
  else f.fake.replies.push(refusedConnection)
  expect(await worker.runOnce()).toBe(1)
  writeFileSync(pdf, intact)
  expect(f.getDocument(letter)).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: failure,
    analysisReleasedAt: null,
    analysisNextAttemptAt: expect.any(String),
    analysisRevision: 1,
  })
  expect(f.fake.calls).toHaveLength(failure === 'unreachable' ? 2 : 1)
  return { f, setTime, send, worker, letter, database }
}

it.each([
  ['file_invalid', 1, 2],
  ['unreachable', 2, 3],
] as const)(
  'keeps the letter of a format hold waiting after its automatic retry failed with %s until the next click',
  async (failure, requestsBeforeClick, requestsAfterClick) => {
    const { f, setTime, send, worker, letter } =
      await failedRetryAfterUsedClick(failure)

    setTime('2026-11-23T12:00:00.000Z')
    f.fake.replies.push(message(letters.info.expected))
    expect(await worker.runOnce()).toBe(0)
    expect(f.fake.calls).toHaveLength(requestsBeforeClick)
    expect(f.getDocument(letter)).toMatchObject({
      analysisStatus: 'error',
      analysisErrorCode: failure,
      analysisReleasedAt: null,
    })
    expect(settings(await send('GET', settingsUrl)).analysisHold).toMatchObject(
      {
        reason: 'request_format',
        run: 1,
        retrying: false,
      },
    )

    expect(
      (
        await send('POST', retryUrl, {
          run: 1,
          revision: f.getDocument(letter)!.analysisRevision,
        })
      ).statusCode,
    ).toBe(200)
    expect(await worker.runOnce()).toBe(1)
    expect(f.fake.calls).toHaveLength(requestsAfterClick)
    expect(f.getDocument(letter)?.analysisStatus).toBe('complete')
    expect(settings(await send('GET', settingsUrl)).analysisHold).toBeNull()
  },
)

// Taken back after the transmission that used the click: the letter waits
// for a new click, also as the retry of that transmission (#321).
const takeBacks = {
  'trash and restore': ({ database, letter }: Way) => {
    expect(moveToTrash(database, [letter], 1, new Date())).toMatchObject({
      count: 1,
    })
    expect(restoreFromTrash(database, [letter])).toEqual({ count: 1 })
  },
  'new text recognition': ({ f, letter }: Way) => {
    expect(reprocessDocument(f.db, letter, f.now())).toBe('queued')
    f.db
      .update(documents)
      .set({ ocrStatus: 'complete' })
      .where(eq(documents.id, letter))
      .run()
  },
} as const
type Way = Awaited<ReturnType<typeof failedRetryAfterUsedClick>>

it.each(Object.keys(takeBacks) as (keyof typeof takeBacks)[])(
  'waits for a new click at a format hold after %s following the failed retry',
  async (way) => {
    const flow = await failedRetryAfterUsedClick('file_invalid')
    const { f, setTime, send, worker, letter } = flow
    takeBacks[way](flow)
    expect(f.getDocument(letter)).toMatchObject({
      analysisReleasedAt: null,
    })
    expect(f.getDocument(letter)!.analysisRevision).toBeGreaterThan(1)

    setTime('2026-11-23T12:00:00.000Z')
    f.fake.replies.push(message(letters.info.expected))
    await worker.runOnce()
    expect(f.fake.calls).toHaveLength(1)

    // A new click sends it, once.
    const hold = settings(await send('GET', settingsUrl)).analysisHold
    expect(hold).toMatchObject({ reason: 'request_format', retrying: false })
    expect(
      (
        await send('POST', retryUrl, {
          run: hold!.run,
          revision: f.getDocument(letter)!.analysisRevision,
        })
      ).statusCode,
    ).toBe(200)
    await worker.runOnce()
    expect(f.fake.calls).toHaveLength(2)
    expect(f.getDocument(letter)?.analysisStatus).toBe('complete')
  },
)

it('never sends the letter again after it became private following the failed retry', async () => {
  const { f, setTime, worker, letter } =
    await failedRetryAfterUsedClick('file_invalid')
  expect(markPrivate(f.db, letter, f.now())).toBe(true)

  setTime('2026-11-23T12:00:00.000Z')
  f.fake.replies.push(message(letters.info.expected))
  await worker.runOnce()
  expect(f.fake.calls).toHaveLength(1)
  expect(f.getDocument(letter)).toMatchObject({
    source: 'privat',
    analysisStatus: 'skipped',
    analysisReleasedAt: null,
  })
})

it('waits for a new click after filing without analysis and its undo following the failed retry', async () => {
  const { f, setTime, worker, letter } =
    await failedRetryAfterUsedClick('file_too_large')
  expect(fileWithoutAnalysis(f.db, letter)).toBe(true)
  expect(undoFileWithoutAnalysis(f.db, letter)).toBe(true)
  expect(f.getDocument(letter)).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'file_too_large',
    analysisReleasedAt: null,
    analysisNextAttemptAt: null,
    analysisRevision: 3,
  })

  setTime('2026-11-23T12:00:00.000Z')
  f.fake.replies.push(message(letters.info.expected))
  await worker.runOnce()
  expect(f.fake.calls).toHaveLength(1)
})

it('makes no retry due without a click when automatic analysis is off', async () => {
  const { f, setTime, worker, letter } = await failedRetryAfterUsedClick(
    'file_invalid',
    { automatic: false },
  )
  setTime('2026-11-23T12:00:00.000Z')
  f.fake.replies.push(message(letters.info.expected))
  expect(await worker.runOnce()).toBe(0)
  expect(f.fake.calls).toHaveLength(1)
  expect(f.getDocument(letter)).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'rate_limit',
  })
})

// An unclear delivery always needs a click, even when the letter is unchanged.
it.each(['receipt_unknown', 'request_interrupted'] as const)(
  'keeps the letter of a %s hold waiting for a click although it is unchanged since its transmission',
  async (reason) => {
    const f = analysisFixture()
    const letter = seedHold(f, reason)
    f.db
      .update(documents)
      .set({
        analysisErrorCode: 'file_invalid',
        analysisNextAttemptAt: '2026-11-21T09:40:00.000Z',
        analysisRevision: 4,
      })
      .where(eq(documents.id, letter))
      .run()
    f.fake.replies.push(message(letters.info.expected))
    expect(await f.worker.runOnce()).toBe(0)
    expect(f.fake.calls).toHaveLength(0)
  },
)

// A format hold after a retry failed before sending. The preceding rate
// limit used up the click.
function seedFailedRetry(f: Fixture, releasedAt: string | null = null) {
  const letter = seedHold(f, 'request_format')
  // The clicked transmission after the rejection: a rate limit.
  f.db
    .insert(analysisRuns)
    .values({
      id: 2,
      documentId: letter,
      startedAt: '2026-11-21T09:35:00.000Z',
      finishedAt: '2026-11-21T09:35:01.000Z',
      outcome: 'error',
      errorCode: 'rate_limit',
      provider: 'anthropic',
      model: 'claude-opus-5-5',
      requestedModel: 'claude-opus-5-5',
    })
    .run()
  f.db
    .update(documents)
    .set({
      analysisErrorCode: 'file_invalid',
      analysisNextAttemptAt: '2026-11-21T09:40:00.000Z',
      analysisReleasedAt: releasedAt,
      analysisRevision: 4,
    })
    .where(eq(documents.id, letter))
    .run()
  return letter
}

it('keeps the letter of a format hold waiting after a retry without a click failed unsent', async () => {
  const f = analysisFixture()
  const letter = seedFailedRetry(f)
  f.fake.replies.push(message(letters.info.expected))
  expect(await f.worker.runOnce()).toBe(0)
  expect(f.fake.calls).toHaveLength(0)
  expect(f.getDocument(letter)).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'file_invalid',
    analysisNextAttemptAt: '2026-11-21T09:40:00.000Z',
    analysisReleasedAt: null,
    analysisRevision: 4,
  })
})

// A taking back while the PDF is read for the retry wins: nothing goes out,
// and the letter then waits for a new click (#321).
it('sends nothing when the letter goes to the trash and back while its retry reads the PDF', async () => {
  let letter = 0
  const readPdf = vi.fn<typeof readDocumentPdf>(async (config, document) => {
    const pdf = await readDocumentPdf(config, document)
    const database = { db: f.db, sqlite: f.sqlite } as unknown as ReturnType<
      typeof openDatabase
    >
    expect(moveToTrash(database, [letter], 1, f.now())).toMatchObject({
      count: 1,
    })
    expect(restoreFromTrash(database, [letter])).toEqual({ count: 1 })
    return pdf
  })
  const f = analysisFixture({ readPdf })
  // The account that moves the letter to the trash.
  f.sqlite
    .prepare(
      `INSERT INTO user_account (id, username, password_hash, display_name)
      VALUES (1, 'erika', 'synthetic-placeholder', 'Erika')`,
    )
    .run()
  // A standing click lets this retry reach the PDF read at a format hold.
  letter = seedFailedRetry(f, '2026-11-21T09:39:00.000Z')
  f.fake.replies.push(message(letters.info.expected))

  await f.worker.runOnce()
  expect(readPdf).toHaveBeenCalledOnce()
  expect(f.fake.calls).toHaveLength(0)
  expect(f.getDocument(letter)).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'file_invalid',
    analysisReleasedAt: null,
    analysisRevision: 6,
  })

  readPdf.mockImplementation(readDocumentPdf)
  await f.worker.runOnce()
  expect(f.fake.calls).toHaveLength(0)
})

function seedBillingHold(f: Fixture) {
  const letter = f.seed(letters.info, {
    receivedAt: '2026-11-21T09:45:00.000Z',
    analysisStatus: 'error',
    analysisAttempts: 1,
    analysisErrorCode: 'billing',
  })
  f.db
    .insert(analysisRuns)
    .values({
      id: 1,
      documentId: letter.id,
      startedAt: '2026-11-21T09:50:00.000Z',
      finishedAt: '2026-11-21T09:50:01.000Z',
      outcome: 'error',
      errorCode: 'billing',
      provider: 'anthropic',
      model: 'claude-opus-5-5',
    })
    .run()
  return letter.id
}

it.each([
  {
    policy: 'automatic analysis without delay',
    automatic: true,
    delayMinutes: 0,
    retrying: true,
    requests: 1,
  },
  {
    policy: 'automatic analysis off',
    automatic: false,
    delayMinutes: 0,
    retrying: false,
    requests: 0,
  },
  {
    policy: 'automatic analysis with a 60-minute delay',
    automatic: true,
    delayMinutes: 60,
    retrying: false,
    requests: 0,
  },
])(
  'reports retrying as $retrying and sends $requests request(s) after restoring the letter of a billing hold with $policy',
  async ({ automatic, delayMinutes, retrying, requests }) => {
    const f = analysisFixture()
    const setTime = useSettingsClock(f)
    setTime('2026-11-21T10:00:00.000Z')
    const { app, send } = await start(f)
    const worker = app.analysisWorker
    expect((await send('PUT', keyUrl, { apiKey: firstKey })).statusCode).toBe(
      200,
    )
    expect(
      (
        await send('PATCH', `${settingsUrl}/analysis`, {
          automatic,
          delayMinutes,
        })
      ).statusCode,
    ).toBe(200)
    const letter = seedBillingHold(f)
    expect(
      settings(await send('POST', retryUrl, { run: 1, revision: 0 }))
        .analysisHold,
    ).toMatchObject({ reason: 'billing', run: 1, retrying: true })
    expect(f.getDocument(letter)?.analysisReleasedAt).toBe(
      '2026-11-21T10:00:00.000Z',
    )

    expect(
      (await send('POST', '/api/trash', { ids: [letter] })).statusCode,
    ).toBe(200)
    expect(
      (await send('POST', '/api/trash/restore', { ids: [letter] })).statusCode,
    ).toBe(200)
    expect(f.getDocument(letter)).toMatchObject({
      deletedAt: null,
      analysisStatus: 'pending',
      analysisReleasedAt: null,
    })

    expect(settings(await send('GET', settingsUrl)).analysisHold).toMatchObject(
      {
        reason: 'billing',
        run: 1,
        retrying,
      },
    )
    f.fake.replies.push(message(letters.info.expected))
    expect(await worker.runOnce()).toBe(requests)
    expect(f.fake.calls).toHaveLength(requests)

    if (delayMinutes === 60) {
      setTime('2026-11-21T10:46:00.000Z')
      expect(
        settings(await send('GET', settingsUrl)).analysisHold,
      ).toMatchObject({
        reason: 'billing',
        run: 1,
        retrying: true,
      })
      expect(await worker.runOnce()).toBe(1)
      expect(f.fake.calls).toHaveLength(1)
    }
  },
)

it('accepts a click at a billing hold while the letter is due for automatic analysis', async () => {
  const f = analysisFixture()
  const setTime = useSettingsClock(f)
  setTime('2026-11-21T10:00:00.000Z')
  const { app, send } = await start(f)
  expect((await send('PUT', keyUrl, { apiKey: firstKey })).statusCode).toBe(200)
  expect(
    (
      await send('PATCH', `${settingsUrl}/analysis`, {
        automatic: true,
        delayMinutes: 60,
      })
    ).statusCode,
  ).toBe(200)
  const letter = seedBillingHold(f)
  expect(
    settings(await send('POST', retryUrl, { run: 1, revision: 0 }))
      .analysisHold,
  ).toMatchObject({ reason: 'billing', run: 1, retrying: true })

  expect((await send('POST', '/api/trash', { ids: [letter] })).statusCode).toBe(
    200,
  )
  expect(
    (await send('POST', '/api/trash/restore', { ids: [letter] })).statusCode,
  ).toBe(200)
  expect(f.getDocument(letter)).toMatchObject({
    deletedAt: null,
    analysisStatus: 'pending',
    analysisReleasedAt: null,
  })

  setTime('2026-11-21T10:46:00.000Z')
  expect(settings(await send('GET', settingsUrl)).analysisHold).toMatchObject({
    reason: 'billing',
    run: 1,
    retrying: true,
  })
  expect(
    (
      await send('POST', retryUrl, {
        run: 1,
        revision: f.getDocument(letter)!.analysisRevision,
      })
    ).statusCode,
  ).toBe(200)
  expect(f.getDocument(letter)?.analysisReleasedAt).toBe(
    '2026-11-21T10:46:00.000Z',
  )

  expect(
    (
      await send('PATCH', `${settingsUrl}/analysis`, {
        automatic: false,
        delayMinutes: 60,
      })
    ).statusCode,
  ).toBe(200)
  f.fake.replies.push(message(letters.info.expected))
  expect(await app.analysisWorker.runOnce()).toBe(1)
  expect(f.fake.calls).toHaveLength(1)
  expect(f.getDocument(letter)?.analysisStatus).toBe('complete')
})

// A model switch lets the letter of a format hold try the other model.
// If it fails before sending, switching back leaves it waiting for a click.
it('keeps the letter of a format hold waiting after it failed unsent under another model and the model was switched back', async () => {
  const f = analysisFixture()
  const setTime = useSettingsClock(f)
  const { app, send } = await start(f)
  const worker = app.analysisWorker
  expect((await send('PUT', keyUrl, { apiKey: firstKey })).statusCode).toBe(200)
  const letter = seedHold(f, 'request_format', {
    analysisRevision: 2,
  })
  const model = async (anthropic: string) =>
    settings(
      await send('PATCH', settingsUrl, {
        activeProvider: 'anthropic',
        models: { anthropic },
      }),
    )
  expect((await model('claude-sonnet-5-5')).analysisHold).toBeNull()

  f.fake.replies.push(refusedConnection)
  expect(await worker.runOnce()).toBe(1)
  expect(f.fake.calls).toHaveLength(1)
  expect(f.getDocument(letter)).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'unreachable',
    analysisReleasedAt: null,
    analysisNextAttemptAt: expect.any(String),
    analysisRevision: 2,
  })

  expect((await model('claude-opus-5-5')).analysisHold).toMatchObject({
    reason: 'request_format',
    run: 1,
    retrying: false,
  })
  setTime('2026-11-23T12:00:00.000Z')
  f.fake.replies.push(message(letters.info.expected))
  await worker.runOnce()
  expect(f.fake.calls).toHaveLength(1)
  expect(f.getDocument(letter)).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'unreachable',
  })
})

// An invented rejection of the request format, as Anthropic words it.
function formatRejection() {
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

async function formatHoldWithTwoModels() {
  const f = analysisFixture()
  const setTime = useSettingsClock(f)
  const { app, send } = await start(f)
  expect((await send('PUT', keyUrl, { apiKey: firstKey })).statusCode).toBe(200)
  const model = async (anthropic: string) =>
    settings(
      await send('PATCH', settingsUrl, {
        activeProvider: 'anthropic',
        models: { anthropic },
      }),
    ).analysisHold
  const letter = seedHold(f, 'request_format')
  return { f, setTime, send, worker: app.analysisWorker, model, letter }
}

// A format rejection ends what a click started (#321): clicked at model A,
// rejected again there, the letter fails unsent under model B; switched back
// to A it waits for a click.
it('keeps the letter waiting at a format hold after its clicked retry was rejected for its format again', async () => {
  const { f, setTime, send, worker, model, letter } =
    await formatHoldWithTwoModels()
  expect(
    settings(
      await send('POST', retryUrl, {
        run: 1,
        revision: f.getDocument(letter)!.analysisRevision,
      }),
    ).analysisHold,
  ).toMatchObject({ reason: 'request_format', run: 1, retrying: true })
  f.fake.replies.push(formatRejection)
  expect(await worker.runOnce()).toBe(1)
  expect(f.getDocument(letter)).toMatchObject({
    analysisErrorCode: 'request_format',
    analysisRevision: 1,
  })

  expect(await model('claude-sonnet-5-5')).toBeNull()
  const pdf = join(f.config.archiveDir, f.getDocument(letter)!.ocrPath!)
  renameSync(pdf, `${pdf}.weg`)
  expect(await worker.runOnce()).toBe(1)
  renameSync(`${pdf}.weg`, pdf)
  expect(f.fake.calls).toHaveLength(1)
  expect(f.getDocument(letter)).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'file_missing',
    analysisReleasedAt: null,
    analysisNextAttemptAt: expect.any(String),
    analysisRevision: 1,
  })

  expect(await model('claude-opus-5-5')).toMatchObject({
    reason: 'request_format',
    run: 2,
    retrying: false,
  })
  setTime('2026-11-23T12:00:00.000Z')
  f.fake.replies.push(message(letters.info.expected))
  await worker.runOnce()
  expect(f.fake.calls).toHaveLength(1)
})

// A click counts for the hold it was made at (#321): both models rejected
// the letter; the click at B's hold used up at B does not send it to A.
it('keeps the letter waiting at the format hold of another model than the one its click went to', async () => {
  const { f, setTime, send, worker, model, letter } =
    await formatHoldWithTwoModels()
  expect(await model('claude-sonnet-5-5')).toBeNull()
  f.fake.replies.push(formatRejection)
  expect(await worker.runOnce()).toBe(1)
  expect(f.getDocument(letter)).toMatchObject({
    analysisErrorCode: 'request_format',
  })
  const atB = settings(await send('GET', settingsUrl)).analysisHold
  expect(atB).toMatchObject({ reason: 'request_format', run: 2 })

  expect(
    settings(
      await send('POST', retryUrl, {
        run: 2,
        revision: f.getDocument(letter)!.analysisRevision,
      }),
    ).analysisHold,
  ).toMatchObject({ reason: 'request_format', run: 2, retrying: true })
  f.fake.replies.push(apiError(429, 'rate_limit_error'))
  expect(await worker.runOnce()).toBe(1)
  setTime('2026-11-23T12:00:00.000Z')
  f.fake.replies.push(refusedConnection)
  expect(await worker.runOnce()).toBe(1)
  expect(f.fake.calls).toHaveLength(3)
  expect(f.getDocument(letter)).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'unreachable',
    analysisReleasedAt: null,
    analysisRevision: 1,
  })

  expect(await model('claude-opus-5-5')).toMatchObject({
    reason: 'request_format',
    run: 1,
    retrying: false,
  })
  setTime('2026-11-25T12:00:00.000Z')
  f.fake.replies.push(message(letters.info.expected))
  await worker.runOnce()
  expect(f.fake.calls).toHaveLength(3)
  expect(f.getDocument(letter)).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'unreachable',
  })
})

it('reports a restored letter at a billing hold as waiting without a usable key and releases it on a new click', async () => {
  const f = analysisFixture()
  const setTime = useSettingsClock(f)
  setTime('2026-11-21T10:00:00.000Z')
  const { send } = await start(f)
  expect((await send('PUT', keyUrl, { apiKey: firstKey })).statusCode).toBe(200)
  expect(
    (
      await send('PATCH', `${settingsUrl}/analysis`, {
        automatic: true,
        delayMinutes: 0,
      })
    ).statusCode,
  ).toBe(200)
  const letter = seedBillingHold(f)
  expect(
    settings(await send('POST', retryUrl, { run: 1, revision: 0 }))
      .analysisHold,
  ).toMatchObject({ reason: 'billing', run: 1, retrying: true })

  expect((await send('POST', '/api/trash', { ids: [letter] })).statusCode).toBe(
    200,
  )
  expect(
    (await send('POST', '/api/trash/restore', { ids: [letter] })).statusCode,
  ).toBe(200)
  expect(f.getDocument(letter)).toMatchObject({
    deletedAt: null,
    analysisStatus: 'pending',
    analysisReleasedAt: null,
  })

  expect((await send('DELETE', `${keyUrl}?ifKey=any`)).statusCode).toBe(200)
  expect(settings(await send('GET', settingsUrl)).analysisHold).toMatchObject({
    reason: 'billing',
    run: 1,
    retrying: false,
  })

  setTime('2026-11-21T10:01:00.000Z')
  expect(
    (
      await send('POST', retryUrl, {
        run: 1,
        revision: f.getDocument(letter)!.analysisRevision,
      })
    ).statusCode,
  ).toBe(200)
  expect(f.getDocument(letter)?.analysisReleasedAt).toBe(
    '2026-11-21T10:01:00.000Z',
  )
})
