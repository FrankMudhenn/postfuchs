// @vitest-environment node
import type { AiSettings } from '@postfuchs/shared'
import { expect, it, vi } from 'vitest'
import { createAiSettingsServer } from './ai-settings-server'

const settings: AiSettings = {
  revision: 4,
  served: { boot: 'b1', seq: 1 },
  activeProvider: 'anthropic',
  analysis: { automatic: true, delayMinutes: 0 },
  analysisReady: true,
  waitingDocuments: 2,
  keyProblem: null,
  analysisHold: null,
  changed: null,
  providers: {
    anthropic: {
      model: 'brief-test-v2',
      defaultModel: 'brief-test-v1',
      keySource: 'settings',
      environmentFallback: true,
      keyHint: 'WXYZ',
      keyRevision: 2,
      keyChanged: null,
    },
    openai: {
      model: 'post-test-v1',
      defaultModel: 'post-test-v1',
      keySource: null,
      environmentFallback: false,
      keyHint: null,
      keyRevision: 0,
      keyChanged: null,
    },
  },
}

const path = '/api/settings/ai'
const analysis = path + '/analysis'
const key = path + '/keys/anthropic'
const retry = path + '/hold/retry'

function json(method: string, body: unknown): RequestInit {
  return { method, body: JSON.stringify(body) }
}

it('freezes the write reply when processed and reads the current state on each later GET', async () => {
  const server = createAiSettingsServer(settings)
  const held = server.hold({ method: 'PATCH', path: analysis })
  const delivered = vi.fn<(response: Response) => void>()
  const reply = server.fetch(analysis, json('PATCH', { delayMinutes: 20 }))
  void reply.then(delivered)
  await held.arrived

  expect(await (await server.fetch(path)).json()).toMatchObject({
    revision: 4,
    analysis: { delayMinutes: 0 },
  })
  held.process()
  expect(await (await server.fetch(path)).json()).toMatchObject({
    revision: 5,
    analysis: { automatic: true, delayMinutes: 20 },
  })
  expect(delivered).not.toHaveBeenCalled()

  const later = await server.fetch(
    analysis,
    json('PATCH', { automatic: false }),
  )
  expect(await later.json()).toMatchObject({
    revision: 6,
    analysis: { automatic: false, delayMinutes: 20 },
  })
  server.setState({ waitingDocuments: 7 })
  held.respond()
  expect(await (await reply).json()).toMatchObject({
    revision: 5,
    analysis: { automatic: true, delayMinutes: 20 },
    waitingDocuments: 2,
  })
  expect(await (await server.fetch(path)).json()).toMatchObject({
    revision: 6,
    analysis: { automatic: false, delayMinutes: 20 },
    waitingDocuments: 7,
  })
})

it('can process and deliver two held requests in reverse arrival order', async () => {
  const server = createAiSettingsServer(settings)
  const first = server.hold({ method: 'GET', path: /\/api\/settings\/ai$/gu })
  const second = server.hold({ method: 'PATCH', path })
  const read = server.fetch(path)
  const write = server.fetch(
    path,
    json('PATCH', {
      activeProvider: 'openai',
      models: { anthropic: 'brief-test-v1' },
    }),
  )
  await Promise.all([first.arrived, second.arrived])
  second.respond()
  expect(await (await write).json()).toMatchObject({
    revision: 5,
    activeProvider: 'openai',
    analysisReady: false,
    providers: {
      anthropic: { model: 'brief-test-v1', keyRevision: 2 },
      openai: { model: 'post-test-v1' },
    },
  })
  server.setHold({ reason: 'billing', run: 13, retrying: false, revision: 0 })
  first.respond()
  expect(await (await read).json()).toMatchObject({
    revision: 5,
    analysisHold: { reason: 'billing', run: 13, retrying: false, revision: 0 },
  })
  expect(server.requests).toEqual([
    { method: 'GET', path: '/api/settings/ai', body: undefined },
    {
      method: 'PATCH',
      path: '/api/settings/ai',
      body: {
        activeProvider: 'openai',
        models: { anthropic: 'brief-test-v1' },
      },
    },
  ])
})

it('uses the new revision and last four characters when storing a key', async () => {
  const server = createAiSettingsServer(settings)
  const response = await server.fetch(
    key,
    json('PUT', { apiKey: 'invented-for-test-only-ABCD' }),
  )
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({
    revision: 5,
    analysisReady: true,
    providers: {
      anthropic: { keySource: 'settings', keyRevision: 5, keyHint: 'ABCD' },
      openai: { keyRevision: 0 },
    },
  })
})

