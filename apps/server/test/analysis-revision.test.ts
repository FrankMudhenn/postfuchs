// A click that lets a letter go to the analysis carries the letter's
// analysis revision its page showed (#293). Trash, restore, "Doch privat",
// "Ohne Analyse ablegen" and every accepted release raise it; a click with
// an older revision releases nothing.
import type { AiSettings } from '@postfuchs/shared'
import { expect, it, onTestFinished } from 'vitest'
import { buildApp } from '../src/app.js'
import { Secret } from '../src/config.js'
import { reprocessDocument } from '../src/ingestion/index.js'
import { analysisFixture, dummyKey } from './analysis-fixture.js'
import { apiClient } from './api-client.js'
import { apiError, message } from './fake-anthropic.js'
import { letters } from './letters/letters.js'

const receivedAt = '2026-11-28 10:00:00'
const changed =
  'Der Brief wurde inzwischen geändert. Sieh ihn dir noch einmal an.'
const outdated = 'PostFuchs wurde aktualisiert. Bitte lade die Seite neu.'

async function start() {
  const f = analysisFixture()
  f.setTime('2026-11-28T10:05:00.000Z')
  const app = buildApp(
    { ...f.config, anthropicApiKey: new Secret(dummyKey) },
    { enabled: false },
    { now: f.now, analysis: { fetch: f.fake.fetch, start: false } },
  )
  onTestFinished(() => app.close())
  const client = apiClient(app)
  await client.signUp('testkonto', 'synthetic-analysis-revision-password-1')
  // Without automatic analysis only a click lets a letter go.
  const off = await client.send('PATCH', '/api/settings/ai/analysis', {
    automatic: false,
    delayMinutes: 0,
  })
  expect(off.statusCode).toBe(200)
  const send = client.send
  const { served, revision, activeProvider } = off.json<AiSettings>()
  return {
    settings: { boot: served.boot, revision, activeProvider },
    ...f,
    app,
    send,
    /** Trash and restore, as another tab or an older click might. */
    async trashAndRestore(id: number) {
      expect((await send('POST', '/api/trash', { ids: [id] })).statusCode).toBe(
        200,
      )
      expect(
        (await send('POST', '/api/trash/restore', { ids: [id] })).statusCode,
      ).toBe(200)
    },
  }
}

it('raises the revision for trash, restore, "Doch privat", filing without analysis and its undo', async () => {
  const f = await start()
  const letter = f.seed(letters.info, { receivedAt })
  const other = f.seed(letters.info, { receivedAt })
  const unreadable = f.seed(letters.info, {
    receivedAt,
    analysisStatus: 'error',
    analysisErrorCode: 'file_protected',
  })
  expect(f.shown(letter.id)).toBe(0)

  expect(
    (await f.send('POST', '/api/trash', { ids: [letter.id] })).statusCode,
  ).toBe(200)
  expect(f.shown(letter.id)).toBe(1)
  expect(
    (await f.send('POST', '/api/trash/restore', { ids: [letter.id] }))
      .statusCode,
  ).toBe(200)
  expect(f.shown(letter.id)).toBe(2)
  expect(
    (await f.send('GET', `/api/documents/${letter.id}`)).json(),
  ).toMatchObject({ analysisRevision: 2 })

  expect(
    (await f.send('POST', `/api/documents/${other.id}/private`)).statusCode,
  ).toBe(200)
  expect(f.shown(other.id)).toBe(1)

  expect(
    (await f.send('POST', `/api/documents/${unreadable.id}/without-analysis`))
      .statusCode,
  ).toBe(200)
  expect(f.shown(unreadable.id)).toBe(1)
  expect(
    (
      await f.send(
        'POST',
        `/api/documents/${unreadable.id}/without-analysis/undo`,
      )
    ).statusCode,
  ).toBe(200)
  expect(f.shown(unreadable.id)).toBe(2)

  // The basket reads the revision with its letters.
  expect(
    (
      await f.send(
        'GET',
        `/api/documents/selection?ids=${letter.id},${other.id}`,
      )
    ).json(),
  ).toMatchObject({
    items: [
      { id: letter.id, analysisRevision: 2 },
      { id: other.id, analysisRevision: 1 },
    ],
  })
})

