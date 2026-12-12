import { expect, it, vi } from 'vitest'
import {
  createAnalysisWorker,
  reanalyzeByClick,
  requestReanalysis,
} from '../src/analysis/index.js'
import { readDocumentPdf } from '../src/analysis/read-pdf.js'
import { markPrivate, releaseForAnalysis } from '../src/analysis/release.js'
import { analysisRuns } from '../src/db/schema.js'
import { getDocument, retryDocument } from '../src/documents/queries.js'
import { moveToTrash, restoreFromTrash } from '../src/trash/trash.js'
import { analysisFixture } from './analysis-fixture.js'
import { apiError, message, networkError } from './fake-anthropic.js'
import { letters } from './letters/letters.js'

const receivedAt = '2026-11-28 10:00:00'

function setPolicy(
  { sqlite }: ReturnType<typeof analysisFixture>,
  automatic: 0 | 1,
  delayMinutes: number,
) {
  sqlite
    .prepare(
      `INSERT INTO ai_settings
         (id, active_provider, analysis_automatic, analysis_delay_minutes, updated_at)
       VALUES (1, 'anthropic', ?, ?, '2026-11-28T10:00:00.000Z')
       ON CONFLICT(id) DO UPDATE SET
         analysis_automatic = excluded.analysis_automatic,
         analysis_delay_minutes = excluded.analysis_delay_minutes`,
    )
    .run(automatic, delayMinutes)
}

it('A: sends immediately with no stored analysis policy', async () => {
  const f = analysisFixture()
  const doc = f.seed(letters.info, { receivedAt })
  f.setTime('2026-11-28T10:00:05.000Z')
  f.fake.replies.push(message(letters.info.expected))

  await f.worker.runOnce()

  expect(f.fake.calls).toHaveLength(1)
  expect(f.getDocument(doc.id)?.analysisStatus).toBe('complete')
})

it('A2: retries a rate-limit rejection 60 seconds after the attempt ends by default', async () => {
  const f = analysisFixture()
  const doc = f.seed(letters.info, { receivedAt })
  f.setTime('2026-11-28T10:00:05.000Z')
  f.fake.replies.push(() => {
    f.setTime('2026-11-28T10:00:12.000Z')
    return apiError(429, 'rate_limit_error')()
  }, message(letters.info.expected))

  await f.worker.runOnce()
  expect(f.fake.calls).toHaveLength(1)
  expect(f.getDocument(doc.id)).toMatchObject({
    analysisStatus: 'error',
    analysisNextAttemptAt: '2026-11-28T10:01:12.000Z',
  })

  f.setTime('2026-11-28T10:01:13.000Z')
  await f.worker.runOnce()
  expect(f.fake.calls).toHaveLength(2)
  expect(f.getDocument(doc.id)?.analysisStatus).toBe('complete')
})

it('B: waits until exactly 30 minutes after receipt', async () => {
  const f = analysisFixture()
  setPolicy(f, 1, 30)
  const doc = f.seed(letters.info, { receivedAt })
  f.fake.replies.push(message(letters.info.expected))

  f.setTime('2026-11-28T10:29:59.000Z')
  await f.worker.runOnce()
  expect(f.fake.calls).toHaveLength(0)
  expect(f.getDocument(doc.id)?.analysisStatus).toBe('pending')

  f.setTime('2026-11-28T10:30:00.000Z')
  await f.worker.runOnce()
  expect(f.fake.calls).toHaveLength(1)
  expect(f.getDocument(doc.id)?.analysisStatus).toBe('complete')
})

it('B2: keeps the waiting deadline when the worker restarts', async () => {
  const f = analysisFixture()
  setPolicy(f, 1, 30)
  const doc = f.seed(letters.info, { receivedAt })
  f.fake.replies.push(message(letters.info.expected))

  f.setTime('2026-11-28T10:29:59.000Z')
  await f.worker.runOnce()
  expect(f.fake.calls).toHaveLength(0)
  expect(f.getDocument(doc.id)?.analysisStatus).toBe('pending')
  await f.worker.stop()

  const restarted = createAnalysisWorker({
    db: f.db,
    config: f.config,
    getExtractor: () => f.extractor,
    logger: { info: () => undefined },
    now: f.now,
  })
  try {
    restarted.start()
    await restarted.runOnce()
    expect(f.fake.calls).toHaveLength(0)
    expect(f.getDocument(doc.id)?.analysisStatus).toBe('pending')

    f.setTime('2026-11-28T10:30:01.000Z')
    await restarted.runOnce()
    expect(f.fake.calls).toHaveLength(1)
    expect(f.getDocument(doc.id)?.analysisStatus).toBe('complete')
  } finally {
    await restarted.stop()
  }
})

