import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Writable } from 'node:stream'
import { aiSettingsSchema, statusResponseSchema } from '@postfuchs/shared'
import { eq } from 'drizzle-orm'
import { expect, it, onTestFinished, vi } from 'vitest'
import { buildApp } from '../src/app.js'
import { loadConfig, type Config } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import {
  aiProviderSettings,
  analysisRuns,
  documents,
} from '../src/db/schema.js'
import { apiClient } from './api-client.js'
import {
  anthropicModel,
  apiError,
  fakeAnthropic,
  message,
} from './fake-anthropic.js'
import { openAiError, openAiResponse } from './fake-openai.js'
import { tempEnvironment } from './fixtures.js'
import { letters } from './letters/letters.js'
import { createTextPdf } from './letters/pdf.js'

const anthropicKey = 'sk-ant-erfunden-Quark7Zebra9Wolke-1A2B'
const replacedKey = 'sk-ant-erfunden-Nebel3Kiesel8Moos-9Z8Y'
const openAiKey = 'sk-proj-erfunden-Ahorn5Birke2Eibe-C3D4'
const password = 'synthetic-settings-password-1'

function startApp(
  config: Config = loadConfig(tempEnvironment()),
  options: { start?: boolean; logs?: string[]; now?: () => Date } = {},
) {
  const fake = fakeAnthropic()
  const logs = options.logs ?? []
  const app = buildApp(
    config,
    { enabled: false },
    {
      analysis: { fetch: fake.fetch, start: options.start ?? false },
      now: options.now,
      logStream: new Writable({
        write(chunk, _encoding, done) {
          logs.push(String(chunk))
          done()
        },
      }),
    },
  )
  onTestFinished(() => app.close())
  return { app, fake, config, logs }
}

async function signedIn(app: ReturnType<typeof startApp>['app']) {
  const client = apiClient(app)
  await client.signUp('Ida.Test', password)
  return client
}

function settingsOf(response: { json: <T>() => T }) {
  return aiSettingsSchema.parse(response.json<unknown>())
}

/** All bytes PostFuchs keeps in the database (including WAL and journal files). */
function databaseBytes(dataDir: string) {
  return Buffer.concat(
    readdirSync(dataDir)
      .filter((name) => name.startsWith('postfuchs.sqlite'))
      .map((name) => readFileSync(join(dataDir, name))),
  )
}

function seedLetter(config: Config, sha: string) {
  const { db, sqlite } = openDatabase(config.dataDir)
  try {
    const originalPath = `2026/11/${sha.repeat(64)}/original.pdf`
    const ocrPath = join(dirname(originalPath), 'durchsuchbar.pdf')
    mkdirSync(join(config.archiveDir, dirname(originalPath)), {
      recursive: true,
    })
    const pdf = createTextPdf(letters.info.lines)
    writeFileSync(join(config.archiveDir, originalPath), pdf)
    writeFileSync(join(config.archiveDir, ocrPath), pdf)
    return db
      .insert(documents)
      .values({
        sha256: sha.repeat(64),
        source: 'scan',
        originalFileName: 'test.pdf',
        originalPath,
        ocrPath,
        ocrSha256: createHash('sha256').update(pdf).digest('hex'),
        ocrStatus: 'complete',
      })
      .returning({ id: documents.id })
      .get().id
  } finally {
    sqlite.close()
  }
}

function readDocuments(config: Config) {
  const { db, sqlite } = openDatabase(config.dataDir)
  try {
    return {
      documents: db.select().from(documents).orderBy(documents.id).all(),
      runs: db
        .select({
          documentId: analysisRuns.documentId,
          provider: analysisRuns.provider,
        })
        .from(analysisRuns)
        .orderBy(analysisRuns.id)
        .all(),
    }
  } finally {
    sqlite.close()
  }
}

it('keeps every settings route behind the sign-in and the CSRF check', async () => {
  const { app, fake } = startApp()
  for (const [method, url, payload] of [
    ['GET', '/api/settings/ai'],
    ['GET', '/api/settings/ai/costs'],
    ['PATCH', '/api/settings/ai'],
    ['PUT', '/api/settings/ai/keys/anthropic', { apiKey: anthropicKey }],
    ['DELETE', '/api/settings/ai/keys/anthropic?ifKey=0'],
    ['POST', '/api/settings/ai/keys/anthropic/check'],
    ['POST', '/api/settings/ai/hold/retry', { run: 1, revision: 0 }],
  ] as const) {
    const response = await app.inject({ method, url, payload })
    expect(response.statusCode, `${method} ${url}`).toBe(401)
    expect(response.json<unknown>()).toEqual({
      code: 'sign-in-required',
      message: 'Bitte melde dich an.',
    })
  }

  const client = await signedIn(app)
  for (const [method, url, payload] of [
    ['PUT', '/api/settings/ai/keys/anthropic', { apiKey: anthropicKey }],
    ['DELETE', '/api/settings/ai/keys/anthropic?ifKey=0'],
    ['POST', '/api/settings/ai/keys/anthropic/check'],
    ['POST', '/api/settings/ai/hold/retry', { run: 1, revision: 0 }],
  ] as const) {
    const response = await client.send(method, url, payload, null)
    expect(response.statusCode, `${method} ${url}`).toBe(403)
    expect(response.json().code).toBe('csrf-invalid')
  }
  const settings = settingsOf(await client.send('GET', '/api/settings/ai'))
  expect(settings.providers.anthropic.keySource).toBeNull()
  expect(fake.calls).toHaveLength(0)
})

