import { createHmac, randomBytes } from 'node:crypto'
import {
  aiModelSchema,
  maxListedAiModels,
  recommendedAiModels,
  type AiModelList,
  type AiProvider,
} from '@postfuchs/shared'
import { modelListTimeoutMs, type ProviderFetch } from '../analysis/provider.js'
import { listProviderModels } from '../analysis/providers/index.js'
import type { Secret } from '../config.js'
import type { AiSettingsStore } from './ai-settings.js'

/**
 * A list, or the provider's refusal of the key, is kept this long; a request
 * that failed on the way is asked again sooner.
 */
export const modelListTtlMs = 10 * 60 * 1000
export const failedModelListTtlMs = 60 * 1000

interface Options {
  aiSettings: AiSettingsStore
  fetch?: ProviderFetch
  now?: () => number
  /** How long the provider may take for the whole list. */
  timeoutMs?: number
}

/**
 * The provider's answer is outside input: only names that are valid model
 * names are kept, each once, at most `maxListedAiModels`, the recommended
 * models first.
 */
export function selectModels(provider: AiProvider, ids: string[]) {
  const valid = new Set<string>()
  for (const id of ids) {
    const parsed = aiModelSchema.safeParse(id)
    if (parsed.success && parsed.data === id) valid.add(id)
  }
  const recommended: string[] = recommendedAiModels[provider]
    .map(({ id }) => id)
    .filter((id) => valid.has(id))
  const others = [...valid].filter((id) => !recommended.includes(id))
  return [...recommended, ...others].slice(0, maxListedAiModels)
}

/**
 * Asks the provider which models the stored key may use. The key never
 * leaves the server: the page receives model names only. A list is shared by
 * all accounts and kept for a while, and requests running at the same time
 * share one request to the provider.
 */
export function createModelLists({
  aiSettings,
  fetch,
  now = () => Date.now(),
  timeoutMs = modelListTimeoutMs,
}: Options) {
  interface Entry {
    state: string
    expiresAt: number
    list: Promise<AiModelList>
  }
  const entries = new Map<AiProvider, Entry>()
  const failed: AiModelList = { models: [], problem: 'failed' }
  // Tells keys apart without keeping a hash that could confirm a guessed key.
  const salt = randomBytes(32)

  async function load(
    provider: AiProvider,
    apiKey: Secret,
  ): Promise<AiModelList> {
    const outcome = await listProviderModels(
      provider,
      { apiKey, fetch },
      AbortSignal.timeout(timeoutMs),
    )
    if (outcome.failure === undefined)
      return { models: selectModels(provider, outcome.models), problem: null }
    switch (outcome.failure) {
      case 'auth':
      case 'no_permission':
        return { models: [], problem: 'rejected' }
      default:
        return failed
    }
  }

  return {
    get(provider: AiProvider): Promise<AiModelList> {
      const resolved = aiSettings.resolve(provider)
      if (!resolved) {
        entries.delete(provider)
        return Promise.resolve({
          models: [],
          problem:
            aiSettings.keySource(provider) === 'unreadable'
              ? 'unreadable'
              : 'no_key',
        })
      }
      // Identifies the key without keeping it: a new key gets a new list.
      const state = createHmac('sha256', salt)
        .update(`${provider}\0${resolved.apiKey.reveal()}`)
        .digest('hex')
      const cached = entries.get(provider)
      if (cached && cached.state === state && cached.expiresAt > now())
        return cached.list
      const entry: Entry = {
        state,
        expiresAt: now() + modelListTtlMs,
        list: Promise.resolve(failed),
      }
      entry.list = load(provider, resolved.apiKey)
        .catch(() => failed)
        .then((list) => {
          if (list.problem === 'failed')
            entry.expiresAt = now() + failedModelListTtlMs
          return list
        })
      entries.set(provider, entry)
      return entry.list
    },
  }
}
