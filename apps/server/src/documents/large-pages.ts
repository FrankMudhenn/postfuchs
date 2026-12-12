import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rmdir,
  unlink,
  type FileHandle,
} from 'node:fs/promises'
import { join, posix, resolve } from 'node:path'
import {
  ArchivePathError,
  inOwnFolder,
  resolveArchivePath,
} from '../ingestion/archive.js'
import { withLetterLock } from '../ingestion/letter-lock.js'
import { activeDocument } from './active.js'
import { openArchiveFile } from './files.js'
import type { openDatabase } from '../database.js'

type Sqlite = ReturnType<typeof openDatabase>['sqlite']

/**
 * Larger page images for zooming the preview (#146). The page images made
 * with the text recognition are 600 pixels on their longer side, too coarse
 * for small print at 300 %. A larger one is rendered on request from a
 * verified working copy of the letter's PDF and kept in a cache folder of
 * the archive, `.vorschau/<SHA-256>/seite-NNN.jpg`. It lies outside the
 * `<Jahr>/<Monat>/` layout, so neither the backup nor the storage page
 * count it, and it can be removed at any time: it is made again on request.
 */
export const largePagesFolder = '.vorschau'

export type LargePageLimits = {
  /** Longer side of a rendered page in pixels. */
  longSide: number
  /** Renderings at the same time; more wait in line. */
  concurrent: number
  /** Requests waiting for a free rendering; beyond that the answer is busy. */
  waiting: number
  /** A rendered page larger than this is not used. */
  maxBytes: number
  /** A source PDF larger than this is not copied for rendering. */
  maxSourceBytes: number
  timeoutMs: number
  /** Cached pages older than this are removed. */
  maxAgeMs: number
  /** At most this many cached pages; the oldest go first. */
  maxFiles: number
}

export const defaultLargePageLimits: LargePageLimits = {
  longSide: 2200,
  concurrent: 2,
  waiting: 8,
  maxBytes: 8 * 1024 * 1024,
  maxSourceBytes: 256 * 1024 * 1024,
  timeoutMs: 30_000,
  maxAgeMs: 7 * 24 * 60 * 60_000,
  maxFiles: 400,
}

/** Renders one page of `pdf` to `<prefix>.jpg` (pdftoppm in production). */
export type RenderPage = (
  pdf: string,
  page: number,
  prefix: string,
  longSide: number,
  signal: AbortSignal,
  timeoutMs: number,
) => Promise<void>

export type LargePage =
  | { kind: 'image'; data: Buffer }
  /** No PDF to render from, or rendering failed: the small image serves. */
  | { kind: 'fallback'; originalPath: string }
  | { kind: 'not-found' }
  | { kind: 'busy' }

type Letter = {
  sha256: string
  originalPath: string
  ocrPath: string | null
  pageCount: number | null
}

const sha256Pattern = /^[0-9a-f]{64}$/u
const readFlags =
  constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK

/**
 * The letter to enlarge a page of; none if its stored original is not in its
 * own archive folder (inOwnFolder), since the small page images and the PDF
 * to render from are taken from there.
 */
function letterFor(sqlite: Sqlite, id: number) {
  const letter = sqlite
    .prepare<[number], Letter>(
      `SELECT sha256, original_path AS originalPath, ocr_path AS ocrPath,
         page_count AS pageCount
       FROM ${activeDocument} d WHERE id = ? AND ocr_status = 'complete'`,
    )
    .get(id)
  return letter && inOwnFolder(letter.originalPath, letter.sha256)
    ? letter
    : undefined
}

/** Stored path of a cached large page; only from the SHA-256 and page. */
export function largePagePath(sha256: string, page: number) {
  if (!sha256Pattern.test(sha256) || !Number.isSafeInteger(page) || page < 1)
    throw new Error('invalid large page')
  return posix.join(
    largePagesFolder,
    sha256,
    `seite-${String(page).padStart(3, '0')}.jpg`,
  )
}

/**
 * The PDFs a page may be rendered from, in order: the searchable copy, then
 * a PDF original (for a signed PDF without searchable copy, #16, or one
 * whose copy is lost). Photos always have a searchable copy; other
 * originals have no PDF to render.
 */