it('returns monthly analysis costs in settings and the letter total in its detail', async () => {
  const { app, config } = startApp(undefined, {
    now: () => new Date('2026-11-28T12:00:00Z'),
  })
  const client = await signedIn(app)
  const documentId = seedLetter(config, 'a')
  const withoutRuns = seedLetter(config, 'b')
  const { db, sqlite } = openDatabase(config.dataDir)
  try {
    db.insert(analysisRuns)
      .values([
        {
          documentId,
          startedAt: '2026-11-01T11:00:00.000Z',
          provider: 'anthropic',
          model: 'claude-sonnet-5-5',
          inputTokens: 10000,
          outputTokens: 2000,
          outcome: 'complete',
        },
        {
          documentId,
          startedAt: '2026-11-02T11:00:00.000Z',
          provider: 'anthropic',
          outcome: 'error',
        },
      ])
      .run()
  } finally {
    sqlite.close()
  }

  const response = await client.send('GET', '/api/settings/ai/costs')
  expect(response.statusCode).toBe(200)
  expect(response.headers['cache-control']).toBe('no-store')
  expect(response.json<unknown>()).toEqual({
    currency: 'USD',
    priceListAsOf: '2026-11-28',
    months: [
      {
        month: '2026-11',
        providers: [
          {
            provider: 'anthropic',
            cost: {
              knownMicroUsd: 40000,
              unknownRuns: 0,
              runs: 2,
              pricedRuns: 1,
            },
          },
        ],
      },
    ],
  })

  const detail = await client.send('GET', `/api/documents/${documentId}`)
  expect(detail.statusCode).toBe(200)
  expect(detail.json<unknown>()).toMatchObject({
    analysisCost: {
      knownMicroUsd: 40000,
      unknownRuns: 0,
      runs: 2,
      pricedRuns: 1,
    },
  })
  const emptyDetail = await client.send('GET', `/api/documents/${withoutRuns}`)
  expect(emptyDetail.statusCode).toBe(200)
  expect(emptyDetail.json<unknown>()).toMatchObject({ analysisCost: null })
})

it('starts without any key: the presets are shown and analysis is not ready', async () => {
  const { app, config } = startApp(
    loadConfig({ ...tempEnvironment(), NODE_ENV: 'production' }),
  )
  const client = await signedIn(app)
  const response = await client.send('GET', '/api/settings/ai')
  expect(response.statusCode).toBe(200)
  expect(response.headers['cache-control']).toBe('no-store')
  expect(settingsOf(response)).toEqual({
    revision: 0,
    // The first state this server run hands out (#297).
    served: { boot: expect.any(String), seq: 1 },
    activeProvider: 'anthropic',
    // Presets of #170: automatically and right away, as before.
    analysis: { automatic: true, delayMinutes: 0 },
    analysisReady: false,
    waitingDocuments: 0,
    keyProblem: null,
    analysisHold: null,
    changed: null,
    providers: {
      anthropic: {
        model: 'claude-opus-5-5',
        defaultModel: 'claude-opus-5-5',
        keySource: null,
        environmentFallback: false,
        keyHint: null,
        keyChanged: null,
        keyRevision: 0,
      },
      openai: {
        model: 'gpt-6.2-sol',
        defaultModel: 'gpt-6.2-sol',
        keySource: null,
        environmentFallback: false,
        keyHint: null,
        keyChanged: null,
        keyRevision: 0,
      },
    },
  })
  const status = statusResponseSchema.parse(
    (await app.inject({ method: 'GET', url: '/api/status' })).json<unknown>(),
  )
  expect(status.analysisConfigured).toBe(false)
  expect(config.nodeEnv).toBe('production')
})

it('stores, replaces and deletes a key without ever returning or logging it', async () => {
  const logs: string[] = []
  const { app, config } = startApp(
    loadConfig({ ...tempEnvironment(), LOG_LEVEL: 'trace' }),
    { logs },
  )
  const client = await signedIn(app)
  const bodies: string[] = []

  const saved = await client.send('PUT', '/api/settings/ai/keys/anthropic', {
    apiKey: `  ${anthropicKey}  `,
  })
  bodies.push(saved.body)
  expect(saved.statusCode).toBe(200)
  expect(settingsOf(saved)).toMatchObject({
    analysisReady: true,
    providers: {
      anthropic: {
        keySource: 'settings',
        keyHint: '1A2B',
        keyChanged: { by: 'Ida.Test' },
      },
      openai: { keySource: null, keyHint: null },
    },
  })
  const status = await app.inject({ method: 'GET', url: '/api/status' })
  bodies.push(status.body)
  expect(statusResponseSchema.parse(status.json<unknown>())).toMatchObject({
    analysisConfigured: true,
  })

  const replaced = await client.send('PUT', '/api/settings/ai/keys/anthropic', {
    apiKey: replacedKey,
  })
  bodies.push(replaced.body)
  expect(settingsOf(replaced).providers.anthropic).toMatchObject({
    keySource: 'settings',
    keyHint: '9Z8Y',
  })
  const fetched = await client.send('GET', '/api/settings/ai')
  bodies.push(fetched.body)

  // The database files hold neither key in plain text, not even in part.
  const stored = databaseBytes(config.dataDir)
  for (const key of [anthropicKey, replacedKey]) {
    expect(stored.includes(Buffer.from(key))).toBe(false)
    expect(stored.includes(Buffer.from(key.slice(0, 20)))).toBe(false)
  }

  const deleted = await client.send(
    'DELETE',
    '/api/settings/ai/keys/anthropic?ifKey=2',
  )
  bodies.push(deleted.body)
  expect(settingsOf(deleted)).toMatchObject({
    analysisReady: false,
    providers: {
      anthropic: {
        keySource: null,
        keyHint: null,
        keyChanged: { by: 'Ida.Test' },
      },
    },
  })

  const invalid = await client.send('PUT', '/api/settings/ai/keys/openai', {
    apiKey: 'zu kurz mit Leerzeichen',
  })
  bodies.push(invalid.body)
  expect(invalid.statusCode).toBe(400)
  expect(invalid.json<unknown>()).toEqual({
    code: 'invalid-input',
    message: 'Bitte überprüfe deine Eingaben.',
  })

  await app.close()
  const everything = [...bodies, ...logs].join('\n')
  for (const key of [anthropicKey, replacedKey]) {
    expect(everything).not.toContain(key)
    expect(everything).not.toContain(key.slice(0, 20))
  }
  expect(everything).not.toContain('zu kurz mit Leerzeichen')
})

