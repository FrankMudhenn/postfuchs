import { join } from 'node:path'
import Database from 'better-sqlite3'
import type { FastifyInstance } from 'fastify'
import { expect, it, onTestFinished } from 'vitest'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { apiClient } from './api-client.js'
import { testSetupCode, tempEnvironment } from './fixtures.js'

// The interface language of an account (#133): each account reads and
// changes only its own, and only a short language code is stored.
const owner = {
  username: 'frieda.f',
  password: 'synthetic-language-password-1',
}
const other = {
  username: 'otto.o',
  password: 'synthetic-language-password-2',
}

function startApp() {
  const config = loadConfig(tempEnvironment())
  const app = buildApp(config, { enabled: false })
  onTestFinished(() => app.close())
  return { app, config }
}

async function setUp(app: FastifyInstance) {
  const client = apiClient(app)
  await client.session()
  const response = await client.send('POST', '/api/auth/setup', {
    ...owner,
    setupCode: testSetupCode,
  })
  expect(response.statusCode).toBe(200)
  await client.session()
  return client
}

function storedLanguages(config: { dataDir: string }) {
  const sqlite = new Database(join(config.dataDir, 'postfuchs.sqlite'), {
    readonly: true,
  })
  try {
    return sqlite
      .prepare('SELECT username, language FROM user_account ORDER BY id')
      .all()
  } finally {
    sqlite.close()
  }
}

it('starts without a choice, then stores and returns the chosen language', async () => {
  const { app, config } = startApp()
  const client = await setUp(app)

  const initial = await client.send('GET', '/api/account/language')
  expect(initial.statusCode).toBe(200)
  expect(initial.json<unknown>()).toEqual({ language: null })

  const changed = await client.send('PUT', '/api/account/language', {
    language: 'en',
  })
  expect(changed.statusCode).toBe(200)
  expect(changed.json<unknown>()).toEqual({ language: 'en' })
  expect(
    (await client.send('GET', '/api/account/language')).json<unknown>(),
  ).toEqual({ language: 'en' })
  expect(storedLanguages(config)).toEqual([
    { username: 'frieda.f', language: 'en' },
  ])

  const cleared = await client.send('PUT', '/api/account/language', {
    language: null,
  })
  expect(cleared.json<unknown>()).toEqual({ language: null })
  expect(storedLanguages(config)).toEqual([
    { username: 'frieda.f', language: null },
  ])
})

it('leaves the session alone: no cookie, same account, still signed in', async () => {
  const { app } = startApp()
  const client = await setUp(app)
  const before = await client.session()

  const changed = await client.send('PUT', '/api/account/language', {
    language: 'en',
  })
  expect(changed.statusCode).toBe(200)
  expect(changed.headers['set-cookie']).toBeUndefined()
  const read = await client.send('GET', '/api/account/language')
  expect(read.headers['set-cookie']).toBeUndefined()

  const after = await client.session()
  expect(after.account).toEqual({
    id: 1,
    username: 'frieda.f',
    displayName: 'frieda.f',
  })
  expect(after.account).toEqual(before.account)
})

it.each([
  ['upper case', { language: 'EN' }],
  ['a region', { language: 'en-GB' }],
  ['a word', { language: 'english' }],
  ['one letter', { language: 'e' }],
  ['four letters', { language: 'engl' }],
  ['empty', { language: '' }],
  ['markup', { language: '<b>' }],
  ['a path', { language: '../de' }],
  ['a number', { language: 42 }],
  ['no field', {}],
  ['another account', { language: 'en', id: 2 }],
])(
  'refuses a language with %s and keeps the stored one',
  async (_label, body) => {
    const { app, config } = startApp()
    const client = await setUp(app)
    await client.send('PUT', '/api/account/language', { language: 'de' })

    const response = await client.send('PUT', '/api/account/language', body)
    expect(response.statusCode).toBe(400)
    expect(response.json<unknown>()).toEqual({
      code: 'invalid-input',
      message: 'Bitte überprüfe deine Eingaben.',
    })
    expect(storedLanguages(config)).toEqual([
      { username: 'frieda.f', language: 'de' },
    ])
  },
)

it('changes only the language of the signed-in account', async () => {
  const { app, config } = startApp()
  const first = await setUp(app)
  expect(
    (
      await first.send('POST', '/api/accounts', {
        currentPassword: owner.password,
        ...other,
      })
    ).statusCode,
  ).toBe(201)
  const second = apiClient(app)
  await second.session()
  expect((await second.send('POST', '/api/auth/login', other)).statusCode).toBe(
    200,
  )
  await second.session()

  await first.send('PUT', '/api/account/language', { language: 'en' })
  expect(
    (await second.send('GET', '/api/account/language')).json<unknown>(),
  ).toEqual({ language: null })

  await second.send('PUT', '/api/account/language', { language: 'de' })
  expect(
    (await first.send('GET', '/api/account/language')).json<unknown>(),
  ).toEqual({ language: 'en' })
  expect(storedLanguages(config)).toEqual([
    { username: 'frieda.f', language: 'en' },
    { username: 'otto.o', language: 'de' },
  ])
})