it('B3: applies a shorter wait to a letter already in the queue', async () => {
  const f = analysisFixture()
  setPolicy(f, 1, 30)
  const doc = f.seed(letters.info, { receivedAt })
  f.setTime('2026-11-28T10:15:00.000Z')
  f.fake.replies.push(message(letters.info.expected))

  await f.worker.runOnce()
  expect(f.fake.calls).toHaveLength(0)
  expect(f.getDocument(doc.id)?.analysisStatus).toBe('pending')

  setPolicy(f, 1, 10)
  await f.worker.runOnce()
  expect(f.fake.calls).toHaveLength(1)
  expect(f.getDocument(doc.id)?.analysisStatus).toBe('complete')
})

it('C: sends only after release when automatic analysis is off', async () => {
  const f = analysisFixture()
  setPolicy(f, 0, 0)
  const doc = f.seed(letters.info, { receivedAt })
  f.setTime('2026-11-30T10:00:00.000Z')
  f.fake.replies.push(message(letters.info.expected))

  await f.worker.runOnce()
  expect(f.fake.calls).toHaveLength(0)
  expect(f.getDocument(doc.id)?.analysisStatus).toBe('pending')

  releaseForAnalysis(f.db, [{ id: doc.id, revision: f.shown(doc.id) }], f.now())
  await f.worker.runOnce()
  expect(f.fake.calls).toHaveLength(1)
  expect(f.getDocument(doc.id)).toMatchObject({
    analysisStatus: 'complete',
    analysisReleasedAt: null,
    analysisSentAt: '2026-11-30T10:00:00.000Z',
  })
})

it('C2: needs a manual retry after a temporary error when automatic analysis is off', async () => {
  const f = analysisFixture()
  setPolicy(f, 0, 0)
  const doc = f.seed(letters.info, { receivedAt })
  f.setTime('2026-11-28T10:00:05.000Z')
  releaseForAnalysis(f.db, [{ id: doc.id, revision: f.shown(doc.id) }], f.now())
  f.fake.replies.push(networkError, message(letters.info.expected))

  await f.worker.runOnce()
  expect(f.fake.calls).toHaveLength(1)
  expect(f.getDocument(doc.id)).toMatchObject({
    analysisStatus: 'error',
    analysisReleasedAt: null,
  })

  f.setTime('2026-11-30T10:00:05.000Z')
  await f.worker.runOnce()
  expect(f.fake.calls).toHaveLength(1)
  expect(f.getDocument(doc.id)?.analysisStatus).toBe('error')

  expect(
    retryDocument(f, doc.id, f.shown(doc.id), {
      analysisConfigured: true,
      now: f.now(),
    }),
  ).toBe('queued')
  await f.worker.runOnce()
  expect(f.fake.calls).toHaveLength(2)
  expect(f.getDocument(doc.id)?.analysisStatus).toBe('complete')
})

it('C3: reanalyzes a finished letter only when explicitly released', async () => {
  const f = analysisFixture()
  setPolicy(f, 0, 0)
  const internal = f.seed(letters.info, {
    receivedAt,
    analysisStatus: 'complete',
  })
  const manual = f.seed(letters.info, {
    receivedAt,
    analysisStatus: 'complete',
  })
  f.setTime('2026-11-28T10:10:00.000Z')
  f.fake.replies.push(message(letters.info.expected))

  expect(requestReanalysis(f.db, internal.id)).toBe(true)
  await f.worker.runOnce()
  expect(f.fake.calls).toHaveLength(0)
  expect(f.getDocument(internal.id)?.analysisStatus).toBe('pending')

  expect(
    reanalyzeByClick(f.db, manual.id, {
      at: f.now(),
      revision: f.shown(manual.id),
    }),
  ).toBe('queued')
  await f.worker.runOnce()
  expect(f.fake.calls).toHaveLength(1)
  expect(f.getDocument(manual.id)?.analysisStatus).toBe('complete')
  expect(f.getDocument(internal.id)?.analysisStatus).toBe('pending')
})

