import { createHash, randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import {
  chmod,
  lstat,
  open,
  opendir,
  rm,
  statfs,
  type FileHandle,
} from 'node:fs/promises'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import {
  storageLimits,
  type BackupErrorKind,
  type BackupTargetKind,
} from '@postfuchs/shared'
import Database from 'better-sqlite3'
import { eq } from 'drizzle-orm'
import { ZodError } from 'zod'
import rootPackage from '../../../../package.json' with { type: 'json' }
import type { openDatabase } from '../database.js'
import { backupFileHashes } from '../db/schema.js'
import { insideArchive } from '../documents/files.js'
import { errorCode } from '../ingestion/errors.js'
import { timeZone } from '../calendar.js'
import {
  archiveFilePathSchema,
  layout,
  manifestName,
  manifestSchema,
  parseManifest,
  maxManifestBytes,
  newestFirst,
  objectPath,
  readmeText,
  shaPattern,
  standName,
  standPattern,
  standTime,
  unfinishedPrefix,
  type Manifest,
} from './layout.js'
import { standsToKeep, type Retention } from './retention.js'
import {
  BackupError,
  checkAborted,
  type TargetEntry,
  type TargetSession,
} from './target.js'

type Db = ReturnType<typeof openDatabase>['db']

/**
 * An original found on the NAS only by its name is read back and checked
 * before a stand relies on it; larger ones are not taken that way.
 */
const maxCheckedBytes = 256 * 1024 * 1024

/** Temporary database copies in the data folder start with this. */
export const databaseCopyPrefix = '.sicherung-'

/** An unfinished stand of someone else counts as abandoned after this. */
export const abandonedAfterMs = 24 * 60 * 60_000

export type BackupRunOptions = {
  sqlite: Database.Database
  db: Db
  archiveDir: string
  dataDir: string
  session: TargetSession
  target?: BackupTargetKind
  /** Which stands stay after this run (#254). */
  retention: Retention
  /** Days, weeks, months and years of the retention; default: the server's. */
  timeZone?: string
  loadReadBack: () => { prefix: string; damaged: ReadonlySet<string> }
  now: () => Date
  signal?: AbortSignal
  onProgress?: (done: number, total: number) => void
  /** Stands of earlier runs of this PostFuchs that did not finish. */
  ownUnfinished?: ReadonlySet<string>
  /** Called with the stand name before anything is written for it. */
  onStand?: (stand: string) => void
  /**
   * Called as soon as the clean-up decides to remove nothing (#254, #264),
   * before the copies are read back, so the hold is kept even if PostFuchs
   * stops afterwards.
   */
  onPruneHeld?: (reason: PruneHold) => void
  /** Called immediately after publishing the stand. */
  onPublished?: (
    result: Omit<
      BackupRunResult,
      'pruneFailed' | 'pruneHeld' | 'pruneChecked' | 'readBack'
    >,
  ) => void
  /** Free bytes of a folder's drive (tests pass their own). */
  freeBytes?: (directory: string) => Promise<number>
}

/**
 * Why the clean-up removed nothing: a stand bears a time that cannot be
 * right ('clock', #254), a stand this run saw at its start is missing from
 * the list of the clean-up, or the folder of the stands seemed missing at the
 * start ('listing', #264), or the stand this run has just published is
 * missing from that list ('own', #264).
 */
export type PruneHold = 'clock' | 'listing' | 'own'

export type BackupRunResult = {
  stand: string
  files: number
  uploadedFiles: number
  uploadedBytes: number
  /**
   * Archive files left out of this stand: names PostFuchs does not give
   * (e.g. folders a NAS or file manager put there), and files that could
   * not be read or changed while being read.
   */
  skippedFiles: number
  readBack: ReadBackResult
  /** Whether removing old stands failed; the new stand is complete anyway. */
  pruneFailed: boolean
  /** Why nothing was removed on purpose, or null. */
  pruneHeld: PruneHold | null
  /**
   * Whether the clean-up found every stand it expected in its list (#264),
   * even if it held or failed later on.
   */
  pruneChecked: boolean
}

type ReadBackFailure = {
  completed: false
  aborted: boolean
  error: BackupErrorKind
}

type ReadBackResult =
  | ({
      prefix: string
      damagedCopies: number
      repairedCopies: number
      damaged: string[]
    } & ({ completed: true; aborted: false } | ReadBackFailure))
  | (ReadBackFailure & { prefix: null })

const readBackPrefixPattern = /^[0-9a-f]$/u
const maxConsecutiveReadBackErrors = 3
const folderNetworkErrors = new Set([
  'ETIMEDOUT',
  'EHOSTDOWN',
  'EHOSTUNREACH',
  'ENETDOWN',
  'ENETUNREACH',
  'ENOTCONN',
  'ECONNREFUSED',
  'ECONNRESET',
  'ECONNABORTED',
  'ESTALE',
])

/** The first hex digit to check after the previous successful run. */
export function nextReadBackPrefix(previous: string | null): string {
  if (previous === null || !readBackPrefixPattern.test(previous)) return '0'
  return ((Number.parseInt(previous, 16) + 1) % 16).toString(16)
}

/**
 * A consistent copy of the database (#69): SQLite's online backup, never a
 * copy of the file, which could miss committed changes still in the WAL
 * file. The copy is turned into a single file and checked before it is used.
 */
export async function copyDatabase(
  sqlite: Database.Database,
  dataDir: string,
  freeBytes: (directory: string) => Promise<number> = measureFree,
) {
  // The copy is as large as the database; it must not eat into the reserve
  // that keeps new letters coming in (#69).
  const size =
    Number(sqlite.pragma('page_count', { simple: true })) *
    Number(sqlite.pragma('page_size', { simple: true }))
  if ((await freeBytes(dataDir)) < size + storageLimits.reserveBytes)
    throw new BackupError('database-copy-failed')
  let originals: string[]
  let purging: string[]
  const path = join(
    dataDir,
    `${databaseCopyPrefix}${randomBytes(8).toString('hex')}.sqlite`,
  )
  try {
    await sqlite.backup(path)
    await chmod(path, 0o600)
    const copy = new Database(path, { fileMustExist: true })
    try {
      copy.pragma('journal_mode = DELETE')
      const check = copy.pragma('integrity_check', { simple: true })
      if (check !== 'ok') throw new BackupError('database-copy-failed')
      originals = copy
        .prepare<[], { path: string }>(
          // Letters in the trash keep their originals until purged, and the
          // backup holds them too. A letter being deleted for good is left
          // out: its original may already be gone, and it is never taken
          // over from an older stand.
          // trash-guard: every letter's original, also those in the trash
          'SELECT original_path AS path FROM document WHERE purge_started_at IS NULL',
        )
        .all()
        .map(({ path }) => path)
      purging = copy
        .prepare<[], { path: string }>(
          // trash-guard: letters being deleted for good, also in the trash
          'SELECT original_path AS path FROM document WHERE purge_started_at IS NOT NULL',
        )
        .all()
        .map(({ path }) => path)
    } finally {
      copy.close()
    }
    const sha256 = await hashFile(path)
    const { size } = await lstat(path)
    return { path, sha256, size, originals, purging }
  } catch (error) {
    await removeDatabaseCopy(path)
    if (error instanceof BackupError) throw error
    throw new BackupError('database-copy-failed', { cause: error })
  }
}

export async function removeDatabaseCopy(path: string) {
  for (const suffix of ['', '-journal', '-wal', '-shm'])
    await rm(`${path}${suffix}`, { force: true })
}

async function measureFree(directory: string) {
  const drive = await statfs(directory)
  return Number(drive.bavail) * Number(drive.bsize)
}

/**
 * Opens a file for reading without following a link. With `archiveDir`, the
 * file the handle really points to must lie in the archive and have no
 * second hard link, as for delivering letters: a folder swapped for a link
 * between listing and opening never sends a file from elsewhere to the NAS.
 */
async function openSource(path: string, archiveDir?: string) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  if (archiveDir !== undefined) {
    const stats = await handle.stat().catch(() => undefined)
    if (
      !stats?.isFile() ||
      stats.nlink !== 1 ||
      !(await insideArchive(archiveDir, handle.fd))
    ) {
      await handle.close()
      throw new BackupError('source-unreadable')
    }
  }
  return handle
}

