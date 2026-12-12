import type { AiSettings } from '@postfuchs/shared'
import { expect, it, onTestFinished, vi } from 'vitest'
import { releaseForAnalysis } from '../src/analysis/release.js'
import { buildApp } from '../src/app.js'
import {
  aiProviderSettings,
  aiSettings,
  aiSettingsRevision,
  analysisRuns,
  documents,
  householdSettings,
} from '../src/db/schema.js'
import { analysisFixture } from './analysis-fixture.js'
import { apiClient, shownAiSettings } from './api-client.js'
import { setHouseholdLanguage } from '../src/settings/household.js'
import { message } from './fake-anthropic.js'
import { openAiResponse } from './fake-openai.js'
import { letters } from './letters/letters.js'

const householdUrl = '/api/settings/household'
const aiUrl = '/api/settings/ai'

async function start(f = analysisFixture()) {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(f.now())
  onTestFinished(() => {
    vi.useRealTimers()
  })
  const app = buildApp(
    f.config,
    { enabled: false },
    { now: f.now, analysis: { fetch: f.fake.fetch, start: false } },
  )
  onTestFinished(() => app.close())
  const client = apiClient(app)
  await client.signUp('testkonto', 'synthetic-household-password-1')
  return { app, send: client.send, f }
}

async function configureAnthropic(send: ReturnType<typeof apiClient>['send']) {
  const response = await send('PUT', '/api/settings/ai/keys/anthropic', {
    apiKey: 'sk-ant-erfunden-Mohn7Klee8-A1B2',
  })
  expect(response.statusCode).toBe(200)
  expect(response.json<AiSettings>()).toMatchObject({
    revision: 1,
    activeProvider: 'anthropic',
    providers: { anthropic: { keySource: 'settings', keyRevision: 1 } },
  })
}

it('defaults to German without a stored row and persists English', async () => {
  const { send, f } = await start()
  expect(f.db.select().from(householdSettings).all()).toEqual([])

  const initial = await send('GET', householdUrl)
  expect(initial.statusCode).toBe(200)
  expect(initial.json<unknown>()).toEqual({ language: 'de' })
  expect(f.db.select().from(householdSettings).all()).toEqual([])

  const updated = await send('PUT', householdUrl, { language: 'en' })
  expect(updated.statusCode).toBe(200)
  expect(updated.json<unknown>()).toEqual({ language: 'en' })

  const saved = await send('GET', householdUrl)
  expect(saved.statusCode).toBe(200)
  expect(saved.json<unknown>()).toEqual({ language: 'en' })
  expect(f.db.select().from(householdSettings).all()).toEqual([
    { id: 1, language: 'en' },
  ])
})

it.each([
  ['unsupported language', { language: 'fr' }],
  ['empty language', { language: '' }],
  ['missing language', {}],
  ['extra field', { language: 'de', extra: true }],
  ['number', { language: 1 }],
  ['null', { language: null }],
])('rejects %s and keeps the stored language', async (_label, payload) => {
  const { send, f } = await start()
  expect((await send('PUT', householdUrl, { language: 'en' })).statusCode).toBe(
    200,
  )

  const response = await send('PUT', householdUrl, payload)

  expect(response.statusCode).toBe(400)
  expect(response.json<unknown>()).toEqual({
    code: 'invalid-input',
    message: 'Bitte überprüfe deine Eingaben.',
  })
  expect(f.db.select().from(householdSettings).all()).toEqual([
    { id: 1, language: 'en' },
  ])
})