it('C3b: releases the same internally requeued letter on a subsequent click', async () => {
  const f = analysisFixture()
  setPolicy(f, 0, 0)
  const doc = f.seed(letters.info, { receivedAt, analysisStatus: 'complete' })
  f.setTime('2026-11-28T10:10:00.000Z')
  f.fake.replies.push(message(letters.info.expected))

  expect(requestReanalysis(f.db, doc.id)).toBe(true)
  await f.worker.runOnce()
  expect(f.fake.calls).toHaveLength(0)
  expect(f.getDocument(doc.id)?.analysisStatus).toBe('pending')

  reanalyzeByClick(f.db, doc.id, { at: f.now(), revision: f.shown(doc.id) })
  await f.worker.runOnce()
  expect(f.fake.calls).toHaveLength(1)
  expect(f.getDocument(doc.id)?.analysisStatus).toBe('complete')
})

it('C4: leaves a legacy letter unsent when automatic analysis is off', async () => {
  const f = analysisFixture()
  setPolicy(f, 0, 0)
  const doc = f.seed(letters.info, { receivedAt, legacy: true })
  f.setTime('2026-11-30T10:00:00.000Z')

  await f.worker.runOnce()

  expect(f.fake.calls).toHaveLength(0)
  expect(f.getDocument(doc.id)?.analysisStatus).toBe('pending')
})

it('D2: aborts an in-flight request immediately and discards its late answer', async () => {
  const f = analysisFixture()
  const doc = f.seed(letters.info, { receivedAt })
  f.setTime('2026-11-28T10:05:00.000Z')
  let cancelled = false
  let fallbackReached = false
  let marked = false
  let sentAt: string | null | undefined
  f.fake.replies.push(
    (init) =>
      new Promise<Response>((resolve) => {
        const answer = message(letters.info.expected)
        sentAt = f.getDocument(doc.id)?.analysisSentAt
        // Bound the wait even if the worker never aborts the request.
        const fallback = setTimeout(() => {
          fallbackReached = true
          resolve(answer())
        }, 3_000)
        init?.signal?.addEventListener('abort', () => {
          clearTimeout(fallback)
          // The provider returns a valid answer despite the abort.
          resolve(answer())
        })

        marked = markPrivate(f.db, doc.id, f.now())
        f.worker.withdraw([doc.id])
        cancelled = init?.signal?.aborted === true
      }),
  )

  await f.worker.runOnce()

  expect(f.fake.calls).toHaveLength(1)
  expect(marked).toBe(true)
  expect(cancelled).toBe(true)
  expect(fallbackReached).toBe(false)
  expect(sentAt).toBe('2026-11-28T10:05:00.000Z')
  expect(f.getDocument(doc.id)).toMatchObject({
    source: 'privat',
    analysisStatus: 'skipped',
    summary: null,
  })
  expect(
    f.db.select({ outcome: analysisRuns.outcome }).from(analysisRuns).all(),
  ).not.toContainEqual({ outcome: 'complete' })
})

it('E: moving a letter to the trash clears its release even after restore', async () => {
  const f = analysisFixture()
  setPolicy(f, 0, 0)
  const doc = f.seed(letters.info, { receivedAt })
  f.sqlite
    .exec(`INSERT INTO user_account (id, username, password_hash, display_name)
    VALUES (1, 'testkonto', 'synthetic-placeholder', 'Testkonto')`)
  f.setTime('2026-11-28T10:05:00.000Z')
  releaseForAnalysis(f.db, [{ id: doc.id, revision: f.shown(doc.id) }], f.now())
  expect(f.getDocument(doc.id)?.analysisReleasedAt).toBe(
    '2026-11-28T10:05:00.000Z',
  )

  expect(moveToTrash(f, [doc.id], 1, f.now())).toEqual({
    count: 1,
    analysing: [],
  })
  expect(restoreFromTrash(f, [doc.id])).toEqual({ count: 1 })
  await f.worker.runOnce()

  expect(f.fake.calls).toHaveLength(0)
  expect(f.getDocument(doc.id)).toMatchObject({
    deletedAt: null,
    analysisReleasedAt: null,
    analysisStatus: 'pending',
  })
})

