import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import {
  type FileHandle,
  lstat,
  mkdir,
  open,
  readdir,
  rename,
  rm,
  rmdir,
  unlink,
} from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { and, eq, sql } from 'drizzle-orm'
import type { FastifyBaseLogger } from 'fastify'
import type {
  ingestionEntryProblems,
  ingestionFolderProblems,
  Intake,
} from '@postfuchs/shared'
import { z } from 'zod'
import type { openDatabase } from '../database.js'
import { documents } from '../db/schema.js'
import { refile } from '../folders/filing.js'
import {
  originalArchivePath,
  resolveArchivePath,
  type OriginalKind,
} from './archive.js'
import { arrivalOf, type Arrival } from './arrival.js'
import { errorCode, ProcessingError } from './errors.js'
import { lockLetter } from './letter-lock.js'
import { handoverDirectoryName, isUsableHandoverDirectory } from './handover.js'
import { detectOriginal } from './kind.js'

/** Why an entry in a scan folder or its handover folder is not taken (#17). */
type EntryProblemKind = (typeof ingestionEntryProblems)[number]
type FolderProblemKind = (typeof ingestionFolderProblems)[number]
export type EntryProblem = {
  directory: string
  kind: EntryProblemKind
  /** Raw name from the file system; never logged. */
  name: Buffer
  since: Date
}
export type FolderProblem = {
  directory: string
  kind: FolderProblemKind
  since: Date
}
type Observation = {
  stat: BigIntStats
  since: number
  retryAt?: number
  /** Set while the last attempt failed; cleared by one that did not. */
  problem?: { kind: EntryProblemKind; since: Date }
  /** Recorded name of a handed-over scan, read once it has a problem. */
  name?: Buffer
}
/** An entry that is never taken (e.g. a link), with when it was first seen. */
type Skipped = {
  identity: string
  kind: EntryProblemKind
  since: number
  seen: Date
}
type ScanDirectory = {
  identity?: string
  rejected?: boolean
  rejectedSince?: Date
  unreadableSince?: Date
}
/**
 * Last accepted handover folder, the scan folder it belonged to, and the last
 * refused state, warned once.
 */
type HandoverState = {
  identity?: string
  scanIdentity?: string
  rejected?: string
  rejectedSince?: Date
  /** Creating the folder failed; retried on quiet polls after a pause. */
  notCreatedSince?: Date
  createRetryAt?: number
  /** A known handover folder vanished with the scans waiting in it. */
  lostSince?: Date
}
type HandoverDirectory = { path: string; identity: string }

// Layout of one handed-over scan: <handover>/<uuid>/{info.json,datei}.
const handoverFileName = 'datei'
const infoFileName = 'info.json'
const itemPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u
const infoSchema = z.object({
  source: z.enum(['scan', 'privat']),
  // Missing in scans handed over before #15: not "Altbestand".
  legacy: z.boolean().optional(),
  name: z.string().regex(/^(?:[0-9a-f]{2}){1,255}$/u),
  /** Received complete over SFTP (#68): taken without waiting, also after a restart. */
  received: z.literal(true).optional(),
})
// A file received over SFTP while it is still being written (#68). It lives
// directly in the handover folder, so no other account ever sees it; the
// handover only takes entries named like `itemPattern`.
const receivingPrefix = '.sftp-'
const receivingPattern = /^\.sftp-[0-9a-f]{16}\.part$/u
// How long a received file holds back text recognition until it is archived.
const receivedHoldMs = 10 * 60_000
// A received file's entry is assembled under a hidden name and then renamed
// into place in one step, so the handover never sees it half made.
const assemblingPattern = /^\.sftp-[0-9a-f]{16}\.neu$/u

/** Archive or data folder below their reserve (#69): the scan waits. */
class NoRoomError extends Error {
  readonly code = 'ENOSPC'
  constructor() {
    super('ENOSPC')
  }
}

/** Why a received file cannot be handed over (#68). */
export class ReceiveError extends Error {
  constructor(
    readonly reason: 'blocked',
    options?: ErrorOptions,
  ) {
    super(reason, options)
  }
}

/** A file being received into a scan folder's handover folder (#68). */
export type ReceivingFile = {
  /** Open for reading and writing; the caller writes the data. */
  readonly file: FileHandle
  /**
   * Hands the complete file over like a stable scan from the folder: the
   * next poll archives it without waiting for it to become stable.
   */
  finish(name: Buffer): Promise<void>
  /** Removes the partial file. */
  abort(): Promise<void>
}

// Used if a crash lost the info file of a handed-over scan.
const unknownName = Buffer.from('unbekannt')

const readFlags =
  constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
const uploadSuffixes = [
  '.part',
  '.partial',
  '.tmp',
  '.filepart',
  '.crdownload',
].map((suffix) => Buffer.from(suffix))

// Helper files Windows creates on network shares.
const systemFiles = new Set(['thumbs.db', 'desktop.ini', 'ehthumbs.db'])
// Folders file systems and NAS systems create on their own (e.g. at the
// root of a mounted disk or share); hidden ones are skipped anyway.
const systemFolders = new Set([
  'lost+found',
  '@eadir',
  '@recycle',
  '@recently-snapshot',
  '#recycle',
  '#snapshot',
  '$recycle.bin',
  'system volume information',
])

/**
 * Entries the scanner never takes: undefined for a candidate scan, null for
 * one left alone without a notice (an empty file, a system folder), otherwise the
 * reason shown to the user.
 */
function skippedEntry(name: Buffer, stat: BigIntStats) {
  if (stat.isFile()) {
    if (stat.size === 0n) return null
    // Hard links could pull in files from elsewhere on the same disk.
    return stat.nlink > 1n ? ('hard-link' as const) : undefined
  }
  if (stat.isSymbolicLink()) return 'link' as const
  if (stat.isDirectory())
    return systemFolders.has(name.toString('latin1').toLowerCase())
      ? null
      : ('folder' as const)
  return 'special' as const
}

/** Reading the scan itself failed, e.g. for lack of read permission. */
class ScanReadError extends Error {
  readonly code: string
  constructor(cause: unknown) {
    super(undefined, { cause })
    this.code = errorCode(cause)
  }
}

function readFailure(error: unknown): never {
  throw new ScanReadError(error)
}

function ignoredName(name: Buffer) {
  if (name[0] === 0x2e || name[0] === 0x7e) return true
  if (systemFiles.has(name.toString('latin1').toLowerCase())) return true
  return uploadSuffixes.some((suffix) => {
    if (suffix.length > name.length) return false
    const end = name.subarray(-suffix.length)
    return suffix.every((byte, index) => {
      const actual = end[index]!
      return byte === (actual >= 0x41 && actual <= 0x5a ? actual + 32 : actual)
    })
  })
}

