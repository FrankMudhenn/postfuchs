import {
  householdSettingsSchema,
  type HouseholdLanguage,
} from '@postfuchs/shared'
import { queryOptions, type QueryClient } from '@tanstack/react-query'
import { apiFetch, pageIsCurrent, parseResponse } from './api'

const householdPath = '/api/settings/household'
const householdKey = ['household-settings'] as const

export function householdSettingsOptions(client: QueryClient) {
  return queryOptions({
    queryKey: householdKey,
    queryFn: async ({ signal }) =>
      parseResponse(
        householdSettingsSchema,
        await apiFetch(client, householdPath, { signal }),
      ),
  })
}

export async function saveHouseholdLanguage(
  client: QueryClient,
  language: HouseholdLanguage,
) {
  const saved = parseResponse(
    householdSettingsSchema,
    await apiFetch(client, householdPath, {
      method: 'PUT',
      body: { language },
    }),
  )
  await client.cancelQueries({ queryKey: householdKey, exact: true })
  if (pageIsCurrent(client)) client.setQueryData(householdKey, saved)
}
