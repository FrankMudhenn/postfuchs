import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import Database from 'better-sqlite3'
import { expect, it, onTestFinished, vi } from 'vitest'
import { buildApp } from '../src/app.js'
import { loadConfig, type Config } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import { documents } from '../src/db/schema.js'
import { apiClient, shownAiSettings } from './api-client.js'
import { readAnalysisRevision } from './app-fixture.js'
import { fakeAnthropic, message } from './fake-anthropic.js'
import { tempEnvironment } from './fixtures.js'
import { letters } from './letters/letters.js'
import { createTextPdf } from './letters/pdf.js'

const password = 'synthetic-reanalysis-password-1'
const analyzedSummary =
  'Die Stadtwerke bitten um Überweisung von 123,45 EUR bis zum 15. Oktober 2026.'

let shaCounter = 0

function seedLetter(
  config: Config,
  values: Partial<typeof documents.$inferInsert> = {},
) {
  shaCounter += 1
  const sha = shaCounter.toString(16).padStart(64, '0')
  const { db, sqlite } = openDatabase(config.dataDir)
  try {
    const originalPath = `2026/11/${sha}/original.pdf`
    const ocrPath = `2026/11/${sha}/durchsuchbar.pdf`
    mkdirSync(join(config.archiveDir, dirname(originalPath)), {
      recursive: true,
    })
    const pdf = createTextPdf(letters.rechnung.lines)
    writeFileSync(join(config.archiveDir, originalPath), pdf)
    writeFileSync(join(config.archiveDir, ocrPath), pdf)
    return db
      .insert(documents)
      .values({
        sha256: sha,
        source: 'scan',
        originalFileName: 'scan-0001.pdf',
        originalPath,
        ocrPath,
        ocrSha256: createHash('sha256').update(pdf).digest('hex'),
        ocrStatus: 'complete',
        ...values,
      })
      .returning({ id: documents.id })
      .get().id
  } finally {
    sqlite.close()
  }
}

async function start(
  options: {
    key?: boolean
    worker?: boolean
    seed?: (config: Config) => void
    /** Answers for the letters the worker finds when it starts. */
    replies?: ReturnType<typeof message>[]
  } = {},
) {
  const { key = true, worker = true } = options
  const config = loadConfig({
    ...tempEnvironment(),
    ...(key ? { ANTHROPIC_API_KEY: 'dummy-not-real' } : {}),
  })
  options.seed?.(config)
  const fake = fakeAnthropic(...(options.replies ?? []))
  const app = buildApp(
    config,
    { enabled: false },
    { analysis: { fetch: fake.fetch, start: worker } },
  )
  onTestFinished(() => app.close())
  await app.ready()
  const sqlite = new Database(join(config.dataDir, 'postfuchs.sqlite'))
  onTestFinished(() => {
    sqlite.close()
  })
  const client = apiClient(app)
  await client.signUp('Ida.Test', password)
  const row = (id: number) =>
    sqlite
      .prepare(
        `SELECT source, ocr_status AS ocrStatus, analysis_status AS analysisStatus,
           analysis_attempts AS attempts, summary
         FROM document WHERE id = ?`,
      )
      .get(id)
  const runs = (id: number) =>
    sqlite
      .prepare(
        'SELECT outcome FROM analysis_run WHERE document_id = ? ORDER BY id',
      )
      .pluck()
      .all(id)
  const clickAnalysis = async (
    id: number,
    action: 'reanalyze' | 'retry',
    csrf?: null,
  ) =>
    client.send(
      'POST',
      `/api/documents/${id}/${action}`,
      {
        revision: readAnalysisRevision(sqlite, id),
        ...(action === 'reanalyze' && {
          settings: await shownAiSettings(client.send),
        }),
      },
      csrf,
    )
  return { app, config, fake, sqlite, client, row, runs, clickAnalysis }
}

