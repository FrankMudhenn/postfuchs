import {
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import { accountSchema, sessionResponseSchema } from '@postfuchs/shared'
import type {
  FastifyInstance,
  InjectOptions,
  LightMyRequestResponse,
} from 'fastify'
import { eq } from 'drizzle-orm'
import * as argon2 from 'argon2'
import { expect, it, onTestFinished, vi } from 'vitest'
import { buildApp, listRoutes } from '../src/app.js'
import { loadConfig, type Config } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import { senders, sessions, userAccounts } from '../src/db/schema.js'
import { resetPassword } from '../src/reset-password.js'
import { testSetupCode, tempEnvironment } from './fixtures.js'

vi.mock('argon2', { spy: true })

const sessionCookie = 'postfuchs_session'
const csrfCookie = 'postfuchs_csrf'
const disconnected = {
  code: 'sign-in-required',
  message: 'Bitte melde dich an.',
}
const rejected = {
  message:
    'Die Anfrage wurde aus Sicherheitsgründen abgelehnt. Bitte lade die Seite neu.',
  code: 'csrf-invalid',
  messageCode: 'csrf-invalid',
}
const wrongCredentials = {
  code: 'invalid-credentials',
  message: 'Benutzername oder Passwort ist falsch.',
}
const first = {
  username: '  Zora.Test  ',
  password: 'synthetic-account-password-1',
}
const second = {
  username: 'Anton.Test',
  password: 'synthetic-account-password-2',
}

const confirmation = { currentPassword: first.password }
const secondCreation = { ...second, ...confirmation }

function startApp(
  config = loadConfig(tempEnvironment()),
  options?: Parameters<typeof buildApp>[2],
) {
  // Without the scan watcher: it has its own tests, and a second app on the
  // same folders (restart test) would hit its archive lock.
  const app = buildApp(config, { enabled: false }, options)
  onTestFinished(() => app.close())
  return app
}

// Like the web client: a page names its account on every API request except
// the public session, sign-in and setup routes (#209).
const unboundPaths = ['/api/auth/session', '/api/auth/login', '/api/auth/setup']

function client(app: FastifyInstance, remoteAddress?: string) {
  const cookies: Record<string, string> = {}
  let token: string | undefined
  let accountId: number | undefined

  async function send(
    method: NonNullable<InjectOptions['method']>,
    url: string,
    payload?: InjectOptions['payload'],
    csrf: string | null | undefined = token,
    account: number | string | null | undefined = url.startsWith('/api/') &&
    !unboundPaths.includes(url)
      ? accountId
      : undefined,
  ) {
    const response = await app.inject({
      method,
      url,
      payload,
      cookies,
      remoteAddress,
      headers: {
        ...(csrf ? { 'x-csrf-token': csrf } : {}),
        ...(account != null ? { 'x-postfuchs-account': String(account) } : {}),
      },
    })
    for (const cookie of response.cookies) {
      if (cookie.maxAge === 0) delete cookies[cookie.name]
      else cookies[cookie.name] = cookie.value
    }
    return response
  }

  async function session() {
    const response = await send('GET', '/api/auth/session')
    expect(response.headers['cache-control']).toBe('no-store')
    const data = sessionResponseSchema.parse(response.json<unknown>())
    token = data.csrfToken
    accountId = data.account?.id
    return data
  }

  return { send, session, cookies }
}

type Client = ReturnType<typeof client>

async function setup(visitor: Client) {
  await visitor.session()
  const response = await visitor.send('POST', '/api/auth/setup', {
    ...first,
    setupCode: testSetupCode,
  })
  expect(response.statusCode).toBe(200)
  // Like the web client: CSRF tokens belong to one sign-in, so fetch a new one.
  await visitor.session()
  return accountSchema.parse(response.json<unknown>())
}

/**
 * Test accounts only: replaces the stored hash of the single account with a
 * cheap Argon2id hash of the same password. A verification takes its cost
 * from the stored hash, so tests with dozens of sign-ins stay fast on a busy
 * machine; the production cost of new hashes is fixed by its own test below.
 */
async function useCheapPasswordHash(config: Config, password: string) {
  const { db, sqlite } = openDatabase(config.dataDir)
  try {
    const passwordHash = await argon2.hash(password, {
      type: argon2.argon2id,
      memoryCost: 1024,
      timeCost: 1,
      parallelism: 1,
    })
    expect(db.update(userAccounts).set({ passwordHash }).run().changes).toBe(1)
  } finally {
    sqlite.close()
  }
}

async function login(visitor: Client, credentials = first) {
  await visitor.session()
  const response = await visitor.send('POST', '/api/auth/login', credentials)
  expect(response.statusCode).toBe(200)
  await visitor.session()
  return response
}

it('identifies the signed-in session generation without publishing the session ID', async () => {
  const app = startApp()
  let sessionId: string | undefined
  app.addHook('preHandler', async (request) => {
    if (request.url === '/api/auth/session')
      sessionId = request.session.sessionId
  })
  const browser = client(app)
  const header = 'x-postfuchs-session-generation'
  const account = { id: 1, username: 'zora.test', displayName: 'Zora.Test' }

  await browser.session()
  expect(
    (await browser.send('GET', '/api/auth/session')).headers[header],
  ).toBeUndefined()

  const setupResponse = await browser.send('POST', '/api/auth/setup', {
    ...first,
    setupCode: testSetupCode,
  })
  expect(setupResponse.statusCode).toBe(200)
  expect(setupResponse.json<unknown>()).toEqual(account)
  const initialGeneration = setupResponse.headers[header]
  expect(initialGeneration).toMatch(/^[A-Za-z0-9_-]{43}$/)
  expect((await browser.send('GET', '/api/auth/session')).headers[header]).toBe(
    initialGeneration,
  )

  const loginResponse = await login(browser)
  const newGeneration = loginResponse.headers[header]
  expect(loginResponse.json<unknown>()).toEqual(account)
  expect(newGeneration).toMatch(/^[A-Za-z0-9_-]{43}$/)
  expect(newGeneration).not.toBe(initialGeneration)
  expect((await browser.send('GET', '/api/auth/session')).headers[header]).toBe(
    newGeneration,
  )

  expect(sessionId).toEqual(expect.any(String))
  expect(newGeneration).not.toBe(sessionId)

  const changed = await browser.send('PUT', '/api/account/password', {
    currentPassword: first.password,
    newPassword: second.password,
  })
  expect(changed.statusCode).toBe(204)
  const renewedGeneration = changed.headers[header]
  expect(renewedGeneration).toMatch(/^[A-Za-z0-9_-]{43}$/)
  expect(renewedGeneration).not.toBe(newGeneration)
  expect((await browser.send('GET', '/api/auth/session')).headers[header]).toBe(
    renewedGeneration,
  )
})

function expectError(
  response: LightMyRequestResponse,
  statusCode: number,
  body: { message: string; code: string },
) {
  expect(response.statusCode).toBe(statusCode)
  expect(response.json<unknown>()).toEqual(body)
}

function expectRejectedCookie(
  app: FastifyInstance,
  cookie: string | undefined,
) {
  return app
    .inject({
      method: 'GET',
      url: '/api/accounts',
      cookies: { [sessionCookie]: cookie ?? '' },
    })
    .then((response) => expectError(response, 401, disconnected))
}

it.each(['test', 'production'] as const)(
  'guards every non-public route in %s mode before parsing the body',
  async (nodeEnv) => {
    const config: Config = { ...loadConfig(tempEnvironment()), nodeEnv }
    const webRoot = join(config.dataDir, 'web')
    mkdirSync(join(webRoot, 'assets'), { recursive: true })
    writeFileSync(
      join(webRoot, 'index.html'),
      '<!doctype html><title>PostFuchs-Test</title>',
    )
    writeFileSync(join(webRoot, 'assets', 'app.js'), '/* Test */')
    const app = startApp(config, { webRoot })
    app.get('/api/future/:id', async () => ({ ok: true }))
    app.get('/anhang/:id', async () => ({ ok: true }))
    await app.ready()

    const expected = [
      'GET /api/status',
      'GET /api/auth/session',
      'POST /api/auth/login',
      'POST /api/auth/setup',
    ]
    if (nodeEnv === 'production') {
      expected.push(
        'GET /index.html',
        'HEAD /index.html',
        'GET /assets/app.js',
        'HEAD /assets/app.js',
      )
    }
    const routes = listRoutes(app)
    expect(
      routes
        .filter((route) => route.public)
        .map(({ method, url }) => `${method} ${url}`)
        .sort(),
    ).toEqual(expected.sort())
    for (const { method, url } of routes.filter((route) => !route.public)) {
      const hasBody = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)
      const response = await app.inject({
        method,
        url: url.replace(/:\w+/gu, '1'),
        headers: {
          accept: 'text/html',
          ...(hasBody && { 'content-type': 'application/json' }),
        },
        payload: hasBody ? '{' : undefined,
      })
      expect(response.statusCode, `${method} ${url}`).toBe(401)
      if (method !== 'HEAD')
        expect(response.json<unknown>()).toEqual(disconnected)
    }

    for (const url of [
      '/api/x',
      '/%61pi/x',
      '/irgendwas.pdf',
      '/irgendwas%2Epdf',
      '/assets/fehlt.js',
    ]) {
      expectError(
        await app.inject({ url, headers: { accept: 'text/html' } }),
        401,
        disconnected,
      )
    }
    if (nodeEnv === 'production') {
      for (const url of ['/', '/anmelden', '/konten']) {
        const response = await app.inject({
          url,
          headers: { accept: 'text/html' },
        })
        expect(response.statusCode).toBe(200)
        expect(response.body).toContain('<title>PostFuchs-Test</title>')
      }
      expect((await app.inject('/assets/app.js')).statusCode).toBe(200)
      expectError(await app.inject('/'), 401, disconnected)
    }

    const signedIn = client(app)
    await setup(signedIn)
    if (nodeEnv === 'production') {
      // The session cookie is sent along but never renewed on static files.
      const asset = await signedIn.send('GET', '/assets/app.js')
      expect(asset.statusCode).toBe(200)
      expect(asset.headers['set-cookie']).toBeUndefined()
    }
    expectError(await signedIn.send('GET', '/api/x'), 404, {
      code: 'page-not-found',
      message: 'Die angeforderte Seite wurde nicht gefunden.',
    })
    // Sessions exist only under /api, so a protected file outside it is never served.
    expectError(await signedIn.send('GET', '/irgendwas.pdf'), 401, disconnected)
  },
)