it('"Jetzt analysieren" from before trash and restore releases nothing; with the new revision it does', async () => {
  const f = await start()
  const letter = f.seed(letters.info, { receivedAt })
  await f.trashAndRestore(letter.id)

  const late = await f.send('POST', `/api/documents/${letter.id}/analyze`, {
    revision: 0,
  })
  expect(late.statusCode).toBe(409)
  expect(late.json()).toEqual({ code: 'changed-letter', message: changed })
  expect(f.getDocument(letter.id)).toMatchObject({
    analysisStatus: 'pending',
    analysisReleasedAt: null,
    analysisRevision: 2,
  })
  expect(await f.worker.runOnce()).toBe(0)
  expect(f.fake.calls).toHaveLength(0)

  const click = await f.send('POST', `/api/documents/${letter.id}/analyze`, {
    revision: 2,
  })
  expect(click.statusCode).toBe(200)
  expect(click.json()).toMatchObject({ analysisRevision: 3 })
  expect(f.getDocument(letter.id)?.analysisReleasedAt).toBe(
    '2026-11-28T10:05:00.000Z',
  )
})

it('"Analysieren" for several letters leaves out a letter changed since the basket showed it', async () => {
  const f = await start()
  const fresh = f.seed(letters.info, { receivedAt })
  const restored = f.seed(letters.info, { receivedAt })
  const privateDoc = f.seed(letters.info, { receivedAt, source: 'privat' })
  const queued = f.seed(letters.info, {
    receivedAt,
    analysisReleasedAt: '2026-11-28T10:01:00.000Z',
  })
  const queuedElsewhere = f.seed(letters.info, {
    receivedAt,
    analysisReleasedAt: '2026-11-28T10:02:00.000Z',
    analysisRevision: 1,
  })
  await f.trashAndRestore(restored.id)

  const response = await f.send('POST', '/api/documents/analyze', {
    letters: [
      { id: fresh.id, revision: 0 },
      { id: restored.id, revision: 0 },
      { id: privateDoc.id, revision: 0 },
      // Released before, as the basket showed it.
      { id: queued.id, revision: 0 },
      // Released by another click the basket did not see.
      { id: queuedElsewhere.id, revision: 0 },
    ],
  })
  expect(response.statusCode).toBe(200)
  expect(response.json()).toEqual({
    queued: 1,
    queuedIds: [fresh.id],
    skipped: [
      { id: restored.id, reason: 'changed' },
      { id: privateDoc.id, reason: 'private' },
      { id: queued.id, reason: 'already-queued' },
      { id: queuedElsewhere.id, reason: 'changed' },
    ],
  })
  expect(f.getDocument(restored.id)).toMatchObject({
    analysisReleasedAt: null,
    analysisRevision: 2,
  })
  expect(f.getDocument(fresh.id)?.analysisRevision).toBe(1)
  expect(f.getDocument(queued.id)).toMatchObject({
    analysisReleasedAt: '2026-11-28T10:01:00.000Z',
    analysisRevision: 0,
  })
  expect(f.getDocument(queuedElsewhere.id)).toMatchObject({
    analysisReleasedAt: '2026-11-28T10:02:00.000Z',
    analysisRevision: 1,
  })
})

it('"Neu analysieren" from before trash and restore queues nothing', async () => {
  const f = await start()
  const letter = f.seed(letters.info, {
    receivedAt,
    analysisStatus: 'complete',
  })
  await f.trashAndRestore(letter.id)

  const late = await f.send('POST', `/api/documents/${letter.id}/reanalyze`, {
    settings: f.settings,
    revision: 0,
  })
  expect(late.statusCode).toBe(409)
  expect(late.json()).toEqual({ code: 'changed-letter', message: changed })
  expect(f.getDocument(letter.id)).toMatchObject({
    analysisStatus: 'complete',
    analysisReleasedAt: null,
    analysisRevision: 2,
  })

  const click = await f.send('POST', `/api/documents/${letter.id}/reanalyze`, {
    settings: f.settings,
    revision: 2,
  })
  expect(click.statusCode).toBe(200)
  expect(f.getDocument(letter.id)).toMatchObject({
    analysisStatus: 'pending',
    analysisRevision: 3,
  })
})