function sameFile(first: BigIntStats, second: BigIntStats) {
  return (
    second.isFile() &&
    first.ino === second.ino &&
    first.dev === second.dev &&
    first.size === second.size &&
    first.mtimeNs === second.mtimeNs
  )
}

async function writeInfo(
  item: string,
  arrival: Arrival,
  name: Buffer,
  received = false,
) {
  const info = await open(join(item, infoFileName), 'wx', 0o600)
  try {
    await info.writeFile(
      JSON.stringify({
        source: arrival.source,
        legacy: arrival.legacy,
        name: name.toString('hex'),
        ...(received ? { received: true } : {}),
      }),
    )
    await info.sync()
  } finally {
    await info.close()
  }
  await syncHandoverDirectory(item)
}

async function readInfo(item: string) {
  try {
    // Never through a link: the record PostFuchs wrote is a plain file.
    const file = await open(join(item, infoFileName), readFlags)
    let text: string
    try {
      text = await file.readFile('utf8')
    } finally {
      await file.close()
    }
    const info = infoSchema.safeParse(JSON.parse(text))
    if (info.success)
      return {
        source: info.data.source,
        legacy: info.data.legacy === true,
        name: Buffer.from(info.data.name, 'hex'),
        received: info.data.received === true,
      }
  } catch (error) {
    // Missing, unreadable, a link or not a file: the scan is taken as
    // "privat". Other errors (e.g. too many open files) are worth another
    // attempt.
    const code = errorCode(error)
    if (
      !['ENOENT', 'EACCES', 'EISDIR', 'ELOOP'].includes(code ?? '') &&
      !(error instanceof SyntaxError)
    )
      throw error
  }
  return undefined
}

/**
 * Removes an item folder without its scan. Never recursive: whatever else
 * might be inside stays.
 */
async function removeItem(item: string) {
  await rm(join(item, infoFileName), { force: true })
  await rmdir(item)
}

async function syncDirectory(path: string) {
  const directory = await open(path, constants.O_RDONLY | constants.O_DIRECTORY)
  try {
    await directory.sync()
  } finally {
    await directory.close()
  }
}

/**
 * Some file systems (e.g. network shares) cannot sync a folder. In the
 * handover folder that only costs crash safety of the bookkeeping: after a
 * crash the scan is back in the scan folder or waits in the handover folder,
 * and a lost record counts as "privat".
 */
async function syncHandoverDirectory(path: string) {
  try {
    await syncDirectory(path)
  } catch (error) {
    if (!['EINVAL', 'ENOTSUP', 'EOPNOTSUPP'].includes(errorCode(error) ?? ''))
      throw error
  }
}

export class Scanner {
  private readonly observations = new Map<string, Map<string, Observation>>()
  private readonly scanDirectories = new Map<string, ScanDirectory>()
  /** Identity of each scan folder as checked right when it was last listed. */
  private readonly listedIdentities = new Map<string, string>()
  /** Handed-over scans per scan folder, keyed by the scan's path. */
  private readonly handedOver = new Map<string, Map<string, Observation>>()
  private readonly handoverDirectories = new Map<string, HandoverState>()
  private readonly reportedItems = new Set<string>()
  /**
   * Entries per scan folder that could not even be examined. Until each is
   * handed over or gone, the folder does not count as read in full (see
   * `poll`); kept across polls that cannot list the folder.
   */
  private readonly held = new Map<string, Set<string>>()
  /** Entries never taken, per scan folder, as seen by the latest poll. */
  private readonly skipped = new Map<string, Map<string, Skipped>>()
  /**
   * Entry problems per scan folder as of the end of its latest poll, so a
   * status request during a poll never sees a half-filled list.
   */
  private readonly publishedProblems = new Map<
    string,
    { scan: EntryProblem[]; handover: EntryProblem[] }
  >()
  /**
   * Received files handed over but not archived yet, per scan folder, keyed
   * by their path in the handover folder.
   */
  private readonly received = new Map<string, Map<string, Observation>>()
  /** When each received file was handed over, counted in hand-overs. */
  private readonly receivedOrder = new Map<string, number>()
  private handOvers = 0
  /** Files being received per scan folder, and how many were ever begun. */
  private readonly receiving = new Map<
    string,
    { active: number; begun: number }
  >()

  constructor(
    private readonly db: ReturnType<typeof openDatabase>['db'],
    private readonly archiveDir: string,
    private readonly logger: FastifyBaseLogger,
    private readonly stableMs: number,
    private readonly incompletePdfMs: number,
    private readonly retryDelayMs: number,
    /** Other configured folders a scan folder must never turn into. */
    private readonly protectedDirectories: readonly string[],
    private readonly clock: () => number = () => performance.now(),
    /** Wall clock for the times shown with problems. */
    private readonly now: () => Date = () => new Date(),
    /** Scan folders whose handover folder could not be created at startup. */
    uncreatedHandovers: readonly string[] = [],
    /**
     * Called right after a document was set to the error state here, so the
     * text recognition forgets its attempts at once (#42) and a quick
     * "Erneut versuchen" starts afresh.
     */
    private readonly onOcrFailed: () => void = () => {},
    /**
     * Whether archive and data folder keep their reserve (#69). Below it a
     * scan waits in the handover folder instead of failing halfway.
     */
    private readonly roomForFiling: (
      bytes: number,
    ) => Promise<boolean> = async () => true,
  ) {
    for (const directory of uncreatedHandovers) {
      this.handoverDirectories.set(directory, {
        notCreatedSince: now(),
        createRetryAt: clock() + retryDelayMs,
      })
    }
  }

  /** Problems of whole scan folders, current as of now. */
  folderProblems(): FolderProblem[] {
    const problems: FolderProblem[] = []
    for (const [directory, state] of this.scanDirectories) {
      const since = state.rejectedSince ?? state.unreadableSince
      if (since)
        problems.push({
          directory,
          kind: state.rejectedSince
            ? 'scan-folder-unavailable'
            : 'scan-folder-unreadable',
          since,
        })
    }
    for (const [directory, state] of this.handoverDirectories) {
      const since = state.rejectedSince ?? state.notCreatedSince
      if (since) problems.push({ directory, kind: 'handover-unusable', since })
      if (state.lostSince)
        problems.push({
          directory,
          kind: 'handover-lost',
          since: state.lostSince,
        })
    }
    return problems
  }

  /** Entries that are not taken, as of the latest poll of each folder. */
  entryProblems(): EntryProblem[] {
    return [...this.publishedProblems.values()].flatMap(
      ({ scan, handover }) => [...scan, ...handover],
    )
  }

  private publish(
    directory: string,
    part: 'scan' | 'handover',
    problems: EntryProblem[],
  ) {
    const published = this.publishedProblems.get(directory) ?? {
      scan: [],
      handover: [],
    }
    published[part] = problems
    this.publishedProblems.set(directory, published)
  }