function pdfSources(letter: Letter) {
  const sources: { path: string; verify: boolean }[] = []
  if (
    letter.ocrPath !== null &&
    posix.basename(letter.ocrPath) === 'durchsuchbar.pdf' &&
    inOwnFolder(letter.ocrPath, letter.sha256)
  )
    sources.push({ path: letter.ocrPath, verify: false })
  if (posix.basename(letter.originalPath) === 'original.pdf')
    sources.push({ path: letter.originalPath, verify: true })
  return sources
}

const folderFlags =
  constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW

/** A name inside an opened folder, reached through the handle (Linux). */
const inside = (folder: FileHandle, name: string) =>
  `/proc/self/fd/${folder.fd}/${name}`

/** Where each opened cache folder must be (its real path). */
const expectedPlace = new WeakMap<FileHandle, string>()

function moved() {
  return Object.assign(new Error(), { code: 'LARGE_PAGE_MOVED' })
}

/**
 * Checks that an opened folder is still where it was opened, not moved
 * out of the cache meanwhile (as deleting letters does, #81). Called
 * before each use of the handle.
 */
async function checkPlace(folder: FileHandle) {
  const expected = expectedPlace.get(folder)
  const actual = await readlink(`/proc/self/fd/${folder.fd}`).catch(
    () => undefined,
  )
  if (expected === undefined || actual !== expected) throw moved()
}

/** Errors that mean "no folder of ours there" (missing, a file, a link). */
function notOurFolder(error: unknown) {
  const code = errorCode(error, '')
  return code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP'
}

/**
 * Opens the cache folder without following a link, created if asked, and
 * checks that the handle is exactly `<archive>/.vorschau`. Everything below
 * it is reached through handles, each checked for its place before use, so
 * a folder swapped for a link or moved away leads nowhere else.
 */
async function openCacheRoot(archiveDir: string, create: boolean) {
  // The archive folder itself must not be a link (as for deleting, #81).
  const archive = await realpath(archiveDir)
  if (archive !== resolve(archiveDir)) throw moved()
  let path
  try {
    path = await resolveArchivePath(archiveDir, largePagesFolder)
  } catch (error) {
    if (error instanceof ArchivePathError) return undefined
    throw error
  }
  if (create)
    await mkdir(path, { mode: 0o700 }).catch((error: unknown) => {
      if (errorCode(error, '') !== 'EEXIST') throw error
    })
  let folder
  try {
    folder = await open(path, folderFlags)
  } catch (error) {
    if (notOurFolder(error)) return undefined
    throw error
  }
  expectedPlace.set(folder, join(archive, largePagesFolder))
  try {
    await checkPlace(folder)
  } catch (error) {
    await folder.close()
    throw error
  }
  return folder
}

/** Opens a folder inside an opened one without following a link. */
async function openChild(parent: FileHandle, name: string, create: boolean) {
  await checkPlace(parent)
  if (create)
    await mkdir(inside(parent, name), { mode: 0o700 }).catch(
      (error: unknown) => {
        if (errorCode(error, '') !== 'EEXIST') throw error
      },
    )
  let folder
  try {
    folder = await open(inside(parent, name), folderFlags)
  } catch (error) {
    if (notOurFolder(error)) return undefined
    throw error
  }
  expectedPlace.set(folder, join(expectedPlace.get(parent)!, name))
  try {
    await checkPlace(folder)
  } catch (error) {
    await folder.close()
    throw error
  }
  return folder
}

/**
 * Removes the files in a folder of the cache and then the folder, through
 * handles. Links are removed, never followed; a folder inside is left (the
 * cache never makes one), and so is the folder holding it.
 */
async function clearChild(parent: FileHandle, name: string) {
  const folder = await openChild(parent, name, false)
  if (!folder) {
    // A file or link under this name is removed itself.
    await checkPlace(parent)
    await unlink(inside(parent, name)).catch((error: unknown) => {
      if (!['ENOENT', 'EISDIR', 'EPERM'].includes(errorCode(error, '')))
        throw error
    })
    return
  }
  try {
    for (const entry of await readdir(inside(folder, '.'), {
      withFileTypes: true,
    })) {
      if (entry.isDirectory()) continue
      await checkPlace(folder)
      await unlink(inside(folder, entry.name)).catch((error: unknown) => {
        if (errorCode(error, '') !== 'ENOENT') throw error
      })
    }
  } finally {
    await folder.close()
  }
  await checkPlace(parent)
  await rmdir(inside(parent, name)).catch((error: unknown) => {
    if (!['ENOENT', 'ENOTEMPTY', 'ENOTDIR'].includes(errorCode(error, '')))
      throw error
  })
}

