import { randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import {
  access,
  link,
  lstat,
  open,
  readdir,
  readlink,
  rename,
  rm,
} from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Readable } from 'node:stream'
import {
  checkPhoto,
  looksLikePhotoBundle,
  PhotoBundleError,
  readPhotoBundle,
  type PhotoProblem,
} from '@postfuchs/shared'
import { errorCode } from '../ingestion/errors.js'
import {
  handoverDirectoryName,
  isUsableHandoverDirectory,
} from '../ingestion/handover.js'

export class UploadError extends Error {
  constructor(
    readonly code:
      | 'TOO_LARGE'
      | 'NOT_PDF'
      | 'EMPTY'
      | 'UNAVAILABLE'
      | 'BLOCKED'
      | 'NOT_PHOTOS'
      | 'TOO_MANY_PAGES'
      | 'PHOTO',
    /** For PHOTO: which photo of the letter is refused, and why. */
    readonly photo?: { page: number; problem: PhotoProblem },
  ) {
    super(code)
  }
}

/** What an upload must be: a PDF, or a bundle of photos of one letter (#26). */
export type UploadFormat = 'pdf' | 'photos'
const extensions: Record<UploadFormat, string> = { pdf: 'pdf', photos: 'tar' }
// Enough of a bundle's start to see its first header.
const bundleHeadLength = 265

const pdfMagic = Buffer.from('%PDF-')
const temporaryPrefix = '.postfuchs-upload-'
const staleAfterMs = 60 * 60 * 1000

/** Network shares may not support syncing a folder; the file itself is synced. */
async function syncDirectory(directory: string) {
  try {
    const handle = await open(
      directory,
      constants.O_RDONLY | constants.O_DIRECTORY,
    )
    try {
      await handle.sync()
    } finally {
      await handle.close()
    }
  } catch {
    // Best effort only.
  }
}

/**
 * Removes leftovers of uploads interrupted by a crash or restart. A partial
 * file with a second link belongs to a finished upload whose final name
 * already exists; it goes at once, so the scanner (which skips files with
 * several links) can take the letter.
 */
export async function removeStaleUploads(directory: string) {
  const now = Date.now()
  for (const name of await readdir(directory).catch(() => [])) {
    if (!name.startsWith(temporaryPrefix) || !name.endsWith('.part')) continue
    const path = join(directory, name)
    const stat = await lstat(path).catch(() => undefined)
    if (stat?.isFile() && (stat.nlink > 1 || now - stat.mtimeMs > staleAfterMs))
      await rm(path, { force: true })
  }
}

/** The path an open handle really points to (Linux). */
function handlePath(fd: number) {
  return readlink(`/proc/self/fd/${fd}`)
}

/** Device and inode of a file, to tell whether two names are one file. */
export type FileIdentity = { dev: bigint; ino: bigint }

/**
 * The finished file must be the file that was written and checked, as a
 * single link in the folder that was checked at the start. If the path was
 * swapped meanwhile (e.g. "privat" pointing to the scan folder), or another
 * file was put under the temporary name before it was published, the file
 * is removed again before the scanner takes it (the scanner waits until a
 * file has been stable for a while).
 */
export async function checkPlacement(
  final: string,
  folder: FileHandle,
  written: FileIdentity,
) {
  let placed = false
  try {
    const file = await open(final, constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      const [stat, filePath, folderPath] = await Promise.all([
        file.stat({ bigint: true }),
        handlePath(file.fd),
        handlePath(folder.fd),
      ])
      placed =
        stat.isFile() &&
        stat.dev === written.dev &&
        stat.ino === written.ino &&
        stat.nlink === 1n &&
        dirname(filePath) === folderPath
    } finally {
      await file.close()
    }
  } catch {
    // Missing or unreadable: not placed.
  }
  if (!placed) {
    await rm(final, { force: true })
    throw new UploadError('UNAVAILABLE')
  }
}

/**
 * Turns the name the browser sent into a safe file name for the scan folder:
 * only the last path component, no control characters, no characters that
 * are special on file systems or network shares, never hidden.
 */
