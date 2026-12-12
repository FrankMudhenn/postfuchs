import * as argon2 from 'argon2'
import { expect, it, onTestFinished, vi } from 'vitest'
import { buildApp } from '../src/app.js'
import { verifyPassword } from '../src/auth/passwords.js'
import { loadConfig } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import { scannerAccounts, scannerSettings, sessions } from '../src/db/schema.js'
import { apiClient } from './api-client.js'
import { tempEnvironment } from './fixtures.js'

vi.mock('argon2', { spy: true })
const realArgon2 = await vi.importActual<typeof argon2>('argon2')

it.each(['create', 'change'] as const)(
  'requires a current web session before it can %s scanner credentials',
  async (operation) => {
    const config = loadConfig(tempEnvironment())
    const app = buildApp(config, { enabled: false })
    onTestFinished(() => app.close())
    const { db, sqlite } = openDatabase(config.dataDir)
    onTestFinished(() => {
      sqlite.close()
    })
    const original = 'Erfundenes-Scanner-Passwort-77'
    const replacement = 'Geaendertes-Scanner-Passwort-88'
    const api = apiClient(app)
    await api.signUp('anna', 'Erfundenes-Passwort-42')
    const created = await api.send('POST', '/api/scanner/accounts', {
      username: 'scanner',
      password: original,
    })
    expect(created.statusCode).toBe(201)
    const { id } = created.json<{ accounts: { id: number }[] }>().accounts[0]!

    // Complete the real hash after revoking the already-authorized session.
    vi.mocked(argon2.hash).mockImplementationOnce(async (password, options) => {
      const hashed = await realArgon2.hash(password, options)
      db.delete(sessions).run()
      return hashed
    })
    const response =
      operation === 'create'
        ? await api.send('POST', '/api/scanner/accounts', {
            username: 'zweiter-scanner',
            password: replacement,
          })
        : await api.send('PUT', `/api/scanner/accounts/${id}/password`, {
            password: replacement,
          })
    expect(response.statusCode).toBe(401)
    expect(response.json()).toEqual({
      code: 'sign-in-required',
      message: 'Bitte melde dich an.',
    })
    const stored = db.select().from(scannerAccounts).all()
    expect(stored.map(({ username }) => username)).toEqual(['scanner'])
    expect(await verifyPassword(original, stored[0]?.passwordHash)).toBe(true)
  },
)

it('leaves a scanner disabled when the web session ends while enabling it', async () => {
  const config = loadConfig(tempEnvironment())
  const app = buildApp(config, { enabled: false })
  onTestFinished(() => app.close())
  const { db, sqlite } = openDatabase(config.dataDir)
  onTestFinished(() => {
    sqlite.close()
  })
  let enabling = false
  app.addHook('preParsing', async (request, _reply, payload) => {
    if (enabling && request.method === 'PUT') db.delete(sessions).run()
    return payload
  })
  const api = apiClient(app)
  await api.signUp('anna', 'Erfundenes-Passwort-42')
  const created = await api.send('POST', '/api/scanner/accounts', {
    username: 'scanner',
    password: 'Erfundenes-Scanner-Passwort-77',
  })
  expect(created.statusCode).toBe(201)
  const { id } = created.json<{ accounts: { id: number }[] }>().accounts[0]!
  const path = `/api/scanner/accounts/${id}`
  expect((await api.send('PUT', path, { disabled: true })).statusCode).toBe(200)

  enabling = true
  const response = await api.send('PUT', path, { disabled: false })
  expect(response.statusCode).toBe(401)
  expect(response.json()).toEqual({
    code: 'sign-in-required',
    message: 'Bitte melde dich an.',
  })
  expect(
    db
      .select()
      .from(scannerAccounts)
      .all()
      .map(({ disabledAt }) => disabledAt !== null),
  ).toEqual([true])
})

it.each(['legacy settings', 'account deletion'] as const)(
  'keeps scanner state when the web session ends before %s',
  async (operation) => {
    const config = loadConfig(tempEnvironment())
    const app = buildApp(config, { enabled: false })
    onTestFinished(() => app.close())
    const { db, sqlite } = openDatabase(config.dataDir)
    onTestFinished(() => {
      sqlite.close()
    })
    let revokeSession = false
    app.addHook('preParsing', async (_request, _reply, payload) => {
      if (revokeSession) db.delete(sessions).run()
      return payload
    })
    const api = apiClient(app)
    await api.signUp('anna', 'Erfundenes-Passwort-42')
    const created = await api.send('POST', '/api/scanner/accounts', {
      username: 'scanner',
      password: 'Erfundenes-Scanner-Passwort-77',
    })
    expect(created.statusCode).toBe(201)
    const { id } = created.json<{ accounts: { id: number }[] }>().accounts[0]!
    expect(
      (await api.send('PUT', '/api/scanner', { legacyAlgorithms: false }))
        .statusCode,
    ).toBe(200)

    revokeSession = true
    const response =
      operation === 'legacy settings'
        ? await api.send('PUT', '/api/scanner', { legacyAlgorithms: true })
        : await api.send('DELETE', `/api/scanner/accounts/${id}`)
    expect(response.statusCode).toBe(401)
    expect(response.json()).toEqual({
      code: 'sign-in-required',
      message: 'Bitte melde dich an.',
    })
    expect(
      db
        .select()
        .from(scannerSettings)
        .all()
        .map(({ legacyAlgorithms }) => legacyAlgorithms),
    ).toEqual([false])
    expect(
      db
        .select()
        .from(scannerAccounts)
        .all()
        .map(({ username }) => username),
    ).toEqual(['scanner'])
  },
)