async function hashFile(path: string, archiveDir?: string) {
  const handle = await openSource(path, archiveDir)
  try {
    const hash = createHash('sha256')
    await pipeline(handle.createReadStream({ autoClose: false }), hash)
    return hash.digest('hex')
  } finally {
    await handle.close()
  }
}

/**
 * An original lies in a folder named by the checksum of its content (see
 * `originalArchivePath`). Gives that name, or undefined for other files.
 */
const originalPattern = /^\d{4}\/\d{2}\/([0-9a-f]{64})\/original\.[a-z]+$/u

/**
 * Whether a file of a stand is an original whose content no longer matches
 * the checksum it was filed under (e.g. after a disk error).
 */
export function isDamagedOriginal(path: string, sha256: string) {
  const filedAs = originalPattern.exec(path)?.[1]
  return filedAs !== undefined && filedAs !== sha256
}

const yearPattern = /^\d{4}$/u
const monthPattern = /^(?:0[1-9]|1[0-2])$/u

type ArchiveFile = {
  path: string
  absolute: string
  size: number
  mtimeNs: string
  identity: string
}

/**
 * Regular files of the archive below `<Jahr>/<Monat>/`, without following
 * links and without hidden entries (work in progress). Only paths a restore
 * accepts are taken (see `archiveFilePathSchema`); anything else (e.g.
 * "@eaDir/Thumbs.db" of a NAS) is counted and left out, so one odd name never
 * makes a whole stand unusable.
 */
async function listArchive(archiveDir: string, signal?: AbortSignal) {
  const files: ArchiveFile[] = []
  let skipped = 0
  async function walk(absolute: string, relative: string, depth: number) {
    // Deeper than PostFuchs ever files: not its own, counted as left out.
    if (depth > 6) {
      skipped += 1
      return
    }
    let folder
    try {
      folder = await opendir(absolute)
    } catch (error) {
      // A folder PostFuchs may not read (e.g. one a NAS put there) or one
      // replaced at this moment (new page images): left out and counted.
      const code = errorCode(error)
      if (code !== 'EACCES' && code !== 'EPERM' && code !== 'ENOENT')
        throw error
      skipped += 1
      return
    }
    for await (const entry of folder) {
      checkAborted(signal)
      if (entry.name.startsWith('.')) continue
      const path = `${relative}/${entry.name}`
      const child = join(absolute, entry.name)
      if (entry.isDirectory()) await walk(child, path, depth + 1)
      else if (entry.isFile()) {
        const stats = await lstat(child, { bigint: true }).catch(
          () => undefined,
        )
        if (!stats?.isFile()) continue
        if (!isRestorablePath(path)) {
          skipped += 1
          continue
        }
        files.push({
          path,
          absolute: child,
          size: Number(stats.size),
          mtimeNs: String(stats.mtimeNs),
          // The change time moves with every write, even one that keeps
          // size and modification time.
          identity: `${stats.dev}:${stats.ino}:${stats.ctimeNs}`,
        })
      }
    }
  }
  const years = await opendir(archiveDir)
  for await (const year of years) {
    if (!year.isDirectory() || !yearPattern.test(year.name)) continue
    let months
    try {
      months = await opendir(join(archiveDir, year.name))
    } catch (error) {
      const code = errorCode(error)
      if (code !== 'EACCES' && code !== 'EPERM' && code !== 'ENOENT')
        throw error
      skipped += 1
      continue
    }
    for await (const month of months) {
      if (!month.isDirectory() || !monthPattern.test(month.name)) continue
      await walk(
        join(archiveDir, year.name, month.name),
        `${year.name}/${month.name}`,
        0,
      )
    }
  }
  return {
    files: files.sort((first, second) => first.path.localeCompare(second.path)),
    skipped,
  }
}