it('ignores unknown providers and invalid models', async () => {
  const { app } = startApp()
  const client = await signedIn(app)
  const unknown = await client.send('PUT', '/api/settings/ai/keys/mistral', {
    apiKey: anthropicKey,
  })
  expect(unknown.statusCode).toBe(400)
  expect(unknown.json().code).toBe('invalid-input')
  const badModel = await client.send('PATCH', '/api/settings/ai', {
    activeProvider: 'openai',
    models: { anthropic: 'claude-opus-5-5', openai: 'gpt 6 mit leerzeichen' },
  })
  expect(badModel.statusCode).toBe(400)
  expect(badModel.json().code).toBe('invalid-input')
  const settings = settingsOf(await client.send('GET', '/api/settings/ai'))
  expect(settings.activeProvider).toBe('anthropic')
  expect(settings.providers.openai.model).toBe('gpt-6.2-sol')
})

it('saves the provider and models for the whole household and records who changed them', async () => {
  const { app } = startApp()
  const client = await signedIn(app)
  const response = await client.send('PATCH', '/api/settings/ai', {
    activeProvider: 'openai',
    models: { anthropic: 'claude-sonnet-5-5', openai: 'gpt-6.2-astra' },
  })
  expect(response.statusCode).toBe(200)
  expect(settingsOf(response)).toMatchObject({
    activeProvider: 'openai',
    analysisReady: false,
    changed: { by: 'Ida.Test' },
    providers: {
      anthropic: {
        model: 'claude-sonnet-5-5',
        defaultModel: 'claude-opus-5-5',
      },
      openai: { model: 'gpt-6.2-astra', defaultModel: 'gpt-6.2-sol' },
    },
  })
})

it('names who changed the settings and the key by the display name (#92)', async () => {
  const { app } = startApp()
  const client = await signedIn(app)
  expect(
    (
      await client.send('PUT', '/api/account/display-name', {
        displayName: 'Ida Muster',
      })
    ).statusCode,
  ).toBe(200)
  await client.send('PUT', '/api/settings/ai/keys/anthropic', {
    apiKey: anthropicKey,
  })
  const response = await client.send('PATCH', '/api/settings/ai', {
    activeProvider: 'anthropic',
    models: { anthropic: 'claude-opus-5-5', openai: 'gpt-6.2-sol' },
  })
  expect(settingsOf(response)).toMatchObject({
    changed: { by: 'Ida Muster' },
    providers: { anthropic: { keyChanged: { by: 'Ida Muster' } } },
  })

  // Both show a later name as well.
  await client.send('PUT', '/api/account/display-name', {
    displayName: 'Ida M.',
  })
  expect(
    settingsOf(await client.send('GET', '/api/settings/ai')),
  ).toMatchObject({
    changed: { by: 'Ida M.' },
    providers: { anthropic: { keyChanged: { by: 'Ida M.' } } },
  })
})

it('adds the username to who changed the settings while a namesake exists (#92)', async () => {
  const { app } = startApp()
  const client = await signedIn(app)
  await client.send('PUT', '/api/settings/ai/keys/anthropic', {
    apiKey: anthropicKey,
  })
  await client.send('PATCH', '/api/settings/ai', {
    activeProvider: 'anthropic',
    models: { anthropic: 'claude-opus-5-5', openai: 'gpt-6.2-sol' },
  })
  expect(
    (
      await client.send('POST', '/api/accounts', {
        currentPassword: password,
        username: 'otto.o',
        password: 'synthetic-settings-password-2',
        displayName: 'Ida.Test',
      })
    ).statusCode,
  ).toBe(201)
  expect(
    settingsOf(await client.send('GET', '/api/settings/ai')),
  ).toMatchObject({
    changed: { by: 'Ida.Test (ida.test)' },
    providers: { anthropic: { keyChanged: { by: 'Ida.Test (ida.test)' } } },
  })
})

it('checks a key by looking up the model only, for both providers', async () => {
  const { app, fake } = startApp()
  const client = await signedIn(app)
  await client.send('PUT', '/api/settings/ai/keys/anthropic', {
    apiKey: anthropicKey,
  })
  await client.send('PUT', '/api/settings/ai/keys/openai', {
    apiKey: openAiKey,
  })
  const check = async (provider: string) => {
    const response = await client.send(
      'POST',
      `/api/settings/ai/keys/${provider}/check`,
    )
    expect(response.body).not.toContain('Erfundener Fehlerinhalt')
    expect(response.body).not.toContain(anthropicKey)
    expect(response.body).not.toContain(openAiKey)
    return response.json<unknown>()
  }

  fake.replies.push(anthropicModel('claude-opus-5-5'))
  expect(await check('anthropic')).toEqual({
    result: 'ok',
    model: 'claude-opus-5-5',
    message:
      'Verbindung erfolgreich: Der Schlüssel gilt, und das Modell „claude-opus-5-5“ ist verfügbar. Ob genug Guthaben da ist, zeigt erst die erste Auswertung.',
  })
  fake.replies.push(
    openAiError(404, 'invalid_request_error', 'model_not_found'),
  )
  expect(await check('openai')).toEqual({
    result: 'model_missing',
    model: 'gpt-6.2-sol',
    message:
      'Der Schlüssel gilt, aber das Modell „gpt-6.2-sol“ ist mit diesem Schlüssel nicht verfügbar. Bitte prüfe den Modellnamen.',
  })
  fake.replies.push(apiError(401, 'authentication_error'))
  expect(await check('anthropic')).toEqual({
    result: 'auth',
    message:
      'Der Anbieter hat den Schlüssel abgelehnt. Bitte prüfe, ob er vollständig kopiert wurde und noch gültig ist.',
  })
  fake.replies.push(openAiError(403, 'invalid_request_error', null))
  expect(await check('openai')).toEqual({
    result: 'no_permission',
    message:
      'Der Schlüssel darf die Modellangaben nicht abrufen, deshalb lässt er sich hier nicht prüfen. Ob er für die Auswertung reicht, zeigt erst der erste Brief.',
  })
  fake.replies.push(apiError(429, 'rate_limit_error'))
  expect(await check('anthropic')).toEqual({
    result: 'rate_limit',
    message:
      'Der Anbieter nimmt gerade keine weiteren Anfragen an. Bitte versuche es in einigen Minuten erneut.',
  })

  expect(
    fake.calls.map(({ url, method, body, apiKey }) => ({
      url,
      method,
      body,
      apiKey,
    })),
  ).toEqual([
    {
      url: 'https://api.anthropic.com/v1/models/claude-opus-5-5',
      method: 'GET',
      body: undefined,
      apiKey: anthropicKey,
    },
    {
      url: 'https://api.openai.com/v1/models/gpt-6.2-sol',
      method: 'GET',
      body: undefined,
      apiKey: openAiKey,
    },
    {
      url: 'https://api.anthropic.com/v1/models/claude-opus-5-5',
      method: 'GET',
      body: undefined,
      apiKey: anthropicKey,
    },
    {
      url: 'https://api.openai.com/v1/models/gpt-6.2-sol',
      method: 'GET',
      body: undefined,
      apiKey: openAiKey,
    },
    {
      url: 'https://api.anthropic.com/v1/models/claude-opus-5-5',
      method: 'GET',
      body: undefined,
      apiKey: anthropicKey,
    },
  ])

  await client.send('DELETE', '/api/settings/ai/keys/openai?ifKey=2')
  expect(await check('openai')).toEqual({
    result: 'no_key',
    message: 'Für diesen Anbieter ist noch kein Schlüssel hinterlegt.',
  })
  expect(fake.calls).toHaveLength(5)
})

