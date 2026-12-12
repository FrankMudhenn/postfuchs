import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import { sessionResponseSchema } from '@postfuchs/shared'
import type {
  FastifyInstance,
  InjectOptions,
  LightMyRequestResponse,
} from 'fastify'
import { expect, it, onTestFinished } from 'vitest'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { testSetupCode, tempEnvironment } from './fixtures.js'

const trustedProxy = '198.51.100.7'
const otherPeer = '198.51.100.8'
const proxyEnvironment = {
  POSTFUCHS_TRUSTED_PROXIES: trustedProxy,
  POSTFUCHS_HTTPS_ONLY: 'aus',
}
const first = {
  username: 'Zora.Test',
  password: 'synthetic-account-password-1',
}
const wrongPassword = { ...first, password: 'synthetic-wrong-password' }
const wrongCredentials = {
  code: 'invalid-credentials',
  message: 'Benutzername oder Passwort ist falsch.',
}
const tooManyAttempts = {
  code: 'rate-limited',
  message:
    'Zu viele Versuche. Bitte warte einige Minuten und versuche es dann erneut.',
}
const csrfRejected = {
  message:
    'Die Anfrage wurde aus Sicherheitsgründen abgelehnt. Bitte lade die Seite neu.',
  code: 'csrf-invalid',
  messageCode: 'csrf-invalid',
}
const httpsRequired = {
  code: 'https-required',
  message:
    'PostFuchs ist nur über https erreichbar. Bitte öffne PostFuchs über seine https-Adresse.',
}

function startApp(
  environment: NodeJS.ProcessEnv = proxyEnvironment,
  options?: Parameters<typeof buildApp>[2],
) {
  const config = loadConfig({ ...tempEnvironment(), ...environment })
  const app = buildApp(config, { enabled: false }, options)
  onTestFinished(() => app.close())
  return app
}