function isRestorablePath(path: string) {
  return (
    archiveFilePathSchema.safeParse(path).success &&
    !path.split('/').some((part) => /^\.+$/u.test(part))
  )
}

/**
 * Checksums of the archive files, reusing earlier ones while size, change
 * time and file identity are the same. A file that changes while it is read
 * is left for the next run.
 */
async function hashArchive(
  db: Db,
  archiveDir: string,
  files: ArchiveFile[],
  signal?: AbortSignal,
  onFile?: () => void,
) {
  const cached = new Map(
    db
      .select()
      .from(backupFileHashes)
      .all()
      .map((row) => [row.path, row]),
  )
  const hashed: (ArchiveFile & { sha256: string })[] = []
  for (const file of files) {
    checkAborted(signal)
    const known = cached.get(file.path)
    cached.delete(file.path)
    if (
      known &&
      known.size === file.size &&
      known.mtimeNs === file.mtimeNs &&
      known.identity === file.identity
    ) {
      hashed.push({ ...file, sha256: known.sha256 })
      onFile?.()
      continue
    }
    const sha256 = await hashFile(file.absolute, archiveDir).catch(
      () => undefined,
    )
    const after = await lstat(file.absolute, { bigint: true }).catch(
      () => undefined,
    )
    onFile?.()
    if (
      sha256 === undefined ||
      !after ||
      Number(after.size) !== file.size ||
      String(after.mtimeNs) !== file.mtimeNs
    )
      continue
    db.insert(backupFileHashes)
      .values({
        path: file.path,
        size: file.size,
        mtimeNs: file.mtimeNs,
        identity: file.identity,
        sha256,
      })
      .onConflictDoUpdate({
        target: backupFileHashes.path,
        set: {
          size: file.size,
          mtimeNs: file.mtimeNs,
          identity: file.identity,
          sha256,
        },
      })
      .run()
    hashed.push({ ...file, sha256 })
  }
  // Files no longer in the archive.
  for (const path of cached.keys())
    db.delete(backupFileHashes).where(eq(backupFileHashes.path, path)).run()
  return hashed
}

/**
 * Passes the bytes through and fails at the end unless they hash to
 * `sha256`.
 */
function verifying(sha256: string) {
  const hash = createHash('sha256')
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      hash.update(chunk)
      callback(null, chunk)
    },
    flush(callback) {
      callback(
        hash.digest('hex') === sha256
          ? null
          : new BackupError('source-unreadable'),
      )
    },
  })
}

async function withVerifiedContent<T>(
  handle: FileHandle,
  sha256: string,
  write: (content: Readable) => Promise<T>,
) {
  try {
    const reader = handle.createReadStream({
      autoClose: false,
      highWaterMark: 256 * 1024,
    })
    const content = verifying(sha256)
    // pipe() does not pass read errors on: without this a failed read would
    // leave the target waiting for more bytes forever.
    reader.on('error', (error) =>
      content.destroy(new BackupError('source-unreadable', { cause: error })),
    )
    // The error stays on the stream for the target's reading loop; this
    // listener only keeps it from counting as unhandled before that starts.
    content.on('error', () => undefined)
    reader.pipe(content)
    try {
      return await write(content)
    } finally {
      reader.destroy()
      content.destroy()
    }
  } finally {
    await handle.close()
  }
}

export async function uploadObject(
  session: TargetSession,
  stand: string,
  source: string,
  sha256: string,
  /** Set for archive files: checked to lie there after opening. */
  archiveDir?: string,
) {
  const handle = await openSource(source, archiveDir)
  return withVerifiedContent(handle, sha256, (content) =>
    session.writeFile(objectPath(sha256), temporaryName(stand), content),
  )
}

function temporaryName(stand: string) {
  return `.tmp-${stand}-${randomBytes(6).toString('hex')}`
}

type CopySource = { absolute: string; sha256: string; size: number }

/**
 * Replaces the copy of an object on the target with an archive file of the
 * same checksum, trying the sources in turn, and reads the new copy back in
 * full. Returns its checksum, or undefined where the target cannot replace a
 * file safely (WebDAV, FTP). The copy is written under a temporary name of
 * the stand and only then put in place, so an interruption leaves the old
 * copy and at most a temporary file the next run removes.
 */
async function replaceCopy(
  options: BackupRunOptions,
  stand: string,
  sha256: string,
  sources: readonly CopySource[],
) {
  const { session, signal, archiveDir } = options
  const path = objectPath(sha256)
  let sourceError: unknown
  for (const source of sources) {
    checkAborted(signal)
    const handle = await openSource(source.absolute, archiveDir).catch(
      (error: unknown) => {
        sourceError = error
        return undefined
      },
    )
    if (!handle) continue

    let replaced: boolean
    try {
      replaced = await withVerifiedContent(handle, sha256, (content) => {
        checkAborted(signal)
        return session.replaceFile(path, temporaryName(stand), content, signal)
      })
    } catch (error) {
      if (!(error instanceof BackupError && error.kind === 'source-unreadable'))
        throw error
      sourceError = error
      continue
    }
    if (!replaced) return undefined
    checkAborted(signal)
    return session.checksum(path, source.size, signal)
  }
  throw new BackupError('source-unreadable', { cause: sourceError })
}