  /**
   * Takes stable scans out of a scan folder and archives handed-over ones.
   * Returns whether the folder itself could be read in full.
   */
  async poll(
    directory: string,
    intake: Intake,
    stagingDir: string,
    signal: AbortSignal,
  ) {
    const arrival = arrivalOf(intake)
    const previous =
      this.observations.get(directory) ?? new Map<string, Observation>()
    const current = new Map<string, Observation>()
    this.observations.set(directory, current)
    const previousSkipped = this.skipped.get(directory) ?? new Map()
    const skipped = new Map<string, Skipped>()
    this.skipped.set(directory, skipped)
    let names: Buffer[]
    this.listedIdentities.delete(directory)
    try {
      if (!(await this.checkScanDirectory(directory))) {
        this.publishedProblems.delete(directory)
        return false
      }
      names = await readdir(directory, { encoding: 'buffer' })
      if (!(await this.checkScanDirectory(directory))) {
        this.publishedProblems.delete(directory)
        return false
      }
      const identity = this.scanDirectories.get(directory)?.identity
      if (identity) this.listedIdentities.set(directory, identity)
    } catch (error) {
      if (await this.warnUnlessScanDirectoryChanged(directory, error))
        this.scanDirectoryState(directory).unreadableSince ??= this.now()
      // The folder problem stands for everything in it.
      this.publishedProblems.delete(directory)
      return false
    }
    this.scanDirectoryState(directory).unreadableSince = undefined
    let readFully = true
    const held = this.held.get(directory) ?? new Set<string>()
    this.held.set(directory, held)
    let listedAll = true

    const prefix = Buffer.from(directory + sep)
    for (const name of names) {
      if (signal.aborted) break
      const key = name.toString('hex')
      if (ignoredName(name)) {
        held.delete(key)
        continue
      }
      const path = Buffer.concat([prefix, name])
      try {
        const stat = await lstat(path, { bigint: true })
        const skippedKind = skippedEntry(name, stat)
        if (skippedKind !== undefined) {
          held.delete(key)
          if (skippedKind) {
            // A file that still changes (e.g. a growing hard link) has to
            // stay unchanged for the stability period, too.
            const identity = `${skippedKind}:${stat.dev}:${stat.ino}${
              stat.isFile() ? `:${stat.size}:${stat.mtimeNs}` : ''
            }`
            const before = previousSkipped.get(key)
            skipped.set(
              key,
              before?.identity === identity
                ? before
                : {
                    identity,
                    kind: skippedKind,
                    since: this.clock(),
                    seen: this.now(),
                  },
            )
          }
          continue
        }

        const now = this.clock()
        const before = previous.get(key)
        const observation: Observation =
          before && sameFile(before.stat, stat) ? before : { stat, since: now }
        current.set(key, observation)
        const age = now - observation.since
        if (age < this.stableMs || (observation.retryAt ?? 0) > now) continue
        if (
          await this.handOver(directory, path, name, observation, arrival, age)
        ) {
          current.delete(key)
          held.delete(key)
          // It travels on into the handover folder without its old problem.
          observation.problem = undefined
        } else observation.problem = undefined
      } catch (error) {
        if (signal.aborted) break
        const code = errorCode(error)
        if (code !== 'ENOENT' && code !== 'ELOOP') {
          // A scan folder swapped mid-pass is the outage the check reports.
          if (!(await this.checkScanDirectory(directory).catch(() => true))) {
            readFully = false
            listedAll = false
            break
          }
          this.logger.warn({ code })
          // Keep the file and retry later instead of hashing it on every poll.
          const observation = current.get(key)
          if (observation) {
            observation.retryAt = this.clock() + this.retryDelayMs
            // Visible but not readable: like a file that is not finished, it
            // does not hold text recognition back (else one such file could
            // stop it for every letter).
            if (error instanceof ScanReadError) held.delete(key)
            // A handover folder that could not be created is one folder
            // problem, not one problem per waiting scan.
            if (
              !(error instanceof ScanReadError) &&
              this.handoverDirectories.get(directory)?.notCreatedSince
            )
              observation.problem = undefined
            else
              observation.problem = {
                kind:
                  error instanceof ScanReadError &&
                  ['EACCES', 'EPERM'].includes(code)
                    ? 'unreadable'
                    : 'not-movable',
                since: observation.problem?.since ?? this.now(),
              }
          } else {
            // Not even examinable (e.g. no search permission on the folder).
            // Then the folder is not read in full: a private copy of a letter
            // might be among these entries, so the letter's other copy must
            // wait for text recognition and analysis. That holds until the
            // entry is handed over or gone, not just until it can be looked
            // at: it first has to become stable.
            held.add(key)
            const before = previousSkipped.get(key)
            skipped.set(
              key,
              before?.identity === 'unexaminable'
                ? before
                : {
                    identity: 'unexaminable',
                    kind: 'unreadable',
                    since: this.clock(),
                    seen: this.now(),
                  },
            )
          }
        }
      }
    }
    if (signal.aborted) return readFully && held.size === 0
    if (listedAll) {
      // Entries no longer listed are gone and hold nothing back.
      const listed = new Set(names.map((name) => name.toString('hex')))
      for (const key of held) if (!listed.has(key)) held.delete(key)
    }
    if (held.size > 0) readFully = false
    const now = this.clock()
    this.publish(directory, 'scan', [
      ...[...current].flatMap(([key, { problem }]) =>
        problem
          ? [{ directory, name: Buffer.from(key, 'hex'), ...problem }]
          : [],
      ),
      ...[...skipped]
        .filter(([, entry]) => now - entry.since >= this.stableMs)
        .map(([key, entry]) => ({
          directory,
          kind: entry.kind,
          name: Buffer.from(key, 'hex'),
          since: entry.seen,
        })),
    ])
    await this.archiveHandedOver(directory, arrival, stagingDir, signal)
    return readFully
  }

  private scanDirectoryState(directory: string) {
    const state = this.scanDirectories.get(directory) ?? {}
    this.scanDirectories.set(directory, state)
    return state
  }

