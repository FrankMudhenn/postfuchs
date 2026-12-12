import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import {
  accountCreateSchema,
  accountDeactivateSchema,
  accountIdParamsSchema,
  accountLanguageSchema,
  accountListSchema,
  accountSchema,
  accountSetupSchema,
  credentialsSchema,
  displayNameChangeSchema,
  passwordChangeSchema,
  sessionGenerationHeader,
  sessionResponseSchema,
} from '@postfuchs/shared'
import { normalizeIP, type RateLimitOptions } from '@fastify/rate-limit'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import {
  accountLanguage,
  createAccount,
  deactivateAccount,
  deleteAccountSessions,
  findAccount,
  listAccounts,
  setupRequired,
  updateAccountLanguage,
  updateDisplayName,
  updatePassword,
  type Database,
} from './accounts.js'
import { hashPassword, verifyPassword } from './passwords.js'
import { csrfUserInfo } from './plugin.js'
import { hashSessionStoreId, isMissingSession } from './session-store.js'
import { germanErrorMessages, sendError } from '../api-errors.js'
import { timeZone } from '../calendar.js'
import type { Secret } from '../config.js'

const sessionExpired = germanErrorMessages['session-expired']

function regenerateSession(request: FastifyRequest, accountId: number) {
  const session = request.session as FastifyRequest['session'] | null
  // The auth hook destroys sessions of removed accounts, which leaves no session.
  // An encoded path such as /%61pi/ reaches the route without a session object,
  // because the session plugin matches the cookie path on the raw URL.
  if (typeof session?.regenerate !== 'function')
    throw Object.assign(new Error(sessionExpired), { code: 'ENOENT' })
  const previousAccountId = session.accountId
  session.set('accountId', accountId)
  // The SQLite store calls back synchronously so regeneration can share the
  // transaction that creates the account or checks its current password hash.
  try {
    session.regenerate(['accountId'], (error: unknown) => {
      if (error) throw error
    })
  } finally {
    session.set('accountId', previousAccountId)
  }
}

type PasswordLimiter = ReturnType<FastifyInstance['createRateLimit']>
type PasswordReservation = { limiter: PasswordLimiter; windowEndsAt: number }

/** Refunds only clearly inside the window they were reserved in. */
const refundMargin = 1000
export const loginWindow = 15 * 60 * 1000
/**
 * Counters each password limit keeps (#39). A full store drops the least
 * recently used counter, which restarts that count. Each client address can
 * add at most 50 name counters per window, or about 100 live ones across the
 * end of one window and the start of the next. Pushing out a live name
 * counter therefore takes about 1000 networks at once, a client counter
 * 100 000. Neither is possible from a home network, and with that many
 * addresses the Argon2 check limits guessing more than these counters do.
 * Every key has a fixed small size (see nameCounterKey), so a full store
 * takes about 30 MB. The library default was 5000.
 */
export const passwordLimitEntries = 100_000

/**
 * The name part of a name counter key: a SHA-256 of the normalized name, so
 * the key is a new string of 64 characters (plus the reset time). A slice of
 * the typed name would keep the whole request body (up to 1 MiB) in memory
 * for as long as the counter stays in the store.
 */
export function nameCounterKey(username: string, resetAt?: number) {
  const name = createHash('sha256').update(username).digest('hex')
  return resetAt === undefined ? name : `${name}|${resetAt}`
}
// Each createRateLimit() gets its own store sized by `cache`, like a route
// limit. Its type omits that option, so it comes in through this object.
const passwordLimitOptions: RateLimitOptions = {
  timeWindow: loginWindow,
  cache: passwordLimitEntries,
}

type SessionControl = {
  endSession: (request: FastifyRequest) => Promise<void>
  sessionGeneration: (request: FastifyRequest) => string
  sessionIsCurrent: (request: FastifyRequest) => boolean
}

function attemptedUsername(body: unknown) {
  const username =
    typeof body === 'object' && body !== null && 'username' in body
      ? body.username
      : undefined
  return typeof username === 'string'
    ? username.trim().toLowerCase().slice(0, 64)
    : ''
}

function hashSetupCode(code: string) {
  return createHash('sha256').update(code).digest()
}

