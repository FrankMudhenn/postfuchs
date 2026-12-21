import { testSetupCode } from './fixtures.js'
import {
  accountSchema,
  sessionResponseSchema,
  type AiSettings,
} from '@postfuchs/shared'
import type { FastifyInstance, InjectOptions } from 'fastify'
import { expect } from 'vitest'

// Like the web client: a page names its account on every API request except
// the public session, sign-in and setup routes (#209).
const unboundPaths = ['/api/auth/session', '/api/auth/login', '/api/auth/setup']

/**
 * A browser-like client: keeps cookies and sends the CSRF token and the
 * account of the session it last loaded.
 */
export function apiClient(app: FastifyInstance) {
  const cookies: Record<string, string> = {}
  let token: string | undefined
  let accountId: number | undefined

  async function send(
    method: NonNullable<InjectOptions['method']>,
    url: string,
    payload?: InjectOptions['payload'],
    csrf: string | null | undefined = token,
    headers: Record<string, string> = {},
  ) {
    const response = await app.inject({
      method,
      url,
      payload,
      cookies,
      headers: {
        ...(accountId !== undefined &&
        url.startsWith('/api/') &&
        !unboundPaths.includes(url.split('?', 1)[0] ?? '')
          ? { 'x-postfuchs-account': String(accountId) }
          : {}),
        ...headers,
        ...(csrf ? { 'x-csrf-token': csrf } : {}),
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
    const data = sessionResponseSchema.parse(response.json<unknown>())
    token = data.csrfToken
    accountId = data.account?.id
    return data
  }

  /** Creates the first account (or signs in unless setupOnly is set). */
  async function signUp(
    username: string,
    password: string,
    { setupOnly = false } = {},
  ) {
    await session()
    const setup = await send('POST', '/api/auth/setup', {
      username,
      password,
      setupCode: testSetupCode,
    })
    const response =
      setup.statusCode === 200 || setupOnly
        ? setup
        : await send('POST', '/api/auth/login', { username, password })
    expect(response.statusCode).toBe(200)
    await session()
    return accountSchema.parse(response.json<unknown>())
  }

  /** What a request over a real connection must carry, as the page sends it. */
  function requestHeaders(): Record<string, string> {
    return {
      cookie: Object.entries(cookies)
        .map(([name, value]) => `${name}=${value}`)
        .join('; '),
      ...(token ? { 'x-csrf-token': token } : {}),
      ...(accountId !== undefined
        ? { 'x-postfuchs-account': String(accountId) }
        : {}),
    }
  }

  return { send, session, signUp, requestHeaders }
}

/** The provider choice a page can show before asking for another analysis. */
export async function shownAiSettings(
  send: ReturnType<typeof apiClient>['send'],
) {
  const response = await send('GET', '/api/settings/ai')
  expect(response.statusCode).toBe(200)
  const { served, revision, activeProvider } = response.json<AiSettings>()
  return { boot: served.boot, revision, activeProvider }
}