it('never reaches a real provider in test mode without a fake server', async () => {
  // Rejects instead of passing through, so even a broken guard sends nothing.
  const realFetch = vi
    .spyOn(globalThis, 'fetch')
    .mockRejectedValue(new TypeError('blocked by the test'))
  onTestFinished(() => realFetch.mockRestore())
  const app = buildApp(loadConfig(tempEnvironment()), { enabled: false })
  onTestFinished(() => app.close())
  const client = await signedIn(app)
  await client.send('PUT', '/api/settings/ai/keys/openai', {
    apiKey: openAiKey,
  })
  const check = await client.send('POST', '/api/settings/ai/keys/openai/check')
  expect(check.json<unknown>()).toEqual({
    result: 'network',
    message:
      'Der Anbieter ist nicht erreichbar. Bitte prüfe die Internetverbindung des Servers.',
  })
  expect(realFetch).not.toHaveBeenCalled()
})

it('falls back to ANTHROPIC_API_KEY, and a key from the settings takes precedence', async () => {
  const environmentKey = 'sk-ant-umgebung-erfunden-Linde4Tanne6-E5F6'
  const { app, fake } = startApp(
    loadConfig({ ...tempEnvironment(), ANTHROPIC_API_KEY: environmentKey }),
  )
  const client = await signedIn(app)
  expect(
    settingsOf(await client.send('GET', '/api/settings/ai')),
  ).toMatchObject({
    analysisReady: true,
    providers: {
      anthropic: {
        keySource: 'environment',
        environmentFallback: true,
        keyHint: null,
      },
      openai: { keySource: null, environmentFallback: false },
    },
  })

  fake.replies.push(anthropicModel('claude-opus-5-5'))
  await client.send('POST', '/api/settings/ai/keys/anthropic/check')
  await client.send('PUT', '/api/settings/ai/keys/anthropic', {
    apiKey: anthropicKey,
  })
  fake.replies.push(anthropicModel('claude-opus-5-5'))
  await client.send('POST', '/api/settings/ai/keys/anthropic/check')
  expect(fake.calls.map(({ apiKey }) => apiKey)).toEqual([
    environmentKey,
    anthropicKey,
  ])

  const deleted = settingsOf(
    await client.send('DELETE', '/api/settings/ai/keys/anthropic?ifKey=1'),
  )
  expect(deleted.providers.anthropic.keySource).toBe('environment')
})

it('cannot read a stored key without the key file, nor in the other provider’s row', async () => {
  const config = loadConfig(tempEnvironment())
  const first = startApp(config)
  const client = await signedIn(first.app)
  await client.send('PUT', '/api/settings/ai/keys/anthropic', {
    apiKey: anthropicKey,
  })
  await first.app.close()

  // A database copy combined with another installation's key file is useless.
  const { db, sqlite } = openDatabase(config.dataDir)
  const { encryptedKey } = db
    .select({ encryptedKey: aiProviderSettings.encryptedKey })
    .from(aiProviderSettings)
    .where(eq(aiProviderSettings.provider, 'anthropic'))
    .get()!
  db.insert(aiProviderSettings)
    .values({ provider: 'openai', encryptedKey, keyHint: '1A2B' })
    .run()
  sqlite.close()
  const second = startApp(config)
  const again = apiClient(second.app)
  await again.signUp('Ida.Test', password)
  expect(
    settingsOf(await again.send('GET', '/api/settings/ai')).providers.openai
      .keySource,
  ).toBe('unreadable')
  await second.app.close()

  writeFileSync(join(config.dataDir, 'ai-key-secret'), randomBytes(32))
  const third = startApp(config)
  const later = apiClient(third.app)
  await later.signUp('Ida.Test', password)
  expect(
    (
      await later.send('POST', '/api/settings/ai/keys/anthropic/check')
    ).json<unknown>(),
  ).toEqual({
    result: 'unreadable',
    message:
      'Der gespeicherte Schlüssel kann nicht mehr gelesen werden. Bitte trage ihn neu ein.',
  })
  expect(third.fake.calls).toHaveLength(0)
  expect(settingsOf(await later.send('GET', '/api/settings/ai'))).toMatchObject(
    {
      analysisReady: false,
      providers: {
        anthropic: { keySource: 'unreadable', keyHint: '1A2B' },
      },
    },
  )
})