  /**
   * Validates the handover folder of a scan folder. With `create`, a missing
   * folder is created (e.g. after a share was remounted). That happens right
   * before a scan is handed over, and after a pause while creating it failed
   * (#17); otherwise a quiet poll never writes through the scan folder path.
   */
  private async handoverDirectory(
    directory: string,
    create = false,
  ): Promise<HandoverDirectory | undefined> {
    const path = join(directory, handoverDirectoryName)
    const state = this.handoverDirectories.get(directory) ?? {}
    this.handoverDirectories.set(directory, state)
    const current = () =>
      lstat(path, { bigint: true }).catch((error: unknown) => {
        if (errorCode(error) !== 'ENOENT') throw error
      })
    let stat = await current()
    if (!stat && state.identity) {
      // Scans waiting in it are no longer taken from there (e.g. renamed by
      // the scanner's account where the scan folder has no sticky bit). Only
      // the scan folder it was in can say so: a remounted one simply has no
      // handover folder yet, also when that happened since the last check.
      // With any other folder or none there, it stays known in case its scan
      // folder returns.
      if (await this.lacksHandoverDirectory(directory, state.scanIdentity)) {
        this.logger.warn({ code: 'HANDOVER_DIR_MISSING' })
        // Shown only if scans were waiting in it; an empty one lost nothing.
        if ((this.handedOver.get(directory)?.size ?? 0) > 0)
          state.lostSince ??= this.now()
        state.identity = undefined
      }
    }
    if (!stat) {
      // Nothing refused is in the way anymore; it is created when needed.
      state.rejectedSince = undefined
      if (!create || !(await this.checkScanDirectory(directory))) return
      await mkdir(path, { mode: 0o700 }).catch((error: unknown) => {
        if (errorCode(error) === 'EEXIST') return
        state.notCreatedSince ??= this.now()
        state.createRetryAt = this.clock() + this.retryDelayMs
        throw error
      })
      stat = await current()
    }
    // Still the accepted scan folder, not a link swapped in meanwhile. If it
    // changed, the scan folder check reports that; it is not a problem of
    // the handover folder.
    const scanDirectory = await lstat(directory, { bigint: true })
    const scanIdentity = `${scanDirectory.dev}:${scanDirectory.ino}`
    if (
      !scanDirectory.isDirectory() ||
      scanIdentity !== this.scanDirectories.get(directory)?.identity
    )
      return undefined
    const identity = stat ? `${stat.dev}:${stat.ino}` : 'missing'
    if (
      stat &&
      isUsableHandoverDirectory(stat) &&
      // A rename into a folder on another mount would fail (or not be atomic).
      stat.dev === scanDirectory.dev
    ) {
      // Replaced by another folder of PostFuchs in one step: the scans that
      // waited in the old one are not taken from there anymore either.
      if (
        state.identity !== undefined &&
        state.identity !== identity &&
        state.scanIdentity === scanIdentity &&
        (this.handedOver.get(directory)?.size ?? 0) > 0
      )
        state.lostSince ??= this.now()
      state.identity = identity
      state.scanIdentity = scanIdentity
      state.rejected = undefined
      state.rejectedSince = undefined
      state.notCreatedSince = undefined
      return { path, identity }
    }
    const rejected = `${identity}:${stat?.mode}:${stat?.uid}`
    if (state.rejected !== rejected) {
      this.logger.warn({ code: 'HANDOVER_DIR_INVALID' })
      state.rejected = rejected
    }
    state.rejectedSince ??= this.now()
    return undefined
  }

  /**
   * Whether the scan folder of this identity is there now and has no handover
   * folder. Both are looked up through that one folder, opened once, so a swap
   * in between cannot mix up two folders.
   */
  private async lacksHandoverDirectory(
    directory: string,
    scanIdentity: string | undefined,
  ) {
    const folder = await open(
      directory,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    ).catch((error: unknown) => {
      if (!['ENOENT', 'ENOTDIR', 'ELOOP'].includes(errorCode(error)))
        throw error
    })
    if (!folder) return false
    try {
      const stat = await folder.stat({ bigint: true })
      if (`${stat.dev}:${stat.ino}` !== scanIdentity) return false
      const path = join(`/proc/self/fd/${folder.fd}`, handoverDirectoryName)
      return !(await lstat(path).catch((error: unknown) => {
        if (errorCode(error) !== 'ENOENT') throw error
      }))
    } finally {
      await folder.close()
    }
  }

  /**
   * Moves a stable scan into the handover folder. The rename is atomic, so a
   * file the scanner writes under the same name afterwards stays in the scan
   * folder for a later poll. PostFuchs never deletes anything in the scan
   * folder itself.
   */
  private async handOver(
    directory: string,
    path: Buffer,
    name: Buffer,
    observation: Observation,
    arrival: Arrival,
    age: number,
  ) {
    if (!(await this.checkScanDirectory(directory))) return false
    const handover = await this.handoverDirectory(directory, true)
    if (!handover) return false
    const observed = observation.stat
    const file = await open(path, readFlags).catch(readFailure)
    try {
      const opened = await file.stat({ bigint: true })
      // A second link made since the poll would leave the moved scan stuck
      // in the handover folder, which takes only files with a single link.
      if (!sameFile(observed, opened) || opened.nlink !== 1n) return false
      // A missing end marker is only a reason to wait longer; whether the
      // PDF is actually broken is decided by the PDF tools during processing.
      // The same holds for a photo or bundle without its end (#26).
      const { kind, hasTrailer } = await detectOriginal(
        file,
        Number(observed.size),
      ).catch(readFailure)
      if (kind !== 'other' && !hasTrailer && age < this.incompletePdfMs)
        return false
    } finally {
      await file.close()
    }

    // Everything below goes through the checked handover folder itself,
    // opened once: a folder swapped in under its name meanwhile (possible
    // where the scan folder has no sticky bit) is never written to.
    const folder = await open(
      handover.path,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    )
    const id = randomUUID()
    try {
      const stat = await folder.stat({ bigint: true })
      if (
        !isUsableHandoverDirectory(stat) ||
        `${stat.dev}:${stat.ino}` !== handover.identity
      )
        return false
      // The open folder by its handle (Linux), not looked up again by path.
      const opened = `/proc/self/fd/${folder.fd}`
      const item = join(opened, id)
      await mkdir(item, { mode: 0o700 })
      let moved = false
      try {
        await writeInfo(item, arrival, name)
        await syncHandoverDirectory(opened)
        // Re-check both folders right before the rename: the scan is taken
        // by path, and a handover folder renamed away would hide it.
        if (!(await this.checkScanDirectory(directory))) return false
        if (
          (await this.handoverDirectory(directory))?.identity !==
          handover.identity
        )
          return false
        await rename(path, join(item, handoverFileName))
        moved = true
      } finally {
        if (!moved) await removeItem(item).catch(() => undefined)
      }
    } finally {
      await folder.close()
    }
    // If the scanner replaced the file just before the rename, this is not
    // the observed file, and it has to become stable again before archiving.
    const handedOver = this.handedOver.get(directory) ?? new Map()
    this.handedOver.set(directory, handedOver)
    handedOver.set(join(handover.path, id, handoverFileName), observation)
    return true
  }

