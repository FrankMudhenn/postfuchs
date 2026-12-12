import type Database from 'better-sqlite3'
import type { FastifyBaseLogger } from 'fastify'

export function updatePlannerStatistics(sqlite: Database.Database): void {
  // Up to a million rows per index, SQLite counts every row for exact sqlite_stat1 values.
  // A non-zero limit omits sqlite_stat4 histograms, which led to slower sender-list plans.
  // Sampling with a smaller limit or mask bit 0x10 misjudges the skewed document_deleted_idx.
  sqlite.pragma('analysis_limit = 1000000')
  sqlite.pragma('optimize=0x10002')
}

export function startPlannerStatistics(
  sqlite: Database.Database,
  logger: Pick<FastifyBaseLogger, 'warn'>,
  intervalMs = 60 * 60 * 1000,
): () => void {
  const tick = () => {
    try {
      updatePlannerStatistics(sqlite)
    } catch (error) {
      logger.warn(
        {
          code: 'PLANNER_STATISTICS_FAILED',
          error: (error as { code?: unknown } | null | undefined)?.code,
        },
        'Die Abfragestatistik konnte nicht aktualisiert werden.',
      )
    }
  }
  tick()
  const timer = setInterval(tick, intervalMs)
  timer.unref()
  return () => clearInterval(timer)
}
