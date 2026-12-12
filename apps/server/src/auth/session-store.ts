import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
} from 'node:crypto'
import { and, eq, lte } from 'drizzle-orm'
import type { FastifyRequest, Session } from 'fastify'
import { sessions } from '../db/schema.js'
import type { Database } from './accounts.js'

export const sessionMaxAge = 30 * 24 * 60 * 60 * 1000

declare module 'fastify' {
  interface Session {
    accountId?: number
    __fastifySessionMetadata?: { generation: string }
  }
}

type Store = FastifyRequest['sessionStore']
type StoredData = { accountId: number; encryptedGeneration?: string }

export function hashSessionStoreId(id: string) {
  return createHash('sha256').update(id).digest('hex')
}

export function isMissingSession(error: unknown) {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

export function createSessionStore({ db, sqlite }: Database, secret: Buffer) {
  // Fastify needs the generation on reads. Encrypt it because it is also
  // a public identifier embedded in the signed session cookie.
  const key = createHmac('sha256', secret)
    .update('postfuchs-session-generation')
    .digest()

  function encryptGeneration(generation: string) {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    const encrypted = Buffer.concat([
      cipher.update(generation, 'utf8'),
      cipher.final(),
    ])
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString(
      'base64url',
    )
  }

  function decryptGeneration(value: string) {
    const encrypted = Buffer.from(value, 'base64url')
    const decipher = createDecipheriv(
      'aes-256-gcm',
      key,
      encrypted.subarray(0, 12),
    )
    decipher.setAuthTag(encrypted.subarray(12, 28))
    return Buffer.concat([
      decipher.update(encrypted.subarray(28)),
      decipher.final(),
    ]).toString('utf8')
  }

  function read(id: string): Session | null {
    const row = db.select().from(sessions).where(eq(sessions.id, id)).get()
    if (!row) return null
    const now = Date.now()
    if (row.expiresAt <= now) {
      db.delete(sessions)
        .where(and(eq(sessions.id, id), lte(sessions.expiresAt, now)))
        .run()
      return null
    }
    const data = JSON.parse(row.data) as StoredData
    return {
      accountId: data.accountId,
      cookie: { originalMaxAge: sessionMaxAge },
      __fastifySessionMetadata:
        data.encryptedGeneration === undefined
          ? undefined
          : { generation: decryptGeneration(data.encryptedGeneration) },
    }
  }

  function values(session: Session) {
    const { accountId, __fastifySessionMetadata: metadata } = session
    if (accountId === undefined)
      throw new Error('Die Sitzung ist keinem Konto zugeordnet.')
    const data: StoredData = {
      accountId,
      encryptedGeneration:
        metadata === undefined
          ? undefined
          : encryptGeneration(metadata.generation),
    }
    return {
      accountId,
      data: JSON.stringify(data),
      expiresAt:
        session.cookie.expires?.getTime() ?? Date.now() + sessionMaxAge,
    }
  }

  const compareAndSet = sqlite.transaction(
    (storeId: string, expected: string, session: Session) => {
      const id = hashSessionStoreId(storeId)
      const previous = read(id)
      if (
        !previous ||
        (previous.__fastifySessionMetadata?.generation ?? storeId) !== expected
      ) {
        return Object.assign(new Error('Die Sitzung ist nicht mehr gültig.'), {
          code: 'ENOENT',
        })
      }
      db.update(sessions).set(values(session)).where(eq(sessions.id, id)).run()
    },
  )

  const revokeGeneration = sqlite.transaction(
    (storeId: string, generation: string) => {
      const id = hashSessionStoreId(storeId)
      const session = read(id)
      if (
        session &&
        (session.__fastifySessionMetadata?.generation ?? storeId) === generation
      )
        db.delete(sessions).where(eq(sessions.id, id)).run()
    },
  )

  const store: Store = {
    get(storeId, callback) {
      let session
      try {
        session = read(hashSessionStoreId(storeId))
      } catch (error) {
        callback(error)
        return
      }
      callback(null, session)
    },
    set(storeId, session, callback) {
      finish(callback, () => {
        const data = values(session)
        db.insert(sessions)
          .values({ id: hashSessionStoreId(storeId), ...data })
          .onConflictDoUpdate({ target: sessions.id, set: data })
          .run()
      })
    },
    compareAndSet(storeId, expected, session, callback) {
      finish(callback, () =>
        compareAndSet.immediate(storeId, expected, session),
      )
    },
    destroy(storeId, callback) {
      finish(callback, () => {
        db.delete(sessions)
          .where(eq(sessions.id, hashSessionStoreId(storeId)))
          .run()
      })
    },
  }

  return {
    store,
    revokeGeneration: revokeGeneration.immediate,
    /** Whether the stored session still has this generation, account and no expiry. */
    isCurrent(storeId: string, generation: string, accountId: number) {
      const session = read(hashSessionStoreId(storeId))
      return (
        session !== null &&
        session.accountId === accountId &&
        (session.__fastifySessionMetadata?.generation ?? storeId) === generation
      )
    },
    purgeExpired() {
      db.delete(sessions).where(lte(sessions.expiresAt, Date.now())).run()
    },
  }
}

function finish(
  callback: (error?: unknown) => void,
  operation: () => Error | undefined | void,
) {
  let error
  try {
    error = operation()
  } catch (cause) {
    error = cause
  }
  callback(error)
}