export function uploadFileName(
  rawName: string | undefined,
  suffix: string,
  extension = 'pdf',
) {
  let name = rawName ?? ''
  try {
    name = decodeURIComponent(name)
  } catch {
    name = ''
  }
  // Every step below is linear in the length of the name. The trailing
  // characters are removed by an index loop: the regular expression
  // /[\s.]+$/ takes quadratic time on long runs of spaces (#83).
  let cleaned = (name.split(/[/\\]/u).pop() ?? '')
    .normalize('NFC')
    .replace(new RegExp(`\\.${extension}$`, 'iu'), '')
    .replace(/[^\p{L}\p{N} ._()-]/gu, '_')
    .replace(/^[\s.~_-]+/u, '')
  let end = cleaned.length
  while (end > 0 && /[\s.]/u.test(cleaned.charAt(end - 1))) end--
  cleaned = cleaned.slice(0, end)
  const characters = Array.from(cleaned).slice(0, 100)
  // File systems and network shares allow 255 bytes per name.
  while (Buffer.byteLength(characters.join('')) > 200) characters.pop()
  const stem = characters.join('').trim()
  return `${stem || 'Hochgeladen'}-${suffix}.${extension}`
}

/**
 * A letter put into a scan folder whose handover folder cannot be used would
 * only lie there, so the upload must not look successful (#17). A missing
 * handover folder is fine: ingestion creates it before taking the scan.
 */
async function checkHandover(folder: FileHandle, folderDevice: bigint) {
  const stat = await lstat(
    join(`/proc/self/fd/${folder.fd}`, handoverDirectoryName),
    { bigint: true },
  ).catch((error: unknown) => {
    if (errorCode(error) === 'ENOENT') return undefined
    throw new UploadError('BLOCKED')
  })
  if (!stat) return
  if (!isUsableHandoverDirectory(stat) || stat.dev !== folderDevice)
    throw new UploadError('BLOCKED')
  // PostFuchs must be able to move scans into it.
  await access(
    join(`/proc/self/fd/${folder.fd}`, handoverDirectoryName),
    constants.W_OK | constants.X_OK,
  ).catch(() => {
    throw new UploadError('BLOCKED')
  })
}

async function identity(directory: string) {
  const stat = await lstat(directory, { bigint: true }).catch(() => undefined)
  return stat?.isDirectory() && !stat.isSymbolicLink()
    ? `${stat.dev}:${stat.ino}`
    : undefined
}

/**
 * Puts an uploaded PDF into a scan folder, so it takes exactly the same way
 * as a scanned letter (archive, text recognition, analysis). The data is
 * written to a hidden file first, which the scanner ignores, and gets its
 * final name only once it is complete and synced.
 *
 * Writes the upload into `directory` only if it is a real folder and not the
 * same folder as any of `otherDirectories`: if "privat" were replaced by a link
 * to the scan folder, a private letter would otherwise reach the analysis.
 */
export async function receiveUpload(
  body: Readable,
  directory: string,
  rawName: string | undefined,
  maxBytes: number,
  otherDirectories: string[] = [],
  format: UploadFormat = 'pdf',
) {
  // The checked folder stays open: whatever happens to the path meanwhile,
  // the finished file must end up in exactly this folder.
  const folder = await open(
    directory,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  ).catch(() => {
    throw new UploadError('UNAVAILABLE')
  })
  const output = await (async () => {
    const stat = await folder.stat({ bigint: true })
    const target = `${stat.dev}:${stat.ino}`
    for (const other of otherDirectories) {
      if ((await identity(other)) === target)
        throw new UploadError('UNAVAILABLE')
    }
    await checkHandover(folder, stat.dev)
    await removeStaleUploads(directory)
    const temporary = join(
      directory,
      `${temporaryPrefix}${randomBytes(8).toString('hex')}.part`,
    )
    // A folder PostFuchs may not write to cannot get a handover folder
    // either: ingestion could never take the letter. Readable too: a bundle
    // of photos is checked before it gets its name.
    const handle = await open(temporary, 'wx+', 0o600).catch(
      (error: unknown) => {
        if (['EACCES', 'EPERM', 'EROFS'].includes(errorCode(error)))
          throw new UploadError('BLOCKED')
        throw error
      },
    )
    return { temporary, handle }
  })().catch(async (error: unknown) => {
    await folder.close()
    throw error
  })
  try {
    return await writeUpload(
      body,
      directory,
      rawName,
      maxBytes,
      output,
      folder,
      format,
    )
  } finally {
    await folder.close()
  }
}

