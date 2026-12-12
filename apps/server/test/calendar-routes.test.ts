import { statSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { expect, it, onTestFinished, vi } from 'vitest'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { apiClient } from './api-client.js'
import { tempEnvironment } from './fixtures.js'

const password = 'Sehr-geheim-42'
const connection = {
  serverUrl: 'https://caldav.example/',
  username: 'anna',
}
const settings = {
  serverUrl: connection.serverUrl,
  username: connection.username,
  calendarUrl: '',
  calendarName: '',
}
const localhostTest = {
  ...connection,
  serverUrl: 'https://localhost/',
  password,
}

async function calendarApp(calendar?: { nudgeDelayMs: number }) {
  const config = loadConfig(tempEnvironment())
  const app = buildApp(
    config,
    { enabled: false },
    { calendar, analysis: { start: false } },
  )
  onTestFinished(() => app.close())
  const api = apiClient(app)
  await api.signUp('anna', 'synthetic-account-password-127')
  return { app, api, config }
}

it('requires sign-in and returns the default status', async () => {
  const { app, api } = await calendarApp()
  const anonymous = await app.inject('/api/calendar')
  expect(anonymous.statusCode).toBe(401)
  expect(anonymous.json().code).toBe('sign-in-required')

  const response = await api.send('GET', '/api/calendar')
  expect(response.statusCode).toBe(200)
  expect(response.json()).toMatchObject({
    state: 'off',
    configured: false,
    hasPassword: false,
    kinds: ['termin', 'frist', 'einreichen', 'wiedervorlage'],
    reminderTerminDays: 1,
    reminderFristDays: 3,
  })
})

it.each([
  {
    input: { serverUrl: 'https://anna:geheim@caldav.example/' },
    status: 400,
    reason: 'address-invalid',
  },
  {
    input: { calendarUrl: 'https://p1.example/cal/' },
    status: 400,
    reason: 'address-invalid',
  },
])(
  'rejects invalid settings with $reason ($status)',
  async ({ input, status, reason }) => {
    const { api } = await calendarApp()
    const response = await api.send('PUT', '/api/calendar/settings', {
      ...settings,
      ...input,
    })
    expect(response.statusCode).toBe(status)
    expect(response.json()).toMatchObject({
      reason,
      code: 'calendar-address-invalid',
    })
  },
)

it('rejects an undiscovered calendar on another host of the same service', async () => {
  const { api } = await calendarApp()
  const response = await api.send('PUT', '/api/calendar/settings', {
    ...settings,
    serverUrl: 'https://caldav.example:8443/',
    calendarUrl:
      'https://other.caldav.example:8443/dav/calendars/anna/privat-kalender/',
    calendarName: 'Familie',
    password,
  })
  expect(response.statusCode).toBe(400)
  expect(response.json()).toMatchObject({
    reason: 'address-invalid',
    code: 'calendar-address-invalid',
  })
})

it('returns only application messages for invalid request bodies', async () => {
  const { api } = await calendarApp()
  const invalidSettings = await api.send('PUT', '/api/calendar/settings', {})
  expect(invalidSettings.statusCode).toBe(400)
  expect(invalidSettings.json()).toEqual({
    code: 'invalid-input',
    message: 'Bitte überprüfe deine Eingaben.',
  })

  const invalidTest = await api.send('POST', '/api/calendar/test', {
    ...connection,
    username: 'anna:postfuchs',
  })
  expect(invalidTest.statusCode).toBe(400)
  expect(invalidTest.json()).toEqual({
    code: 'calendar-username-colon',
    message: 'Der Benutzername darf keinen Doppelpunkt enthalten.',
  })
})

it('keeps the password encrypted and clears it when the server changes', async () => {
  const { api, config } = await calendarApp()
  const saved = await api.send('PUT', '/api/calendar/settings', {
    ...settings,
    password,
  })
  expect(saved.statusCode).toBe(200)
  expect(saved.body.includes(password)).toBe(false)
  expect(saved.json()).toMatchObject({ hasPassword: true })

  const sqlite = new Database(join(config.dataDir, 'postfuchs.sqlite'), {
    readonly: true,
  })
  onTestFinished(() => {
    sqlite.close()
  })
  const encrypted = sqlite
    .prepare<[], string>('SELECT password_encrypted FROM calendar_settings')
    .pluck()
    .get()
  expect(encrypted === password).toBe(false)
  expect(encrypted?.startsWith('v1:')).toBe(true)
  expect(
    statSync(join(config.dataDir, 'calendar-key-secret')).mode & 0o777,
  ).toBe(0o600)

  const patched = await api.send('PATCH', '/api/calendar/settings', {
    includePrivate: true,
  })
  expect(patched.statusCode).toBe(200)
  expect(patched.json()).toMatchObject({
    hasPassword: true,
    includePrivate: true,
  })
  expect(
    sqlite
      .prepare<[], string>('SELECT password_encrypted FROM calendar_settings')
      .pluck()
      .get(),
  ).toBe(encrypted)

  const changed = await api.send('PUT', '/api/calendar/settings', {
    ...settings,
    serverUrl: 'https://other.caldav.example/',
  })
  expect(changed.statusCode).toBe(200)
  expect(changed.json()).toMatchObject({ hasPassword: false })
})

it.each(['PUT', 'PATCH'] as const)(
  'resets calendar access errors on %s',
  async (method) => {
    const { api, config } = await calendarApp()
    const path = '/api/calendar/settings'
    const saved = await api.send('PUT', path, settings)
    expect(saved.statusCode).toBe(200)
    const sqlite = new Database(join(config.dataDir, 'postfuchs.sqlite'))
    onTestFinished(() => {
      sqlite.close()
    })
    sqlite.exec(`UPDATE calendar_settings SET stopped_reason = 'auth-rejected',
    last_error_at = '2026-11-23T02:00:00.000Z'`)
    expect((await api.send('GET', '/api/calendar')).json()).toMatchObject({
      error: 'auth-rejected',
      errorAt: '2026-11-23T02:00:00.000Z',
    })

    const response = await api.send(
      method,
      path,
      method === 'PATCH'
        ? { allowHomeNetwork: true }
        : { ...settings, username: 'bert' },
    )
    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({
      ...(method === 'PATCH'
        ? { allowHomeNetwork: true }
        : { username: 'bert' }),
      error: null,
      errorAt: null,
    })
  },
)

it('requires a calendar and a password when enabling transfer by PATCH', async () => {
  const { api } = await calendarApp()
  const path = '/api/calendar/settings'
  const missingCalendar = await api.send('PATCH', path, { enabled: true })
  expect(missingCalendar.statusCode).toBe(409)
  expect(missingCalendar.json()).toMatchObject({
    reason: 'needs-calendar',
    code: 'calendar-required',
  })
  const saved = await api.send('PUT', path, {
    ...settings,
    serverUrl: 'https://192.0.2.10/',
    calendarUrl: 'https://192.0.2.10/familie/',
  })
  expect(saved.statusCode).toBe(200)
  const missingPassword = await api.send('PATCH', path, { enabled: true })
  expect(missingPassword.statusCode).toBe(409)
  expect(missingPassword.json()).toMatchObject({
    reason: 'needs-password',
    code: 'calendar-password-required',
  })
})

it('applies task kind changes to the saved list in order', async () => {
  const { api } = await calendarApp()
  const path = '/api/calendar/settings'

  const first = await api.send('PATCH', path, { kinds: { termin: false } })
  expect(first.statusCode).toBe(200)
  expect(first.json()).toMatchObject({
    kinds: ['frist', 'einreichen', 'wiedervorlage'],
  })

  const second = await api.send('PATCH', path, { kinds: { frist: false } })
  expect(second.statusCode).toBe(200)
  expect(second.json()).toMatchObject({
    kinds: ['einreichen', 'wiedervorlage'],
  })

  const added = await api.send('PATCH', path, { kinds: { termin: true } })
  expect(added.statusCode).toBe(200)
  expect(added.json()).toMatchObject({
    kinds: ['einreichen', 'wiedervorlage', 'termin'],
  })

  for (const [kinds, code, message] of [
    [{}, 'calendar-input-invalid', 'Bitte überprüfe die Kalenderangaben.'],
    [{ unbekannt: true }, 'invalid-input', 'Bitte überprüfe deine Eingaben.'],
    [['frist'], 'invalid-input', 'Bitte überprüfe deine Eingaben.'],
    [{ frist: 'true' }, 'invalid-input', 'Bitte überprüfe deine Eingaben.'],
  ] as const) {
    const invalid = await api.send('PATCH', path, { kinds })
    expect(invalid.statusCode).toBe(400)
    expect(invalid.json()).toEqual({ code, message })
  }
  expect((await api.send('GET', '/api/calendar')).json()).toMatchObject({
    kinds: ['einreichen', 'wiedervorlage', 'termin'],
  })
})

it('asks for a password when testing a different server', async () => {
  const { api } = await calendarApp()
  const saved = await api.send('PUT', '/api/calendar/settings', {
    ...settings,
    password,
  })
  expect(saved.statusCode).toBe(200)

  const response = await api.send('POST', '/api/calendar/test', {
    ...connection,
    serverUrl: 'https://other.caldav.example/',
  })
  expect(response.statusCode).toBe(400)
  expect(response.json()).toEqual({
    code: 'calendar-password-required',
    message:
      'Bitte gib das Passwort ein. Ein gespeichertes Passwort gilt nur für dieselbe Adresse und denselben Benutzernamen.',
    reason: 'needs-password',
  })
})

it('reports a blocked local address as a failed connection test', async () => {
  const { api } = await calendarApp()
  const response = await api.send('POST', '/api/calendar/test', localhostTest)
  expect(response.statusCode).toBe(200)
  expect(response.json()).toEqual({ ok: false, error: 'address-not-allowed' })
})

it('accepts manual sync and removal and reports missing settings for removal', async () => {
  const { api } = await calendarApp()
  const sync = await api.send('POST', '/api/calendar/sync')
  expect(sync.statusCode).toBe(202)
  expect(sync.json()).toMatchObject({ state: 'off' })

  const missing = await api.send('POST', '/api/calendar/remove-all')
  expect(missing.statusCode).toBe(409)
  expect(missing.json()).toEqual({
    code: 'calendar-required',
    message: 'Bitte teste zuerst die Verbindung und wähle einen Kalender.',
    reason: 'needs-calendar',
  })

  const saved = await api.send('PUT', '/api/calendar/settings', {
    ...settings,
    serverUrl: localhostTest.serverUrl,
    password,
    calendarUrl: 'https://localhost/cal/',
  })
  expect(saved.statusCode).toBe(200)

  const removing = await api.send('POST', '/api/calendar/remove-all')
  expect(removing.statusCode).toBe(202)
  expect(removing.json()).toMatchObject({ state: 'removing', enabled: false })
})

it('allows only ten connection tests per minute per account', async () => {
  const { app, api } = await calendarApp()
  const secondAccount = {
    username: 'bert',
    password: 'synthetic-account-password-128',
  }
  expect(
    (
      await api.send('POST', '/api/accounts', {
        ...secondAccount,
        currentPassword: 'synthetic-account-password-127',
      })
    ).statusCode,
  ).toBe(201)
  const other = apiClient(app)
  await other.signUp(secondAccount.username, secondAccount.password)

  for (let i = 0; i < 10; i++) {
    const response = await api.send('POST', '/api/calendar/test', localhostTest)
    expect(response.statusCode).toBe(200)
  }
  const limited = await api.send('POST', '/api/calendar/test', localhostTest)
  expect(limited.statusCode).toBe(429)
  expect(limited.json().code).toBe('rate-limited')
  expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0)
  expect(Number(limited.headers['retry-after'])).toBeLessThanOrEqual(60)
  expect(
    (await other.send('POST', '/api/calendar/test', localhostTest)).statusCode,
  ).toBe(200)
})

