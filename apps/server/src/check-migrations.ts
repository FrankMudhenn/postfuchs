// Checks whether a database file can be continued by this version: the
// migrations recorded in it must be the first ones of this version (#162).
// Opens the file read-only and changes nothing, so it can check a copy of a
// running household's database before an update is installed.
import { existsSync, readFileSync } from 'node:fs'
import Database from 'better-sqlite3'
import { migrationHistory } from './database.js'

/**
 * Opens the file without writing next to it. A cleanly closed database in
 * WAL mode has no -wal file, yet SQLite would create -wal and -shm files to
 * read it (and fail in a read-only directory): it is read into memory
 * instead, marked as a rollback-journal database there (bytes 18 and 19 of
 * the header).
 */
function openCopy(file: string) {
  const bytes = readFileSync(file)
  if (bytes.length >= 20 && bytes[18] === 2 && bytes[19] === 2) {
    bytes[18] = 1
    bytes[19] = 1
  }
  return new Database(bytes, { readonly: true })
}

function main(args: string[]) {
  if (args.length !== 1 || args[0]?.startsWith('-')) {
    console.error(
      'Aufruf: node apps/server/dist/check-migrations.js <Pfad zur postfuchs.sqlite>',
    )
    return 2
  }
  const file = args[0] as string
  if (!existsSync(file)) {
    console.error(`Die Datei ${file} gibt es nicht.`)
    return 2
  }
  // A -wal file holds changes not yet in the file: the copy was taken from
  // a running PostFuchs. Reading it would need SQLite's files next to it.
  if (existsSync(`${file}-wal`)) {
    console.error(
      'Neben der Datei liegt eine -wal-Datei: Die Kopie stammt aus einem laufenden PostFuchs und ist vielleicht nicht vollständig. Stoppe PostFuchs, kopiere die Datenbank und prüfe die Kopie.',
    )
    return 2
  }
  let sqlite: Database.Database
  try {
    sqlite = openCopy(file)
  } catch (error) {
    console.error(
      `Die Datei ließ sich nicht lesend öffnen: ${(error as Error).message}`,
    )
    return 2
  }
  try {
    // The same judgement as at the start of PostFuchs (openDatabase).
    const { problem, applied, known } = migrationHistory(sqlite)
    if (problem !== null) {
      console.error(`Passt nicht: ${problem}`)
      return 1
    }
    console.log(
      applied === known
        ? `Passt: Alle ${known} Migrationen dieser Fassung sind eingetragen, unverändert.`
        : `Passt: ${applied} von ${known} Migrationen dieser Fassung sind eingetragen, unverändert. Beim nächsten Start spielt PostFuchs die übrigen ${known - applied} ein.`,
    )
    return 0
  } catch (error) {
    console.error(
      `Die Datei ließ sich nicht prüfen: ${(error as Error).message}`,
    )
    return 2
  } finally {
    sqlite.close()
  }
}

process.exitCode = main(process.argv.slice(2))
