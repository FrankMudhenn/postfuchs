import type { AiProvider } from '@postfuchs/shared'

/**
 * Estimated cost of analysis runs (#38), from the tokens each run used and a
 * hand-maintained price list. Nothing is fetched from the network: when a
 * provider changes its prices, this list is updated by hand together with
 * `priceListAsOf`.
 *
 * Amounts are whole micro-dollars (1 USD = 1,000,000), in the provider's
 * currency (USD), never converted. Prices are micro-dollars per million
 * tokens, so a run costs sum(tokens * price) / 1,000,000 micro-dollars; that
 * product is computed exactly (BigInt) and rounded half up once per run.
 *
 * A model that is not listed, or a run whose price the list cannot settle,
 * has an unknown cost, never a guessed one.
 */
export const priceListAsOf = '2026-11-28'

/** Micro-dollars per million tokens; null: the provider names no price. */
interface Rates {
  input: number
  cacheWrite: number | null
  cacheRead: number
  output: number
}

interface ModelPrice {
  standard: Rates
  /**
   * Higher prices for long prompts. A prompt longer than `above` tokens pays
   * `rates`; one longer than `standardUpTo` but not above `above` cannot be
   * placed with certainty and has an unknown cost.
   */
  long?: { standardUpTo: number; above: number; rates: Rates }
}

const usd = (dollars: number) => Math.round(dollars * 1_000_000)

/**
 * Anthropic, standard (global) API prices, "Model pricing" table at
 * https://platform.claude.com/docs/en/about-claude/pricing, read 2026-11-28.
 * Cache writes are priced as 5-minute writes, the default lifetime; the
 * analysis request sets no cache_control, no inference_geo and no fast mode.
 * Claude Haiku 5.5: "a request whose prompt is over 100,000 tokens pays
 * higher prices"; the prompt counts input, cache reads and cache writes.
 */
const anthropicPrices: Record<string, ModelPrice> = {
  'claude-opus-5-5': {
    standard: {
      input: usd(4),
      cacheWrite: usd(5),
      cacheRead: usd(0.2),
      output: usd(20),
    },
  },
  'claude-sonnet-5-5': {
    standard: {
      input: usd(2),
      cacheWrite: usd(2.5),
      cacheRead: usd(0.1),
      output: usd(10),
    },
  },
  'claude-haiku-5-5': {
    standard: {
      input: usd(0.1),
      cacheWrite: usd(0.125),
      cacheRead: usd(0.01),
      output: usd(0.5),
    },
    long: {
      standardUpTo: 100_000,
      above: 100_000,
      rates: {
        input: usd(0.5),
        cacheWrite: usd(0.625),
        cacheRead: usd(0.05),
        output: usd(2.5),
      },
    },
  },
}

/**
 * OpenAI, Standard tier, short and long context, text tokens, at
 * https://developers.openai.com/api/docs/pricing, read 2026-11-28. OpenAI
 * charges no separate cache writes. "Long context is >272K input tokens": it
 * is not stated whether K means 1,000 or 1,024, so prompts between 272,000
 * and 278,528 tokens have an unknown cost.
 */
const openAiLong = { standardUpTo: 272_000, above: 272 * 1024 }
const openAiPrices: Record<string, ModelPrice> = {
  'gpt-6.2-astra': {
    standard: {
      input: usd(8),
      cacheWrite: null,
      cacheRead: usd(0.4),
      output: usd(40),
    },
    long: {
      ...openAiLong,
      rates: {
        input: usd(16),
        cacheWrite: null,
        cacheRead: usd(0.8),
        output: usd(60),
      },
    },
  },
  'gpt-6.2-sol': {
    standard: {
      input: usd(2),
      cacheWrite: null,
      cacheRead: usd(0.1),
      output: usd(10),
    },
    long: {
      ...openAiLong,
      rates: {
        input: usd(4),
        cacheWrite: null,
        cacheRead: usd(0.2),
        output: usd(15),
      },
    },
  },
  'gpt-6.1-terra': {
    standard: {
      input: usd(1),
      cacheWrite: null,
      cacheRead: usd(0.05),
      output: usd(5),
    },
    long: {
      ...openAiLong,
      rates: {
        input: usd(2),
        cacheWrite: null,
        cacheRead: usd(0.1),
        output: usd(7.5),
      },
    },
  },
  'gpt-6-luna': {
    standard: {
      input: usd(0.1),
      cacheWrite: null,
      cacheRead: usd(0.01),
      output: usd(0.5),
    },
    long: {
      ...openAiLong,
      rates: {
        input: usd(0.2),
        cacheWrite: null,
        cacheRead: usd(0.02),
        output: usd(0.75),
      },
    },
  },
}