it('sets up the first account once and does not persist an anonymous session', async () => {
  const config = loadConfig(tempEnvironment())
  const app = startApp(config)
  const browser = client(app)
  expect(await browser.session()).toMatchObject({
    setupRequired: true,
    account: null,
  })
  expect(Object.keys(browser.cookies)).toEqual([csrfCookie])
  const { db, sqlite } = openDatabase(config.dataDir)
  onTestFinished(() => {
    sqlite.close()
  })
  expect(db.select().from(sessions).all()).toEqual([])
  const account = await setup(browser)
  expect(account).toMatchObject({
    username: 'zora.test',
    displayName: 'Zora.Test',
  })
  expect(await browser.session()).toMatchObject({
    setupRequired: false,
    account,
  })
  expectError(
    await browser.send('POST', '/api/auth/setup', {
      ...second,
      setupCode: testSetupCode,
    }),
    409,
    {
      code: 'already-set-up',
      message: 'Das erste Konto ist bereits eingerichtet.',
    },
  )
})

it('rejects setup without the setup code and keeps the initial state', async () => {
  const app = startApp()
  const browser = client(app)
  const session = await browser.session()
  expect(session).not.toHaveProperty('setupCode')
  expectError(await browser.send('POST', '/api/auth/setup', first), 400, {
    code: 'invalid-input',
    message: 'Bitte überprüfe deine Eingaben.',
  })
  expectError(
    await browser.send('POST', '/api/auth/setup', {
      ...first,
      setupCode: 'synthetic-incorrect-setup-code',
    }),
    403,
    {
      code: 'wrong-setup-code',
      message:
        'Der Einrichtungscode ist falsch. Es gilt nur der zuletzt im Protokoll ausgegebene Code oder der, den du beim Start selbst gesetzt hast.',
    },
  )
  expect(await browser.session()).toMatchObject({
    setupRequired: true,
    account: null,
  })
  await setup(browser)
})

it('prints an automatic setup code only when the database needs setup', async () => {
  const config = loadConfig({ ...tempEnvironment(), POSTFUCHS_SETUP_CODE: '' })
  const logs = vi.spyOn(console, 'error').mockImplementation(() => {})
  onTestFinished(() => logs.mockRestore())
  const browser = client(startApp(config))
  const { csrfToken } = await browser.session()
  const line = logs.mock.calls.find(
    ([message]) =>
      typeof message === 'string' &&
      message.startsWith('PostFuchs-Einrichtungscode: '),
  )?.[0] as string | undefined
  const setupCode = line?.split(' ')[1]
  expect(
    typeof setupCode === 'string' && /^[A-Za-z0-9_-]{32}$/u.test(setupCode),
  ).toBe(true)
  const response = await browser.send(
    'POST',
    '/api/auth/setup',
    { ...first, setupCode },
    csrfToken,
  )
  expect(response.statusCode).toBe(200)
  expect(response.body.includes(setupCode!)).toBe(false)
  logs.mockClear()
  await startApp(config).ready()
  expect(logs).not.toHaveBeenCalled()
})

it('uses a fresh setup code after restoring data without accounts and removing the fixed code', async () => {
  const environment = tempEnvironment()
  const originalConfig = loadConfig(environment)
  const original = startApp(originalConfig)
  await setup(client(original))
  await original.close()

  const { db, sqlite } = openDatabase(originalConfig.dataDir)
  onTestFinished(() => {
    sqlite.close()
  })
  db.insert(senders)
    .values({ name: 'Testabsender', normalizedName: 'testabsender' })
    .run()
  db.delete(userAccounts).run()
  // Simulate a partial restore that left a session row without its account.
  const orphanedSessionId = 'orphaned-session-row'
  sqlite.pragma('foreign_keys = OFF')
  try {
    db.insert(sessions)
      .values({
        id: orphanedSessionId,
        accountId: 1,
        data: '{}',
        expiresAt: Date.now() + 60 * 60 * 1000,
      })
      .run()
  } finally {
    sqlite.pragma('foreign_keys = ON')
  }

  const logs = vi.spyOn(console, 'error').mockImplementation(() => {})
  onTestFinished(() => logs.mockRestore())
  const recovery = loadConfig({ ...environment, POSTFUCHS_SETUP_CODE: '' })
  const browser = client(startApp(recovery))
  expect(await browser.session()).toMatchObject({
    setupRequired: true,
    account: null,
  })
  expectError(
    await browser.send('POST', '/api/auth/setup', {
      ...first,
      setupCode: testSetupCode,
    }),
    403,
    {
      code: 'wrong-setup-code',
      message:
        'Der Einrichtungscode ist falsch. Es gilt nur der zuletzt im Protokoll ausgegebene Code oder der, den du beim Start selbst gesetzt hast.',
    },
  )
  const setupCode = logs.mock.calls
    .find(
      ([line]) =>
        typeof line === 'string' &&
        line.startsWith('PostFuchs-Einrichtungscode: '),
    )?.[0]
    .split(' ')[1] as string | undefined
  expect(
    typeof setupCode === 'string' && /^[A-Za-z0-9_-]{32}$/u.test(setupCode),
  ).toBe(true)
  const response = await browser.send('POST', '/api/auth/setup', {
    ...first,
    setupCode,
  })
  expect(response.statusCode).toBe(200)
  expect(db.select({ name: senders.name }).from(senders).all()).toEqual([
    { name: 'Testabsender' },
  ])
  expect(
    db.select().from(sessions).where(eq(sessions.id, orphanedSessionId)).get(),
  ).toBeUndefined()
  expect((await browser.session()).account).toEqual({
    id: 1,
    username: 'zora.test',
    displayName: 'Zora.Test',
  })
})

it('rejects a session cookie with an invalid signature', async () => {
  const app = startApp()
  const browser = client(app)
  await setup(browser)
  const validCookie = browser.cookies[sessionCookie]!
  expect((await browser.send('GET', '/api/accounts')).statusCode).toBe(200)
  browser.cookies[sessionCookie] =
    `${validCookie.slice(0, -1)}${validCookie.endsWith('A') ? 'B' : 'A'}`
  expectError(await browser.send('GET', '/api/accounts'), 401, disconnected)
})

it('performs an Argon2id verification even when the login name is unknown', async () => {
  const app = startApp()
  const browser = client(app)
  await setup(browser)
  const verify = vi.mocked(argon2.verify)
  verify.mockClear()
  expectError(
    await browser.send('POST', '/api/auth/login', second),
    401,
    wrongCredentials,
  )
  expect(verify).toHaveBeenCalledExactlyOnceWith(
    expect.stringMatching(/^\$argon2id\$v=19\$m=65536,t=3,p=4\$/u),
    second.password,
  )
})

