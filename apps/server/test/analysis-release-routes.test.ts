import { expect, it, onTestFinished, vi } from 'vitest'
import { readDocumentPdf } from '../src/analysis/read-pdf.js'
import { buildApp } from '../src/app.js'
import { Secret } from '../src/config.js'
import { analysisRuns } from '../src/db/schema.js'
import { refile } from '../src/folders/filing.js'
import { reprocessDocument } from '../src/ingestion/processor.js'
import { analysisFixture, dummyKey } from './analysis-fixture.js'
import { apiClient, shownAiSettings } from './api-client.js'
import {
  apiError,
  message,
  networkError,
  refusedConnection,
} from './fake-anthropic.js'
import { folderData } from './folders-fixture.js'
import { letters } from './letters/letters.js'

const receivedAt = '2026-11-28 10:00:00'

async function start(f = analysisFixture()) {
  f.setTime('2026-11-28T10:05:00.000Z')
  const app = buildApp(
    { ...f.config, anthropicApiKey: new Secret(dummyKey) },
    { enabled: false },
    { now: f.now, analysis: { fetch: f.fake.fetch, start: false } },
  )
  onTestFinished(() => app.close())
  const client = apiClient(app)
  await client.signUp('testkonto', 'synthetic-analysis-release-password-1')
  // Drives the queue on the same database, with the same clock as the routes.
  const clickAnalysis = async (
    id: number,
    action: 'analyze' | 'reanalyze' | 'retry',
  ) =>
    client.send('POST', `/api/documents/${id}/${action}`, {
      revision: f.shown(id),
      ...(action === 'reanalyze' && {
        settings: await shownAiSettings(client.send),
      }),
    })
  const releaseSelection = (ids: number[]) =>
    client.send('POST', '/api/documents/analyze', {
      letters: ids.map((id) => ({
        id,
        // A missing letter still needs a valid body to reach the gone check.
        revision: f.getDocument(id)?.analysisRevision ?? 0,
      })),
    })
  return { ...f, app, send: client.send, clickAnalysis, releaseSelection }
}

it('C5: bulk release sends only the two eligible letters and rejects invalid bodies', async () => {
  const f = await start()
  const settings = await f.send('PATCH', '/api/settings/ai/analysis', {
    automatic: false,
    delayMinutes: 0,
  })
  expect(settings.statusCode).toBe(200)
  const first = f.seed(letters.info, { receivedAt })
  const second = f.seed(letters.info, { receivedAt })
  const unselected = f.seed(letters.info, { receivedAt })
  const privateDoc = f.seed(letters.info, { receivedAt, source: 'privat' })
  f.fake.replies.push(
    message(letters.info.expected),
    message(letters.info.expected),
  )

  for (const payload of [
    { letters: [] },
    { letters: [{ id: 0, revision: 0 }] },
    { letters: [{ id: first.id, revision: -1 }] },
  ]) {
    const response = await f.send('POST', '/api/documents/analyze', payload)
    expect(response.statusCode).toBe(400)
  }
  await f.worker.runOnce()
  expect(f.fake.calls).toHaveLength(0)

  const response = await f.releaseSelection([
    first.id,
    second.id,
    privateDoc.id,
  ])
  expect(response.statusCode).toBe(200)
  await f.worker.runOnce()

  expect(f.getDocument(unselected.id)).toMatchObject({
    analysisStatus: 'pending',
    analysisReleasedAt: null,
  })
  expect(f.fake.calls).toHaveLength(2)
  expect(response.json<unknown>()).toEqual({
    queued: 2,
    queuedIds: [first.id, second.id],
    skipped: [{ id: privateDoc.id, reason: 'private' }],
  })
  expect(f.getDocument(first.id)?.analysisStatus).toBe('complete')
  expect(f.getDocument(second.id)?.analysisStatus).toBe('complete')
  expect(f.getDocument(privateDoc.id)).toMatchObject({
    analysisStatus: 'skipped',
    analysisReleasedAt: null,
    analysisSentAt: null,
  })
})

it('names every letter left out of a bulk release with its reason (#292)', async () => {
  const f = await start()
  const off = await f.send('PATCH', '/api/settings/ai/analysis', {
    automatic: false,
    delayMinutes: 0,
  })
  expect(off.statusCode).toBe(200)
  const waiting = f.seed(letters.info, { receivedAt })
  const trashed = f.seed(letters.info, {
    receivedAt,
    deletedAt: '2026-11-28T09:00:00.000Z',
  })
  const privateDoc = f.seed(letters.info, { receivedAt, source: 'privat' })
  const reading = f.seed(letters.info, { receivedAt, ocrStatus: 'pending' })
  const analyzed = f.seed(letters.info, {
    receivedAt,
    analysisStatus: 'complete',
  })
  const held = f.seed(letters.info, {
    receivedAt,
    ocrStatus: 'pending',
    heldPageCount: 40,
  })
  const unreadable = f.seed(letters.info, { receivedAt, ocrStatus: 'error' })
  const running = f.seed(letters.info, {
    receivedAt,
    analysisStatus: 'running',
  })
  const failed = f.seed(letters.info, { receivedAt, analysisStatus: 'error' })
  const trashedPrivate = f.seed(letters.info, {
    receivedAt,
    source: 'privat',
    deletedAt: '2026-11-28T09:00:00.000Z',
  })
  const unknown = trashedPrivate.id + 1000

  const response = await f.releaseSelection([
    unknown,
    analyzed.id,
    reading.id,
    privateDoc.id,
    trashed.id,
    waiting.id,
    held.id,
    unreadable.id,
    running.id,
    failed.id,
    trashedPrivate.id,
    // Asked for twice: counts once.
    waiting.id,
  ])

  expect(response.statusCode).toBe(200)
  expect(response.json<unknown>()).toEqual({
    queued: 1,
    queuedIds: [waiting.id],
    skipped: [
      { id: unknown, reason: 'gone' },
      { id: analyzed.id, reason: 'done' },
      { id: reading.id, reason: 'reading' },
      { id: privateDoc.id, reason: 'private' },
      { id: trashed.id, reason: 'gone' },
      { id: held.id, reason: 'too-many-pages' },
      { id: unreadable.id, reason: 'unreadable' },
      { id: running.id, reason: 'running' },
      { id: failed.id, reason: 'failed' },
      { id: trashedPrivate.id, reason: 'gone' },
    ],
  })
  for (const { id } of [
    trashed,
    privateDoc,
    reading,
    analyzed,
    held,
    unreadable,
    running,
    failed,
    trashedPrivate,
  ])
    expect(f.getDocument(id)?.analysisReleasedAt).toBeNull()
})

