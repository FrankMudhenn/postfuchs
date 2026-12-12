import { chmodSync, closeSync, lstatSync, openSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { archiveLockName } from './archive.js'
import { errorCode } from './errors.js'

/**
 * The lock in the data folder (#157). A different name than the archive
 * lock, so both can be held when the two folders are the same.
 */
export const dataLockName = '.postfuchs-data-lock.sqlite'

type LockedFolder = 'archive' | 'data'

export class ArchiveInUseError extends Error {
  constructor(folder: LockedFolder = 'archive') {
    super(
      folder === 'archive'
        ? 'Ein anderer PostFuchs-Prozess verwendet bereits dieses Archiv.'
        : 'Ein anderer PostFuchs-Prozess verwendet bereits diesen Datenordner.',
    )
  }
}

export class ArchiveLockError extends Error {
  constructor(folder: LockedFolder = 'archive', options?: ErrorOptions) {
    super(
      folder === 'archive'
        ? 'Die Archivsperre konnte nicht angelegt werden. Bitte die Rechte im Archivordner prüfen.'
        : 'Die Sperre im Datenordner konnte nicht angelegt werden. Bitte die Rechte im Datenordner prüfen.',
      options,
    )
  }
}

export function acquireArchiveLock(archiveDir: string) {
  return acquireLock(archiveDir, 'archive')
}

/**
 * Locks the archive and the data folder (#157): a second process that got
 * only one of the two (e.g. a restore given the data folder of a running
 * server and another archive) is refused, and never replaces a database
 * that another process has open.
 * The preflight check skips missing lock files so empty folders stay empty.
 */
export function acquireFolderLocks(
  archiveDir: string,
  dataDir: string,
  { existingOnly = false } = {},
) {
  const releaseArchive = acquireLock(archiveDir, 'archive', existingOnly)
  let releaseData: () => void
  try {
    releaseData = acquireLock(dataDir, 'data', existingOnly)
  } catch (error) {
    releaseArchive()
    throw error
  }
  return () => {
    try {
      releaseData()
    } finally {
      releaseArchive()
    }
  }
}

function acquireLock(folder: string, kind: LockedFolder, existingOnly = false) {
  try {
    return lockFolder(
      join(folder, kind === 'archive' ? archiveLockName : dataLockName),
      kind,
      existingOnly,
    )
  } catch (error) {
    if (error instanceof ArchiveInUseError) throw error
    throw new ArchiveLockError(kind, { cause: error })
  }
}

function lockFolder(path: string, kind: LockedFolder, existingOnly: boolean) {
  let created = false
  try {
    // Opening and closing an existing lock file outside SQLite could release
    // a POSIX lock already held by another connection in this process.
    if (!existingOnly) {
      closeSync(openSync(path, 'wx', 0o600))
      created = true
    }
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') throw error
  }
  if (!created) {
    let stat
    try {
      stat = lstatSync(path)
    } catch (error) {
      if (existingOnly && errorCode(error) === 'ENOENT') return () => {}
      throw error
    }
    if (!stat.isFile() || stat.nlink !== 1)
      throw new Error('Die Sperrdatei ist keine reguläre Datei.')
    if ((stat.mode & 0o777) !== 0o600) chmodSync(path, 0o600)
  }

  let sqlite: Database.Database | undefined
  try {
    const connection = new Database(path, { fileMustExist: true, timeout: 0 })
    sqlite = connection
    connection.exec(`
      BEGIN EXCLUSIVE;
      CREATE TABLE IF NOT EXISTS archive_lock (held INTEGER);
      INSERT INTO archive_lock VALUES (1);
    `)
    return () => {
      try {
        connection.exec('ROLLBACK')
      } finally {
        connection.close()
      }
    }
  } catch (error) {
    sqlite?.close()
    if (errorCode(error) === 'SQLITE_BUSY') throw new ArchiveInUseError(kind)
    throw error
  }
}
