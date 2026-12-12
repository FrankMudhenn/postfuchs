import { Writable } from 'node:stream'
import { aiSettingsSchema } from '@postfuchs/shared'
import { expect, it, onTestFinished, vi } from 'vitest'
import { buildApp } from '../src/app.js'
import { Secret, loadConfig } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import { aiProviderSettings } from '../src/db/schema.js'
import type { AiSettingsStore } from '../src/settings/ai-settings.js'
import { createModelLists, selectModels } from '../src/settings/model-list.js'
import { apiClient } from './api-client.js'
import { anthropicModel, fakeAnthropic } from './fake-anthropic.js'
import { openAiError } from './fake-openai.js'
import { tempEnvironment } from './fixtures.js'

const anthropicKey = 'sk-ant-erfunden-Fichte4Rabe7Wiese-5E6F'
const replacedKey = 'sk-ant-erfunden-Hasel2Dachs6Bach-7G8H'
const openAiKey = 'sk-proj-erfunden-Ulme9Specht3Teich-I9J0'
const password = 'synthetic-models-password-1'

function startApp(environment = tempEnvironment()) {
  const fake = fakeAnthropic()
  const logs: string[] = []
  const config = loadConfig({ ...environment, LOG_LEVEL: 'trace' })
  const app = buildApp(
    config,
    { enabled: false },
    {
      analysis: { fetch: fake.fetch, start: false },
      logStream: new Writable({
        write(chunk, _encoding, done) {
          logs.push(String(chunk))
          done()
        },
      }),
    },
  )
  onTestFinished(() => app.close())
  return { app, fake, logs, config }
}

async function signedIn(app: ReturnType<typeof startApp>['app']) {
  const client = apiClient(app)
  await client.signUp('Mona.Test', password)
  return client
}

type Capabilities = { pdf?: boolean; structured?: boolean; effort?: boolean }

/** An invented entry of Anthropic's model list (GET /v1/models). */
function anthropicEntry(
  id: string,
  { pdf = true, structured = true, effort = true }: Capabilities = {},
  lifecycle: 'active' | 'deprecated' | 'retired' = 'active',
) {
  const supported = (value: boolean) => ({ supported: value })
  return {
    type: 'model',
    id,
    display_name: `Erfundenes Modell ${id}`,
    created_at: '2026-10-01T00:00:00Z',
    deprecated_at: null,
    retires_at: null,
    lifecycle,
    line: null,
    max_input_tokens: 1000000,
    max_tokens: 128000,
    capabilities: {
      batch: supported(true),
      citations: supported(true),
      code_execution: supported(false),
      context_management: {
        supported: false,
        clear_thinking_20251015: null,
        clear_tool_uses_20250919: null,
        compact_20260112: null,
      },
      effort: {
        supported: effort,
        low: supported(effort),
        medium: supported(effort),
        high: supported(effort),
        max: supported(effort),
        xhigh: null,
      },
      image_input: supported(true),
      pdf_input: supported(pdf),
      server_tools: { supported: false },
      structured_outputs: supported(structured),
      thinking: { supported: true, types: {} },
    },
  }
}

function anthropicPage(entries: unknown[], hasMore = false, lastId?: string) {
  const ids = entries.map((entry) => (entry as { id: string }).id)
  return () =>
    Response.json({
      data: entries,
      has_more: hasMore,
      first_id: ids[0] ?? null,
      last_id: lastId ?? ids.at(-1) ?? null,
    })
}

function openAiPage(ids: string[]) {
  return () =>
    Response.json({
      object: 'list',
      data: ids.map((id) => ({
        id,
        object: 'model',
        created: 1795300000,
        owned_by: 'openai',
      })),
    })
}

it('keeps the model list behind the sign-in and ignores unknown providers', async () => {
  const { app, fake } = startApp()
  const anonymous = await app.inject({
    method: 'GET',
    url: '/api/settings/ai/models/anthropic',
  })
  expect(anonymous.statusCode).toBe(401)
  expect(anonymous.json().code).toBe('sign-in-required')
  const client = await signedIn(app)
  const unknown = await client.send('GET', '/api/settings/ai/models/mistral')
  expect(unknown.statusCode).toBe(400)
  expect(unknown.json().code).toBe('invalid-input')
  expect(fake.calls).toHaveLength(0)
})