function client(
  app: FastifyInstance,
  remoteAddress: string,
  headers: InjectOptions['headers'] = {},
) {
  const cookies: Record<string, string> = {}
  let token: string | undefined
  // The account the page belongs to, named on API requests like the web client (#209).
  let accountId: number | undefined

  async function send(
    method: NonNullable<InjectOptions['method']>,
    url: string,
    payload?: InjectOptions['payload'],
    csrf: string | null | undefined = token,
  ) {
    const response = await app.inject({
      method,
      url,
      payload,
      cookies,
      remoteAddress,
      headers: {
        ...(accountId !== undefined &&
        !['/api/auth/session', '/api/auth/login', '/api/auth/setup'].includes(
          url,
        )
          ? { 'x-postfuchs-account': String(accountId) }
          : {}),
        ...headers,
        ...(csrf && { 'x-csrf-token': csrf }),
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
    expect(response.statusCode).toBe(200)
    const data = sessionResponseSchema.parse(response.json<unknown>())
    token = data.csrfToken
    accountId = data.account?.id
    return response
  }

  return { send, session }
}

type Client = ReturnType<typeof client>

async function setup(visitor: Client) {
  const session = await visitor.session()
  const response = await visitor.send('POST', '/api/auth/setup', {
    ...first,
    setupCode: testSetupCode,
  })
  expect(response.statusCode).toBe(200)
  return { session, response }
}

async function login(visitor: Client) {
  await visitor.session()
  return visitor.send('POST', '/api/auth/login', wrongPassword)
}

function expectError(
  response: LightMyRequestResponse,
  statusCode: number,
  body: { message: string; code?: string },
) {
  expect(response.statusCode).toBe(statusCode)
  expect(response.json<unknown>()).toEqual(body)
}

it('limits login attempts separately for devices behind the trusted proxy', async () => {
  const app = startApp()
  await setup(client(app, trustedProxy, { 'x-forwarded-for': '192.0.2.10' }))
  const firstDevice = client(app, trustedProxy, {
    'x-forwarded-for': '192.0.2.10',
  })
  const secondDevice = client(app, trustedProxy, {
    'x-forwarded-for': '192.0.2.11',
  })

  for (let attempt = 0; attempt < 10; attempt += 1)
    expectError(await login(firstDevice), 401, wrongCredentials)
  expectError(await login(firstDevice), 429, tooManyAttempts)
  expectError(await login(secondDevice), 401, wrongCredentials)
})

it('ignores forwarded device addresses from an unlisted sender when limiting login attempts', async () => {
  const app = startApp()
  await setup(client(app, otherPeer))

  for (let device = 20; device < 30; device += 1) {
    const visitor = client(app, otherPeer, {
      'x-forwarded-for': '192.0.2.' + device,
    })
    expectError(await login(visitor), 401, wrongCredentials)
  }
  const visitor = client(app, otherPeer, { 'x-forwarded-for': '192.0.2.30' })
  expectError(await login(visitor), 429, tooManyAttempts)
})

it('uses the first unlisted address from the right when limiting login attempts', async () => {
  const app = startApp()
  await setup(client(app, trustedProxy, { 'x-forwarded-for': '192.0.2.10' }))

  for (let device = 100; device < 110; device += 1) {
    const visitor = client(app, trustedProxy, {
      'x-forwarded-for': '192.0.2.' + device + ', 192.0.2.10',
    })
    expectError(await login(visitor), 401, wrongCredentials)
  }
  const firstDevice = client(app, trustedProxy, {
    'x-forwarded-for': '192.0.2.200, 192.0.2.10',
  })
  expectError(await login(firstDevice), 429, tooManyAttempts)
  const secondDevice = client(app, trustedProxy, {
    'x-forwarded-for': '192.0.2.10, 192.0.2.11',
  })
  expectError(await login(secondDevice), 401, wrongCredentials)
})

it('walks past every trusted hop to the device address', async () => {
  // Two proxies in a row: the outer one (198.51.100.9) adds the device, the
  // inner one (198.51.100.7) connects to PostFuchs.
  const app = startApp({
    ...proxyEnvironment,
    POSTFUCHS_TRUSTED_PROXIES: '198.51.100.7,198.51.100.9',
  })
  await setup(client(app, trustedProxy))
  const firstDevice = client(app, trustedProxy, {
    'x-forwarded-for': '192.0.2.10, 198.51.100.9',
  })
  for (let attempt = 0; attempt < 10; attempt += 1)
    expectError(await login(firstDevice), 401, wrongCredentials)
  expectError(await login(firstDevice), 429, tooManyAttempts)
  const secondDevice = client(app, trustedProxy, {
    'x-forwarded-for': '192.0.2.11, 198.51.100.9',
  })
  expectError(await login(secondDevice), 401, wrongCredentials)
})

it.each([
  {
    request: 'HTTPS from the trusted proxy',
    remoteAddress: trustedProxy,
    headers: { 'x-forwarded-proto': 'https' },
    secure: true,
  },
  {
    request: 'HTTPS claimed by an unlisted sender',
    remoteAddress: otherPeer,
    headers: { 'x-forwarded-proto': 'https' },
    secure: false,
  },
  {
    request: 'no forwarded protocol from the trusted proxy',
    remoteAddress: trustedProxy,
    headers: {},
    secure: false,
  },
])(
  'sets Secure=$secure on the auth cookies with $request',
  async ({ remoteAddress, headers, secure }) => {
    const app = startApp()
    const { session, response } = await setup(
      client(app, remoteAddress, headers),
    )
    const cookies = [
      [session, /^postfuchs_csrf=/u],
      [response, /^postfuchs_session=/u],
    ] as const
    for (const [reply, name] of cookies) {
      const matching = [reply.headers['set-cookie']]
        .flat()
        .filter((cookie) => typeof cookie === 'string' && name.test(cookie))
      expect(matching).toHaveLength(1)
      const [cookie] = matching
      expect(cookie).toMatch(/; HttpOnly(?:;|$)/u)
      expect(cookie).toMatch(/; SameSite=Strict(?:;|$)/u)
      expect(cookie).toMatch(/; Path=\/api(?:;|$)/u)
      expect(cookie).not.toMatch(/;\s*Domain=/iu)
      if (secure) expect(cookie).toMatch(/; Secure(?:;|$)/u)
      else expect(cookie).not.toMatch(/; Secure(?:;|$)/u)
    }
  },
)

// PostFuchs checks neither Host nor Origin; CSRF rests on the token and
// SameSite=Strict, so a different public name changes nothing.
it('keeps the CSRF protection unchanged under a forwarded public name', async () => {
  const app = startApp()
  const visitor = client(app, trustedProxy, {
    host: '192.0.2.50:3000',
    'x-forwarded-host': 'postfuchs.example',
    'x-forwarded-proto': 'https',
    origin: 'https://postfuchs.example',
  })
  await setup(visitor)
  await visitor.session()
  expectError(
    await visitor.send('POST', '/api/auth/logout', undefined, null),
    403,
    csrfRejected,
  )
})

it('allows the session endpoint over HTTPS through the trusted proxy by default', async () => {
  const app = startApp({ POSTFUCHS_TRUSTED_PROXIES: trustedProxy })
  const response = await app.inject({
    method: 'GET',
    url: '/api/auth/session',
    remoteAddress: trustedProxy,
    headers: { 'x-forwarded-proto': 'https' },
  })
  expect(response.statusCode).toBe(200)
})

it.each([
  {
    request: 'the trusted proxy without a forwarded protocol',
    remoteAddress: trustedProxy,
    headers: {},
  },
  {
    request: 'an unlisted sender claiming HTTPS',
    remoteAddress: otherPeer,
    headers: { 'x-forwarded-proto': 'https' },
  },
  {
    request: 'a device connecting directly without headers',
    remoteAddress: '192.0.2.10',
    headers: {},
  },
])(
  'rejects auth requests before creating cookies from $request in HTTPS-only mode',
  async ({ remoteAddress, headers }) => {
    const app = startApp({ POSTFUCHS_TRUSTED_PROXIES: trustedProxy })
    const session = await app.inject({
      method: 'GET',
      url: '/api/auth/session',
      remoteAddress,
      headers,
    })
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      remoteAddress,
      headers,
      payload: wrongPassword,
    })

    for (const response of [session, login]) {
      expectError(response, 400, httpsRequired)
      expect(response.headers['cache-control']).toBe('no-store')
      expect(response.headers['set-cookie']).toBeUndefined()
    }
  },
)

it('neither loads nor renews a session for the health check over HTTP', async () => {
  const app = startApp({ POSTFUCHS_TRUSTED_PROXIES: trustedProxy })
  const visitor = client(app, trustedProxy, { 'x-forwarded-proto': 'https' })
  const { response } = await setup(visitor)
  const sessionCookie = response.cookies.find(
    ({ name }) => name === 'postfuchs_session',
  )
  expect(sessionCookie?.value).toBeTruthy()
  const status = await app.inject({
    method: 'GET',
    url: '/api/status',
    remoteAddress: '192.0.2.10',
    cookies: { postfuchs_session: sessionCookie?.value ?? '' },
  })
  expect(status.statusCode).toBe(200)
  expect(status.headers['set-cookie']).toBeUndefined()
})

it('returns an HTML notice for the home page over HTTP in HTTPS-only mode', async () => {
  const app = startApp({ POSTFUCHS_TRUSTED_PROXIES: trustedProxy })
  const response = await app.inject({
    method: 'GET',
    url: '/',
    remoteAddress: trustedProxy,
  })

  expect(response.statusCode).toBe(400)
  expect(response.headers['content-type']).toMatch(/^text\/html/u)
  expect(response.body).toContain('PostFuchs ist nur über https erreichbar.')
  expect(response.body).toContain(
    'Siehst du diese Seite, obwohl die Adresse mit https beginnt, ist der Vorschalt-Dienst bei PostFuchs nicht eingetragen (POSTFUCHS_TRUSTED_PROXIES).',
  )
})

it('allows the local health check over HTTP in HTTPS-only mode', async () => {
  const app = startApp({ POSTFUCHS_TRUSTED_PROXIES: trustedProxy })
  const response = await app.inject({
    method: 'GET',
    url: '/api/status',
    remoteAddress: '127.0.0.1',
  })
  expect(response.statusCode).toBe(200)
})

async function forwardingCount(
  app: FastifyInstance,
  remoteAddress: string,
  headers?: InjectOptions['headers'],
) {
  const response = await app.inject({
    method: 'GET',
    url: '/api/status',
    remoteAddress,
    headers,
  })
  expect(response.statusCode).toBe(200)
  return response.json<{ untrustedForwarding: number }>().untrustedForwarding
}

it('counts forwarded headers from unlisted senders and logs each sender once', async () => {
  const logs: string[] = []
  const logStream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      logs.push(chunk.toString())
      callback()
    },
  })
  const app = startApp(
    { ...proxyEnvironment, LOG_LEVEL: 'trace' },
    { logStream },
  )
  const forwardedFor = { 'x-forwarded-for': '192.0.2.10' }

  expect(await forwardingCount(app, otherPeer)).toBe(0)
  expect(await forwardingCount(app, otherPeer, forwardedFor)).toBe(1)
  expect(await forwardingCount(app, otherPeer, forwardedFor)).toBe(2)
  expect(await forwardingCount(app, trustedProxy, forwardedFor)).toBe(2)
  expect(await forwardingCount(app, otherPeer)).toBe(2)

  const lines = logs.join('').split('\n')
  expect(
    lines.filter((line) => line.includes('"sender":"198.51.100.8"')),
  ).toHaveLength(1)
  expect(lines.join('\n')).not.toContain('192.0.2.10')
})