it('H: checks the policy again after reading the PDF and before sending', async () => {
  const readPdf = vi.fn<typeof readDocumentPdf>(async (config, document) => {
    f.sqlite.exec('UPDATE ai_settings SET analysis_automatic = 0 WHERE id = 1')
    return readDocumentPdf(config, document)
  })
  const f = analysisFixture({ readPdf })
  setPolicy(f, 1, 0)
  const doc = f.seed(letters.info, { receivedAt })
  f.setTime('2026-11-28T10:05:00.000Z')
  f.fake.replies.push(message(letters.info.expected))

  await f.worker.runOnce()

  expect(readPdf).toHaveBeenCalledTimes(1)
  expect(f.fake.calls).toHaveLength(0)
  expect(f.getDocument(doc.id)).toMatchObject({
    analysisStatus: 'pending',
    analysisSentAt: null,
  })
})

it('H2: neither claims nor reads a letter that is not released', async () => {
  const readPdf = vi.fn<typeof readDocumentPdf>(readDocumentPdf)
  const f = analysisFixture({ readPdf })
  setPolicy(f, 1, 30)
  const waiting = f.seed(letters.info, { receivedAt })
  const manual = f.seed(letters.rechnung, { receivedAt })
  f.setTime('2026-11-28T10:10:00.000Z')

  await f.worker.runOnce()
  await f.worker.analyzeDocument(waiting.id)
  setPolicy(f, 0, 0)
  await f.worker.runOnce()
  await f.worker.analyzeDocument(manual.id)

  // The first check stops it before the letter is even read for sending.
  expect(readPdf).toHaveBeenCalledTimes(0)
  expect(f.fake.calls).toHaveLength(0)
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('pending')
  expect(f.getDocument(manual.id)?.analysisStatus).toBe('pending')
})

it('C7: an interrupted request uses up the click, so a restart sends nothing again', async () => {
  const f = analysisFixture()
  setPolicy(f, 0, 0)
  const doc = f.seed(letters.info, { receivedAt })
  f.setTime('2026-11-28T10:05:00.000Z')
  let fallbackReached = false
  f.fake.replies.push(
    (init) =>
      new Promise<Response>((resolve, reject) => {
        // Bound the wait even if the request is never cancelled.
        const fallback = setTimeout(() => {
          fallbackReached = true
          resolve(message(letters.info.expected)())
        }, 3_000)
        // Like fetch: a cancelled request fails.
        init?.signal?.addEventListener('abort', () => {
          clearTimeout(fallback)
          reject(new DOMException('The request was cancelled.', 'AbortError'))
        })
      }),
  )
  expect(
    releaseForAnalysis(
      f.db,
      [{ id: doc.id, revision: f.shown(doc.id) }],
      f.now(),
    ),
  ).toEqual([doc.id])

  const pass = f.worker.runOnce()
  for (let tries = 0; f.fake.calls.length === 0 && tries < 100; tries += 1)
    await new Promise((resolve) => setTimeout(resolve, 10))
  expect(f.fake.calls).toHaveLength(1)
  // The process ends while the request runs (as on a restart).
  await f.worker.stop()
  await pass
  expect(fallbackReached).toBe(false)

  const restarted = createAnalysisWorker({
    db: f.db,
    config: f.config,
    getExtractor: () => f.extractor,
    logger: { info: () => undefined },
    now: f.now,
  })
  try {
    restarted.start()
    await restarted.runOnce()
    expect(f.fake.calls).toHaveLength(1)
    expect(f.getDocument(doc.id)).toMatchObject({
      analysisStatus: 'error',
      analysisErrorCode: 'request_interrupted',
      analysisReleasedAt: null,
      analysisNextAttemptAt: null,
      analysisSentAt: '2026-11-28T10:05:00.000Z',
    })
    const options = { analysisConfigured: true, now: f.now() }
    expect(getDocument(f, doc.id, options)).toMatchObject({
      status: 'fehler',
      canRetry: true,
      sentToProvider: true,
      analysisError:
        'Die Analyse wurde nach Beginn der Übertragung unterbrochen. Der KI-Anbieter kann dafür bereits Kosten berechnet haben, auch wenn PostFuchs keinen Verbrauch gespeichert hat. Mit „Erneut versuchen“ sendest du den Brief noch einmal.',
    })

    // Turning automatic analysis back on does not approve a second send.
    f.fake.replies.push(message(letters.info.expected))
    setPolicy(f, 1, 0)
    expect(await restarted.runOnce()).toBe(0)
    expect(f.fake.calls).toHaveLength(1)

    setPolicy(f, 0, 0)
    expect(retryDocument(f, doc.id, f.shown(doc.id), options)).toBe('queued')
    expect(await restarted.runOnce()).toBe(1)
    expect(f.fake.calls).toHaveLength(2)
    expect(f.getDocument(doc.id)?.analysisStatus).toBe('complete')
  } finally {
    await restarted.stop()
  }
})

