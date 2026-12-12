import { eq } from 'drizzle-orm'
import { expect, it, onTestFinished } from 'vitest'
import { buildApp } from '../src/app.js'
import { Secret } from '../src/config.js'
import { documents } from '../src/db/schema.js'
import { reprocessDocument } from '../src/ingestion/processor.js'
import { analysisFixture, dummyKey } from './analysis-fixture.js'
import { apiClient, shownAiSettings } from './api-client.js'
import { message } from './fake-anthropic.js'
import { letters } from './letters/letters.js'

// Issue #49: a letter whose PDF the analysis cannot use (signed or
// rights-protected original without a searchable copy, or a copy that is too
// large) can be filed without an analysis and taken back. Filing never sends
// anything, a filed letter never counts as private, and a private letter never
// counts as filed without analysis.

const receivedAt = '2026-11-28 10:00:00'

async function start({ key = true } = {}) {
  const f = analysisFixture()
  f.setTime('2026-11-28T10:05:00.000Z')
  const app = buildApp(
    { ...f.config, ...(key && { anthropicApiKey: new Secret(dummyKey) }) },
    { enabled: false },
    { now: f.now, analysis: { fetch: f.fake.fetch, start: false } },
  )
  onTestFinished(() => app.close())
  const client = apiClient(app)
  await client.signUp('testkonto', 'synthetic-file-without-analysis-1')
  const detail = async (id: number) =>
    (await client.send('GET', `/api/documents/${id}`)).json<
      Record<string, unknown>
    >()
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
  return { ...f, app, send: client.send, clickAnalysis, detail }
}

type Context = Awaited<ReturnType<typeof start>>

/** A signed letter after the ingestion: text, but no searchable copy. */
async function failedOnProtectedPdf(f: Context) {
  const letter = f.seed(letters.info, {
    receivedAt,
    ocrPath: null,
    ocrSha256: null,
  })
  await f.worker.runOnce()
  expect(f.getDocument(letter.id)).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'file_protected',
  })
  return letter.id
}

function setState(
  f: Context,
  id: number,
  state: Partial<typeof documents.$inferInsert>,
) {
  f.db.update(documents).set(state).where(eq(documents.id, id)).run()
}

