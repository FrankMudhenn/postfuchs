import { Writable } from 'node:stream'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import type { FastifyInstance } from 'fastify'
import { expect, it, onTestFinished } from 'vitest'
import { buildApp } from '../src/app.js'
import { loadConfig, type Config } from '../src/config.js'
import { apiClient } from './api-client.js'
import { testSetupCode, tempEnvironment } from './fixtures.js'

// Display names of #92: shown text only, never a way to sign in.
const owner = {
  username: 'frieda.f',
  password: 'synthetic-display-password-1',
  // A valid username in itself, so a login attempt with it reaches the
  // password check instead of failing on the input format.
  displayName: 'Fuchsbau',
}
const other = {
  username: 'otto.o',
  password: 'synthetic-display-password-2',
}
const wrongCredentials = {
  code: 'invalid-credentials',
  message: 'Benutzername oder Passwort ist falsch.',
}
const invalidInput = {
  code: 'invalid-input',
  message: 'Bitte überprüfe deine Eingaben.',
}

function startApp(config: Config = loadConfig(tempEnvironment())) {
  const logs: string[] = []
  const app = buildApp(
    config,
    { enabled: false },
    {
      logStream: new Writable({
        write(chunk, _encoding, done) {
          logs.push(String(chunk))
          done()
        },
      }),
    },
  )
  onTestFinished(() => app.close())
  return { app, config, logs }
}

async function setUp(app: FastifyInstance, body: object = owner) {
  const client = apiClient(app)
  await client.session()
  const response = await client.send('POST', '/api/auth/setup', {
    ...body,
    setupCode: testSetupCode,
  })
  expect(response.statusCode).toBe(200)
  await client.session()
  return { client, account: response.json<unknown>() }
}

async function attemptLogin(app: FastifyInstance, body: object) {
  const client = apiClient(app)
  await client.session()
  return client.send('POST', '/api/auth/login', body)
}

it('takes the display name at setup and returns it beside the unchanged username', async () => {
  const { app } = startApp()
  const { client, account } = await setUp(app, {
    ...owner,
    username: '  Frieda.F  ',
    displayName: '  Frieda Fuchs  ',
  })
  expect(account).toEqual({
    id: 1,
    username: 'frieda.f',
    displayName: 'Frieda Fuchs',
  })
  expect((await client.session()).account).toEqual({
    id: 1,
    username: 'frieda.f',
    displayName: 'Frieda Fuchs',
  })
})

it('never signs in with the display name, in any spelling', async () => {
  const { app } = startApp()
  await setUp(app)

  for (const username of ['Fuchsbau', 'fuchsbau', 'FUCHSBAU', '  Fuchsbau  ']) {
    const response = await attemptLogin(app, {
      username,
      password: owner.password,
    })
    expect(response.statusCode).toBe(401)
    expect(response.json<unknown>()).toEqual(wrongCredentials)
  }
  // A display name with a space is no valid username at all.
  const spaced = await attemptLogin(app, {
    username: 'Frieda Fuchs',
    password: owner.password,
  })
  expect(spaced.statusCode).toBe(400)
  // Nor does a display name sent along change anything about the login.
  const extra = await attemptLogin(app, {
    username: 'Fuchsbau',
    password: owner.password,
    displayName: 'Fuchsbau',
  })
  expect(extra.statusCode).toBe(400)

  const response = await attemptLogin(app, {
    username: 'frieda.f',
    password: owner.password,
  })
  expect(response.statusCode).toBe(200)
  expect(response.json<unknown>()).toEqual({
    id: 1,
    username: 'frieda.f',
    displayName: 'Fuchsbau',
  })
})

it('does not find an account by a display name that equals another username', async () => {
  const { app } = startApp()
  const { client } = await setUp(app)
  // Otto's display name is Frieda's username: still only Frieda's own
  // username and password sign Frieda in, and Otto's password signs in nobody
  // under that name.
  const created = await client.send('POST', '/api/accounts', {
    currentPassword: owner.password,
    ...other,
    displayName: 'frieda.f',
  })
  expect(created.statusCode).toBe(201)
  expect(created.json<unknown>()).toEqual({
    id: 2,
    username: 'otto.o',
    displayName: 'frieda.f',
  })

  const response = await attemptLogin(app, {
    username: 'frieda.f',
    password: other.password,
  })
  expect(response.statusCode).toBe(401)
  expect(response.json<unknown>()).toEqual(wrongCredentials)
})