  /**
   * Receives a file straight into the handover folder of a scan folder (the
   * SFTP receiver, #68). It never appears in the scan folder itself. Once it
   * is finished it is handed over exactly like a stable scan: same layout,
   * same record of its source ("privat" wins), same archiving; only the
   * waiting for a stable file is skipped, because the end of the upload is
   * known.
   */
  async beginReceive(
    directory: string,
    arrival: Arrival,
  ): Promise<ReceivingFile> {
    if (!(await this.checkScanDirectory(directory)))
      throw new ReceiveError('blocked')
    const handover = await this.handoverDirectory(directory, true).catch(
      () => undefined,
    )
    if (!handover) throw new ReceiveError('blocked')
    // Everything goes through the checked handover folder, opened once.
    const folder = await open(
      handover.path,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    ).catch(() => {
      throw new ReceiveError('blocked')
    })
    let file: FileHandle
    let temporary: string
    const opened = `/proc/self/fd/${folder.fd}`
    try {
      const stat = await folder.stat({ bigint: true })
      if (
        !isUsableHandoverDirectory(stat) ||
        `${stat.dev}:${stat.ino}` !== handover.identity
      )
        throw new ReceiveError('blocked')
      temporary = `${receivingPrefix}${randomBytes(8).toString('hex')}.part`
      file = await open(join(opened, temporary), 'wx+', 0o600)
    } catch (error) {
      await folder.close()
      throw error instanceof ReceiveError ? error : new ReceiveError('blocked')
    }

    const counter = this.receiving.get(directory) ?? { active: 0, begun: 0 }
    this.receiving.set(directory, counter)
    counter.active += 1
    counter.begun += 1
    let done = false
    const release = async () => {
      if (done) return
      done = true
      counter.active -= 1
      await folder.close().catch(() => undefined)
    }
    const removeTemporary = () =>
      rm(join(opened, temporary), { force: true }).catch(() => undefined)

    return {
      file,
      abort: async () => {
        if (done) return
        try {
          await file.close().catch(() => undefined)
          await removeTemporary()
        } finally {
          await release()
        }
      },
      finish: async (name: Buffer) => {
        if (done) throw new ReceiveError('blocked')
        let moved = false
        try {
          await file.sync()
          const stat = await file.stat({ bigint: true })
          await file.close()
          // The folder must still be the accepted handover folder; if it was
          // swapped or renamed away, nothing is put into it.
          if (
            !(await this.checkScanDirectory(directory)) ||
            (await this.handoverDirectory(directory).catch(() => undefined))
              ?.identity !== handover.identity
          )
            throw new ReceiveError('blocked')
          const id = randomUUID()
          const assembling = join(opened, temporary.replace(/\.part$/u, '.neu'))
          const path = join(handover.path, id, handoverFileName)
          await mkdir(assembling, { mode: 0o700 })
          // Looked up right when used: each poll replaces the map.
          // Kept apart from the per-poll map, which a poll running right now
          // would replace: until it is archived, the file counts as being
          // received (see `receiveActivity`).
          const waiting = () => {
            const map = this.received.get(directory) ?? new Map()
            this.received.set(directory, map)
            return map
          }
          let placed = false
          try {
            await writeInfo(assembling, arrival, name, true)
            await rename(
              join(opened, temporary),
              join(assembling, handoverFileName),
            )
            moved = true
            await syncHandoverDirectory(assembling)
            // Taken by the next poll without the waiting periods for a scan
            // that might still be written.
            // Not missing from any listing until it is in place (below).
            this.receivedOrder.set(path, Number.POSITIVE_INFINITY)
            waiting().set(path, {
              stat,
              since:
                this.clock() - Math.max(this.stableMs, this.incompletePdfMs),
            })
            await rename(assembling, join(opened, id))
            placed = true
            this.receivedOrder.set(path, ++this.handOvers)
          } catch (error) {
            waiting().delete(path)
            this.receivedOrder.delete(path)
            await rm(join(assembling, handoverFileName), { force: true }).catch(
              () => undefined,
            )
            await removeItem(assembling).catch(() => undefined)
            throw error
          }
          // In place: from here on it is handed over, whatever happens.
          // A real write error is not confirmed to the scanner; the entry is
          // in place anyway and is archived (a resent copy is the same
          // letter, recognised by its hash).
          if (placed) await syncHandoverDirectory(opened)
        } catch (error) {
          throw error instanceof ReceiveError
            ? error
            : new ReceiveError('blocked', { cause: error })
        } finally {
          if (!moved) {
            await file.close().catch(() => undefined)
            await removeTemporary()
          }
          await release()
        }
      },
    }
  }

  /**
   * The identity (device:inode) of a scan folder as checked when the latest
   * poll listed it, so other work in it can make sure it acts on that folder.
   */
  listedIdentity(directory: string) {
    return this.listedIdentities.get(directory)
  }

  /**
   * Files of a scan folder being received right now, and how many receives
   * were ever begun there: a change means one may have finished meanwhile.
   */
  receiveActivity(directory: string) {
    const counter = this.receiving.get(directory)
    // A received file that still is not archived after a while (e.g. the
    // archive is not writable) stops holding: like a stuck file in a scan
    // folder, it must not stop text recognition for every letter. It is
    // reported as waiting before the archive.
    const now = this.clock()
    const waiting = [...(this.received.get(directory)?.values() ?? [])].filter(
      ({ since }) =>
        now - since <
        Math.max(this.stableMs, this.incompletePdfMs) + receivedHoldMs,
    ).length
    return {
      active: (counter?.active ?? 0) + waiting,
      begun: counter?.begun ?? 0,
    }
  }

  /**
   * Removes files whose receiving was cut short by a crash or restart. Call
   * before the receiver accepts connections; never touches anything else.
   */
  async removeStaleReceives(directory: string) {
    // The scan folder must be known first; else no handover folder is found.
    if (!(await this.checkScanDirectory(directory).catch(() => false))) return
    const handover = await this.handoverDirectory(directory).catch(
      () => undefined,
    )
    if (!handover) return
    const folder = await open(
      handover.path,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    ).catch(() => undefined)
    if (!folder) return
    try {
      const stat = await folder.stat({ bigint: true })
      if (`${stat.dev}:${stat.ino}` !== handover.identity) return
      const opened = `/proc/self/fd/${folder.fd}`
      for (const entry of await readdir(opened)) {
        const path = join(opened, entry)
        const stat = await lstat(path).catch(() => undefined)
        if (receivingPattern.test(entry) && stat?.isFile())
          await rm(path, { force: true })
        // Never acknowledged to the scanner, which reported an error.
        if (assemblingPattern.test(entry) && stat?.isDirectory()) {
          await rm(join(path, handoverFileName), { force: true })
          await removeItem(path).catch(() => undefined)
        }
      }
    } finally {
      await folder.close()
    }
  }