it('files a letter with an unreadable PDF without analysis and takes it back, sending nothing', async () => {
  const f = await start()
  const id = await failedOnProtectedPdf(f)
  expect(await f.detail(id)).toMatchObject({
    source: 'scan',
    status: 'fehler',
    analysisError:
      'Dieses PDF ist digital unterschrieben oder gegen Änderungen geschützt. PostFuchs schickt es deshalb nicht an die KI. Text und Seiten kannst du trotzdem ansehen und durchsuchen. Trag die Angaben von Hand ein und leg den Brief mit „Ohne Analyse ablegen“ ab.',
    // Without a searchable copy, "Erneut versuchen" would end the same way.
    canRetry: false,
    canFileWithoutAnalysis: true,
    filedWithoutAnalysis: false,
  })

  const filed = await f.send('POST', `/api/documents/${id}/without-analysis`)
  expect(filed.statusCode).toBe(200)
  expect(filed.json<unknown>()).toMatchObject({
    source: 'scan',
    status: 'fertig',
    analysisStatus: 'skipped',
    analysisError: null,
    canRetry: false,
    canFileWithoutAnalysis: false,
    filedWithoutAnalysis: true,
    sentToProvider: false,
  })
  // Filed twice: refused, nothing changes.
  const again = await f.send('POST', `/api/documents/${id}/without-analysis`)
  expect(again.statusCode).toBe(409)
  expect(again.json<unknown>()).toEqual({
    code: 'cannot-file-without-analysis',
    message: 'Dieser Brief kann nicht ohne Analyse abgelegt werden.',
  })

  // Nothing sends a filed letter: neither the worker nor any click.
  f.setTime('2026-11-30T10:05:00.000Z')
  await f.worker.runOnce()
  for (const path of ['analyze', 'retry', 'reanalyze'] as const) {
    const response = await f.clickAnalysis(id, path)
    expect(response.statusCode, path).toBe(409)
  }
  // The analysis via the API says why, instead of "being analysed".
  expect((await f.clickAnalysis(id, 'reanalyze')).json<unknown>()).toEqual({
    code: 'filed-without-analysis',
    message:
      'Dieser Brief ist ohne Analyse abgelegt. Mit „Rückgängig“ holst du ihn zurück.',
  })
  await f.worker.runOnce()
  expect(f.fake.calls).toHaveLength(0)
  expect(f.getDocument(id)).toMatchObject({
    source: 'scan',
    analysisStatus: 'skipped',
    analysisErrorCode: 'file_protected',
    analysisReleasedAt: null,
    analysisNextAttemptAt: null,
    analysisSentAt: null,
  })
  // Not private anywhere: the list shows it as a letter from the scan folder.
  const list = (await f.send('GET', '/api/documents')).json<{
    items: { id: number; source: string; status: string }[]
  }>()
  expect(list.items.find((item) => item.id === id)).toMatchObject({
    source: 'scan',
    status: 'fertig',
  })

  const undone = await f.send(
    'POST',
    `/api/documents/${id}/without-analysis/undo`,
  )
  expect(undone.statusCode).toBe(200)
  expect(undone.json<unknown>()).toMatchObject({
    source: 'scan',
    status: 'fehler',
    analysisStatus: 'error',
    canRetry: false,
    canFileWithoutAnalysis: true,
    filedWithoutAnalysis: false,
  })
  const undoneAgain = await f.send(
    'POST',
    `/api/documents/${id}/without-analysis/undo`,
  )
  expect(undoneAgain.statusCode).toBe(409)
  expect(undoneAgain.json<unknown>()).toEqual({
    code: 'not-filed-without-analysis',
    message: 'Dieser Brief ist nicht ohne Analyse abgelegt.',
  })
  // Back to its error, it waits for a click and is not sent by itself.
  await f.worker.runOnce()
  expect(f.fake.calls).toHaveLength(0)
  expect(f.getDocument(id)).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'file_protected',
    analysisReleasedAt: null,
  })
})

it('offers filing without analysis only for an unusable PDF of a letter that is not private', async () => {
  const f = await start()
  const tooLarge = f.seed(letters.info, { receivedAt })
  setState(f, tooLarge.id, {
    analysisStatus: 'error',
    analysisErrorCode: 'file_too_large',
  })
  const refused = f.seed(letters.info, { receivedAt })
  setState(f, refused.id, {
    analysisStatus: 'error',
    analysisErrorCode: 'refusal',
  })
  const waiting = f.seed(letters.info, { receivedAt })
  const ocrFailed = f.seed(letters.info, { receivedAt })
  setState(f, ocrFailed.id, {
    ocrStatus: 'error',
    analysisStatus: 'error',
    analysisErrorCode: 'file_protected',
  })
  // A private letter cannot even fail an analysis: the database refuses
  // that state. Its skipped state is covered by the next test.

  expect(await f.detail(tooLarge.id)).toMatchObject({
    canFileWithoutAnalysis: true,
    analysisError:
      'Die PDF-Datei ist für die Auswertung zu groß (höchstens 20 MB). PostFuchs schickt sie deshalb nicht an die KI. Text und Seiten kannst du trotzdem ansehen und durchsuchen. Trag die Angaben von Hand ein und leg den Brief mit „Ohne Analyse ablegen“ ab.',
  })
  for (const { id } of [refused, waiting, ocrFailed]) {
    expect(await f.detail(id), String(id)).toMatchObject({
      canFileWithoutAnalysis: false,
      filedWithoutAnalysis: false,
    })
    const response = await f.send(
      'POST',
      `/api/documents/${id}/without-analysis`,
    )
    expect(response.statusCode, String(id)).toBe(409)
  }
  expect(f.getDocument(refused.id)?.analysisStatus).toBe('error')
  expect(f.getDocument(waiting.id)?.analysisStatus).toBe('pending')

  const filed = await f.send(
    'POST',
    `/api/documents/${tooLarge.id}/without-analysis`,
  )
  expect(filed.statusCode).toBe(200)
  expect(filed.json<unknown>()).toMatchObject({
    status: 'fertig',
    filedWithoutAnalysis: true,
  })
  const missing = await f.send('POST', '/api/documents/9999/without-analysis')
  expect(missing.statusCode).toBe(404)
})