it('allows exactly one of two parallel setup requests', async () => {
  const app = startApp()
  const a = client(app)
  const b = client(app)
  await Promise.all([a.session(), b.session()])
  const responses = await Promise.all([
    a.send('POST', '/api/auth/setup', { ...first, setupCode: testSetupCode }),
    b.send('POST', '/api/auth/setup', { ...second, setupCode: testSetupCode }),
  ])
  expect(responses.map((response) => response.statusCode).sort()).toEqual([
    200, 409,
  ])
})

it('logs in case-insensitively, renews a persistent strict cookie, and revokes it on logout', async () => {
  const config = loadConfig(tempEnvironment())
  const app = startApp(config)
  const owner = client(app)
  await setup(owner)

  const browser = client(app)
  await browser.session()
  expectError(
    await browser.send('POST', '/api/auth/login', {
      ...first,
      username: 'unbekannt',
    }),
    401,
    wrongCredentials,
  )
  expectError(
    await browser.send('POST', '/api/auth/login', {
      ...first,
      password: second.password,
    }),
    401,
    wrongCredentials,
  )

  const response = await login(browser, { ...first, username: 'ZORA.TEST' })
  const persistentCookie = response.cookies.find(
    ({ name }) => name === sessionCookie,
  )
  expect(persistentCookie?.httpOnly).toBe(true)
  expect(persistentCookie?.sameSite?.toLowerCase()).toBe('strict')
  expect(persistentCookie?.path).toBe('/api')
  expect(Boolean(persistentCookie?.expires || persistentCookie?.maxAge)).toBe(
    true,
  )
  expect(Boolean(persistentCookie?.secure)).toBe(false)
  expect(statSync(join(config.dataDir, 'session-secret')).mode & 0o777).toBe(
    0o600,
  )
  expect(statSync(join(config.dataDir, 'session-secret')).size).toBe(32)

  const replay = browser.cookies[sessionCookie]
  const restarted = startApp(config)
  const newBrowser = client(restarted)
  Object.assign(newBrowser.cookies, browser.cookies)
  const renewed = await newBrowser.send('GET', '/api/auth/session')
  expect(
    sessionResponseSchema.parse(renewed.json<unknown>()).account?.username,
  ).toBe('zora.test')
  expect(renewed.cookies.some(({ name }) => name === sessionCookie)).toBe(true)
  await newBrowser.session()
  expect((await newBrowser.send('GET', '/api/accounts')).statusCode).toBe(200)
  expect((await newBrowser.send('POST', '/api/auth/logout')).statusCode).toBe(
    204,
  )
  expect(newBrowser.cookies[sessionCookie]).toBe(replay)
  expect((await newBrowser.session()).account).toBeNull()
  await expectRejectedCookie(app, replay)
})

it('rejects a CSRF token from an earlier sign-in in the same browser', async () => {
  const app = startApp()
  const browser = client(app)
  const zora = await setup(browser)
  expect(
    (await browser.send('POST', '/api/accounts', secondCreation)).statusCode,
  ).toBe(201)
  // A page of Zora's sign-in stays open while another tab switches to Anton.
  const { csrfToken: zoraToken } = await browser.session()
  expect((await browser.send('POST', '/api/auth/logout')).statusCode).toBe(204)
  await login(browser, second)
  expectError(
    await browser.send(
      'DELETE',
      `/api/accounts/${zora.id}`,
      { currentPassword: second.password },
      zoraToken,
    ),
    403,
    rejected,
  )
  const names = (await browser.send('GET', '/api/accounts'))
    .json<{ username: string }[]>()
    .map(({ username }) => username)
  expect(names).toEqual(['anton.test', 'zora.test'])

  // The same applies to a page from before the own password change.
  const { csrfToken: beforeChange } = await browser.session()
  expect(
    (
      await browser.send('PUT', '/api/account/password', {
        currentPassword: second.password,
        newPassword: first.password,
      })
    ).statusCode,
  ).toBe(204)
  expectError(
    await browser.send('POST', '/api/auth/logout', undefined, beforeChange),
    403,
    rejected,
  )
  await browser.session()
  expect((await browser.send('POST', '/api/auth/logout')).statusCode).toBe(204)
})

it('requires a signed CSRF cookie and the header before parsing any unsafe request', async () => {
  const app = startApp()
  const anonymous = await app.inject('/api/auth/session')
  const cookie = anonymous.cookies.find(({ name }) => name === csrfCookie)
  expect(cookie?.httpOnly).toBe(true)
  expect(cookie?.sameSite?.toLowerCase()).toBe('strict')
  expect(cookie?.path).toBe('/api')
  expect(Boolean(cookie?.secure)).toBe(false)
  const browser = client(app)
  const session = await browser.session()
  expectError(
    await browser.send(
      'POST',
      '/api/auth/setup',
      { ...first, setupCode: testSetupCode },
      null,
    ),
    403,
    rejected,
  )
  expectError(
    await browser.send(
      'POST',
      '/api/auth/setup',
      { ...first, setupCode: testSetupCode },
      'falsch',
    ),
    403,
    rejected,
  )
  const tampered = {
    ...browser.cookies,
    [csrfCookie]: `${browser.cookies[csrfCookie]}a`,
  }
  expectError(
    await app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      payload: { ...first, setupCode: testSetupCode },
      cookies: tampered,
      headers: { 'x-csrf-token': session.csrfToken },
    }),
    403,
    rejected,
  )
  await setup(browser)
  expectError(
    await browser.send('POST', '/api/auth/logout', undefined, null),
    403,
    rejected,
  )
  expect((await browser.send('POST', '/api/auth/logout')).statusCode).toBe(204)
})

it('sets Secure on both cookies when Fastify receives HTTPS', async () => {
  const app = startApp()
  await app.ready()
  // Plain HTTP server whose sockets report TLS, as a TLS-terminating server would.
  const server = createServer((request, response) => {
    Object.defineProperty(request.socket, 'encrypted', { value: true })
    app.routing(request, response)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  onTestFinished(
    () => new Promise<void>((resolve) => server.close(() => resolve())),
  )
  const { port } = server.address() as AddressInfo
  const base = `http://127.0.0.1:${port}`

  const sessionResponse = await fetch(`${base}/api/auth/session`)
  const csrfSetCookie = sessionResponse.headers.getSetCookie()
  expect(csrfSetCookie).toHaveLength(1)
  expect(csrfSetCookie[0]).toMatch(/^postfuchs_csrf=/u)
  expect(csrfSetCookie[0]).toMatch(/; Secure(?:;|$)/u)
  expect(csrfSetCookie[0]).toMatch(/; SameSite=Strict(?:;|$)/u)
  const { csrfToken } = sessionResponseSchema.parse(
    await sessionResponse.json(),
  )

  const setupResponse = await fetch(`${base}/api/auth/setup`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-csrf-token': csrfToken,
      cookie: csrfSetCookie[0]!.split(';', 1)[0]!,
    },
    body: JSON.stringify({ ...first, setupCode: testSetupCode }),
  })
  expect(setupResponse.status).toBe(200)
  const sessionSetCookie = setupResponse.headers
    .getSetCookie()
    .filter((cookie) => cookie.startsWith('postfuchs_session='))
  expect(sessionSetCookie).toHaveLength(1)
  expect(sessionSetCookie[0]).toMatch(/; Secure(?:;|$)/u)
  expect(sessionSetCookie[0]).toMatch(/; HttpOnly(?:;|$)/u)
  expect(sessionSetCookie[0]).toMatch(/; SameSite=Strict(?:;|$)/u)
})