it('answers without a key with an empty list and asks no provider', async () => {
  const { app, fake } = startApp()
  const client = await signedIn(app)
  for (const provider of ['anthropic', 'openai']) {
    const response = await client.send(
      'GET',
      `/api/settings/ai/models/${provider}`,
    )
    expect(response.statusCode).toBe(200)
    expect(response.headers['cache-control']).toBe('no-store')
    expect(response.json<unknown>()).toEqual({ models: [], problem: 'no_key' })
  }
  expect(fake.calls).toHaveLength(0)
})

it('lists only Anthropic models that read PDFs, answer structured, take the effort and the fallback, recommended first', async () => {
  const { app, fake, logs } = startApp()
  const client = await signedIn(app)
  await client.send('PUT', '/api/settings/ai/keys/anthropic', {
    apiKey: anthropicKey,
  })
  fake.replies.push(
    anthropicPage(
      [
        anthropicEntry('claude-fable-5-2'),
        anthropicEntry('claude-sonnet-5-5'),
        anthropicEntry('claude-fable-5-1', { pdf: false }),
        anthropicEntry('claude-fable-5', { structured: false }),
        anthropicEntry('claude-mythos-5-2', { effort: false }),
        anthropicEntry('claude-opus-5', {}, 'retired'),
        anthropicEntry('claude-mythos-5-1', {}, 'deprecated'),
        // Everything supported, but no documented server-side fallback.
        anthropicEntry('claude-opus-4-8'),
        anthropicEntry('claude-sonnet-5'),
        anthropicEntry('claude-opus-5-5'),
      ],
      true,
    ),
    anthropicPage([
      anthropicEntry('claude-sonnet-5-5'),
      anthropicEntry('claude-haiku-5-5'),
      anthropicEntry('claude-erfunden-6-0'),
    ]),
  )

  const response = await client.send('GET', '/api/settings/ai/models/anthropic')
  expect(response.statusCode).toBe(200)
  expect(response.json<unknown>()).toEqual({
    models: [
      'claude-opus-5-5',
      'claude-sonnet-5-5',
      'claude-haiku-5-5',
      'claude-fable-5-2',
    ],
    problem: null,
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
      url: 'https://api.anthropic.com/v1/models?limit=100',
      method: 'GET',
      body: undefined,
      apiKey: anthropicKey,
    },
    {
      url: 'https://api.anthropic.com/v1/models?limit=100&after_id=claude-opus-5-5',
      method: 'GET',
      body: undefined,
      apiKey: anthropicKey,
    },
  ])

  // A second request, also from another page, is answered from the cache.
  const again = await client.send('GET', '/api/settings/ai/models/anthropic')
  expect(again.json<unknown>()).toEqual({
    models: [
      'claude-opus-5-5',
      'claude-sonnet-5-5',
      'claude-haiku-5-5',
      'claude-fable-5-2',
    ],
    problem: null,
  })
  expect(fake.calls).toHaveLength(2)

  // A new key gets its own list.
  await client.send('PUT', '/api/settings/ai/keys/anthropic', {
    apiKey: replacedKey,
  })
  fake.replies.push(anthropicPage([anthropicEntry('claude-fable-5-2')]))
  const replaced = await client.send('GET', '/api/settings/ai/models/anthropic')
  expect(replaced.json<unknown>()).toEqual({
    models: ['claude-fable-5-2'],
    problem: null,
  })
  expect(fake.calls.at(-1)?.apiKey).toBe(replacedKey)

  await app.close()
  const everything = [response.body, again.body, replaced.body, ...logs].join(
    '\n',
  )
  for (const key of [anthropicKey, replacedKey]) {
    expect(everything).not.toContain(key)
    expect(everything).not.toContain(key.slice(0, 20))
  }
})

