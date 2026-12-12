import { expect, it, onTestFinished } from 'vitest'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { apiClient } from './api-client.js'
import { tempEnvironment } from './fixtures.js'

/** A settings answer without its place in the server's order (#297). */
function withoutPlace(body: unknown) {
  const rest = { ...(body as Record<string, unknown>) }
  delete rest.served
  return rest
}

it.each([
  {
    path: '/api/backup/settings',
    statusPath: '/api/backup',
    // A way first: switching on without one is refused.
    initial: {
      target: 'smb',
      sftp: null,
      smb: {
        host: 'nas',
        share: 'Alt',
        path: '',
        username: 'testkonto',
        allowUnencrypted: false,
      },
    },
    initialPatch: { enabled: true, scheduleHour: 19, keepDays: 19 },
    first: { enabled: false },
    second: { keepDays: 20 },
    put: {
      target: 'smb',
      sftp: null,
      smb: {
        host: 'nas',
        share: 'Sicherung',
        path: '',
        username: 'testkonto',
        allowUnencrypted: false,
      },
    },
    forbiddenInPut: { enabled: true },
    invalid: [{ enabled: false, target: 'ordner' }],
    expected: {
      enabled: false,
      scheduleHour: 19,
      keepDays: 20,
      warnAfterDays: 3,
    },
  },
  {
    path: '/api/calendar/settings',
    statusPath: '/api/calendar',
    initial: {
      serverUrl: 'https://192.0.2.10/',
      username: 'testkonto',
      calendarUrl: '',
      calendarName: '',
    },
    initialPatch: { includePrivate: true, reminderTerminDays: 5 },
    first: { includePrivate: false },
    second: { reminderFristDays: 7 },
    put: {
      serverUrl: 'https://192.0.2.20/',
      username: 'testkonto',
      calendarUrl: 'https://192.0.2.20/familie/',
      calendarName: 'Familie',
    },
    forbiddenInPut: { includePrivate: true },
    invalid: [{ includePrivate: false, password: 'synthetic-password' }],
    expected: {
      includePrivate: false,
      reminderFristDays: 7,
      reminderTerminDays: 5,
    },
  },
  {
    path: '/api/settings/ai/analysis',
    statusPath: '/api/settings/ai',
    first: { automatic: false },
    second: { delayMinutes: 30 },
    invalid: [{ automatic: false, apiKey: 'synthetic-key' }],
    expected: { analysis: { automatic: false, delayMinutes: 30 } },
  },
  {
    path: '/api/settings/ai',
    statusPath: '/api/settings/ai',
    first: { activeProvider: 'openai', models: { openai: 'gpt-test-7' } },
    second: { models: { anthropic: 'test-model-9' } },
    invalid: [
      { activeProvider: 'openai', apiKey: 'synthetic-key' },
      { models: {} },
      { models: { anthropic: 'test-model-9', password: 'synthetic-password' } },
    ],
    expected: {
      activeProvider: 'openai',
      providers: {
        openai: { model: 'gpt-test-7' },
        anthropic: { model: 'test-model-9' },
      },
    },
  },
])(
  'merges and protects PATCH $path',
  async ({
    path,
    statusPath,
    initial,
    initialPatch,
    first,
    second,
    put,
    forbiddenInPut,
    invalid,
    expected,
  }) => {
    const app = buildApp(
      loadConfig(tempEnvironment()),
      { enabled: false },
      { analysis: { start: false } },
    )
    onTestFinished(() => app.close())
    const methods = initial ? (['PUT', 'PATCH'] as const) : (['PATCH'] as const)
    for (const method of methods) {
      const response = await app.inject({ method, url: path, payload: first })
      expect(response.statusCode).toBe(401)
      expect(response.json()).toEqual({
        code: 'sign-in-required',
        message: 'Bitte melde dich an.',
      })
    }

    const username = 'testkonto'
    const password = 'synthetic-settings-patch-password'
    const firstTab = apiClient(app)
    await firstTab.signUp(username, password)
    const secondTab = apiClient(app)
    await secondTab.signUp(username, password)
    const login = await secondTab.send('POST', '/api/auth/login', {
      username,
      password,
    })
    expect(login.statusCode).toBe(200)
    const cookies = Object.fromEntries(
      login.cookies.map(({ name, value }) => [name, value]),
    )
    await secondTab.session()

    for (const method of methods) {
      const unnamed = await app.inject({
        method,
        url: path,
        payload: first,
        cookies,
      })
      expect(unnamed.statusCode).toBe(403)
      expect(unnamed.json()).toMatchObject({
        code: 'account-missing',
        messageCode: 'outdated-page',
      })
      const noCsrf = await secondTab.send(method, path, first, null)
      expect(noCsrf.statusCode).toBe(403)
      expect(noCsrf.json()).toMatchObject({ code: 'csrf-invalid' })
    }
    if (!initial) {
      // A page from before the update still sends the whole settings.
      const outdated = await secondTab.send('PUT', path, first)
      expect(outdated.statusCode).toBe(409)
      expect(outdated.json()).toEqual({
        code: 'outdated-page',
        message: 'PostFuchs wurde aktualisiert. Bitte lade die Seite neu.',
      })
    }
    for (const body of [{}, ...invalid]) {
      const response = await firstTab.send('PATCH', path, body)
      expect(response.statusCode).toBe(400)
      expect(response.json()).toEqual({
        code: 'invalid-input',
        message: 'Bitte überprüfe deine Eingaben.',
      })
    }

    // Both tabs fetched before either change. The second sends its own edit.
    if (initial) {
      expect((await firstTab.send('PUT', path, initial)).statusCode).toBe(200)
    }
    if (initialPatch) {
      expect(
        (await firstTab.send('PATCH', path, initialPatch)).statusCode,
      ).toBe(200)
    }
    expect((await firstTab.send('GET', statusPath)).statusCode).toBe(200)
    expect((await secondTab.send('GET', statusPath)).statusCode).toBe(200)
    expect((await firstTab.send('PATCH', path, first)).statusCode).toBe(200)
    const merged = await secondTab.send('PATCH', path, second)
    expect(merged.statusCode).toBe(200)
    expect(merged.json()).toMatchObject(expected)
    if (put) {
      const updated = await secondTab.send('PUT', path, put)
      expect(updated.statusCode).toBe(200)
      expect(updated.json()).toMatchObject(expected)
      expect(updated.json()).toMatchObject(
        path === '/api/backup/settings'
          ? { target: 'smb' }
          : { calendarName: 'Familie' },
      )
      const rejected = await secondTab.send('PUT', path, {
        ...put,
        ...forbiddenInPut,
      })
      expect(rejected.statusCode).toBe(409)
      expect(rejected.json()).toEqual({
        code: 'outdated-page',
        message: 'PostFuchs wurde aktualisiert. Bitte lade die Seite neu.',
      })
      expect((await firstTab.send('GET', statusPath)).json()).toEqual(
        updated.json(),
      )
      return
    }
    const saved = await firstTab.send('GET', statusPath)
    expect(saved.statusCode).toBe(200)
    // The AI settings name their place in the server's order (#297): the
    // read comes after the write, the state is the same.
    expect(withoutPlace(saved.json())).toEqual(withoutPlace(merged.json()))
  },
)