it('creates, lists and deactivates accounts, including the current account', async () => {
  const app = startApp()
  const owner = client(app)
  const own = await setup(owner)
  const ownUrl = `/api/accounts/${own.id}`
  expectError(await owner.send('DELETE', ownUrl, confirmation), 409, {
    code: 'last-account',
    message: 'Das letzte Konto kann nicht entfernt werden.',
  })
  expectError(
    await owner.send('DELETE', '/api/accounts/999', confirmation),
    404,
    {
      code: 'account-not-found',
      message: 'Das Konto wurde nicht gefunden.',
    },
  )

  const creation = await owner.send('POST', '/api/accounts', secondCreation)
  expect(creation.statusCode).toBe(201)
  expect(creation.json<unknown>()).toEqual({
    id: expect.any(Number),
    username: 'anton.test',
    displayName: 'Anton.Test',
  })
  const newAccount = accountSchema.parse(creation.json<unknown>())
  expectError(
    await owner.send('POST', '/api/accounts', {
      ...secondCreation,
      username: 'ANTON.TEST',
    }),
    409,
    { code: 'username-taken', message: 'Diesen Benutzernamen gibt es schon.' },
  )
  const listed = await owner.send('GET', '/api/accounts')
  expect(listed.headers['cache-control']).toBe('no-store')
  expect(listed.json<unknown>()).toEqual([
    {
      id: newAccount.id,
      username: 'anton.test',
      displayName: 'Anton.Test',
      createdAt: expect.stringMatching(
        /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/u,
      ),
    },
    {
      id: own.id,
      username: 'zora.test',
      displayName: 'Zora.Test',
      createdAt: expect.stringMatching(
        /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/u,
      ),
    },
  ])

  const other = client(app)
  await login(other, second)
  const removedUrl = `/api/accounts/${newAccount.id}`
  expect(
    (await owner.send('DELETE', removedUrl, confirmation)).statusCode,
  ).toBe(204)
  expectError(await other.send('GET', '/api/accounts'), 401, disconnected)
  // The login page of the now signed-out browser fetches a new token first.
  expect((await other.session()).account).toBeNull()
  expectError(
    await other.send('POST', '/api/auth/login', second),
    401,
    wrongCredentials,
  )
  expectError(await owner.send('DELETE', removedUrl, confirmation), 404, {
    code: 'account-not-found',
    message: 'Das Konto wurde nicht gefunden.',
  })

  const recreated = await owner.send('POST', '/api/accounts', secondCreation)
  expect(recreated.statusCode).toBe(201)
  expect(accountSchema.parse(recreated.json<unknown>()).id).not.toBe(
    newAccount.id,
  )
  const oldCookie = owner.cookies[sessionCookie]
  expect((await owner.send('DELETE', ownUrl, confirmation)).statusCode).toBe(
    204,
  )
  expect(owner.cookies[sessionCookie]).toBe(oldCookie)
  await expectRejectedCookie(app, oldCookie)
  expect(await owner.session()).toMatchObject({
    account: null,
    setupRequired: false,
  })
})

it('requires the acting account password for account creation and deactivation', async () => {
  const app = startApp()
  const owner = client(app)
  await setup(owner)
  expectError(await owner.send('POST', '/api/accounts', second), 400, {
    code: 'invalid-input',
    message: 'Bitte überprüfe deine Eingaben.',
  })
  expectError(
    await owner.send('POST', '/api/accounts', {
      ...second,
      currentPassword: second.password,
    }),
    400,
    { code: 'wrong-password', message: 'Das aktuelle Passwort ist falsch.' },
  )
  const created = await owner.send('POST', '/api/accounts', secondCreation)
  expect(created.statusCode).toBe(201)
  const { id } = accountSchema.parse(created.json<unknown>())
  expectError(await owner.send('DELETE', `/api/accounts/${id}`), 400, {
    code: 'invalid-input',
    message: 'Bitte überprüfe deine Eingaben.',
  })
  expectError(
    await owner.send('DELETE', `/api/accounts/${id}`, {
      currentPassword: second.password,
    }),
    400,
    { code: 'wrong-password', message: 'Das aktuelle Passwort ist falsch.' },
  )
  await login(client(app), second)
  expect((await owner.send('GET', '/api/accounts')).statusCode).toBe(200)
})

it('does not create an account when the acting session is revoked before the insert', async () => {
  const config = loadConfig(tempEnvironment())
  const app = startApp(config)
  const { db, sqlite } = openDatabase(config.dataDir)
  onTestFinished(() => {
    sqlite.close()
  })
  // Runs after the access check, like a password reset from another process
  // that ends every session while the new password is being hashed.
  app.addHook('preHandler', async (request) => {
    if (request.method === 'POST' && request.url === '/api/accounts')
      db.delete(sessions).run()
  })
  const owner = client(app)
  await setup(owner)
  expectError(
    await owner.send('POST', '/api/accounts', secondCreation),
    401,
    disconnected,
  )
  expect(
    db.select({ username: userAccounts.username }).from(userAccounts).all(),
  ).toEqual([{ username: 'zora.test' }])
})

it('extends the session to 30 days after the last session query (#227)', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  vi.setSystemTime(new Date('2026-11-21T12:00:00.000Z'))
  const app = startApp()
  const browser = client(app)
  await setup(browser)
  const initial = await browser.send('GET', '/api/auth/session')
  expect(
    initial.cookies.find(({ name }) => name === sessionCookie)?.expires,
  ).toEqual(new Date('2026-12-21T12:00:00.000Z'))

  vi.setSystemTime(new Date('2026-12-01T12:00:00.000Z'))
  const later = await browser.send('GET', '/api/auth/session')
  expect(
    sessionResponseSchema.parse(later.json<unknown>()).account?.username,
  ).toBe('zora.test')
  expect(
    later.cookies.find(({ name }) => name === sessionCookie)?.expires,
  ).toEqual(new Date('2026-12-31T12:00:00.000Z'))

  // Past the first deadline (2026-12-21), but within the renewed one.
  vi.setSystemTime(new Date('2026-12-25T12:00:00.000Z'))
  expect((await browser.send('GET', '/api/accounts')).statusCode).toBe(200)
  vi.setSystemTime(new Date('2027-01-25T12:00:00.000Z'))
  expectError(await browser.send('GET', '/api/accounts'), 401, disconnected)
})

it('does not renew the session with any other response (#227)', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  vi.setSystemTime(new Date('2026-11-21T12:00:00.000Z'))
  const app = startApp()
  const browser = client(app)
  await setup(browser)

  vi.setSystemTime(new Date('2026-12-01T12:00:00.000Z'))
  const read = await browser.send('GET', '/api/accounts')
  expect(read.statusCode).toBe(200)
  expect(read.headers['set-cookie']).toBeUndefined()
  const write = await browser.send('PUT', '/api/account/password', {
    currentPassword: 'synthetic-wrong-password',
    newPassword: second.password,
  })
  expect(write.statusCode).toBe(400)
  expect(write.headers['set-cookie']).toBeUndefined()

  // Only the session query from sign-up (2026-11-21) counts.
  vi.setSystemTime(new Date('2026-12-21T12:00:01.000Z'))
  expectError(await browser.send('GET', '/api/accounts'), 401, disconnected)
})

it('lets no other route send a session cookie, even if it saves the session (#227)', async () => {
  const app = startApp()
  // Stands for any path in the session plugin that reissues the cookie,
  // e.g. for a cookie of an older format.
  app.get('/api/test-saves-session', async (request) => {
    request.session.touch()
    await request.session.save()
    return { saved: true }
  })
  const browser = client(app)
  await setup(browser)
  const response = await browser.send('GET', '/api/test-saves-session')
  expect(response.json()).toEqual({ saved: true })
  expect(response.headers['set-cookie']).toBeUndefined()
})

it('does not create an account when the acting session was renewed elsewhere meanwhile', async () => {
  const app = startApp()
  const owner = client(app)
  // A second tab with the same cookie changes the password while the first
  // tab's request is between the access check and the insert.
  const otherTab = client(app)
  let changeDuringNextCreate = false
  app.addHook('preHandler', async (request) => {
    if (
      !changeDuringNextCreate ||
      request.method !== 'POST' ||
      request.url !== '/api/accounts'
    )
      return
    changeDuringNextCreate = false
    expect(
      (
        await otherTab.send('PUT', '/api/account/password', {
          currentPassword: first.password,
          newPassword: second.password,
        })
      ).statusCode,
    ).toBe(204)
  })
  await setup(owner)
  Object.assign(otherTab.cookies, owner.cookies)
  await otherTab.session()

  changeDuringNextCreate = true
  expectError(
    await owner.send('POST', '/api/accounts', secondCreation),
    401,
    disconnected,
  )
  expect((await otherTab.send('GET', '/api/accounts')).json<unknown>()).toEqual(
    [
      {
        id: expect.any(Number),
        username: 'zora.test',
        displayName: 'Zora.Test',
        createdAt: expect.any(String),
      },
    ],
  )
})

it('does not remove an account when the acting session is revoked before the update', async () => {
  const config = loadConfig(tempEnvironment())
  const app = startApp(config)
  const { db, sqlite } = openDatabase(config.dataDir)
  onTestFinished(() => {
    sqlite.close()
  })
  let revoke = false
  app.addHook('preHandler', async (request) => {
    if (revoke && request.method === 'DELETE') db.delete(sessions).run()
  })
  const owner = client(app)
  await setup(owner)
  const created = await owner.send('POST', '/api/accounts', secondCreation)
  expect(created.statusCode).toBe(201)
  const { id } = accountSchema.parse(created.json<unknown>())
  revoke = true
  expectError(
    await owner.send('DELETE', `/api/accounts/${id}`, confirmation),
    401,
    disconnected,
  )
  expect(
    db
      .select({ deletedAt: userAccounts.deletedAt })
      .from(userAccounts)
      .where(eq(userAccounts.id, id))
      .get(),
  ).toEqual({ deletedAt: null })
})

