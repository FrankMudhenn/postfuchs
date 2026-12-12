import { constants } from 'node:fs'
import { open, readlink } from 'node:fs/promises'
import { posix, resolve, sep } from 'node:path'
import { derivativePaths, resolveArchivePath } from '../ingestion/archive.js'

const readFlags =
  constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK

/**
 * Opens a file inside the archive for delivery. The stored path is resolved
 * by resolveArchivePath, which rejects paths outside the archive and links
 * inside it; O_NOFOLLOW also refuses a link as the last component. After
 * opening, the file the handle really points to must be exactly that path
 * inside the archive (a folder swapped for a link in between is caught) and
 * have no second hard link (which could point at a file outside, as the
 * scanner also rules).
 * Returns undefined if the file is missing or not a regular file.
 */
export async function openArchiveFile(archiveDir: string, storedPath: string) {
  let file
  let path
  try {
    path = await resolveArchivePath(archiveDir, storedPath)
    file = await open(path, readFlags)
  } catch {
    return undefined
  }
  const stat = await file.stat().catch(() => undefined)
  if (
    !stat?.isFile() ||
    stat.nlink !== 1 ||
    // Exactly the file asked for: a folder on the way swapped for a link to
    // another letter's folder would still lie inside the archive.
    (await readlink(`/proc/self/fd/${file.fd}`).catch(() => undefined)) !==
      path ||
    !(await insideArchive(archiveDir, file.fd))
  ) {
    await file.close()
    return undefined
  }
  return { stream: file.createReadStream(), size: stat.size }
}

/**
 * Where an open handle really points (Linux), checked against the archive.
 * The archive path was canonicalized at start (config.ts), so the handle must
 * lie below exactly that path: an archive folder (or a folder above it)
 * replaced by a link later leads somewhere else and is refused, instead of
 * taking the link's target as the archive.
 */
export async function insideArchive(archiveDir: string, fd: number) {
  try {
    const target = await readlink(`/proc/self/fd/${fd}`)
    const root = resolve(archiveDir)
    return target.startsWith(root.endsWith(sep) ? root : root + sep)
  } catch {
    return false
  }
}

/** Stored path of the preview image of one page (1-based). */
export function pageImagePath(originalPath: string, page: number) {
  return posix.join(
    derivativePaths(originalPath).thumbnails,
    `seite-${String(page).padStart(3, '0')}.jpg`,
  )
}