// An outdated page gets the message only; a refused delete also the state
// it was decided on (#297).
it.each([
  ['', { message: 'PostFuchs wurde aktualisiert. Bitte lade die Seite neu.' }],
  [
    '?ifKey=4',
    {
      message:
        'Der Schlüssel wurde inzwischen geändert, deshalb hat PostFuchs nichts gelöscht. Sieh dir den neuen Stand an und lösche ihn bei Bedarf noch einmal.',
      settings: {
        revision: 4,
        providers: { anthropic: { keyRevision: 2, keyHint: 'WXYZ' } },
      },
    },
  ],
])('rejects key deletion with query %j', async (query, body) => {
  const server = createAiSettingsServer(settings)
  const response = await server.fetch(key + query, { method: 'DELETE' })
  expect(response.status).toBe(409)
  const answer = await response.json()
  expect(Object.keys(answer)).toEqual(Object.keys(body))
  expect(answer).toMatchObject(body)
  expect(server.state).toMatchObject({
    revision: 4,
    providers: {
      anthropic: { keySource: 'settings', keyRevision: 2, keyHint: 'WXYZ' },
    },
  })
})

it.each(['2', 'any'])(
  'deletes the key for ifKey=%s and uses the environment fallback',
  async (ifKey) => {
    const server = createAiSettingsServer(settings)
    const response = await server.fetch(key + '?ifKey=' + ifKey, {
      method: 'DELETE',
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      revision: 5,
      analysisReady: true,
      providers: {
        anthropic: { keySource: 'environment', keyRevision: 5, keyHint: null },
      },
    })
  },
)

it('checks ifKey against the key revision at processing time', async () => {
  const server = createAiSettingsServer(settings)
  const deletion = server.hold({ method: 'DELETE' })
  const reply = server.fetch(key + '?ifKey=2', { method: 'DELETE' })
  await deletion.arrived
  await server.fetch(
    key,
    json('PUT', { apiKey: 'invented-for-test-only-ABCD' }),
  )
  deletion.respond()

  expect((await reply).status).toBe(409)
  expect(server.state).toMatchObject({
    revision: 5,
    providers: {
      anthropic: { keySource: 'settings', keyRevision: 5, keyHint: 'ABCD' },
    },
  })
})

it('requires the caller to name the hold', async () => {
  const server = createAiSettingsServer(settings)
  const response = await server.fetch(retry, json('POST', {}))
  expect(response.status).toBe(409)
  expect(await response.json()).toEqual({
    message: 'PostFuchs wurde aktualisiert. Bitte lade die Seite neu.',
  })
  expect(server.state.revision).toBe(4)
})

it.each([
  [null, { run: 12, revision: 0 }],
  [
    { reason: 'billing', run: 13, retrying: false, revision: 0 },
    { run: 12, revision: 0 },
  ],
  // The same hold, but its letter changed meanwhile (#293).
  [
    { reason: 'billing', run: 12, retrying: false, revision: 3 },
    { run: 12, revision: 2 },
  ],
] as const)(
  'rejects retrying with hold %j and click %j',
  async (hold, click) => {
    const server = createAiSettingsServer(settings)
    server.setHold(hold)
    const response = await server.fetch(retry, json('POST', click))
    expect(response.status).toBe(409)
    const answer = await response.json()
    expect(Object.keys(answer)).toEqual(['message', 'settings'])
    expect(answer).toMatchObject({
      message:
        'Der Stand der Analyse hat sich inzwischen geändert, deshalb hat PostFuchs keinen Brief geschickt. Sieh dir den neuen Stand an, bevor du es erneut versuchst.',
      settings: { revision: 4, analysisHold: hold },
    })
    expect(server.state).toMatchObject({ revision: 4, analysisHold: hold })
  },
)

it('asks a page that sends no state of the letter to reload', async () => {
  const server = createAiSettingsServer(settings)
  server.setHold({ reason: 'billing', run: 12, retrying: false, revision: 0 })
  const response = await server.fetch(retry, json('POST', { run: 12 }))
  expect(response.status).toBe(409)
  expect(await response.json()).toEqual({
    message: 'PostFuchs wurde aktualisiert. Bitte lade die Seite neu.',
  })
})

it.each([false, true])(
  'returns a retrying hold without increasing the revision (retrying=%s)',
  async (retrying) => {
    const server = createAiSettingsServer(settings)
    server.setHold({
      reason: 'receipt_unknown',
      run: 12,
      retrying,
      revision: 5,
    })
    const response = await server.fetch(
      retry,
      json('POST', { run: 12, revision: 5 }),
    )
    expect(response.status).toBe(200)
    // Like any click it changes the state of the letter, not of the settings.
    expect(await response.json()).toMatchObject({
      revision: 4,
      analysisHold: {
        reason: 'receipt_unknown',
        run: 12,
        retrying: true,
        revision: 6,
      },
    })
  },
)

