import { buildApp } from './app.js'
import { ConfigError, loadConfig } from './config.js'
import { DataFileError } from './auth/secret.js'
import { DatabaseMigrationError } from './database.js'
import { HandoverError } from './ingestion/handover.js'
import { ArchiveInUseError, ArchiveLockError } from './ingestion/lock.js'

// Files PostFuchs creates (database, WAL files, archive copies) hold letter
// content, so they are readable by the PostFuchs user only.
process.umask(0o077)

let app: ReturnType<typeof buildApp> | undefined

try {
  const config = loadConfig()
  const testTime =
    config.nodeEnv === 'test' ? process.env.POSTFUCHS_E2E_TIME : undefined
  app = buildApp(config, undefined, {
    now: testTime ? () => new Date(testTime) : undefined,
  })
  await app.listen({ port: config.port, host: config.host })
} catch (error) {
  // buildApp wraps database errors; this one explains itself.
  const explained =
    findCause(error, DatabaseMigrationError) ?? findCause(error, DataFileError)
  const message = explained
    ? explained.message
    : error instanceof ConfigError ||
        error instanceof ArchiveInUseError ||
        error instanceof ArchiveLockError ||
        error instanceof HandoverError
      ? error.message
      : app === undefined
        ? 'PostFuchs konnte nicht eingerichtet werden. Bitte die Datenbankkonfiguration prüfen.'
        : 'PostFuchs konnte den Server nicht starten. Bitte POSTFUCHS_HOST und POSTFUCHS_PORT prüfen.'
  // Only the error code (e.g. EADDRINUSE, SQLITE_CANTOPEN) is printed; messages may contain paths or data.
  const code = errorCode(error)
  console.error(
    code === undefined ? message : `${message} (Fehlercode: ${code})`,
  )
  process.exitCode = 1
  await app?.close().catch(() => {
    console.error('PostFuchs konnte nicht ordnungsgemäß beendet werden.')
  })
}

function findCause<T extends Error>(
  error: unknown,
  type: new (...args: never[]) => T,
): T | undefined {
  for (let current = error; current instanceof Error; current = current.cause) {
    if (current instanceof type) return current
  }
  return undefined
}

function errorCode(error: unknown): string | undefined {
  for (let current = error; current instanceof Error; current = current.cause) {
    if ('code' in current && typeof current.code === 'string')
      return current.code
  }
  return undefined
}

if (app && !process.exitCode) {
  const shutdown = async () => {
    try {
      await app.close()
    } catch {
      console.error('PostFuchs konnte nicht ordnungsgemäß beendet werden.')
      process.exitCode = 1
    }
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
}