/**
 * Known damaged copies replaced and read back in full before publishing
 * (see checkKnownDamage); the read-back after publishing leaves them alone.
 */
type KnownDamageCheck = { replaced: ReadonlySet<string> }

/**
 * Known damaged copies this stand needs, checked before it is published
 * (#101), only where the target can replace a file safely
 * (`session.canReplace`): each is read in full; a confirmed (or unreadable)
 * copy is replaced from the archive and read back, as the read-back does.
 * So the new stand does not point to bytes already found damaged.
 *
 * This is only an addition: just a copy replaced and read back with the
 * right checksum counts as done. Every other outcome (intact after all, a
 * failed replacement, a wrong checksum) leaves the copy to the read-back
 * after publishing exactly as before. A failure on the target ends the
 * step; an interruption ends the run as it would while uploading.
 */
async function checkKnownDamage(
  options: BackupRunOptions,
  stand: string,
  files: readonly CopySource[],
  written: ReadonlySet<string>,
): Promise<KnownDamageCheck> {
  const { session, signal } = options
  const replaced = new Set<string>()
  // Where a copy cannot be replaced safely (WebDAV, FTP), nothing is read
  // here: the read-back after publishing reports it, as before.
  if (!session.canReplace) return { replaced }
  const interrupted = (error: unknown) =>
    signal?.aborted ||
    (error instanceof BackupError && error.kind === 'interrupted')
  let damaged: ReadonlySet<string>
  try {
    damaged = options.loadReadBack().damaged
  } catch {
    return { replaced }
  }
  // Objects written by this run were already read while writing.
  const sources = new Map<string, CopySource[]>()
  for (const file of files) {
    if (!damaged.has(file.sha256) || written.has(file.sha256)) continue
    const candidates = sources.get(file.sha256)
    if (candidates) candidates.push(file)
    else sources.set(file.sha256, [file])
  }
  for (const [sha256, candidates] of sources) {
    checkAborted(signal)
    try {
      const before = await session
        .checksum(objectPath(sha256), candidates[0]!.size, signal)
        .catch((error: unknown) => {
          if (interrupted(error)) throw error
          return undefined
        })
      if (before === sha256) continue
      if ((await replaceCopy(options, stand, sha256, candidates)) === sha256)
        replaced.add(sha256)
    } catch (error) {
      if (interrupted(error)) {
        checkAborted(signal)
        throw error
      }
      if (error instanceof BackupError && error.kind === 'source-unreadable')
        continue
      break
    }
  }
  return { replaced }
}

