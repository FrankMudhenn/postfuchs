import { join } from 'node:path'
import Database from 'better-sqlite3'
import { onTestFinished } from 'vitest'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { tempEnvironment } from './fixtures.js'

/** Starts an isolated app with a test clock and opens SQLite for seeding. */
export async function startTestApp(now: () => Date) {
  const config = loadConfig(tempEnvironment())
  const app = buildApp(config, { enabled: false }, { now })
  onTestFinished(() => app.close())
  await app.ready()
  const sqlite = new Database(join(config.dataDir, 'postfuchs.sqlite'))
  onTestFinished(() => {
    sqlite.close()
  })
  return { config, app, sqlite }
}

/** Reads the revision of a seeded letter, including one in the trash. */
export function readAnalysisRevision(sqlite: Database.Database, id: number) {
  return sqlite
    .prepare<[number], { analysis_revision: number }>(
      'SELECT analysis_revision FROM document WHERE id = ?',
    )
    .get(id)!.analysis_revision
}