it('increases the revision for an external change without changing the initial state', async () => {
  const server = createAiSettingsServer(settings)
  server.change((draft) => {
    draft.analysis.delayMinutes = 25
  })
  expect(server.state.revision).toBe(5)
  server.change((draft) => ({ ...draft, waitingDocuments: 8 }))
  expect(await (await server.fetch(path)).json()).toMatchObject({
    revision: 6,
    analysis: { automatic: true, delayMinutes: 25 },
    waitingDocuments: 8,
  })
  expect(settings).toMatchObject({
    revision: 4,
    analysis: { automatic: true, delayMinutes: 0 },
  })
})

it.each([
  ['network', 4, 0],
  ['network-after-processing', 5, 20],
] as const)(
  'rejects fetch for %s and leaves the expected state',
  async (kind, revision, delayMinutes) => {
    const server = createAiSettingsServer(settings)
    const held = server.hold({})
    const reply = server.fetch(analysis, json('PATCH', { delayMinutes: 20 }))
    const rejected = expect(reply).rejects.toThrow(
      new TypeError('Failed to fetch'),
    )
    await held.arrived
    held.fail(kind)
    await rejected
    expect(server.state).toMatchObject({ revision, analysis: { delayMinutes } })
  },
)

it('returns a 500 without applying the held write', async () => {
  const server = createAiSettingsServer(settings)
  const held = server.hold({})
  const reply = server.fetch(analysis, json('PATCH', { delayMinutes: 20 }))
  await held.arrived
  held.fail(500)
  const response = await reply
  expect(response.status).toBe(500)
  expect(await response.json()).toEqual({ message: 'Interner Fehler' })
  expect(server.state).toMatchObject({
    revision: 4,
    analysis: { delayMinutes: 0 },
  })
})

it.each([
  [false, 4, 0],
  [true, 5, 20],
] as const)(
  'aborts a held write (already processed=%s)',
  async (processed, revision, delayMinutes) => {
    const server = createAiSettingsServer(settings)
    const controller = new AbortController()
    const held = server.hold({ method: 'PATCH' })
    const reply = server.fetch(analysis, {
      ...json('PATCH', { delayMinutes: 20 }),
      signal: controller.signal,
    })
    const rejected = expect(reply).rejects.toMatchObject({
      constructor: DOMException,
      name: 'AbortError',
      message: 'Aborted',
    })
    await held.arrived
    if (processed) held.process()
    controller.abort()
    await rejected
    held.respond()
    expect(await (await server.fetch(path)).json()).toMatchObject({
      revision,
      analysis: { delayMinutes },
    })
  },
)

it('serves session, costs and provider fixtures and reports an unknown path', async () => {
  const server = createAiSettingsServer(settings, {
    costs: { currency: 'USD', priceListAsOf: '2026-01-03', months: [] },
    models: { anthropic: { models: ['brief-test-v1'], problem: null } },
    check: {
      anthropic: { result: 'ok', message: 'Testverbindung erfolgreich.' },
    },
  })
  expect(await (await server.fetch('/api/auth/session')).json()).toMatchObject({
    account: { id: 1, username: 'zora.test' },
    setupRequired: false,
  })
  expect(await (await server.fetch(path + '/costs')).json()).toEqual({
    currency: 'USD',
    priceListAsOf: '2026-01-03',
    months: [],
  })
  expect(await (await server.fetch(path + '/models/anthropic')).json()).toEqual(
    {
      models: ['brief-test-v1'],
      problem: null,
    },
  )
  expect(await (await server.fetch(path + '/models/openai')).json()).toEqual({
    models: [],
    problem: null,
  })
  expect(
    await (await server.fetch(key + '/check', { method: 'POST' })).json(),
  ).toEqual({
    result: 'ok',
    message: 'Testverbindung erfolgreich.',
  })
  const missing = await server.fetch(path + '/missing')
  expect(missing.status).toBe(404)
  expect(await missing.json()).toEqual({ message: 'Nicht gefunden' })
})

it('can answer a processed write with the settings after another tab changes them', async () => {
  const server = createAiSettingsServer(settings)
  const held = server.hold({ method: 'PATCH', path: analysis })
  const write = server.fetch(analysis, json('PATCH', { automatic: false }))
  await held.arrived
  held.process()
  expect(server.state).toMatchObject({
    revision: 5,
    analysis: { automatic: false },
  })

  server.change((draft) => {
    draft.analysis.automatic = true
  })
  held.respond('current-settings')
  expect(await (await write).json()).toMatchObject({
    revision: 6,
    analysis: { automatic: true },
  })
})
