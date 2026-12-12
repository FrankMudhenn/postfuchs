import fastifyCookie from '@fastify/cookie'
import fastifyCsrfProtection from '@fastify/csrf-protection'
import fastifyRateLimit from '@fastify/rate-limit'
import fastifySession from '@fastify/session'
import { createHmac } from 'node:crypto'
import {
  accountHeader,
  accountMissingCode,
  type Account,
} from '@postfuchs/shared'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { germanErrorMessages, sendError } from '../api-errors.js'
import { getAccount, type Database } from './accounts.js'
import { loginWindow, registerAuthRoutes } from './routes.js'
import type { Secret } from '../config.js'
import { createSessionStore, sessionMaxAge } from './session-store.js'

declare module 'fastify' {
  interface FastifyContextConfig {
    public?: boolean
  }

  interface FastifyRequest {
    account: Account | null
  }
}

export const rateLimitMessage = germanErrorMessages['rate-limited']

const sessionCookieName = 'postfuchs_session'
/**
 * The only routes whose responses may carry a session cookie (#227): sign-up,
 * sign-in and password change start a session, the session query renews it.
 * Any other response, delivered late, could replace a newer cookie.
 */
const sessionCookieRoutes = new Set([
  '/api/auth/session',
  '/api/auth/setup',
  '/api/auth/login',
  '/api/account/password',
])
const safeMethods = ['GET', 'HEAD', 'OPTIONS']
const cookieOptions = {
  httpOnly: true,
  sameSite: 'strict',
  secure: 'auto',
  // Browsers send the cookies only to the API. Everything protected lives under
  // /api, and static files never carry or renew a session cookie.
  path: '/api',
} as const

/**
 * Binds CSRF tokens to the signed-in session generation: a token from a page of
 * an earlier sign-in (another account, or before a password change) never
 * confirms an action under the current session.
 */
export function csrfUserInfo(request: FastifyRequest) {
  return request.account
    ? `${request.account.id}:${request.session.sessionId}`
    : 'anonymous'
}

/**
 * The decoded path the router matches. HTTP allows the full address as the
 * target ("absolute form"), and the router still finds the route by its path;
 * it also decodes paths (e.g. /%61pi/). Throws if the path cannot be decoded.
 */
export function requestPathname(url: string) {
  // Like the router: the raw path after the authority, not normalized.
  const authority = url.indexOf('//')
  // The path starts before the query: a slash after "?" is not one.
  const queryStart = url.indexOf('?')
  const pathStart = url.startsWith('/')
    ? 0
    : authority === -1
      ? -1
      : url.indexOf('/', authority + 2)
  const target =
    pathStart === -1 || (queryStart !== -1 && queryStart < pathStart)
      ? '/'
      : url.slice(pathStart)
  return decodeURIComponent(target.split('?', 1)[0] ?? '')
}

export function isApiPath(url: string) {
  let pathname: string
  try {
    pathname = requestPathname(url)
  } catch {
    return true
  }
  return pathname === '/api' || pathname.startsWith('/api/')
}