it('stores the same key with a fresh IV each time and rejects damaged ciphertext', async () => {
  const config = loadConfig(tempEnvironment())
  const first = startApp(config)
  const client = await signedIn(first.app)
  const endpoint = '/api/settings/ai/keys/anthropic'
  const provider = eq(aiProviderSettings.provider, 'anthropic')
  const payload = (stored: string) =>
    Buffer.from(stored.split(':')[1]!, 'base64')
  const { db, sqlite } = openDatabase(config.dataDir)
  onTestFinished(() => {
    sqlite.close()
  })
  const encryptedKey = () =>
    db
      .select({ encryptedKey: aiProviderSettings.encryptedKey })
      .from(aiProviderSettings)
      .where(provider)
      .get()!.encryptedKey!

  await client.send('PUT', endpoint, { apiKey: anthropicKey })
  const original = payload(encryptedKey())
  await client.send('PUT', endpoint, { apiKey: anthropicKey })
  const stored = encryptedKey()
  const damaged = payload(stored)
  expect(damaged.subarray(0, 12)).not.toEqual(original.subarray(0, 12))
  await first.app.close()

  // Keep the version, IV and tag intact and change one byte of ciphertext.
  damaged[28] = damaged[28]! ^ 1
  db.update(aiProviderSettings)
    .set({ encryptedKey: `v1:${damaged.toString('base64')}` })
    .where(provider)
    .run()
  const second = startApp(config)
  const again = apiClient(second.app)
  await again.signUp('Ida.Test', password)
  expect((await again.send('POST', `${endpoint}/check`)).json()).toEqual({
    result: 'unreadable',
    message:
      'Der gespeicherte Schlüssel kann nicht mehr gelesen werden. Bitte trage ihn neu ein.',
  })
  expect(second.fake.calls).toHaveLength(0)
})

it('lets letters wait without a key and analyses them with the provider chosen at that time', async () => {
  const config = loadConfig(tempEnvironment())
  const firstLetter = seedLetter(config, 'a')
  const { app, fake } = startApp(config, { start: true })
  await app.ready()
  const client = await signedIn(app)

  await app.analysisWorker.runOnce()
  expect(fake.calls).toHaveLength(0)
  expect(
    settingsOf(await client.send('GET', '/api/settings/ai')),
  ).toMatchObject({ analysisReady: false, waitingDocuments: 1 })
  expect(readDocuments(config).documents[0]).toMatchObject({
    analysisStatus: 'pending',
    analysisAttempts: 0,
  })

  await client.send('PATCH', '/api/settings/ai', {
    activeProvider: 'openai',
    models: { anthropic: 'claude-opus-5-5', openai: 'gpt-6.2-astra' },
  })
  fake.replies.push(openAiResponse(letters.info.expected))
  await client.send('PUT', '/api/settings/ai/keys/openai', {
    apiKey: openAiKey,
  })
  await vi.waitFor(() => expect(fake.calls).toHaveLength(1))
  await app.analysisWorker.runOnce()
  expect(fake.calls[0]!.url).toBe('https://api.openai.com/v1/responses')

  // Switching back changes only the next letter, never re-analyses the first.
  await client.send('PUT', '/api/settings/ai/keys/anthropic', {
    apiKey: anthropicKey,
  })
  await client.send('PATCH', '/api/settings/ai', {
    activeProvider: 'anthropic',
    models: { anthropic: 'claude-opus-5-5', openai: 'gpt-6.2-astra' },
  })
  const secondLetter = seedLetter(config, 'b')
  fake.replies.push(message(letters.info.expected))
  await app.analysisWorker.runOnce()
  expect(fake.calls.map(({ url }) => url)).toEqual([
    'https://api.openai.com/v1/responses',
    'https://api.anthropic.com/v1/messages',
  ])
  expect(readDocuments(config)).toMatchObject({
    documents: [
      { id: firstLetter, analysisStatus: 'complete' },
      { id: secondLetter, analysisStatus: 'complete' },
    ],
    runs: [
      { documentId: firstLetter, provider: 'openai' },
      { documentId: secondLetter, provider: 'anthropic' },
    ],
  })
})

it('retries a letter that failed on the key right after a new key is saved', async () => {
  const config = loadConfig(tempEnvironment())
  seedLetter(config, 'c')
  const { app, fake } = startApp(config)
  const client = await signedIn(app)
  await client.send('PUT', '/api/settings/ai/keys/anthropic', {
    apiKey: anthropicKey,
  })
  fake.replies.push(apiError(401, 'authentication_error'))
  await app.analysisWorker.runOnce()
  expect(readDocuments(config).documents[0]).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'auth',
  })
  expect(
    settingsOf(await client.send('GET', '/api/settings/ai')),
  ).toMatchObject({
    waitingDocuments: 0,
    keyProblem: { code: 'auth', documents: 1 },
  })

  await client.send('PUT', '/api/settings/ai/keys/anthropic', {
    apiKey: replacedKey,
  })
  fake.replies.push(message(letters.info.expected))
  await app.analysisWorker.runOnce()
  expect(fake.calls.map(({ apiKey }) => apiKey)).toEqual([
    anthropicKey,
    replacedKey,
  ])
  expect(readDocuments(config).documents[0]?.analysisStatus).toBe('complete')
})

it('stores the preset as no choice, so a later preset update applies', async () => {
  const { app, config } = startApp()
  const client = await signedIn(app)
  await client.send('PATCH', '/api/settings/ai', {
    activeProvider: 'anthropic',
    models: { anthropic: 'claude-opus-5-5', openai: 'gpt-6.2-astra' },
  })
  const { db, sqlite } = openDatabase(config.dataDir)
  try {
    expect(
      db
        .select({
          provider: aiProviderSettings.provider,
          model: aiProviderSettings.model,
        })
        .from(aiProviderSettings)
        .orderBy(aiProviderSettings.provider)
        .all(),
    ).toEqual([
      { provider: 'anthropic', model: null },
      { provider: 'openai', model: 'gpt-6.2-astra' },
    ])
  } finally {
    sqlite.close()
  }
})