it('filing stops a letter that would otherwise go out, and undo does not release it', async () => {
  const f = await start()
  // Both letters have a readable copy and a due retry, as after a "too
  // large" copy that shrank with a newer text recognition: the worker would
  // send both. Only the one not filed may go out.
  const due = {
    analysisStatus: 'error' as const,
    analysisErrorCode: 'file_too_large' as const,
    analysisNextAttemptAt: '2026-11-28T10:00:00.000Z',
    analysisReleasedAt: '2026-11-28T10:01:00.000Z',
  }
  const control = f.seed(letters.info, { receivedAt })
  setState(f, control.id, due)
  const filed = f.seed(letters.info, { receivedAt })
  setState(f, filed.id, due)

  expect(
    (await f.send('POST', `/api/documents/${filed.id}/without-analysis`))
      .statusCode,
  ).toBe(200)
  f.fake.replies.push(message(letters.info.expected))
  await f.worker.runOnce()
  await f.worker.runOnce()
  expect(f.fake.calls).toHaveLength(1)
  expect(f.getDocument(control.id)?.analysisStatus).toBe('complete')
  expect(f.getDocument(filed.id)?.analysisStatus).toBe('skipped')

  expect(
    (await f.send('POST', `/api/documents/${filed.id}/without-analysis/undo`))
      .statusCode,
  ).toBe(200)
  f.setTime('2026-11-30T10:05:00.000Z')
  await f.worker.runOnce()
  expect(f.fake.calls).toHaveLength(1)
  expect(f.getDocument(filed.id)).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'file_too_large',
    analysisSentAt: null,
  })
})

it('takes a filed letter back only after its new text recognition has finished', async () => {
  const f = await start()
  const id = await failedOnProtectedPdf(f)
  expect(
    (await f.send('POST', `/api/documents/${id}/without-analysis`)).statusCode,
  ).toBe(200)
  // Queued for a new text recognition (as the reprocess command does), then
  // claimed by the worker.
  expect(reprocessDocument(f.db, id)).toBe('queued')
  for (const ocrStatus of ['pending', 'running'] as const) {
    setState(f, id, { ocrStatus })
    expect(await f.detail(id)).toMatchObject({
      ocrStatus,
      filedWithoutAnalysis: true,
    })
    const undo = await f.send(
      'POST',
      `/api/documents/${id}/without-analysis/undo`,
    )
    expect(undo.statusCode, ocrStatus).toBe(409)
    expect(undo.json<unknown>()).toEqual({
      code: 'ocr-running',
      message: 'Die Texterkennung läuft noch. Versuch es gleich noch einmal.',
    })
    expect(f.getDocument(id)?.analysisStatus).toBe('skipped')
  }

  setState(f, id, { ocrStatus: 'complete' })
  const undo = await f.send(
    'POST',
    `/api/documents/${id}/without-analysis/undo`,
  )
  expect(undo.statusCode).toBe(200)
  expect(f.getDocument(id)).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'file_protected',
    analysisReleasedAt: null,
    analysisNextAttemptAt: null,
  })
  await f.worker.runOnce()
  expect(f.fake.calls).toHaveLength(0)
})