it('shows the username as typed when no display name is given', async () => {
  const { app } = startApp()
  const { client } = await setUp(app, {
    username: 'Frieda.F',
    password: owner.password,
  })
  const created = await client.send('POST', '/api/accounts', {
    currentPassword: owner.password,
    username: 'Otto.O',
    password: other.password,
  })
  expect(created.json<unknown>()).toEqual({
    id: 2,
    username: 'otto.o',
    displayName: 'Otto.O',
  })
  expect(
    (await client.send('GET', '/api/accounts')).json<
      { username: string; displayName: string }[]
    >(),
  ).toMatchObject([
    { username: 'frieda.f', displayName: 'Frieda.F' },
    { username: 'otto.o', displayName: 'Otto.O' },
  ])
})

it.each([
  ['empty', ''],
  ['only spaces', '    '],
  ['only a no-break space', ' '],
  ['61 characters', 'x'.repeat(61)],
  ['a bell character', 'Frieda\u0007'],
  ['a line break', 'Frieda\nFuchs'],
  ['an escape sequence', '\u001b[31mFrieda'],
  ['a right-to-left override', 'Frieda‮Fuchs'],
  ['a zero-width space', 'Frieda​Fuchs'],
  ['a line separator', 'Frieda Fuchs'],
  ['only a Hangul filler', '\u3164'],
  ['only blank Braille cells', '\u2800\u2800'],
  ['only combining accents', '\u0301\u0301'],
  ['three stacked combining marks', 'Fux\u0301\u0302\u0303'],
  ['only punctuation', '...'],
  ['a number', 42],
  ['null', null],
])(
  'refuses a display name with %s, at setup, for new accounts and on change',
  async (_label, displayName) => {
    const { app, config } = startApp()
    const visitor = apiClient(app)
    await visitor.session()
    const setup = await visitor.send('POST', '/api/auth/setup', {
      ...owner,
      setupCode: testSetupCode,
      displayName,
    })
    expect(setup.statusCode).toBe(400)
    expect(setup.json<unknown>()).toEqual(invalidInput)

    const { client } = await setUp(app)
    const created = await client.send('POST', '/api/accounts', {
      currentPassword: owner.password,
      ...other,
      displayName,
    })
    expect(created.statusCode).toBe(400)
    expect(created.json<unknown>()).toEqual(invalidInput)
    const changed = await client.send('PUT', '/api/account/display-name', {
      displayName,
    })
    expect(changed.statusCode).toBe(400)
    expect(changed.json<unknown>()).toEqual(invalidInput)

    const sqlite = new Database(join(config.dataDir, 'postfuchs.sqlite'))
    onTestFinished(() => {
      sqlite.close()
    })
    expect(
      sqlite.prepare('SELECT username, display_name FROM user_account').all(),
    ).toEqual([{ username: 'frieda.f', display_name: 'Fuchsbau' }])
  },
)

it('accepts 60 characters, umlauts and an apostrophe', async () => {
  const { app } = startApp()
  const { client } = await setUp(app)
  for (const displayName of [
    'x'.repeat(60),
    'Jürgen-Ömer Weiß',
    "Ana O'Brien",
    'Nguyễn Thị Mai',
    'R2-D2',
    // Decomposed "é" is stored in its composed form.
    'René',
  ]) {
    const response = await client.send('PUT', '/api/account/display-name', {
      displayName,
    })
    expect(response.statusCode).toBe(200)
  }
  expect((await client.session()).account?.displayName).toBe('René')
})