it('never releases a letter that became private after it was chosen', async () => {
  const f = await start()
  const off = await f.send('PATCH', '/api/settings/ai/analysis', {
    automatic: false,
    delayMinutes: 0,
  })
  expect(off.statusCode).toBe(200)
  const chosen = f.seed(letters.info, { receivedAt })
  const other = f.seed(letters.info, { receivedAt })
  // Chosen in the basket while it still waited; made private afterwards.
  const madePrivate = await f.send(
    'POST',
    `/api/documents/${chosen.id}/private`,
  )
  expect(madePrivate.statusCode).toBe(200)
  f.fake.replies.push(message(letters.info.expected))

  const response = await f.releaseSelection([chosen.id, other.id])
  await f.worker.runOnce()

  expect(response.json<unknown>()).toEqual({
    queued: 1,
    queuedIds: [other.id],
    skipped: [{ id: chosen.id, reason: 'private' }],
  })
  expect(f.fake.calls).toHaveLength(1)
  expect(f.getDocument(chosen.id)).toMatchObject({
    source: 'privat',
    analysisStatus: 'skipped',
    analysisReleasedAt: null,
    analysisSentAt: null,
  })
  expect(f.getDocument(other.id)?.analysisStatus).toBe('complete')
})

it('never releases a private letter even if it still waited for the analysis', async () => {
  const f = await start()
  const off = await f.send('PATCH', '/api/settings/ai/analysis', {
    automatic: false,
    delayMinutes: 0,
  })
  expect(off.statusCode).toBe(200)
  const privateDoc = f.seed(letters.info, { receivedAt })
  // Without the database's own guard, so the release's check stands alone.
  f.sqlite.exec(`DROP TRIGGER document_private_skip_analysis;
    DROP TRIGGER document_private_no_analysis;`)
  f.sqlite
    .prepare(
      "UPDATE document SET source = 'privat', analysis_status = 'pending' WHERE id = ?",
    )
    .run(privateDoc.id)

  const response = await f.releaseSelection([privateDoc.id])

  expect(response.json<unknown>()).toEqual({
    queued: 0,
    queuedIds: [],
    skipped: [{ id: privateDoc.id, reason: 'private' }],
  })
  expect(f.getDocument(privateDoc.id)).toMatchObject({
    source: 'privat',
    analysisStatus: 'pending',
    analysisReleasedAt: null,
  })
})

it('does not report a letter released before as started again', async () => {
  const f = await start()
  const off = await f.send('PATCH', '/api/settings/ai/analysis', {
    automatic: false,
    delayMinutes: 0,
  })
  expect(off.statusCode).toBe(200)
  const letter = f.seed(letters.info, { receivedAt })
  const other = f.seed(letters.info, { receivedAt })

  const first = await f.releaseSelection([letter.id])
  expect(first.json<unknown>()).toEqual({
    queued: 1,
    queuedIds: [letter.id],
    skipped: [],
  })
  // Still waiting for its turn (the worker has not run); clicked again later.
  f.setTime('2026-11-28T10:20:00.000Z')
  const second = await f.releaseSelection([letter.id, other.id])

  expect(second.json<unknown>()).toEqual({
    queued: 1,
    queuedIds: [other.id],
    skipped: [{ id: letter.id, reason: 'already-queued' }],
  })
  expect(f.getDocument(letter.id)).toMatchObject({
    analysisStatus: 'pending',
    analysisReleasedAt: '2026-11-28T10:05:00.000Z',
  })
  expect(f.getDocument(other.id)?.analysisReleasedAt).toBe(
    '2026-11-28T10:20:00.000Z',
  )
})

it('sends letters released in bulk and individually only after the billing retry succeeds', async () => {
  const f = await start()
  const trigger = f.seed(letters.info, { receivedAt })
  const worker = f.app.analysisWorker
  const success = message(letters.info.expected)
  f.fake.replies.push(apiError(402, 'billing_error'))
  expect(await worker.runOnce()).toBe(1)
  const off = await f.send('PATCH', '/api/settings/ai/analysis', {
    automatic: false,
    delayMinutes: 0,
  })
  expect(off.statusCode).toBe(200)
  expect(off.json<unknown>()).toMatchObject({
    analysisHold: { reason: 'billing', run: 1, retrying: false },
  })
  const bulk = f.seed(letters.info, { receivedAt: '2026-11-28 09:00:00' })
  const single = f.seed(letters.info, { receivedAt: '2026-11-28 09:30:00' })

  const released = await f.releaseSelection([bulk.id])
  expect(released.statusCode).toBe(200)
  expect(released.json<unknown>()).toEqual({
    queued: 1,
    queuedIds: [bulk.id],
    skipped: [],
  })
  const analyzed = await f.clickAnalysis(single.id, 'analyze')
  expect(analyzed.statusCode).toBe(200)
  expect(await worker.runOnce()).toBe(0)
  expect(f.fake.calls).toHaveLength(1)
  for (const id of [bulk.id, single.id]) {
    expect(f.getDocument(id)).toMatchObject({
      analysisStatus: 'pending',
      analysisReleasedAt: '2026-11-28T10:05:00.000Z',
      analysisSentAt: null,
    })
  }

  const retry = await f.send('POST', '/api/settings/ai/hold/retry', {
    run: 1,
    revision: f.shown(trigger.id),
  })
  expect(retry.statusCode).toBe(200)
  f.fake.replies.push(success)
  expect(await worker.runOnce()).toBe(1)
  expect(f.getDocument(trigger.id)?.analysisStatus).toBe('complete')
  expect(f.fake.calls).toHaveLength(2)
  const settings = await f.send('GET', '/api/settings/ai')
  expect(settings.json<unknown>()).toMatchObject({ analysisHold: null })

  f.fake.replies.push(success, success)
  expect(await worker.runOnce()).toBe(2)
  expect(f.fake.calls).toHaveLength(4)
  expect(f.getDocument(bulk.id)?.analysisStatus).toBe('complete')
  expect(f.getDocument(single.id)?.analysisStatus).toBe('complete')
})

