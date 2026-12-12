import {
  appendFileSync,
  linkSync,
  readFileSync,
  renameSync,
  truncateSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import type { AiSettings } from '@postfuchs/shared'
import { eq } from 'drizzle-orm'
import type { LightMyRequestResponse } from 'fastify'
import { expect, it, onTestFinished, vi } from 'vitest'
import { buildApp } from '../src/app.js'
import type { openDatabase } from '../src/database.js'
import { clickKeepingErrors } from '../src/analysis/queue.js'
import { analysisErrorCodes } from '../src/analysis/errors.js'
import { analysisRuns, documents } from '../src/db/schema.js'
import { reanalyzeDocument, retryDocument } from '../src/documents/queries.js'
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
const replacementKey = 'sk-ant-erfunden-Linde5Farn6-C3D4'
const invalidInput = 'Bitte überprüfe deine Eingaben.'
const outdatedPage = 'PostFuchs wurde aktualisiert. Bitte lade die Seite neu.'
const keyChanged =
  'Der Schlüssel wurde inzwischen geändert, deshalb hat PostFuchs nichts gelöscht. Sieh dir den neuen Stand an und lösche ihn bei Bedarf noch einmal.'
const holdChanged =
  'Der Stand der Analyse hat sich inzwischen geändert, deshalb hat PostFuchs keinen Brief geschickt. Sieh dir den neuen Stand an, bevor du es erneut versuchst.'
const holdNotReleased =
  'Der Brief kann gerade nicht geschickt werden, zum Beispiel weil sein Text noch einmal gelesen wird. PostFuchs hat ihn nicht geschickt. Versuch es später noch einmal.'

type Fixture = ReturnType<typeof analysisFixture>

async function start(f = analysisFixture()) {
  const logs: string[] = []
  const app = buildApp(
    { ...f.config, logLevel: 'trace' },
    { enabled: false },
    {
      now: f.now,
      analysis: { fetch: f.fake.fetch, start: false },
      logStream: new Writable({
        write(chunk, _encoding, done) {
          logs.push(String(chunk))
          done()
        },
      }),
    },
  )
  onTestFinished(() => app.close())
  const client = apiClient(app)
  await client.signUp('testkonto', 'synthetic-revision-password-1')
  return { app, send: client.send, logs }
}

function settings(response: LightMyRequestResponse) {
  expect(response.statusCode).toBe(200)
  return response.json<AiSettings>()
}

function expectError(
  response: LightMyRequestResponse,
  status: number,
  message: string,
  code: string,
) {
  expect(response.statusCode).toBe(status)
  expect(response.json<unknown>()).toEqual({
    message,
    code,
  })
}

/**
 * A refused delete or retry (409): the message and the state the refusal was
 * decided on, nothing else.
 */
function expectConflict(
  response: LightMyRequestResponse,
  message: string,
  code: string,
  state: Record<string, unknown>,
) {
  expect(response.statusCode).toBe(409)
  const body = response.json<Record<string, unknown>>()
  expect(Object.keys(body)).toEqual(['settings', 'code', 'message'])
  expect(body).toMatchObject({ message, code, settings: state })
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

function seedHold(
  f: Fixture,
  reason:
    'billing' | 'request_format' | 'receipt_unknown' | 'request_interrupted',
) {
  const letter = f.seed(letters.info, {
    analysisStatus: 'error',
    analysisAttempts: 1,
    analysisErrorCode: reason,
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

it('increments the revision once for each settings write and keeps it for reads, errors and retries', async () => {
  const f = analysisFixture()
  const { send } = await start(f)
  expect(settings(await send('GET', settingsUrl)).revision).toBe(0)
  expect(settings(await send('GET', settingsUrl)).revision).toBe(0)

  const model = await send('PATCH', settingsUrl, {
    models: { openai: 'gpt-6.2-astra' },
  })
  expect(settings(model).revision).toBe(1)
  expect(settings(await send('GET', settingsUrl)).revision).toBe(1)

  const policy = await send('PATCH', `${settingsUrl}/analysis`, {
    automatic: false,
    delayMinutes: 15,
  })
  expect(settings(policy).revision).toBe(2)
  expect(settings(await send('GET', settingsUrl)).revision).toBe(2)

  const saved = await send('PUT', keyUrl, { apiKey: firstKey })
  expect(settings(saved).revision).toBe(3)
  expect(settings(await send('GET', settingsUrl)).revision).toBe(3)

  expectError(
    await send('PATCH', settingsUrl, {}),
    400,
    invalidInput,
    'invalid-input',
  )
  expect(settings(await send('GET', settingsUrl)).revision).toBe(3)
  expectConflict(
    await send('DELETE', `${keyUrl}?ifKey=2`),
    keyChanged,
    'ai-key-changed',
    {
      revision: 3,
    },
  )
  expect(settings(await send('GET', settingsUrl)).revision).toBe(3)

  const deleted = await send('DELETE', `${keyUrl}?ifKey=3`)
  expect(settings(deleted)).toMatchObject({
    revision: 4,
    providers: {
      anthropic: { keyRevision: 4, keySource: null, keyHint: null },
      openai: { keyRevision: 0 },
    },
  })
  expect(settings(await send('GET', settingsUrl))).toMatchObject({
    revision: 4,
    providers: {
      anthropic: { keyRevision: 4, keySource: null, keyHint: null },
    },
  })

  const letter = seedHold(f, 'billing')
  const retried = await send('POST', retryUrl, {
    run: 1,
    revision: f.shown(letter),
  })
  expect(settings(retried).revision).toBe(4)
  expect(settings(await send('GET', settingsUrl)).revision).toBe(4)
  expect(f.getDocument(letter)?.analysisStatus).toBe('pending')
})

it('records the revision of the key write only for that provider and keeps it after a model change', async () => {
  const { send } = await start()
  expect(settings(await send('GET', settingsUrl))).toMatchObject({
    revision: 0,
    providers: { anthropic: { keyRevision: 0 }, openai: { keyRevision: 0 } },
  })

  const policy = await send('PATCH', `${settingsUrl}/analysis`, {
    automatic: false,
  })
  expect(settings(policy).revision).toBe(1)
  const saved = await send('PUT', keyUrl, { apiKey: firstKey })
  expect(settings(saved)).toMatchObject({
    revision: 2,
    providers: { anthropic: { keyRevision: 2 }, openai: { keyRevision: 0 } },
  })

  const model = await send('PATCH', settingsUrl, {
    models: { anthropic: 'claude-sonnet-5-5' },
  })
  expect(settings(model)).toMatchObject({
    revision: 3,
    providers: { anthropic: { keyRevision: 2 }, openai: { keyRevision: 0 } },
  })
})

it('keeps a replacement key on a stale delete, accepts any, and never returns or logs either key', async () => {
  const { app, send, logs } = await start()
  const saved = await send('PUT', keyUrl, { apiKey: firstKey })
  expect(settings(saved)).toMatchObject({
    revision: 1,
    providers: {
      anthropic: { keyRevision: 1, keySource: 'settings', keyHint: 'A1B2' },
    },
  })
  const replaced = await send('PUT', keyUrl, { apiKey: replacementKey })
  expect(settings(replaced)).toMatchObject({
    revision: 2,
    providers: {
      anthropic: { keyRevision: 2, keySource: 'settings', keyHint: 'C3D4' },
    },
  })

  const stale = await send('DELETE', `${keyUrl}?ifKey=1`)
  expectConflict(stale, keyChanged, 'ai-key-changed', {
    providers: {
      anthropic: { keyRevision: 2, keySource: 'settings', keyHint: 'C3D4' },
    },
  })
  const retained = await send('GET', settingsUrl)
  expect(settings(retained)).toMatchObject({
    revision: 2,
    providers: {
      anthropic: { keyRevision: 2, keySource: 'settings', keyHint: 'C3D4' },
    },
  })

  const deleted = await send('DELETE', `${keyUrl}?ifKey=any`)
  expect(settings(deleted)).toMatchObject({
    revision: 3,
    providers: {
      anthropic: { keyRevision: 3, keySource: null, keyHint: null },
    },
  })
  await app.close()
  const output = [
    saved.body,
    replaced.body,
    stale.body,
    retained.body,
    deleted.body,
    ...logs,
  ].join('\n')
  for (const key of [firstKey, replacementKey]) {
    expect(output).not.toContain(key)
    expect(output).not.toContain(key.slice(0, 20))
  }
})

it.each([
  ['', 409, outdatedPage, 'outdated-page'],
  ['?ifKey=abc', 400, invalidInput, 'invalid-input'],
  ['?ifKey=-1', 400, invalidInput, 'invalid-input'],
  ['?ifKey=01', 400, invalidInput, 'invalid-input'],
  ['?ifKey=1.5', 400, invalidInput, 'invalid-input'],
  ['?ifKey=1&ifKey=1', 400, invalidInput, 'invalid-input'],
  ['?ifKey=1&extra=1', 400, invalidInput, 'invalid-input'],
] as const)(
  'rejects a key deletion with query %j and preserves the key',
  async (...[query, status, message, code]) => {
    const { send } = await start()
    expect(
      settings(await send('PUT', keyUrl, { apiKey: firstKey })).revision,
    ).toBe(1)
    expectError(
      await send('DELETE', `${keyUrl}${query}`),
      status,
      message,
      code,
    )
    expect(settings(await send('GET', settingsUrl))).toMatchObject({
      revision: 1,
      providers: {
        anthropic: { keyRevision: 1, keySource: 'settings', keyHint: 'A1B2' },
      },
    })
  },
)

it('reports the billing run and ignores a repeated retry while the letter is still queued', async () => {
  const f = analysisFixture()
  const setTime = useSettingsClock(f)
  const { send } = await start(f)
  const letter = seedHold(f, 'billing')
  expect(settings(await send('GET', settingsUrl)).analysisHold).toEqual({
    reason: 'billing',
    run: 1,
    retrying: false,
    revision: 0,
  })

  const retried = await send('POST', retryUrl, {
    run: 1,
    revision: f.shown(letter),
  })
  expect(settings(retried).analysisHold).toEqual({
    reason: 'billing',
    run: 1,
    retrying: true,
    revision: 1,
  })
  const released = {
    analysisStatus: 'pending',
    analysisReleasedAt: '2026-11-21T10:00:00.000Z',
    analysisSentAt: null,
  }
  expect(f.getDocument(letter)).toMatchObject(released)

  setTime('2026-11-21T10:05:00.000Z')
  const repeat = await send('POST', retryUrl, {
    run: 1,
    revision: f.shown(letter),
  })
  expect(settings(repeat).analysisHold).toEqual({
    reason: 'billing',
    run: 1,
    retrying: true,
    revision: 2,
  })
  expect(f.getDocument(letter)).toMatchObject(released)
})

it('reports a retry in progress and does not release the running letter again, but changes its state', async () => {
  const f = analysisFixture()
  const setTime = useSettingsClock(f)
  const { app, send } = await start(f)
  const letter = seedHold(f, 'billing')
  expect(
    (await send('POST', retryUrl, { run: 1, revision: f.shown(letter) }))
      .statusCode,
  ).toBe(200)

  // SQLite's CURRENT_TIMESTAMP uses its own clock. Start with an older
  // timestamp so the retry always changes it, even within the same second.
  const previousUpdate = '2000-01-01 00:00:00'
  f.db
    .update(documents)
    .set({ analysisStatus: 'running', updatedAt: previousUpdate })
    .where(eq(documents.id, letter))
    .run()
  const before = f.getDocument(letter)
  expect(before).toMatchObject({
    analysisStatus: 'running',
    updatedAt: previousUpdate,
    analysisReleasedAt: '2026-11-21T10:00:00.000Z',
    analysisRevision: 1,
  })
  expect(settings(await send('GET', settingsUrl)).analysisHold).toEqual({
    reason: 'billing',
    run: 1,
    retrying: true,
    revision: 1,
  })
  const resume = vi.spyOn(app.analysisWorker, 'resume')
  onTestFinished(() => resume.mockRestore())
  setTime('2026-11-21T10:05:00.000Z')
  const repeat = await send('POST', retryUrl, {
    run: 1,
    revision: f.shown(letter),
  })
  expect(settings(repeat).analysisHold).toEqual({
    reason: 'billing',
    run: 1,
    retrying: true,
    revision: 2,
  })
  expect(resume).not.toHaveBeenCalled()
  // Only the revision and the automatic update timestamp may change.
  const after = f.getDocument(letter)
  expect(after).toEqual({
    ...before,
    analysisRevision: 2,
    updatedAt: expect.any(String),
  })
  expect(after?.updatedAt).not.toBe(previousUpdate)
})

it('rejects a click for the previous run after the provider rejects the letter again', async () => {
  const f = analysisFixture()
  const { app, send } = await start(f)
  expect(
    settings(await send('PUT', keyUrl, { apiKey: firstKey })).revision,
  ).toBe(1)
  const letter = seedHold(f, 'billing')
  expect(
    (await send('POST', retryUrl, { run: 1, revision: f.shown(letter) }))
      .statusCode,
  ).toBe(200)
  f.fake.replies.push(apiError(402, 'billing_error'))
  expect(await app.analysisWorker.runOnce()).toBe(1)
  expect(f.fake.calls).toHaveLength(1)
  expect(settings(await send('GET', settingsUrl)).analysisHold).toEqual({
    reason: 'billing',
    run: 2,
    retrying: false,
    revision: 1,
  })
  const before = f.getDocument(letter)
  expect(before).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'billing',
  })

  f.setTime('2026-11-21T10:05:00.000Z')
  expectConflict(
    await send('POST', retryUrl, { run: 1, revision: f.shown(letter) }),
    holdChanged,
    'analysis-hold-changed',
    {
      analysisHold: { reason: 'billing', run: 2, retrying: false },
    },
  )
  expect(f.getDocument(letter)).toEqual(before)
})

it('rejects a retry when there is no hold', async () => {
  const f = analysisFixture()
  const { send } = await start(f)
  const letter = f.seed(letters.info, {
    analysisStatus: 'error',
    analysisErrorCode: 'bad_request',
  })
  expect(settings(await send('GET', settingsUrl)).analysisHold).toBeNull()
  expectConflict(
    await send('POST', retryUrl, { run: 1, revision: f.shown(letter.id) }),
    holdChanged,
    'analysis-hold-changed',
    {
      analysisHold: null,
    },
  )
  expect(f.getDocument(letter.id)).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'bad_request',
    analysisReleasedAt: null,
  })
})

it.each([
  [undefined, 409, outdatedPage, 'outdated-page'],
  [{}, 409, outdatedPage, 'outdated-page'],
  // A page from before #293 names the hold but not its letter's revision.
  [{ run: 1 }, 409, outdatedPage, 'outdated-page'],
  [{ run: 'x', revision: 0 }, 400, invalidInput, 'invalid-input'],
  [{ run: 0, revision: 0 }, 400, invalidInput, 'invalid-input'],
  [{ run: -1, revision: 0 }, 400, invalidInput, 'invalid-input'],
  [{ run: 1, revision: -1 }, 400, invalidInput, 'invalid-input'],
  [{ run: 1, revision: 'x' }, 400, invalidInput, 'invalid-input'],
  [{ run: 1, revision: 0, extra: 1 }, 400, invalidInput, 'invalid-input'],
] as const)(
  'rejects retry body %j without releasing the held letter',
  async (...[body, status, message, code]) => {
    const f = analysisFixture()
    const { send } = await start(f)
    const letter = seedHold(f, 'request_format')
    expectError(await send('POST', retryUrl, body), status, message, code)
    expect(f.getDocument(letter)).toMatchObject({
      analysisStatus: 'error',
      analysisErrorCode: 'request_format',
      analysisReleasedAt: null,
    })
    expect(settings(await send('GET', settingsUrl)).analysisHold).toEqual({
      reason: 'request_format',
      run: 1,
      retrying: false,
      revision: 0,
    })
  },
)

it('lets the user retry a released request-format hold again after restarting the app', async () => {
  const f = analysisFixture()
  const setTime = useSettingsClock(f)
  const first = await start(f)
  const letter = seedHold(f, 'request_format')
  const retried = await first.send('POST', retryUrl, {
    run: 1,
    revision: f.shown(letter),
  })
  expect(settings(retried).analysisHold).toEqual({
    reason: 'request_format',
    run: 1,
    retrying: true,
    revision: 1,
  })
  expect(f.getDocument(letter)).toMatchObject({
    analysisStatus: 'pending',
    analysisReleasedAt: '2026-11-21T10:00:00.000Z',
  })
  await first.app.close()

  setTime('2026-11-21T10:05:00.000Z')
  const { send } = await start(f)
  expect(settings(await send('GET', settingsUrl)).analysisHold).toEqual({
    reason: 'request_format',
    run: 1,
    retrying: false,
    revision: 1,
  })
  const repeated = await send('POST', retryUrl, {
    run: 1,
    revision: f.shown(letter),
  })
  expect(settings(repeated).analysisHold).toEqual({
    reason: 'request_format',
    run: 1,
    retrying: true,
    revision: 2,
  })
  expect(f.getDocument(letter)).toMatchObject({
    analysisStatus: 'pending',
    analysisReleasedAt: '2026-11-21T10:05:00.000Z',
  })
})

// The click from before is refused even when the release it would repeat
// carries the very same time: only the releasing statement says what it
// released (#293).
it('refuses a click from before an earlier retry at a request-format hold after restarting the app in the same millisecond', async () => {
  const f = analysisFixture()
  useSettingsClock(f)
  const first = await start(f)
  const letter = seedHold(f, 'request_format')
  expect(
    (await first.send('POST', retryUrl, { run: 1, revision: 0 })).statusCode,
  ).toBe(200)
  await first.app.close()

  const { app, send } = await start(f)
  expect(settings(await send('GET', settingsUrl)).analysisHold).toEqual({
    reason: 'request_format',
    run: 1,
    retrying: false,
    revision: 1,
  })
  const before = f.getDocument(letter)
  expect(before).toMatchObject({
    analysisStatus: 'pending',
    analysisReleasedAt: '2026-11-21T10:00:00.000Z',
  })
  const resume = vi.spyOn(app.analysisWorker, 'resume')
  onTestFinished(() => resume.mockRestore())

  expectConflict(
    await send('POST', retryUrl, { run: 1, revision: 0 }),
    holdChanged,
    'analysis-hold-changed',
    {
      analysisHold: {
        reason: 'request_format',
        run: 1,
        retrying: false,
        revision: 1,
      },
    },
  )
  expect(resume).not.toHaveBeenCalled()
  expect(f.getDocument(letter)).toEqual(before)
})

// A run number freed by deleting a letter for good must never name another
// letter's run: an old click on "Erneut versuchen" would send that letter.
it('never hands out the run number of a letter deleted for good again', async () => {
  const f = analysisFixture()
  const { send } = await start(f)
  const billingRun = (documentId: number) =>
    f.db
      .insert(analysisRuns)
      .values({
        documentId,
        startedAt: '2026-11-21T09:30:00.000Z',
        finishedAt: '2026-11-21T09:30:01.000Z',
        outcome: 'error',
        errorCode: 'billing',
        provider: 'anthropic',
        model: 'claude-opus-5-5',
      })
      .run()
  const held = {
    analysisStatus: 'error',
    analysisErrorCode: 'billing',
  } as const
  const first = f.seed(letters.info, held)
  billingRun(first.id)
  expect(settings(await send('GET', settingsUrl)).analysisHold).toEqual({
    reason: 'billing',
    run: 1,
    retrying: false,
    revision: 0,
  })
  // What deleting it for good does with its rows (trash.ts).
  f.sqlite
    .prepare('DELETE FROM analysis_run WHERE document_id = ?')
    .run(first.id)
  f.sqlite.prepare('DELETE FROM document WHERE id = ?').run(first.id)

  const second = f.seed(letters.rechnung, held)
  billingRun(second.id)
  expect(settings(await send('GET', settingsUrl)).analysisHold).toEqual({
    reason: 'billing',
    run: 2,
    retrying: false,
    revision: 0,
  })
  const before = f.getDocument(second.id)
  expectConflict(
    await send('POST', retryUrl, { run: 1, revision: f.shown(second.id) }),
    holdChanged,
    'analysis-hold-changed',
    {
      analysisHold: { reason: 'billing', run: 2, retrying: false },
    },
  )
  expect(f.getDocument(second.id)).toEqual(before)
})

it('sends nothing and says so while the letter of the hold cannot be released', async () => {
  const f = analysisFixture()
  const { app, send } = await start(f)
  const letter = seedHold(f, 'billing')
  // Its text is recognized again: no click can send it right now.
  f.db
    .update(documents)
    .set({ ocrStatus: 'pending', analysisStatus: 'pending' })
    .where(eq(documents.id, letter))
    .run()
  const before = f.getDocument(letter)
  const resume = vi.spyOn(app.analysisWorker, 'resume')
  onTestFinished(() => resume.mockRestore())

  expectConflict(
    await send('POST', retryUrl, { run: 1, revision: f.shown(letter) }),
    holdNotReleased,
    'analysis-hold-not-released',
    {
      analysisHold: { reason: 'billing', run: 1, retrying: false },
    },
  )
  expect(f.getDocument(letter)).toEqual(before)
  expect(resume).not.toHaveBeenCalled()
  expect(settings(await send('GET', settingsUrl)).analysisHold).toEqual({
    reason: 'billing',
    run: 1,
    retrying: false,
    revision: 0,
  })
})

it('takes a retry back with the trash, so the restored letter can be retried again', async () => {
  const f = analysisFixture()
  const setTime = useSettingsClock(f)
  const { send } = await start(f)
  // Without automatic analysis only a click sends the restored letter.
  expect(
    settings(
      await send('PATCH', '/api/settings/ai/analysis', {
        automatic: false,
        delayMinutes: 0,
      }),
    ).analysis.automatic,
  ).toBe(false)
  const letter = seedHold(f, 'billing')
  expect(
    settings(
      await send('POST', retryUrl, { run: 1, revision: f.shown(letter) }),
    ).analysisHold,
  ).toEqual({ reason: 'billing', run: 1, retrying: true, revision: 1 })

  const database = { db: f.db, sqlite: f.sqlite } as unknown as ReturnType<
    typeof openDatabase
  >
  expect(moveToTrash(database, [letter], 1, f.now())).toEqual({
    count: 1,
    analysing: [],
  })
  expect(restoreFromTrash(database, [letter])).toEqual({ count: 1 })
  expect(f.getDocument(letter)).toMatchObject({
    analysisStatus: 'pending',
    analysisReleasedAt: null,
  })
  expect(settings(await send('GET', settingsUrl)).analysisHold).toEqual({
    reason: 'billing',
    run: 1,
    retrying: false,
    revision: 3,
  })

  setTime('2026-11-21T10:05:00.000Z')
  expect(
    settings(
      await send('POST', retryUrl, { run: 1, revision: f.shown(letter) }),
    ).analysisHold,
  ).toEqual({ reason: 'billing', run: 1, retrying: true, revision: 4 })
  expect(f.getDocument(letter)).toMatchObject({
    analysisStatus: 'pending',
    analysisReleasedAt: '2026-11-21T10:05:00.000Z',
  })
})

// A click at a hold covers one request. Where it was taken back (the trash),
// lost with a request a new text recognition cut off, or never kept (older
// data), the letter that caused the hold waits for a new click when its
// request may have arrived (unclear delivery) or would meet the same
// rejection (format). An exhausted balance costs nothing per try: its letter
// tries again by itself once due, as before (#297). With automatic analysis
// off, nothing goes without a click anyway.
// Every reason an analysis can fail with, fixed to what it does with the
// click (#297): it stands (nothing reached the provider) or the attempt used
// it up. A new reason without a place here fails the first test; a reason
// that keeps the click without a row in the table below fails the second.
const clickAfter = {
  file_too_large: 'stands',
  file_invalid: 'stands',
  file_missing: 'stands',
  file_path_rejected: 'stands',
  file_protected: 'stands',
  file_integrity: 'stands',
  preflight_failed: 'stands',
  unreachable: 'stands',
  overloaded: 'stands',
  refusal: 'used',
  apply_failed: 'used',
  request_interrupted: 'used',
  receipt_unknown: 'used',
  response_failed: 'used',
  aborted: 'used',
  max_tokens: 'used',
  invalid_output: 'used',
  timeout: 'used',
  network: 'used',
  rate_limit: 'used',
  auth: 'used',
  billing: 'used',
  bad_request: 'used',
  request_format: 'used',
  server_error: 'used',
  model_unavailable: 'used',
  unknown: 'used',
} as const

it('fixes for every failure reason whether the click stands or is used up', () => {
  expect(Object.keys(clickAfter).sort()).toEqual([...analysisErrorCodes].sort())
  expect(
    analysisErrorCodes.filter((code) => clickKeepingErrors.includes(code)),
  ).toEqual(analysisErrorCodes.filter((code) => clickAfter[code] === 'stands'))
})

// Every failure after which the click still stands (nothing reached the
// provider), each followed by the trash: the click is gone (#297).
const lostClick = [
  'trash',
  'trash after an unreachable provider',
  'trash after an overloaded provider',
  'trash after a failed shipment marker',
  'trash after a missing PDF',
  'trash after a file that is no PDF',
  'trash after a PDF that is too large',
  'trash after a PDF with a second link',
  'trash after a changed PDF',
  'trash after a protected original',
  'new text recognition',
  'older data',
  'automatic analysis off',
] as const
// The failure each way of the table goes through before the trash.
const failureBeforeTrash: Partial<
  Record<(typeof lostClick)[number], keyof typeof clickAfter>
> = {
  'trash after an unreachable provider': 'unreachable',
  'trash after an overloaded provider': 'overloaded',
  'trash after a failed shipment marker': 'preflight_failed',
  'trash after a missing PDF': 'file_missing',
  'trash after a file that is no PDF': 'file_invalid',
  'trash after a PDF that is too large': 'file_too_large',
  'trash after a PDF with a second link': 'file_path_rejected',
  'trash after a changed PDF': 'file_integrity',
  'trash after a protected original': 'file_protected',
}
it('goes through every failure that leaves the click standing in the table', () => {
  expect(Object.values(failureBeforeTrash).sort()).toEqual(
    Object.entries(clickAfter)
      .filter(([, group]) => group === 'stands')
      .map(([code]) => code)
      .sort(),
  )
})

const sendsWithoutClick: Record<
  (typeof lostClick)[number],
  Record<
    'billing' | 'request_format' | 'receipt_unknown' | 'request_interrupted',
    number
  >
> = {
  trash: {
    billing: 1,
    request_format: 0,
    receipt_unknown: 0,
    request_interrupted: 0,
  },
  'trash after an unreachable provider': {
    billing: 1,
    request_format: 0,
    receipt_unknown: 0,
    request_interrupted: 0,
  },
  'trash after an overloaded provider': {
    billing: 1,
    request_format: 0,
    receipt_unknown: 0,
    request_interrupted: 0,
  },
  'trash after a failed shipment marker': {
    billing: 1,
    request_format: 0,
    receipt_unknown: 0,
    request_interrupted: 0,
  },
  'trash after a missing PDF': {
    billing: 1,
    request_format: 0,
    receipt_unknown: 0,
    request_interrupted: 0,
  },
  'trash after a file that is no PDF': {
    billing: 1,
    request_format: 0,
    receipt_unknown: 0,
    request_interrupted: 0,
  },
  'trash after a PDF that is too large': {
    billing: 1,
    request_format: 0,
    receipt_unknown: 0,
    request_interrupted: 0,
  },
  // These failures stop the retries: the balance hold lets nothing go by
  // itself either.
  'trash after a PDF with a second link': {
    billing: 0,
    request_format: 0,
    receipt_unknown: 0,
    request_interrupted: 0,
  },
  'trash after a changed PDF': {
    billing: 0,
    request_format: 0,
    receipt_unknown: 0,
    request_interrupted: 0,
  },
  'trash after a protected original': {
    billing: 0,
    request_format: 0,
    receipt_unknown: 0,
    request_interrupted: 0,
  },
  'new text recognition': {
    billing: 0,
    request_format: 0,
    receipt_unknown: 0,
    request_interrupted: 0,
  },
  'older data': {
    billing: 1,
    request_format: 0,
    receipt_unknown: 0,
    request_interrupted: 0,
  },
  'automatic analysis off': {
    billing: 0,
    request_format: 0,
    receipt_unknown: 0,
    request_interrupted: 0,
  },
}
it.each(
  lostClick.flatMap((way) =>
    (
      [
        'billing',
        'request_format',
        'receipt_unknown',
        'request_interrupted',
      ] as const
    ).map((reason) => [way, reason, sendsWithoutClick[way][reason]] as const),
  ),
)(
  'after %s at a %s hold sends %i letter(s) without a new click',
  async (way, reason, expected) => {
    const f = analysisFixture()
    const setTime = useSettingsClock(f)
    const { app, send } = await start(f)
    const worker = app.analysisWorker
    expect((await send('PUT', keyUrl, { apiKey: firstKey })).statusCode).toBe(
      200,
    )
    expect(
      settings(
        await send('PATCH', '/api/settings/ai/analysis', {
          automatic: way !== 'automatic analysis off',
          delayMinutes: 0,
        }),
      ).analysis.delayMinutes,
    ).toBe(0)
    const letter = seedHold(f, reason)
    const database = { db: f.db, sqlite: f.sqlite } as unknown as ReturnType<
      typeof openDatabase
    >
    const trashAndRestore = () => {
      expect(moveToTrash(database, [letter], 1, f.now())).toMatchObject({
        count: 1,
      })
      expect(restoreFromTrash(database, [letter])).toEqual({ count: 1 })
    }
    if (way === 'older data') {
      // As a restore before this version left it: waiting, no click.
      f.db
        .update(documents)
        .set({
          analysisStatus: 'pending',
          analysisErrorCode: null,
          analysisReleasedAt: null,
        })
        .where(eq(documents.id, letter))
        .run()
    } else {
      expect(
        settings(
          await send('POST', retryUrl, { run: 1, revision: f.shown(letter) }),
        ).analysisHold,
      ).toEqual({ reason, run: 1, retrying: true, revision: 1 })
    }
    if (way === 'trash' || way === 'automatic analysis off') trashAndRestore()
    if (way === 'trash after an unreachable provider') {
      f.fake.replies.push(refusedConnection)
      expect(await worker.runOnce()).toBe(1)
      expect(f.getDocument(letter)).toMatchObject({
        analysisErrorCode: 'unreachable',
        analysisReleasedAt: expect.any(String),
      })
      trashAndRestore()
    }
    if (way === 'trash after an overloaded provider') {
      f.fake.replies.push(apiError(529, 'overloaded_error'))
      expect(await worker.runOnce()).toBe(1)
      expect(f.getDocument(letter)).toMatchObject({
        analysisErrorCode: 'overloaded',
        analysisReleasedAt: expect.any(String),
      })
      trashAndRestore()
    }
    // Nothing goes out: the attempt fails before sending, the click stays
    // until the trash takes it.
    const pdf = join(f.config.archiveDir, f.getDocument(letter)!.ocrPath!)
    const intact = readFileSync(pdf)
    const failBeforeSending = async (
      code: string,
      breakIt: () => void,
      mendIt: () => void,
    ) => {
      breakIt()
      expect(await worker.runOnce()).toBe(1)
      expect(f.fake.calls).toHaveLength(0)
      expect(f.getDocument(letter)).toMatchObject({
        analysisErrorCode: code,
        analysisReleasedAt: expect.any(String),
      })
      if (
        way === 'trash after a PDF with a second link' ||
        way === 'trash after a changed PDF' ||
        way === 'trash after a protected original'
      )
        expect(f.getDocument(letter)?.analysisNextAttemptAt).toBeNull()
      mendIt()
      trashAndRestore()
    }
    if (way === 'trash after a failed shipment marker')
      await failBeforeSending(
        'preflight_failed',
        () =>
          f.sqlite.exec(`
            CREATE TRIGGER reject_test_shipment BEFORE UPDATE OF analysis_sent_at ON document
            WHEN NEW.analysis_dispatch = 'sending'
            BEGIN
              SELECT RAISE(ABORT, 'Erfundener Speicherfehler');
            END;
          `),
        () => f.sqlite.exec('DROP TRIGGER reject_test_shipment'),
      )
    if (way === 'trash after a missing PDF')
      await failBeforeSending(
        'file_missing',
        () => renameSync(pdf, `${pdf}.weg`),
        () => renameSync(`${pdf}.weg`, pdf),
      )
    if (way === 'trash after a file that is no PDF')
      await failBeforeSending(
        'file_invalid',
        () => writeFileSync(pdf, 'Erfundene Datei ohne PDF-Kopf'),
        () => writeFileSync(pdf, intact),
      )
    if (way === 'trash after a PDF that is too large')
      await failBeforeSending(
        'file_too_large',
        () => truncateSync(pdf, 20_971_521),
        () => writeFileSync(pdf, intact),
      )
    if (way === 'trash after a PDF with a second link')
      await failBeforeSending(
        'file_path_rejected',
        () => linkSync(pdf, `${pdf}.zweiter-link`),
        () => unlinkSync(`${pdf}.zweiter-link`),
      )
    if (way === 'trash after a changed PDF')
      await failBeforeSending(
        'file_integrity',
        () => appendFileSync(pdf, '\n% Erfundene Änderung\n'),
        () => writeFileSync(pdf, intact),
      )
    if (way === 'trash after a protected original') {
      const { ocrPath } = f.getDocument(letter)!
      await failBeforeSending(
        'file_protected',
        () =>
          f.db
            .update(documents)
            .set({ ocrPath: null })
            .where(eq(documents.id, letter))
            .run(),
        () =>
          f.db
            .update(documents)
            .set({ ocrPath })
            .where(eq(documents.id, letter))
            .run(),
      )
    }
    if (way === 'new text recognition') {
      // The provider cannot be reached, after the text recognition started.
      let answer!: () => void
      f.fake.replies.push(
        () =>
          new Promise<Response>((resolve) => {
            answer = () => resolve(Promise.resolve().then(refusedConnection))
          }),
      )
      const running = worker.analyzeDocument(letter)
      await vi.waitFor(() => expect(f.fake.calls).toHaveLength(1))
      expect(reprocessDocument(f.db, letter, f.now())).toBe('queued')
      f.db
        .update(documents)
        .set({ ocrStatus: 'complete' })
        .where(eq(documents.id, letter))
        .run()
      answer()
      await running
    }
    expect(f.getDocument(letter)?.analysisReleasedAt).toBeNull()

    // A day later every waiting time is over.
    const before = f.fake.calls.length
    setTime('2026-11-22T12:00:00.000Z')
    f.fake.replies.push(message(letters.info.expected))
    await worker.runOnce()
    expect(f.fake.calls.length - before).toBe(expected)
    if (expected > 0) return

    const errorCode =
      failureBeforeTrash[way] ??
      (way === 'new text recognition' ? 'request_interrupted' : null)
    expect(f.getDocument(letter)).toMatchObject({
      analysisStatus: errorCode === null ? 'pending' : 'error',
      analysisErrorCode: errorCode,
    })

    // A new click sends it, once.
    const hold = settings(await send('GET', settingsUrl)).analysisHold
    const click = hold
      ? await send('POST', retryUrl, {
          run: hold.run,
          revision: f.shown(letter),
        })
      : await send('POST', `/api/documents/${letter}/retry`, {
          revision: f.shown(letter),
        })
    expect(click.statusCode).toBe(200)
    await worker.runOnce()
    expect(f.fake.calls.length - before).toBe(1)
  },
)

// "Analysieren" for several letters is a click, too: it gives a letter
// that lost its click a new one, and a second click on it, still waiting,
// changes nothing ("already-queued"). Sent once (#297, #292).
it.each(['receipt_unknown', 'request_interrupted'] as const)(
  'sends a letter that lost its click at a %s hold once after "Analysieren" for several letters',
  async (reason) => {
    const f = analysisFixture()
    useSettingsClock(f)
    const { app, send } = await start(f)
    const worker = app.analysisWorker
    expect((await send('PUT', keyUrl, { apiKey: firstKey })).statusCode).toBe(
      200,
    )
    const letter = seedHold(f, reason)
    // As a restore before this version left it: waiting, no click.
    f.db
      .update(documents)
      .set({
        analysisStatus: 'pending',
        analysisErrorCode: null,
        analysisReleasedAt: null,
      })
      .where(eq(documents.id, letter))
      .run()
    expect(await worker.runOnce()).toBe(0)
    expect(f.fake.calls).toHaveLength(0)

    const first = await send('POST', '/api/documents/analyze', {
      letters: [{ id: letter, revision: f.shown(letter) }],
    })
    expect(first.statusCode).toBe(200)
    expect(first.json<unknown>()).toMatchObject({
      queuedIds: [letter],
      skipped: [],
    })
    // A page loaded after the first click.
    const second = await send('POST', '/api/documents/analyze', {
      letters: [{ id: letter, revision: f.shown(letter) }],
    })
    expect(second.json<unknown>()).toMatchObject({
      queuedIds: [],
      skipped: [{ id: letter, reason: 'already-queued' }],
    })
    f.fake.replies.push(message(letters.info.expected))
    expect(await worker.runOnce()).toBe(1)
    expect(await worker.runOnce()).toBe(0)
    expect(f.fake.calls).toHaveLength(1)
    expect(f.getDocument(letter)?.analysisStatus).toBe('complete')
  },
)

// A letter whose request is still out is never queued again, also when the
// key is gone meanwhile: the answer says it is being analysed (#297). A page
// showing an older state of the letter hears first that it changed (#293).
it('answers "running" for a letter still being sent, also without a key, and "changed" to an older page first', () => {
  const f = analysisFixture()
  const letter = f.seed(letters.info, { analysisStatus: 'error' })
  const database = { db: f.db, sqlite: f.sqlite } as unknown as ReturnType<
    typeof openDatabase
  >
  const shown = f.shown(letter.id)
  const before = f.getDocument(letter.id)
  const sending = {
    analysisConfigured: false,
    isSending: (id: number) => id === letter.id,
  }
  expect(reanalyzeDocument(database, letter.id, shown, sending)).toBe('running')
  expect(reanalyzeDocument(database, letter.id, shown - 1, sending)).toBe(
    'changed',
  )
  expect(
    retryDocument(database, letter.id, shown, {
      ...sending,
      analysisConfigured: true,
    }),
  ).toBe('running')
  expect(
    retryDocument(database, letter.id, shown - 1, {
      ...sending,
      analysisConfigured: true,
    }),
  ).toBe('changed')
  expect(f.getDocument(letter.id)).toEqual(before)
  expect(
    reanalyzeDocument(database, letter.id, shown, {
      analysisConfigured: false,
      isSending: () => false,
    }),
  ).toBe('no-key')
})

// Every answer names its place in the server's order (#297): reads, writes
// and refusals alike, in the order the server handled them. A new run of
// the server (a restart) has another name and counts again; its name is no
// time, so a clock set back changes nothing.
it('orders every settings answer by the server, also interleaved requests and across a restart', async () => {
  const f = analysisFixture()
  const first = await start(f)
  const before = settings(await first.send('GET', settingsUrl))
  expect(before.served.seq).toBe(1)
  expect(before.analysis.automatic).toBe(true)

  // Sent together, the later read is handled before the write (which reads
  // its body first): the place shows the order the server had, not the
  // order of sending, and each state matches its place.
  const [read, write, after] = await Promise.all([
    first.send('GET', settingsUrl),
    first.send('PATCH', '/api/settings/ai/analysis', { automatic: false }),
    first.send('GET', settingsUrl),
  ])
  const answers = [read, write, after].map((response) => {
    const body = settings(response)
    return {
      boot: body.served.boot,
      seq: body.served.seq,
      automatic: body.analysis.automatic,
    }
  })
  expect(answers).toEqual([
    { boot: before.served.boot, seq: 2, automatic: true },
    { boot: before.served.boot, seq: 4, automatic: false },
    { boot: before.served.boot, seq: 3, automatic: true },
  ])

  // A refusal takes its place, too.
  const refused = await first.send('POST', retryUrl, { run: 1, revision: 0 })
  expect(refused.statusCode).toBe(409)
  expect(refused.json().code).toBe('analysis-hold-changed')
  expect(refused.json<{ settings: AiSettings }>().settings.served).toEqual({
    boot: before.served.boot,
    seq: 5,
  })

  // The same data, served by a new run: another name, counting again from 1.
  const second = await start(f)
  const restarted = settings(await second.send('GET', settingsUrl))
  expect(restarted.served.seq).toBe(1)
  expect(restarted.served.boot).not.toBe(before.served.boot)
  expect(restarted.analysis.automatic).toBe(false)
})

// A PDF that cannot be read for a moment: nothing went out, so the letter is
// taken up again by itself once it can be read, as before #297.
it.each(
  (
    [
      'billing',
      'request_format',
      'receipt_unknown',
      'request_interrupted',
    ] as const
  ).flatMap((reason) => [[reason, true] as const, [reason, false] as const]),
)(
  'sends the letter of a %s hold once its PDF can be read again after a click with automatic analysis set to %s',
  async (reason, automatic) => {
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
        await send('PATCH', '/api/settings/ai/analysis', {
          automatic,
          delayMinutes: 0,
        })
      ).statusCode,
    ).toBe(200)
    const letter = seedHold(f, reason)
    expect(
      (await send('POST', retryUrl, { run: 1, revision: f.shown(letter) }))
        .statusCode,
    ).toBe(200)
    const pdf = join(f.config.archiveDir, f.getDocument(letter)!.ocrPath!)
    renameSync(pdf, `${pdf}.weg`)
    setTime('2026-11-21T10:01:00.000Z')
    expect(await worker.runOnce()).toBe(1)
    expect(f.fake.calls).toHaveLength(0)
    expect(f.getDocument(letter)).toMatchObject({
      analysisStatus: 'error',
      analysisErrorCode: 'file_missing',
      analysisReleasedAt: '2026-11-21T10:00:00.000Z',
    })
    renameSync(`${pdf}.weg`, pdf)

    setTime('2026-11-22T12:00:00.000Z')
    f.fake.replies.push(message(letters.info.expected))
    await worker.runOnce()
    expect(await worker.runOnce()).toBe(0)
    expect(f.fake.calls).toHaveLength(1)
    expect(f.getDocument(letter)?.analysisStatus).toBe('complete')
  },
)