it('trusts the proxy when the server sees its address in IPv6 notation', async () => {
  // A server listening on "::" sees IPv4 peers as ::ffff:a.b.c.d.
  const app = startApp()
  await setup(
    client(app, '::ffff:198.51.100.7', { 'x-forwarded-for': '192.0.2.10' }),
  )
  const firstDevice = client(app, '::ffff:198.51.100.7', {
    'x-forwarded-for': '192.0.2.10',
  })
  for (let attempt = 0; attempt < 10; attempt += 1)
    expectError(await login(firstDevice), 401, wrongCredentials)
  expectError(await login(firstDevice), 429, tooManyAttempts)
  const secondDevice = client(app, '::ffff:198.51.100.7', {
    'x-forwarded-for': '192.0.2.11',
  })
  expectError(await login(secondDevice), 401, wrongCredentials)
})

it('logs at most 16 distinct untrusted senders', async () => {
  const logs: string[] = []
  const logStream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      logs.push(chunk.toString())
      callback()
    },
  })
  const app = startApp(
    { ...proxyEnvironment, LOG_LEVEL: 'warn' },
    { logStream },
  )
  for (let sender = 1; sender <= 20; sender += 1)
    await app.inject({
      method: 'GET',
      url: '/api/status',
      remoteAddress: `198.51.100.${100 + sender}`,
      headers: { 'x-forwarded-for': '192.0.2.10' },
    })
  const warnings = logs
    .join('')
    .split('\n')
    .filter((line) => line.includes('"sender":"198.51.100.'))
  expect(warnings).toHaveLength(16)
  expect(await forwardingCount(app, '127.0.0.1')).toBe(20)
})

