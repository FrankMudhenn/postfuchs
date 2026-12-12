// Invented accounts for the browser tests. Every account has the password
// "Erfundenes-Testpasswort-1" (Argon2id hash below, computed once with the
// argon2 package). Each test file signs in with its own account, because the
// login limit counts attempts per account name and client.
const passwordHash =
  '$argon2id$v=19$m=65536,t=3,p=4$rp7jNQUS8TYmUGzPhsAKqA$wLRvIBV4lsobDKp6/FK0hdrexdw2OV1wh0HRbPRf96w'

export const testPassword = 'Erfundenes-Testpasswort-1'

export const testAccounts = {
  startseite: 'Startseite.Test',
  anmeldung: 'Anmeldung.Test',
  konten: 'Konten.Test',
  einstellungen: 'Einstellungen.Test',
  eingang: 'Eingang.Test',
  scanner: 'Scanner.Test',
  speicher: 'Speicher.Test',
  sprache: 'Sprache.Test',
  spracheGeraet: 'Sprache.Geraet',
  fuchs: 'Fuchs.Test',
  // Only for wrong-password attempts, so they never slow down the other tests.
  fehlversuch: 'Fehlversuch.Test',
}

export function seedTestAccount(sqlite, username, displayName = username) {
  return sqlite
    .prepare(
      'INSERT INTO user_account (username, display_name, password_hash) VALUES (?, ?, ?)',
    )
    .run(username.toLowerCase(), displayName, passwordHash).lastInsertRowid
}

export const konten = {
  name: 'konten',
  run(sqlite) {
    sqlite.transaction(() => {
      for (const displayName of Object.values(testAccounts)) {
        seedTestAccount(sqlite, displayName)
      }
    })()
  },
}
