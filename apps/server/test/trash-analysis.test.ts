// Issue #81: a letter in the trash is never sent to an AI provider; moving a
// letter into the trash stops a request that is running for it, and its
// answer is never applied.
import { eq } from 'drizzle-orm'
import { expect, it } from 'vitest'
import { analysisHold } from '../src/analysis/hold.js'
import { analysisRuns, documents, payments } from '../src/db/schema.js'
import { retryDocument } from '../src/documents/queries.js'
import { moveToTrash, restoreFromTrash } from '../src/trash/trash.js'
import { analysisFixture } from './analysis-fixture.js'
import { apiError, message } from './fake-anthropic.js'
import { letters } from './letters/letters.js'

function insertTestAccount(f: ReturnType<typeof analysisFixture>) {
  f.sqlite
    .prepare(
      `INSERT INTO user_account (id, username, password_hash, display_name)
      VALUES (1, 'erika', 'synthetic-placeholder', 'Erika')`,
    )
    .run()
}

it('never sends a letter in the trash, and sends it once restored', async () => {
  const f = analysisFixture()
  const doc = f.seed(letters.rechnung)
  insertTestAccount(f)
  expect(moveToTrash(f, [doc.id], 1, new Date('2026-11-22T11:00:00Z'))).toEqual(
    { count: 1, analysing: [] },
  )

  await f.worker.runOnce()
  await f.worker.analyzeDocument(doc.id)
  expect(f.fake.calls).toHaveLength(0)
  expect(f.getDocument(doc.id)).toMatchObject({
    analysisStatus: 'pending',
    analyzedAt: null,
  })

  expect(restoreFromTrash(f, [doc.id])).toEqual({ count: 1 })
  f.fake.replies.push(message(letters.rechnung.expected))
  await f.worker.runOnce()
  expect(f.fake.calls).toHaveLength(1)
  expect(f.getDocument(doc.id)).toMatchObject({ analysisStatus: 'complete' })
})

it('cancels the running request in the trash and lets other letters go out after restoring it', async () => {
  const f = analysisFixture()
  const doc = f.seed(letters.rechnung)
  const waiting = f.seed(letters.info)
  insertTestAccount(f)
  let cancelled = false
  let fallbackReached = false
  let moved: unknown
  f.fake.replies.push(
    (init) =>
      new Promise<Response>((resolve, reject) => {
        moved = moveToTrash(f, [doc.id], 1, new Date('2026-11-22T11:00:00Z'))
        // Fixed upper bound: without a cancellation the provider "answers"
        // after 3 seconds.
        const fallback = setTimeout(() => {
          fallbackReached = true
          resolve(message(letters.rechnung.expected)())
        }, 3_000)
        init?.signal?.addEventListener('abort', () => {
          cancelled = true
          clearTimeout(fallback)
          reject(new DOMException('Abgebrochen', 'AbortError'))
        })
      }),
  )

  await f.worker.analyzeDocument(doc.id)
  expect(moved).toEqual({ count: 1, analysing: [doc.id] })
  expect(cancelled).toBe(true)
  expect(fallbackReached).toBe(false)
  expect(f.fake.calls).toHaveLength(1)
  expect(
    f.db.select().from(documents).where(eq(documents.id, doc.id)).get(),
  ).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'request_interrupted',
    analysisNextAttemptAt: null,
    analyzedAt: null,
    summary: null,
    deletedAt: '2026-11-22T11:00:00.000Z',
  })
  expect(f.db.select().from(payments).all()).toEqual([])
  expect(f.db.select().from(analysisRuns).all()).toMatchObject([
    {
      documentId: doc.id,
      outcome: 'discarded',
      errorCode: 'request_interrupted',
      inputTokens: null,
      outputTokens: null,
    },
  ])

  expect(restoreFromTrash(f, [doc.id])).toEqual({ count: 1 })
  expect(analysisHold(f.db, f.extractor) ?? null).toBeNull()
  f.fake.replies.push(message(letters.info.expected))
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.fake.calls).toHaveLength(2)
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('complete')
  expect(f.getDocument(doc.id)).toMatchObject({
    deletedAt: null,
    analysisStatus: 'error',
    analysisErrorCode: 'request_interrupted',
    analysisNextAttemptAt: null,
    analysisReleasedAt: null,
  })

  expect(
    retryDocument(f, doc.id, f.shown(doc.id), {
      analysisConfigured: true,
      now: f.now(),
    }),
  ).toBe('queued')
  f.fake.replies.push(message(letters.rechnung.expected))
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.fake.calls).toHaveLength(3)
  expect(f.getDocument(doc.id)?.analysisStatus).toBe('complete')
})

it.each([
  [429, 'rate_limit_error'],
  [529, 'overloaded_error'],
])(
  'does not count an interrupted request if the provider already answered with HTTP %i',
  async (status, type) => {
    const f = analysisFixture()
    const doc = f.seed(letters.rechnung)
    insertTestAccount(f)
    let moved: unknown
    let signal: AbortSignal | null | undefined
    f.fake.replies.push((init) => {
      signal = init?.signal
      // The rejection is already available when the trash withdraws the request.
      const response = apiError(status, type)()
      moved = moveToTrash(f, [doc.id], 1, new Date('2026-11-22T11:00:00Z'))
      f.worker.withdraw([doc.id])
      return response
    })

    await f.worker.analyzeDocument(doc.id)
    expect(moved).toEqual({ count: 1, analysing: [doc.id] })
    expect(signal?.aborted).toBe(true)
    expect(f.fake.calls).toHaveLength(1)
    expect(f.getDocument(doc.id)).toMatchObject({
      deletedAt: '2026-11-22T11:00:00.000Z',
      analysisStatus: 'error',
      analysisErrorCode: 'request_interrupted',
    })
    expect(f.db.select().from(analysisRuns).all()).toEqual([])
  },
)

it('cancels the running request as soon as the trash says so, before any periodic check', async () => {
  const f = analysisFixture()
  const doc = f.seed(letters.rechnung)
  let cancelled = false
  let fallbackReached = false
  f.fake.replies.push(
    (init) =>
      new Promise<Response>((resolve, reject) => {
        const fallback = setTimeout(() => {
          fallbackReached = true
          resolve(message(letters.rechnung.expected)())
        }, 3_000)
        init?.signal?.addEventListener('abort', () => {
          cancelled = true
          clearTimeout(fallback)
          reject(new DOMException('Abgebrochen', 'AbortError'))
        })
        // Only the call from the trash route; the letter row is unchanged,
        // so the periodic check would never cancel this request.
        f.worker.withdraw([doc.id])
      }),
  )
  await f.worker.analyzeDocument(doc.id)
  expect(cancelled).toBe(true)
  expect(fallbackReached).toBe(false)
  expect(f.db.select().from(payments).all()).toEqual([])
})