/**
 * The listed price of a model as the provider reported it in its answer.
 * Both providers may answer with a dated snapshot of the model
 * ("gpt-6.2-sol-2026-11-17", "claude-sonnet-5-5-20261101"); their price
 * lists name the model, and a snapshot is billed as the model itself.
 */
function priceOf(provider: AiProvider, model: string): ModelPrice | undefined {
  if (provider === 'anthropic') {
    const base = model.replace(/-\d{8}$/u, '')
    return Object.hasOwn(anthropicPrices, base)
      ? anthropicPrices[base]
      : undefined
  }
  const base = model.replace(/-\d{4}-\d{2}-\d{2}$/u, '')
  return Object.hasOwn(openAiPrices, base) ? openAiPrices[base] : undefined
}

export interface RunUsage {
  /** Null on runs from before providers were recorded: those were Anthropic. */
  provider: AiProvider | null
  model: string | null
  inputTokens: number | null
  outputTokens: number | null
  cacheCreationInputTokens: number | null
  cacheReadInputTokens: number | null
  /**
   * The counts do not cover everything the provider may bill for the run
   * (a fallback model ran, or a refusal whose billing depends on its kind).
   */
  usagePartial: boolean
}

export type RunCost =
  /** The run never reached analysis at the provider. */
  | { kind: 'no_usage' }
  | { kind: 'known'; microUsd: number }
  | { kind: 'unknown' }

const isCount = (value: number) => Number.isSafeInteger(value) && value >= 0

export function runCost(run: RunUsage): RunCost {
  if (run.usagePartial) return { kind: 'unknown' }
  if (run.inputTokens === null && run.outputTokens === null)
    return { kind: 'no_usage' }
  // Only one of the two main counts: never price the missing one as zero.
  if (run.inputTokens === null || run.outputTokens === null)
    return { kind: 'unknown' }
  const provider = run.provider ?? 'anthropic'
  const price = run.model === null ? undefined : priceOf(provider, run.model)
  const input = run.inputTokens ?? 0
  const output = run.outputTokens ?? 0
  const cacheWrite = run.cacheCreationInputTokens ?? 0
  const cacheRead = run.cacheReadInputTokens ?? 0
  if (
    price === undefined ||
    ![input, output, cacheWrite, cacheRead].every(isCount)
  )
    return { kind: 'unknown' }

  // Anthropic reports uncached input, cache writes and cache reads apart;
  // OpenAI's input tokens include the cached ones.
  let uncached: number
  let prompt: number
  if (provider === 'anthropic') {
    uncached = input
    prompt = input + cacheWrite + cacheRead
  } else {
    if (cacheRead > input) return { kind: 'unknown' }
    uncached = input - cacheRead
    prompt = input
  }

  let rates = price.standard
  if (price.long !== undefined && prompt > price.long.standardUpTo) {
    if (prompt <= price.long.above) return { kind: 'unknown' }
    rates = price.long.rates
  }
  if (cacheWrite > 0 && rates.cacheWrite === null) return { kind: 'unknown' }

  const picoUsd =
    BigInt(uncached) * BigInt(rates.input) +
    BigInt(cacheWrite) * BigInt(rates.cacheWrite ?? 0) +
    BigInt(cacheRead) * BigInt(rates.cacheRead) +
    BigInt(output) * BigInt(rates.output)
  const microUsd = (picoUsd + 500_000n) / 1_000_000n
  if (microUsd > BigInt(Number.MAX_SAFE_INTEGER)) return { kind: 'unknown' }
  return { kind: 'known', microUsd: Number(microUsd) }
}