  private async archiveHandedOver(
    directory: string,
    arrival: Arrival,
    stagingDir: string,
    signal: AbortSignal,
  ) {
    let entries: string[]
    let handover: HandoverDirectory | undefined
    // Whether `entries` certainly come from the checked handover folder.
    let listedChecked: boolean
    // Received files handed over after this point may be missing from the
    // listing below without being gone.
    const listedFrom = this.handOvers
    try {
      if (!(await this.checkScanDirectory(directory))) return
      // A folder that could not be created is tried again after a pause,
      // so it recovers without waiting for the next scan.
      const state = this.handoverDirectories.get(directory)
      const retryCreate =
        state?.notCreatedSince !== undefined &&
        (state.createRetryAt ?? 0) <= this.clock()
      handover = await this.handoverDirectory(directory, retryCreate)
      if (!handover) {
        this.publish(directory, 'handover', [])
        return
      }
      // Listed through the checked folder opened once, so the list belongs to
      // it even if a new folder takes its name meanwhile.
      const folder = await open(
        handover.path,
        constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
      ).catch((error: unknown) => {
        // A link or file put in its place since the check is a swap, too.
        if (!['ELOOP', 'ENOTDIR'].includes(errorCode(error))) throw error
      })
      entries = []
      listedChecked = false
      if (folder) {
        try {
          const stat = await folder.stat({ bigint: true })
          // Replaced since the check: handled at the end like a swap.
          listedChecked = `${stat.dev}:${stat.ino}` === handover.identity
          if (listedChecked)
            entries = await readdir(`/proc/self/fd/${folder.fd}`)
        } finally {
          await folder.close()
        }
      }
    } catch (error) {
      await this.warnUnlessScanDirectoryChanged(directory, error)
      this.publish(directory, 'handover', [])
      return
    }
    const previous = this.handedOver.get(directory) ?? new Map()
    const current = new Map<string, Observation>()
    this.handedOver.set(directory, current)
    // Archived in this pass: never waiting anymore, whatever happens next.
    const archived = new Set<string>()

    for (const entry of entries) {
      if (signal.aborted) break
      if (!itemPattern.test(entry)) continue
      const item = join(handover.path, entry)
      const path = join(item, handoverFileName)
      try {
        // Each entry must itself be a closed folder of PostFuchs; a link or a
        // foreign folder is never followed, read or cleaned up.
        if (!isUsableHandoverDirectory(await lstat(item, { bigint: true }))) {
          this.reportOnce(item, 'HANDOVER_ITEM_INVALID')
          continue
        }
        this.reportedItems.delete(item)
        const stat = await lstat(path, { bigint: true }).catch(
          (error: unknown) => {
            if (errorCode(error) !== 'ENOENT') throw error
          },
        )
        if (!stat) {
          // Left over from a stop between creating the item and the rename.
          await removeItem(item).catch((error: unknown) =>
            this.reportOnce(item, errorCode(error)),
          )
          continue
        }
        // Only a deliberate swap during the rename can put anything else
        // here. It is never followed or deleted. An empty file (e.g. a
        // restarted upload) is reported once and taken once it has content.
        if (!stat.isFile() || stat.nlink !== 1n || stat.size === 0n) {
          this.reportOnce(path, 'HANDOVER_ITEM_INVALID')
          continue
        }
        // Valid again: a later problem with it is reported anew.
        this.reportedItems.delete(path)

        const now = this.clock()
        // A received file (#68) is taken as stable from the start.
        let before =
          previous.get(path) ?? this.received.get(directory)?.get(path)
        // After a restart: a file received over SFTP was complete when it was
        // handed over, and it keeps holding text recognition back until it is
        // archived (e.g. the private copy of a letter, #68).
        if (!before) {
          const info = await readInfo(item).catch(() => undefined)
          if (info?.received) {
            before = {
              stat,
              since: now - Math.max(this.stableMs, this.incompletePdfMs),
            }
            const map = this.received.get(directory) ?? new Map()
            this.received.set(directory, map)
            map.set(path, before)
            this.receivedOrder.set(path, 0)
          }
        }
        const observation =
          before && sameFile(before.stat, stat) ? before : { stat, since: now }
        current.set(path, observation)
        const age = now - observation.since
        if (age < this.stableMs || (observation.retryAt ?? 0) > now) continue

        const info = await readInfo(item)
        // "privat" wins if the folder and the recorded source disagree, and
        // when the recorded source is missing or unreadable. "Altbestand"
        // comes from the folder or from the record; it never touches the
        // source.
        const itemArrival: Arrival = {
          source:
            arrival.source === 'scan' && info?.source === 'scan'
              ? 'scan'
              : 'privat',
          legacy: arrival.legacy || info?.legacy === true,
        }
        if (
          await this.ingest(
            directory,
            handover,
            item,
            path,
            info?.name ?? unknownName,
            observation.stat,
            itemArrival,
            stagingDir,
            age,
            signal,
          )
        ) {
          current.delete(path)
          archived.add(path)
          this.received.get(directory)?.delete(path)
          this.receivedOrder.delete(path)
        } else observation.problem = undefined
      } catch (error) {
        if (signal.aborted) break
        const code = errorCode(error)
        if (code !== 'ENOENT' && code !== 'ELOOP') {
          // A scan folder swapped mid-pass is the outage the check reports.
          if (!(await this.checkScanDirectory(directory).catch(() => true)))
            break
          this.logger.warn({ code })
          // Keep the file and retry later instead of hashing it on every poll.
          const observation = current.get(path)
          if (observation) {
            observation.retryAt = this.clock() + this.retryDelayMs
            observation.problem = {
              kind: code === 'ENOSPC' ? 'archive-no-room' : 'archive-failed',
              since: observation.problem?.since ?? this.now(),
            }
            observation.name ??=
              (await readInfo(item).catch(() => undefined))?.name ?? unknownName
          }
        }
      }
    }
    if (signal.aborted) return
    // Replaced or moved away during this pass: its entries were looked up by
    // path in whatever is there now, so scans still waiting in the old folder
    // would be forgotten, and the next pass could not report them as lost.
    // Only scans still listed in the old folder count; one taken out of it
    // before (e.g. rescued by hand) is not waiting anymore.
    const after = await lstat(handover.path, { bigint: true }).catch(
      () => undefined,
    )
    if (
      !listedChecked ||
      !after ||
      `${after.dev}:${after.ino}` !== handover.identity
    ) {
      const listed = new Set(entries)
      for (const [path, observation] of previous) {
        const entry = path.slice(handover.path.length + 1).split(sep)[0] ?? ''
        if (
          !current.has(path) &&
          !archived.has(path) &&
          (!listedChecked || listed.has(entry))
        )
          current.set(path, observation)
      }
    }
    this.publish(
      directory,
      'handover',
      [...current.values()].flatMap(({ problem, name }) =>
        problem ? [{ directory, name: name ?? unknownName, ...problem }] : [],
      ),
    )
    // Received files that are gone from a fully listed handover folder (e.g.
    // taken out by hand) are not waiting anymore.
    if (
      listedChecked &&
      after &&
      `${after.dev}:${after.ino}` === handover.identity
    ) {
      const received = this.received.get(directory)
      for (const path of received?.keys() ?? []) {
        const entry = path.slice(handover.path.length + 1).split(sep)[0] ?? ''
        if (
          !entries.includes(entry) &&
          (this.receivedOrder.get(path) ?? 0) <= listedFrom
        ) {
          received?.delete(path)
          this.receivedOrder.delete(path)
        }
      }
    }
    // Forget reports about entries that are gone.
    for (const reported of this.reportedItems) {
      if (!reported.startsWith(handover.path + sep)) continue
      const entry = reported.slice(handover.path.length + 1).split(sep)[0]
      if (!entry || !entries.includes(entry))
        this.reportedItems.delete(reported)
    }
  }