it('changes only the own display name and keeps username, password and sessions', async () => {
  const { app } = startApp()
  const { client } = await setUp(app)
  expect(
    (
      await client.send('POST', '/api/accounts', {
        ...other,
        currentPassword: owner.password,
      })
    ).statusCode,
  ).toBe(201)
  const second = apiClient(app)
  await second.signUp(other.username, other.password)
  const { csrfToken } = await client.session()

  const response = await client.send('PUT', '/api/account/display-name', {
    displayName: '  Frieda Fuchs  ',
  })
  expect(response.statusCode).toBe(200)
  expect(response.json<unknown>()).toEqual({
    id: 1,
    username: 'frieda.f',
    displayName: 'Frieda Fuchs',
  })
  // The token from before still works: a name change starts no new sign-in.
  expect(
    (
      await client.send(
        'PUT',
        '/api/account/display-name',
        { displayName: 'Frieda F.' },
        csrfToken,
      )
    ).statusCode,
  ).toBe(200)
  expect((await second.session()).account?.displayName).toBe('otto.o')

  expect(
    (await second.send('GET', '/api/accounts')).json<unknown>(),
  ).toMatchObject([
    { id: 1, username: 'frieda.f', displayName: 'Frieda F.' },
    { id: 2, username: 'otto.o', displayName: 'otto.o' },
  ])
  // A request for another account's id has no such route; the body names no
  // account, so Otto can only rename himself.
  expect(
    (
      await second.send('PUT', '/api/account/display-name', {
        displayName: 'Otto',
        id: 1,
      })
    ).statusCode,
  ).toBe(400)
  expect(
    (
      await second.send('PUT', '/api/account/display-name', {
        displayName: 'Otto',
      })
    ).json<unknown>(),
  ).toEqual({ id: 2, username: 'otto.o', displayName: 'Otto' })

  const login = await attemptLogin(app, {
    username: 'frieda.f',
    password: owner.password,
  })
  expect(login.statusCode).toBe(200)
  expect(login.json<unknown>()).toEqual({
    id: 1,
    username: 'frieda.f',
    displayName: 'Frieda F.',
  })
})

it('requires a session and a CSRF token to change a display name', async () => {
  const { app } = startApp()
  const { client } = await setUp(app)

  const visitor = apiClient(app)
  await visitor.session()
  const anonymous = await visitor.send('PUT', '/api/account/display-name', {
    displayName: 'Eindringling',
  })
  expect(anonymous.statusCode).toBe(401)

  const withoutToken = await client.send(
    'PUT',
    '/api/account/display-name',
    { displayName: 'Eindringling' },
    null,
  )
  expect(withoutToken.statusCode).toBe(403)
  expect((await client.session()).account?.displayName).toBe('Fuchsbau')
})

it('does not rename an account whose session ends after the access check', async () => {
  const { app, config } = startApp()
  const sqlite = new Database(join(config.dataDir, 'postfuchs.sqlite'))
  onTestFinished(() => {
    sqlite.close()
  })
  // Runs after the access check, like a password reset from another process
  // that ends every session while the request is under way.
  app.addHook('preHandler', async (request) => {
    if (request.method === 'PUT' && request.url === '/api/account/display-name')
      sqlite.prepare('DELETE FROM session').run()
  })
  const { client } = await setUp(app)

  const response = await client.send('PUT', '/api/account/display-name', {
    displayName: 'Nach dem Abmelden',
  })
  expect(response.statusCode).toBe(401)
  expect(response.json<unknown>()).toEqual({
    code: 'sign-in-required',
    message: 'Bitte melde dich an.',
  })
  expect(
    sqlite.prepare('SELECT display_name FROM user_account').pluck().all(),
  ).toEqual(['Fuchsbau'])
})

it('keeps the display name out of the trace logs, also when a request fails', async () => {
  const { app, logs } = startApp(
    loadConfig({ ...tempEnvironment(), LOG_LEVEL: 'trace' }),
  )
  app.post('/api/test-log', async () => {
    throw new Error('Synthetischer Fehler')
  })
  const { client } = await setUp(app, {
    ...owner,
    displayName: 'Geheimname Alpha',
  })
  await client.send('POST', '/api/accounts', {
    currentPassword: owner.password,
    ...other,
    displayName: 'Geheimname Beta',
  })
  await client.send('PUT', '/api/account/display-name', {
    displayName: 'Geheimname Gamma',
  })
  await client.send('PUT', '/api/account/display-name', {
    displayName: 'Geheimname Delta\u0007',
  })
  await client.send('GET', '/api/accounts')
  await client.session()
  expect(
    (
      await client.send('POST', '/api/test-log', {
        displayName: 'Geheimname Epsilon',
      })
    ).statusCode,
  ).toBe(500)

  const logged = logs.join('')
  // The failing request is logged, so the silence about the names means something.
  expect(logged.includes('Die Anfrage konnte nicht verarbeitet werden.')).toBe(
    true,
  )
  for (const name of ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon'])
    expect(logged.includes(`Geheimname ${name}`)).toBe(false)
})