it('requires a sign-in to read or write and a CSRF token to write', async () => {
  const { app, send, f } = await start()
  expect((await send('PUT', householdUrl, { language: 'en' })).statusCode).toBe(
    200,
  )
  const visitor = apiClient(app)
  await visitor.session()

  const read = await visitor.send('GET', householdUrl)
  expect(read.statusCode).toBe(401)
  expect(read.json<unknown>()).toEqual({
    code: 'sign-in-required',
    message: 'Bitte melde dich an.',
  })
  const write = await visitor.send('PUT', householdUrl, { language: 'de' })
  expect(write.statusCode).toBe(401)
  expect(write.json<unknown>()).toEqual({
    code: 'sign-in-required',
    message: 'Bitte melde dich an.',
  })
  expect(f.db.select().from(householdSettings).all()).toEqual([
    { id: 1, language: 'en' },
  ])

  const withoutToken = await send('PUT', householdUrl, { language: 'de' }, null)
  expect(withoutToken.statusCode).toBe(403)
  expect(withoutToken.json<unknown>()).toEqual({
    code: 'csrf-invalid',
    messageCode: 'csrf-invalid',
    message:
      'Die Anfrage wurde aus Sicherheitsgründen abgelehnt. Bitte lade die Seite neu.',
  })
  expect(f.db.select().from(householdSettings).all()).toEqual([
    { id: 1, language: 'en' },
  ])
})

it('keeps the hold, releases, AI settings and every letter unchanged without sending anything', async () => {
  const { app, send, f } = await start()
  await configureAnthropic(send)
  const waiting = f.seed(letters.rechnung)
  const completed = f.seed(letters.info, {
    analysisStatus: 'complete',
    analysisAttempts: 1,
    analyzedAt: '2026-11-21T09:10:01.000Z',
    subject: 'Information über Preisanpassung',
    summary: 'Ab Januar gelten neue Preise.',
  })
  const privateLetter = f.seed(letters.mahnung, {
    source: 'privat',
    analysisStatus: 'skipped',
    subject: 'Private Notiz',
  })
  const failed = f.seed(letters.info, {
    analysisStatus: 'error',
    analysisAttempts: 1,
    analysisErrorCode: 'request_format',
  })
  f.db
    .insert(analysisRuns)
    .values([
      {
        documentId: completed.id,
        startedAt: '2026-11-21T09:10:00.000Z',
        finishedAt: '2026-11-21T09:10:01.000Z',
        outcome: 'complete',
        provider: 'anthropic',
        model: 'claude-opus-5-5',
      },
      {
        documentId: failed.id,
        startedAt: '2026-11-21T09:30:00.000Z',
        finishedAt: '2026-11-21T09:30:01.000Z',
        outcome: 'error',
        errorCode: 'request_format',
        provider: 'anthropic',
        model: 'claude-opus-5-5',
      },
    ])
    .run()
  expect(
    releaseForAnalysis(f.db, [{ id: waiting.id, revision: 0 }], f.now()),
  ).toEqual([1])
  app.analysisWorker.start()
  expect(await app.analysisWorker.runOnce()).toBe(0)
  const wake = vi.spyOn(app.analysisWorker, 'wake')

  // Holds are derived from analysis_run. A letter's release lives in document.
  const storedState = () => ({
    documents: f.db.select().from(documents).orderBy(documents.id).all(),
    runs: f.db.select().from(analysisRuns).orderBy(analysisRuns.id).all(),
    aiSettings: f.db.select().from(aiSettings).orderBy(aiSettings.id).all(),
    revisions: f.db
      .select()
      .from(aiSettingsRevision)
      .orderBy(aiSettingsRevision.id)
      .all(),
    providers: f.db
      .select()
      .from(aiProviderSettings)
      .orderBy(aiProviderSettings.provider)
      .all(),
  })
  const before = storedState()
  expect(before.documents).toMatchObject([
    {
      id: 1,
      analysisStatus: 'pending',
      analysisRevision: 1,
      analysisReleasedAt: '2026-11-21T10:00:00.000Z',
    },
    {
      id: 2,
      analysisStatus: 'complete',
      summary: 'Ab Januar gelten neue Preise.',
    },
    { id: 3, source: 'privat', analysisStatus: 'skipped' },
    { id: 4, analysisStatus: 'error', analysisErrorCode: 'request_format' },
  ])
  const expectedAiState = {
    revision: 1,
    waitingDocuments: 1,
    analysisHold: {
      reason: 'request_format',
      run: 2,
      retrying: false,
      revision: 0,
    },
  }
  const aiBefore = await send('GET', aiUrl)
  expect(aiBefore.statusCode).toBe(200)
  expect(aiBefore.json<AiSettings>()).toMatchObject(expectedAiState)
  expect((await send('GET', householdUrl)).json<unknown>()).toEqual({
    language: 'de',
  })

  for (const [language, expected] of [
    ['en', { language: 'en' }],
    ['de', { language: 'de' }],
    ['en', { language: 'en' }],
  ] as const) {
    const updated = await send('PUT', householdUrl, { language })
    expect(updated.statusCode).toBe(200)
    expect(updated.json<unknown>()).toEqual(expected)
  }

  expect(await app.analysisWorker.runOnce()).toBe(0)
  expect(wake).not.toHaveBeenCalled()
  expect(f.fake.calls).toHaveLength(0)
  const aiAfter = await send('GET', aiUrl)
  expect(aiAfter.statusCode).toBe(200)
  expect(aiAfter.json<AiSettings>()).toMatchObject(expectedAiState)
  expect(storedState()).toEqual(before)
  expect(f.getDocument(privateLetter.id)).toEqual(before.documents[2])
})