  /**
   * The scan folder can be moved away between its check and reading it. That
   * is the outage the check reports (once), not a separate read error.
   */
  private async warnUnlessScanDirectoryChanged(
    directory: string,
    error: unknown,
  ) {
    if (!(await this.checkScanDirectory(directory).catch(() => true)))
      return false
    this.logger.warn({ code: errorCode(error) })
    return true
  }

  private async checkScanDirectory(directory: string) {
    await this.rememberInitialIdentities()
    const state = this.scanDirectoryState(directory)
    const stat = await lstat(directory, { bigint: true }).catch(
      (error: unknown) => {
        const code = errorCode(error)
        if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error
      },
    )
    const identity = stat ? `${stat.dev}:${stat.ino}` : 'missing'
    if (stat?.isDirectory() && !stat.isSymbolicLink()) {
      state.identity ??= identity
      if (state.identity === identity) {
        state.rejected = false
        state.rejectedSince = undefined
        return true
      }
      // A remounted network share gets a new identity. Accept it as long as
      // it is not one of the other configured folders (e.g. "privat").
      if (!(await this.isProtectedDirectory(directory, identity))) {
        state.identity = identity
        state.rejected = false
        state.rejectedSince = undefined
        this.logger.info({ code: 'SCAN_DIR_REMOUNTED' })
        return true
      }
    }
    // Warn once per outage: a swap usually passes through several unusable
    // states (missing, then a file or link), which is still one change.
    if (!state.rejected) {
      this.logger.warn({ code: 'SCAN_DIR_CHANGED' })
      state.rejected = true
    }
    state.rejectedSince ??= this.now()
    return false
  }

  /** Identities of all configured folders as seen at the first poll. */
  private initialIdentities: Set<string> | undefined

  private async identityOf(directory: string) {
    const stat = await lstat(directory, { bigint: true }).catch(() => undefined)
    return stat && `${stat.dev}:${stat.ino}`
  }

  private async rememberInitialIdentities() {
    if (this.initialIdentities) return
    const identities = new Set<string>()
    for (const directory of this.protectedDirectories) {
      const identity = await this.identityOf(directory)
      if (identity) identities.add(identity)
    }
    this.initialIdentities = identities
  }

  // Compares with the startup identities too, so moving e.g. the "privat"
  // folder into the place of the scan folder is never accepted.
  private async isProtectedDirectory(scanDirectory: string, identity: string) {
    if (this.initialIdentities?.has(identity)) return true
    for (const directory of this.protectedDirectories) {
      if (directory === scanDirectory) continue
      if ((await this.identityOf(directory)) === identity) return true
    }
    return false
  }

  private async ingest(
    directory: string,
    handover: HandoverDirectory,
    item: string,
    path: string,
    name: Buffer,
    observed: BigIntStats,
    arrival: Arrival,
    stagingDir: string,
    age: number,
    signal: AbortSignal,
  ) {
    // An empty file cannot be read with a bounded stream.
    if (observed.size === 0n) return false
    const staging = join(stagingDir, `${randomUUID()}.tmp`)
    // Re-check the folders right before path-based access to keep the window
    // for a swapped parent folder as small as possible.
    if (!(await this.handoverUnchanged(directory, handover))) return false
    // Keep the reserve-only check for private scans so a copy can still
    // mark an archived letter as private when space is tight.
    const bytes = arrival.source === 'privat' ? 0 : Number(observed.size)
    if (!(await this.roomForFiling(bytes))) throw new NoRoomError()
    const file = await open(path, readFlags)
    let releaseLetter: (() => void) | undefined
    try {
      if (!sameFile(observed, await file.stat({ bigint: true }))) return false
      // Only matters if the scan changed after the handover (see handOver).
      const { kind, hasTrailer } = await detectOriginal(
        file,
        Number(observed.size),
      )
      if (kind !== 'other' && !hasTrailer && age < this.incompletePdfMs)
        return false

      const hash = createHash('sha256')
      const output = await open(staging, 'wx', 0o600)
      try {
        // The signal is checked per chunk instead of being passed to the stream:
        // an already aborted signal makes the stream emit an unhandled error.
        const stream = file.createReadStream({
          autoClose: false,
          start: 0,
          end: Number(observed.size) - 1,
        })
        await output.writeFile(
          (async function* () {
            for await (const chunk of stream as AsyncIterable<Buffer>) {
              signal.throwIfAborted()
              hash.update(chunk)
              yield chunk
            }
          })(),
        )
        if ((await output.stat({ bigint: true })).size !== observed.size)
          return false
        await output.sync()
      } finally {
        await output.close()
      }
      if (!sameFile(observed, await file.stat({ bigint: true }))) return false
      signal.throwIfAborted()

      const sha256 = hash.digest('hex')
      // Held until the handed-over scan is gone (released below): never at
      // the same time as deleting a letter with this file for good (#81).
      releaseLetter = await lockLetter(sha256)
      const document = await (async () => {
        let registered
        try {
          registered = this.register(sha256, name, arrival, kind)
        } catch (error) {
          // That letter is being deleted for good right now: the scan waits
          // in the handover folder and is a new letter afterwards.
          if (errorCode(error) === 'LETTER_BEING_DELETED') return undefined
          throw error
        }
        const original = await resolveArchivePath(
          this.archiveDir,
          registered.originalPath,
        )
        try {
          await this.ensureOriginal(original, staging, sha256, signal)
        } catch (error) {
          if (errorCode(error) === 'ARCHIVE_HASH_MISMATCH') {
            this.db
              .update(documents)
              .set({
                ocrStatus: 'error',
                processingError: new ProcessingError('ORIGINAL_CHANGED')
                  .message,
              })
              .where(eq(documents.id, registered.id))
              .run()
            this.onOcrFailed()
          }
          throw error
        }
        return registered
      })()
      if (!document) return false
      if (document.inTrash)
        this.logger.info({
          documentId: document.id,
          state: 'rescanned-in-trash',
        })

      // A previous run may have restored the original before resetting the error.
      // Recognised again, the letter may reach the analysis: a click from the
      // view of the old error is refused by the new revision (#293).
      this.db
        .update(documents)
        .set({
          ocrStatus: 'pending',
          processingError: null,
          analysisRevision: sql`${documents.analysisRevision} + 1`,
        })
        .where(
          and(
            eq(documents.id, document.id),
            eq(documents.ocrStatus, 'error'),
            eq(
              documents.processingError,
              new ProcessingError('ORIGINAL_MISSING').message,
            ),
          ),
        )
        .run()

      // Photos (#26) wait for text recognition like a PDF, which turns
      // them into one first. Other files are kept, but not processed.
      if (kind === 'other' || kind === 'heif') {
        const error = new ProcessingError(
          kind === 'heif' ? 'HEIF_UNSUPPORTED' : 'NOT_PDF',
        )
        this.db
          .update(documents)
          .set({ ocrStatus: 'error', processingError: error.message })
          .where(eq(documents.id, document.id))
          .run()
        this.onOcrFailed()
        this.logger.warn({
          documentId: document.id,
          state: 'error',
          code: error.code,
        })
      }

      signal.throwIfAborted()
      if (!(await this.handoverUnchanged(directory, handover))) return false
      if (!sameFile(observed, await lstat(path, { bigint: true }))) return false
      // The archive copy and its folders are synced; only now the handed-over
      // scan goes. Its name in the scan folder was freed by the handover.
      await unlink(path)
      await removeItem(item).catch((error: unknown) => {
        // An empty item folder is removed by a later poll.
        this.logger.warn({ code: errorCode(error) })
      })
      this.logger.info({ documentId: document.id, state: 'archived' })
      return true
    } finally {
      releaseLetter?.()
      try {
        await file.close()
      } finally {
        await rm(staging, { force: true })
      }
    }
  }