it('refuses old, missing or inconsistent settings on a reanalysis click', async () => {
  const { app, client, config, fake, sqlite, runs } = await start({
    worker: false,
  })
  const id = seedLetter(config, { analysisStatus: 'complete' })
  const path = `/api/documents/${id}/reanalyze`
  const settings = await shownAiSettings(client.send)
  const old = await client.send('POST', path, { revision: 0 })
  expect(old.statusCode).toBe(409)
  expect(old.json().code).toBe('outdated-page')
  const invalid = await client.send('POST', path, {
    revision: 0,
    settings: { ...settings, boot: '' },
  })
  expect(invalid.statusCode).toBe(400)
  const wrong = await client.send('POST', path, {
    revision: 0,
    settings: { ...settings, activeProvider: 'openai' },
  })
  await app.analysisWorker.runOnce()
  expect(fake.calls.length).toBe(0)
  expect(runs(id)).toEqual([])
  expect(readAnalysisRevision(sqlite, id)).toBe(0)
  expect(wrong.statusCode).toBe(409)
  expect(wrong.json().code).toBe('analysis-settings-changed')
})

it('rejects a provider switch in another tab, then uses the household choice at send time', async () => {
  const { app, client, config, fake, sqlite, runs } = await start({
    worker: false,
  })
  const id = seedLetter(config, { analysisStatus: 'complete' })
  const path = `/api/documents/${id}/reanalyze`
  const other = apiClient(app)
  await other.signUp('Ida.Test', password)
  const key = await other.send('PUT', '/api/settings/ai/keys/openai', {
    apiKey: 'synthetic-reanalysis-openai-key',
  })
  expect(key.statusCode).toBe(200)
  const settings = await shownAiSettings(client.send)
  expect(settings).toMatchObject({ revision: 1, activeProvider: 'anthropic' })
  const change = (activeProvider: string) =>
    other.send('PATCH', '/api/settings/ai', { activeProvider })
  expect((await change('openai')).statusCode).toBe(200)
  const stale = await client.send('POST', path, { revision: 0, settings })
  expect(stale.statusCode).toBe(409)
  expect(stale.json().code).toBe('analysis-settings-changed')
  expect(readAnalysisRevision(sqlite, id)).toBe(0)
  expect(await app.analysisWorker.runOnce()).toBe(0)
  expect(fake.calls).toHaveLength(0)
  expect(runs(id)).toEqual([])

  // A new revision also matters if the provider name has come back.
  expect((await change('anthropic')).statusCode).toBe(200)
  expect(
    (await client.send('POST', path, { revision: 0, settings })).statusCode,
  ).toBe(409)
  expect((await change('openai')).statusCode).toBe(200)
  const current = await shownAiSettings(client.send)
  expect(current).toMatchObject({ revision: 4, activeProvider: 'openai' })
  const accepted = await client.send('POST', path, {
    revision: 0,
    settings: current,
  })
  expect(accepted.statusCode).toBe(200)
  expect(readAnalysisRevision(sqlite, id)).toBe(1)
  expect((await change('anthropic')).statusCode).toBe(200)
  fake.replies.push(message(letters.rechnung.expected))
  expect(await app.analysisWorker.runOnce()).toBe(1)
  expect(fake.calls.map(({ url }) => url)).toEqual([
    'https://api.anthropic.com/v1/messages',
  ])
  expect(runs(id)).toEqual(['complete'])
})

it('refuses the same settings revision from a page opened before a restart', async () => {
  const { app, config, client, sqlite, fake } = await start({ worker: false })
  const id = seedLetter(config, { analysisStatus: 'complete' })
  const settings = await shownAiSettings(client.send)
  await app.close()
  const restarted = buildApp(
    config,
    { enabled: false },
    { analysis: { fetch: fake.fetch, start: false } },
  )
  onTestFinished(() => restarted.close())
  const fresh = apiClient(restarted)
  await fresh.signUp('Ida.Test', password)
  const path = `/api/documents/${id}/reanalyze`
  const stale = await fresh.send('POST', path, { revision: 0, settings })
  expect(stale.statusCode).toBe(409)
  expect(stale.json().code).toBe('analysis-settings-changed')
  expect(readAnalysisRevision(sqlite, id)).toBe(0)
  expect(await restarted.analysisWorker.runOnce()).toBe(0)
  expect(fake.calls).toHaveLength(0)
  const accepted = await fresh.send('POST', path, {
    revision: 0,
    settings: await shownAiSettings(fresh.send),
  })
  expect(accepted.statusCode).toBe(200)
})

