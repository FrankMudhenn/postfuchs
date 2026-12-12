import type { AiProvider } from '@postfuchs/shared'
import type {
  Extractor,
  KeyCheckOutcome,
  ModelListOutcome,
  ProviderOptions,
} from '../provider.js'
import {
  checkAnthropicKey,
  createAnthropicExtractor,
  listAnthropicModels,
} from './anthropic.js'
import {
  checkOpenAiKey,
  createOpenAiExtractor,
  listOpenAiModels,
} from './openai.js'

const providers = {
  anthropic: {
    extractor: createAnthropicExtractor,
    check: checkAnthropicKey,
    list: listAnthropicModels,
  },
  openai: {
    extractor: createOpenAiExtractor,
    check: checkOpenAiKey,
    list: listOpenAiModels,
  },
} as const satisfies Record<
  AiProvider,
  {
    extractor: (options: ProviderOptions) => Extractor
    check: (
      options: ProviderOptions,
      signal?: AbortSignal,
    ) => Promise<KeyCheckOutcome>
    list: (
      options: Omit<ProviderOptions, 'model'>,
      signal?: AbortSignal,
    ) => Promise<ModelListOutcome>
  }
>

export function createExtractor(
  provider: AiProvider,
  options: ProviderOptions,
): Extractor {
  return providers[provider].extractor(options)
}

export function checkProviderKey(
  provider: AiProvider,
  options: ProviderOptions,
  signal?: AbortSignal,
): Promise<KeyCheckOutcome> {
  return providers[provider].check(options, signal)
}

export function listProviderModels(
  provider: AiProvider,
  options: Omit<ProviderOptions, 'model'>,
  signal?: AbortSignal,
): Promise<ModelListOutcome> {
  return providers[provider].list(options, signal)
}