it('a second "Neu analysieren" from a page that did not see the first one sends nothing again', async () => {
  const f = await start()
  const letter = f.seed(letters.info, {
    receivedAt,
    analysisStatus: 'complete',
  })
  f.fake.replies.push(message(letters.info.expected))

  const first = await f.send('POST', `/api/documents/${letter.id}/reanalyze`, {
    settings: f.settings,
    revision: 0,
  })
  expect(first.statusCode).toBe(200)
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.getDocument(letter.id)?.analysisStatus).toBe('complete')

  const second = await f.send('POST', `/api/documents/${letter.id}/reanalyze`, {
    settings: f.settings,
    revision: 0,
  })
  expect(second.statusCode).toBe(409)
  expect(second.json()).toEqual({ code: 'changed-letter', message: changed })
  expect(await f.worker.runOnce()).toBe(0)
  expect(f.fake.calls).toHaveLength(1)
})

it('"Erneut versuchen" after a failed analysis from before trash and restore queues nothing', async () => {
  const f = await start()
  const letter = f.seed(letters.info, {
    receivedAt,
    analysisStatus: 'error',
    analysisErrorCode: 'server_error',
  })
  await f.trashAndRestore(letter.id)

  const late = await f.send('POST', `/api/documents/${letter.id}/retry`, {
    revision: 0,
  })
  expect(late.statusCode).toBe(409)
  expect(late.json()).toEqual({ code: 'changed-letter', message: changed })
  expect(f.getDocument(letter.id)).toMatchObject({
    analysisStatus: 'error',
    analysisReleasedAt: null,
    analysisRevision: 2,
  })

  const click = await f.send('POST', `/api/documents/${letter.id}/retry`, {
    revision: 2,
  })
  expect(click.statusCode).toBe(200)
  expect(f.getDocument(letter.id)).toMatchObject({
    analysisStatus: 'pending',
    analysisReleasedAt: '2026-11-28T10:05:00.000Z',
    analysisRevision: 3,
  })
})

it('"Erneut versuchen" after failed text recognition from before trash and restore starts nothing', async () => {
  const f = await start()
  const letter = f.seed(letters.info, { receivedAt, ocrStatus: 'error' })
  await f.trashAndRestore(letter.id)

  const late = await f.send('POST', `/api/documents/${letter.id}/retry`, {
    revision: 0,
  })
  expect(late.statusCode).toBe(409)
  expect(late.json()).toEqual({ code: 'changed-letter', message: changed })
  expect(f.getDocument(letter.id)).toMatchObject({
    ocrStatus: 'error',
    analysisRevision: 2,
  })

  const click = await f.send('POST', `/api/documents/${letter.id}/retry`, {
    revision: 2,
  })
  expect(click.statusCode).toBe(200)
  expect(f.getDocument(letter.id)).toMatchObject({
    ocrStatus: 'pending',
    analysisRevision: 3,
  })
})

it('"Trotzdem verarbeiten" from before trash and restore releases nothing', async () => {
  const f = await start()
  const letter = f.seed(letters.info, {
    receivedAt,
    ocrStatus: 'pending',
    heldPageCount: 40,
  })
  await f.trashAndRestore(letter.id)

  const late = await f.send('POST', `/api/documents/${letter.id}/process`, {
    revision: 0,
  })
  expect(late.statusCode).toBe(409)
  expect(late.json()).toEqual({ code: 'changed-letter', message: changed })
  expect(f.getDocument(letter.id)).toMatchObject({
    pageLimitReleasedAt: null,
    analysisRevision: 2,
  })

  const click = await f.send('POST', `/api/documents/${letter.id}/process`, {
    revision: 2,
  })
  expect(click.statusCode).toBe(200)
  expect(f.getDocument(letter.id)).toMatchObject({
    pageLimitReleasedAt: '2026-11-28T10:05:00.000Z',
    analysisRevision: 3,
  })
})

