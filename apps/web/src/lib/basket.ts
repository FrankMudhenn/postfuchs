import {
  documentIdParamsSchema,
  maxTrashBatch,
  type SessionResponse,
} from '@postfuchs/shared'
import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useSyncExternalStore } from 'react'
import { sessionKey } from '@/lib/query-client'

const storageKey = 'postfuchs.ablage.korb'
const emptyIds: number[] = []
// The basket belongs to one sign-in (#291): the account and the server's
// public identifier of the session, which cannot sign in by itself. A new
// sign-in, even of the same account, starts with an empty basket.
type StoredBasket = { accountId: number; session: string; ids: number[] }
type SignIn = { accountId: number; session: string }

const listeners = new Set<() => void>()
let cached: { raw: string | null; basket: StoredBasket | null } = {
  raw: null,
  basket: null,
}
let writeFailed = false

function isId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function isLetterId(value: unknown): value is number {
  return (
    isId(value) &&
    documentIdParamsSchema.safeParse({ id: String(value) }).success
  )
}

function parseBasket(raw: string | null): StoredBasket | null {
  if (raw === null) return null
  try {
    const value: unknown = JSON.parse(raw)
    if (
      typeof value !== 'object' ||
      value === null ||
      !('accountId' in value) ||
      !isId(value.accountId) ||
      !('session' in value) ||
      typeof value.session !== 'string' ||
      value.session === '' ||
      !('ids' in value) ||
      !Array.isArray(value.ids) ||
      value.ids.length > maxTrashBatch ||
      !value.ids.every(isLetterId) ||
      new Set(value.ids).size !== value.ids.length
    )
      return null
    return {
      accountId: value.accountId,
      session: value.session,
      ids: value.ids,
    }
  } catch {
    return null
  }
}

function sameSignIn(basket: StoredBasket | null, signIn: SignIn | undefined) {
  return (
    basket !== null &&
    signIn !== undefined &&
    basket.accountId === signIn.accountId &&
    basket.session === signIn.session
  )
}

function readBasket(signIn: SignIn | undefined) {
  if (signIn === undefined) return emptyIds
  if (!writeFailed) {
    try {
      const raw = sessionStorage.getItem(storageKey)
      if (raw !== cached.raw) cached = { raw, basket: parseBasket(raw) }
    } catch {
      // Keep using the last basket in memory.
    }
  }
  return sameSignIn(cached.basket, signIn) ? cached.basket!.ids : emptyIds
}

function storeBasket(basket: StoredBasket | null) {
  const raw = basket === null ? null : JSON.stringify(basket)
  cached = { raw, basket }
  try {
    if (raw === null) sessionStorage.removeItem(storageKey)
    else sessionStorage.setItem(storageKey, raw)
    writeFailed = false
  } catch {
    writeFailed = true
  }
  for (const listener of listeners) listener()
}

export function clearFilingBasket() {
  storeBasket(null)
}

export function useFilingBasket() {
  const client = useQueryClient()
  const currentSignIn = useCallback((): SignIn | undefined => {
    const data = client.getQueryData<SessionResponse & { generation?: string }>(
      sessionKey,
    )
    return data?.account && data.generation
      ? { accountId: data.account.id, session: data.generation }
      : undefined
  }, [client])
  const subscribe = useCallback(
    (listener: () => void) => {
      listeners.add(listener)
      const unsubscribe = client.getQueryCache().subscribe(({ query }) => {
        if (query.queryKey[0] === sessionKey[0]) listener()
      })
      return () => {
        listeners.delete(listener)
        unsubscribe()
      }
    },
    [client],
  )
  const signIn = currentSignIn()
  const accountId = signIn?.accountId
  const session = signIn?.session
  const ids = useSyncExternalStore(subscribe, () => readBasket(currentSignIn()))

  // Bound to the sign-in this page shows: a late change after a new sign-in
  // writes nothing.
  const update = useCallback(
    (change: (current: number[]) => number[]) => {
      if (accountId === undefined || session === undefined) return
      const now = currentSignIn()
      if (now?.accountId !== accountId || now.session !== session) return
      const current = readBasket(now)
      const next = change(current)
      if (next !== current) storeBasket({ accountId, session, ids: next })
    },
    [accountId, session, currentSignIn],
  )

  const remove = useCallback(
    (removed: readonly number[]) => {
      const exclude = new Set(removed)
      update((current) => {
        const remaining = current.filter((id) => !exclude.has(id))
        return remaining.length === current.length ? current : remaining
      })
    },
    [update],
  )

  return {
    ids,
    has: (id: number) => ids.includes(id),
    add(added: readonly number[]) {
      let rejected = 0
      update((current) => {
        const known = new Set(current)
        const newIds = [...new Set(added)].filter(
          (id) => !known.has(id) && isLetterId(id),
        )
        const admitted = newIds.slice(0, maxTrashBatch - current.length)
        rejected = newIds.length - admitted.length
        return admitted.length ? [...current, ...admitted] : current
      })
      return rejected
    },
    remove,
    clear: () => update(() => emptyIds),
  }
}
