import { randomInt } from 'node:crypto'
import { usernameSchema } from '@postfuchs/shared'
import {
  deleteAccountSessions,
  findAccount,
  updatePassword,
} from './auth/accounts.js'
import { hashPassword } from './auth/passwords.js'
import { ConfigError, loadConfig, type Config } from './config.js'
import { DataFileError } from './auth/secret.js'
import { DatabaseMigrationError, openDatabase } from './database.js'

const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
const unknownAccount =
  'Es wurde kein aktives Konto mit diesem Benutzernamen gefunden.'

class ResetPasswordError extends Error {}

export async function resetPassword(config: Config, username: string) {
  const parsed = usernameSchema.safeParse(username)
  if (!parsed.success) throw new ResetPasswordError(unknownAccount)

  const { db, sqlite } = openDatabase(config.dataDir)
  try {
    const account = findAccount(db, parsed.data)
    if (!account) throw new ResetPasswordError(unknownAccount)
    const password = Array.from(
      { length: 16 },
      () => alphabet[randomInt(alphabet.length)],
    ).join('')
    const passwordHash = await hashPassword(password)
    sqlite
      .transaction(() => {
        if (
          !updatePassword(db, account.id, passwordHash, undefined, Date.now())
        )
          throw new ResetPasswordError(unknownAccount)
        deleteAccountSessions(db, account.id)
      })
      .immediate()
    return password
  } finally {
    sqlite.close()
  }
}

if (import.meta.main) {
  process.umask(0o077)
  try {
    const username = process.argv[2]
    if (process.argv.length !== 3 || !username) {
      throw new ResetPasswordError('Bitte gib den Benutzernamen des Kontos an.')
    }
    const password = await resetPassword(loadConfig(), username)
    console.log(
      `Neues Passwort: ${password}\nBitte ändere das Passwort nach der Anmeldung.`,
    )
  } catch (error) {
    console.error(
      error instanceof ResetPasswordError ||
        error instanceof ConfigError ||
        error instanceof DatabaseMigrationError ||
        error instanceof DataFileError
        ? error.message
        : 'Das Passwort konnte nicht zurückgesetzt werden. Bitte prüfe die PostFuchs-Konfiguration.',
    )
    process.exitCode = 1
  }
}
