// Lists payments that an older copy rule set to "ersetzt" although they are
// open claims (#75), e.g. a yearly notice over the same amount as the paid
// notice of the year before. Changes nothing unless called with --anwenden.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import {
  applyPlannedChanges,
  findMixedCases,
  findWronglySuperseded,
  plannedChanges,
} from './analysis/copy-check.js'
import { DataFileError } from './auth/secret.js'
import { setTimeZone } from './calendar.js'
import { ConfigError, loadConfig } from './config.js'
import {
  DatabaseMigrationError,
  isDatabaseCurrent,
  openDatabase,
} from './database.js'
import { loadDevelopmentEnvironment } from './dev-environment.js'

function amount(cents: number, currency: string) {
  const euros = Math.floor(Math.abs(cents) / 100)
  const rest = String(Math.abs(cents) % 100).padStart(2, '0')
  return `${cents < 0 ? '-' : ''}${euros},${rest} ${currency}`
}

async function main(args: string[]) {
  const development = args.includes('--dev')
  const apply = args.includes('--anwenden')
  const unknown = args.filter((arg) => arg !== '--dev' && arg !== '--anwenden')
  if (unknown.length > 0) {
    console.error('Erlaubt sind nur --anwenden (und --dev in der Entwicklung).')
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
    // Only an existing database on the state of this version: a report
    // never creates or migrates one.
    if (!existsSync(join(dataDir, 'postfuchs.sqlite'))) {
      console.error(
        'Im Datenordner liegt keine Datenbank. Läuft der Befehl im richtigen Container?',
      )
      return 1
    }
    if (!isDatabaseCurrent(dataDir)) {
      console.error(
        'Die Datenbank passt nicht zu dieser Fassung von PostFuchs (sie ist älter oder neuer). Starte zuerst PostFuchs in dieser Fassung und ruf den Befehl danach im selben Container auf.',
      )
      return 1
    }
    const { db, sqlite } = openDatabase(dataDir)
    try {
      const mixed = findMixedCases(db)
      if (mixed.length > 0) {
        console.log(
          `${mixed.length} Vorgang/Vorgänge enthalten mehrere eigene Forderungen (z. B. mehrere Jahre eines Bescheids). Dort kann nur die neueste offen sein. Lass in der Ablage die neueren Briefe „Neu analysieren“; sie bekommen dann eigene Vorgänge:`,
        )
        for (const { caseId, letters, byHand } of mixed)
          console.log(
            `- Vorgang ${caseId}${byHand ? ' (von dir angelegt oder zugeordnet: „Neu analysieren“ ändert ihn nicht, ordne die Briefe in der Ablage von Hand zu)' : ''}: ${letters
              .map(
                ({ documentId, letterDate }) =>
                  `Brief ${documentId} vom ${letterDate} (/ablage/${documentId})`,
              )
              .join(', ')}`,
          )
      }
      const found = findWronglySuperseded(db)
      if (found.length === 0) {
        console.log('Keine Zahlung steht zu Unrecht auf „ersetzt“.')
        return 0
      }
      console.log(
        `${found.length} Zahlung(en) stehen auf „ersetzt“, wären nach den aktuellen Regeln aber offen:`,
      )
      for (const row of found)
        console.log(
          `- Zahlung ${row.paymentId}: ${amount(row.amountCents, row.currency)}, Brief ${row.documentId} vom ${row.letterDate}, Vorgang ${row.caseId} (/zu-erledigen/${row.paymentId})`,
        )
      if (!apply) {
        console.log(
          'Nichts wurde geändert. Prüf die Briefe in der Ablage; mit --anwenden werden genau diese Vorgänge neu berechnet und die Zahlungen offen.',
        )
        return 0
      }
      // Show everything recomputing these cases would change, then ask.
      const caseIds = [...new Set(found.map((row) => row.caseId))]
      console.log('Beim Neuberechnen dieser Vorgänge ändert sich genau das:')
      const shown = plannedChanges(db, caseIds)
      for (const change of shown)
        console.log(
          `- Zahlung ${change.paymentId} (Vorgang ${change.caseId}): ${change.from} → ${change.to}`,
        )
      console.log(
        'Vorgänge mit einer wieder offenen Zahlung gelten danach wieder als offen. Von dir erledigte Zahlungen („bezahlt“, „nicht zu bezahlen“) bleiben, wie sie sind.',
      )
      const prompt = createInterface({
        input: process.stdin,
        output: process.stdout,
      })
      const answer = await prompt
        .question('Zum Anwenden „ja“ eintippen: ')
        .catch(() => '')
      prompt.close()
      if (answer.trim().toLowerCase() !== 'ja') {
        console.log('Abgebrochen, nichts wurde geändert.')
        return 1
      }
      if (applyPlannedChanges(db, caseIds, shown) === 'changed') {
        console.log(
          'Inzwischen hat sich etwas geändert (z. B. wurde ein Brief ausgewertet). Nichts wurde geändert; bitte den Befehl erneut starten.',
        )
        return 1
      }
      console.log(
        'Die Vorgänge wurden neu berechnet; die Zahlungen stehen jetzt unter „Zu erledigen“.',
      )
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
        : 'Die Prüfung konnte nicht ausgeführt werden.',
    )
    return 1
  }
}

// This command may create the database and WAL files.
process.umask(0o077)
process.exitCode = await main(process.argv.slice(2))