it('says so when an earlier version of the letter already went to the AI', async () => {
  const f = await start()
  // Analysed once, then a new text recognition left no searchable copy.
  const letter = f.seed(letters.info, {
    receivedAt,
    ocrPath: null,
    ocrSha256: null,
    analysisSentAt: '2026-11-21T09:05:00.000Z',
  })
  await f.worker.runOnce()
  expect(f.fake.calls).toHaveLength(0)
  expect(await f.detail(letter.id)).toMatchObject({
    sentToProvider: true,
    analysisErrorDetails: {
      code: 'file_protected',
      automatic: true,
      sentBefore: true,
    },
    analysisError:
      'Dieses PDF ist digital unterschrieben oder gegen Änderungen geschützt. PostFuchs schickt es deshalb nicht an die KI. Eine frühere Fassung hatte PostFuchs schon an die KI geschickt; das lässt sich nicht zurückholen. Text und Seiten kannst du trotzdem ansehen und durchsuchen. Trag die Angaben von Hand ein und leg den Brief mit „Ohne Analyse ablegen“ ab.',
    canFileWithoutAnalysis: true,
  })
})

it('a private letter never counts as filed without analysis', async () => {
  const f = await start()
  // As a private letter that once failed on its PDF looks in the database.
  const letter = f.seed(letters.info, { receivedAt, source: 'privat' })
  setState(f, letter.id, {
    analysisStatus: 'skipped',
    analysisErrorCode: 'file_protected',
  })
  expect(await f.detail(letter.id)).toMatchObject({
    source: 'privat',
    status: 'fertig',
    canFileWithoutAnalysis: false,
    filedWithoutAnalysis: false,
  })
  const undo = await f.send(
    'POST',
    `/api/documents/${letter.id}/without-analysis/undo`,
  )
  expect(undo.statusCode).toBe(409)
  expect(f.getDocument(letter.id)).toMatchObject({
    source: 'privat',
    analysisStatus: 'skipped',
  })
  await f.worker.runOnce()
  expect(f.fake.calls).toHaveLength(0)
})

it('a filed letter marked private is private for good and is never sent', async () => {
  const f = await start()
  const id = await failedOnProtectedPdf(f)
  expect(
    (await f.send('POST', `/api/documents/${id}/without-analysis`)).statusCode,
  ).toBe(200)

  const marked = await f.send('POST', `/api/documents/${id}/private`)
  expect(marked.statusCode).toBe(200)
  expect(marked.json<unknown>()).toMatchObject({
    source: 'privat',
    status: 'fertig',
    canFileWithoutAnalysis: false,
    filedWithoutAnalysis: false,
    sentToProvider: false,
  })
  // "Rückgängig" no longer applies: the letter stays private and skipped.
  const undo = await f.send(
    'POST',
    `/api/documents/${id}/without-analysis/undo`,
  )
  expect(undo.statusCode).toBe(409)
  f.setTime('2026-11-30T10:05:00.000Z')
  for (const path of ['analyze', 'retry', 'reanalyze'] as const) {
    const response = await f.clickAnalysis(id, path)
    expect(response.statusCode, path).toBe(409)
  }
  await f.worker.runOnce()
  expect(f.fake.calls).toHaveLength(0)
  expect(f.getDocument(id)).toMatchObject({
    source: 'privat',
    analysisStatus: 'skipped',
    analysisSentAt: null,
  })
})

it('offers "Erneut versuchen" for a protected PDF only once a searchable copy exists', async () => {
  const f = await start()
  const withoutCopy = await failedOnProtectedPdf(f)
  // After a new text recognition that produced a searchable copy, the stored
  // error is stale and a new try can work.
  const withCopy = f.seed(letters.info, { receivedAt })
  setState(f, withCopy.id, {
    analysisStatus: 'error',
    analysisErrorCode: 'file_protected',
  })
  const tooLarge = f.seed(letters.info, { receivedAt })
  setState(f, tooLarge.id, {
    analysisStatus: 'error',
    analysisErrorCode: 'file_too_large',
  })
  expect(await f.detail(withoutCopy)).toMatchObject({ canRetry: false })
  expect(await f.detail(withCopy.id)).toMatchObject({ canRetry: true })
  expect(await f.detail(tooLarge.id)).toMatchObject({ canRetry: true })
})

