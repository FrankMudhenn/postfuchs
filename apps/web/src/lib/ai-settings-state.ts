import {
  aiSettingsConflictSchema,
  aiSettingsSchema,
  type AiProvider,
  type AiSettings,
} from '@postfuchs/shared'
import {
  useIsMutating,
  useMutationState,
  type QueryClient,
} from '@tanstack/react-query'
import i18n from 'i18next'
import { useCallback, useSyncExternalStore } from 'react'
import { aiSettingsOptions } from '@/lib/ai-settings'
import {
  acceptSettings,
  aiSettingsKey,
  isUnclear,
  startSettingsRequest,
  subscribeUnclear,
} from '@/lib/ai-settings-answers'
import { ApiError, apiFetch, errorMessage, parseResponse } from '@/lib/api'
import { documentsKey } from '@/lib/documents'

/**
 * What the AI settings page may promise (#297):
 * - confirmed: the shown answer is the newest, no write is open, and the
 *   last read worked;
 * - saving: at least one write is open, also one started before a page change;
 * - checking: a write ended without a usable answer and the read after it runs;
 * - unclear: the last read failed, and no newer answer came since.
 */
export type AiSettingsState = 'confirmed' | 'saving' | 'checking' | 'unclear'

/**
 * Every write on the AI settings has its own key below ['ai-settings']; a
 * control locks only while its own write runs, across page changes too.
 * Saving and deleting a key lock each other (see the key section).
 */
export const aiWriteKeys = {
  all: ['ai-settings'],
  automatic: ['ai-settings', 'automatic'],
  delay: ['ai-settings', 'delay'],
  provider: ['ai-settings', 'provider'],
  model: (provider: AiProvider) => ['ai-settings', 'model', provider],
  saveKey: (provider: AiProvider) => ['ai-settings', 'key', provider, 'save'],
  deleteKey: (provider: AiProvider) => [
    'ai-settings',
    'key',
    provider,
    'delete',
  ],
} as const

/** "Erneut versuchen" is no settings write: it does not count as saving. */
export const aiHoldRetryKey = ['ai-hold-retry'] as const

/** Reads after a write without a usable answer, per page. */
const checks = new WeakMap<
  QueryClient,
  { count: number; listeners: Set<() => void> }
>()

function checksOf(client: QueryClient) {
  let entry = checks.get(client)
  if (!entry) {
    entry = { count: 0, listeners: new Set() }
    checks.set(client, entry)
  }
  return entry
}

function changeChecks(client: QueryClient, by: number) {
  const entry = checksOf(client)
  entry.count += by
  for (const listener of entry.listeners) listener()
}

/**
 * Reads the settings now, also offline, and not by joining a read that
 * started before. The answer goes through the one acceptance point.
 */
export async function readSettings(client: QueryClient) {
  await client.cancelQueries({ queryKey: aiSettingsKey, exact: true })
  return client.fetchQuery({
    ...aiSettingsOptions(client),
    staleTime: 0,
    networkMode: 'always',
  })
}

/**
 * The read after a write without a usable answer; the page says "wird
 * geprüft" while it runs. Tells whether the shown state is confirmed now,
 * still unclear (an answer from another run of the server), or could not
 * be read.
 */
async function checkSettings(
  client: QueryClient,
): Promise<'known' | 'unclear' | 'failed'> {
  changeChecks(client, 1)
  try {
    await readSettings(client)
    return isUnclear(client) ? 'unclear' : 'known'
  } catch {
    return 'failed'
  } finally {
    changeChecks(client, -1)
  }
}

/** A write ended without a usable answer; the message says what is known now. */
export class UncertainWriteError extends Error {}

/** Whether a failed write may have reached the server. */
function mayHaveArrived(error: unknown) {
  // ApiError below 500: the server refused it, or it never went out
  // (status 0, e.g. offline). Everything else may have been applied.
  return !(error instanceof ApiError) || error.status >= 500
}

/**
 * Sends a write on the AI settings and takes its answer over through the
 * one acceptance point. Returns the answer and whether another change
 * overtook it; then the page shows that newer state instead.
 *
 * Without a usable answer (network, 5xx, an answer this page cannot read)
 * the settings are read again before the error is thrown. A conflict (409:
 * the key or the hold changed meanwhile) carries the state it was decided
 * on; it is taken over like any other answer.
 */
