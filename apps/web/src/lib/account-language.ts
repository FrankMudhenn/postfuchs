import { accountLanguageSchema, type AccountLanguage } from '@postfuchs/shared'
import {
  queryOptions,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query'
import { useEffect, useLayoutEffect } from 'react'
import { apiFetch, pageIsCurrent, parseResponse } from './api'
import {
  detectLanguage,
  readAccountLanguageMirror,
  readAccountLanguageOwner,
  saveAccountLanguageMirror,
  saveAccountLanguageOwner,
  saveDeviceLanguage,
  setLanguage,
} from './i18n'

const accountLanguagePath = '/api/account/language'
export const accountLanguageKey = ['account-language'] as const

export function accountLanguageOptions(client: QueryClient) {
  return queryOptions({
    queryKey: accountLanguageKey,
    queryFn: async ({ signal }) =>
      parseResponse(
        accountLanguageSchema,
        await apiFetch(client, accountLanguagePath, { signal }),
      ),
  })
}

export function useAccountLanguage(accountId: number | null) {
  const client = useQueryClient()
  const signedIn = accountId !== null
  const query = useQuery({
    ...accountLanguageOptions(client),
    enabled: signedIn,
  })
  const language = query.data?.language

  // The mirror shows the last account's choice before its request returns.
  // For another account it is dropped before the first paint.
  useLayoutEffect(() => {
    if (accountId === null || readAccountLanguageMirror() === null) return
    const owner = readAccountLanguageOwner()
    if (owner === null || owner === String(accountId)) return
    saveAccountLanguageMirror(null)
    void setLanguage(detectLanguage()).catch(() => undefined)
  }, [accountId])

  useEffect(() => {
    if (accountId === null || language === undefined) return
    saveAccountLanguageOwner(accountId)
    // Keep the current interface if a translation bundle cannot be loaded.
    void applyAccountLanguage(language).catch(() => undefined)
  }, [accountId, language])

  return query
}

export async function applyAccountLanguage(
  language: AccountLanguage['language'],
) {
  saveAccountLanguageMirror(language)
  await setLanguage(language ?? detectLanguage())
}

export async function saveAccountLanguage(
  client: QueryClient,
  language: AccountLanguage['language'],
) {
  const answer = await apiFetch(client, accountLanguagePath, {
    method: 'PUT',
    body: { language },
  })
  const saved = parseResponse(accountLanguageSchema, answer)
  await client.cancelQueries({ queryKey: accountLanguageKey, exact: true })
  if (!pageIsCurrent(client)) return
  try {
    if (saved.language === null) saveDeviceLanguage(null)
    await applyAccountLanguage(saved.language)
  } finally {
    if (pageIsCurrent(client)) client.setQueryData(accountLanguageKey, saved)
  }
}