it('keeps a letter private even with a current provider confirmation', async () => {
  const { app, config, client, fake, runs } = await start({ worker: false })
  const id = seedLetter(config, { analysisStatus: 'complete' })
  const settings = await shownAiSettings(client.send)
  expect(
    (await client.send('POST', `/api/documents/${id}/private`)).statusCode,
  ).toBe(200)
  const click = await client.send('POST', `/api/documents/${id}/reanalyze`, {
    revision: 0,
    settings,
  })
  expect(click.statusCode).toBe(409)
  expect(click.json().code).toBe('changed-letter')
  expect(await app.analysisWorker.runOnce()).toBe(0)
  expect(runs(id)).toEqual([])
  expect(fake.calls).toHaveLength(0)
})

it('analyses a letter again at once and keeps everything changed by hand', async () => {
  let id = 0
  const context = await start({
    seed: (config) => {
      id = seedLetter(config)
    },
    replies: [message(letters.rechnung.expected)],
  })
  const { app, client, fake, sqlite } = context
  await app.analysisWorker.runOnce()
  expect(context.row(id)).toMatchObject({
    analysisStatus: 'complete',
    summary: analyzedSummary,
  })

  // Corrections by hand: a field, a tag, the case, a contract, and "paid".
  expect(
    (
      await client.send('PATCH', `/api/documents/${id}`, {
        summary: 'Von Hand: Stromrechnung Oktober',
      })
    ).statusCode,
  ).toBe(200)
  expect(
    (
      await client.send('POST', `/api/documents/${id}/tags`, {
        name: 'von-hand',
      })
    ).statusCode,
  ).toBe(200)
  const withCase = await client.send('PUT', `/api/documents/${id}/case`, {
    title: 'Strom von Hand',
  })
  expect(withCase.statusCode).toBe(200)
  const caseId = withCase.json<{ case: { id: number } }>().case.id
  const contract = await client.send('POST', '/api/contracts', {
    category: 'energie',
    providerName: 'Stadtwerke Musterstadt GmbH',
    title: 'Strom von Hand',
  })
  expect(contract.statusCode).toBe(201)
  const contractId = contract.json<{ id: number }>().id
  expect(
    (await client.send('PUT', `/api/documents/${id}/contracts/${contractId}`))
      .statusCode,
  ).toBe(200)
  // There is no route for "paid" yet (#6); as the payments page will set it.
  sqlite
    .prepare(
      `UPDATE payment SET status = 'bezahlt', paid_at = '2026-11-20T09:00:00.000Z'
       WHERE document_id = ?`,
    )
    .run(id)

  // The new answer differs in every point the user changed. The correction
  // after the analysis hands all details of the letter to the user, so the
  // sender stays as well (docs/architektur.md, "Korrekturen").
  fake.replies.push(
    message({
      ...letters.rechnung.expected,
      sender_name: 'Erfundene Inkasso KG',
      summary: 'Neue Kurzfassung der KI',
      keywords: ['neu-von-der-ki'],
      payment: { ...letters.rechnung.expected.payment!, amount: '999.99' },
      contract: {
        kind: 'vertrag',
        title: 'Neuer Vertrag der KI',
        contract_number: 'KI-0001',
        premium_amount: null,
        premium_interval: null,
        category: 'sonstiges',
        end_date: null,
        notice_period: null,
        next_premium_change: null,
      },
    }),
  )
  const response = await context.clickAnalysis(id, 'reanalyze')
  expect(response.statusCode).toBe(200)
  expect(response.json<unknown>()).toMatchObject({
    analysisStatus: 'pending',
    status: 'in-arbeit',
  })

  // No runOnce here: the next regular pass would be a minute away.
  await vi.waitFor(() => expect(context.runs(id)).toHaveLength(2), {
    timeout: 5000,
  })
  expect(context.runs(id)).toEqual(['complete', 'complete'])
  expect(fake.calls).toHaveLength(2)

  const detail = (await client.send('GET', `/api/documents/${id}`)).json<{
    analysisStatus: string
    summary: string
    sender: { name: string }
    tags: { name: string }[]
    case: { id: number; title: string }
    contracts: { id: number; title: string }[]
  }>()
  expect(detail).toMatchObject({
    analysisStatus: 'complete',
    summary: 'Von Hand: Stromrechnung Oktober',
    sender: { name: 'Stadtwerke Musterstadt GmbH' },
    case: { id: caseId, title: 'Strom von Hand' },
  })
  expect(detail.tags.map(({ name }) => name)).toEqual([
    'rechnung',
    'stadtwerke',
    // NOCASE sorts by byte value: "ü" comes after "v".
    'von-hand',
    'überweisung',
  ])
  expect(detail.contracts).toEqual([
    expect.objectContaining({ id: contractId, title: 'Strom von Hand' }),
  ])
  expect(
    sqlite
      .prepare(
        `SELECT status, amount_cents AS amountCents, paid_at AS paidAt
         FROM payment WHERE document_id = ?`,
      )
      .all(id),
  ).toEqual([
    {
      status: 'bezahlt',
      amountCents: 12345,
      paidAt: '2026-11-20T09:00:00.000Z',
    },
  ])
  expect(sqlite.prepare('SELECT count(*) FROM contract').pluck().get()).toBe(1)
})