it('never puts a page cursor into the next URL that holds the key or is no model name', async () => {
  const { app, fake } = startApp()
  const client = await signedIn(app)
  for (const [key, cursor] of [
    [anthropicKey, `claude-${anthropicKey}`],
    [replacedKey, 'claude opus/../x'],
  ] as const) {
    await client.send('PUT', '/api/settings/ai/keys/anthropic', {
      apiKey: key,
    })
    fake.replies.push(
      anthropicPage([anthropicEntry('claude-opus-5-5')], true, cursor),
    )
    const response = await client.send(
      'GET',
      '/api/settings/ai/models/anthropic',
    )
    expect(response.json<unknown>()).toEqual({
      models: ['claude-opus-5-5'],
      problem: null,
    })
  }
  expect(fake.calls.map(({ url }) => url)).toEqual([
    'https://api.anthropic.com/v1/models?limit=100',
    'https://api.anthropic.com/v1/models?limit=100',
  ])
})

it('lists only the OpenAI models documented for the analysis request, and their snapshots', async () => {
  const { app, fake } = startApp()
  const client = await signedIn(app)
  await client.send('PUT', '/api/settings/ai/keys/openai', {
    apiKey: openAiKey,
  })
  fake.replies.push(
    openAiPage([
      'gpt-6.1-terra',
      'gpt-image-2.6-sunburst',
      'gpt-6.2-astra',
      'gpt-realtime-2.1',
      'gpt-realtime-2.1-mini',
      'gpt-6-cyber',
      'gpt-5.6-cyber',
      'gpt-live-1.1',
      'gpt-transcribe',
      'gpt-5-pro',
      'gpt-4o',
      'dall-e-3',
      'text-embedding-3-large',
      'gpt-6.2-astra-2026-10-01',
      'gpt-6-luna',
      'gpt-5-mini',
      'gpt-5',
      'gpt-4.1',
      'gpt-6.3-erfunden',
      'gpt-6.2-sol-mini',
      'gpt-6.2-sol',
      'gpt-6.2-sol',
    ]),
  )
  const response = await client.send('GET', '/api/settings/ai/models/openai')
  expect(response.json<unknown>()).toEqual({
    models: [
      'gpt-6.2-sol',
      'gpt-6.2-astra',
      'gpt-6-luna',
      'gpt-6.1-terra',
      'gpt-6.2-astra-2026-10-01',
    ],
    problem: null,
  })
  expect(fake.calls.map(({ url, apiKey }) => ({ url, apiKey }))).toEqual([
    { url: 'https://api.openai.com/v1/models', apiKey: openAiKey },
  ])
  expect(response.body).not.toContain(openAiKey)
})

it('passes at most 100 valid model names, each once, recommended first', () => {
  const many = Array.from({ length: 150 }, (_, index) => `gpt-6.2-sol-${index}`)
  const models = selectModels('openai', [
    '<img src=x onerror=alert(1)>',
    `gpt-${'x'.repeat(100)}`,
    ' gpt-6.2-astra',
    ...many,
    'gpt-6-luna',
    'gpt-6-luna',
  ])
  expect(models).toHaveLength(100)
  expect(models.slice(0, 3)).toEqual([
    'gpt-6-luna',
    'gpt-6.2-sol-0',
    'gpt-6.2-sol-1',
  ])
  expect(models[99]).toBe('gpt-6.2-sol-98')
})

it('finds the suitable OpenAI models behind many fine-tuned ones', async () => {
  const { app, fake } = startApp()
  const client = await signedIn(app)
  await client.send('PUT', '/api/settings/ai/keys/openai', {
    apiKey: openAiKey,
  })
  fake.replies.push(
    openAiPage([
      ...Array.from(
        { length: 1200 },
        (_, index) => `ft:gpt-6.2-sol:erfunden::${index}`,
      ),
      'gpt-6.2-sol',
    ]),
  )
  const response = await client.send('GET', '/api/settings/ai/models/openai')
  expect(response.json<unknown>()).toEqual({
    models: ['gpt-6.2-sol'],
    problem: null,
  })
})