it('releases waiting letters only when the active provider, its model or its key changes', async () => {
  const config = loadConfig(tempEnvironment())
  const letter = seedLetter(config, 'd')
  const { app } = startApp(config)
  const client = await signedIn(app)
  const { db, sqlite } = openDatabase(config.dataDir)
  onTestFinished(() => {
    sqlite.close()
  })
  // Far ahead, so "released" (set to the present) is always earlier.
  const later = '2099-12-01T00:00:00.000Z'
  const fail = (
    errorCode: 'auth' | 'bad_request' | 'request_format',
    next: string | null,
  ) =>
    db
      .update(documents)
      .set({
        analysisStatus: 'error',
        analysisErrorCode: errorCode,
        analysisAttempts: 3,
        analysisNextAttemptAt: next,
      })
      .where(eq(documents.id, letter))
      .run()
  const nextAttempt = () =>
    db
      .select({ next: documents.analysisNextAttemptAt })
      .from(documents)
      .where(eq(documents.id, letter))
      .get()?.next

  fail('auth', later)
  await client.send('PUT', '/api/settings/ai/keys/openai', {
    apiKey: openAiKey,
  })
  await client.send('PATCH', '/api/settings/ai', {
    activeProvider: 'anthropic',
    models: { anthropic: 'claude-opus-5-5', openai: 'gpt-6.2-astra' },
  })
  expect(nextAttempt()).toBe(later)

  await client.send('PUT', '/api/settings/ai/keys/anthropic', {
    apiKey: anthropicKey,
  })
  expect(nextAttempt()! < later).toBe(true)

  // Deleting the key of the provider in use releases them as well (with
  // ANTHROPIC_API_KEY as fallback that is another key).
  fail('auth', later)
  await client.send('DELETE', '/api/settings/ai/keys/anthropic?ifKey=3')
  expect(nextAttempt()! < later).toBe(true)
  await client.send('PUT', '/api/settings/ai/keys/anthropic', {
    apiKey: anthropicKey,
  })

  // A rejected request stopped retrying; a different model gets one more try.
  fail('bad_request', null)
  await client.send('PUT', '/api/settings/ai/keys/anthropic', {
    apiKey: replacedKey,
  })
  expect(nextAttempt()).toBeNull()
  await client.send('PATCH', '/api/settings/ai', {
    activeProvider: 'anthropic',
    models: { anthropic: 'claude-sonnet-5-5', openai: 'gpt-6.2-astra' },
  })
  expect(nextAttempt()).not.toBeNull()
  expect(nextAttempt()! < later).toBe(true)

  // The same for a request format the provider rejected (#63).
  fail('request_format', null)
  await client.send('PUT', '/api/settings/ai/keys/anthropic', {
    apiKey: anthropicKey,
  })
  expect(nextAttempt()).toBeNull()
  await client.send('PATCH', '/api/settings/ai', {
    activeProvider: 'anthropic',
    models: { anthropic: 'claude-opus-5-5', openai: 'gpt-6.2-astra' },
  })
  expect(nextAttempt()).not.toBeNull()
  expect(nextAttempt()! < later).toBe(true)
})

it('removes an OpenAI key from the process environment, so helpers never inherit it', () => {
  const previous = process.env.OPENAI_API_KEY
  onTestFinished(() => {
    if (previous === undefined) delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY = previous
  })
  const environment = tempEnvironment()
  const saved = { ...process.env }
  onTestFinished(() => {
    for (const name of Object.keys(environment)) {
      if (saved[name] === undefined) delete process.env[name]
      else process.env[name] = saved[name]
    }
  })
  Object.assign(process.env, environment, {
    OPENAI_API_KEY: 'sk-proj-umgebung-erfunden-Pappel7-G7H8',
  })
  loadConfig()
  expect(process.env.OPENAI_API_KEY).toBeUndefined()
})

async function startSettingsWithKey() {
  const { app, config, fake } = startApp()
  const client = await signedIn(app)
  const saved = await client.send('PUT', '/api/settings/ai/keys/anthropic', {
    apiKey: anthropicKey,
  })
  expect(saved.statusCode).toBe(200)
  expect(settingsOf(saved).analysisReady).toBe(true)
  const { db, sqlite } = openDatabase(config.dataDir)
  onTestFinished(() => {
    sqlite.close()
    expect(fake.calls).toHaveLength(0)
  })
  return { app, client, config, db }
}

function recordRejection(
  db: ReturnType<typeof openDatabase>['db'],
  documentId: number,
  errorCode: 'billing' | 'request_format',
) {
  db.update(documents)
    .set({
      analysisStatus: 'error',
      analysisAttempts: 2,
      analysisErrorCode: errorCode,
      analysisNextAttemptAt:
        errorCode === 'billing' ? '2026-11-21T10:05:00.000Z' : null,
    })
    .where(eq(documents.id, documentId))
    .run()
  db.insert(analysisRuns)
    .values({
      documentId,
      startedAt: '2026-11-21T10:00:00.000Z',
      finishedAt: '2026-11-21T10:00:01.000Z',
      outcome: 'error',
      errorCode,
      provider: 'anthropic',
      model: 'claude-opus-5-5',
    })
    .run()
}

