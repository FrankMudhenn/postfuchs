import { randomBytes } from 'node:crypto'
import type { Session } from 'fastify'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createSessionStore } from '../src/auth/session-store.js'
import { loadConfig } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import { sessions, userAccounts } from '../src/db/schema.js'
import { tempEnvironment } from './fixtures.js'

function fixture() {
  const { dataDir } = loadConfig(tempEnvironment())
  const database = openDatabase(dataDir)
  onTestFinished(() => {
    database.sqlite.close()
  })
  const { db } = database
  const account = db
    .insert(userAccounts)
    .values({
      username: 'test',
      displayName: 'Test',
      passwordHash: 'synthetic-placeholder',
    })
    .returning({ id: userAccounts.id })
    .get()
  const session: Session = {
    accountId: account.id,
    cookie: { originalMaxAge: 1000 },
  }
  return { db, session, ...createSessionStore(database, randomBytes(32)) }
}

it('stores a SHA-256 key and removes expired rows on read and purge', () => {
  const { store, purgeExpired, db, session } = fixture()
  const expired = {
    ...session,
    cookie: { ...session.cookie, expires: new Date(Date.now() - 1000) },
  }
  const callback = vi.fn()
  store.set('expired-on-read', expired, callback)
  store.set('expired-on-purge', expired, callback)
  store.set('live', session, callback)
  expect(callback).toHaveBeenCalledTimes(3)
  expect(callback.mock.calls.every(([error]) => !error)).toBe(true)
  const read = vi.fn()
  store.get('expired-on-read', read)
  expect(read).toHaveBeenCalledWith(null, null)
  // SHA-256 of "expired-on-read" and "expired-on-purge", computed independently with sha256sum.
  const remainingBeforePurge = db
    .select()
    .from(sessions)
    .all()
    .map(({ id }) => id)
  expect(remainingBeforePurge).not.toContain(
    'a1724519460f30c72926be17b11d9a998b66ef5737bba719cb9e7aa1eb43419f',
  )
  expect(remainingBeforePurge).toContain(
    '701e7657b8a12b50df1ad491c04c3cd1bc5eab4d05bcc57f8fc3ec4011cebc53',
  )
  purgeExpired()
  const rows = db.select().from(sessions).all()
  // SHA-256 of "live", computed independently with `printf live | sha256sum`.
  expect(rows.map(({ id }) => id)).toEqual([
    '247610f4dedd4ab7247d07dbda19c81ca9817f85820742cad49d407ffae9e4ed',
  ])
  store.get('live', read)
  expect(read).toHaveBeenLastCalledWith(
    null,
    expect.objectContaining({ accountId: session.accountId }),
  )
})

it('compares generations, supports the store-id fallback, and never resurrects a removed session', () => {
  const { store, session } = fixture()
  const callback = vi.fn()
  store.set('legacy', session, callback)
  const newer = {
    ...session,
    __fastifySessionMetadata: { generation: 'new-generation' },
  }
  callback.mockClear()
  store.compareAndSet('legacy', 'legacy', newer, callback)
  expect(callback).toHaveBeenCalledTimes(1)
  expect(callback).toHaveBeenLastCalledWith(undefined)
  store.compareAndSet('legacy', 'legacy', session, callback)
  expect(callback).toHaveBeenLastCalledWith(
    expect.objectContaining({ code: 'ENOENT' }),
  )
  store.get('legacy', callback)
  expect(callback).toHaveBeenLastCalledWith(
    null,
    expect.objectContaining({
      accountId: newer.accountId,
      __fastifySessionMetadata: newer.__fastifySessionMetadata,
    }),
  )
  store.destroy('legacy', callback)
  expect(callback).toHaveBeenLastCalledWith(undefined)
  store.compareAndSet('legacy', 'new-generation', newer, callback)
  expect(callback).toHaveBeenLastCalledWith(
    expect.objectContaining({ code: 'ENOENT' }),
  )
})