it.each([
  ['analyze', { analysisStatus: 'pending' as const }],
  ['reanalyze', { analysisStatus: 'complete' as const }],
  [
    'retry',
    {
      analysisStatus: 'error' as const,
      analysisErrorCode: 'server_error' as const,
    },
  ],
  ['process', { ocrStatus: 'pending' as const, heldPageCount: 40 }],
])(
  'a page from before the update (%s without revision) is asked to reload and releases nothing',
  async (path, state) => {
    const f = await start()
    const letter = f.seed(letters.info, { receivedAt, ...state })
    const before = f.getDocument(letter.id)

    const response = await f.send('POST', `/api/documents/${letter.id}/${path}`)
    expect(response.statusCode).toBe(409)
    expect(response.json()).toEqual({
      code: 'outdated-page',
      message: outdated,
    })
    expect(f.getDocument(letter.id)).toEqual(before)
  },
)

it('"Analysieren" for several letters from a page before the update is asked to reload', async () => {
  const f = await start()
  const letter = f.seed(letters.info, { receivedAt })

  const response = await f.send('POST', '/api/documents/analyze', {
    ids: [letter.id],
  })
  expect(response.statusCode).toBe(409)
  expect(response.json()).toEqual({ code: 'outdated-page', message: outdated })
  expect(f.getDocument(letter.id)).toMatchObject({
    analysisReleasedAt: null,
    analysisRevision: 0,
  })

  const unnamed = await f.send('POST', '/api/documents/analyze', {
    letters: [{ id: letter.id }],
  })
  expect(unnamed.statusCode).toBe(409)
  expect(unnamed.json()).toEqual({ code: 'outdated-page', message: outdated })

  const contradicting = await f.send('POST', '/api/documents/analyze', {
    letters: [
      { id: letter.id, revision: 0 },
      { id: letter.id, revision: 1 },
    ],
  })
  expect(contradicting.statusCode).toBe(400)
  expect(f.getDocument(letter.id)).toMatchObject({
    analysisReleasedAt: null,
    analysisRevision: 0,
  })

  // The same pair twice counts once, as before.
  const twice = await f.send('POST', '/api/documents/analyze', {
    letters: [
      { id: letter.id, revision: 0 },
      { id: letter.id, revision: 0 },
    ],
  })
  expect(twice.statusCode).toBe(200)
  expect(twice.json()).toEqual({
    queued: 1,
    queuedIds: [letter.id],
    skipped: [],
  })
  expect(f.getDocument(letter.id)?.analysisRevision).toBe(1)
})

it('"Doch privat" and trash need no revision and go through after a release', async () => {
  const f = await start()
  const letter = f.seed(letters.info, { receivedAt })
  const other = f.seed(letters.info, { receivedAt })
  for (const { id } of [letter, other])
    expect(
      (await f.send('POST', `/api/documents/${id}/analyze`, { revision: 0 }))
        .statusCode,
    ).toBe(200)

  expect(
    (await f.send('POST', `/api/documents/${letter.id}/private`)).statusCode,
  ).toBe(200)
  expect(f.getDocument(letter.id)).toMatchObject({
    source: 'privat',
    analysisReleasedAt: null,
    analysisRevision: 2,
  })
  expect(
    (await f.send('POST', '/api/trash', { ids: [other.id] })).statusCode,
  ).toBe(200)
  expect(f.getDocument(other.id)).toMatchObject({
    analysisReleasedAt: null,
    analysisRevision: 2,
  })
  expect(await f.worker.runOnce()).toBe(0)
  expect(f.fake.calls).toHaveLength(0)
})