it('holds a request withdrawn after upload when its letter is restored from the trash', async () => {
  const f = analysisFixture()
  const doc = f.seed(letters.info, { receivedAt })
  f.sqlite
    .exec(`INSERT INTO user_account (id, username, password_hash, display_name)
    VALUES (1, 'testkonto', 'synthetic-placeholder', 'Testkonto')`)
  let trashed: ReturnType<typeof moveToTrash> | undefined
  f.setTime('2026-11-28T10:05:00.000Z')
  let aborted = false
  f.fake.replies.push(
    (init) =>
      new Promise<Response>((resolve, reject) => {
        const fallback = setTimeout(
          () => resolve(message(letters.info.expected)()),
          3_000,
        )
        init?.signal?.addEventListener('abort', () => {
          aborted = true
          clearTimeout(fallback)
          reject(new DOMException('Withdrawn', 'AbortError'))
        })
        trashed = moveToTrash(f, [doc.id], 1, f.now())
        f.worker.withdraw([doc.id])
      }),
    message(letters.info.expected),
  )

  await f.worker.runOnce()
  expect(aborted).toBe(true)
  expect(trashed).toEqual({ count: 1, analysing: [doc.id] })
  expect(restoreFromTrash(f, [doc.id])).toEqual({ count: 1 })
  await f.worker.runOnce()
  expect(f.fake.calls).toHaveLength(1)
  expect(f.getDocument(doc.id)).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'request_interrupted',
    analysisNextAttemptAt: null,
  })
  expect(
    retryDocument(f, doc.id, f.shown(doc.id), {
      analysisConfigured: true,
      now: f.now(),
    }),
  ).toBe('queued')
  await f.worker.runOnce()
  expect(f.fake.calls).toHaveLength(2)
  expect(f.getDocument(doc.id)?.analysisStatus).toBe('complete')
})

it('H3: sends nothing when the letter went to the trash while its PDF was read', async () => {
  const readPdf = vi.fn<typeof readDocumentPdf>(async (config, document) => {
    // Only the trash mark, without the status reset of the trash itself:
    // the checks right before sending must stop it on their own.
    f.sqlite
      .prepare('UPDATE document SET deleted_at = ? WHERE id = ?')
      .run('2026-11-28T10:05:00.000Z', doc.id)
    return readDocumentPdf(config, document)
  })
  const f = analysisFixture({ readPdf })
  const doc = f.seed(letters.info, { receivedAt })
  f.setTime('2026-11-28T10:05:00.000Z')
  f.fake.replies.push(message(letters.info.expected))

  await f.worker.runOnce()

  expect(readPdf).toHaveBeenCalledTimes(1)
  expect(f.fake.calls).toHaveLength(0)
  expect(f.getDocument(doc.id)).toMatchObject({
    analysisStatus: 'pending',
    analysisSentAt: null,
  })
})
