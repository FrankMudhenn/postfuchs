import {
  filingRuleCreatedSchema,
  filingRuleCreateSchema,
  filingRuleListSchema,
  filingRulePreviewInputSchema,
  filingRuleUpdateSchema,
  folderPreviewSchema,
  type FilingRuleCreate,
  type FilingRulePreviewInput,
} from '@postfuchs/shared'
import { queryOptions, type QueryClient } from '@tanstack/react-query'
import { apiFetch, parseResponse } from '@/lib/api'
import { documentsKey } from '@/lib/documents'

export const filingRulesPath = '/einstellungen/ablage-regeln'
const rulesUrl = '/api/filing-rules'

export type RuleChange = FilingRulePreviewInput | { create: FilingRuleCreate }

export function filingRulesQuery(client: QueryClient) {
  return queryOptions({
    queryKey: [...documentsKey, 'filing-rules'],
    queryFn: async ({ signal }) =>
      parseResponse(
        filingRuleListSchema,
        await apiFetch(client, rulesUrl, { signal }),
      ),
  })
}

export async function previewRuleChange(
  client: QueryClient,
  change: FilingRulePreviewInput,
  signal?: AbortSignal,
) {
  return parseResponse(
    folderPreviewSchema,
    await apiFetch(client, `${rulesUrl}/preview`, {
      method: 'POST',
      body: filingRulePreviewInputSchema.parse(change),
      signal,
    }),
  )
}

export async function createFilingRule(
  client: QueryClient,
  rule: FilingRuleCreate,
) {
  return parseResponse(
    filingRuleCreatedSchema,
    await apiFetch(client, rulesUrl, {
      method: 'POST',
      body: filingRuleCreateSchema.parse(rule),
    }),
  )
}

export async function saveRuleChange(client: QueryClient, change: RuleChange) {
  let createdId: number | null = null
  if ('create' in change) {
    const result = await createFilingRule(client, change.create)
    createdId = result.id
  } else if ('update' in change) {
    const { id, ...fields } = change.update
    await apiFetch(client, `${rulesUrl}/${id}`, {
      method: 'PATCH',
      body: filingRuleUpdateSchema.parse(fields),
    })
  } else {
    await apiFetch(client, `${rulesUrl}/${change.delete.id}`, {
      method: 'DELETE',
    })
  }
  await client.invalidateQueries({ queryKey: documentsKey })
  return createdId
}