async function readBackCopies(
  options: BackupRunOptions,
  manifest: Manifest,
  files: readonly { absolute: string; sha256: string; size: number }[],
  referenced: ReadonlySet<string> | undefined,
  known: KnownDamageCheck = { replaced: new Set() },
): Promise<ReadBackResult> {
  const { session, signal, target, loadReadBack } = options

  function errorKind(error: unknown): BackupErrorKind {
    const kind = error instanceof BackupError ? error.kind : 'failed'
    const cause: unknown = error instanceof Error ? error.cause : undefined
    if (
      kind === 'failed' &&
      target === 'ordner' &&
      typeof cause === 'object' &&
      cause !== null &&
      'code' in cause &&
      typeof cause.code === 'string' &&
      folderNetworkErrors.has(cause.code)
    )
      return 'unreachable'
    return kind
  }

  function failure(error: unknown): ReadBackFailure {
    const kind = signal?.aborted ? 'interrupted' : errorKind(error)
    return { completed: false, aborted: kind === 'interrupted', error: kind }
  }

  let input: ReturnType<BackupRunOptions['loadReadBack']>
  try {
    checkAborted(signal)
    input = loadReadBack()
  } catch (error) {
    return { prefix: null, ...failure(error) }
  }

  const { prefix: readBackPrefix, damaged } = input
  const findings = new Set(
    [...damaged].filter((sha256) => !known.replaced.has(sha256)),
  )
  let damagedCopies = 0
  let repairedCopies = known.replaced.size
  let consecutiveErrors = 0
  let listingError: BackupErrorKind | undefined

  async function attempt<T>(
    operation: () => Promise<T>,
    onError?: (error: unknown) => void,
  ) {
    checkAborted(signal)
    try {
      const result = await operation()
      checkAborted(signal)
      return result
    } catch (error) {
      checkAborted(signal)
      if (error instanceof BackupError && error.kind === 'interrupted')
        throw error
      onError?.(error)
      if (++consecutiveErrors >= maxConsecutiveReadBackErrors) throw error
    }
  }

  async function list(path: string) {
    return attempt(
      async () => (await session.list(path)) ?? [],
      (error) => {
        listingError ??= errorKind(error)
      },
    )
  }

  async function readCopy(sha256: string, expectedSize: number | undefined) {
    const checksum = await attempt(async () => {
      const path = objectPath(sha256)
      const size = expectedSize ?? (await session.fileSize(path))
      if (size === undefined) throw new BackupError('failed')
      checkAborted(signal)
      return session.checksum(path, size, signal)
    })
    if (checksum !== undefined) consecutiveErrors = 0
    return checksum
  }

  function repair(sha256: string, sources: readonly (typeof files)[number][]) {
    return replaceCopy(options, manifest.stand, sha256, sources)
  }

  function sourcesFor(hashes: ReadonlySet<string>) {
    const sources = new Map<string, (typeof files)[number][]>()
    if (hashes.size === 0) return sources
    for (const file of files) {
      if (!hashes.has(file.sha256)) continue
      const candidates = sources.get(file.sha256)
      if (candidates) candidates.push(file)
      else sources.set(file.sha256, [file])
    }
    return sources
  }

  async function repairFinding(
    sha256: string,
    sources: readonly (typeof files)[number][] | undefined,
  ) {
    if (!sources) return
    const checksum = await attempt(() => repair(sha256, sources))
    if (checksum === undefined) return
    consecutiveErrors = 0
    if (checksum !== sha256) return
    findings.delete(sha256)
    repairedCopies += 1
  }

  async function checkFinding(
    sha256: string,
    expectedSize: number | undefined,
    sources: readonly (typeof files)[number][] | undefined,
  ) {
    const checksum = await readCopy(sha256, expectedSize)
    if (checksum === sha256) findings.delete(sha256)
    else await repairFinding(sha256, sources)
  }

  const result = () => ({
    prefix: readBackPrefix,
    damagedCopies,
    repairedCopies,
    damaged: [...findings],
  })
  try {
    checkAborted(signal)
    if (
      typeof readBackPrefix !== 'string' ||
      !readBackPrefixPattern.test(readBackPrefix)
    )
      throw new BackupError('failed')

    if (referenced !== undefined) {
      for (const sha256 of findings)
        if (!referenced.has(sha256)) findings.delete(sha256)
    }
    const expectedSizes = new Map<string, number>()
    if (findings.size > 0) {
      for (const { sha256, size } of manifest.files)
        if (findings.has(sha256)) expectedSizes.set(sha256, size)
    }
    const knownSources = sourcesFor(findings)
    const checkedFindings = new Set<string>()
    const newFindings = new Set<string>()
    const prefixes = new Set(
      ((await list(layout.objects)) ?? [])
        .filter(
          ({ kind, name }) => kind === 'folder' && /^[0-9a-f]{2}$/u.test(name),
        )
        .map(({ name }) => name),
    )
    for (const prefix of prefixes) {
      if (!prefix.startsWith(readBackPrefix)) continue
      for (const entry of (await list(`${layout.objects}/${prefix}`)) ?? []) {
        const sha256 = entry.name
        if (
          entry.kind !== 'file' ||
          !shaPattern.test(sha256) ||
          !sha256.startsWith(prefix)
        )
          continue
        // Replaced and read back in full before publishing.
        if (known.replaced.has(sha256)) continue
        if (findings.has(sha256)) {
          checkedFindings.add(sha256)
          await checkFinding(
            sha256,
            expectedSizes.get(sha256) ?? entry.size,
            knownSources.get(sha256),
          )
          continue
        }
        const checksum = await readCopy(sha256, entry.size)
        if (checksum !== undefined && checksum !== sha256) {
          findings.add(sha256)
          newFindings.add(sha256)
          damagedCopies += 1
        }
      }
    }

    for (const sha256 of damaged) {
      if (
        !findings.has(sha256) ||
        known.replaced.has(sha256) ||
        checkedFindings.has(sha256) ||
        !prefixes.has(sha256.slice(0, 2))
      )
        continue
      await checkFinding(
        sha256,
        expectedSizes.get(sha256),
        knownSources.get(sha256),
      )
    }

    const newSources = sourcesFor(newFindings)
    for (const sha256 of newFindings)
      await repairFinding(sha256, newSources.get(sha256))

    checkAborted(signal)
    if (listingError !== undefined)
      return {
        ...result(),
        completed: false,
        aborted: false,
        error: listingError,
      }
    return { ...result(), completed: true, aborted: false }
  } catch (error) {
    return { ...result(), ...failure(error) }
  }
}

async function writeJson(
  session: TargetSession,
  path: string,
  stand: string,
  value: unknown,
) {
  await session.writeFile(
    path,
    `.tmp-${stand}-${randomBytes(6).toString('hex')}`,
    Readable.from([Buffer.from(`${JSON.stringify(value)}\n`)]),
  )
}

export async function readManifest(session: TargetSession, folder: string) {
  const raw = await session.readFile(
    `${layout.stands}/${folder}/${manifestName}`,
    maxManifestBytes,
  )
  return parseManifest(raw.toString('utf8'))
}

/**
 * One backup run (#69): copies the database consistently, writes every
 * archive file the NAS does not have yet, and only then gives the new stand
 * its name. Afterwards it removes the stands the retention (#254) no longer
 * keeps and the objects no stand lists anymore.
 */
