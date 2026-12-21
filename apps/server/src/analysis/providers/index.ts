import type { AiProvider } from '@postfuchs/shared'
import type {
  Answerer,
  Extractor,
  KeyCheckOutcome,
  ModelListOutcome,
  ProviderOptions,
} from '../provider.js'
import {
  checkAnthropicKey,
  createAnthropicAnswerer,
  createAnthropicExtractor,
  listAnthropicModels,
} from './anthropic.js'
import {
  checkOpenAiKey,
  createOpenAiAnswerer,
  createOpenAiExtractor,
  listOpenAiModels,
} from './openai.js'

const providers = {
  anthropic: {
    extractor: createAnthropicExtractor,
    answerer: createAnthropicAnswerer,
    check: checkAnthropicKey,
    list: listAnthropicModels,
  },
  openai: {
    extractor: createOpenAiExtractor,
    answerer: createOpenAiAnswerer,
    check: checkOpenAiKey,
    list: listOpenAiModels,
  },
} as const satisfies Record<
  AiProvider,
  {
    extractor: (options: ProviderOptions) => Extractor
    answerer: (options: ProviderOptions) => Answerer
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

export function createAnswerer(
  provider: AiProvider,
  options: ProviderOptions,
): Answerer {
  return providers[provider].answerer(options)
}