it.each(['analyze', 'reanalyze'])(
  'a second click (%s) from a tab that missed the first release is refused and wakes nothing',
  async (path) => {
    const f = await start()
    const letter = f.seed(letters.info, { receivedAt })
    const first = await f.send('POST', `/api/documents/${letter.id}/analyze`, {
      revision: 0,
    })
    expect(first.statusCode).toBe(200)
    f.setTime('2026-11-28T10:07:00.000Z')
    const woken: number[] = []
    // The worker of the app behind the routes: a click wakes it this way.
    const worker = f.app.analysisWorker
    const resume = worker.resume.bind(worker)
    worker.resume = (id: number) => {
      woken.push(id)
      resume(id)
    }

    const second = await f.send('POST', `/api/documents/${letter.id}/${path}`, {
      ...(path === 'reanalyze' && { settings: f.settings }),
      revision: 0,
    })
    expect(second.statusCode).toBe(409)
    expect(second.json()).toEqual({ code: 'changed-letter', message: changed })
    expect(f.getDocument(letter.id)).toMatchObject({
      analysisStatus: 'pending',
      analysisReleasedAt: '2026-11-28T10:05:00.000Z',
      analysisRevision: 1,
    })
    expect(woken).toEqual([])
  },
)

it('"Erneut versuchen" from the view of an earlier failure is refused after text recognition ran again by command', async () => {
  const f = await start()
  const letter = f.seed(letters.info, { receivedAt, ocrStatus: 'error' })

  // The command "reprocess" starts the recognition again; it fails again.
  expect(reprocessDocument(f.db, letter.id)).toBe('queued')
  f.sqlite
    .prepare("UPDATE document SET ocr_status = 'error' WHERE id = ?")
    .run(letter.id)
  expect(f.shown(letter.id)).toBe(1)

  const late = await f.send('POST', `/api/documents/${letter.id}/retry`, {
    revision: 0,
  })
  expect(late.statusCode).toBe(409)
  expect(late.json()).toEqual({ code: 'changed-letter', message: changed })
  expect(f.getDocument(letter.id)).toMatchObject({
    ocrStatus: 'error',
    analysisRevision: 1,
  })
})

it.each([
  [
    'analyze',
    'a letter made private meanwhile',
    { analysisStatus: 'pending' as const },
    'private',
  ],
  [
    'reanalyze',
    'a letter already being analysed again',
    { analysisStatus: 'complete' as const },
    'reanalyze',
  ],
  [
    'retry',
    'a letter another tab already tried again',
    {
      analysisStatus: 'error' as const,
      analysisErrorCode: 'server_error' as const,
    },
    'retry',
  ],
  [
    'process',
    'a letter another tab already released from its page limit',
    { ocrStatus: 'pending' as const, heldPageCount: 40 },
    'process',
  ],
])(
  'a click (%s) with an older revision on %s answers "changed", not the state of the letter',
  async (path, _case, state, change) => {
    const f = await start()
    const letter = f.seed(letters.info, { receivedAt, ...state })
    const click = {
      revision: 0,
      ...(path === 'reanalyze' && { settings: f.settings }),
    }
    const first = await f.send(
      'POST',
      `/api/documents/${letter.id}/${change}`,
      change === 'private' ? undefined : click,
    )
    expect(first.statusCode).toBe(200)
    if (change === 'reanalyze')
      f.sqlite
        .prepare("UPDATE document SET analysis_status = 'running' WHERE id = ?")
        .run(letter.id)
    const before = f.getDocument(letter.id)

    const stale = await f.send(
      'POST',
      `/api/documents/${letter.id}/${path}`,
      click,
    )
    expect(stale.statusCode).toBe(409)
    expect(stale.json()).toEqual({ code: 'changed-letter', message: changed })
    expect(f.getDocument(letter.id)).toEqual(before)
  },
)

const retryUrl = '/api/settings/ai/hold/retry'
const holdChanged =
  'Der Stand der Analyse hat sich inzwischen geändert, deshalb hat PostFuchs keinen Brief geschickt. Sieh dir den neuen Stand an, bevor du es erneut versuchst.'