/**
 * Removes the cached large pages of one letter (re-recognized, deleted).
 * The cache can always be made again, so a failure never stops the caller;
 * it returns false and the caller logs a fixed code.
 */
export async function removeLargePages(archiveDir: string, sha256: string) {
  if (!sha256Pattern.test(sha256)) return true
  try {
    // No cache folder (or a file or link in its place) means there is
    // nothing of this letter to remove; anything else is a real failure.
    const root = await openCacheRoot(archiveDir, false)
    if (!root) return true
    try {
      await clearChild(root, sha256)
    } finally {
      await root.close()
    }
    return true
  } catch {
    return false
  }
}

/**
 * Removes the whole cache through handles (restoring a backup): every
 * letter folder and leftover working folder, then the cache folder itself.
 * Returns false if something could not be removed.
 */
export async function clearLargePages(archiveDir: string) {
  try {
    const root = await openCacheRoot(archiveDir, false)
    if (!root) return true
    try {
      for (const entry of await readdir(inside(root, '.')))
        await clearChild(root, entry)
    } finally {
      await root.close()
    }
    const path = await resolveArchivePath(archiveDir, largePagesFolder)
    await rmdir(path).catch((error: unknown) => {
      if (!['ENOENT', 'ENOTEMPTY', 'ENOTDIR'].includes(errorCode(error, '')))
        throw error
    })
    return true
  } catch {
    return false
  }
}