export async function runBackup(
  options: BackupRunOptions,
): Promise<BackupRunResult> {
  const { session, signal } = options
  checkAborted(signal)
  await session.makeFolder(layout.root)
  await session.makeFolder(layout.objects)
  await session.makeFolder(layout.stands)
  const rootEntries = (await session.list(layout.root)) ?? []
  const startListing = await session.list(layout.stands)
  const standEntries = startListing ?? []
  // The clean-up removes nothing unless each of these is still listed (#264).
  // The folder was just made, so a target that says it does not exist cannot
  // be trusted: then the clean-up holds (undefined).
  const seenStands =
    startListing &&
    new Set(
      startListing
        .filter(
          ({ kind, name }) => kind === 'folder' && standPattern.test(name),
        )
        .map(({ name }) => name),
    )

  const taken = new Set(
    standEntries.map(({ name }) =>
      name.startsWith(unfinishedPrefix)
        ? name.slice(unfinishedPrefix.length)
        : name,
    ),
  )
  const base = standName(options.now())
  let stand = base
  for (let suffix = 2; taken.has(stand) && suffix < 1000; suffix++)
    stand = `${base}-${suffix}`
  if (taken.has(stand)) throw new BackupError('failed')
  options.onStand?.(stand)
  if (!rootEntries.some(({ name }) => name === 'LIESMICH.txt'))
    await session.writeFile(
      layout.readme,
      `.tmp-${stand}-liesmich`,
      Readable.from([Buffer.from(readmeText)]),
    )

  // The database first. A row may name an original that is not in the
  // archive yet (its row is written just before the file gets its place) or
  // no longer (lost on the server); see `missing` below.
  const database = await copyDatabase(
    options.sqlite,
    options.dataDir,
    options.freeBytes,
  )
  try {
    const listed = await listArchive(options.archiveDir, signal)
    const archive = listed.files
    const total = archive.length * 2 + 1
    let done = 0
    const step = () => options.onProgress?.(++done, total)
    const hashed = await hashArchive(
      options.db,
      options.archiveDir,
      archive,
      signal,
      step,
    )
    // A damaged original never replaces the intact one on the NAS: an
    // intact copy from an older stand takes its place (see below).
    const files = hashed.filter(
      ({ path, sha256 }) => !isDamagedOriginal(path, sha256),
    )
    const purging = new Set(database.purging)
    const damaged = hashed.filter(
      ({ path, sha256 }) =>
        isDamagedOriginal(path, sha256) && !purging.has(path),
    )
    done = archive.length
    options.onProgress?.(done, total)

    const manifest: Manifest = manifestSchema.parse({
      format: 'postfuchs-sicherung',
      version: 1,
      stand,
      createdAt: options.now().toISOString(),
      postfuchsVersion: rootPackage.version,
      database: { sha256: database.sha256, size: database.size },
      files: files.map(({ path, sha256, size }) => ({ path, sha256, size })),
    } satisfies Manifest)
    // Listed before any object is written, so a run elsewhere never removes
    // an object this stand needs.
    // A list a restore would refuse must never become a stand.
    if (Buffer.byteLength(JSON.stringify(manifest)) + 1 > maxManifestBytes)
      throw new BackupError('failed')
    const unfinished = `${layout.stands}/${unfinishedPrefix}${stand}`
    await session.makeFolder(unfinished)
    await writeJson(session, `${unfinished}/${manifestName}`, stand, manifest)

    // Objects on the NAS by name, with their size. An object of the wrong
    // size (e.g. cut short by a power loss on the NAS) counts as missing and
    // is written again: its name alone must not make every later stand rely
    // on damaged bytes.
    const present = new Map<string, Map<string, number | undefined>>()
    async function objectsWith(prefix: string) {
      let names = present.get(prefix)
      if (!names) {
        const folder = `${layout.objects}/${prefix}`
        await session.makeFolder(folder)
        names = new Map(
          ((await session.list(folder)) ?? [])
            .filter(({ kind }) => kind === 'file')
            .map(({ name, size }) => [name, size]),
        )
        present.set(prefix, names)
      }
      return names
    }
    /** Size of an object on the NAS, or undefined if it is not there. */
    async function sizeOf(sha256: string) {
      const names = await objectsWith(sha256.slice(0, 2))
      if (!names.has(sha256)) return undefined
      // A listing without sizes (some SFTP servers): asked file by file.
      return names.get(sha256) ?? (await session.fileSize(objectPath(sha256)))
    }
    async function has(sha256: string, size: number) {
      return (await sizeOf(sha256)) === size
    }

    let uploadedFiles = 0
    let uploadedBytes = 0
    // The database copy is new in every run, so it goes last: a run that
    // keeps failing on an archive file does not leave a copy each time.
    const uploads = [
      ...files.map((file) => ({
        sha256: file.sha256,
        size: file.size,
        source: file.absolute,
        database: false,
      })),
      {
        sha256: database.sha256,
        size: database.size,
        source: database.path,
        database: true,
      },
    ]
    const dropped = new Set<string>()
    /** Objects written by this run (and read while writing). */
    const written = new Set<string>()
    for (const upload of uploads) {
      checkAborted(signal)
      if (!(await has(upload.sha256, upload.size))) {
        try {
          uploadedBytes += await uploadObject(
            session,
            stand,
            upload.source,
            upload.sha256,
            upload.database ? undefined : options.archiveDir,
          )
          uploadedFiles += 1
          written.add(upload.sha256)
          present
            .get(upload.sha256.slice(0, 2))!
            .set(upload.sha256, upload.size)
        } catch (error) {
          // A file that changed or vanished since it was read waits for the
          // next run; the database copy must always be there.
          const changedMeanwhile =
            (error instanceof BackupError &&
              error.kind === 'source-unreadable') ||
            errorCode(error) === 'ENOENT'
          if (upload.database || !changedMeanwhile) throw error
          dropped.add(upload.source)
        }
      }
      if (!upload.database) step()
    }

    // Originals the database copy names but the stand lacks (lost or
    // damaged on the server, changed while read, or a scan whose filing had
    // not finished): counted, so the page says the stand is not complete.
    const listedPaths = new Set(
      files
        .filter(({ absolute }) => !dropped.has(absolute))
        .map(({ path }) => path),
    )
    const missing = new Set(
      database.originals.filter((path) => !listedPaths.has(path)),
    )
    // The newest intact copy an older stand holds of each of them (and of a
    // damaged original) goes into this stand too: its object is on the NAS
    // already. So the newest stand stays complete, and an incomplete stand
    // never pushes out the last good copy of a letter.
    const older = standEntries
      .filter(({ kind, name }) => kind === 'folder' && standPattern.test(name))
      .map(({ name }) => name)
      .sort(newestFirst)
    const wanted = new Set([...missing, ...damaged.map(({ path }) => path)])
    const carried: Manifest['files'] = []
    const fallback = new Map<string, Manifest['files'][number]>()
    const cutShort = new Set<string>()
    // A list that could not be read this time (not one that is damaged):
    // its stand may hold the only copy of something this stand lacks.
    let unreadable = false
    for (const name of older) {
      if (wanted.size === 0) break
      checkAborted(signal)
      let earlier: Manifest
      try {
        earlier = await readManifest(session, name)
      } catch (error) {
        if (!(error instanceof SyntaxError || error instanceof ZodError))
          unreadable = true
        continue
      }
      for (const file of earlier.files) {
        if (!wanted.has(file.path)) continue
        const intact = !isDamagedOriginal(file.path, file.sha256)
        if (!(await has(file.sha256, file.size))) {
          // Its object is gone or of the wrong size: not taken by name below.
          if (intact) cutShort.add(file.path)
          continue
        }
        // A damaged copy only if no stand has an intact one (see below).
        if (!intact) {
          if (!fallback.has(file.path)) fallback.set(file.path, file)
          continue
        }
        wanted.delete(file.path)
        carried.push(file)
      }
    }
    // An original's object is named by its checksum, like its folder: found
    // by that name even when no list that could be read names it (one
    // damaged, or of a stand already removed). Without a size to compare,
    // its content is read back and checked first.
    for (const path of [...wanted]) {
      const sha256 = originalPattern.exec(path)?.[1]
      if (sha256 === undefined || cutShort.has(path)) continue
      const size = await sizeOf(sha256)
      if (size === undefined || size > maxCheckedBytes) continue
      checkAborted(signal)
      const content = await session.readFile(objectPath(sha256), size)
      if (createHash('sha256').update(content).digest('hex') !== sha256)
        continue
      wanted.delete(path)
      carried.push({ path, sha256, size })
    }
    // Still without an intact copy while a list could not be read: that
    // stand and its objects must stay this time.
    const holdPrune = unreadable && wanted.size > 0

    // Without an intact copy, damaged bytes are still better than nothing:
    // the larger of the damaged file here and a damaged copy on the NAS.
    const keptDamaged: typeof damaged = []
    for (const file of damaged) {
      if (!wanted.has(file.path)) continue
      const onNas = fallback.get(file.path)
      if (onNas && onNas.size >= file.size) continue
      checkAborted(signal)
      if (!(await has(file.sha256, file.size))) {
        try {
          uploadedBytes += await uploadObject(
            session,
            stand,
            file.absolute,
            file.sha256,
            options.archiveDir,
          )
          uploadedFiles += 1
          written.add(file.sha256)
          present.get(file.sha256.slice(0, 2))!.set(file.sha256, file.size)
        } catch (error) {
          if (
            !(
              error instanceof BackupError && error.kind === 'source-unreadable'
            ) &&
            errorCode(error) !== 'ENOENT'
          )
            throw error
          continue
        }
      }
      wanted.delete(file.path)
      keptDamaged.push(file)
    }
    for (const [path, file] of fallback) {
      if (!wanted.has(path)) continue
      wanted.delete(path)
      carried.push(file)
    }

    const final: Manifest =
      dropped.size === 0 && carried.length === 0 && keptDamaged.length === 0
        ? manifest
        : manifestSchema.parse({
            ...manifest,
            files: [
              ...manifest.files.filter(
                (_file, index) => !dropped.has(files[index]!.absolute),
              ),
              ...carried,
              ...keptDamaged.map(({ path, sha256, size }) => ({
                path,
                sha256,
                size,
              })),
            ].sort((first, second) => first.path.localeCompare(second.path)),
          } satisfies Manifest)
    if (final !== manifest) {
      if (Buffer.byteLength(JSON.stringify(final)) + 1 > maxManifestBytes)
        throw new BackupError('failed')
      await writeJson(session, `${unfinished}/${manifestName}`, stand, final)
    }
    const published = {
      stand,
      files: final.files.length,
      uploadedFiles,
      uploadedBytes,
      // Each path once: unreadable, damaged, changed while read, or named
      // by the database but not in the archive.
      skippedFiles:
        listed.skipped +
        new Set([
          ...archive
            .map(({ path }) => path)
            .filter((path) => !listedPaths.has(path)),
          ...missing,
        ]).size,
    }
    const kept = files.filter(({ absolute }) => !dropped.has(absolute))
    const known = await checkKnownDamage(options, stand, kept, written)
    checkAborted(signal)
    await session.rename(unfinished, `${layout.stands}/${stand}`)
    options.onPublished?.(published)
    options.onProgress?.(total, total)

    // The stand is complete; a failing clean-up (e.g. the NAS allows
    // writing but not deleting) must not count the run as failed, or every
    // retry would add another full stand.
    let pruneFailed = holdPrune
    let pruneHeld: PruneHold | null = null
    let pruneChecked = false
    let referenced: ReadonlySet<string> | undefined
    if (!holdPrune) {
      try {
        const pruned = await prune(options, stand, seenStands, () => {
          pruneChecked = true
        })
        if (typeof pruned === 'string') {
          pruneHeld = pruned
          options.onPruneHeld?.(pruned)
        } else referenced = pruned
      } catch {
        pruneFailed = true
      }
    }
    const readBack = await readBackCopies(
      options,
      final,
      kept,
      referenced,
      known,
    )
    return { ...published, pruneFailed, pruneHeld, pruneChecked, readBack }
  } finally {
    await removeDatabaseCopy(database.path)
  }
}

