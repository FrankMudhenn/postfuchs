import type { Query, QueryClient, QueryKey } from '@tanstack/react-query'
import type { z } from 'zod'
import { ApiError, apiFetch, parseResponse } from '@/lib/api'

// A query can keep its last successful detail after a 404. Keep that
// confirmed absence with the cache entry until the server returns a detail.
const missingDetails = new WeakMap<Query, ApiError>()

export function confirmedMissingDetail(
  client: QueryClient,
  queryKey: QueryKey,
) {
  const query = client.getQueryCache().find({ queryKey })
  return query && missingDetails.get(query)
}

export async function fetchDetail<Schema extends z.ZodType>(
  client: QueryClient,
  queryKey: QueryKey,
  signal: AbortSignal,
  path: string,
  schema: Schema,
): Promise<z.output<Schema>> {
  const query = client.getQueryCache().find({ queryKey })
  try {
    const detail = parseResponse(
      schema,
      await apiFetch(client, path, { signal }),
    )
    if (query && !signal.aborted) missingDetails.delete(query)
    return detail
  } catch (error) {
    if (!query || signal.aborted) throw error
    if (error instanceof ApiError && error.status === 404)
      missingDetails.set(query, error)
    throw missingDetails.get(query) ?? error
  }
}
