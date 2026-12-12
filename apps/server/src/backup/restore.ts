import { createHash, randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import {
  chmod,
  lstat,
  mkdir,
  open,
  readdir,
  rename,
  rm,
} from 'node:fs/promises'
import { dirname, join } from 'node:path'
import Database from 'better-sqlite3'
import {
  DatabaseMigrationError,
  migrateDatabase,
  restoreMarkerName,
} from '../database.js'
import { archiveLockName } from '../ingestion/archive.js'
import { errorCode } from '../ingestion/errors.js'
import { acquireFolderLocks, dataLockName } from '../ingestion/lock.js'
import { clearLargePages, largePagesFolder } from '../documents/large-pages.js'
import {
  archiveFilePathSchema,
  layout,
  manifestName,
  parseManifest,
  maxManifestBytes,
  objectPath,
  standPattern,
  type Manifest,
} from './layout.js'
import { isDamagedOriginal, newestFirst } from './run.js'

/** A restore that cannot go on; the message says why, in plain words. */
export class RestoreError extends Error {}

export const emptyInstallation =
  'Auslassen geht nur in eine leere Installation. Leere zuerst den Archiv- und den Datenordner, auch die Reste eines abgebrochenen Versuchs, und starte dann noch einmal.'
const skipHint =
  ' Zum Auslassen brauchst du eine leere Installation: Leere zuerst den Archiv- und den Datenordner, auch die Reste dieses abgebrochenen Versuchs, und nimm dann --beschaedigte-auslassen.'

/**
 * Secret files of the data folder. None is in a backup; when a restore
 * overwrites an installation, its old ones go too, so the restored one
 * makes new ones (new scanner key, everyone signs in, keys entered anew),
 * as after a restore onto a new server.
 */
const secretFiles = [
  'session-secret',
  'ai-key-secret',
  'backup-key-secret',
  'calendar-key-secret',
  'sftp-host-ed25519',
  'sftp-host-rsa',
]

const databaseFiles = [
  'postfuchs.sqlite',
  'postfuchs.sqlite-wal',
  'postfuchs.sqlite-shm',
  'postfuchs.sqlite-journal',
]

/** What has to be set up again after a restore; secrets are not backed up. */
export const setUpAgain = [
  'Trag den KI-Schlüssel unter „Einstellungen“ → „KI-Anbieter“ neu ein.',
  'Die tägliche Sicherung ist ausgeschaltet. Prüfe bei „Ordner auf dem Server“ den eingebundenen Ordner. Trag bei SFTP, Windows-Freigabe (SMB), WebDAV oder FTP das NAS-Passwort neu ein. Für eine Übertragung ohne Verschlüsselung ist erneut deine ausdrückliche Zustimmung nötig. Schalte danach unter „Speicher und Sicherung“ die „Tägliche Sicherung“ wieder ein.',
  'Trag das Passwort für deinen Kalender unter „Einstellungen“ → „Kalender“ neu ein.',
  'Alle melden sich neu an.',
  'Übernimm am Scanner den neuen Serverschlüssel von der Seite „Scanner“.',
] as const

const readFlags = constants.O_RDONLY | constants.O_NOFOLLOW
const writeFlags = constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW

function isMissing(error: unknown) {
  return errorCode(error) === 'ENOENT'
}

/** The folder "postfuchs-sicherung" in or at `source`. */
async function backupRoot(source: string) {
  for (const candidate of [join(source, layout.root), source]) {
    const stands = await lstat(join(candidate, 'staende')).catch(
      () => undefined,
    )
    const objects = await lstat(join(candidate, 'objekte')).catch(
      () => undefined,
    )
    if (stands?.isDirectory() && objects?.isDirectory()) return candidate
  }
  throw new RestoreError(
    `In „${source}“ liegt keine PostFuchs-Sicherung (es fehlt der Ordner „${layout.root}“ mit „staende“ und „objekte“).`,
  )
}

/** The complete stands in a backup, newest first. */
export async function listStands(source: string) {
  const root = await backupRoot(source)
  const entries = await readdir(join(root, 'staende'), { withFileTypes: true })
  return entries
    .filter((entry) => entry.isDirectory() && standPattern.test(entry.name))
    .map((entry) => entry.name)
    .sort(newestFirst)
}

/**
 * A path inside the backup whose folders are all real folders: a link in
 * place of one (e.g. a prefix folder of "objekte") is never followed, so a
 * restore reads only from the backup itself.
 */
async function insideBackup(
  root: string,
  parts: string[],
  preflight = false,
  missingHint = '',
) {
  let current = root
  for (const part of parts.slice(0, -1)) {
    current = join(current, part)
    const folderError =
      'Die Sicherung ist unvollständig oder enthält Verknüpfungen, wo Ordner hingehören. Bitte nimm einen anderen Stand.'
    const stats = await lstat(current).catch((error: unknown) => {
      if (isMissing(error)) {
        if (preflight) throw error
        throw new RestoreError(folderError + missingHint, { cause: error })
      }
      throw new RestoreError(folderError, { cause: error })
    })
    if (!stats.isDirectory()) throw new RestoreError(folderError)
  }
  return join(current, parts.at(-1)!)
}

async function readManifest(root: string, stand: string): Promise<Manifest> {
  const path = await insideBackup(root, ['staende', stand, manifestName])
  const handle = await open(path, readFlags)
  try {
    const stats = await handle.stat()
    if (!stats.isFile() || stats.size > maxManifestBytes)
      throw new RestoreError('Die Liste des Stands ist ungültig.')
    return parseManifest(await handle.readFile('utf8'))
  } catch (error) {
    if (error instanceof RestoreError) throw error
    throw new RestoreError(
      `Die Liste des Stands „${stand}“ ist beschädigt oder unvollständig.`,
      { cause: error },
    )
  } finally {
    await handle.close()
  }
}

/** Checks size and checksum, optionally copying the checked bytes into a new file. */
async function verifyObject(
  root: string,
  file: Manifest['database'],
  destination?: string,
  skipDamaged = destination === undefined,
) {
  const { sha256, size } = file
  const preflight = destination === undefined
  const hint = !skipDamaged && 'path' in file ? skipHint : ''
  let input
  try {
    // The first component is the backup root itself.
    const parts = objectPath(sha256).split('/').slice(1)
    const source = await insideBackup(root, parts, preflight, hint)
    const flags = skipDamaged ? readFlags | constants.O_NONBLOCK : readFlags
    input = await open(source, flags)
  } catch (error) {
    if (error instanceof RestoreError) throw error
    if (preflight && isMissing(error)) return false
    throw new RestoreError(
      isMissing(error)
        ? 'Eine Datei der Sicherung fehlt. Bitte nimm einen anderen Stand.' +
            hint
        : 'Eine Datei der Sicherung lässt sich nicht lesen.',
      { cause: error },
    )
  }
  const hash = createHash('sha256')
  let copied = 0
  try {
    if (skipDamaged && !(await input.stat()).isFile())
      throw new RestoreError(
        'Eine Datei der Sicherung ist keine gewöhnliche Datei.',
      )
    const flags = writeFlags | constants.O_EXCL
    const output =
      destination === undefined
        ? undefined
        : await open(destination, flags, 0o600)
    try {
      for await (const chunk of input.createReadStream({ autoClose: false })) {
        const buffer = chunk as Buffer
        hash.update(buffer)
        copied += buffer.length
        // Larger than the stand says: damaged, no need to read on.
        if (copied > size) break
        if (!output) continue
        let offset = 0
        while (offset < buffer.length) {
          const { bytesWritten } = await output.write(
            buffer,
            offset,
            buffer.length - offset,
          )
          offset += bytesWritten
        }
      }
      await output?.sync()
    } finally {
      await output?.close()
    }
  } finally {
    await input.close()
  }
  if (copied !== size || hash.digest('hex') !== sha256) {
    if (destination === undefined) return false
    await rm(destination, { force: true })
    throw new RestoreError(
      'Eine Datei der Sicherung ist beschädigt (Prüfsumme stimmt nicht). Bitte nimm einen anderen Stand.' +
        hint,
    )
  }
  return true
}

/** Creates the folders of an archive path, never through a link. */
async function makeFolders(archiveDir: string, parts: string[]) {
  let current = archiveDir
  for (const part of parts) {
    current = join(current, part)
    try {
      await mkdir(current, { mode: 0o700 })
    } catch (error) {
      if (errorCode(error) !== 'EEXIST') throw error
    }
    const stats = await lstat(current)
    if (!stats.isDirectory())
      throw new RestoreError(
        'Im Archiv-Ordner liegt etwas anderes, wo ein Ordner hingehört.',
      )
    await chmod(current, 0o700)
  }
  return current
}

async function isEmptyArchive(archiveDir: string) {
  const entries = await readdir(archiveDir).catch((error: unknown) => {
    if (isMissing(error)) return []
    throw error
  })
  // The lock (with its journal), an empty work folder and the cache of
  // larger page images (#146) do not count.
  return entries.every(
    (name) =>
      name.startsWith(archiveLockName) ||
      name === '.staging' ||
      name === largePagesFolder,
  )
}

/** Flushes a folder's entries (renames, new and removed files) to disk. */
async function syncFolder(folder: string) {
  const handle = await open(folder, constants.O_RDONLY | constants.O_DIRECTORY)
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}

/** Files of a database moved aside by a restore, with the set they belong to. */
const asidePattern =
  /^(postfuchs\.sqlite(?:-wal|-shm|-journal)?)\.vor-wiederherstellung-([0-9a-f]+)$/u

async function hasDatabase(dataDir: string) {
  for (const name of databaseFiles) {
    if (await lstat(join(dataDir, name)).catch(() => undefined)) return true
  }
  // A restore that stopped halfway may have moved the one there aside.
  return (await readdir(dataDir)).some((name) => asidePattern.test(name))
}

/** SHA-256 of a file, read without following a link. */
async function hashOf(path: string) {
  const handle = await open(path, readFlags)
  try {
    const hash = createHash('sha256')
    for await (const chunk of handle.createReadStream({ autoClose: false }))
      hash.update(chunk as Buffer)
    return hash.digest('hex')
  } finally {
    await handle.close()
  }
}

async function makeMarker(dataDir: string) {
  const marker = await open(join(dataDir, restoreMarkerName), writeFlags, 0o600)
  await marker.close()
  await syncFolder(dataDir)
}

/** Only the locks held by this restore may appear after the initial check. */
async function requireEmpty(folder: string, lock?: string) {
  try {
    if ((await lstat(folder)).isDirectory()) {
      const allowed = lock ? [lock, lock + '-journal'] : []
      if ((await readdir(folder)).every((name) => allowed.includes(name)))
        return
    }
  } catch (error) {
    if (!lock && isMissing(error)) return
  }
  throw new RestoreError(emptyInstallation)
}

function archivePathParts(path: string) {
  const parts = archiveFilePathSchema.parse(path).split('/')
  if (parts.some((part) => /^\.+$/u.test(part)))
    throw new RestoreError('Die Liste des Stands ist ungültig.')
  return parts
}

/** Check every name before deciding which manifest objects can be omitted. */
function checkManifestPaths(files: Manifest['files']) {
  const paths = new Set<string>()
  const conflict = 'Die Liste des Stands enthält widersprüchliche Dateipfade.'
  for (const { path } of files) {
    const parts = archivePathParts(path)
    for (const part of parts) {
      // Reject ambiguous names outright, even when no other entry uses them.
      if (/[. ]$/u.test(part) || Buffer.byteLength(part) > 255)
        throw new RestoreError(
          'Die Liste des Stands enthält einen ungültigen Dateipfad.',
        )
    }
    const key = path.normalize('NFC').toLowerCase()
    if (paths.has(key)) throw new RestoreError(conflict)
    paths.add(key)
  }
  for (const path of paths)
    for (let dir = dirname(path); dir !== '.'; dir = dirname(dir))
      if (paths.has(dir)) throw new RestoreError(conflict)
}

export type RestoreOptions = {
  archiveDir: string
  dataDir: string
  /** The folder with the backup (or the folder that holds it). */
  source: string
  /** Name of the stand; the newest one if missing. */
  stand?: string
  skipDamaged?: boolean
  onSkipped?: (count: number) => void
  /** Also write into a data folder with a database or a non-empty archive. */
  overwrite?: boolean
  onProgress?: (done: number, total: number) => void
}

type AffectedLetter = {
  id: number
  sender: string | null
  date: string
  title: string
}

export function acquireRestoreLocks(
  { archiveDir, dataDir }: Pick<RestoreOptions, 'archiveDir' | 'dataDir'>,
  { existingOnly = false } = {},
) {
  try {
    return acquireFolderLocks(archiveDir, dataDir, { existingOnly })
  } catch (error) {
    throw new RestoreError(
      'PostFuchs läuft noch (oder ein anderer Vorgang nutzt das Archiv oder den Datenordner). Bitte beende PostFuchs vor dem Wiederherstellen.',
      { cause: error },
    )
  }
}

/** Match manifest paths to the restored letters without opening a local archive file. */
function affectedLetters(copy: Database.Database, skipped: Set<string>) {
  const paths = [...skipped]
  const folders = paths.map((path) => path.split('/', 3).join('/'))
  return copy
    .prepare<{ paths: string; folders: string }, AffectedLetter>(
      `WITH skipped AS (SELECT value FROM json_each(@paths))
     SELECT d.id, s.name AS sender, COALESCE(d.letter_date, substr(d.received_at, 1, 10)) AS date,
            COALESCE(d.subject, d.original_file_name) AS title
     -- trash-guard: also identify files whose letter is being purged
     FROM document d LEFT JOIN sender s ON s.id = d.sender_id
     WHERE d.original_path IN skipped OR d.ocr_path IN skipped
        OR substr(d.original_path, 1, instr(d.original_path, '/original.') - 1)
           IN (SELECT value FROM json_each(@folders))
     ORDER BY d.id`,
    )
    .all({ paths: JSON.stringify(paths), folders: JSON.stringify(folders) })
}

/**
 * Restores a stand (#69): every archive file with its checksum checked,
 * then the database. Only while PostFuchs is not running (the locks in the
 * archive and in the data folder), and only into an empty data folder and
 * archive unless `overwrite` is set.
 * Files and folders get permissions for the PostFuchs user only.
 */
export async function restoreBackup(options: RestoreOptions) {
  if (options.skipDamaged) {
    if (options.overwrite) throw new RestoreError(emptyInstallation)
    await requireEmpty(options.archiveDir)
    await requireEmpty(options.dataDir)
  }
  const root = await backupRoot(options.source)
  const stands = await listStands(options.source)
  const stand = options.stand ?? stands[0]
  if (stand === undefined)
    throw new RestoreError('Die Sicherung enthält noch keinen fertigen Stand.')
  if (!stands.includes(stand))
    throw new RestoreError(`Einen fertigen Stand „${stand}“ gibt es nicht.`)
  const manifest = await readManifest(root, stand)
  const { database } = manifest

  const skipped = new Set<string>()
  if (options.skipDamaged) {
    checkManifestPaths(manifest.files)
    for (const file of manifest.files)
      if (!(await verifyObject(root, file))) skipped.add(file.path)
    if (!(await verifyObject(root, database)))
      throw new RestoreError('Die Datenbankkopie fehlt oder ist beschädigt.')
    if (skipped.size) options.onSkipped?.(skipped.size)
    manifest.files = manifest.files.filter((file) => !skipped.has(file.path))
    await requireEmpty(options.archiveDir)
    await requireEmpty(options.dataDir)
  }
  await mkdir(options.archiveDir, { recursive: true, mode: 0o700 })
  await mkdir(options.dataDir, { recursive: true, mode: 0o700 })
  const release = acquireRestoreLocks(options)
  try {
    if (options.skipDamaged) {
      await requireEmpty(options.archiveDir, archiveLockName)
      await requireEmpty(options.dataDir, dataLockName)
    } else if (!options.overwrite) {
      if (await hasDatabase(options.dataDir))
        throw new RestoreError(
          'Im Datenordner liegt schon eine Datenbank. Wiederherstellen schreibt nur in einen leeren Datenordner; mit --ueberschreiben wird sie ersetzt.',
        )
      if (!(await isEmptyArchive(options.archiveDir)))
        throw new RestoreError(
          'Der Archiv-Ordner ist nicht leer. Wiederherstellen schreibt nur in ein leeres Archiv; mit --ueberschreiben werden die Dateien der Sicherung dazugelegt.',
        )
    }

    // Larger page images (#146) of an earlier installation may come from
    // another text recognition of the same file; they are made again.
    // Through handles, never following a link (see documents/large-pages).
    if (!(await clearLargePages(options.archiveDir)))
      throw new RestoreError(
        'Der Zwischenspeicher der vergrößerten Seiten (.vorschau im Archiv) ließ sich nicht leeren. Bitte prüfe die Rechte im Archiv-Ordner.',
      )

    // A marker says a restore is under way until it is done: if it stops in
    // between (an error that cannot be undone, or the process ends),
    // PostFuchs does not start on an empty database or half a set of
    // database files. Restoring again finishes the job; --zuruecknehmen
    // puts the database of before back without the backup.
    const marker = join(options.dataDir, restoreMarkerName)
    const interruptedBefore = await lstat(marker).then(
      () => true,
      (error: unknown) => {
        if (isMissing(error)) return false
        throw error
      },
    )
    await makeMarker(options.dataDir)
    const main = join(options.dataDir, 'postfuchs.sqlite')
    const movedAside: { path: string; aside: string }[] = []
    let installed = false
    // Puts back what this attempt moved aside. The marker goes only if a
    // database is in place again and no earlier attempt left it.
    const putBack = async () => {
      let complete = true
      for (const { path, aside } of [...movedAside].reverse())
        await rename(aside, path).catch(() => {
          complete = false
        })
      if (!complete || interruptedBefore) return
      if (!(await lstat(main).catch(() => undefined))) return
      await syncFolder(options.dataDir)
      await rm(marker, { force: true })
      await syncFolder(options.dataDir).catch(() => undefined)
    }

    const total = manifest.files.length + 1
    let done = 0
    let missingOriginals = 0
    let heldForClick = 0
    let letters: AffectedLetter[] = []
    try {
      for (const file of manifest.files) {
        const { path } = file
        const parts = archivePathParts(path)
        const folder = await makeFolders(options.archiveDir, parts.slice(0, -1))
        const temporary = join(
          folder,
          `.wiederherstellung-${randomBytes(6).toString('hex')}`,
        )
        try {
          await verifyObject(root, file, temporary, options.skipDamaged)
          const final = join(folder, parts.at(-1)!)
          const existing = await lstat(final).catch(() => undefined)
          if (existing && !existing.isFile())
            throw new RestoreError(
              'Im Archiv-Ordner liegt etwas anderes, wo eine Datei hingehört.',
            )
          // The stand holds only damaged bytes of this original (it was made
          // while the original was damaged): an intact one already here stays.
          // Only a file of its own: one with a second name elsewhere is
          // replaced, so nothing outside the archive changes.
          const keepIntact =
            existing !== undefined &&
            existing.nlink === 1 &&
            isDamagedOriginal(path, file.sha256) &&
            (await hashOf(final)) === parts.at(-2)
          if (!keepIntact) await rename(temporary, final)
          // Originals are read-only, as the ingestion files them.
          if (/^original\./u.test(parts.at(-1)!)) await chmod(final, 0o400)
        } finally {
          await rm(temporary, { force: true })
        }
        options.onProgress?.(++done, total)
      }

      // The database last: until it is there, PostFuchs would not start with
      // half an archive (it would start empty; restore again with
      // --ueberschreiben).
      const temporary = join(
        options.dataDir,
        `.wiederherstellung-${randomBytes(6).toString('hex')}.sqlite`,
      )
      try {
        await verifyObject(root, database, temporary, options.skipDamaged)
        const copy = new Database(temporary, { fileMustExist: true })
        try {
          // An empty SQLite file passes the integrity check. Migrations would
          // initialise it as a new installation, replacing the real database.
          if (
            copy.pragma('integrity_check', { simple: true }) !== 'ok' ||
            !copy
              .prepare(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'document'",
              )
              .get()
          )
            throw new RestoreError(
              'Die Datenbank der Sicherung ist beschädigt.',
            )
          // Check every stand's migration history, upgrading only this verified
          // copy before setting the reminder and moving the live database.
          try {
            heldForClick = migrateDatabase(copy).heldForClick
          } catch (error) {
            if (error instanceof DatabaseMigrationError)
              throw new RestoreError(error.message)
            throw error
          }
          // Originals the stand lacks or holds only damaged (it was made while
          // they were lost or damaged on the server): said after restoring,
          // since an older stand may still hold them.
          const listed = new Set(
            manifest.files
              .filter(({ path, sha256 }) => !isDamagedOriginal(path, sha256))
              .map(({ path }) => path),
          )
          missingOriginals = copy
            .prepare<[], string>(
              // trash-guard: every letter's original, also those in the trash
              'SELECT original_path FROM document WHERE purge_started_at IS NULL',
            )
            .pluck()
            .all()
            .filter((path) => !listed.has(path)).length
          if (skipped.size) letters = affectedLetters(copy, skipped)
          copy.transaction(() => {
            // Sessions of the time of the backup: one signed out or ended by a
            // new password since must not work again. Everyone signs in anew.
            copy.prepare('DELETE FROM session').run()
            // The backup stays off until someone sets it up again: the saved
            // NAS password may belong to a target replaced since.
            copy
              .prepare(
                `INSERT INTO backup_settings (id, updated_at, restore_pending)
                 VALUES (1, ?, 1)
                 ON CONFLICT(id) DO UPDATE SET
                   enabled = 0, restore_pending = 1,
                   sftp_password_encrypted = NULL,
                   smb_password_encrypted = NULL, smb_allow_unencrypted = 0,
                   webdav_password_encrypted = NULL, webdav_allow_unencrypted = 0,
                   ftp_password_encrypted = NULL, ftp_allow_unencrypted = 0`,
              )
              .run(new Date().toISOString())
            // Read-back findings of the time of the backup (#157) may be
            // long settled. The next runs read the copies anew.
            copy.prepare('DELETE FROM backup_damaged_copy').run()
            copy.prepare('DELETE FROM backup_read_back').run()
          })()
        } finally {
          copy.close()
        }
        // The database in place is moved aside first and only removed once the
        // restored one has its name; its WAL file must never meet the new one.
        const set = randomBytes(6).toString('hex')
        for (const name of databaseFiles) {
          const path = join(options.dataDir, name)
          const aside = `${path}.vor-wiederherstellung-${set}`
          try {
            await rename(path, aside)
            movedAside.push({ path, aside })
          } catch (error) {
            if (!isMissing(error)) throw error
          }
        }
        await rename(temporary, main)
        installed = true
        await syncFolder(options.dataDir)
        // The database of before, also one left by a restore that stopped
        // halfway, and the secrets go; the marker last.
        for (const name of await readdir(options.dataDir))
          if (asidePattern.test(name))
            await rm(join(options.dataDir, name), { force: true })
        for (const name of secretFiles)
          await rm(join(options.dataDir, name), { force: true })
        await syncFolder(options.dataDir)
        await rm(marker, { force: true })
        await syncFolder(options.dataDir)
      } finally {
        for (const suffix of ['', '-journal', '-wal', '-shm'])
          await rm(`${temporary}${suffix}`, { force: true })
      }
    } catch (error) {
      // The database that was there goes back to its place.
      if (!installed) await putBack()
      throw error
    }
    options.onProgress?.(total, total)
    return {
      stand,
      files: manifest.files.length,
      bytes: manifest.files.reduce((sum, file) => sum + file.size, 0),
      missingOriginals,
      heldForClick,
      skippedFiles: [...skipped],
      affectedLetters: letters,
    }
  } finally {
    release()
  }
}

/**
 * Undoes a restore that stopped halfway, without the backup: the database
 * it moved aside goes back to its place, and PostFuchs may start again.
 * Only while PostFuchs is not running.
 */
export async function undoRestore(options: {
  archiveDir: string
  dataDir: string
}) {
  let release: () => void
  try {
    release = acquireFolderLocks(options.archiveDir, options.dataDir)
  } catch (error) {
    throw new RestoreError(
      'PostFuchs läuft noch (oder ein anderer Vorgang nutzt das Archiv oder den Datenordner). Bitte beende PostFuchs vorher.',
      { cause: error },
    )
  }
  try {
    const marker = join(options.dataDir, restoreMarkerName)
    if (!(await lstat(marker).catch(() => undefined)))
      throw new RestoreError(
        'Hier gibt es kein unterbrochenes Wiederherstellen zurückzunehmen.',
      )
    // The database itself last: if putting a file back fails, it is still
    // aside, and undoing again goes on where this attempt stopped.
    const asides = (await readdir(options.dataDir))
      .map((name) => asidePattern.exec(name))
      .filter((match) => match !== null)
      .sort(
        (first, second) =>
          Number(first[1] === 'postfuchs.sqlite') -
          Number(second[1] === 'postfuchs.sqlite'),
      )
    const sets = new Set(asides.map((match) => match[2]))
    if (sets.size > 1)
      throw new RestoreError(
        'Im Datenordner liegen Datenbanken mehrerer unterbrochener Versuche. Bitte stelle noch einmal mit --ueberschreiben wieder her.',
      )
    // The database itself must be among them: its WAL file alone must
    // never meet another database.
    if (
      asides.length > 0 &&
      !asides.some((match) => match[1] === 'postfuchs.sqlite')
    )
      throw new RestoreError(
        'Die Datenbank von vorher ist nicht vollständig da. Bitte stelle noch einmal mit --ueberschreiben wieder her.',
      )
    const main = join(options.dataDir, 'postfuchs.sqlite')
    const installed = await lstat(main).then(
      () => true,
      () => false,
    )
    // Only a restored database in place goes; without it, the files still
    // under their names (e.g. the WAL file, if the restore stopped right
    // after moving the database aside) belong to the database of before.
    if (asides.length > 0 && installed)
      for (const name of databaseFiles)
        await rm(join(options.dataDir, name), { force: true })
    for (const match of asides)
      await rename(
        join(options.dataDir, match[0]),
        join(options.dataDir, match[1]!),
      )
    await syncFolder(options.dataDir)
    await rm(marker, { force: true })
    await syncFolder(options.dataDir)
    return {
      result:
        asides.length > 0
          ? ('put-back' as const)
          : installed
            ? ('in-place' as const)
            : ('none' as const),
    }
  } finally {
    release()
  }
}