it.each([
  {
    reason: 'request_format',
    reply: () =>
      Response.json(
        {
          type: 'error',
          error: {
            type: 'invalid_request_error',
            message: 'Schema is too complex for compilation.',
          },
        },
        { status: 400 },
      ),
    action: 'retry',
  },
  { reason: 'receipt_unknown', reply: networkError, action: 'analyze' },
] as const)(
  'keeps another letter waiting after a $action click during a $reason hold',
  async ({ reason, reply, action }) => {
    const f = await start()
    const trigger = f.seed(letters.info, { receivedAt })
    const worker = f.app.analysisWorker
    f.fake.replies.push(reply)
    expect(await worker.runOnce()).toBe(1)
    const settings = await f.send('GET', '/api/settings/ai')
    expect(settings.statusCode).toBe(200)
    expect(settings.json<unknown>()).toMatchObject({
      analysisHold: { reason, run: 1, retrying: false },
    })

    const clicked = f.seed(letters.info, {
      receivedAt,
      ...(action === 'retry'
        ? { analysisStatus: 'error', analysisErrorCode: 'server_error' }
        : {}),
    })
    const response = await f.clickAnalysis(clicked.id, action)
    expect(response.statusCode).toBe(200)
    expect(await worker.runOnce()).toBe(0)
    expect(f.fake.calls).toHaveLength(1)
    expect(f.getDocument(clicked.id)).toMatchObject({
      analysisStatus: 'pending',
      analysisReleasedAt: '2026-11-28T10:05:00.000Z',
      analysisSentAt: null,
    })

    expect(
      (
        await f.send('POST', '/api/settings/ai/hold/retry', {
          run: 1,
          revision: f.shown(trigger.id),
        })
      ).statusCode,
    ).toBe(200)
    const success = message(letters.info.expected)
    f.fake.replies.push(success, success)
    expect(await worker.runOnce()).toBe(2)
    expect(f.fake.calls).toHaveLength(3)
    expect(f.getDocument(trigger.id)?.analysisStatus).toBe('complete')
    expect(f.getDocument(clicked.id)?.analysisStatus).toBe('complete')
  },
)

it('D: marking a waiting letter private prevents sending and later analysis clicks', async () => {
  const f = await start()
  const doc = f.seed(letters.info, { receivedAt })
  const settings = await f.send('PATCH', '/api/settings/ai/analysis', {
    automatic: true,
    delayMinutes: 30,
  })
  expect(settings.statusCode).toBe(200)

  const response = await f.send('POST', `/api/documents/${doc.id}/private`)
  expect(response.statusCode).toBe(200)
  expect(response.json<unknown>()).toMatchObject({
    source: 'privat',
    analysisStatus: 'skipped',
    sentToProvider: false,
  })

  f.setTime('2026-11-29T10:05:00.000Z')
  await f.worker.runOnce()
  expect(f.fake.calls).toHaveLength(0)

  const analyze = await f.clickAnalysis(doc.id, 'analyze')
  expect(analyze.statusCode).toBe(409)
  expect(analyze.json().code).toBe('not-awaiting-analysis')
  const reanalyze = await f.clickAnalysis(doc.id, 'reanalyze')
  expect(reanalyze.statusCode).toBe(409)
  expect(reanalyze.json().code).toBe('private-letter')
  await f.worker.runOnce()
  expect(f.fake.calls).toHaveLength(0)
})

it('D2: the private route aborts the running provider request before replying', async () => {
  const f = await start()
  const doc = f.seed(letters.info, { receivedAt })
  let notifyStarted!: (signal: AbortSignal | null) => void
  const started = new Promise<AbortSignal | null>((resolve) => {
    notifyStarted = resolve
  })
  f.fake.replies.push(
    (init) =>
      new Promise<Response>((resolve, reject) => {
        const signal = init?.signal ?? null
        const fallback = setTimeout(() => {
          signal?.removeEventListener('abort', abort)
          resolve(message(letters.info.expected)())
        }, 3_000)
        function abort() {
          clearTimeout(fallback)
          reject(new DOMException('Abgebrochen', 'AbortError'))
        }
        signal?.addEventListener('abort', abort, { once: true })
        if (signal?.aborted) abort()
        notifyStarted(signal)
      }),
  )

  // Keep the worker's periodic source check paused, but the fallback real.
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  try {
    const running = f.app.analysisWorker.analyzeDocument(doc.id)
    try {
      const signal = await Promise.race([started, running.then(() => null)])
      expect(signal?.aborted).toBe(false)
      const response = await f.send('POST', `/api/documents/${doc.id}/private`)
      expect(response.statusCode).toBe(200)
      expect(signal?.aborted).toBe(true)
    } finally {
      await running
    }
  } finally {
    vi.useRealTimers()
  }
})

function withdraw(
  f: Awaited<ReturnType<typeof start>>,
  id: number,
  action: 'trash' | 'private',
) {
  return action === 'trash'
    ? f.send('POST', '/api/trash', { ids: [id] })
    : f.send('POST', `/api/documents/${id}/private`)
}

