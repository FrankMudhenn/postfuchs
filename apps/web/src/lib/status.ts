import { statusResponseSchema } from '@postfuchs/shared'
import { queryOptions, type QueryClient } from '@tanstack/react-query'
import { apiFetch, parseResponse } from '@/lib/api'

export function statusOptions(client: QueryClient) {
  return queryOptions({
    queryKey: ['status'],
    queryFn: async ({ signal }) =>
      parseResponse(
        statusResponseSchema,
        await apiFetch(client, '/api/status', { signal }),
      ),
    retry: false,
  })
}
