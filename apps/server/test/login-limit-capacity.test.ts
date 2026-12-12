import { sessionResponseSchema } from '@postfuchs/shared'
import type { FastifyInstance } from 'fastify'
import { expect, it, onTestFinished, vi } from 'vitest'
import { buildApp } from '../src/app.js'
import { nameCounterKey } from '../src/auth/routes.js'
import { loadConfig } from '../src/config.js'
import { testSetupCode, tempEnvironment } from './fixtures.js'

// Thousands of attempts follow; a real Argon2 check would take minutes.
// Every password is wrong here, so the dependency only answers "no".
vi.mock('argon2', async (importOriginal) => ({
  ...(await importOriginal<typeof import('argon2')>()),
  verify: vi.fn(async () => false),
}))

const owner = {
  username: 'zora.test',
  password: 'synthetic-account-password-1',
}
const tooManyAttempts = {
  code: 'rate-limited',
  message:
    'Zu viele Versuche. Bitte warte einige Minuten und versuche es dann erneut.',
}
const wrongCredentials = {
  code: 'invalid-credentials',
  message: 'Benutzername oder Passwort ist falsch.',
}

/**
 * Starts PostFuchs with one account and returns a sign-in form whose
 * attempts can come from any address. The CSRF pair is not bound to one.
 */
async function signInForm() {
  const app: FastifyInstance = buildApp(loadConfig(tempEnvironment()), {
    enabled: false,
  })
  onTestFinished(() => app.close())
  const cookies: Record<string, string> = {}
  const query = await app.inject({ method: 'GET', url: '/api/auth/session' })
  for (const { name, value } of query.cookies) cookies[name] = value
  const { csrfToken } = sessionResponseSchema.parse(query.json<unknown>())
  const post = (url: string, payload: object, remoteAddress: string) =>
    app.inject({
      method: 'POST',
      url,
      payload,
      cookies,
      remoteAddress,
      headers: { 'x-csrf-token': csrfToken },
    })
  const setup = await post(
    '/api/auth/setup',
    { ...owner, setupCode: testSetupCode },
    '192.0.2.10',
  )
  expect(setup.statusCode).toBe(200)
  return (username: string, remoteAddress: string) =>
    post(
      '/api/auth/login',
      { username, password: 'synthetic-wrong-1' },
      remoteAddress,
    )
}

it('keeps the name limit of an address while 110 other networks try 50 names each (#39)', async () => {
  const login = await signInForm()
  for (let i = 0; i < 10; i++)
    expect((await login(owner.username, '192.0.2.20')).json()).toEqual(
      wrongCredentials,
    )
  expect((await login(owner.username, '192.0.2.20')).json()).toEqual(
    tooManyAttempts,
  )

  // 5500 name counters, more than the 5000 of the library default.
  for (let network = 0; network < 110; network++)
    for (let i = 0; i < 50; i++) {
      const address = `2001:db8:0:${network.toString(16)}::1`
      expect((await login(`flood-${i}`, address)).statusCode).toBe(401)
    }

  // The address itself has used only 11 of its 50 attempts.
  const again = await login(owner.username, '192.0.2.20')
  expect(again.statusCode).toBe(429)
  expect(again.json()).toEqual(tooManyAttempts)
  expect((await login('other-name', '192.0.2.20')).json()).toEqual(
    wrongCredentials,
  )
}, 300_000)

it('keeps the client limit of an address while 5100 other addresses try (#39)', async () => {
  const login = await signInForm()
  for (let i = 0; i < 50; i++)
    expect((await login(`name-${i}`, '192.0.2.30')).statusCode).toBe(401)
  expect((await login('name-50', '192.0.2.30')).json()).toEqual(tooManyAttempts)

  // 5100 client counters, more than the 5000 of the library default.
  for (let i = 0; i < 5100; i++)
    expect(
      (await login('flood', `2001:db8:${i.toString(16)}::1`)).statusCode,
    ).toBe(401)

  const again = await login('name-51', '192.0.2.30')
  expect(again.statusCode).toBe(429)
  expect(again.json()).toEqual(tooManyAttempts)
}, 300_000)

it('keys name counters by a fixed-size hash of the name (#39)', () => {
  // printf 'zora.test' | sha256sum
  const zora =
    '04c435df912e0bf4ea3ef63b07d9f9e5fb6f5f8808c02fefe1632eadb84809af'
  expect(nameCounterKey('zora.test')).toBe(zora)
  expect(nameCounterKey('zora.test', 1795000000000)).toBe(
    `${zora}|1795000000000`,
  )
  expect(nameCounterKey('x'.repeat(1_000_000))).toHaveLength(64)
})

it('still counts different spellings of one name together (#39)', async () => {
  const login = await signInForm()
  for (const name of ['  Zora.Test  ', 'ZORA.TEST', 'zora.test'])
    for (let i = 0; i < 3; i++)
      expect((await login(name, '192.0.2.40')).json()).toEqual(wrongCredentials)
  expect((await login('Zora.TEST ', '192.0.2.40')).json()).toEqual(
    wrongCredentials,
  )
  expect((await login('zOrA.tEsT', '192.0.2.40')).json()).toEqual(
    tooManyAttempts,
  )
  expect((await login('other.name', '192.0.2.40')).json()).toEqual(
    wrongCredentials,
  )
})