export function registerAuth(
  app: FastifyInstance,
  database: Database,
  secret: Buffer,
  isPublicPageFallback: (request: FastifyRequest) => boolean,
  sourceUrl: string,
  setupCode?: Secret,
) {
  const { store, purgeExpired, isCurrent, revokeGeneration } =
    createSessionStore(database, secret)
  const signingKey = secret.toString('hex')
  const generationKey = createHmac('sha256', secret)
    .update('postfuchs-public-session-generation')
    .digest()
  app.decorateRequest('account', null)

  function sessionGeneration(request: FastifyRequest) {
    // The browser compares this identifier across tabs. It cannot authenticate a request.
    return createHmac('sha256', generationKey)
      .update(request.session.sessionId)
      .digest('base64url')
  }

  /** Revokes the session without touching a cookie that another sign-in may replace. */
  async function endSession(request: FastifyRequest) {
    const { sessionStoreId, sessionId } = request.session
    revokeGeneration(sessionStoreId, sessionId)
    // Mirror @fastify/session.destroy() without its unconditional store deletion.
    Object.assign(request, { session: null })
  }

  function sessionIsCurrent(request: FastifyRequest) {
    const session = request.session as FastifyRequest['session'] | null
    return Boolean(
      request.account &&
      session &&
      getAccount(database.db, request.account.id) &&
      isCurrent(session.sessionStoreId, session.sessionId, request.account.id),
    )
  }
  app.register(fastifyCookie, { secret: signingKey })
  app.register(fastifySession, {
    secret: signingKey,
    store,
    cookieName: sessionCookieName,
    cookie: { ...cookieOptions, maxAge: sessionMaxAge },
    // Only the session query renews the session (#227). Any other response
    // that arrives late could otherwise replace a newer cookie. A late
    // session query can still do so; the next request then signs out.
    rolling: false,
    saveUninitialized: false,
  })
  const csrfOptions = {
    sessionPlugin: '@fastify/cookie',
    cookieKey: 'postfuchs_csrf',
    cookieOpts: { ...cookieOptions, signed: true },
    getUserInfo: csrfUserInfo,
    csrfOpts: {
      hmacKey: createHmac('sha256', secret).update('postfuchs-csrf').digest(),
    },
    getToken(request: FastifyRequest) {
      const token = request.headers['x-csrf-token']
      return typeof token === 'string' ? token : undefined
    },
    logLevel: 'silent',
  } as const
  app.register(fastifyCsrfProtection, csrfOptions)

  app.after(() => {
    purgeExpired()
    const purgeTimer = setInterval(
      () => {
        try {
          purgeExpired()
        } catch {
          app.log.error('Abgelaufene Sitzungen konnten nicht entfernt werden.')
        }
      },
      60 * 60 * 1000,
    ).unref()
    app.addHook('onClose', (_app, done) => {
      clearInterval(purgeTimer)
      done()
    })

    // API responses carry account data or renewed session cookies; no cache may keep them.
    app.addHook('onSend', async (request, reply) => {
      if (isApiPath(request.url)) reply.header('Cache-Control', 'no-store')

      // @fastify/session deletes the cookie when a response belongs to an outdated
      // session generation, e.g. a request still in flight while the password was
      // changed. A late logout or deletion would likewise overwrite a cookie
      // from a newer sign-in. Revoked cookies are already useless on the server.
      // Only the routes above issue a session cookie at all; a sign-out never
      // does, not even when it is rejected (#209).
      const cookies = reply.getHeader('set-cookie')
      if (!Array.isArray(cookies) && typeof cookies !== 'string') return
      const issuesSession = sessionCookieRoutes.has(
        request.routeOptions.url ?? '',
      )
      const kept = [cookies]
        .flat()
        .filter(
          (cookie) =>
            !cookie.startsWith(
              issuesSession
                ? `${sessionCookieName}=;`
                : `${sessionCookieName}=`,
            ),
        )
      if (kept.length === [cookies].flat().length) return
      // Fastify appends to set-cookie, so the header is replaced explicitly.
      reply.removeHeader('set-cookie')
      if (kept.length > 0) reply.header('set-cookie', kept)
    })

    app.addHook('onRequest', async (request, reply) => {
      if (request.session?.accountId !== undefined) {
        request.account =
          getAccount(database.db, request.session.accountId) ?? null
        if (!request.account) await endSession(request)
      }
      // The session plugin sets SameSite=Lax when it resolves secure:auto on HTTP.
      request.session?.options?.({
        sameSite: 'strict',
        secure: request.protocol === 'https',
      })

      // A page names the account it belongs to (#209). A request from a page
      // of another account (signed out, replaced in another tab) gets nothing.
      const namedAccount = request.headers[accountHeader]
      if (
        namedAccount !== undefined &&
        (!request.account || namedAccount !== String(request.account.id))
      )
        return sendError(reply, 401, 'sign-in-required')

      if (
        !request.account &&
        !request.routeOptions.config.public &&
        !isPublicPageFallback(request)
      ) {
        return sendError(reply, 401, 'sign-in-required')
      }

      // Every protected write comes from a page and must name its account.
      // Reads may not: the browser loads previews and downloads by itself.
      if (
        namedAccount === undefined &&
        request.account &&
        !safeMethods.includes(request.method) &&
        !request.routeOptions.config.public
      )
        return sendError(reply, 403, 'outdated-page', {
          kind: accountMissingCode,
        })
    })

    app.addHook('onRequest', (request, reply, done) => {
      if (safeMethods.includes(request.method)) return done()
      app.csrfProtection(request, reply, done)
    })
  })

  app.register(fastifyRateLimit, {
    global: false,
    max: 10,
    timeWindow: loginWindow,
    // Count IPv6 clients per /64, so one device cannot rotate through its addresses.
    ipv6Subnet: 64,
    errorResponseBuilder: (_request, { statusCode }) =>
      Object.assign(new Error(rateLimitMessage), { statusCode }),
  })
  app.after(() =>
    registerAuthRoutes(
      app,
      database,
      { endSession, sessionGeneration, sessionIsCurrent },
      sourceUrl,
      setupCode,
    ),
  )
  return { sessionIsCurrent }
}