export function createLargePages(options: {
  sqlite: Sqlite
  archiveDir: string
  render: RenderPage
  limits?: Partial<LargePageLimits>
  now?: () => Date
  /** Gets only fixed codes, never letter content. */
  warn?: (entry: { documentId?: number; code: string }) => void
}) {
  const { sqlite, archiveDir, render } = options
  const limits = { ...defaultLargePageLimits, ...options.limits }
  const now = options.now ?? (() => new Date())
  const warn = options.warn ?? (() => undefined)
  const running = new Map<string, Promise<LargePage>>()
  const queue: (() => void)[] = []
  let active = 0
  /** Renderings asked for and not finished, waiting ones included. */
  let pendingRenders = 0
  let lastPrune = 0
  let prunePlanned: ReturnType<typeof setTimeout> | undefined

  async function slot() {
    if (active < limits.concurrent) {
      active++
      return
    }
    await new Promise<void>((resolve) => queue.push(resolve))
  }
  function release() {
    const next = queue.shift()
    if (next) next()
    else active--
  }

  /**
   * Copies the first source PDF that opens under the archive rules into the
   * workspace. False if none opens or the original is not the archived one.
   */
  async function copySource(letter: Letter, copy: string, signal: AbortSignal) {
    let file
    let source
    for (source of pdfSources(letter)) {
      file = await openArchiveFile(archiveDir, source.path)
      if (file) break
    }
    if (!file || !source) return false
    if (file.size > limits.maxSourceBytes) {
      file.stream.destroy()
      return false
    }
    let copied = 0
    const hash = createHash('sha256')
    let target
    try {
      target = await open(copy, 'wx', 0o600)
      await target.writeFile(
        (async function* () {
          for await (const chunk of file.stream as AsyncIterable<Buffer>) {
            signal.throwIfAborted()
            copied += chunk.length
            if (copied > limits.maxSourceBytes)
              throw Object.assign(new Error(), { code: 'LARGE_PAGE_SOURCE' })
            hash.update(chunk)
            yield chunk
          }
        })(),
      )
    } finally {
      file.stream.destroy()
      await target?.close()
    }
    // The original is immutable; a changed one is never rendered.
    return !source.verify || hash.digest('hex') === letter.sha256
  }

  async function renderUnderLock(id: number, page: number): Promise<LargePage> {
    // The letter may have changed while waiting (re-recognized, deleted).
    const letter = letterFor(sqlite, id)
    if (!letter?.pageCount || page > letter.pageCount)
      return { kind: 'not-found' }
    const fallback = {
      kind: 'fallback',
      originalPath: letter.originalPath,
    } as const
    if (!pdfSources(letter).length) return fallback
    // Any failure (full disk, rights) leaves the small image to show.
    try {
      return await renderInWorkspace(id, page, letter)
    } catch (error) {
      warn({ documentId: id, code: errorCode(error, 'LARGE_PAGE_FAILED') })
      return fallback
    }
  }

  async function renderInWorkspace(
    id: number,
    page: number,
    letter: Letter,
  ): Promise<LargePage> {
    const root = await openCacheRoot(archiveDir, true)
    if (!root) throw Object.assign(new Error(), { code: 'LARGE_PAGE_CACHE' })
    let name: string | undefined
    let work: FileHandle | undefined
    try {
      // A fresh private folder, used only through its handle; the helper
      // gets it as its descriptor 3 (see renderPage).
      name = posix.basename(await mkdtemp(inside(root, '.arbeit-')))
      work = await openChild(root, name, false)
      if (!work) throw Object.assign(new Error(), { code: 'LARGE_PAGE_CACHE' })
      // One deadline for copying and rendering, so a slow drive cannot hold
      // the letter's lock longer than that.
      const deadline = Date.now() + limits.timeoutMs
      const signal = AbortSignal.timeout(limits.timeoutMs)
      await checkPlace(work)
      const copy = inside(work, 'quelle.pdf')
      if (!(await copySource(letter, copy, signal))) {
        warn({ documentId: id, code: 'LARGE_PAGE_SOURCE_INVALID' })
        return { kind: 'fallback', originalPath: letter.originalPath }
      }
      const prefix = inside(work, 'seite')
      try {
        await checkPlace(work)
        await render(
          copy,
          page,
          prefix,
          limits.longSide,
          signal,
          Math.max(1, deadline - Date.now()),
        )
      } catch (error) {
        warn({ documentId: id, code: errorCode(error, 'LARGE_PAGE_FAILED') })
        return { kind: 'fallback', originalPath: letter.originalPath }
      }
      const output = `${prefix}.jpg`
      await checkPlace(work)
      const info = await lstat(output).catch(() => undefined)
      if (!info?.isFile() || info.size > limits.maxBytes) {
        warn({ documentId: id, code: 'LARGE_PAGE_TOO_LARGE' })
        return { kind: 'fallback', originalPath: letter.originalPath }
      }
      const data = await readFile(output, { flag: readFlags })
      if (
        data.length < 3 ||
        data[0] !== 0xff ||
        data[1] !== 0xd8 ||
        data[2] !== 0xff
      )
        return { kind: 'fallback', originalPath: letter.originalPath }
      let target
      try {
        // Through checked handles: neither a swapped or moved folder nor a
        // link in place of the image can send it anywhere else.
        target = await openChild(root, letter.sha256, true)
        if (!target)
          throw Object.assign(new Error(), { code: 'LARGE_PAGE_CACHE' })
        await checkPlace(work)
        await checkPlace(target)
        await rename(
          inside(work, 'seite.jpg'),
          inside(target, posix.basename(largePagePath(letter.sha256, page))),
        )
      } catch (error) {
        // Not cached this time; the page is still shown.
        warn({ documentId: id, code: errorCode(error, 'LARGE_PAGE_CACHE') })
      } finally {
        await target?.close()
      }
      return { kind: 'image', data }
    } finally {
      await work?.close()
      if (name !== undefined)
        await clearChild(root, name).catch(() => {
          warn({ documentId: id, code: 'LARGE_PAGE_CLEANUP' })
        })
      await root.close()
    }
  }

  async function renderPageOnce(
    id: number,
    page: number,
    sha256: string,
  ): Promise<LargePage> {
    // Every request counts from the start, also while it waits for the
    // letter, so the limit holds however the requests are spread.
    if (pendingRenders >= limits.concurrent + limits.waiting)
      return { kind: 'busy' }
    pendingRenders++
    try {
      // Deleting for good and a new text recognition of this letter wait
      // for the rendering, and it for them. The slot is taken only with the
      // letter's lock, so pages of one letter do not block other letters.
      return await withLetterLock(sha256, async () => {
        await slot()
        try {
          return await renderUnderLock(id, page)
        } finally {
          release()
        }
      })
    } finally {
      pendingRenders--
      void prune()
    }
  }

  async function get(id: number, page: number) {
    const letter = letterFor(sqlite, id)
    if (!letter?.pageCount || page > letter.pageCount)
      return { kind: 'not-found' } as const
    if (!pdfSources(letter).length)
      return { kind: 'fallback', originalPath: letter.originalPath } as const
    const cached = await openArchiveFile(
      archiveDir,
      largePagePath(letter.sha256, page),
    )
    if (cached) {
      // The letter may have gone to the trash or into a new text
      // recognition while the file was opened.
      const now = letterFor(sqlite, id)
      if (
        now?.sha256 === letter.sha256 &&
        now.pageCount &&
        page <= now.pageCount
      ) {
        void prune()
        return { kind: 'cached', ...cached } as const
      }
      cached.stream.destroy()
      return { kind: 'not-found' } as const
    }
    const key = `${letter.sha256}:${page}`
    let pending = running.get(key)
    if (!pending) {
      pending = renderPageOnce(id, page, letter.sha256).finally(() =>
        running.delete(key),
      )
      running.set(key, pending)
    }
    return pending
  }

  /**
   * Removes cached pages that are too old or beyond the limit (oldest
   * first), and empty letter folders. At most once a minute unless forced.
   */
  async function prune(force = false) {
    const time = now().getTime()
    if (!force && time - lastPrune < 60_000) {
      // Run it later, so the limits hold even if only cache hits follow.
      prunePlanned ??= setTimeout(
        () => {
          prunePlanned = undefined
          void prune(true)
        },
        60_000 - (time - lastPrune),
      )
      prunePlanned.unref?.()
      return
    }
    lastPrune = time
    let root
    try {
      root = await openCacheRoot(archiveDir, false)
      if (!root) return
      const files: { folder: string; name: string; mtime: number }[] = []
      const folders: string[] = []
      for (const entry of await readdir(inside(root, '.'))) {
        if (!sha256Pattern.test(entry)) continue
        // A folder removed meanwhile (letter deleted) is skipped.
        const folder = await openChild(root, entry, false).catch(
          () => undefined,
        )
        if (!folder) continue
        folders.push(entry)
        try {
          for (const name of await readdir(inside(folder, '.'))) {
            const info = await lstat(inside(folder, name)).catch(
              () => undefined,
            )
            if (info) files.push({ folder: entry, name, mtime: info.mtimeMs })
          }
        } catch {
          // Gone meanwhile.
        } finally {
          await folder.close()
        }
      }
      files.sort((a, b) => b.mtime - a.mtime)
      for (const [index, file] of files.entries()) {
        if (index < limits.maxFiles && time - file.mtime <= limits.maxAgeMs)
          continue
        const folder = await openChild(root, file.folder, false)
        if (!folder) continue
        try {
          await checkPlace(folder)
          await unlink(inside(folder, file.name)).catch(() => undefined)
        } finally {
          await folder.close()
        }
      }
      for (const folder of folders) {
        await checkPlace(root)
        await rmdir(inside(root, folder)).catch(() => undefined)
      }
    } catch (error) {
      warn({ code: errorCode(error, 'LARGE_PAGE_PRUNE') })
    } finally {
      await root?.close()
    }
  }

  /** On start: leftovers of interrupted renderings, then the limits. */
  async function prepare() {
    const root = await openCacheRoot(archiveDir, false)
    if (root) {
      try {
        for (const entry of await readdir(inside(root, '.')))
          if (entry.startsWith('.arbeit-')) await clearChild(root, entry)
      } finally {
        await root.close()
      }
    }
    await prune(true)
  }

  /** Stops a planned clean-up (on close). */
  function stop() {
    clearTimeout(prunePlanned)
    prunePlanned = undefined
  }

  return { get, prune, prepare, stop }
}

function errorCode(error: unknown, fallback: string) {
  const code = (error as { code?: unknown } | undefined)?.code
  return typeof code === 'string' ? code : fallback
}

export type LargePages = ReturnType<typeof createLargePages>