export async function writeSettings(
  client: QueryClient,
  path: string,
  options: { method: 'PATCH' | 'PUT' | 'DELETE' | 'POST'; body?: unknown },
  /** What is unclear without an answer, completing "Unklar, ob …". */
  outcome = i18n.t('ai:write.savedOutcome'),
): Promise<{ answer: AiSettings; overtaken: boolean; unconfirmed: boolean }> {
  const started = startSettingsRequest(client)
  let answer: AiSettings
  try {
    answer = parseResponse(
      aiSettingsSchema,
      await apiFetch(client, path, { ...options, includeErrorBody: true }),
    )
  } catch (error) {
    if (!mayHaveArrived(error)) {
      if (error instanceof ApiError && error.status === 409) {
        // The shown key or hold is outdated; the refusal names the state it
        // was decided on. Without it, the page reads again quietly.
        const conflict = aiSettingsConflictSchema.safeParse(error.cause)
        if (conflict.success) {
          acceptSettings(client, conflict.data.settings, started)
          // Letter states follow a key or policy changed meanwhile.
          void client.invalidateQueries({ queryKey: documentsKey })
        } else
          void client.invalidateQueries({
            queryKey: aiSettingsKey,
            exact: true,
          })
      }
      throw error
    }
    const checked = await checkSettings(client)
    throw new UncertainWriteError(
      checked === 'known'
        ? i18n.t('ai:write.outcomeKnown', { outcome })
        : checked === 'unclear'
          ? i18n.t('ai:write.outcomeUnclear', { outcome })
          : i18n.t('ai:write.outcomeFailed', { outcome }),
      { cause: error },
    )
  }
  const { accepted, settings } = acceptSettings(client, answer, started)
  // Letter states follow the key and the analysis policy at once.
  void client.invalidateQueries({ queryKey: documentsKey })
  // A read that left the server after this write may be shown instead, with
  // the same revision: then nothing was changed in between.
  return {
    answer,
    overtaken: !accepted && settings.revision !== answer.revision,
    // While unclear the answer says nothing about what holds now (#297).
    unconfirmed: isUnclear(client),
  }
}

/** Why a write failed: refused, or unclear whether it was applied. */
export function writeErrorMessage(error: unknown) {
  return error instanceof UncertainWriteError
    ? error.message
    : errorMessage(error)
}

/** The note after a failed write. */
export function writeFailureText(error: unknown) {
  return error instanceof UncertainWriteError
    ? error.message
    : i18n.t('ai:write.failed', { error: errorMessage(error) })
}

/** The note after a saved write: what holds now, but only when confirmed. */
export function savedText(
  result: { overtaken: boolean; unconfirmed: boolean },
  saved: string,
) {
  if (result.unconfirmed) return i18n.t('ai:write.unconfirmed')
  return result.overtaken ? i18n.t('ai:write.overtaken') : saved
}

function useUnclear(client: QueryClient) {
  const subscribe = useCallback(
    (listener: () => void) => subscribeUnclear(client, listener),
    [client],
  )
  return useSyncExternalStore(subscribe, () => isUnclear(client))
}

function useChecking(client: QueryClient) {
  const subscribe = useCallback(
    (listener: () => void) => {
      const { listeners } = checksOf(client)
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    [client],
  )
  return useSyncExternalStore(subscribe, () => checksOf(client).count > 0)
}

/**
 * The one state of the AI settings page; every promise on the page (and in
 * the hold notice on other pages) follows it.
 */
export function useAiSettingsState(client: QueryClient): AiSettingsState {
  const checking = useChecking(client)
  const unclear = useUnclear(client)
  const saving = useIsMutating({ mutationKey: aiWriteKeys.all }) > 0
  if (checking) return 'checking'
  // A failed read keeps the last data; any failed read counts, also one in
  // the background. Only a read started after it ends "unklar", no write
  // answer. A write of one control does not make the others known again:
  // until such a read arrives, they show nothing chosen.
  if (unclear) return 'unclear'
  if (saving) return 'saving'
  return 'confirmed'
}

/** Whether a write under this key runs, also one from before a page change. */
export function useWriting(mutationKey: readonly unknown[]) {
  return useIsMutating({ mutationKey: [...mutationKey] }) > 0
}

/** The value a running write under exactly this key sends, if one runs. */
export function useSendingValue<T>(mutationKey: readonly unknown[]) {
  const values = useMutationState({
    filters: { mutationKey: [...mutationKey], exact: true, status: 'pending' },
    select: (mutation) => mutation.state.variables as T,
  })
  return values.at(-1)
}