it('takes over new readings for details nobody changed by hand', async () => {
  let id = 0
  const context = await start({
    seed: (config) => {
      id = seedLetter(config)
    },
    replies: [message(letters.rechnung.expected)],
  })
  await context.app.analysisWorker.runOnce()
  expect(context.row(id)).toMatchObject({ summary: analyzedSummary })

  context.fake.replies.push(
    message({
      ...letters.rechnung.expected,
      summary: 'Neue Kurzfassung der KI',
      payment: { ...letters.rechnung.expected.payment!, amount: '130.00' },
    }),
  )
  const response = await context.clickAnalysis(id, 'reanalyze')
  expect(response.statusCode).toBe(200)
  await vi.waitFor(() => expect(context.runs(id)).toHaveLength(2), {
    timeout: 5000,
  })
  expect(context.row(id)).toMatchObject({
    analysisStatus: 'complete',
    summary: 'Neue Kurzfassung der KI',
  })
  expect(
    context.sqlite
      .prepare('SELECT amount_cents FROM payment WHERE document_id = ?')
      .pluck()
      .all(id),
  ).toEqual([13000])
})

it('also takes a failed analysis, and answers 404 for an unknown letter', async () => {
  let id = 0
  const context = await start({
    worker: false,
    seed: (config) => {
      id = seedLetter(config, {
        analysisStatus: 'error',
        analysisErrorCode: 'refusal',
        analysisAttempts: 3,
      })
    },
  })
  const response = await context.clickAnalysis(id, 'reanalyze')
  expect(response.statusCode).toBe(200)
  expect(context.row(id)).toMatchObject({
    analysisStatus: 'pending',
    attempts: 0,
  })
  const missing = await context.client.send(
    'POST',
    '/api/documents/999/reanalyze',
    { revision: 0, settings: await shownAiSettings(context.client.send) },
  )
  expect(missing.statusCode).toBe(404)
  expect(missing.json<unknown>()).toEqual({
    code: 'letter-not-found',
    message: 'Der Brief wurde nicht gefunden.',
  })
})

it('never sends a letter from "privat" again', async () => {
  let id = 0
  const context = await start({
    seed: (config) => {
      id = seedLetter(config, { source: 'privat', analysisStatus: 'skipped' })
    },
  })
  const before = context.sqlite
    .prepare('SELECT * FROM document WHERE id = ?')
    .get(id)

  const response = await context.clickAnalysis(id, 'reanalyze')
  expect(response.statusCode).toBe(409)
  expect(response.json<unknown>()).toEqual({
    code: 'private-letter',
    message: 'Briefe aus dem Ordner „privat“ werden nie an die KI geschickt.',
  })
  await context.app.analysisWorker.runOnce()
  expect(context.fake.calls).toHaveLength(0)
  expect(
    context.sqlite.prepare('SELECT * FROM document WHERE id = ?').get(id),
  ).toEqual(before)
  expect(context.runs(id)).toEqual([])
})

