import {
  aiProviders,
  type AiCostOverview,
  type AiProvider,
  type AnalysisCost,
} from '@postfuchs/shared'
import { addDays, addMonths, localDaySql, localToday } from '../calendar.js'
import type { openDatabase } from '../database.js'
import { priceListAsOf, runCost, type RunUsage } from './prices.js'

type Sqlite = ReturnType<typeof openDatabase>['sqlite']

type StoredUsage = Omit<RunUsage, 'usagePartial'> & { usagePartial: 0 | 1 }

const usageColumns = `provider, model, input_tokens AS inputTokens,
  output_tokens AS outputTokens,
  cache_creation_input_tokens AS cacheCreationInputTokens,
  cache_read_input_tokens AS cacheReadInputTokens,
  usage_partial AS usagePartial`

function emptyCost(): AnalysisCost {
  return { knownMicroUsd: 0, unknownRuns: 0, runs: 0, pricedRuns: 0 }
}

function addRun(total: AnalysisCost, run: StoredUsage) {
  total.runs++
  const cost = runCost({ ...run, usagePartial: run.usagePartial === 1 })
  if (cost.kind === 'no_usage') return
  if (
    cost.kind === 'unknown' ||
    cost.microUsd > Number.MAX_SAFE_INTEGER - total.knownMicroUsd
  ) {
    total.unknownRuns++
    return
  }
  total.knownMicroUsd += cost.microUsd
  total.pricedRuns++
}

export function documentAnalysisCost(
  sqlite: Sqlite,
  documentId: number,
): AnalysisCost | null {
  const runs = sqlite
    .prepare<[number], StoredUsage>(
      `SELECT ${usageColumns} FROM analysis_run WHERE document_id = ?`,
    )
    .iterate(documentId)
  const total = emptyCost()
  for (const run of runs) addRun(total, run)
  return total.runs === 0 ? null : total
}

export function analysisCostOverview(
  sqlite: Sqlite,
  now: Date = new Date(),
): AiCostOverview {
  const currentMonth = localToday(now).slice(0, 7)
  const earliestDay = addMonths(`${currentMonth}-01`, -11)
  const earliestMonth = earliestDay.slice(0, 7)
  const earliestStart = `${addDays(earliestDay, -2)}T00:00:00.000Z`
  const monthSql = `substr(${localDaySql}(started_at), 1, 7)`
  // The cost belongs to the run even if its letter is now private, in the
  // trash or deleted for good (then its usage is in deleted_analysis_run).
  const runs = sqlite
    .prepare<
      [string, string, string, string, string, string, string, string],
      StoredUsage & { month: string }
    >(
      `SELECT ${usageColumns}, ${monthSql} AS month
       FROM analysis_run WHERE started_at >= ? AND ${monthSql} BETWEEN ? AND ?
       UNION ALL
       SELECT ${usageColumns}, month
       FROM deleted_analysis_run WHERE month BETWEEN ? AND ?
       UNION ALL
       -- Questions about the letters count with their provider.
       SELECT ${usageColumns}, ${monthSql} AS month
       FROM question_run WHERE started_at >= ? AND ${monthSql} BETWEEN ? AND ?`,
    )
    .iterate(
      earliestStart,
      earliestMonth,
      currentMonth,
      earliestMonth,
      currentMonth,
      earliestStart,
      earliestMonth,
      currentMonth,
    )

  const byMonth = new Map<string, Map<AiProvider, AnalysisCost>>()
  for (const run of runs) {
    let byProvider = byMonth.get(run.month)
    if (byProvider === undefined) {
      byProvider = new Map()
      byMonth.set(run.month, byProvider)
    }
    const provider = run.provider ?? 'anthropic'
    let total = byProvider.get(provider)
    if (total === undefined) {
      total = emptyCost()
      byProvider.set(provider, total)
    }
    addRun(total, run)
  }

  return {
    currency: 'USD',
    priceListAsOf,
    months: Array.from(byMonth, ([month, byProvider]) => ({
      month,
      providers: aiProviders.flatMap((provider) => {
        const total = byProvider.get(provider)
        return total === undefined ? [] : [{ provider, cost: total }]
      }),
    })).sort((a, b) => b.month.localeCompare(a.month)),
  }
}