it('reports a failed request without the provider’s words or the key', async () => {
  const { app, fake, logs } = startApp()
  const client = await signedIn(app)
  await client.send('PUT', '/api/settings/ai/keys/anthropic', {
    apiKey: anthropicKey,
  })
  await client.send('PUT', '/api/settings/ai/keys/openai', {
    apiKey: openAiKey,
  })
  fake.replies.push(
    // A provider that repeats the key in its error text.
    () =>
      Response.json(
        {
          type: 'error',
          error: {
            type: 'authentication_error',
            message: `Erfundener Fehlerinhalt: invalid x-api-key ${anthropicKey}`,
          },
        },
        { status: 401 },
      ),
    openAiError(500, 'server_error'),
  )
  const bodies: string[] = []
  for (const [provider, problem] of [
    ['anthropic', 'rejected'],
    ['openai', 'failed'],
  ]) {
    const response = await client.send(
      'GET',
      `/api/settings/ai/models/${provider}`,
    )
    bodies.push(response.body)
    expect(response.statusCode).toBe(200)
    expect(response.json<unknown>()).toEqual({ models: [], problem })
  }
  await app.close()
  const everything = [...bodies, ...logs].join('\n')
  expect(everything).not.toContain('Erfundener Fehlerinhalt')
  expect(everything).not.toContain(anthropicKey)
  expect(everything).not.toContain(openAiKey)
})

it('says when the stored key can no longer be read', async () => {
  const environment = tempEnvironment()
  const { app, fake, config } = startApp(environment)
  const client = await signedIn(app)
  await client.send('PUT', '/api/settings/ai/keys/openai', {
    apiKey: openAiKey,
  })
  // A stored value that does not decrypt, as after losing ai-key-secret.
  const { db, sqlite } = openDatabase(config.dataDir)
  try {
    db.update(aiProviderSettings)
      .set({ encryptedKey: 'v1.AAAA.BBBB.CCCC' })
      .run()
  } finally {
    sqlite.close()
  }
  const response = await client.send('GET', '/api/settings/ai/models/openai')
  expect(response.json<unknown>()).toEqual({
    models: [],
    problem: 'unreadable',
  })
  expect(fake.calls).toHaveLength(0)
})

it('never reaches a real provider for the model list in test mode', async () => {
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
  const response = await client.send('GET', '/api/settings/ai/models/openai')
  expect(response.json<unknown>()).toEqual({ models: [], problem: 'failed' })
  expect(realFetch).not.toHaveBeenCalled()
})

/** Stands in for the settings store: one usable OpenAI key. */
function storeWithKey(key = openAiKey) {
  const apiKey = new Secret(key)
  return {
    resolve: () => ({ provider: 'openai', model: 'gpt-6.2-sol', apiKey }),
    keySource: () => 'settings',
  } as unknown as AiSettingsStore
}

it('keeps a list for ten minutes and asks again a minute after a failure', async () => {
  let clock = Date.parse('2026-11-22T10:00:00Z')
  const fake = fakeAnthropic()
  const lists = createModelLists({
    aiSettings: storeWithKey(),
    fetch: fake.fetch,
    now: () => clock,
  })

  fake.replies.push(openAiError(503, 'server_error'))
  expect(await lists.get('openai')).toEqual({ models: [], problem: 'failed' })
  clock += 59 * 1000
  expect(await lists.get('openai')).toEqual({ models: [], problem: 'failed' })
  expect(fake.calls).toHaveLength(1)

  clock += 2 * 1000
  fake.replies.push(openAiPage(['gpt-6.2-sol']))
  expect(await lists.get('openai')).toEqual({
    models: ['gpt-6.2-sol'],
    problem: null,
  })
  clock += 9 * 60 * 1000
  await lists.get('openai')
  expect(fake.calls).toHaveLength(2)

  clock += 61 * 1000
  fake.replies.push(openAiPage(['gpt-6-luna']))
  expect(await lists.get('openai')).toEqual({
    models: ['gpt-6-luna'],
    problem: null,
  })
  expect(fake.calls).toHaveLength(3)
})