/** A letter whose click ran into an exhausted balance: the analysis is held. */
async function billingHold(f: Awaited<ReturnType<typeof start>>) {
  const letter = f.seed(letters.info, { receivedAt })
  const click = await f.send('POST', `/api/documents/${letter.id}/analyze`, {
    revision: 0,
  })
  expect(click.statusCode).toBe(200)
  f.fake.replies.push(apiError(402, 'billing_error'))
  expect(await f.app.analysisWorker.runOnce()).toBe(1)
  return letter
}

// "Erneut versuchen" in the hold notice names the hold and the state of its
// letter the page showed. Trash and restore keep the hold, but take the
// click back: a click made before them sends nothing (#293).
it('"Erneut versuchen" in the hold notice from before trash and restore sends nothing; a click on the new state sends the letter', async () => {
  const f = await start()
  const letter = await billingHold(f)
  const shown = await f.send('GET', '/api/settings/ai')
  expect(shown.json()).toMatchObject({
    analysisHold: { reason: 'billing', run: 1, retrying: false, revision: 1 },
  })

  await f.trashAndRestore(letter.id)
  const stale = await f.send('POST', retryUrl, { run: 1, revision: 1 })
  expect(stale.statusCode).toBe(409)
  // The refusal says why and carries the new state for the next click.
  expect(stale.json()).toMatchObject({
    code: 'analysis-hold-changed',
    message: holdChanged,
    settings: {
      analysisHold: { reason: 'billing', run: 1, retrying: false, revision: 3 },
    },
  })
  expect(f.getDocument(letter.id)).toMatchObject({
    analysisStatus: 'error',
    analysisReleasedAt: null,
    analysisRevision: 3,
  })
  expect(await f.app.analysisWorker.runOnce()).toBe(0)
  expect(f.fake.calls).toHaveLength(1)

  // The click on the state the refusal brought sends the letter.
  const again = await f.send('POST', retryUrl, { run: 1, revision: 3 })
  expect(again.statusCode).toBe(200)
  expect(again.json()).toMatchObject({
    analysisHold: { reason: 'billing', run: 1, retrying: true, revision: 4 },
  })
  expect(f.getDocument(letter.id)).toMatchObject({
    analysisStatus: 'pending',
    // Stamped by the settings' own clock.
    analysisReleasedAt: expect.any(String),
  })
  f.fake.replies.push(message(letters.info.expected))
  expect(await f.app.analysisWorker.runOnce()).toBe(1)
  expect(f.fake.calls).toHaveLength(2)
  expect(f.getDocument(letter.id)?.analysisStatus).toBe('complete')
})

it('"Erneut versuchen" from before an earlier retry neither sends nor changes the letter already on its way', async () => {
  const f = await start()
  const letter = await billingHold(f)
  const first = await f.send('POST', retryUrl, { run: 1, revision: 1 })
  expect(first.statusCode).toBe(200)
  expect(first.json()).toMatchObject({
    analysisHold: { reason: 'billing', run: 1, retrying: true, revision: 2 },
  })
  const before = f.getDocument(letter.id)

  const stale = await f.send('POST', retryUrl, { run: 1, revision: 1 })
  expect(stale.statusCode).toBe(409)
  expect(stale.json()).toMatchObject({
    code: 'analysis-hold-changed',
    message: holdChanged,
    settings: {
      analysisHold: { reason: 'billing', run: 1, retrying: true, revision: 2 },
    },
  })
  expect(f.getDocument(letter.id)).toEqual(before)
})

it('"Erneut versuchen" from before a new text recognition hears that the letter changed, not that it cannot go', async () => {
  const f = await start()
  const letter = await billingHold(f)
  expect(reprocessDocument(f.db, letter.id)).toBe('queued')

  const stale = await f.send('POST', retryUrl, { run: 1, revision: 1 })
  expect(stale.statusCode).toBe(409)
  expect(stale.json()).toMatchObject({
    code: 'analysis-hold-changed',
    message: holdChanged,
    settings: {
      analysisHold: { reason: 'billing', run: 1, retrying: false, revision: 2 },
    },
  })
  expect(f.getDocument(letter.id)).toMatchObject({
    ocrStatus: 'pending',
    analysisReleasedAt: null,
    analysisRevision: 2,
  })
})