it.each(['trash', 'private'] as const)(
  'counts a transmission aborted by the %s action without holding other letters',
  async (action) => {
    const f = await start()
    const doc = f.seed(letters.info, { receivedAt })
    const waiting = f.seed(letters.info, { receivedAt })
    const success = message(letters.info.expected)
    let signal: AbortSignal | null | undefined
    f.fake.replies.push((init) => {
      signal = init?.signal
      return new Promise<Response>((resolve, reject) => {
        const fallback = setTimeout(() => resolve(success()), 3_000)
        signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(fallback)
            reject(new DOMException('Abgebrochen', 'AbortError'))
          },
          { once: true },
        )
      })
    })

    const worker = f.app.analysisWorker
    const running = worker.analyzeDocument(doc.id)
    try {
      await vi.waitFor(() => expect(f.fake.calls).toHaveLength(1))
      expect(f.getDocument(doc.id)?.analysisDispatch).toBe('sending')
      expect(signal?.aborted).toBe(false)
      expect((await withdraw(f, doc.id, action)).statusCode).toBe(200)
      expect(signal?.aborted).toBe(true)
    } finally {
      await running
    }

    expect(f.db.select().from(analysisRuns).all()).toMatchObject([
      {
        documentId: 1,
        outcome: 'discarded',
        errorCode: 'request_interrupted',
        usagePartial: true,
        provider: 'anthropic',
        model: 'claude-opus-5-5',
        inputTokens: null,
        outputTokens: null,
      },
    ])
    const settings = await f.send('GET', '/api/settings/ai')
    expect(settings.statusCode).toBe(200)
    expect(settings.json<unknown>()).toMatchObject({ analysisHold: null })
    expect(f.getDocument(waiting.id)?.analysisStatus).toBe('pending')

    f.fake.replies.push(success)
    expect(await worker.runOnce()).toBe(1)
    expect(f.fake.calls).toHaveLength(2)
    expect(f.getDocument(waiting.id)?.analysisStatus).toBe('complete')
  },
)

function pausedReader() {
  let finishReading!: () => void
  const reading = new Promise<void>((resolve) => {
    finishReading = resolve
  })
  const readPdf = vi.fn<typeof readDocumentPdf>(async (config, doc) => {
    await reading
    return readDocumentPdf(config, doc)
  })
  return { readPdf, finishReading }
}

it.each(['trash', 'private'] as const)(
  'records no analysis when the %s action stops preparation before sending',
  async (action) => {
    const { readPdf, finishReading } = pausedReader()
    const f = await start(analysisFixture({ readPdf }))
    const doc = f.seed(letters.info, { receivedAt })

    const running = f.worker.analyzeDocument(doc.id)
    try {
      await vi.waitFor(() => expect(readPdf).toHaveBeenCalledOnce())
      expect(f.getDocument(doc.id)?.analysisDispatch).toBe('preparing')
      expect((await withdraw(f, doc.id, action)).statusCode).toBe(200)
    } finally {
      finishReading()
      await running
    }
    expect(f.fake.calls).toHaveLength(0)
    expect(f.db.select().from(analysisRuns).all()).toEqual([])
  },
)

it('D3: marking a finished letter private keeps its summary and sending history', async () => {
  const f = await start()
  const doc = f.seed(letters.info, { receivedAt })
  f.fake.replies.push(
    message({
      ...letters.info.expected,
      summary: 'Erfundener Hinweis ohne Handlungsbedarf.',
    }),
  )
  await f.worker.runOnce()
  expect(f.fake.calls).toHaveLength(1)
  expect(f.getDocument(doc.id)?.analysisStatus).toBe('complete')

  const response = await f.send('POST', `/api/documents/${doc.id}/private`)
  expect(response.statusCode).toBe(200)
  expect(response.json<unknown>()).toMatchObject({
    sentToProvider: true,
    source: 'privat',
    summary: 'Erfundener Hinweis ohne Handlungsbedarf.',
  })
  await f.worker.runOnce()
  expect(f.fake.calls).toHaveLength(1)
})

it('D4: a letter analysed before the sending time was recorded says it was sent', async () => {
  const f = await start()
  // Analysed before #170: no analysis_sent_at, only the finished analysis.
  const analysed = f.seed(letters.info, {
    receivedAt,
    analysisStatus: 'complete',
    analyzedAt: '2026-11-20T09:00:00.000Z',
  })
  const never = f.seed(letters.rechnung, { receivedAt })
  f.sqlite
    .prepare(`UPDATE document SET analysis_sent_at = NULL WHERE id IN (?, ?)`)
    .run(analysed.id, never.id)

  // A run that failed on the PDF itself sent nothing.
  f.sqlite
    .prepare(
      `INSERT INTO analysis_run
         (document_id, started_at, finished_at, outcome, error_code)
       VALUES (?, '2026-11-20T09:00:00.000Z', '2026-11-20T09:00:01.000Z',
         'error', 'file_too_large')`,
    )
    .run(never.id)

  const response = await f.send('POST', `/api/documents/${analysed.id}/private`)
  expect(response.json<unknown>()).toMatchObject({ sentToProvider: true })
  const unsent = await f.send('GET', `/api/documents/${never.id}`)
  expect(unsent.json<unknown>()).toMatchObject({ sentToProvider: false })
})