it('requires a session, and a CSRF token to change the language', async () => {
  const { app, config } = startApp()
  const client = await setUp(app)

  const visitor = apiClient(app)
  await visitor.session()
  expect((await visitor.send('GET', '/api/account/language')).statusCode).toBe(
    401,
  )
  expect(
    (await visitor.send('PUT', '/api/account/language', { language: 'en' }))
      .statusCode,
  ).toBe(401)

  const withoutToken = await client.send(
    'PUT',
    '/api/account/language',
    { language: 'en' },
    null,
  )
  expect(withoutToken.statusCode).toBe(403)
  expect(storedLanguages(config)).toEqual([
    { username: 'frieda.f', language: null },
  ])
})

it('does not store a language for a session that ends after the access check', async () => {
  const { app, config } = startApp()
  const sqlite = new Database(join(config.dataDir, 'postfuchs.sqlite'))
  onTestFinished(() => {
    sqlite.close()
  })
  // Like a password reset from another process that ends every session while
  // the request is under way.
  app.addHook('preHandler', async (request) => {
    if (request.method === 'PUT' && request.url === '/api/account/language')
      sqlite.prepare('DELETE FROM session').run()
  })
  const client = await setUp(app)

  const response = await client.send('PUT', '/api/account/language', {
    language: 'en',
  })
  expect(response.statusCode).toBe(401)
  expect(response.json<unknown>()).toEqual({
    code: 'sign-in-required',
    message: 'Bitte melde dich an.',
  })
  expect(
    sqlite.prepare('SELECT language FROM user_account').pluck().all(),
  ).toEqual([null])
})

const tooManyAttempts = {
  code: 'rate-limited',
  message:
    'Zu viele Versuche. Bitte warte einige Minuten und versuche es dann erneut.',
}
const wrongCredentials = {
  code: 'invalid-credentials',
  message: 'Benutzername oder Passwort ist falsch.',
}

// Reading and changing the language neither counts as a password attempt nor
// gives attempts back: the limits of the sign-in stay exactly as they are.
async function useLanguageRoutes(client: ReturnType<typeof apiClient>) {
  for (let i = 0; i < 10; i++) {
    expect((await client.send('GET', '/api/account/language')).statusCode).toBe(
      200,
    )
    expect(
      (
        await client.send('PUT', '/api/account/language', {
          language: i % 2 === 0 ? 'en' : 'de',
        })
      ).statusCode,
    ).toBe(200)
  }
}

it('keeps the limit of 10 attempts per name, with language requests in between', async () => {
  const { app } = startApp()
  const signedIn = await setUp(app)
  const visitor = apiClient(app)
  await visitor.session()
  const attempt = () =>
    visitor.send('POST', '/api/auth/login', {
      username: owner.username,
      password: 'synthetic-wrong-password',
    })

  for (let i = 0; i < 5; i++) {
    const response = await attempt()
    expect(response.statusCode).toBe(401)
    expect(response.json<unknown>()).toEqual(wrongCredentials)
  }
  await useLanguageRoutes(signedIn)
  for (let i = 0; i < 5; i++) {
    const response = await attempt()
    expect(response.statusCode).toBe(401)
    expect(response.json<unknown>()).toEqual(wrongCredentials)
  }
  const blocked = await attempt()
  expect(blocked.statusCode).toBe(429)
  expect(blocked.json<unknown>()).toEqual(tooManyAttempts)
})

it('keeps the limit of 50 attempts per client, with language requests in between', async () => {
  const { app } = startApp()
  const signedIn = await setUp(app)
  const visitor = apiClient(app)
  await visitor.session()
  const attempt = (i: number) =>
    visitor.send('POST', '/api/auth/login', {
      username: `name-${i}`,
      password: 'synthetic-wrong-password',
    })

  for (let i = 0; i < 45; i++) expect((await attempt(i)).statusCode).toBe(401)
  await useLanguageRoutes(signedIn)
  for (let i = 45; i < 50; i++) expect((await attempt(i)).statusCode).toBe(401)
  const blocked = await attempt(50)
  expect(blocked.statusCode).toBe(429)
  expect(blocked.json<unknown>()).toEqual(tooManyAttempts)
})
