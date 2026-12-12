// Removes the archived files of a letter deleted for good (#81). This is the
// one place where PostFuchs deletes in the archive, so it trusts nothing:
//
// - The folder comes from the stored path only if that path has exactly the
//   shape PostFuchs gives it (<year>/<month>/<sha256 of the letter>/original.*).
// - It goes through resolveArchivePath (inside the archive, no links on the
//   way), and every folder is then opened without following a link; its real
//   place is read back from the open handle and must be exactly the expected
//   one. Everything else happens through these handles (/proc/self/fd, Linux),
//   so a folder swapped for a link meanwhile is never entered.
// - Only names PostFuchs creates there are removed, and only as plain files:
//   the original, the searchable PDF and the page images. A link is never
//   followed and never removed, nor is anything else; it stays, the folder
//   with it, and is counted for the log.
// - Removing a name never touches a second hard link of the same file (e.g.
//   in a backup outside the archive).
import { constants } from 'node:fs'
import {
  lstat,
  open,
  readdir,
  readlink,
  realpath,
  rmdir,
  unlink,
  type FileHandle,
} from 'node:fs/promises'
import { join, posix, resolve } from 'node:path'
import { resolveArchivePath } from '../ingestion/archive.js'
import { errorCode } from '../ingestion/errors.js'

const storedOriginal =
  /^(\d{4})\/(\d{2})\/([0-9a-f]{64})\/original\.(?:pdf|jpg|png|webp|heic|tar|bin)$/u
const originalNames = [
  'original.pdf',
  'original.jpg',
  'original.png',
  'original.webp',
  'original.heic',
  'original.tar',
  'original.bin',
]
const searchableName = 'durchsuchbar.pdf'
const pagesName = 'seiten'
const pageName = /^seite-\d{3,6}\.jpg$/u

const directoryFlags =
  constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW

/**
 * The archive folder of a letter (relative, e.g. "2026/11/<sha256>"), or
 * undefined if the stored path is not one PostFuchs could have written for
 * this letter: then nothing is deleted.
 */
export function letterFolder(sha256: string, originalPath: string) {
  const match = storedOriginal.exec(originalPath)
  if (!match || match[3] !== sha256) return undefined
  const month = Number(match[2])
  if (month < 1 || month > 12) return undefined
  return posix.dirname(originalPath)
}

export type RemovedFiles = {
  /** Files removed. */
  removed: number
  /** Entries left in place because PostFuchs did not create them as such. */
  left: number
}

type Directory = { handle: FileHandle; path: string; expected: string }

/**
 * Opens a folder by its name inside an open folder without following a
 * link, and checks that the handle really points to `expected`.
 */
async function openFolder(
  parent: string,
  name: string,
  expected: string,
): Promise<Directory | undefined> {
  let handle
  try {
    handle = await open(join(parent, name), directoryFlags)
  } catch (error) {
    const code = errorCode(error)
    // Missing, or not a folder / a link (ENOTDIR, ELOOP): not entered.
    if (code === 'ENOENT') return undefined
    if (code === 'ENOTDIR' || code === 'ELOOP') throw new LeftInPlace()
    throw error
  }
  try {
    const stat = await handle.stat()
    const target = await readlink(`/proc/self/fd/${handle.fd}`)
    if (!stat.isDirectory() || target !== expected) throw new LeftInPlace()
  } catch (error) {
    await handle.close()
    throw error
  }
  return { handle, path: `/proc/self/fd/${handle.fd}`, expected }
}

class LeftInPlace extends Error {
  readonly code = 'TRASH_ENTRY_LEFT'
}

/** Removes a plain file by name inside an open folder; never a link. */
async function removeFile(
  folder: Directory,
  name: string,
  result: RemovedFiles,
) {
  let stat
  try {
    stat = await lstat(join(folder.path, name))
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return
    throw error
  }
  if (!stat.isFile()) {
    result.left += 1
    return
  }
  // The folder must still be where it was checked: an open handle follows a
  // folder that was moved meanwhile (e.g. into a backup), so nothing more is
  // deleted then.
  if ((await readlink(folder.path)) !== folder.expected) throw new LeftInPlace()
  try {
    await unlink(join(folder.path, name))
    result.removed += 1
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error
  }
}

async function removeEmptyFolder(parent: Directory, name: string) {
  try {
    await rmdir(join(parent.path, name))
    return true
  } catch (error) {
    const code = errorCode(error)
    if (code === 'ENOENT') return true
    if (code === 'ENOTEMPTY' || code === 'EEXIST') return false
    throw error
  }
}

/**
 * Removes the files of one letter from its archive folder and the folder
 * itself once it is empty. Safe to repeat: what is already gone is skipped,
 * so a purge that stopped halfway simply runs again.
 */
export async function removeLetterFiles(
  archiveDir: string,
  folder: string,
): Promise<RemovedFiles> {
  const result: RemovedFiles = { removed: 0, left: 0 }
  if (!/^\d{4}\/\d{2}\/[0-9a-f]{64}$/u.test(folder))
    throw new Error('unexpected archive folder')
  // Inside the archive and no link on the way; throws otherwise.
  await resolveArchivePath(archiveDir, folder)
  // Where the folders must really be, as the open handles report it. The
  // archive was canonicalized at start (config.ts); if it now resolves
  // elsewhere (replaced by a link), nothing is deleted.
  const root = await realpath(archiveDir)
  if (root !== resolve(archiveDir)) throw new Error('archive moved')
  const name = posix.basename(folder)
  const expectedParent = join(root, posix.dirname(folder))
  const expected = join(root, folder)

  let parent: Directory | undefined
  let letter: Directory | undefined
  try {
    try {
      parent = await openFolder(
        posix.dirname(expectedParent),
        posix.basename(expectedParent),
        expectedParent,
      )
    } catch (error) {
      if (error instanceof LeftInPlace) return { ...result, left: 1 }
      throw error
    }
    // Nothing left of this letter: done.
    if (!parent) return result
    try {
      letter = await openFolder(parent.path, name, expected)
    } catch (error) {
      if (error instanceof LeftInPlace) return { ...result, left: 1 }
      throw error
    }
    if (!letter) return result

    // Page images first, then their folder.
    let pages: Directory | undefined
    try {
      pages = await openFolder(
        letter.path,
        pagesName,
        join(expected, pagesName),
      )
    } catch (error) {
      if (!(error instanceof LeftInPlace)) throw error
      result.left += 1
    }
    if (pages) {
      try {
        for (const entry of await readdir(pages.path)) {
          if (pageName.test(entry)) await removeFile(pages, entry, result)
          else result.left += 1
        }
        // Removed page images stay removed after a power loss, even when
        // the folder itself stays because something else is left in it.
        await pages.handle.sync()
      } finally {
        await pages.handle.close()
      }
      await removeEmptyFolder(letter, pagesName)
    }

    await removeFile(letter, searchableName, result)
    for (const original of originalNames)
      await removeFile(letter, original, result)

    // Whatever else is there was not made by PostFuchs and stays.
    const remaining = await readdir(letter.path)
    const counted = remaining.filter(
      (entry) =>
        entry === pagesName ||
        entry === searchableName ||
        originalNames.includes(entry),
    ).length
    result.left += remaining.length - counted
    await letter.handle.sync()
    await letter.handle.close()
    letter = undefined
    if (remaining.length === 0 && (await removeEmptyFolder(parent, name)))
      await parent.handle.sync()
    return result
  } finally {
    await letter?.handle.close()
    await parent?.handle.close()
  }
}
