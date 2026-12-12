import type { Readable } from 'node:stream'
import type { BackupErrorKind } from '@postfuchs/shared'

/**
 * Why a backup stopped; only a fixed kind, never a path, name or message of
 * the target (it may contain names of letters).
 */
export class BackupError extends Error {
  constructor(
    readonly kind: BackupErrorKind,
    options?: ErrorOptions,
  ) {
    super(kind, options)
  }
}

export function checkAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw new BackupError('interrupted')
}

export type TargetEntry = {
  name: string
  /** A link counts as "other": PostFuchs never follows one. */
  kind: 'file' | 'folder' | 'other'
  /** Size in bytes, for files (undefined if the target cannot tell). */
  size?: number
}

/**
 * A connection to where backups go (#69). Every path is relative to the
 * folder the household set up and made only of names PostFuchs chose (see
 * `checkRelativePath`); no path from a letter ever reaches it.
 *
 * Writing never changes an existing file in place: a new file is written
 * under a temporary name in the same folder, flushed and then renamed, so an
 * interrupted write leaves the previous state untouched. An encrypting
 * wrapper could later sit in front of `writeFile` and `readFile`.
 */
export interface TargetSession {
  /**
   * Whether `replaceFile` can put a file in place of an existing one safely
   * (temporary name, then an atomic replace); false for WebDAV and FTP, and
   * for SFTP without `posix-rename@openssh.com` and `fsync@openssh.com`.
   */
  readonly canReplace: boolean
  /** Entries of a folder, or undefined if it does not exist. */
  list(path: string): Promise<TargetEntry[] | undefined>
  /** Creates a folder; nothing happens if it already exists as a folder. */
  makeFolder(path: string): Promise<void>
  /**
   * Writes a file via `<folder>/<temporaryName>` and renames it to `path`.
   * The temporary name must start with ".tmp-". Resolves with the bytes
   * written.
   */
  writeFile(
    path: string,
    temporaryName: string,
    content: Readable,
  ): Promise<number>
  /**
   * Atomically replaces an existing file, or returns false if unsupported.
   * Aborting before the rename discards the temporary file.
   */
  replaceFile(
    path: string,
    temporaryName: string,
    content: Readable,
    signal?: AbortSignal,
  ): Promise<boolean>
  /** Size of a file, or undefined if there is no file of that name. */
  fileSize(path: string): Promise<number | undefined>
  /** Hashes a complete file only if it has exactly the expected size. */
  checksum(
    path: string,
    expectedSize: number,
    signal?: AbortSignal,
  ): Promise<string>
  /** Reads a whole file of at most `maxBytes`. */
  readFile(path: string, maxBytes: number): Promise<Buffer>
  /** Renames a file or folder; fails if the new name exists. */
  rename(from: string, to: string): Promise<void>
  removeFile(path: string): Promise<void>
  /** Removes an empty folder. */
  removeFolder(path: string): Promise<void>
  close(): Promise<void>
}

export interface BackupTarget {
  open(signal?: AbortSignal): Promise<TargetSession>
}

const namePattern = /^[A-Za-z0-9._-]{1,128}$/u

/**
 * Accepts only paths of plain names joined by "/": no "." or "..", no
 * empty part, no leading "/". Throws for anything else.
 */
export function checkRelativePath(path: string) {
  const parts = path.split('/')
  if (
    parts.length === 0 ||
    parts.length > 8 ||
    !parts.every((part) => namePattern.test(part) && !/^\.+$/u.test(part))
  )
    throw new BackupError('failed', {
      cause: new Error('invalid backup path'),
    })
  return parts
}

export function checkTemporaryName(name: string) {
  if (!/^\.tmp-[A-Za-z0-9_-]{1,100}$/u.test(name))
    throw new BackupError('failed', {
      cause: new Error('invalid temporary name'),
    })
  return name
}