it('a hand edit on a filed letter protects only that field from a later analysis', async () => {
  const f = await start()
  const letter = f.seed(letters.info, { receivedAt })
  setState(f, letter.id, {
    analysisStatus: 'error',
    analysisErrorCode: 'file_too_large',
  })
  const id = letter.id
  expect(
    (await f.send('POST', `/api/documents/${id}/without-analysis`)).statusCode,
  ).toBe(200)
  const edited = await f.send('PATCH', `/api/documents/${id}`, {
    summary: 'Von Hand: neue Preise ab Januar.',
  })
  expect(edited.statusCode).toBe(200)
  expect(f.getDocument(id)).toMatchObject({
    origin: 'ai',
    userFields: ['summary'],
  })

  // Later the analysis works after all (e.g. a smaller searchable copy).
  expect(
    (await f.send('POST', `/api/documents/${id}/without-analysis/undo`))
      .statusCode,
  ).toBe(200)
  expect((await f.clickAnalysis(id, 'retry')).statusCode).toBe(200)
  f.fake.replies.push(message(letters.info.expected))
  await f.worker.runOnce()
  expect(f.fake.calls).toHaveLength(1)
  expect(await f.detail(id)).toMatchObject({
    analysisStatus: 'complete',
    summary: 'Von Hand: neue Preise ab Januar.',
    docType: 'info',
    sender: { name: 'Stadtwerke Musterstadt GmbH' },
  })
})

it('a hand edit on a filed letter that was analysed before still hands the whole letter to the user', async () => {
  const f = await start()
  // Analysed once, then a new text recognition left a copy that is too large.
  const letter = f.seed(letters.info, {
    receivedAt,
    analyzedAt: '2026-11-28 10:01:00',
  })
  setState(f, letter.id, {
    analysisStatus: 'error',
    analysisErrorCode: 'file_too_large',
  })
  expect(
    (await f.send('POST', `/api/documents/${letter.id}/without-analysis`))
      .statusCode,
  ).toBe(200)
  const edited = await f.send('PATCH', `/api/documents/${letter.id}`, {
    summary: 'Von Hand: neue Preise ab Januar.',
  })
  expect(edited.statusCode).toBe(200)
  expect(f.getDocument(letter.id)).toMatchObject({
    origin: 'user',
    userFields: ['summary'],
  })
})

it('the analysis via the API points to "Rückgängig" for a filed letter even without a key', async () => {
  const f = await start({ key: false })
  const letter = f.seed(letters.info, { receivedAt })
  setState(f, letter.id, {
    analysisStatus: 'skipped',
    analysisErrorCode: 'file_too_large',
  })
  expect(await f.detail(letter.id)).toMatchObject({
    filedWithoutAnalysis: true,
  })
  const response = await f.clickAnalysis(letter.id, 'reanalyze')
  expect(response.statusCode).toBe(409)
  expect(response.json<unknown>()).toEqual({
    code: 'filed-without-analysis',
    message:
      'Dieser Brief ist ohne Analyse abgelegt. Mit „Rückgängig“ holst du ihn zurück.',
  })
})

it('a hand edit on a private letter still hands the whole letter to the user', async () => {
  const f = await start()
  const letter = f.seed(letters.info, {
    receivedAt,
    source: 'privat',
    analysisStatus: 'skipped',
  })
  const edited = await f.send('PATCH', `/api/documents/${letter.id}`, {
    summary: 'Von Hand: privater Brief.',
  })
  expect(edited.statusCode).toBe(200)
  expect(f.getDocument(letter.id)).toMatchObject({
    source: 'privat',
    origin: 'user',
  })
})

it('an ordinary letter is still analysed (the fake provider answers)', async () => {
  // Guards the tests above: the worker does send a usable letter, so "no
  // call" there comes from the rule, not from a worker that never sends.
  const f = await start()
  const letter = f.seed(letters.info, { receivedAt })
  f.fake.replies.push(message(letters.info.expected))
  await f.worker.runOnce()
  expect(f.fake.calls).toHaveLength(1)
  expect(f.getDocument(letter.id)?.analysisStatus).toBe('complete')
})