it.each(['complete', 'error'] as const)(
  'D5: the private route stops analysis and keeps only hand filing (%s)',
  async (analysisStatus) => {
    const f = await start()
    const doc = f.seed(letters.info, {
      receivedAt,
      analysisStatus,
      analysisRevision: 4,
      analysisSentAt: '2026-11-28T10:04:30.000Z',
      ...(analysisStatus === 'error' && {
        analysisAttempts: 1,
        analysisErrorCode: 'rate_limit',
        analysisReleasedAt: '2026-11-28T10:04:00.000Z',
        analysisNextAttemptAt: '2026-11-28T10:05:30.000Z',
      }),
    })
    const folders = folderData(f)
    const handFolder = folders.folder('Haus')
    const aiFolder = folders.folder('Garten')
    folders.hand(doc.id, handFolder)
    folders.suggest(doc.id, aiFolder)
    refile(f.sqlite, folders.now)
    const suggestions = f.sqlite
      .prepare('SELECT document_id, tag_id FROM folder_suggestion')
      .raw()
    expect(suggestions.all()).toEqual([[doc.id, aiFolder]])
    expect(folders.links()).toEqual([
      [doc.id, handFolder, 'user', null, null],
      [doc.id, aiFolder, 'ai', 'ai', null],
    ])

    const response = await f.send('POST', `/api/documents/${doc.id}/private`)
    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({ sentToProvider: true })
    expect(f.getDocument(doc.id)).toMatchObject({
      source: 'privat',
      analysisStatus: 'skipped',
      analysisReleasedAt: null,
      analysisNextAttemptAt: null,
      analysisRevision: 5,
      analysisSentAt: '2026-11-28T10:04:30.000Z',
    })
    expect(suggestions.all()).toEqual([])
    expect(folders.links()).toEqual([[doc.id, handFolder, 'user', null, null]])

    const stale = await f.send('POST', `/api/documents/${doc.id}/reanalyze`, {
      settings: await shownAiSettings(f.send),
      revision: 4,
    })
    expect(stale.statusCode).toBe(409)
    expect(stale.json().code).toBe('changed-letter')
    f.setTime('2026-11-28T10:06:00.000Z')
    expect(await f.worker.runOnce()).toBe(0)
    expect(f.fake.calls).toHaveLength(0)
  },
)

it('leaves letters in the trash untouched by the private route', async () => {
  const f = await start()
  const doc = f.seed(letters.info, { receivedAt })
  expect(
    (await f.send('POST', '/api/trash', { ids: [doc.id] })).statusCode,
  ).toBe(200)
  const trashed = f.getDocument(doc.id)
  const response = await f.send('POST', `/api/documents/${doc.id}/private`)
  expect(response.statusCode).toBe(404)
  expect(response.json().code).toBe('in-trash')
  expect(f.getDocument(doc.id)).toEqual(trashed)
})

it('F: shows the waiting deadline, elapsed wait and manual release', async () => {
  const f = await start()
  const doc = f.seed(letters.info, { receivedAt })
  const url = `/api/documents/${doc.id}`
  f.setTime('2026-11-28T10:10:00.000Z')
  const automatic = await f.send('PATCH', '/api/settings/ai/analysis', {
    automatic: true,
    delayMinutes: 30,
  })
  expect(automatic.statusCode).toBe(200)

  const waiting = await f.send('GET', url)
  expect(waiting.statusCode).toBe(200)
  expect(waiting.json<unknown>()).toMatchObject({
    status: 'wartet',
    analysisWaitsUntil: '2026-11-28T10:30:00.000Z',
  })
  const list = await f.send('GET', '/api/documents')
  expect(list.statusCode).toBe(200)
  expect(list.json<unknown>()).toMatchObject({
    items: [{ id: 1, status: 'wartet' }],
  })
  await f.worker.runOnce()
  expect(f.fake.calls).toHaveLength(0)

  f.setTime('2026-11-28T10:30:00.000Z')
  const due = await f.send('GET', url)
  expect(due.statusCode).toBe(200)
  expect(due.json<unknown>()).toMatchObject({
    status: 'in-arbeit',
    analysisWaitsUntil: null,
  })

  const manual = await f.send('PATCH', '/api/settings/ai/analysis', {
    automatic: false,
    delayMinutes: 30,
  })
  expect(manual.statusCode).toBe(200)
  const withheld = await f.send('GET', url)
  expect(withheld.statusCode).toBe(200)
  expect(withheld.json<unknown>()).toMatchObject({
    status: 'nicht-analysiert',
    analysisWaitsUntil: null,
  })
  await f.worker.runOnce()
  expect(f.fake.calls).toHaveLength(0)

  const released = await f.clickAnalysis(doc.id, 'analyze')
  expect(released.statusCode).toBe(200)
  expect(released.json<unknown>()).toMatchObject({ status: 'in-arbeit' })
  f.fake.replies.push(message(letters.info.expected))
  await f.worker.runOnce()
  expect(f.fake.calls).toHaveLength(1)
})

const policyPath = '/api/settings/ai/analysis'

it('requires confirmation for an import still awaiting text recognition', async () => {
  const f = await start()
  const reading = f.seed(letters.info, { receivedAt, ocrStatus: 'running' })
  f.seed(letters.info, { receivedAt, ocrStatus: 'pending' })
  f.seed(letters.info, { receivedAt, ocrStatus: 'pending', heldPageCount: 52 })
  const off = await f.send('PATCH', policyPath, {
    automatic: false,
    delayMinutes: 10,
  })
  const refused = await f.send('PATCH', policyPath, {
    automatic: true,
    ifRevision: off.json().revision,
  })
  // Recognition finishes while the dialog is open. The delay still applies,
  // so the totals alone cannot tell the two previews apart.
  f.sqlite
    .prepare("UPDATE document SET ocr_status = 'complete' WHERE id = ?")
    .run(reading.id)
  const stale = await f.send('PATCH', policyPath, {
    automatic: true,
    ifWaiting: off.json().automaticRelease?.stamp,
  })
  f.setTime('2026-11-28T10:10:00.000Z')
  f.fake.replies.push(message(letters.info.expected))
  await f.worker.runOnce()
  expect(f.fake.calls).toHaveLength(0)
  expect(refused.statusCode).toBe(409)
  expect(stale.statusCode).toBe(409)
  expect(off.json().automaticRelease).toMatchObject({ dueNow: 0, dueLater: 2 })
  expect(stale.json().settings.automaticRelease).toMatchObject({
    dueNow: 0,
    dueLater: 2,
  })
})