// A retry of the hold while its letter is being sent changes the letter's
// state, too: a click from a page that showed the letter before it then gets
// "inzwischen geändert" and sends nothing more (#293, #297).
it('refuses a late click at the letter after a retry of the hold during its sending', async () => {
  const f = analysisFixture()
  const setTime = useSettingsClock(f)
  const { app, send } = await start(f)
  const worker = app.analysisWorker
  expect((await send('PUT', keyUrl, { apiKey: firstKey })).statusCode).toBe(200)
  await send('PATCH', '/api/settings/ai/analysis', {
    automatic: true,
    delayMinutes: 0,
  })
  const letter = seedHold(f, 'receipt_unknown')
  expect(
    (await send('POST', retryUrl, { run: 1, revision: f.shown(letter) }))
      .statusCode,
  ).toBe(200)

  // On its way; the text recognition starts again meanwhile and finishes.
  let answer!: () => void
  f.fake.replies.push(
    () =>
      new Promise<Response>((resolve) => {
        answer = () => resolve(apiError(402, 'billing_error')())
      }),
  )
  const running = worker.analyzeDocument(letter)
  await vi.waitFor(() => expect(f.fake.calls).toHaveLength(1))
  expect(reprocessDocument(f.db, letter, f.now(), f.shown(letter))).toBe(
    'queued',
  )
  f.db
    .update(documents)
    .set({ ocrStatus: 'complete' })
    .where(eq(documents.id, letter))
    .run()
  // The letter's page now: its state.
  const shown = f.shown(letter)
  // Another retry of the hold arrives while the letter is still out.
  const hold = settings(await send('GET', settingsUrl)).analysisHold
  expect(hold).toMatchObject({ reason: 'receipt_unknown', run: 1 })
  expect(
    (await send('POST', retryUrl, { run: 1, revision: f.shown(letter) }))
      .statusCode,
  ).toBe(200)
  answer()
  await running
  expect(f.fake.calls).toHaveLength(1)

  // The provider asks for its balance; once due, the letter goes again by
  // itself and is refused.
  setTime('2026-11-22T12:00:00.000Z')
  f.fake.replies.push(message(null, { stopReason: 'refusal', content: [] }))
  await worker.runOnce()
  expect(f.fake.calls).toHaveLength(2)

  // The late click from the letter's page.
  const late = await send('POST', `/api/documents/${letter}/retry`, {
    revision: shown,
  })
  expect(late.statusCode).toBe(409)
  await worker.runOnce()
  expect(f.fake.calls).toHaveLength(2)
})