it('keeps a refused key for ten minutes, but asks again for a new key', async () => {
  let clock = Date.parse('2026-11-22T10:00:00Z')
  let key = openAiKey
  const fake = fakeAnthropic()
  const store = {
    resolve: () => ({
      provider: 'openai',
      model: 'gpt-6.2-sol',
      apiKey: new Secret(key),
    }),
    keySource: () => 'settings',
  } as unknown as AiSettingsStore
  const lists = createModelLists({
    aiSettings: store,
    fetch: fake.fetch,
    now: () => clock,
  })
  fake.replies.push(openAiError(403, 'invalid_request_error'))
  expect(await lists.get('openai')).toEqual({
    models: [],
    problem: 'rejected',
  })
  clock += 9 * 60 * 1000
  expect(await lists.get('openai')).toEqual({
    models: [],
    problem: 'rejected',
  })
  expect(fake.calls).toHaveLength(1)

  key = 'sk-proj-erfunden-Linde6Fuchs1Moor-K1L2'
  fake.replies.push(openAiPage(['gpt-6-luna']))
  expect(await lists.get('openai')).toEqual({
    models: ['gpt-6-luna'],
    problem: null,
  })
  expect(fake.calls.map(({ apiKey }) => apiKey)).toEqual([
    openAiKey,
    'sk-proj-erfunden-Linde6Fuchs1Moor-K1L2',
  ])
})

it('shares one provider request between pages asking at the same time', async () => {
  const fake = fakeAnthropic()
  const lists = createModelLists({
    aiSettings: storeWithKey(),
    fetch: fake.fetch,
  })
  fake.replies.push(openAiPage(['gpt-6.2-sol']))
  const [first, second] = await Promise.all([
    lists.get('openai'),
    lists.get('openai'),
  ])
  expect(first).toEqual({ models: ['gpt-6.2-sol'], problem: null })
  expect(second).toEqual({ models: ['gpt-6.2-sol'], problem: null })
  expect(fake.calls).toHaveLength(1)
})

it('gives up on a provider that does not answer in time', async () => {
  const lists = createModelLists({
    aiSettings: storeWithKey(),
    // Answers only when the request is aborted.
    fetch: (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')),
        )
      }),
    timeoutMs: 50,
  })
  const started = Date.now()
  expect(await lists.get('openai')).toEqual({ models: [], problem: 'failed' })
  expect(Date.now() - started).toBeLessThan(5000)
})

it('keeps a stored OpenAI model when the preset changes', async () => {
  const { app, config } = startApp()
  const client = await signedIn(app)
  // As saved by an earlier version, whose preset was gpt-6.2-astra.
  const { db, sqlite } = openDatabase(config.dataDir)
  try {
    db.insert(aiProviderSettings)
      .values({ provider: 'openai', model: 'gpt-6.2-astra' })
      .run()
  } finally {
    sqlite.close()
  }
  const settings = aiSettingsSchema.parse(
    (await client.send('GET', '/api/settings/ai')).json<unknown>(),
  )
  expect(settings.providers.openai).toMatchObject({
    model: 'gpt-6.2-astra',
    defaultModel: 'gpt-6.2-sol',
  })
  expect(settings.providers.anthropic).toMatchObject({
    model: 'claude-opus-5-5',
    defaultModel: 'claude-opus-5-5',
  })
})

it('leaves the stored key as it is when an empty key is sent', async () => {
  const { app, fake } = startApp()
  const client = await signedIn(app)
  await client.send('PUT', '/api/settings/ai/keys/anthropic', {
    apiKey: anthropicKey,
  })
  const before = aiSettingsSchema.parse(
    (await client.send('GET', '/api/settings/ai')).json<unknown>(),
  ).providers.anthropic
  for (const apiKey of ['', '   ']) {
    const response = await client.send(
      'PUT',
      '/api/settings/ai/keys/anthropic',
      { apiKey },
    )
    expect(response.statusCode).toBe(400)
    expect(response.json().code).toBe('invalid-input')
  }
  const after = aiSettingsSchema.parse(
    (await client.send('GET', '/api/settings/ai')).json<unknown>(),
  ).providers.anthropic
  expect(after).toEqual({
    model: 'claude-opus-5-5',
    defaultModel: 'claude-opus-5-5',
    keySource: 'settings',
    environmentFallback: false,
    keyHint: '5E6F',
    keyRevision: 1,
    keyChanged: { at: before.keyChanged?.at, by: 'Mona.Test' },
  })
  expect(after.keyChanged?.at).toMatch(/^2\d{3}-\d{2}-\d{2}T/u)
  // The provider still receives exactly the key saved first.
  fake.replies.push(anthropicModel('claude-opus-5-5'))
  await client.send('POST', '/api/settings/ai/keys/anthropic/check')
  expect(fake.calls.map(({ apiKey }) => apiKey)).toEqual([anthropicKey])
})