it('keeps the renewed cookie when a request that started before a password change ends after it', async () => {
  const app = startApp()
  let markHeld = () => {}
  let release = () => {}
  const held = new Promise<void>((resolve) => (markHeld = resolve))
  const gate = new Promise<void>((resolve) => (release = resolve))
  app.addHook('preHandler', async (request) => {
    if (request.headers['x-test-hold'] !== '1') return
    markHeld()
    await gate
  })
  const browser = client(app)
  await setup(browser)

  // Passes the access check with the current cookie, then waits.
  const inFlight = app.inject({
    method: 'GET',
    url: '/api/accounts',
    cookies: { [sessionCookie]: browser.cookies[sessionCookie] ?? '' },
    headers: { 'x-test-hold': '1' },
  })
  await held
  expect(
    (
      await browser.send('PUT', '/api/account/password', {
        currentPassword: first.password,
        newPassword: second.password,
      })
    ).statusCode,
  ).toBe(204)
  release()

  const late = await inFlight
  expect(late.statusCode).toBe(200)
  expect(late.cookies.filter(({ name }) => name === sessionCookie)).toEqual([])
  expect((await browser.send('GET', '/api/accounts')).statusCode).toBe(200)
})

it('answers a session query as signed out when the session changes before it is renewed (#227)', async () => {
  const app = startApp()
  let markHeld = () => {}
  let release = () => {}
  const held = new Promise<void>((resolve) => (markHeld = resolve))
  const gate = new Promise<void>((resolve) => (release = resolve))
  app.addHook('preHandler', async (request) => {
    if (request.headers['x-test-hold'] !== '1') return
    markHeld()
    await gate
  })
  const browser = client(app)
  await setup(browser)

  // Loads the session with the current cookie, then waits before renewing it.
  const inFlight = app.inject({
    method: 'GET',
    url: '/api/auth/session',
    cookies: { [sessionCookie]: browser.cookies[sessionCookie] ?? '' },
    headers: { 'x-test-hold': '1' },
  })
  await held
  expect(
    (
      await browser.send('PUT', '/api/account/password', {
        currentPassword: first.password,
        newPassword: second.password,
      })
    ).statusCode,
  ).toBe(204)
  release()

  const late = await inFlight
  expect(late.statusCode).toBe(200)
  expect(sessionResponseSchema.parse(late.json<unknown>()).account).toBeNull()
  expect(late.headers['x-postfuchs-session-generation']).toBeUndefined()
  expect(late.cookies.filter(({ name }) => name === sessionCookie)).toEqual([])
  expect((await browser.session()).account?.username).toBe('zora.test')
})

it('leaves the renewed session cookie alone when an outdated request arrives', async () => {
  const app = startApp()
  const browser = client(app)
  await setup(browser)
  const outdatedCookie = browser.cookies[sessionCookie] ?? ''
  expect(
    (
      await browser.send('PUT', '/api/account/password', {
        currentPassword: first.password,
        newPassword: second.password,
      })
    ).statusCode,
  ).toBe(204)
  await browser.session()
  // A request that was still in flight with the cookie from before the change.
  const outdated = await app.inject({
    method: 'GET',
    url: '/api/accounts',
    cookies: { [sessionCookie]: outdatedCookie },
  })
  expect(outdated.statusCode).toBe(401)
  expect(outdated.cookies.filter(({ name }) => name === sessionCookie)).toEqual(
    [],
  )
  expect((await browser.send('GET', '/api/accounts')).statusCode).toBe(200)
})

it('keeps a newer sign-in when the old sign-out response is delivered last', async () => {
  const app = startApp()
  let markHeld = () => {}
  let release = () => {}
  const held = new Promise<void>((resolve) => (markHeld = resolve))
  const gate = new Promise<void>((resolve) => (release = resolve))
  app.addHook('onSend', async (request) => {
    if (request.url !== '/api/auth/logout') return
    markHeld()
    await gate
  })
  const browser = client(app)
  await setup(browser)
  const { csrfToken } = await browser.session()
  const oldCookie = browser.cookies[sessionCookie]

  const late = browser.send('POST', '/api/auth/logout', undefined, csrfToken)
  try {
    await held
    await expectRejectedCookie(app, oldCookie)
    await login(browser)
  } finally {
    release()
  }

  const logout = await late
  expect(logout.statusCode).toBe(204)
  expect(logout.cookies.filter(({ name }) => name === sessionCookie)).toEqual(
    [],
  )
  expect((await browser.send('GET', '/api/accounts')).statusCode).toBe(200)
})

it('never issues a session cookie with a rejected sign-out (#209)', async () => {
  const app = startApp()
  const browser = client(app)
  await setup(browser)
  // A page from before the password change still holds the old token.
  const { csrfToken: beforeChange } = await browser.session()
  expect(
    (
      await browser.send('PUT', '/api/account/password', {
        currentPassword: first.password,
        newPassword: second.password,
      })
    ).statusCode,
  ).toBe(204)
  const renewedCookie = browser.cookies[sessionCookie]

  const logout = await browser.send(
    'POST',
    '/api/auth/logout',
    undefined,
    beforeChange,
  )
  expectError(logout, 403, rejected)
  // Delivered late, a cookie here could replace a newer sign-in's cookie.
  expect(logout.cookies.filter(({ name }) => name === sessionCookie)).toEqual(
    [],
  )
  expect(browser.cookies[sessionCookie]).toBe(renewedCookie)
  expect((await browser.send('GET', '/api/accounts')).statusCode).toBe(200)
})

it('refuses a request that names another account than the session cookie (#209)', async () => {
  const app = startApp()
  const browser = client(app)
  await setup(browser)
  expect(
    (await browser.send('POST', '/api/accounts', secondCreation)).statusCode,
  ).toBe(201)
  // Zora's page stays open while another tab signs out and in as Anton (id 2).
  expect((await browser.send('POST', '/api/auth/logout')).statusCode).toBe(204)
  await login(browser, second)

  // Late requests of Zora's page (id 1) go out with Anton's cookie.
  expectError(
    await browser.send('GET', '/api/accounts', undefined, undefined, 1),
    401,
    disconnected,
  )
  expectError(
    await browser.send(
      'POST',
      '/api/accounts',
      { username: 'Lina.Test', password: 'synthetic-account-password-3' },
      undefined,
      1,
    ),
    401,
    disconnected,
  )
  const foreignLogout = await browser.send(
    'POST',
    '/api/auth/logout',
    undefined,
    undefined,
    1,
  )
  expectError(foreignLogout, 401, disconnected)
  expect(
    foreignLogout.cookies.filter(({ name }) => name === sessionCookie),
  ).toEqual([])
  for (const malformed of ['2x', ' 2', '02', ''])
    expectError(
      await browser.send(
        'GET',
        '/api/accounts',
        undefined,
        undefined,
        malformed,
      ),
      401,
      disconnected,
    )

  // Anton's own page still works, with or without naming the account.
  const names = await browser.send(
    'GET',
    '/api/accounts',
    undefined,
    undefined,
    2,
  )
  expect(names.statusCode).toBe(200)
  expect(
    names.json<{ username: string }[]>().map(({ username }) => username),
  ).toEqual(['anton.test', 'zora.test'])
  // Reads the browser makes itself (previews, images, downloads) cannot.
  expect(
    (await browser.send('GET', '/api/accounts', undefined, undefined, null))
      .statusCode,
  ).toBe(200)
  expect((await browser.send('POST', '/api/auth/logout')).statusCode).toBe(204)
})

it('requires the account on every protected write, but not on sign-in or setup (#209)', async () => {
  const app = startApp()
  const browser = client(app)
  await setup(browser)
  const outdatedPage = {
    message: 'PostFuchs wurde aktualisiert. Bitte lade die Seite neu.',
    code: 'account-missing',
    messageCode: 'outdated-page',
  }
  expectError(
    await browser.send(
      'POST',
      '/api/accounts',
      secondCreation,
      undefined,
      null,
    ),
    403,
    outdatedPage,
  )
  const headerlessLogout = await browser.send(
    'POST',
    '/api/auth/logout',
    undefined,
    undefined,
    null,
  )
  expectError(headerlessLogout, 403, outdatedPage)
  expect(
    headerlessLogout.cookies.filter(({ name }) => name === sessionCookie),
  ).toEqual([])
  const names = (await browser.send('GET', '/api/accounts'))
    .json<{ username: string }[]>()
    .map(({ username }) => username)
  expect(names).toEqual(['zora.test'])
  expect((await browser.send('POST', '/api/auth/logout')).statusCode).toBe(204)
  // Signing in happens before a page belongs to any account.
  await login(browser)
  expect((await browser.send('GET', '/api/accounts')).statusCode).toBe(200)
})

