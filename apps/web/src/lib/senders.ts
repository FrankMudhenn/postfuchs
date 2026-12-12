import {
  senderDetailSchema,
  senderListQuerySchema,
  senderListSchema,
  senderSplitResponseSchema,
  senderSummarySchema,
  type SenderKind,
  type SenderListQuery,
  type SenderReferenceCreate,
  type SenderSummary,
  type SenderUpdate,
} from '@postfuchs/shared'
import {
  queryOptions,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { apiFetch, ApiError, parseResponse } from '@/lib/api'
import { contractsKey } from '@/lib/contracts'
import { documentActions, documentsKey } from '@/lib/documents'
import { paymentsKey } from '@/lib/payments'

export const senderKindKeys = {
  firma: 'company',
  behoerde: 'authority',
  versicherung: 'insurer',
  bank: 'bank',
  inkasso_anwalt: 'debtCollectionOrLawyer',
  privatperson: 'individual',
  sonstiges: 'other',
} as const satisfies Record<SenderKind, string>

export const sendersKey = ['senders'] as const
export type SenderChoice = Pick<SenderSummary, 'id' | 'name'>

function senderListQuery(client: QueryClient, filters: SenderListQuery = {}) {
  const { q, art } = senderListQuerySchema.parse(filters)
  const params = new URLSearchParams()
  if (q) params.set('q', q)
  if (art) params.set('art', art)
  const search = params.toString()
  return queryOptions({
    queryKey: [...sendersKey, 'list', search],
    queryFn: async ({ signal }) =>
      parseResponse(
        senderListSchema,
        await apiFetch(
          client,
          search ? `/api/senders?${search}` : '/api/senders',
          { signal },
        ),
      ),
  })
}

export function useSenderList(
  { q = '', art }: SenderListQuery = {},
  enabled = true,
) {
  const client = useQueryClient()
  const search = q.trim()
  const [settled, setSettled] = useState(search)
  useEffect(() => {
    if (search === settled) return
    const timer = setTimeout(() => setSettled(search), 250)
    return () => clearTimeout(timer)
  }, [search, settled])

  return useQuery({
    ...senderListQuery(client, { q: search, art }),
    enabled: enabled && search === settled,
  })
}

export function senderQuery(client: QueryClient, id: number) {
  return queryOptions({
    queryKey: [...sendersKey, 'detail', id],
    queryFn: async ({ signal }) =>
      parseResponse(
        senderDetailSchema,
        await apiFetch(client, `/api/senders/${id}`, { signal }),
      ),
  })
}

export function conflictingSenderId(error: unknown) {
  if (!(error instanceof ApiError) || error.status !== 409) return undefined
  const body: unknown = error.cause
  if (typeof body !== 'object' || body === null || !('senderId' in body))
    return undefined
  return senderSummarySchema.shape.id.safeParse(body.senderId).data
}

function refreshRelated(client: QueryClient) {
  void client.invalidateQueries({ queryKey: sendersKey })
  // Which account warns depends on the sender's data (#19). A payment opened
  // later must never show a cached answer without its new warning (and with
  // the GiroCode) until the reload arrives, so cached payments not on screen
  // are dropped instead of only being marked as outdated.
  client.removeQueries({ queryKey: paymentsKey, type: 'inactive' })
  void client.invalidateQueries({ queryKey: paymentsKey })
  void client.invalidateQueries({ queryKey: contractsKey })
}

function refresh(client: QueryClient) {
  refreshRelated(client)
  void client.invalidateQueries({ queryKey: documentsKey })
}

async function changeSender(
  client: QueryClient,
  path: string,
  method: 'POST' | 'PATCH' | 'DELETE',
  body?: unknown,
) {
  const detail = parseResponse(
    senderDetailSchema,
    await apiFetch(client, path, {
      method,
      body,
      includeErrorBody: method === 'PATCH',
    }),
  )
  const { queryKey } = senderQuery(client, detail.id)
  await client.cancelQueries({ queryKey, exact: true })
  client.setQueryData(queryKey, detail)
  refresh(client)
  return detail
}

export const senderActions = {
  update: (client: QueryClient, id: number, update: SenderUpdate) =>
    changeSender(client, `/api/senders/${id}`, 'PATCH', update),
  merge: (client: QueryClient, id: number, sourceId: number) =>
    changeSender(client, `/api/senders/${id}/merge`, 'POST', { sourceId }),
  async split(client: QueryClient, id: number, spelling: string) {
    const result = parseResponse(
      senderSplitResponseSchema,
      await apiFetch(client, `/api/senders/${id}/split`, {
        method: 'POST',
        body: { spelling },
      }),
    )
    refresh(client)
    return result
  },
  confirmIban: (client: QueryClient, id: number, iban: string) =>
    changeSender(client, `/api/senders/${id}/ibans`, 'POST', { iban }),
  revokeIban: (client: QueryClient, id: number, iban: string) =>
    changeSender(
      client,
      `/api/senders/${id}/ibans/${encodeURIComponent(iban)}`,
      'DELETE',
    ),
  addReference: (
    client: QueryClient,
    id: number,
    reference: SenderReferenceCreate,
  ) => changeSender(client, `/api/senders/${id}/references`, 'POST', reference),
  removeReference: (client: QueryClient, id: number, referenceId: number) =>
    changeSender(
      client,
      `/api/senders/${id}/references/${referenceId}`,
      'DELETE',
    ),
  dismissSuggestion: (client: QueryClient, id: number, otherId: number) =>
    changeSender(
      client,
      `/api/senders/${id}/suggestions/${otherId}/dismiss`,
      'POST',
    ),
  async assign(client: QueryClient, documentId: number, senderId: number) {
    const detail = await documentActions.update(client, documentId, {
      senderId,
    })
    refreshRelated(client)
    return detail
  },
}
