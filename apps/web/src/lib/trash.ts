import {
  trashActionResultSchema,
  trashIdsSchema,
  trashListSchema,
  trashPreviewSchema,
  trashPurgeSchema,
} from '@postfuchs/shared'
import { queryOptions, type QueryClient } from '@tanstack/react-query'
import i18n from 'i18next'
import { ApiError, apiFetch, parseResponse } from '@/lib/api'
import { contractsKey } from '@/lib/contracts'
import { documentsKey, historyKey } from '@/lib/documents'
import { formatLocale } from '@/lib/i18n'
import { ingestionKey } from '@/lib/ingestion'
import { paymentsKey } from '@/lib/payments'
import { sendersKey } from '@/lib/senders'

const trashKey = ['trash'] as const

export function trashListQuery(client: QueryClient) {
  return queryOptions({
    queryKey: [...trashKey, 'list'],
    queryFn: async ({ signal }) =>
      parseResponse(
        trashListSchema,
        await apiFetch(client, '/api/trash', { signal }),
      ),
  })
}

export function trashPreviewQuery(
  client: QueryClient,
  ids: number[],
  requestId: string,
) {
  return queryOptions({
    queryKey: [...trashKey, 'preview', requestId, ids],
    queryFn: async ({ signal }) =>
      parseResponse(
        trashPreviewSchema,
        await apiFetch(client, '/api/trash/preview', {
          method: 'POST',
          body: trashIdsSchema.parse({ ids }),
          signal,
        }),
      ),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  })
}

/** A move to the trash, as an analysis request still on its way sees it. */
type WatchedMove = {
  ids: readonly number[]
  // Settles with the answer to the move.
  done: Promise<void>
  // False once the server refused it or it was never sent.
  made: boolean
}

type TrashWatch = { ids: ReadonlySet<number>; moves: WatchedMove[] }

const trashWatches = new WeakMap<QueryClient, Set<TrashWatch>>()

function watchesOf(client: QueryClient) {
  let watches = trashWatches.get(client)
  if (!watches) {
    watches = new Set()
    trashWatches.set(client, watches)
  }
  return watches
}

/**
 * Watches the moves to the trash of `ids` this page sends from now on, until
 * `end()` (#293). Trash no longer waits for an analysis request: when its
 * answer comes after the trash, the letters moved meanwhile are left out of
 * its message and the basket. Kept only while the request runs.
 */
export function watchTrash(client: QueryClient, ids: readonly number[]) {
  const watches = watchesOf(client)
  const watch: TrashWatch = { ids: new Set(ids), moves: [] }
  watches.add(watch)
  return {
    /**
     * The letters moved to the trash since. A move still on its way is
     * waited for: refused, its letters count as not moved.
     */
    async trashed() {
      await Promise.all(watch.moves.map(({ done }) => done))
      return new Set(
        watch.moves
          .filter(({ made }) => made)
          .flatMap((move) => move.ids.filter((id) => watch.ids.has(id))),
      )
    },
    end() {
      watches.delete(watch)
    },
  }
}

const actionPaths = {
  move: '/api/trash',
  restore: '/api/trash/restore',
  purge: '/api/trash/purge',
} as const

export async function changeTrash(
  client: QueryClient,
  action: keyof typeof actionPaths,
  ids: number[],
  /** For deleting for good: when the user last saw the trash (listedAt). */
  seenAt?: string,
) {
  const body =
    action === 'purge'
      ? trashPurgeSchema.parse({ ids, seenAt })
      : trashIdsSchema.parse({ ids })
  // Seen when sent: an answer to an analysis can come before this one.
  let answered = () => {}
  const move: WatchedMove = {
    ids,
    done: new Promise<void>((resolve) => {
      answered = resolve
    }),
    made: true,
  }
  if (action === 'move')
    for (const watch of watchesOf(client))
      if (ids.some((id) => watch.ids.has(id))) watch.moves.push(move)
  try {
    const result = parseResponse(
      trashActionResultSchema,
      await apiFetch(client, actionPaths[action], { method: 'POST', body }),
    )
    if (action === 'move') {
      const moved = new Set(ids)
      // The letter page is leaving. Discard its old detail so the next visit
      // loads it afresh, without requesting it again on the way out.
      client.removeQueries({
        queryKey: [...documentsKey, 'detail'],
        predicate: ({ queryKey }) =>
          typeof queryKey[2] === 'number' && moved.has(queryKey[2]),
      })
      // The same for its history: asked again, the server answers 404 for
      // a letter in the trash.
      client.removeQueries({
        queryKey: historyKey,
        predicate: ({ queryKey }) => {
          const scope = queryKey[1]
          return (
            typeof scope === 'object' &&
            scope !== null &&
            'documentId' in scope &&
            typeof scope.documentId === 'number' &&
            moved.has(scope.documentId)
          )
        },
      })
    }
    return result
  } catch (error) {
    // Refused by the server, or never sent (offline, status 0): nothing
    // moved. Without an answer (the connection broke) it may have.
    if (error instanceof ApiError) move.made = false
    throw error
  } finally {
    answered()
    // Conflicts can mean the list changed. A purge can also fail partway.
    for (const queryKey of [
      documentsKey,
      paymentsKey,
      contractsKey,
      [...trashKey, 'list'],
      ingestionKey,
      // Senders known only from letters in the trash are not shown (#81).
      sendersKey,
      // Notes of letters in the trash are hidden (#87).
      historyKey,
    ]) {
      void client.invalidateQueries({ queryKey })
    }
  }
}

export function letterCount(count: number) {
  return i18n.t('trash:letterCount', { count, locale: formatLocale() })
}

export type TrashMove = {
  ids: number[]
  count: number
}