it('changes the password and regenerates only the current session', async () => {
  const app = startApp()
  const browser = client(app)
  await setup(browser)
  const other = client(app)
  await login(other)

  const oldCookie = browser.cookies[sessionCookie]
  const change = {
    currentPassword: first.password,
    newPassword: second.password,
  }
  expectError(
    await browser.send('PUT', '/api/account/password', {
      ...change,
      currentPassword: second.password,
    }),
    400,
    { code: 'wrong-password', message: 'Das aktuelle Passwort ist falsch.' },
  )
  expect(
    (await browser.send('PUT', '/api/account/password', change)).statusCode,
  ).toBe(204)
  expect(browser.cookies[sessionCookie] !== oldCookie).toBe(true)
  expect((await browser.session()).account?.username).toBe('zora.test')
  await expectRejectedCookie(app, oldCookie)
  expectError(await other.send('GET', '/api/accounts'), 401, disconnected)
  expect((await other.session()).account).toBeNull()

  expectError(
    await other.send('POST', '/api/auth/login', first),
    401,
    wrongCredentials,
  )
  await login(other, { ...first, password: second.password })
})

it('limits login attempts by client IP with proxy trust disabled', async () => {
  const app = startApp()
  const visitor = client(app, '192.0.2.1')
  const { csrfToken } = await visitor.session()
  for (let i = 0; i < 10; i++) {
    expectError(
      await visitor.send('POST', '/api/auth/login', first),
      401,
      wrongCredentials,
    )
  }
  const headers = { 'x-csrf-token': csrfToken, 'x-forwarded-for': '192.0.2.2' }
  expectError(
    await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      remoteAddress: '192.0.2.1',
      headers,
      cookies: visitor.cookies,
      payload: first,
    }),
    429,
    {
      code: 'rate-limited',
      message:
        'Zu viele Versuche. Bitte warte einige Minuten und versuche es dann erneut.',
    },
  )
  const differentIp = client(app, '192.0.2.2')
  await differentIp.session()
  expectError(
    await differentIp.send('POST', '/api/auth/login', first),
    401,
    wrongCredentials,
  )
  // Another household member behind the same address is not locked out.
  expectError(
    await visitor.send('POST', '/api/auth/login', second),
    401,
    wrongCredentials,
  )
})

it('limits login attempts per client to 50 even with changing account names', async () => {
  const app = startApp()
  const visitor = client(app, '192.0.2.7')
  await visitor.session()
  for (let i = 0; i < 50; i++) {
    expectError(
      await visitor.send('POST', '/api/auth/login', {
        username: `name-${i}`,
        password: first.password,
      }),
      401,
      wrongCredentials,
    )
  }
  expectError(
    await visitor.send('POST', '/api/auth/login', {
      username: 'name-50',
      password: first.password,
    }),
    429,
    {
      code: 'rate-limited',
      message:
        'Zu viele Versuche. Bitte warte einige Minuten und versuche es dann erneut.',
    },
  )
}, 120_000)

it('counts IPv6 clients per /64 so rotating addresses does not bypass the login limit', async () => {
  const app = startApp()
  const visitor = client(app, '2001:db8:1:2::1')
  const { csrfToken } = await visitor.session()
  for (let i = 0; i < 10; i++) {
    expectError(
      await visitor.send('POST', '/api/auth/login', first),
      401,
      wrongCredentials,
    )
  }
  expectError(
    await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      remoteAddress: '2001:db8:1:2::ffff',
      headers: { 'x-csrf-token': csrfToken },
      cookies: visitor.cookies,
      payload: first,
    }),
    429,
    {
      code: 'rate-limited',
      message:
        'Zu viele Versuche. Bitte warte einige Minuten und versuche es dann erneut.',
    },
  )
  const otherNetwork = client(app, '2001:db8:1:3::1')
  await otherNetwork.session()
  expectError(
    await otherNetwork.send('POST', '/api/auth/login', first),
    401,
    wrongCredentials,
  )
})

const tooManyAttempts = {
  code: 'rate-limited',
  message:
    'Zu viele Versuche. Bitte warte einige Minuten und versuche es dann erneut.',
}

it('stores account passwords with the Argon2id production cost', async () => {
  const config = loadConfig(tempEnvironment())
  const app = startApp(config)
  await setup(client(app))
  const { db, sqlite } = openDatabase(config.dataDir)
  onTestFinished(() => {
    sqlite.close()
  })
  expect(db.select().from(userAccounts).get()?.passwordHash).toMatch(
    // 16-byte salt and 32-byte hash, unpadded Base64.
    /^\$argon2id\$v=19\$m=65536,t=3,p=4\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/u,
  )
})

it('does not count successful logins toward either login limit', async () => {
  const config = loadConfig(tempEnvironment())
  const app = startApp(config)
  await setup(client(app, '192.0.2.20'))
  // 61 password checks at the production cost took over 60 s on a busy CI
  // machine; the counting under test does not depend on the hash cost.
  await useCheapPasswordHash(config, first.password)
  const household = client(app, '192.0.2.21')
  // 51 successes exceed both the 10 per name and the 50 per client.
  for (let i = 0; i < 51; i++) {
    await household.session()
    expect(
      (await household.send('POST', '/api/auth/login', first)).statusCode,
    ).toBe(200)
  }
  await household.session()
  for (let i = 0; i < 10; i++) {
    expectError(
      await household.send('POST', '/api/auth/login', {
        ...first,
        password: second.password,
      }),
      401,
      wrongCredentials,
    )
  }
  expectError(
    await household.send('POST', '/api/auth/login', {
      ...first,
      password: second.password,
    }),
    429,
    tooManyAttempts,
  )
})

it('keeps counting failed attempts on other accounts across logins to an own account', async () => {
  const app = startApp()
  const owner = client(app, '192.0.2.30')
  await setup(owner)
  expect(
    (await owner.send('POST', '/api/accounts', secondCreation)).statusCode,
  ).toBe(201)
  const attacker = client(app, '192.0.2.31')
  const guess = { ...first, password: 'synthetic-wrong-password' }

  // Per account name: 9 failures, an own login, 1 more failure, then blocked.
  await attacker.session()
  for (let i = 0; i < 9; i++)
    expectError(
      await attacker.send('POST', '/api/auth/login', guess),
      401,
      wrongCredentials,
    )
  await login(attacker, second)
  expectError(
    await attacker.send('POST', '/api/auth/login', guess),
    401,
    wrongCredentials,
  )
  expectError(
    await attacker.send('POST', '/api/auth/login', guess),
    429,
    tooManyAttempts,
  )

  // Per client: 10 failures so far (the blocked attempt checked no password);
  // 40 more with rotating names and own logins in between reach 50, and the
  // next attempt is blocked.
  for (let i = 0; i < 40; i++) {
    if (i % 10 === 0) await login(attacker, second)
    expectError(
      await attacker.send('POST', '/api/auth/login', {
        username: `name-${i}`,
        password: 'synthetic-wrong-password',
      }),
      401,
      wrongCredentials,
    )
  }
  expectError(
    await attacker.send('POST', '/api/auth/login', {
      username: 'name-40',
      password: 'synthetic-wrong-password',
    }),
    429,
    tooManyAttempts,
  )
  // The own account is blocked too now: the client limit applies to every name.
  expectError(
    await attacker.send('POST', '/api/auth/login', second),
    429,
    tooManyAttempts,
  )
}, 60_000)

it('does not count attempts that are blocked before a password check toward the client limit', async () => {
  const app = startApp()
  await setup(client(app, '192.0.2.60'))
  const member = client(app, '192.0.2.61')
  const typo = { ...second, password: 'synthetic-wrong-password' }
  await member.session()
  for (let i = 0; i < 10; i++)
    expectError(
      await member.send('POST', '/api/auth/login', typo),
      401,
      wrongCredentials,
    )
  // 45 more clicks on the blocked name: none of them checks a password.
  for (let i = 0; i < 45; i++)
    expectError(
      await member.send('POST', '/api/auth/login', typo),
      429,
      tooManyAttempts,
    )
  // Another household member behind the same address still gets in.
  await login(client(app, '192.0.2.61'))
  // 40 more failures reach the 50 per client.
  for (let i = 0; i < 40; i++)
    expectError(
      await member.send('POST', '/api/auth/login', {
        username: `name-${i}`,
        password: 'synthetic-wrong-password',
      }),
      401,
      wrongCredentials,
    )
  expectError(
    await member.send('POST', '/api/auth/login', first),
    429,
    tooManyAttempts,
  )
}, 60_000)