it('sends only the new letter with English instructions after the change', async () => {
  const { app, send, f } = await start()
  await configureAnthropic(send)
  const existing = f.seed(letters.info)
  f.fake.replies.push(message(letters.info.expected))
  expect(await app.analysisWorker.runOnce()).toBe(1)
  expect(f.fake.calls).toHaveLength(1)
  const before = f.getDocument(existing.id)
  expect(before).toMatchObject({
    analysisStatus: 'complete',
    subject: 'Information über Preisanpassung',
  })
  f.fake.calls.length = 0

  const updated = await send('PUT', householdUrl, { language: 'en' })
  expect(updated.statusCode).toBe(200)
  expect(updated.json<unknown>()).toEqual({ language: 'en' })
  const next = f.seed(letters.info)
  f.fake.replies.push(
    message({
      ...letters.info.expected,
      subject: 'Notice of new prices',
      summary: 'New prices apply from January 2027. No action is required.',
    }),
  )

  expect(await app.analysisWorker.runOnce()).toBe(1)
  expect(await app.analysisWorker.runOnce()).toBe(0)
  expect(f.fake.calls).toHaveLength(1)
  const body = f.fake.calls[0]?.body as {
    system: string
    messages: { content: { source: { data: string } }[] }[]
  }
  expect(body.system).toContain(
    'Write an English subject of around 80 characters or fewer, an English summary of one to three sentences without repeating IBANs, and up to six lowercase English nouns as keywords.',
  )
  expect(body.system).toContain(
    'each with a short English title saying what to do',
  )
  expect(body.system).not.toContain('German subject')
  expect(
    Buffer.from(body.messages[0]!.content[0]!.source.data, 'base64').toString(
      'utf8',
    ),
  ).toContain('% Testbrief 2\n')
  expect(f.getDocument(existing.id)).toEqual(before)
  expect(f.getDocument(next.id)).toMatchObject({
    analysisStatus: 'complete',
    subject: 'Notice of new prices',
    summary: 'New prices apply from January 2027. No action is required.',
  })
  expect(
    f.db.select().from(analysisRuns).orderBy(analysisRuns.id).all(),
  ).toMatchObject([
    { documentId: 1, outcome: 'complete' },
    { documentId: 2, outcome: 'complete' },
  ])
})

it('gives OpenAI the instructions in the household language read before sending', async () => {
  const f = analysisFixture({ provider: 'openai' })
  setHouseholdLanguage(f.db, 'en')
  f.seed(letters.info)
  f.fake.replies.push(openAiResponse(letters.info.expected))

  expect(await f.worker.runOnce()).toBe(1)
  expect(f.fake.calls).toHaveLength(1)
  const { instructions } = f.fake.calls[0]!.body as { instructions: string }
  expect(instructions).toContain(
    'Write an English subject of around 80 characters or fewer, an English summary of one to three sentences without repeating IBANs, and up to six lowercase English nouns as keywords.',
  )
  expect(instructions).toContain(
    'each with a short English title saying what to do',
  )
  expect(instructions).not.toContain('German subject')
})