it('reports a request-format hold only for its model and until a newer analysis finishes', async () => {
  const { client, config, db } = await startSettingsWithKey()
  const getSettings = async () => {
    const response = await client.send('GET', '/api/settings/ai')
    expect(response.statusCode).toBe(200)
    return settingsOf(response)
  }
  expect((await getSettings()).analysisHold).toBeNull()

  const rejected = seedLetter(config, 'a')
  recordRejection(db, rejected, 'request_format')
  expect((await getSettings()).analysisHold).toEqual({
    reason: 'request_format',
    run: 1,
    retrying: false,
    revision: 0,
  })

  const useSonnet = await client.send('PATCH', '/api/settings/ai', {
    activeProvider: 'anthropic',
    models: { anthropic: 'claude-sonnet-5-5', openai: 'gpt-6.2-sol' },
  })
  expect(useSonnet.statusCode).toBe(200)
  expect(settingsOf(useSonnet).analysisHold).toBeNull()

  const useOpus = await client.send('PATCH', '/api/settings/ai', {
    activeProvider: 'anthropic',
    models: { anthropic: 'claude-opus-5-5', openai: 'gpt-6.2-sol' },
  })
  expect(useOpus.statusCode).toBe(200)
  expect(settingsOf(useOpus).analysisHold).toEqual({
    reason: 'request_format',
    run: 1,
    retrying: false,
    revision: 0,
  })

  const finished = seedLetter(config, 'b')
  db.update(documents)
    .set({ analysisStatus: 'complete' })
    .where(eq(documents.id, finished))
    .run()
  db.insert(analysisRuns)
    .values({
      documentId: finished,
      startedAt: '2026-11-21T10:01:00.000Z',
      finishedAt: '2026-11-21T10:01:01.000Z',
      outcome: 'complete',
      provider: 'anthropic',
      model: 'claude-opus-5-5',
    })
    .run()
  expect((await getSettings()).analysisHold).toBeNull()
})

it.each([false, true])(
  'reports a billing hold across model changes but clears it for another provider (single field: %s)',
  async (singleField) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    onTestFinished(() => {
      vi.useRealTimers()
    })
    vi.setSystemTime(new Date('2026-11-21T10:30:00.000Z'))
    const { app, client, config, db } = await startSettingsWithKey()
    const rejected = seedLetter(config, 'a')
    recordRejection(db, rejected, 'billing')

    const get = await client.send('GET', '/api/settings/ai')
    expect(get.statusCode).toBe(200)
    expect(settingsOf(get).analysisHold).toEqual({
      reason: 'billing',
      run: 1,
      retrying: false,
      revision: 0,
    })

    const model = await client.send('PATCH', '/api/settings/ai', {
      activeProvider: 'anthropic',
      models: { anthropic: 'claude-sonnet-5-5', openai: 'gpt-6.2-sol' },
    })
    expect(model.statusCode).toBe(200)
    expect(settingsOf(model).analysisHold).toEqual({
      reason: 'billing',
      run: 1,
      retrying: false,
      revision: 0,
    })

    const key = await client.send('PUT', '/api/settings/ai/keys/openai', {
      apiKey: openAiKey,
    })
    expect(key.statusCode).toBe(200)
    vi.setSystemTime(new Date('2026-11-21T11:00:00.000Z'))
    const wake = vi.spyOn(app.analysisWorker, 'wake')
    const provider = await client.send(
      'PATCH',
      '/api/settings/ai',
      singleField
        ? { activeProvider: 'openai' }
        : {
            activeProvider: 'openai',
            models: { anthropic: 'claude-sonnet-5-5', openai: 'gpt-6.2-sol' },
          },
    )
    expect(provider.statusCode).toBe(200)
    expect(settingsOf(provider)).toMatchObject({
      analysisReady: true,
      analysisHold: null,
    })
    expect(wake).toHaveBeenCalledTimes(1)
    expect(
      db
        .select({ at: documents.analysisNextAttemptAt })
        .from(documents)
        .where(eq(documents.id, rejected))
        .get(),
    ).toEqual({
      at: '2026-11-21T11:00:00.000Z',
    })
  },
)

it.each([false, true])(
  'wakes analysis after a policy change (single field: %s)',
  async (singleField) => {
    const { app } = startApp()
    const client = await signedIn(app)
    const wake = vi.spyOn(app.analysisWorker, 'wake')
    const response = await client.send(
      'PATCH',
      '/api/settings/ai/analysis',
      singleField
        ? { automatic: false }
        : { automatic: false, delayMinutes: 0 },
    )
    expect(response.statusCode).toBe(200)
    expect(settingsOf(response).analysis).toEqual({
      automatic: false,
      delayMinutes: 0,
    })
    expect(wake).toHaveBeenCalledTimes(1)
  },
)

it('lists and filters held letters and gives a missing key priority over a hold', async () => {
  const { client, config, db } = await startSettingsWithKey()
  const rejected = seedLetter(config, 'a')
  const waiting = seedLetter(config, 'b')
  const list = async (query = '') => {
    const response = await client.send('GET', `/api/documents${query}`)
    expect(response.statusCode).toBe(200)
    return response.json<{ items: { id: number; status: string }[] }>().items
  }

  expect((await list()).find(({ id }) => id === waiting)?.status).toBe(
    'in-arbeit',
  )
  recordRejection(db, rejected, 'billing')
  expect((await list()).find(({ id }) => id === waiting)?.status).toBe(
    'analyse-angehalten',
  )
  expect(await list('?status=analyse-angehalten')).toMatchObject([
    { id: waiting, status: 'analyse-angehalten' },
  ])

  const deleted = await client.send(
    'DELETE',
    '/api/settings/ai/keys/anthropic?ifKey=1',
  )
  expect(deleted.statusCode).toBe(200)
  expect(settingsOf(deleted).analysisReady).toBe(false)
  expect((await list()).find(({ id }) => id === waiting)?.status).toBe(
    'wartet-auf-schluessel',
  )
})

it('resets the letter that caused the billing hold when retrying from settings', async () => {
  const { app, client, config, db } = await startSettingsWithKey()
  const rejected = seedLetter(config, 'a')
  recordRejection(db, rejected, 'billing')

  const resume = vi.spyOn(app.analysisWorker, 'resume')
  onTestFinished(() => {
    resume.mockRestore()
  })
  const response = await client.send('POST', '/api/settings/ai/hold/retry', {
    run: 1,
    revision: 0,
  })
  expect(response.statusCode).toBe(200)
  expect(response.json<unknown>()).toHaveProperty('analysisHold')
  expect(resume).toHaveBeenCalledExactlyOnceWith(rejected)
  expect(
    db.select().from(documents).where(eq(documents.id, rejected)).get(),
  ).toMatchObject({
    analysisStatus: 'pending',
    analysisAttempts: 0,
    analysisErrorCode: null,
    analysisNextAttemptAt: null,
  })
})