it('does not count a correct password that only meets an ended session', async () => {
  const app = startApp()
  await setup(client(app, '192.0.2.70'))
  const visitor = client(app, '192.0.2.71')
  await visitor.session()
  // The encoded path reaches the login without a session object.
  for (let i = 0; i < 11; i++)
    expectError(await visitor.send('POST', '/%61pi/auth/login', first), 409, {
      code: 'session-expired',
      message: 'Die Sitzung ist abgelaufen. Bitte lade die Seite neu.',
    })
  const guess = { ...first, password: 'synthetic-wrong-password' }
  for (let i = 0; i < 10; i++)
    expectError(
      await visitor.send('POST', '/api/auth/login', guess),
      401,
      wrongCredentials,
    )
  expectError(
    await visitor.send('POST', '/api/auth/login', guess),
    429,
    tooManyAttempts,
  )
}, 30_000)

it('keeps counting malformed login attempts', async () => {
  const app = startApp()
  const visitor = client(app, '192.0.2.90')
  await visitor.session()
  for (let i = 0; i < 10; i++)
    expectError(
      await visitor.send('POST', '/api/auth/login', {
        username: first.username,
        password: 'too-short',
      }),
      400,
      { code: 'invalid-input', message: 'Bitte überprüfe deine Eingaben.' },
    )
  expectError(
    await visitor.send('POST', '/api/auth/login', first),
    429,
    tooManyAttempts,
  )
})

it('counts parallel login attempts before any of them is checked', async () => {
  const app = startApp()
  const visitor = client(app, '192.0.2.40')
  await visitor.session()
  const responses = await Promise.all(
    Array.from({ length: 15 }, () =>
      visitor.send('POST', '/api/auth/login', first),
    ),
  )
  const statusCodes = responses
    .map((response) => response.statusCode)
    .sort((a, b) => a - b)
  expect(statusCodes).toEqual([
    401, 401, 401, 401, 401, 401, 401, 401, 401, 401, 429, 429, 429, 429, 429,
  ])
}, 30_000)

it('does not let a blocked attempt keep a name locked after an overlapping login', async () => {
  const app = startApp()
  await setup(client(app, '192.0.2.80'))
  const visitor = client(app, '192.0.2.81')
  const guess = { ...first, password: 'synthetic-wrong-password' }
  await visitor.session()
  for (let i = 0; i < 9; i++)
    expectError(
      await visitor.send('POST', '/api/auth/login', guess),
      401,
      wrongCredentials,
    )
  // Two tabs send the correct password at once: the second meets the limit.
  const responses = await Promise.all([
    visitor.send('POST', '/api/auth/login', first),
    visitor.send('POST', '/api/auth/login', first),
  ])
  expect(
    responses.map((response) => response.statusCode).sort((a, b) => a - b),
  ).toEqual([200, 429])
  // 9 failures are counted, so one more is still checked.
  await visitor.session()
  expectError(
    await visitor.send('POST', '/api/auth/login', guess),
    401,
    wrongCredentials,
  )
  expectError(
    await visitor.send('POST', '/api/auth/login', guess),
    429,
    tooManyAttempts,
  )
}, 30_000)

// Without this margin, a login reserved at the end of one window and refunded
// in the next would cancel a failure counted there. The clock cannot move
// during a request here, so this test pins the margin itself.
it('does not refund a login in the last second of its window', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  vi.setSystemTime(new Date('2026-11-22T10:00:00.000Z'))
  const app = startApp()
  await setup(client(app, '192.0.2.50'))
  const visitor = client(app, '192.0.2.51')
  const guess = { ...first, password: 'synthetic-wrong-password' }
  await visitor.session()
  expectError(
    await visitor.send('POST', '/api/auth/login', guess),
    401,
    wrongCredentials,
  )

  // The window of 15 minutes ends at 10:15:00; half a second is left.
  vi.setSystemTime(new Date('2026-11-22T10:14:59.500Z'))
  await login(visitor)
  for (let i = 0; i < 8; i++)
    expectError(
      await visitor.send('POST', '/api/auth/login', guess),
      401,
      wrongCredentials,
    )
  const blocked = await visitor.send('POST', '/api/auth/login', guess)
  expectError(blocked, 429, tooManyAttempts)
  expect(blocked.headers['retry-after']).toBe('1')

  // A new window starts afresh.
  vi.setSystemTime(new Date('2026-11-22T10:15:00.000Z'))
  expectError(
    await visitor.send('POST', '/api/auth/login', guess),
    401,
    wrongCredentials,
  )
})

it('asks for a reload when a login arrives with the session of a just-removed account', async () => {
  const config = loadConfig(tempEnvironment())
  const app = startApp(config)
  const browser = client(app)
  // The token of a login page opened before, in the same browser.
  const { csrfToken: loginPageToken } = await browser.session()
  const account = await setup(browser)
  expect(
    (await browser.send('POST', '/api/accounts', secondCreation)).statusCode,
  ).toBe(201)
  // Simulates removal racing with the request: the session row still exists.
  const { db, sqlite } = openDatabase(config.dataDir)
  onTestFinished(() => {
    sqlite.close()
  })
  db.update(userAccounts)
    .set({ deletedAt: '2026-11-21T12:00:00.000Z' })
    .where(eq(userAccounts.id, account.id))
    .run()
  expectError(
    await browser.send('POST', '/api/auth/login', second, loginPageToken),
    409,
    {
      code: 'session-expired',
      message: 'Die Sitzung ist abgelaufen. Bitte lade die Seite neu.',
    },
  )
})

it('answers a login on an encoded API path without a server error and uncached', async () => {
  const app = startApp()
  const visitor = client(app)
  await visitor.session()
  const encodedSetup = await visitor.send('POST', '/%61pi/auth/setup', {
    ...first,
    setupCode: testSetupCode,
  })
  expectError(encodedSetup, 409, {
    code: 'session-expired',
    message: 'Die Sitzung ist abgelaufen. Bitte lade die Seite neu.',
  })
  expect(encodedSetup.headers['cache-control']).toBe('no-store')

  await setup(client(app))
  const encodedLogin = await visitor.send('POST', '/%61pi/auth/login', first)
  expectError(encodedLogin, 409, {
    code: 'session-expired',
    message: 'Die Sitzung ist abgelaufen. Bitte lade die Seite neu.',
  })
})

it('creates the session secret without leaving temporary files behind', () => {
  const config = loadConfig(tempEnvironment())
  startApp(config)
  expect(readdirSync(config.dataDir).sort()).toEqual([
    'ai-key-secret',
    // The key for the NAS password (#69).
    'backup-key-secret',
    'calendar-key-secret',
    'postfuchs.sqlite',
    'postfuchs.sqlite-shm',
    'postfuchs.sqlite-wal',
    'session-secret',
  ])
})

it('limits setup by client address', async () => {
  const app = startApp()
  const owner = client(app, '192.0.2.1')
  const secondSession = client(app, '192.0.2.2')
  await setup(owner)
  await secondSession.session()

  for (let i = 0; i < 10; i++) {
    expect(
      (await secondSession.send('POST', '/api/auth/setup', {})).statusCode,
    ).toBe(400)
  }
  expect(
    (await secondSession.send('POST', '/api/auth/setup', {})).statusCode,
  ).toBe(429)
  expect((await owner.send('POST', '/api/auth/setup', {})).statusCode).toBe(400)
})

it('shares the ten password checks across sign-in, account creation, deactivation and password changes', async () => {
  const app = startApp()
  const owner = client(app, '192.0.2.1')
  const { id } = await setup(owner)
  const currentPassword = second.password
  const create = () =>
    owner.send('POST', '/api/accounts', { ...second, currentPassword })
  const deactivate = () =>
    owner.send('DELETE', `/api/accounts/${id}`, { currentPassword })
  const change = () =>
    owner.send('PUT', '/api/account/password', {
      currentPassword,
      newPassword: second.password,
    })
  const signIn = () =>
    owner.send('POST', '/api/auth/login', {
      ...first,
      password: currentPassword,
    })
  for (let i = 0; i < 8; i++) expect((await create()).statusCode).toBe(400)
  expect((await deactivate()).statusCode).toBe(400)
  expect((await signIn()).statusCode).toBe(401)
  for (const tryPassword of [change, create, deactivate, signIn])
    expectError(await tryPassword(), 429, tooManyAttempts)
}, 30_000)