  private reportOnce(path: string, code: string) {
    if (this.reportedItems.has(path)) return
    this.reportedItems.add(path)
    this.logger.warn({ code })
  }

  private async handoverUnchanged(
    directory: string,
    handover: HandoverDirectory,
  ) {
    return (
      (await this.checkScanDirectory(directory)) &&
      (await this.handoverDirectory(directory))?.identity === handover.identity
    )
  }

  /**
   * Records an archived scan. A copy of a known letter adds nothing, except
   * that a private copy makes the letter private. It never changes whether
   * the letter counts as "Altbestand": that would silently close or open its
   * payment; the user moves a letter by hand instead.
   */
  private register(
    sha256: string,
    name: Buffer,
    { source, legacy }: Arrival,
    kind: OriginalKind,
  ) {
    return this.db.transaction(
      (tx) => {
        const existing = tx
          .select({
            id: documents.id,
            source: documents.source,
            originalPath: documents.originalPath,
            deletedAt: documents.deletedAt,
            purgeStartedAt: documents.purgeStartedAt,
          })
          // trash-guard: a scan of a letter in the trash must find it (#81)
          .from(documents)
          .where(eq(documents.sha256, sha256))
          .get()
        // The letter with this file is being deleted for good right now: the
        // scan stays in the handover folder and is taken in a later round,
        // when it is new again (#81).
        if (existing?.purgeStartedAt)
          throw Object.assign(new Error(), { code: 'LETTER_BEING_DELETED' })
        if (existing) {
          if (source === 'privat' && existing.source === 'scan') {
            tx.update(documents)
              // A decision about its analysis: a click from before is
              // refused by the new revision (#293).
              .set({
                source: 'privat',
                analysisStatus: 'skipped',
                analysisReleasedAt: null,
                analysisRevision: sql`${documents.analysisRevision} + 1`,
              })
              .where(eq(documents.id, existing.id))
              .run()
            // A private letter gets no folder from the analysis (#113).
            // Same connection, so in this transaction.
            this.db.$client
              .prepare('DELETE FROM folder_suggestion WHERE document_id = ?')
              .run(existing.id)
            refile(this.db.$client, new Date())
          }
          // The same letter lies in the trash: it is not filed twice. The
          // trash says it was scanned again and offers to restore it (#81).
          const inTrash = existing.deletedAt !== null
          if (inTrash)
            tx.update(documents)
              .set({ rescannedAt: this.now().toISOString() })
              .where(eq(documents.id, existing.id))
              .run()
          return {
            id: existing.id,
            originalPath: existing.originalPath,
            inTrash,
          }
        }

        const receivedAt = new Date()
        const originalFileName = Array.from(
          // Control and invisible format characters (e.g. bidi overrides) are removed.
          name.toString('utf8').replace(/[\p{Cc}\p{Cf}]/gu, ''),
        )
          .slice(0, 255)
          .join('')
        const created = tx
          .insert(documents)
          .values({
            sha256,
            source,
            legacy,
            originalFileName,
            originalPath: originalArchivePath(sha256, receivedAt, kind),
            receivedAt: receivedAt.toISOString().slice(0, 19).replace('T', ' '),
            ocrStatus: 'pending',
          })
          .returning({ id: documents.id, originalPath: documents.originalPath })
          .get()
        return { ...created, inTrash: false }
      },
      { behavior: 'immediate' },
    )
  }

  private async ensureOriginal(
    original: string,
    staging: string,
    sha256: string,
    signal: AbortSignal,
  ) {
    const targetDirectory = dirname(original)
    try {
      const file = await open(original, readFlags)
      try {
        const stat = await file.stat({ bigint: true })
        const hash = createHash('sha256')
        if (stat.isFile()) {
          for await (const chunk of file.createReadStream({
            autoClose: false,
          }) as AsyncIterable<Buffer>) {
            signal.throwIfAborted()
            hash.update(chunk)
          }
        }
        if (
          hash.digest('hex') !== sha256 ||
          !sameFile(stat, await file.stat({ bigint: true }))
        ) {
          throw Object.assign(new Error(), { code: 'ARCHIVE_HASH_MISMATCH' })
        }
        // Recover if a previous process stopped between rename and chmod.
        if ((stat.mode & 0o777n) !== 0o400n) await file.chmod(0o400)
      } finally {
        await file.close()
      }
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw error
      await mkdir(targetDirectory, { recursive: true, mode: 0o700 })
      await rename(staging, original)
      const file = await open(original, readFlags)
      try {
        await file.chmod(0o400)
      } finally {
        await file.close()
      }
    }

    // Retry these syncs even for an existing original in case a previous
    // attempt stopped after the rename but before the directory entries synced.
    const root = resolve(this.archiveDir)
    for (let directory = targetDirectory; ; directory = dirname(directory)) {
      await syncDirectory(directory)
      if (directory === root) break
    }
  }
}
