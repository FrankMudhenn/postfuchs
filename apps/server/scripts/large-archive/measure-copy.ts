import {
  cp,
  lstat,
  mkdir,
  opendir,
  readdir,
  realpath,
  stat,
} from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import Database from 'better-sqlite3'
import { contains } from '../../src/config.js'
import { ArchiveError } from './run.js'

const databaseFile = 'postfuchs.sqlite'

export async function copyClosedArchive(
  source: string,
  target: string,
  signal?: AbortSignal,
) {
  const data = join(source, 'db')
  const database = join(data, databaseFile)
  async function closedDatabase() {
    if (
      !(await lstat(data)).isDirectory() ||
      (await readdir(data)).some((name) =>
        ['-wal', '-shm', '-journal'].some(
          (suffix) => name === databaseFile + suffix,
        ),
      )
    )
      throw new ArchiveError(
        'Schließe PostFuchs für diesen Bestand vor der Messung. Die Datenbank muss ohne SQLite-Nebendateien vorliegen.',
      )
    const file = await lstat(database, { bigint: true })
    if (!file.isFile())
      throw new ArchiveError(
        'Die Datenbankdatei fehlt oder ist keine normale Datei.',
      )
    return file
  }

  async function checkEntry(path: string) {
    signal?.throwIfAborted()
    const entry = await lstat(path)
    if (!entry.isDirectory() && !entry.isFile())
      throw new ArchiveError(
        'Der Bestand enthält eine Verknüpfung oder eine besondere Datei.',
      )
    return entry
  }

  async function checkTree(path: string) {
    if ((await checkEntry(path)).isDirectory()) {
      for await (const entry of await opendir(path))
        await checkTree(join(path, entry.name))
    }
  }

  const before = await closedDatabase()
  // Reject unsupported entries before cp can create the target directory.
  await checkTree(source)
  await cp(source, target, {
    recursive: true,
    errorOnExist: true,
    force: false,
    filter: async (path) => {
      await checkEntry(path)
      return true
    },
  })
  const after = await closedDatabase()
  if (
    before.ino !== after.ino ||
    before.dev !== after.dev ||
    before.size !== after.size ||
    before.ctimeNs !== after.ctimeNs
  )
    throw new ArchiveError(
      'Die Quelldatenbank wurde während der Kopie geändert.',
    )
}

export async function archiveMeasurementPaths(
  bestand: string,
  bericht: string,
  temporaryDirectory = process.env.TMPDIR,
) {
  const temp = await measurementTemp(temporaryDirectory)
  const source = await realpath(bestand)
  const output = await realpath(dirname(resolve(bericht)))
  if (contains(source, output) || contains(source, temp))
    throw new ArchiveError(
      'Bericht und temporäre Arbeitskopie müssen außerhalb des Quellbestands liegen.',
    )
  return { source, temp, reportPath: join(output, basename(bericht)) }
}

async function measurementTemp(path: string | undefined) {
  if (path && isAbsolute(path)) {
    const temp = await realpath(path).catch(() => undefined)
    if (temp && (await stat(temp).catch(() => undefined))?.isDirectory())
      return temp
  }
  throw new ArchiveError(
    'Setze TMPDIR auf ein vorhandenes absolutes Verzeichnis für die Arbeitskopie.',
  )
}

export async function prepareArchiveCopy(
  source: string,
  work: string,
  signal?: AbortSignal,
) {
  const copy = join(work, 'bestand')
  const started = performance.now()
  await copyClosedArchive(source, copy, signal)
  const copyMs = performance.now() - started
  const backupDir = join(work, 'sicherung')
  await mkdir(backupDir, { mode: 0o700 })
  const dataDir = join(copy, 'db')
  return {
    copyMs,
    backupDir,
    databasePath: join(dataDir, databaseFile),
    directories: {
      POSTFUCHS_SCAN_DIR: join(copy, 'scan'),
      POSTFUCHS_SCAN_PRIVATE_DIR: join(copy, 'scan-privat'),
      POSTFUCHS_ARCHIVE_DIR: join(copy, 'archiv'),
      POSTFUCHS_DATA_DIR: dataDir,
      POSTFUCHS_BACKUP_DIR: backupDir,
    },
  }
}

export function disableOutgoingServices(path: string) {
  const sqlite = new Database(path, { fileMustExist: true })
  try {
    // Older databases may lack a settings table. Startup applies migrations,
    // which create those tables without enabling any of the services.
    const tableExists = sqlite.prepare<[string]>(
      "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?",
    )
    // The enabled flag covers every backup target, including network shares.
    sqlite.transaction(() => {
      if (tableExists.get('ai_provider_settings'))
        sqlite.exec(
          'UPDATE ai_provider_settings SET encrypted_key = NULL, key_hint = NULL',
        )
      if (tableExists.get('backup_settings'))
        sqlite.exec('UPDATE backup_settings SET enabled = 0')
      if (tableExists.get('calendar_settings'))
        sqlite.exec('UPDATE calendar_settings SET enabled = 0')
    })()
  } finally {
    sqlite.close()
  }
}

export async function withMeasurementSignals<T>(
  message: string,
  run: (signal: AbortSignal) => Promise<T>,
) {
  const controller = new AbortController()
  const interrupt = () => controller.abort(new ArchiveError(message))
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const
  for (const signal of signals) process.on(signal, interrupt)
  try {
    const result = await run(controller.signal)
    controller.signal.throwIfAborted()
    return result
  } finally {
    for (const signal of signals) process.off(signal, interrupt)
  }
}

export function findArchiveUsername(sqlite: Database.Database) {
  return sqlite
    .prepare<[], string>(
      `
      SELECT username FROM user_account WHERE deleted_at IS NULL
      ORDER BY id LIMIT 1
    `,
    )
    .pluck()
    .get()
}