it('keeps the confirmation limit across devices for the same signed-in account', async () => {
  const app = startApp()
  const owner = client(app, '192.0.2.1')
  const secondSession = client(app, '192.0.2.2')
  await setup(owner)
  await login(secondSession)
  expect(
    (await owner.send('POST', '/api/accounts', secondCreation)).statusCode,
  ).toBe(201)
  const otherAccount = client(app, '192.0.2.1')
  await login(otherAccount, second)

  for (let i = 0; i < 10; i++) {
    expect(
      (await owner.send('PUT', '/api/account/password', {})).statusCode,
    ).toBe(400)
  }
  expectError(
    await secondSession.send('POST', '/api/accounts', secondCreation),
    429,
    tooManyAttempts,
  )
  expect(
    (await otherAccount.send('PUT', '/api/account/password', {})).statusCode,
  ).toBe(400)
  await login(client(app, '192.0.2.2'))
})

it('rejects oversized or malformed credentials with a German message that omits the input', async () => {
  const app = startApp()
  const visitor = client(app)
  await visitor.session()
  for (const input of [
    { ...first, username: 'Ungültig!' },
    { ...first, password: 'x'.repeat(257) },
  ]) {
    expectError(
      await visitor.send('POST', '/api/auth/setup', {
        ...input,
        setupCode: testSetupCode,
      }),
      400,
      {
        code: 'invalid-input',
        message: 'Bitte überprüfe deine Eingaben.',
      },
    )
  }
})

it('keeps plaintext credentials and raw session identifiers out of SQLite and trace logs', async () => {
  const config: Config = { ...loadConfig(tempEnvironment()), logLevel: 'trace' }
  const logs: string[] = []
  const logStream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      logs.push(chunk.toString())
      callback()
    },
  })
  const app = startApp(config, { logStream })
  app.post('/api/test-log', async () => {
    throw new Error('Synthetischer Fehler')
  })

  const browser = client(app)
  await setup(browser)
  await login(browser)
  expect(
    (
      await browser.send('PUT', '/api/account/password', {
        currentPassword: first.password,
        newPassword: second.password,
      })
    ).statusCode,
  ).toBe(204)
  const { csrfToken } = await browser.session()
  expect((await browser.send('POST', '/api/test-log', first)).statusCode).toBe(
    500,
  )
  expect(
    logs.join('').includes('Die Anfrage konnte nicht verarbeitet werden.'),
  ).toBe(true)

  const cookie = browser.cookies[sessionCookie] ?? ''
  const { value } = app.unsignCookie(cookie)
  expect(Boolean(value?.startsWith('@fastify/session:v1.'))).toBe(true)
  const ids = JSON.parse(
    Buffer.from(value?.split('.')[1] ?? '', 'base64url').toString(),
  ) as string[]
  const { db, sqlite } = openDatabase(config.dataDir)
  onTestFinished(() => {
    sqlite.close()
  })
  const passwordHash = db.select().from(userAccounts).get()?.passwordHash ?? ''
  expect(passwordHash.startsWith('$argon2id$')).toBe(true)
  expect(logs.join('').includes(passwordHash)).toBe(false)
  const rows = db.select().from(sessions).all()
  expect(rows).toHaveLength(1)
  expect(rows[0]?.id.length).toBe(64)

  const database = join(config.dataDir, 'postfuchs.sqlite')
  for (const data of [
    readFileSync(database),
    readFileSync(`${database}-wal`),
    JSON.stringify(rows),
    logs.join(''),
  ]) {
    for (const secret of [
      first.password,
      second.password,
      testSetupCode,
      cookie,
      csrfToken,
      browser.cookies[csrfCookie] ?? '',
      ...ids,
    ]) {
      expect(secret.length > 0 && !data.includes(secret)).toBe(true)
    }
  }
})

it('resets a password through a separate database connection and ends every session', async () => {
  const config = loadConfig(tempEnvironment())
  const app = startApp(config)
  const browser = client(app)
  await setup(browser)
  const other = client(app)
  await login(other)
  const password = await resetPassword(config, 'ZORA.TEST')
  expect(password.length).toBe(16)
  expectError(await browser.send('GET', '/api/accounts'), 401, disconnected)
  expectError(await other.send('GET', '/api/accounts'), 401, disconnected)
  expect((await browser.session()).account).toBeNull()
  expectError(
    await browser.send('POST', '/api/auth/login', first),
    401,
    wrongCredentials,
  )
  await login(browser, { ...first, password })
  await expect(resetPassword(config, 'keinkonto')).rejects.toThrow(
    'Es wurde kein aktives Konto mit diesem Benutzernamen gefunden.',
  )
})

it('renews the reset name budget and always enforces the client limit before parsing', async () => {
  const config = loadConfig(tempEnvironment())
  const app = startApp(config)
  const owner = client(app, '192.0.2.23')
  await setup(owner)
  expect(
    (await owner.send('POST', '/api/accounts', secondCreation)).statusCode,
  ).toBe(201)
  const browser = client(app, '192.0.2.24')
  await browser.session()
  for (let i = 0; i < 10; i++)
    expect(
      (
        await browser.send('POST', '/api/auth/login', {
          ...first,
          password: second.password,
        })
      ).statusCode,
    ).toBe(401)
  for (let i = 0; i < 10; i++)
    expect(
      (
        await browser.send('POST', '/api/auth/login', {
          ...second,
          password: first.password,
        })
      ).statusCode,
    ).toBe(401)
  expectError(
    await browser.send('POST', '/api/auth/login', first),
    429,
    tooManyAttempts,
  )

  const password = await resetPassword(config, first.username)
  expectError(
    await browser.send('POST', '/api/auth/login', second),
    429,
    tooManyAttempts,
  )
  await login(browser, { ...first, password })
  for (let i = 0; i < 30; i++)
    expect(
      (
        await browser.send('POST', '/api/auth/login', {
          username: `account-${i}`,
          password: second.password,
        })
      ).statusCode,
    ).toBe(401)
  expectError(
    await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      remoteAddress: '192.0.2.24',
      cookies: browser.cookies,
      headers: {
        'x-csrf-token': (await browser.session()).csrfToken,
        'content-type': 'application/json',
      },
      payload: '{',
    }),
    429,
    tooManyAttempts,
  )
  expectError(
    await browser.send('POST', '/api/auth/login', { ...first, password }),
    429,
    tooManyAttempts,
  )
}, 60_000)

it('caps recovery at ten failures per client and returns to normal login 15 minutes after reset', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  vi.setSystemTime(new Date('2026-11-22T10:00:00.000Z'))
  const config = loadConfig(tempEnvironment())
  const app = startApp(config)
  const browser = client(app, '192.0.2.25')
  await setup(browser)

  const password = await resetPassword(config, first.username)
  const credentials = { ...first, password }
  // Start using the recovery budget one minute after its overall window begins.
  vi.setSystemTime(new Date('2026-11-22T10:01:00.000Z'))
  await browser.session()
  for (let i = 0; i < 10; i++) {
    expectError(
      await browser.send('POST', '/api/auth/login', {
        ...first,
        password: 'synthetic-wrong-password-after-reset',
      }),
      401,
      wrongCredentials,
    )
  }
  expectError(
    await browser.send('POST', '/api/auth/login', credentials),
    429,
    tooManyAttempts,
  )

  vi.setSystemTime(new Date('2026-11-22T10:14:59.999Z'))
  expectError(
    await browser.send('POST', '/api/auth/login', credentials),
    429,
    tooManyAttempts,
  )

  // The recovery counter still has time left, but it no longer applies.
  vi.setSystemTime(new Date('2026-11-22T10:15:00.000Z'))
  await login(browser, credentials)
}, 30_000)

it('marks only its own CSRF rejection for a retry, with the same body for a missing and a wrong header (#58)', async () => {
  const app = startApp()
  // Stands for a route that refuses an action for another reason.
  app.post('/api/test-forbidden', { config: { public: true } }, () => {
    throw Object.assign(new Error('Synthetic refusal.'), { statusCode: 403 })
  })
  const browser = client(app)
  await setup(browser)

  // Within one sign-in, every session reload hands out a new token, so the
  // web client cannot tell a CSRF rejection by comparing tokens.
  const { csrfToken: earlier } = await browser.session()
  const { csrfToken: later } = await browser.session()
  expect(later).not.toBe(earlier)

  for (const token of [null, 'falsch'])
    expect(
      (await browser.send('POST', '/api/auth/logout', undefined, token)).json(),
    ).toEqual({
      message:
        'Die Anfrage wurde aus Sicherheitsgründen abgelehnt. Bitte lade die Seite neu.',
      code: 'csrf-invalid',
      messageCode: 'csrf-invalid',
    })

  expectError(await browser.send('POST', '/api/test-forbidden'), 403, {
    code: 'request-failed',
    message: 'Die Anfrage konnte nicht verarbeitet werden.',
  })
})