it.each([
  {
    phase: 'preparing',
    status: 'pending',
    delayMinutes: 0,
    dueNow: 1,
    dueLater: 0,
  },
  {
    phase: 'preparing_retry',
    status: 'error',
    delayMinutes: 0,
    dueNow: 1,
    dueLater: 0,
  },
  {
    phase: 'preparing',
    status: 'pending',
    delayMinutes: 10,
    dueNow: 0,
    dueLater: 1,
  },
] as const)(
  'requires confirmation before reading finishes ($phase, $delayMinutes min)',
  async ({ phase, status, delayMinutes, dueNow, dueLater }) => {
    const { readPdf, finishReading } = pausedReader()
    const f = await start(analysisFixture({ readPdf }))
    const doc = f.seed(letters.info, {
      receivedAt,
      analysisStatus: status,
      ...(status === 'error' && {
        analysisErrorCode: 'rate_limit',
        analysisSentAt: '2026-11-28T10:01:00.000Z',
        analysisNextAttemptAt: '2026-11-28T10:04:00.000Z',
      }),
    })
    f.fake.replies.push(message(letters.info.expected))
    const running = f.worker.analyzeDocument(doc.id)
    try {
      await vi.waitFor(() => expect(readPdf).toHaveBeenCalledOnce())
      expect(f.getDocument(doc.id)?.analysisDispatch).toBe(phase)
      const off = await f.send('PATCH', policyPath, {
        automatic: false,
        delayMinutes,
      })
      expect.soft(off.json()).toMatchObject({
        analysis: { automatic: false },
        automaticRelease: { dueNow, dueLater },
      })
      const refused = await f.send('PATCH', policyPath, { automatic: true })
      expect.soft(refused.statusCode).toBe(409)
    } finally {
      finishReading()
      await running
    }
    expect(f.fake.calls.length).toBe(0)
    expect(f.getDocument(doc.id)?.analysisStatus).toBe(status)
    const preview = await f.send('GET', '/api/settings/ai')
    const accepted = await f.send('PATCH', policyPath, {
      automatic: true,
      ifWaiting: preview.json().automaticRelease.stamp,
    })
    expect(accepted.statusCode).toBe(200)
    if (delayMinutes === 10) {
      expect(await f.worker.runOnce()).toBe(0)
      f.setTime('2026-11-28T10:10:00.000Z')
    }
    expect(await f.worker.runOnce()).toBe(1)
    expect(f.fake.calls.length).toBe(1)
  },
)

it('does not count a clicked letter again during preparation or sending', async () => {
  const { readPdf, finishReading } = pausedReader()
  const f = await start(analysisFixture({ readPdf }))
  const doc = f.seed(letters.info, { receivedAt })
  expect((await f.clickAnalysis(doc.id, 'analyze')).statusCode).toBe(200)
  let finishSending!: () => void
  const sending = new Promise<void>((resolve) => {
    finishSending = resolve
  })
  f.fake.replies.push(async () => {
    await sending
    return message(letters.info.expected)()
  })
  const running = f.worker.analyzeDocument(doc.id)
  try {
    await vi.waitFor(() => expect(readPdf).toHaveBeenCalledOnce())
    expect(f.getDocument(doc.id)?.analysisDispatch).toBe('preparing')
    const off = await f.send('PATCH', policyPath, { automatic: false })
    expect(off.statusCode).toBe(200)
    expect(off.json()).not.toHaveProperty('automaticRelease')
    finishReading()
    await vi.waitFor(() => expect(f.fake.calls.length).toBe(1))
    expect(f.getDocument(doc.id)).toMatchObject({
      analysisDispatch: 'sending',
      analysisReleasedAt: null,
    })
    const preview = await f.send('GET', '/api/settings/ai')
    expect(preview.json()).not.toHaveProperty('automaticRelease')
    const enabled = await f.send('PATCH', policyPath, { automatic: true })
    expect(enabled.statusCode).toBe(200)
  } finally {
    finishReading()
    finishSending()
    await running
  }
  expect(f.fake.calls.length).toBe(1)
  expect(f.getDocument(doc.id)?.analysisStatus).toBe('complete')
})

it('rejects approval if the provider changed after the preview', async () => {
  const f = await start()
  f.seed(letters.info, { receivedAt })
  const off = await f.send('PATCH', policyPath, { automatic: false })
  const changed = await f.send('PATCH', '/api/settings/ai', {
    activeProvider: 'openai',
  })
  expect(changed.statusCode).toBe(200)
  const stale = await f.send('PATCH', policyPath, {
    automatic: true,
    ifWaiting: off.json().automaticRelease.stamp,
  })
  expect(stale.statusCode).toBe(409)
  expect(stale.json()).toMatchObject({
    code: 'analysis-release-changed',
    settings: {
      activeProvider: 'openai',
      analysis: { automatic: false },
      automaticRelease: { dueNow: 1, dueLater: 0 },
    },
  })
  expect(await f.worker.runOnce()).toBe(0)
  expect(f.fake.calls.length).toBe(0)
})