// "Analysieren" for several letters releases the letter of the hold like
// a click. The hold says it is on its way exactly where the queue lets it
// past: at an unclear delivery and an exhausted balance, not at a rejected
// format (only a click at the hold or the letter goes there). Either way a
// further click sends it once in all (#297).
it.each([
  ['billing', true],
  ['request_format', false],
  ['receipt_unknown', true],
  ['request_interrupted', true],
] as const)(
  'reports the letter of a %s hold as on its way after "Analysieren" for several letters: %s',
  async (reason, retrying) => {
    const f = analysisFixture()
    useSettingsClock(f)
    const { app, send } = await start(f)
    const worker = app.analysisWorker
    expect((await send('PUT', keyUrl, { apiKey: firstKey })).statusCode).toBe(
      200,
    )
    await send('PATCH', '/api/settings/ai/analysis', { automatic: false })
    const letter = seedHold(f, reason)
    // Waiting without a click, as older data left it.
    f.db
      .update(documents)
      .set({
        analysisStatus: 'pending',
        analysisErrorCode: null,
        analysisReleasedAt: null,
      })
      .where(eq(documents.id, letter))
      .run()
    const analyze = await send('POST', '/api/documents/analyze', {
      letters: [{ id: letter, revision: f.shown(letter) }],
    })
    expect(analyze.json<unknown>()).toMatchObject({ queuedIds: [letter] })
    expect(settings(await send('GET', settingsUrl)).analysisHold).toEqual({
      reason,
      run: 1,
      retrying,
      revision: 1,
    })
    expect(
      (await send('POST', retryUrl, { run: 1, revision: f.shown(letter) }))
        .statusCode,
    ).toBe(200)
    f.fake.replies.push(message(letters.info.expected))
    await worker.runOnce()
    await worker.runOnce()
    expect(f.fake.calls).toHaveLength(1)
  },
)

// Two holds from runs finished in the same millisecond: the later run is
// the hold, the one a retry names (#297).
it('takes the later run as the hold when two runs finished in the same millisecond', async () => {
  const f = analysisFixture()
  const { send } = await start(f)
  expect((await send('PUT', keyUrl, { apiKey: firstKey })).statusCode).toBe(200)
  const letter = seedHold(f, 'billing')
  const other = f.seed(letters.info, {
    analysisStatus: 'error',
    analysisAttempts: 1,
    analysisErrorCode: 'request_format',
  })
  f.db
    .insert(analysisRuns)
    .values({
      id: 2,
      documentId: other.id,
      startedAt: '2026-11-21T09:30:00.000Z',
      finishedAt: '2026-11-21T09:30:01.000Z',
      outcome: 'error',
      errorCode: 'request_format',
      provider: 'anthropic',
      model: 'claude-opus-5-5',
    })
    .run()
  expect(letter).not.toBe(other.id)
  expect(settings(await send('GET', settingsUrl)).analysisHold).toEqual({
    reason: 'request_format',
    run: 2,
    retrying: false,
    revision: 0,
  })
})