export function registerAuthRoutes(
  app: FastifyInstance,
  { db, sqlite }: Database,
  { endSession, sessionGeneration, sessionIsCurrent }: SessionControl,
  sourceUrl: string,
  configuredSetupCode?: Secret,
) {
  let setupCodeHash: Buffer | undefined
  if (setupRequired(db)) {
    const code =
      configuredSetupCode?.reveal() ?? randomBytes(24).toString('base64url')
    setupCodeHash = hashSetupCode(code)
    if (configuredSetupCode === undefined)
      console.error(`PostFuchs-Einrichtungscode: ${code}`)
  }

  // All web password checks share 50 attempts per client and 10 per
  // client and username. Reserve the client slot before parsing the body.
  const clientLimit = app.createRateLimit({
    max: 50,
    ...passwordLimitOptions,
    keyGenerator: (request) => normalizeIP(request.ip, 64),
  })
  const nameAttempts = new WeakMap<
    FastifyRequest,
    { key: string; account: ReturnType<typeof findAccount> }
  >()
  const nameLimit = app.createRateLimit({
    max: 10,
    ...passwordLimitOptions,
    keyGenerator: (request) =>
      `${normalizeIP(request.ip, 64)}|${nameAttempts.get(request)!.key}`,
  })
  // A signed-in account also shares one confirmation limit across clients.
  // Unauthenticated sign-in attempts do not count toward that limit.
  const confirmationLimit = app.createRateLimit({
    max: 10,
    ...passwordLimitOptions,
    keyGenerator: (request) => String(request.account?.id),
  })
  const passwordReservations = new WeakMap<
    FastifyRequest,
    PasswordReservation[]
  >()

  function passwordAttemptHooks(
    usernameOf: (request: FastifyRequest) => string,
    signedIn = false,
  ) {
    return {
      onRequest: (request: FastifyRequest, reply: FastifyReply) =>
        reservePasswordAttempt(clientLimit, request, reply),
      preHandler: async (request: FastifyRequest, reply: FastifyReply) => {
        const username = usernameOf(request)
        const account = findAccount(db, username)
        const at = account?.passwordResetAt
        // A reset changes only this name's counter. It cannot bypass the
        // client check, even while the new password is still valid.
        const key = nameCounterKey(
          username,
          at != null && Date.now() < at + loginWindow ? at : undefined,
        )
        nameAttempts.set(request, { key, account })
        await reservePasswordAttempt(nameLimit, request, reply)
        if (signedIn && !reply.sent)
          return reservePasswordAttempt(confirmationLimit, request, reply)
      },
    }
  }
  const confirmationHooks = passwordAttemptHooks(
    (request) => request.account?.username ?? '',
    true,
  )

  async function checkPassword(
    request: FastifyRequest,
    account: ReturnType<typeof findAccount>,
    password: string,
  ) {
    const matches = await verifyPassword(password, account?.passwordHash)
    if (!account || !matches) return undefined
    await refundPasswordAttempts(request)
    return account
  }

  async function confirmCurrentPassword(
    request: FastifyRequest,
    password: string,
  ) {
    const account = nameAttempts.get(request)?.account
    if (account && account.id === request.account?.id)
      return checkPassword(request, account, password)
  }

  function rejectLoginAttempt(reply: FastifyReply, retryAfter: number) {
    return sendError(
      reply.header('Retry-After', retryAfter),
      429,
      'rate-limited',
    )
  }

  async function reservePasswordAttempt(
    limiter: PasswordLimiter,
    request: FastifyRequest,
    reply: FastifyReply,
  ) {
    const reservedAt = Date.now()
    const limit = await limiter(request)
    if (limit.isAllowed) return
    const reservations = passwordReservations.get(request) ?? []
    // reservedAt precedes the store's own clock, so this never ends too late.
    reservations.push({ limiter, windowEndsAt: reservedAt + limit.ttl })
    passwordReservations.set(request, reservations)
    if (limit.isExceeded) {
      // A blocked attempt checks no password. Its count would otherwise linger
      // once an overlapping successful login gives its own slot back.
      await refundPasswordAttempts(request)
      return rejectLoginAttempt(reply, limit.ttlInSeconds)
    }
  }

  async function refundPasswordAttempts(request: FastifyRequest) {
    for (const { limiter, windowEndsAt } of passwordReservations.get(request) ??
      []) {
      // Once the window has rolled over, a refund would cancel a failed attempt
      // counted in the new window, so a success near the end simply stays counted.
      if (Date.now() < windowEndsAt - refundMargin)
        await limiter(request, { refund: true })
    }
    passwordReservations.delete(request)
  }

  app.get(
    '/api/auth/session',
    { config: { public: true }, exposeHeadRoute: false },
    async (request, reply) => {
      if (request.account) {
        // The only renewal of a session: 30 days from the last session query,
        // which the web client sends on every load, on every return to the
        // page and every six hours while it stays visible.
        request.session.touch()
        try {
          await request.session.save()
        } catch (error) {
          if (!isMissingSession(error)) throw error
          // Ended or renewed elsewhere meanwhile: this cookie no longer signs
          // in, so the answer is "signed out" and carries no cookie. The page
          // reloads and asks again with whatever cookie the browser has now.
          request.account = null
        }
      }
      if (request.account)
        reply.header(sessionGenerationHeader, sessionGeneration(request))
      return reply.header('Cache-Control', 'no-store').send(
        sessionResponseSchema.parse({
          setupRequired: setupRequired(db),
          account: request.account,
          csrfToken: reply.generateCsrf({ userInfo: csrfUserInfo(request) }),
          timeZone: timeZone(),
          sourceUrl,
        }),
      )
    },
  )

  app.post(
    '/api/auth/setup',
    { config: { public: true, rateLimit: {} } },
    async (request, reply) => {
      const parsed = accountSetupSchema.safeParse(request.body)
      if (!parsed.success) return sendError(reply, 400, 'invalid-input')

      // Cheap check first, so a finished setup never triggers password hashing.
      if (!setupRequired(db)) return sendError(reply, 409, 'already-set-up')
      if (
        setupCodeHash === undefined ||
        !timingSafeEqual(setupCodeHash, hashSetupCode(parsed.data.setupCode))
      )
        return sendError(reply, 403, 'wrong-setup-code')
      const passwordHash = await hashPassword(parsed.data.password)
      let account
      try {
        account = sqlite
          .transaction(() => {
            if (!setupRequired(db)) return
            sqlite.prepare('DELETE FROM session').run()
            const account = createAccount(
              db,
              parsed.data.username,
              passwordHash,
              parsed.data.displayName,
            )
            if (!account)
              throw new Error(
                'Das erste Konto konnte nicht eingerichtet werden.',
              )
            regenerateSession(request, account.id)
            return account
          })
          .immediate()
      } catch (error) {
        if (!isMissingSession(error)) throw error
        return sendError(reply, 409, 'session-expired')
      }
      if (!account) return sendError(reply, 409, 'already-set-up')
      setupCodeHash = undefined
      reply.header(sessionGenerationHeader, sessionGeneration(request))
      return reply.send(accountSchema.parse(account))
    },
  )

  app.post(
    '/api/auth/login',
    {
      config: { public: true },
      ...passwordAttemptHooks((request) => attemptedUsername(request.body)),
    },
    async (request, reply) => {
      const parsed = credentialsSchema.safeParse(request.body)
      if (!parsed.success) return sendError(reply, 400, 'invalid-input')

      const { username, password } = parsed.data
      const account = await checkPassword(
        request,
        nameAttempts.get(request)?.account,
        password,
      )
      if (!account) return sendError(reply, 401, 'invalid-credentials')

      try {
        const loggedIn = sqlite
          .transaction(() => {
            if (
              findAccount(db, username)?.passwordHash !== account.passwordHash
            )
              return false
            regenerateSession(request, account.id)
            return true
          })
          .immediate()
        if (!loggedIn) return sendError(reply, 401, 'invalid-credentials')
      } catch (error) {
        if (!isMissingSession(error)) throw error
        return sendError(reply, 409, 'session-expired')
      }
      const { id, displayName } = account
      reply.header(sessionGenerationHeader, sessionGeneration(request))
      return reply.send(
        accountSchema.parse({ id, username: account.username, displayName }),
      )
    },
  )

  app.post('/api/auth/logout', async (request, reply) => {
    await endSession(request)
    return reply.code(204).send()
  })

  app.get('/api/accounts', (_request, reply) =>
    reply.send(accountListSchema.parse(listAccounts(db))),
  )

  app.post('/api/accounts', confirmationHooks, async (request, reply) => {
    const parsed = accountCreateSchema.safeParse(request.body)
    if (!parsed.success) return sendError(reply, 400, 'invalid-input')
    if (!sessionIsCurrent(request))
      return sendError(reply, 401, 'sign-in-required')
    const actingAccount = await confirmCurrentPassword(
      request,
      parsed.data.currentPassword,
    )
    if (!actingAccount) return sendError(reply, 400, 'wrong-password')
    const passwordHash = await hashPassword(parsed.data.password)
    // The acting account may have been removed, or its session revoked, while hashing.
    const result = sqlite
      .transaction(() => {
        if (!sessionIsCurrent(request)) return 'revoked'
        if (
          findAccount(db, actingAccount.username)?.passwordHash !==
          actingAccount.passwordHash
        )
          return 'revoked'
        return createAccount(
          db,
          parsed.data.username,
          passwordHash,
          parsed.data.displayName,
        )
      })
      .immediate()
    if (result === 'revoked') return sendError(reply, 401, 'sign-in-required')
    const account = result
    if (!account) return sendError(reply, 409, 'username-taken')
    return reply.code(201).send(accountSchema.parse(account))
  })

  app.delete('/api/accounts/:id', confirmationHooks, async (request, reply) => {
    const parsed = accountIdParamsSchema.safeParse(request.params)
    const body = accountDeactivateSchema.safeParse(request.body)
    if (!parsed.success || !body.success)
      return sendError(reply, 400, 'invalid-input')
    if (!sessionIsCurrent(request))
      return sendError(reply, 401, 'sign-in-required')
    const actingAccount = await confirmCurrentPassword(
      request,
      body.data.currentPassword,
    )
    if (!actingAccount) return sendError(reply, 400, 'wrong-password')
    const { id } = parsed.data
    const result = sqlite
      .transaction(() => {
        // The caller's session may have been revoked after the access check.
        if (!sessionIsCurrent(request)) return 'revoked'
        if (
          findAccount(db, actingAccount.username)?.passwordHash !==
          actingAccount.passwordHash
        )
          return 'revoked'
        const accounts = listAccounts(db)
        if (!accounts.some((account) => account.id === id)) return 'missing'
        if (accounts.length === 1) return 'last'
        deactivateAccount(db, id)
        return 'removed'
      })
      .immediate()

    if (result === 'revoked') return sendError(reply, 401, 'sign-in-required')
    if (result === 'missing') return sendError(reply, 404, 'account-not-found')
    if (result === 'last') return sendError(reply, 409, 'last-account')
    if (id === request.account?.id) await endSession(request)
    return reply.code(204).send()
  })

  // Each account changes only its own display name. It touches no session,
  // no password, and no username.
  app.put('/api/account/display-name', (request, reply) => {
    const parsed = displayNameChangeSchema.safeParse(request.body)
    if (!parsed.success) return sendError(reply, 400, 'invalid-input')
    const account = sqlite
      .transaction(() => {
        const id = request.account?.id
        if (id === undefined || !sessionIsCurrent(request)) return undefined
        return updateDisplayName(db, id, parsed.data.displayName)
      })
      .immediate()
    if (!account) return sendError(reply, 401, 'sign-in-required')
    return reply.send(accountSchema.parse(account))
  })

  // The interface language of the signed-in account (#133). Like the display
  // name, each account reads and changes only its own; the body names no
  // account. Session, password and sign-in limits stay untouched.
  app.get('/api/account/language', (request, reply) => {
    const id = request.account?.id
    const row = id === undefined ? undefined : accountLanguage(db, id)
    if (!row) return sendError(reply, 401, 'sign-in-required')
    return reply.send(accountLanguageSchema.parse(row))
  })

  app.put('/api/account/language', (request, reply) => {
    const parsed = accountLanguageSchema.safeParse(request.body)
    if (!parsed.success) return sendError(reply, 400, 'invalid-input')
    const row = sqlite
      .transaction(() => {
        const id = request.account?.id
        if (id === undefined || !sessionIsCurrent(request)) return undefined
        return updateAccountLanguage(db, id, parsed.data.language)
      })
      .immediate()
    if (!row) return sendError(reply, 401, 'sign-in-required')
    return reply.send(accountLanguageSchema.parse(row))
  })

  app.put(
    '/api/account/password',
    confirmationHooks,
    async (request, reply) => {
      const parsed = passwordChangeSchema.safeParse(request.body)
      if (!parsed.success) return sendError(reply, 400, 'invalid-input')

      const { currentPassword, newPassword } = parsed.data
      const account = await confirmCurrentPassword(request, currentPassword)
      if (!account) {
        return sendError(reply, 400, 'wrong-password')
      }
      const passwordHash = await hashPassword(newPassword)

      try {
        const changed = sqlite
          .transaction(() => {
            if (
              !updatePassword(
                db,
                account.id,
                passwordHash,
                account.passwordHash,
              )
            )
              return false
            deleteAccountSessions(
              db,
              account.id,
              hashSessionStoreId(request.session.sessionStoreId),
            )
            regenerateSession(request, account.id)
            return true
          })
          .immediate()
        if (!changed) return sendError(reply, 400, 'wrong-password')
      } catch (error) {
        if (!isMissingSession(error)) throw error
        return sendError(reply, 401, 'sign-in-required')
      }

      return reply
        .header(sessionGenerationHeader, sessionGeneration(request))
        .code(204)
        .send()
    },
  )
}