it('nudges after a successful task change and skips calendar routes and failed writes', async () => {
  const { app, api, config } = await calendarApp({ nudgeDelayMs: 0 })
  const sqlite = new Database(join(config.dataDir, 'postfuchs.sqlite'))
  onTestFinished(() => {
    sqlite.close()
  })
  const letter = sqlite
    .prepare(
      `INSERT INTO document (sha256, source, original_file_name, original_path)
              VALUES (?, 'scan', 'Brief.pdf', '2026/11/brief/original.pdf')`,
    )
    .run('a'.repeat(64))
  const nudge = vi.spyOn(app.calendarService, 'nudge')

  expect((await api.send('GET', '/api/calendar')).statusCode).toBe(200)
  expect(
    (await api.send('PUT', '/api/calendar/settings', settings)).statusCode,
  ).toBe(200)
  expect((await api.send('POST', '/api/tasks', {})).statusCode).toBe(400)
  expect(nudge).not.toHaveBeenCalled()

  const created = await api.send('POST', '/api/tasks', {
    documentId: Number(letter.lastInsertRowid),
    kind: 'frist',
    title: 'Antwort schicken',
  })
  expect(created.statusCode).toBe(201)
  expect(nudge).toHaveBeenCalledTimes(1)
})

it('starts a calendar round when the household language is saved', async () => {
  const { app, api } = await calendarApp({ nudgeDelayMs: 0 })
  const nudge = vi.spyOn(app.calendarService, 'nudge')

  expect(
    (await api.send('PUT', '/api/settings/household', { language: 'fr' }))
      .statusCode,
  ).toBe(400)
  expect(nudge).not.toHaveBeenCalled()
  expect(
    (await api.send('PUT', '/api/settings/household', { language: 'en' }))
      .statusCode,
  ).toBe(200)
  expect(nudge).toHaveBeenCalledTimes(1)
})
