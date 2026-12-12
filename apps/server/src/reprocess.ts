import { setTimeZone } from './calendar.js'
import { ConfigError, loadConfig } from './config.js'
import { DataFileError } from './auth/secret.js'
import { DatabaseMigrationError, openDatabase } from './database.js'
import { loadDevelopmentEnvironment } from './dev-environment.js'
import { reprocessDocument } from './ingestion/processor.js'

function main(args: string[]) {
  const development = args[0] === '--dev'
  const ids = development ? args.slice(1) : args
  const id = Number(ids[0])
  if (
    ids.length !== 1 ||
    !/^\d+$/u.test(ids[0] ?? '') ||
    !Number.isSafeInteger(id) ||
    id < 1
  ) {
    console.error('Bitte eine gültige Dokument-ID angeben.')
    return 1
  }

  if (development) {
    try {
      loadDevelopmentEnvironment(false)
    } catch (error) {
      console.error((error as Error).message)
      return 1
    }
  }

  try {
    const { dataDir, timeZone } = loadConfig()
    setTimeZone(timeZone)
    const { db, sqlite } = openDatabase(dataDir)
    try {
      const result = reprocessDocument(db, id)
      if (result === 'not-found') {
        console.error(`Dokument ${id} wurde nicht gefunden.`)
        return 1
      }
      if (result === 'running') {
        console.error(
          `Dokument ${id} wird gerade verarbeitet. Bitte später erneut versuchen.`,
        )
        return 1
      }
      if (result === 'held' || result === 'reset-held') {
        console.error(
          result === 'reset-held'
            ? `Der Fehler von Dokument ${id} wurde zurückgesetzt, aber der Brief ist wegen seiner Seitenzahl angehalten. Wähle am Brief „Trotzdem verarbeiten“.`
            : `Dokument ${id} ist wegen seiner Seitenzahl angehalten. Wähle am Brief „Trotzdem verarbeiten“.`,
        )
        return 1
      }
      console.log(`Dokument ${id} wurde erneut zur Texterkennung vorgemerkt.`)
      return 0
    } finally {
      sqlite.close()
    }
  } catch (error) {
    console.error(
      error instanceof ConfigError ||
        error instanceof DatabaseMigrationError ||
        error instanceof DataFileError
        ? error.message
        : 'Das Dokument konnte nicht erneut zur Texterkennung vorgemerkt werden.',
    )
    return 1
  }
}

// This command may create the database and WAL files.
process.umask(0o077)
process.exitCode = main(process.argv.slice(2))