it('re-analyses a letter in the language that applies at the click, never because of the change', async () => {
  const { app, send, f } = await start()
  await configureAnthropic(send)
  const letter = f.seed(letters.info)
  f.fake.replies.push(message(letters.info.expected))
  expect(await app.analysisWorker.runOnce()).toBe(1)
  expect(f.fake.calls).toHaveLength(1)
  const first = f.fake.calls[0]!.body as { system: string }
  expect(first.system).toContain('Write a German subject')

  const updated = await send('PUT', householdUrl, { language: 'en' })
  expect(updated.statusCode).toBe(200)
  expect(await app.analysisWorker.runOnce()).toBe(0)
  expect(f.fake.calls).toHaveLength(1)
  expect(f.getDocument(letter.id)).toMatchObject({
    analysisStatus: 'complete',
    subject: 'Information über Preisanpassung',
  })

  const click = await send('POST', `/api/documents/${letter.id}/reanalyze`, {
    settings: await shownAiSettings(send),
    revision: 0,
  })
  expect(click.statusCode).toBe(200)
  f.fake.replies.push(
    message({ ...letters.info.expected, subject: 'Notice of new prices' }),
  )
  expect(await app.analysisWorker.runOnce()).toBe(1)
  expect(f.fake.calls).toHaveLength(2)
  const second = f.fake.calls[1]!.body as { system: string }
  expect(second.system).toContain(
    'Write an English subject of around 80 characters or fewer, an English summary of one to three sentences without repeating IBANs, and up to six lowercase English nouns as keywords.',
  )
  expect(second.system).not.toContain('German subject')
  expect(f.getDocument(letter.id)).toMatchObject({
    analysisStatus: 'complete',
    subject: 'Notice of new prices',
  })
})

it('takes German for a stored language this version does not know', async () => {
  const { app, send, f } = await start()
  await configureAnthropic(send)
  f.db.$client
    .prepare("INSERT INTO household_settings (id, language) VALUES (1, 'fr')")
    .run()

  const response = await send('GET', householdUrl)
  expect(response.statusCode).toBe(200)
  expect(response.json<unknown>()).toEqual({ language: 'de' })

  // The analysis, too, writes German then.
  f.seed(letters.info)
  f.fake.replies.push(message(letters.info.expected))
  expect(await app.analysisWorker.runOnce()).toBe(1)
  expect(f.fake.calls).toHaveLength(1)
  const { system } = f.fake.calls[0]!.body as { system: string }
  expect(system).toContain('Write a German subject')
  expect(system).not.toContain('English')
})

it('reads the language again for every letter of the same pass', async () => {
  const { app, send, f } = await start()
  await configureAnthropic(send)
  expect((await send('PUT', householdUrl, { language: 'en' })).statusCode).toBe(
    200,
  )
  const first = f.seed(letters.info)
  const second = f.seed(letters.rechnung)
  // The change arrives while the first letter's answer is still pending.
  f.fake.replies.push((init) => {
    setHouseholdLanguage(f.db, 'de')
    return message(letters.info.expected)(init)
  })
  f.fake.replies.push(message(letters.rechnung.expected))

  expect(await app.analysisWorker.runOnce()).toBe(2)
  expect(f.fake.calls).toHaveLength(2)
  const [english, german] = f.fake.calls.map(
    ({ body }) => (body as { system: string }).system,
  )
  expect(english).toContain('Write an English subject')
  expect(english).not.toContain('German subject')
  expect(german).toContain('Write a German subject')
  expect(german).not.toContain('English')
  expect(f.getDocument(first.id)).toMatchObject({ analysisStatus: 'complete' })
  expect(f.getDocument(second.id)).toMatchObject({
    analysisStatus: 'complete',
  })
})
