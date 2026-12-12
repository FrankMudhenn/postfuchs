import { lstat } from 'node:fs/promises'
import { isAbsolute, join, posix, relative, resolve, sep } from 'node:path'
import { errorCode } from './errors.js'

export const archiveLockName = '.postfuchs-lock.sqlite'

/**
 * Kinds of originals, recognised by their content. A photo letter with
 * several pages is a bundle (a tar file holding the unchanged photos).
 */
export type OriginalKind =
  'pdf' | 'jpeg' | 'png' | 'webp' | 'heif' | 'photos' | 'other'

const originalNames: Record<OriginalKind, string> = {
  pdf: 'original.pdf',
  jpeg: 'original.jpg',
  png: 'original.png',
  webp: 'original.webp',
  heif: 'original.heic',
  photos: 'original.tar',
  other: 'original.bin',
}

export function originalArchivePath(
  sha256: string,
  receivedAt: Date,
  kind: OriginalKind,
) {
  const date = receivedAt.toISOString()
  return posix.join(
    date.slice(0, 4),
    date.slice(5, 7),
    sha256,
    originalNames[kind],
  )
}

/** The kind of an archived original, from its stored path. */
export function originalKind(storedPath: string): OriginalKind {
  const name = posix.basename(storedPath)
  const kind = (Object.keys(originalNames) as OriginalKind[]).find(
    (candidate) => originalNames[candidate] === name,
  )
  return kind ?? 'other'
}

const letterFilePattern = /^\d{4}\/\d{2}\/([0-9a-f]{64})\/[^/]+$/u

/**
 * Whether a stored path names a file directly in the archive folder of the
 * letter with this SHA-256 (YYYY/MM/<sha256>/<name>). A wrong or mixed-up
 * path in the database then never serves another letter's file.
 */
export function inOwnFolder(storedPath: string, sha256: string) {
  return letterFilePattern.exec(storedPath)?.[1] === sha256
}

export function derivativePaths(originalPath: string) {
  const directory = posix.dirname(originalPath)
  return {
    ocr: posix.join(directory, 'durchsuchbar.pdf'),
    thumbnails: posix.join(directory, 'seiten'),
  }
}

export async function resolveArchivePath(
  archiveDir: string,
  storedPath: string,
) {
  const root = resolve(archiveDir)
  const absolute = resolve(root, storedPath)
  const fromRoot = relative(root, absolute)
  if (
    isAbsolute(storedPath) ||
    !fromRoot ||
    fromRoot === '..' ||
    fromRoot.startsWith(`..${sep}`) ||
    fromRoot.startsWith(archiveLockName) ||
    isAbsolute(fromRoot)
  ) {
    throw new ArchivePathError()
  }

  // Config canonicalizes the archive root. Reject links within it, even links
  // pointing to an as-yet nonexistent target.
  let path = root
  for (const component of fromRoot.split(sep)) {
    path = join(path, component)
    try {
      if ((await lstat(path)).isSymbolicLink()) throw new ArchivePathError()
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw error
      break
    }
  }
  return absolute
}

export class ArchivePathError extends Error {
  readonly code = 'ARCHIVE_PATH_INVALID'
}