it('leaves a failed letter unchanged when retrying without a hold', async () => {
  const { app, client, config, db } = await startSettingsWithKey()
  const failed = seedLetter(config, 'a')
  db.update(documents)
    .set({
      analysisStatus: 'error',
      analysisAttempts: 3,
      analysisErrorCode: 'bad_request',
    })
    .where(eq(documents.id, failed))
    .run()
  const state = () =>
    db
      .select({
        analysisStatus: documents.analysisStatus,
        analysisAttempts: documents.analysisAttempts,
        analysisErrorCode: documents.analysisErrorCode,
        analysisNextAttemptAt: documents.analysisNextAttemptAt,
      })
      .from(documents)
      .where(eq(documents.id, failed))
      .get()
  const unchanged = {
    analysisStatus: 'error',
    analysisAttempts: 3,
    analysisErrorCode: 'bad_request',
    analysisNextAttemptAt: null,
  }
  expect(state()).toEqual(unchanged)

  const resume = vi.spyOn(app.analysisWorker, 'resume')
  onTestFinished(() => {
    resume.mockRestore()
  })
  const response = await client.send('POST', '/api/settings/ai/hold/retry', {
    run: 1,
    revision: 0,
  })
  // Without a hold the click names a hold that no longer exists (#297).
  expect(response.statusCode).toBe(409)
  // The refusal names the state it was decided on: no hold.
  expect(response.json<unknown>()).toMatchObject({
    code: 'analysis-hold-changed',
    message:
      'Der Stand der Analyse hat sich inzwischen geändert, deshalb hat PostFuchs keinen Brief geschickt. Sieh dir den neuen Stand an, bevor du es erneut versuchst.',
    settings: { analysisHold: null },
  })
  expect(
    settingsOf(await client.send('GET', '/api/settings/ai')).analysisHold,
  ).toBeNull()
  expect(resume).not.toHaveBeenCalled()
  expect(state()).toEqual(unchanged)
})

it('releases a late request-format rejection when the new provider gets a key', async () => {
  const { client, config, db } = await startSettingsWithKey()
  const late = seedLetter(config, 'a')
  db.update(documents)
    .set({ analysisStatus: 'running' })
    .where(eq(documents.id, late))
    .run()

  const switched = await client.send('PATCH', '/api/settings/ai', {
    activeProvider: 'openai',
    models: { anthropic: 'claude-opus-5-5', openai: 'gpt-6.2-sol' },
  })
  expect(switched.statusCode).toBe(200)
  expect(settingsOf(switched)).toMatchObject({
    activeProvider: 'openai',
    analysisReady: false,
  })

  recordRejection(db, late, 'request_format')
  const nextAttempt = () =>
    db
      .select({ at: documents.analysisNextAttemptAt })
      .from(documents)
      .where(eq(documents.id, late))
      .get()
  expect(nextAttempt()).toEqual({ at: null })

  const keyed = await client.send('PUT', '/api/settings/ai/keys/openai', {
    apiKey: openAiKey,
  })
  expect(keyed.statusCode).toBe(200)
  expect(settingsOf(keyed).analysisReady).toBe(true)
  expect(nextAttempt()).toEqual({
    at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/u),
  })
})

it('releases a late request-format rejection when the same settings are saved again', async () => {
  const { client, config, db } = await startSettingsWithKey()
  const late = seedLetter(config, 'a')
  db.update(documents)
    .set({ analysisStatus: 'running' })
    .where(eq(documents.id, late))
    .run()
  const openAiChoice = {
    activeProvider: 'openai',
    models: { anthropic: 'claude-opus-5-5', openai: 'gpt-6.2-sol' },
  }
  await client.send('PATCH', '/api/settings/ai', openAiChoice)
  recordRejection(db, late, 'request_format')
  const nextAttempt = () =>
    db
      .select({ at: documents.analysisNextAttemptAt })
      .from(documents)
      .where(eq(documents.id, late))
      .get()
  expect(nextAttempt()).toEqual({ at: null })

  const saved = await client.send('PATCH', '/api/settings/ai', openAiChoice)
  expect(saved.statusCode).toBe(200)
  expect(nextAttempt()).toEqual({
    at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/u),
  })
})

it('does not release rejected letters on a key change if the latest run matches or no run exists', async () => {
  const { client, config, db } = await startSettingsWithKey()
  const sameModel = seedLetter(config, 'a')
  const noRun = seedLetter(config, 'b')
  db.insert(analysisRuns)
    .values({
      documentId: sameModel,
      startedAt: '2026-11-21T09:00:00.000Z',
      finishedAt: '2026-11-21T09:00:01.000Z',
      outcome: 'error',
      errorCode: 'request_format',
      provider: 'openai',
      model: 'gpt-6.2-sol',
    })
    .run()
  recordRejection(db, sameModel, 'request_format')
  db.update(documents)
    .set({
      analysisStatus: 'error',
      analysisErrorCode: 'bad_request',
      analysisNextAttemptAt: null,
    })
    .where(eq(documents.id, noRun))
    .run()

  const replaced = await client.send('PUT', '/api/settings/ai/keys/anthropic', {
    apiKey: replacedKey,
  })
  expect(replaced.statusCode).toBe(200)
  expect(
    db
      .select({
        code: documents.analysisErrorCode,
        at: documents.analysisNextAttemptAt,
      })
      .from(documents)
      .orderBy(documents.id)
      .all(),
  ).toEqual([
    { code: 'request_format', at: null },
    { code: 'bad_request', at: null },
  ])
})