/** Newer stands first; "…Z-10" is newer than "…Z-2" of the same second. */
export { newestFirst }

async function removeStand(session: TargetSession, folder: string) {
  const path = `${layout.stands}/${folder}`
  for (const entry of (await session.list(path)) ?? []) {
    if (entry.kind === 'folder') continue
    await session.removeFile(`${path}/${entry.name}`)
  }
  await session.removeFolder(path)
}

/**
 * Keeps the stands the retention asks for (#254) and removes the objects no
 * remaining stand lists. If a stand bears a time that cannot be right, it
 * removes nothing and answers 'clock'; if a stand seen at the start of the
 * run is missing from its list, it answers 'listing', and 'own' if the new
 * one is (#264). Unfinished stands of this PostFuchs are removed; one from
 * elsewhere that is younger than a day may still be running, so its objects
 * stay, and nothing is removed while one cannot be read.
 */
async function prune(
  options: BackupRunOptions,
  stand: string,
  seenStands: ReadonlySet<string> | undefined,
  onChecked: () => void,
): Promise<ReadonlySet<string> | undefined | PruneHold> {
  const { session } = options
  const isStand = (name: string) =>
    standPattern.test(name) || name.startsWith(unfinishedPrefix)
  const standNames = (listing: TargetEntry[] | undefined) =>
    listing &&
    new Set(
      listing
        .filter(({ kind, name }) => kind === 'folder' && isStand(name))
        .map(({ name }) => name),
    )
  const sameNames = (
    first: ReadonlySet<string> | undefined,
    second: ReadonlySet<string> | undefined,
  ) =>
    first !== undefined &&
    second !== undefined &&
    first.size === second.size &&
    [...first].every((name) => second.has(name))

  // A stand missing from the list would lose the objects only it lists, so
  // the list must agree with a second reading before anything is removed.
  // Otherwise this clean-up fails and is logged.
  const standEntries = await session.list(layout.stands)
  const listed = standNames(standEntries)
  if (!sameNames(listed, standNames(await session.list(layout.stands))))
    throw new BackupError('failed')
  // Nothing has been removed yet, so every stand seen at the start, and the
  // new one, must still be listed: when in doubt, nothing is removed (#264).
  // A stand the target leaves out of every list, from the start on, is not
  // noticed here.
  if (!listed!.has(stand)) return 'own'
  if (!seenStands || ![...seenStands].every((name) => listed!.has(name)))
    return 'listing'
  onChecked()
  const entries = standEntries!.filter(({ kind }) => kind === 'folder')
  const complete = entries
    .map(({ name }) => name)
    .filter((name) => standPattern.test(name) && name !== stand)
    .sort(newestFirst)
  const decision = standsToKeep(
    [stand, ...complete],
    stand,
    options.now(),
    options.retention,
    options.timeZone ?? timeZone(),
  )
  if (decision.kind === 'hold') return 'clock'
  const keep = [stand, ...complete].filter((name) => decision.keep.has(name))
  const retiredStands = complete.filter((name) => !keep.includes(name))

  const now = options.now().getTime()
  const protectedStands: string[] = []
  const abandonedStands: string[] = []
  for (const { name } of entries) {
    if (!name.startsWith(unfinishedPrefix)) continue
    const of = name.slice(unfinishedPrefix.length)
    const begun = standTime(of)
    // Not a name PostFuchs gives (someone else put it there): neither
    // protected nor removed, so it cannot stop the clean-up for good.
    if (begun === undefined && !options.ownUnfinished?.has(of)) continue
    const abandoned =
      options.ownUnfinished?.has(of) ||
      (begun !== undefined && now - begun.getTime() > abandonedAfterMs)
    if (abandoned && of !== stand) abandonedStands.push(name)
    else protectedStands.push(name)
  }

  // Every kept and protected list is read before anything is removed: if
  // one is damaged (or still being written), an older stand may be the
  // last good one, so nothing is removed this time.
  const referenced = new Set<string>()
  for (const name of [...keep, ...protectedStands]) {
    let manifest: Manifest
    try {
      manifest = await readManifest(session, name)
    } catch {
      return
    }
    referenced.add(manifest.database.sha256)
    for (const file of manifest.files) referenced.add(file.sha256)
  }
  for (const name of retiredStands) await removeStand(session, name)
  for (const name of abandonedStands) await removeStand(session, name)
  // A run from elsewhere that began meanwhile may rely on objects no stand
  // read above lists: then nothing is removed this time. (One backup folder
  // belongs to one PostFuchs; this only narrows the window.)
  const known = new Set(entries.map(({ name }) => name))
  const currentStands = await session.list(layout.stands)
  const begunMeanwhile = (currentStands ?? []).some(
    ({ name, kind }) =>
      kind === 'folder' &&
      name.startsWith(unfinishedPrefix) &&
      !known.has(name) &&
      standTime(name.slice(unfinishedPrefix.length)) !== undefined,
  )
  if (begunMeanwhile) return
  // Only this run's own removals may change the set of stands.
  const expectedStands = new Set([...known].filter(isStand))
  for (const name of [...retiredStands, ...abandonedStands])
    expectedStands.delete(name)
  if (!sameNames(standNames(currentStands), expectedStands))
    throw new BackupError('failed')
  const liveTemporary = (name: string) =>
    protectedStands.some((folder) =>
      name.startsWith(`.tmp-${folder.slice(unfinishedPrefix.length)}-`),
    )
  const prefixes = await session.list(layout.objects)
  for (const prefix of prefixes ?? []) {
    if (prefix.kind !== 'folder' || !/^[0-9a-f]{2}$/u.test(prefix.name))
      continue
    const folder = `${layout.objects}/${prefix.name}`
    for (const entry of (await session.list(folder)) ?? []) {
      const unused =
        (shaPattern.test(entry.name) && !referenced.has(entry.name)) ||
        (entry.name.startsWith('.tmp-') && !liveTemporary(entry.name))
      if (entry.kind === 'file' && unused)
        await session.removeFile(`${folder}/${entry.name}`)
    }
  }
  // Another stand may appear while the objects are being removed.
  if (
    prefixes === undefined ||
    protectedStands.length > 0 ||
    options.signal?.aborted
  )
    return undefined

  const finalStands = await session.list(layout.stands).catch(() => undefined)
  if (
    sameNames(standNames(finalStands), expectedStands) &&
    !options.signal?.aborted
  )
    return referenced
}