it('requires approval for newly eligible letters, using arrival and retry times', async () => {
  const f = await start()
  const due = f.seed(letters.info, { receivedAt, legacy: true })
  const later = f.seed(letters.info, { receivedAt: '2026-11-28 10:03:00' })
  const retry = f.seed(letters.info, {
    receivedAt,
    analysisStatus: 'error',
    analysisErrorCode: 'rate_limit',
    analysisNextAttemptAt: '2026-11-28T10:06:00.000Z',
  })
  const terminal = f.seed(letters.info, {
    receivedAt,
    analysisStatus: 'error',
    analysisErrorCode: 'receipt_unknown',
    analysisNextAttemptAt: '2026-11-28T10:00:00.000Z',
  })
  f.seed(letters.info, { receivedAt, source: 'privat' })
  f.seed(letters.info, { receivedAt, deletedAt: '2026-11-28T10:02:00.000Z' })
  f.seed(letters.info, { receivedAt, ocrStatus: 'pending', heldPageCount: 52 })
  f.seed(letters.info, { receivedAt, analysisStatus: 'complete' })
  const clicked = f.seed(letters.info, { receivedAt })
  const off = await f.send('PATCH', policyPath, { automatic: false })
  expect(off.statusCode).toBe(200)
  expect((await f.clickAnalysis(clicked.id, 'analyze')).statusCode).toBe(200)
  const prepared = await f.send('PATCH', policyPath, {
    delayMinutes: 5,
    ifAutomatic: false,
  })
  expect(prepared.statusCode).toBe(200)
  expect(prepared.json()).toMatchObject({
    analysis: { automatic: false, delayMinutes: 5 },
    waitingDocuments: 3,
    automaticRelease: { dueNow: 1, dueLater: 2 },
  })
  const refused = await f.send('PATCH', policyPath, { automatic: true })
  expect(refused.statusCode).toBe(409)
  expect(refused.json()).toMatchObject({
    code: 'analysis-release-changed',
    settings: { revision: 2, analysis: { automatic: false } },
  })
  f.fake.replies.push(message(letters.info.expected))
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.getDocument(clicked.id)?.analysisStatus).toBe('complete')
  expect(f.getDocument(due.id)?.analysisStatus).toBe('pending')
  expect(f.fake.calls).toHaveLength(1)

  const enabled = await f.send('PATCH', policyPath, {
    automatic: true,
    ifWaiting: prepared.json().automaticRelease.stamp,
  })
  expect(enabled.statusCode).toBe(200)
  expect(enabled.json()).not.toHaveProperty('automaticRelease')
  f.fake.replies.push(message(letters.info.expected))
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.getDocument(due.id)?.analysisStatus).toBe('complete')
  expect(f.getDocument(later.id)?.analysisStatus).toBe('pending')
  expect(f.fake.calls).toHaveLength(2)

  // Reprocessing keeps the analysis errors. Only the scheduled retry can
  // go out after OCR, even though both stored retry dates have passed.
  for (const letter of [retry, terminal])
    expect(reprocessDocument(f.db, letter.id, f.now())).toBe('queued')
  f.setTime('2026-11-28T10:09:00.000Z')
  const preview = await f.send('PATCH', policyPath, { automatic: false })
  expect(preview.json().automaticRelease).toMatchObject({
    dueNow: 1,
    dueLater: 1,
  })
})

it('rejects a stale confirmation even when a different letter gives the same count', async () => {
  const f = await start()
  const first = f.seed(letters.info, { receivedAt })
  const off = await f.send('PATCH', policyPath, { automatic: false })
  expect(off.json().automaticRelease).toEqual({
    dueNow: 1,
    dueLater: 0,
    stamp: expect.stringMatching(/^[a-f0-9]{64}$/u),
  })
  expect(
    (await f.send('POST', `/api/documents/${first.id}/private`)).statusCode,
  ).toBe(200)
  const other = f.seed(letters.info, { receivedAt })
  const stale = await f.send('PATCH', policyPath, {
    automatic: true,
    ifWaiting: off.json().automaticRelease.stamp,
  })
  expect(stale.statusCode).toBe(409)
  expect(stale.json()).toMatchObject({
    code: 'analysis-release-changed',
    settings: { revision: 1, automaticRelease: { dueNow: 1, dueLater: 0 } },
  })
  expect(await f.worker.runOnce()).toBe(0)
  expect(f.fake.calls).toHaveLength(0)

  expect(
    (await f.send('POST', `/api/documents/${other.id}/private`)).statusCode,
  ).toBe(200)
  const removed = await f.send('PATCH', policyPath, {
    automatic: true,
    ifWaiting: stale.json().settings.automaticRelease.stamp,
  })
  expect(removed.statusCode).toBe(409)
  expect(removed.json().settings.analysis.automatic).toBe(false)
  expect(removed.json().settings).not.toHaveProperty('automaticRelease')
  const empty = await f.send('PATCH', policyPath, { automatic: true })
  expect(empty.statusCode).toBe(200)
  expect(await f.worker.runOnce()).toBe(0)
})

it('keeps automatic analysis off when another tab shortened the delay with no letters waiting', async () => {
  const f = await start()
  const shown = await f.send('PATCH', policyPath, {
    automatic: false,
    delayMinutes: 30,
  })
  expect(shown.json()).not.toHaveProperty('automaticRelease')
  const changed = await f.send('PATCH', policyPath, { delayMinutes: 0 })
  expect(changed.statusCode).toBe(200)

  const stale = await f.send('PATCH', policyPath, {
    automatic: true,
    ifRevision: shown.json().revision,
  })
  expect(stale.statusCode).toBe(409)
  expect(stale.json()).toMatchObject({
    code: 'analysis-release-changed',
    settings: { revision: 2, analysis: { automatic: false, delayMinutes: 0 } },
  })
  const current = await f.send('PATCH', policyPath, {
    automatic: true,
    ifRevision: stale.json().settings.revision,
  })
  expect(current.statusCode).toBe(200)
  expect(current.json().analysis).toEqual({ automatic: true, delayMinutes: 0 })
})