it('stops reporting ignored headers after a day without one', async () => {
  let clock = new Date('2026-11-28T10:00:00Z')
  const app = startApp(proxyEnvironment, { now: () => clock })
  const forwardedFor = { 'x-forwarded-for': '192.0.2.10' }
  expect(await forwardingCount(app, otherPeer, forwardedFor)).toBe(1)
  clock = new Date('2026-11-29T09:59:00Z')
  expect(await forwardingCount(app, otherPeer, forwardedFor)).toBe(2)
  // A day after the last one, counted from 09:59.
  clock = new Date('2026-11-30T09:58:00Z')
  expect(await forwardingCount(app, '127.0.0.1')).toBe(2)
  clock = new Date('2026-11-30T10:00:00Z')
  expect(await forwardingCount(app, '127.0.0.1')).toBe(0)
  expect(await forwardingCount(app, otherPeer, forwardedFor)).toBe(1)
})

it('counts a forwarded protocol header even with no proxy configured', async () => {
  const app = startApp({})
  expect(
    await forwardingCount(app, '192.0.2.20', { 'x-forwarded-proto': 'https' }),
  ).toBe(1)
})

it('names the web build in the HTTPS-only notice, so a page left open on the old address notices an update', async () => {
  const environment = {
    ...tempEnvironment(),
    POSTFUCHS_TRUSTED_PROXIES: trustedProxy,
  }
  const webRoot = join(environment.POSTFUCHS_DATA_DIR, '..', 'web')
  mkdirSync(webRoot)
  writeFileSync(join(webRoot, 'build.json'), '{"build":"m3k9x2-4f1a2b3c"}')
  const app = buildApp(loadConfig(environment), { enabled: false }, { webRoot })
  onTestFinished(() => app.close())
  const response = await app.inject({
    method: 'GET',
    url: '/api/auth/session',
    remoteAddress: '192.0.2.10',
  })
  expectError(response, 400, httpsRequired)
  expect(response.headers['x-postfuchs-build']).toBe('m3k9x2-4f1a2b3c')
})