it('refuses "privat" in the route itself, whatever the status says', async () => {
  let id = 0
  const context = await start({
    worker: false,
    seed: (config) => {
      id = seedLetter(config, { source: 'privat', analysisStatus: 'skipped' })
    },
  })
  // Without the database's own guard, so the route's check stands on its own.
  context.sqlite.exec(`DROP TRIGGER document_private_skip_analysis;
    DROP TRIGGER document_private_no_analysis;`)
  context.sqlite
    .prepare("UPDATE document SET analysis_status = 'complete' WHERE id = ?")
    .run(id)

  const response = await context.clickAnalysis(id, 'reanalyze')
  expect(response.statusCode).toBe(409)
  expect(response.json<unknown>()).toEqual({
    code: 'private-letter',
    message: 'Briefe aus dem Ordner „privat“ werden nie an die KI geschickt.',
  })
  expect(context.row(id)).toMatchObject({
    source: 'privat',
    analysisStatus: 'complete',
  })
})

it('needs a usable key and leaves the letter as it is without one', async () => {
  let id = 0
  const context = await start({
    key: false,
    seed: (config) => {
      id = seedLetter(config, { analysisStatus: 'complete' })
    },
  })
  const response = await context.clickAnalysis(id, 'reanalyze')
  expect(response.statusCode).toBe(409)
  expect(response.json<unknown>()).toEqual({
    code: 'ai-key-missing',
    message:
      'Für die Auswertung fehlt ein KI-Schlüssel. Du kannst ihn in den Einstellungen eintragen.',
  })
  expect(context.row(id)).toMatchObject({ analysisStatus: 'complete' })
})

it('sends a letter only once, however often the button is pressed', async () => {
  let id = 0
  const context = await start({
    seed: (config) => {
      id = seedLetter(config, { analysisStatus: 'complete' })
    },
  })
  const { fake } = context
  let answer: (() => void) | undefined
  fake.replies.push(async () => {
    await new Promise<void>((resolve) => {
      answer = resolve
    })
    return message(letters.rechnung.expected)()
  })

  const first = await context.clickAnalysis(id, 'reanalyze')
  expect(first.statusCode).toBe(200)
  await vi.waitFor(() => expect(fake.calls).toHaveLength(1), { timeout: 5000 })
  expect(context.row(id)).toMatchObject({ analysisStatus: 'running' })

  try {
    const second = await context.clickAnalysis(id, 'reanalyze')
    expect(second.statusCode).toBe(409)
    expect(second.json<unknown>()).toEqual({
      code: 'letter-analyzing',
      message: 'Der Brief wird gerade ausgewertet.',
    })
  } finally {
    // Also on failure, so closing the app does not wait for this answer.
    answer!()
  }
  await vi.waitFor(() => expect(context.runs(id)).toEqual(['complete']), {
    timeout: 5000,
  })
  await context.app.analysisWorker.runOnce()
  expect(fake.calls).toHaveLength(1)
  expect(context.row(id)).toMatchObject({
    analysisStatus: 'complete',
    summary: analyzedSummary,
  })
})

it('does not queue a waiting letter twice', async () => {
  let id = 0
  const context = await start({
    worker: false,
    seed: (config) => {
      id = seedLetter(config, { analysisStatus: 'complete' })
    },
  })
  const first = await context.clickAnalysis(id, 'reanalyze')
  expect(first.statusCode).toBe(200)
  context.sqlite
    .prepare('UPDATE document SET analysis_attempts = 2 WHERE id = ?')
    .run(id)
  const second = await context.clickAnalysis(id, 'reanalyze')
  expect(second.statusCode).toBe(200)
  expect(second.json<unknown>()).toMatchObject({ analysisStatus: 'pending' })
  // Untouched by the second request.
  expect(context.row(id)).toMatchObject({
    analysisStatus: 'pending',
    attempts: 2,
  })
})

it('waits for the text recognition first', async () => {
  let id = 0
  const context = await start({
    seed: (config) => {
      id = seedLetter(config, { ocrStatus: 'running' })
    },
  })
  const response = await context.clickAnalysis(id, 'reanalyze')
  expect(response.statusCode).toBe(409)
  expect(response.json<unknown>()).toEqual({
    code: 'ocr-pending',
    message:
      'Der Text dieses Briefs ist noch nicht erkannt. Bitte versuche es später.',
  })
  expect(context.row(id)).toMatchObject({
    ocrStatus: 'running',
    analysisStatus: 'pending',
  })
})