it('checks the saved delay and time boundary again, then accepts the current confirmation', async () => {
  const f = await start()
  const empty = await f.send('PATCH', policyPath, { automatic: false })
  expect(empty.json()).not.toHaveProperty('automaticRelease')
  f.seed(letters.info, { receivedAt })
  const added = await f.send('PATCH', policyPath, { automatic: true })
  expect(added.statusCode).toBe(409)
  const changed = await f.send('PATCH', policyPath, { delayMinutes: 10 })
  expect(changed.json().automaticRelease).toMatchObject({
    dueNow: 0,
    dueLater: 1,
  })
  const oldDelay = await f.send('PATCH', policyPath, {
    automatic: true,
    ifWaiting: added.json().settings.automaticRelease.stamp,
  })
  expect(oldDelay.statusCode).toBe(409)
  f.setTime('2026-11-28T10:10:00.000Z')
  const elapsed = await f.send('PATCH', policyPath, {
    automatic: true,
    ifWaiting: changed.json().automaticRelease.stamp,
  })
  expect(elapsed.statusCode).toBe(409)
  expect(elapsed.json().settings.automaticRelease).toMatchObject({
    dueNow: 1,
    dueLater: 0,
  })
  expect(await f.worker.runOnce()).toBe(0)
  f.setTime('2026-11-28T10:10:03.000Z')
  const accepted = await f.send('PATCH', policyPath, {
    automatic: true,
    ifWaiting: elapsed.json().settings.automaticRelease.stamp,
  })
  expect(accepted.statusCode).toBe(200)
  const stale = await f.send('PATCH', policyPath, {
    delayMinutes: 0,
    ifAutomatic: false,
  })
  expect(stale.statusCode).toBe(409)
  expect(stale.json().settings.analysis).toEqual({
    automatic: true,
    delayMinutes: 10,
  })
})

it('G: stores analysis settings and rejects invalid policy values', async () => {
  const f = await start()
  const response = await f.send('PATCH', '/api/settings/ai/analysis', {
    automatic: false,
    delayMinutes: 15,
  })
  expect(response.statusCode).toBe(200)

  for (const payload of [
    { automatic: true, delayMinutes: -1 },
    { automatic: true, delayMinutes: 10081 },
    { automatic: true, delayMinutes: 1.5 },
    { automatic: 'nein', delayMinutes: 0 },
    { automatic: true, ifWaiting: 'short' },
    { automatic: false, ifWaiting: 'a'.repeat(64) },
    { automatic: true, ifAutomatic: false },
    { ifAutomatic: false },
    {},
  ]) {
    const invalid = await f.send('PATCH', '/api/settings/ai/analysis', payload)
    expect(invalid.statusCode).toBe(400)
    expect(invalid.json().code).toBe('invalid-input')
  }

  const settings = await f.send('GET', '/api/settings/ai')
  expect(settings.statusCode).toBe(200)
  expect(settings.json<unknown>()).toMatchObject({
    analysis: { automatic: false, delayMinutes: 15 },
  })
})

it.each([
  {
    reason: 'a rejected rate limit',
    reply: apiError(429, 'rate_limit_error'),
    manual:
      'Der KI-Anbieter nimmt gerade keine weiteren Anfragen an. Starte die Analyse später mit „Erneut versuchen“.',
    automatic:
      'Der KI-Anbieter nimmt gerade keine weiteren Anfragen an. PostFuchs versucht es später erneut.',
  },
  {
    reason: 'an uncertain delivery',
    reply: networkError,
    manual:
      'Es ist unklar, ob der KI-Anbieter den Brief erhalten hat. Dabei können bereits Kosten entstanden sein. Mit „Erneut versuchen“ sendest du den Brief noch einmal.',
    automatic:
      'Es ist unklar, ob der KI-Anbieter den Brief erhalten hat. Dabei können bereits Kosten entstanden sein. Mit „Erneut versuchen“ sendest du den Brief noch einmal.',
  },
  {
    reason: 'a refused connection',
    reply: refusedConnection,
    manual:
      'PostFuchs konnte keine Verbindung zum KI-Anbieter aufbauen. Der Brief ist nicht angekommen. Hast du die Analyse per Klick gestartet, versucht PostFuchs es später von selbst erneut; sonst startest du sie mit „Erneut versuchen“.',
    automatic:
      'PostFuchs konnte keine Verbindung zum KI-Anbieter aufbauen. Der Brief ist nicht angekommen. PostFuchs versucht es später von selbst erneut.',
  },
  {
    reason: 'an overloaded provider (HTTP 529)',
    reply: apiError(529, 'overloaded_error'),
    manual:
      'Der KI-Anbieter ist gerade überlastet und hat den Brief nicht angenommen. Hast du die Analyse per Klick gestartet, versucht PostFuchs es später von selbst erneut; sonst startest du sie mit „Erneut versuchen“.',
    automatic:
      'Der KI-Anbieter ist gerade überlastet und hat den Brief nicht angenommen. PostFuchs versucht es später von selbst erneut.',
  },
])(
  'I: explains retries after $reason with and without automatic analysis',
  async ({ reply, manual, automatic }) => {
    const f = await start()
    const doc = f.seed(letters.info, { receivedAt })
    f.setTime('2026-11-28T10:10:00.000Z')
    const off = await f.send('PATCH', '/api/settings/ai/analysis', {
      automatic: false,
      delayMinutes: 0,
    })
    expect(off.statusCode).toBe(200)
    expect((await f.clickAnalysis(doc.id, 'analyze')).statusCode).toBe(200)
    f.fake.replies.push(reply)
    await f.worker.runOnce()
    expect(f.fake.calls).toHaveLength(1)

    const failed = await f.send('GET', `/api/documents/${doc.id}`)
    expect(failed.json<unknown>()).toMatchObject({
      status: 'fehler',
      analysisError: manual,
      canRetry: true,
    })

    const settings = await f.send('GET', '/api/settings/ai')
    const change = await f.send('PATCH', policyPath, {
      automatic: true,
      delayMinutes: 0,
      ifWaiting: settings.json().automaticRelease?.stamp,
    })
    expect(change.statusCode).toBe(200)
    const enabled = await f.send('GET', `/api/documents/${doc.id}`)
    expect(enabled.json<unknown>()).toMatchObject({
      analysisError: automatic,
      canRetry: true,
    })
  },
)