async function writeUpload(
  body: Readable,
  directory: string,
  rawName: string | undefined,
  maxBytes: number,
  { temporary, handle: output }: { temporary: string; handle: FileHandle },
  folder: FileHandle,
  format: UploadFormat,
) {
  try {
    let size = 0
    let head = Buffer.alloc(0)
    // Stopping early (too large, not a PDF) must not destroy the request:
    // the route still answers with the reason.
    for await (const chunk of body.iterator({
      destroyOnReturn: false,
    }) as AsyncIterable<Buffer>) {
      size += chunk.length
      if (size > maxBytes) throw new UploadError('TOO_LARGE')
      if (format === 'pdf' && head.length < pdfMagic.length) {
        head = Buffer.concat([head, chunk]).subarray(0, pdfMagic.length)
        if (!pdfMagic.subarray(0, head.length).equals(head))
          throw new UploadError('NOT_PDF')
      }
      if (format === 'photos' && head.length < bundleHeadLength) {
        head = Buffer.concat([head, chunk]).subarray(0, bundleHeadLength)
        if (head.length === bundleHeadLength && !looksLikePhotoBundle(head))
          throw new UploadError('NOT_PHOTOS')
      }
      let written = 0
      while (written < chunk.length) {
        const { bytesWritten } = await output.write(chunk, written)
        written += bytesWritten
      }
    }
    if (size === 0) throw new UploadError('EMPTY')
    if (format === 'pdf' && !head.equals(pdfMagic))
      throw new UploadError('NOT_PDF')
    if (format === 'photos') await checkPhotoBundle(output, size)
    await output.sync()
    // The file just checked, by its handle: whatever is published under the
    // temporary name below must be this very file. The handle stays open
    // until that is checked, so its inode number cannot pass to another file.
    const { dev, ino } = await output.stat({ bigint: true })

    for (;;) {
      const fileName = uploadFileName(
        rawName,
        randomBytes(4).toString('hex'),
        extensions[format],
      )
      // link() never replaces an existing file, unlike rename(); the hidden
      // temporary file is removed below.
      const final = join(directory, fileName)
      try {
        await link(temporary, final)
      } catch (error) {
        const code = errorCode(error)
        if (code === 'EEXIST') continue
        // Network shares without hard links: rename, which the random suffix
        // and the check right before keep from replacing another file.
        if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'].includes(code ?? ''))
          throw error
        if (
          await lstat(final).then(
            () => true,
            () => false,
          )
        )
          continue
        await rename(temporary, final)
      }
      await rm(temporary, { force: true })
      await syncDirectory(directory)
      await checkPlacement(final, folder, { dev, ino })
      return fileName
    }
  } finally {
    await output.close().catch(() => undefined)
    await rm(temporary, { force: true })
  }
}

/**
 * Checks a bundle of photos as written to disk, before it gets its name in
 * the scan folder: the strict layout of the bundle, and every photo by its
 * content and size, before anything decodes it. Ingestion checks it again.
 */
async function checkPhotoBundle(file: FileHandle, size: number) {
  const read = async (offset: number, length: number) => {
    const buffer = Buffer.alloc(length)
    const { bytesRead } = await file.read(buffer, 0, length, offset)
    return buffer.subarray(0, bytesRead)
  }
  let entries
  try {
    entries = await readPhotoBundle(size, read)
  } catch (error) {
    if (!(error instanceof PhotoBundleError)) throw error
    if (error.code === 'too-many-pages') throw new UploadError('TOO_MANY_PAGES')
    if (error.code === 'too-large' && error.page)
      throw new UploadError('PHOTO', { page: error.page, problem: 'too-large' })
    throw new UploadError('NOT_PHOTOS')
  }
  for (const [index, entry] of entries.entries()) {
    const result = await checkPhoto(
      (offset, length) =>
        read(entry.offset + offset, Math.min(length, entry.size - offset)),
      entry.size,
    )
    const problem =
      'problem' in result
        ? result.problem
        : result.format === entry.format
          ? undefined
          : 'not-image'
    if (problem) throw new UploadError('PHOTO', { page: index + 1, problem })
  }
}