it('points to "Erneut versuchen" when the text recognition failed', async () => {
  let id = 0
  const context = await start({
    seed: (config) => {
      id = seedLetter(config, { ocrStatus: 'error' })
    },
  })
  const response = await context.clickAnalysis(id, 'reanalyze')
  expect(response.statusCode).toBe(409)
  expect(response.json<unknown>()).toEqual({
    code: 'ocr-failed',
    message:
      'Die Texterkennung dieses Briefs ist fehlgeschlagen. Bitte nutze zuerst „Erneut versuchen“.',
  })
  expect(context.row(id)).toMatchObject({
    ocrStatus: 'error',
    analysisStatus: 'pending',
  })
})

it('starts a failed analysis at once after "Erneut versuchen"', async () => {
  let id = 0
  const context = await start({
    seed: (config) => {
      // Retries used up, as the worker leaves them: no automatic retry.
      id = seedLetter(config, {
        analysisStatus: 'error',
        analysisErrorCode: 'server_error',
        analysisAttempts: 3,
        analysisNextAttemptAt: null,
      })
    },
  })
  await context.app.analysisWorker.runOnce()
  expect(context.fake.calls).toHaveLength(0)
  context.fake.replies.push(message(letters.rechnung.expected))

  const response = await context.clickAnalysis(id, 'retry')
  expect(response.statusCode).toBe(200)
  await vi.waitFor(() => expect(context.runs(id)).toEqual(['complete']), {
    timeout: 5000,
  })
  expect(context.row(id)).toMatchObject({
    analysisStatus: 'complete',
    summary: analyzedSummary,
  })
})

it('sends only the letter started by hand while the queue is held after a rejected request format', async () => {
  let rejected = 0
  let waiting = 0
  let unrecognised = 0
  const context = await start({
    seed: (config) => {
      rejected = seedLetter(config, { analysisStatus: 'pending' })
      waiting = seedLetter(config, { analysisStatus: 'pending' })
      unrecognised = seedLetter(config, { ocrStatus: 'error' })
    },
    replies: [
      () =>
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
    ],
  })
  await vi.waitFor(() => expect(context.runs(rejected)).toEqual(['error']), {
    timeout: 5000,
  })

  // Starting the text recognition again does not lift the hold.
  const ocr = await context.clickAnalysis(unrecognised, 'retry')
  expect(ocr.statusCode).toBe(200)
  await context.app.analysisWorker.runOnce()
  expect(context.fake.calls).toHaveLength(1)
  expect(context.row(waiting)).toMatchObject({ analysisStatus: 'pending' })
  // Not even once its text is recognised again.
  context.sqlite
    .prepare(
      "UPDATE document SET ocr_status = 'complete', analysis_status = 'pending' WHERE id = ?",
    )
    .run(unrecognised)
  await context.app.analysisWorker.runOnce()
  expect(context.fake.calls).toHaveLength(1)
  expect(context.row(unrecognised)).toMatchObject({
    analysisStatus: 'pending',
  })

  // "Erneut versuchen" sends that letter; once it goes through, the waiting
  // letter follows.
  context.fake.replies.push(
    message(letters.rechnung.expected),
    message(letters.rechnung.expected),
  )
  const response = await context.clickAnalysis(rejected, 'retry')
  expect(response.statusCode).toBe(200)
  await vi.waitFor(
    () => expect(context.runs(rejected)).toEqual(['error', 'complete']),
    { timeout: 5000 },
  )
  await vi.waitFor(() => expect(context.runs(waiting)).toEqual(['complete']), {
    timeout: 5000,
  })
})

it('requires a sign-in and the CSRF token', async () => {
  let id = 0
  const context = await start({
    seed: (config) => {
      id = seedLetter(config, { analysisStatus: 'complete' })
    },
  })
  const withoutToken = await context.clickAnalysis(id, 'reanalyze', null)
  expect(withoutToken.statusCode).toBe(403)
  const signedOut = await context.app.inject({
    method: 'POST',
    url: `/api/documents/${id}/reanalyze`,
    payload: {
      revision: readAnalysisRevision(context.sqlite, id),
      settings: await shownAiSettings(context.client.send),
    },
  })
  expect(signedOut.statusCode).toBe(401)
  expect(context.row(id)).toMatchObject({ analysisStatus: 'complete' })
  expect(context.fake.calls).toHaveLength(0)
})
