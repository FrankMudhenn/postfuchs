import {
  aiCostOverviewSchema,
  aiModelListSchema,
  aiSettingsSchema,
  type AiProvider,
  type AiSettings,
} from '@postfuchs/shared'
import { queryOptions, type QueryClient } from '@tanstack/react-query'
import i18n from 'i18next'
import {
  acceptSettings,
  aiSettingsKey,
  readFailed,
  startSettingsRequest,
  storedSettings,
} from '@/lib/ai-settings-answers'
import { apiFetch, parseResponse } from '@/lib/api'
import { formatLocale } from '@/lib/i18n'

export { aiSettingsKey }

export const providerNames: Record<AiProvider, string> = {
  get anthropic() {
    return i18n.t('ai:providers.names.anthropic')
  },
  get openai() {
    return i18n.t('ai:providers.names.openai')
  },
}

/** Pages at the providers; they open in a new tab. */
export const providerLinks: Record<
  AiProvider,
  { keys: string; models: string; pricing: string }
> = {
  anthropic: {
    keys: 'https://platform.claude.com/settings/keys',
    models: 'https://platform.claude.com/docs/en/models/overview',
    pricing: 'https://platform.claude.com/docs/en/about-claude/pricing',
  },
  openai: {
    keys: 'https://platform.openai.com/api-keys',
    models: 'https://developers.openai.com/api/docs/models',
    pricing: 'https://developers.openai.com/api/docs/pricing',
  },
}

/**
 * The models the provider offers for the stored key. Asked again when the
 * key changes; the page works with the recommended models meanwhile.
 */
export function aiModelListOptions(
  client: QueryClient,
  provider: AiProvider,
  keyState: string,
) {
  return queryOptions({
    queryKey: ['ai-models', provider, keyState] as const,
    queryFn: async ({ signal }) =>
      parseResponse(
        aiModelListSchema,
        await apiFetch(client, `/api/settings/ai/models/${provider}`, {
          signal,
        }),
      ),
    retry: false,
    staleTime: 5 * 60 * 1000,
    // A page that stays open asks again when the server's list expires:
    // after a passing failure within a minute, otherwise after ten.
    refetchInterval: (query) =>
      query.state.data?.problem === 'failed' || query.state.status === 'error'
        ? 60 * 1000
        : 10 * 60 * 1000,
    refetchOnWindowFocus: false,
  })
}

export function aiSettingsOptions(client: QueryClient) {
  return queryOptions({
    queryKey: aiSettingsKey,
    // Every read goes through the one acceptance point (#297): an answer
    // older than the shown one leaves the shown one in place.
    queryFn: async ({ signal }) => {
      const started = startSettingsRequest(client)
      let answer: AiSettings
      try {
        answer = parseResponse(
          aiSettingsSchema,
          await apiFetch(client, '/api/settings/ai', { signal }),
        )
      } catch (error) {
        // A read this page called off tells nothing about the state.
        if (!signal.aborted) readFailed(client)
        throw error
      }
      return acceptSettings(client, answer, started, true).settings
    },
    structuralSharing: storedSettings(client),
    retry: false,
    // Another account may set the key, and a letter may fail on it at any
    // time; while something is wrong, look more often.
    refetchInterval: (query) =>
      query.state.data?.keyProblem ||
      query.state.data?.analysisHold ||
      !query.state.data?.analysisReady
        ? 15_000
        : 60_000,
  })
}

export function aiCostOverviewOptions(client: QueryClient) {
  return queryOptions({
    queryKey: ['ai-cost-overview'],
    queryFn: async ({ signal }) =>
      parseResponse(
        aiCostOverviewSchema,
        await apiFetch(client, '/api/settings/ai/costs', { signal }),
      ),
    retry: false,
  })
}

/** Letters that failed on the key, the balance or the model, in words. */
export function keyProblemText(
  keyProblem: AiSettings['keyProblem'],
  automatic: boolean,
) {
  if (!keyProblem) return null
  const reason = {
    auth: i18n.t('ai:keyProblem.reason.auth'),
    billing: i18n.t('ai:keyProblem.reason.billing'),
    model_unavailable: i18n.t('ai:keyProblem.reason.modelUnavailable'),
  }[keyProblem.code]
  const next = automatic
    ? i18n.t('ai:keyProblem.retryAutomatically')
    : i18n.t('ai:keyProblem.retryManually')
  return i18n.t('ai:keyProblem.summary', {
    count: keyProblem.documents,
    reason,
    next,
  })
}

/**
 * Why the analysis is held and what to do, in plain words (#64). The
 * provider's own message is never shown; only the fixed kind is known.
 */
export function analysisHoldText(
  { analysisHold, activeProvider, waitingDocuments }: AiSettings,
  automatic: boolean,
) {
  if (!analysisHold) return null
  const name = providerNames[activeProvider]
  const waiting =
    waitingDocuments === 0
      ? ''
      : i18n.t('ai:hold.waiting', { count: waitingDocuments })
  if (analysisHold.reason === 'billing') {
    const retry = automatic ? i18n.t('ai:hold.billingRetry') : ''
    return i18n.t('ai:hold.billing', { name, waiting, retry })
  }
  if (analysisHold.reason === 'request_interrupted')
    return i18n.t('ai:hold.requestInterrupted', { name, waiting })
  if (analysisHold.reason === 'receipt_unknown')
    return i18n.t('ai:hold.receiptUnknown', { name, waiting })
  const next = automatic
    ? i18n.t('ai:hold.changeModelAutomatically')
    : i18n.t('ai:hold.changeModelManually')
  return i18n.t('ai:hold.requestFormat', { name, waiting, next })
}

/** Why the active provider cannot analyse letters right now. */
export function missingKeyText(settings: AiSettings) {
  const name = providerNames[settings.activeProvider]
  return settings.providers[settings.activeProvider].keySource === 'unreadable'
    ? i18n.t('ai:key.unreadableForProvider', { name })
    : i18n.t('ai:key.missingForProvider', { name })
}

export function formatChange(change: { at: string; by: string | null }) {
  const date = new Date(change.at)
  const when = Number.isNaN(date.getTime())
    ? change.at
    : date.toLocaleString(formatLocale(), {
        dateStyle: 'medium',
        timeStyle: 'short',
      })
  return change.by ? i18n.t('ai:write.changeBy', { when, by: change.by }) : when
}
