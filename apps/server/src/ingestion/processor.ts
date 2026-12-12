import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import {
  type FileHandle,
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  rename,
  rm,
} from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  checkPhoto,
  maxAutoProcessedPages,
  maxPhotoBytes,
  maxPhotoUploadBytes,
  PhotoBundleError,
  photoExtensions,
  readPhotoBundle,
  type PhotoFormat,
  type QualityWarning,
} from '@postfuchs/shared'
import { and, eq, gt, inArray, isNull, lte, sql } from 'drizzle-orm'
import type { FastifyBaseLogger } from 'fastify'
import type { openDatabase } from '../database.js'
import { interruptedAnalysis } from '../analysis/dispatch.js'
import { maxPdfBytes } from '../analysis/read-pdf.js'
import { documents } from '../db/schema.js'
import { activeDocuments } from '../documents/active.js'
import { removeLargePages } from '../documents/large-pages.js'
import { canProcessPages } from '../documents/page-limit.js'
import {
  derivativePaths,
  originalKind,
  resolveArchivePath,
  type OriginalKind,
} from './archive.js'
import { errorCode, OcrRefusedError, ProcessingError } from './errors.js'
import { detectOriginal } from './kind.js'
import { withLetterLock } from './letter-lock.js'
import type { PdfTools, PhotoPage } from './tools.js'

type Database = ReturnType<typeof openDatabase>['db']
type PendingDocument = Pick<
  typeof documents.$inferSelect,
  'id' | 'originalPath' | 'sha256' | 'pageLimitReleasedAt'
>

/**
 * Queues a document for OCR again. A document that is currently being
 * processed or held by the page limit is left alone. A reset can also put
 * a failed letter back on hold. The letter may reach the analysis again
 * afterwards, so its analysis revision goes up (#293); for a click,
 * `revision` is the one the page showed and is checked in the same write.
 */
export function reprocessDocument(
  db: Database,
  id: number,
  now = new Date(),
  revision?: number,
): 'queued' | 'running' | 'not-found' | 'held' | 'reset-held' | 'changed' {
  return db.transaction((tx) => {
    const document = tx
      .select({
        ocrStatus: activeDocuments.ocrStatus,
        analysisStatus: activeDocuments.analysisStatus,
        heldPageCount: activeDocuments.heldPageCount,
        pageLimitReleasedAt: activeDocuments.pageLimitReleasedAt,
      })
      .from(activeDocuments)
      .where(eq(activeDocuments.id, id))
      .get()
    if (!document) return 'not-found'
    if (document.ocrStatus === 'running') return 'running'
    const unreleasedHold =
      document.heldPageCount !== null && document.pageLimitReleasedAt === null
    if (document.ocrStatus === 'pending' && unreleasedHold) return 'held'
    const changes = tx
      .update(documents)
      .set({
        ocrStatus: 'pending',
        processingError: null,
        analysisRevision: sql`${documents.analysisRevision} + 1`,
        // Completed letters have already passed OCR. Keep them eligible when
        // requeued, without recording a user click that never happened.
        ...(document.ocrStatus === 'complete' &&
        document.pageLimitReleasedAt === null
          ? { pageLimitReleasedAt: now.toISOString() }
          : {}),
        // An analysis running right now belongs to the old text: its answer
        // is discarded even if the new text recognition finishes first.
        // Keep a possibly delivered attempt on hold until the user retries.
        ...(document.analysisStatus === 'running' ? interruptedAnalysis() : {}),
      })
      .where(
        and(
          eq(documents.id, id),
          revision === undefined
            ? undefined
            : eq(documents.analysisRevision, revision),
        ),
      )
      .run().changes
    if (changes === 0) return 'changed'
    return document.ocrStatus === 'error' && unreleasedHold
      ? 'reset-held'
      : 'queued'
  })
}

function withStatus(id: number, status: 'pending' | 'running') {
  return and(eq(documents.id, id), eq(documents.ocrStatus, status))
}

/** Limit housekeeping to the IDs that actually have state in memory. */
function trackedDocuments(ids: Iterable<number>) {
  return sql`${activeDocuments.id} IN (SELECT value FROM json_each(${JSON.stringify([...ids])}))`
}

async function hashFile(file: FileHandle, signal: AbortSignal) {
  const hash = createHash('sha256')
  for await (const chunk of file.createReadStream({
    autoClose: false,
    start: 0,
  }) as AsyncIterable<Buffer>) {
    signal.throwIfAborted()
    hash.update(chunk)
  }
  return hash.digest('hex')
}

/**
 * Copies the archived original into the OCR workspace and verifies the copy.
 * The tools only ever see this copy, so even a misbehaving or killed tool
 * cannot touch the original in the archive.
 */
async function copyOriginal(
  original: string,
  copy: string,
  sha256: string,
  kind: OriginalKind,
  signal: AbortSignal,
): Promise<OriginalKind> {
  const readFlags =
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  const source = await open(original, readFlags).catch((error: unknown) => {
    if (errorCode(error) === 'ENOENT')
      throw new ProcessingError('ORIGINAL_MISSING')
    throw error
  })
  try {
    if (!(await source.stat()).isFile())
      throw new ProcessingError('ORIGINAL_MISSING')
    const hash = createHash('sha256')
    const target = await open(copy, 'wx', 0o600)
    try {
      await target.writeFile(
        (async function* () {
          for await (const chunk of source.createReadStream({
            autoClose: false,
          }) as AsyncIterable<Buffer>) {
            signal.throwIfAborted()
            hash.update(chunk)
            yield chunk
          }
        })(),
      )
    } finally {
      await target.close()
    }
    // The original is immutable; never derive text from altered content.
    if (hash.digest('hex') !== sha256)
      throw new ProcessingError('ORIGINAL_CHANGED')
  } finally {
    await source.close()
  }

  await chmod(copy, 0o400)
  const file = await open(copy, readFlags)
  try {
    // Check the copy itself, read back through the file system, before any
    // tool reads it.
    if ((await hashFile(file, signal)) !== sha256)
      throw Object.assign(new Error(), { code: 'OCR_COPY_MISMATCH' })
    // The content must still be what the scanner archived it as. A file
    // archived as "original.bin" before photos were supported (#26) is taken
    // by its content, so retrying such a photo works.
    const found = (await detectOriginal(file, (await file.stat()).size)).kind
    const effective = kind === 'other' && found !== 'pdf' ? found : kind
    if (effective === 'heif') throw new ProcessingError('HEIF_UNSUPPORTED')
    if (effective === 'other' || found !== effective)
      throw new ProcessingError(
        kind === 'pdf' || kind === 'other' ? 'NOT_PDF' : 'PHOTOS_INVALID',
      )
    return effective
  } finally {
    await file.close()
  }
}

/**
 * Checks a photo before any tool decodes it: its content must be the
 * expected format, and size and pixel count must be within the limits
 * (a small file can claim a gigantic picture).
 */
async function checkPhotoFile(path: string, format: PhotoFormat) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const { size } = await file.stat()
    const result = await checkPhoto(async (offset, length) => {
      const buffer = Buffer.alloc(Math.max(0, Math.min(length, size - offset)))
      const { bytesRead } = await file.read(buffer, 0, buffer.length, offset)
      return buffer.subarray(0, bytesRead)
    }, size)
    if ('problem' in result) {
      throw new ProcessingError(
        result.problem === 'heif'
          ? 'HEIF_UNSUPPORTED'
          : result.problem === 'too-large' ||
              result.problem === 'too-many-pixels'
            ? 'IMAGE_TOO_LARGE'
            : 'IMAGE_UNREADABLE',
      )
    }
    if (result.format !== format) throw new ProcessingError('IMAGE_UNREADABLE')
  } finally {
    await file.close()
  }
}

/**
 * The pages of a photo letter, as files in the OCR workspace: the single
 * photo itself, or the photos unpacked from a bundle in their order. The
 * bundle is read by its strict table of contents only; names inside it are
 * never used as paths.
 */
async function preparePhotos(
  kind: Exclude<OriginalKind, 'pdf' | 'heif' | 'other'>,
  input: string,
  workspace: string,
  signal: AbortSignal,
): Promise<PhotoPage[]> {
  if (kind !== 'photos') {
    await checkPhotoFile(input, kind)
    return [{ path: input, rotation: 0 }]
  }
  const bundle = await open(input, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const { size } = await bundle.stat()
    if (size > maxPhotoUploadBytes)
      throw new ProcessingError('PHOTOS_TOO_LARGE')
    const entries = await readPhotoBundle(size, async (offset, length) => {
      const buffer = Buffer.alloc(length)
      const { bytesRead } = await bundle.read(buffer, 0, length, offset)
      return buffer.subarray(0, bytesRead)
    }).catch((error: unknown) => {
      if (!(error instanceof PhotoBundleError)) throw error
      throw new ProcessingError(
        error.code === 'too-many-pages'
          ? 'PHOTOS_TOO_MANY'
          : error.code === 'too-large'
            ? 'IMAGE_TOO_LARGE'
            : 'PHOTOS_INVALID',
      )
    })
    const pages: PhotoPage[] = []
    for (const [index, entry] of entries.entries()) {
      signal.throwIfAborted()
      const path = join(
        workspace,
        `seite-${String(index + 1).padStart(3, '0')}.${photoExtensions[entry.format]}`,
      )
      const target = await open(path, 'wx', 0o600)
      try {
        await target.writeFile(
          bundle.createReadStream({
            autoClose: false,
            start: entry.offset,
            end: entry.offset + entry.size - 1,
          }),
          // Stopping PostFuchs does not wait for a large page to be copied.
          { signal },
        )
      } finally {
        await target.close()
      }
      await chmod(path, 0o400)
      await checkPhotoFile(path, entry.format)
      pages.push({ path, rotation: entry.rotation })
    }
    return pages
  } finally {
    await bundle.close()
  }
}

const outputReadFlags =
  constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK

async function syncDirectory(path: string) {
  try {
    const directory = await open(
      path,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    )
    try {
      await directory.sync()
    } finally {
      await directory.close()
    }
  } catch (error) {
    // Some file systems (e.g. network shares) cannot sync a directory.
    if (!['EINVAL', 'ENOTSUP', 'EOPNOTSUPP'].includes(errorCode(error)))
      throw error
  }
}

async function checkAndSyncThumbnail(path: string) {
  const file = await open(path, outputReadFlags)
  try {
    const stat = await file.stat()
    const start = Buffer.alloc(3)
    const end = Buffer.alloc(2)
    // A renderer can exit successfully after writing only part of a JPEG.
    if (
      !stat.isFile() ||
      stat.size < 5 ||
      (await file.read(start, 0, 3, 0)).bytesRead !== 3 ||
      !start.equals(Buffer.from([0xff, 0xd8, 0xff])) ||
      (await file.read(end, 0, 2, stat.size - 2)).bytesRead !== 2 ||
      !end.equals(Buffer.from([0xff, 0xd9]))
    )
      throw new ProcessingError('OCR_FAILED', { transient: true })
    await file.chmod(0o600)
    await file.sync()
  } finally {
    await file.close()
  }
}

async function normalizeThumbnails(directory: string, pageCount: number) {
  const names = await readdir(directory)
  const pages = new Set<number>()
  for (const name of names) {
    const page = Number(/^seite-(\d+)\.jpg$/u.exec(name)?.[1])
    if (
      !Number.isInteger(page) ||
      page < 1 ||
      page > pageCount ||
      pages.has(page)
    ) {
      throw new ProcessingError('OCR_FAILED')
    }
    pages.add(page)
    const source = join(directory, name)
    const normalized = `seite-${String(page).padStart(3, '0')}.jpg`
    await checkAndSyncThumbnail(source)
    if (name !== normalized) await rename(source, join(directory, normalized))
  }
  // pdftoppm does not check every write of a page image (e.g. on a full
  // disk) and may end without an error; missing pages are worth another try.
  if (pages.size !== pageCount)
    throw new ProcessingError('OCR_FAILED', { transient: true })
}

/** Attempts at a document before a passing failure becomes final. */
const maxSystemFailures = 3

export class Processor {
  private readonly missingSince = new Map<number, number>()
  /**
   * Claims whose final status could not be written to the database, with
   * the status still to be written (waiting again, or the final error).
   */
  private readonly stuckRunning = new Map<
    number,
    {
      outcome: {
        ocrStatus: 'pending' | 'error'
        processingError: string | null
      }
      originalPath: string
    }
  >()
  /**
   * Passing failures (e.g. disk full, a killed helper) per document, retried
   * later.
   */
  private readonly systemFailures = new Map<
    number,
    { count: number; retryAt: number }
  >()

  constructor(
    private readonly db: Database,
    private readonly archiveDir: string,
    private readonly pdfTools: PdfTools,
    private readonly logger: FastifyBaseLogger,
    private readonly missingOriginalGraceMs: number,
    private readonly retryDelayMs: number,
    private readonly onTextRecognized?: () => void,
    private readonly clock: () => number = () => performance.now(),
  ) {}

  /** Documents waiting for another attempt after a passing failure. */
  retrying() {
    return [...this.systemFailures.keys()]
  }

  /**
   * Forgets the attempts of documents that left the queue while waiting for
   * another attempt (e.g. the scan loop found the original changed), so a
   * later "Erneut versuchen" starts afresh, with all attempts and no pause.
   * Called by both loops, so this happens within moments even while a long
   * OCR run occupies the text recognition.
   */
  forgetLeftDocuments() {
    if (this.systemFailures.size === 0) return
    const waiting = new Set(
      this.db
        .select({ id: activeDocuments.id })
        .from(activeDocuments)
        .where(
          and(
            inArray(activeDocuments.ocrStatus, ['pending', 'running']),
            canProcessPages(activeDocuments),
            trackedDocuments(this.systemFailures.keys()),
          ),
        )
        .all()
        .map(({ id }) => id),
    )
    for (const id of this.systemFailures.keys()) {
      if (!waiting.has(id)) this.systemFailures.delete(id)
    }
  }

  /** Processes the next pending document with an ID up to `settledId`. */
  async processNext(
    stagingDir: string,
    signal: AbortSignal,
    settledId = Number.MAX_SAFE_INTEGER,
  ) {
    for (const [id, { outcome, originalPath }] of this.stuckRunning) {
      try {
        // A missing original may have come back meanwhile (the scan loop
        // resets only letters in the error state): then it waits again.
        const missingOriginal =
          outcome.processingError ===
          new ProcessingError('ORIGINAL_MISSING').message
        this.db
          .update(documents)
          .set(
            missingOriginal && (await this.originalIsFile(originalPath))
              ? { ocrStatus: 'pending', processingError: null }
              : outcome,
          )
          .where(withStatus(id, 'running'))
          .run()
        this.stuckRunning.delete(id)
      } catch (error) {
        this.logger.warn({ documentId: id, code: errorCode(error) })
      }
    }
    const eligible = and(
      eq(activeDocuments.ocrStatus, 'pending'),
      canProcessPages(activeDocuments),
      lte(activeDocuments.id, settledId),
    )
    if (this.missingSince.size > 0) {
      const pendingIds = new Set(
        this.db
          .select({ id: activeDocuments.id })
          .from(activeDocuments)
          .where(and(eligible, trackedDocuments(this.missingSince.keys())))
          .all()
          .map(({ id }) => id),
      )
      for (const id of this.missingSince.keys()) {
        if (!pendingIds.has(id)) this.missingSince.delete(id)
      }
    }
    this.forgetLeftDocuments()

    // Fetch the next candidate only. If one has to wait, resume after its
    // ID without keeping a SQLite cursor open across filesystem work.
    const nextPending = this.db
      .select({
        id: activeDocuments.id,
        originalPath: activeDocuments.originalPath,
        sha256: activeDocuments.sha256,
        pageLimitReleasedAt: activeDocuments.pageLimitReleasedAt,
      })
      .from(activeDocuments)
      .where(and(eligible, gt(activeDocuments.id, sql.placeholder('afterId'))))
      .orderBy(activeDocuments.id)
      .limit(1)
      .prepare()

    let afterId = Number.MIN_SAFE_INTEGER
    while (!signal.aborted) {
      const document = nextPending.get({ afterId })
      if (!document) break
      const { id } = document
      afterId = id
      let claimed = false
      try {
        if ((this.systemFailures.get(id)?.retryAt ?? 0) > this.clock()) continue
        if (await this.originalMissing(document.originalPath)) {
          const now = this.clock()
          const since = this.missingSince.get(id) ?? now
          this.missingSince.set(id, since)
          if (now - since < this.missingOriginalGraceMs) continue
        }
        this.missingSince.delete(id)
        // A letter moved into the trash meanwhile is not started (#81): its
        // files may be deleted for good, and nothing may write there again.
        claimed =
          this.db
            .update(documents)
            .set({ ocrStatus: 'running', processingError: null })
            .where(
              and(
                withStatus(id, 'pending'),
                isNull(documents.deletedAt),
                canProcessPages(documents),
              ),
            )
            .run().changes > 0
        if (!claimed) continue

        const result = await this.process(document, stagingDir, signal)
        signal.throwIfAborted()
        const completed = this.db
          .update(documents)
          .set({
            ...result,
            ocrStatus:
              result.heldPageCount === undefined ? 'complete' : 'pending',
            processingError: null,
          })
          .where(withStatus(id, 'running'))
          .run()
        this.systemFailures.delete(id)
        if (completed.changes && result.heldPageCount === undefined) {
          this.logger.info({ documentId: id, state: 'complete' })
          this.onTextRecognized?.()
        }
      } catch (error) {
        // What this attempt leaves behind; waiting again unless decided.
        let outcome: {
          ocrStatus: 'pending' | 'error'
          processingError: string | null
        } = { ocrStatus: 'pending', processingError: null }
        try {
          if (claimed) {
            // A system error (disk full, permissions) or a passing failure of
            // a helper is not the letter's fault: retry after a pause and
            // give up only after a few tries.
            const failures = (this.systemFailures.get(id)?.count ?? 0) + 1
            // The scan loop may have restored the original meanwhile; its
            // reset only applies to documents in the error state.
            const restored =
              error instanceof ProcessingError &&
              error.code === 'ORIGINAL_MISSING' &&
              (await this.originalIsFile(document.originalPath))
            const retry =
              (!(error instanceof ProcessingError) ||
                error.transient ||
                restored) &&
              failures < maxSystemFailures
            if (retry)
              this.systemFailures.set(id, {
                count: failures,
                retryAt: this.clock() + this.retryDelayMs,
              })
            else this.systemFailures.delete(id)
            const failure =
              error instanceof ProcessingError
                ? error
                : new ProcessingError('OCR_FAILED')
            outcome =
              signal.aborted || retry
                ? { ocrStatus: 'pending', processingError: null }
                : { ocrStatus: 'error', processingError: failure.message }
            this.db
              .update(documents)
              .set(outcome)
              .where(withStatus(id, 'running'))
              .run()
          }
        } catch (updateError) {
          this.stuckRunning.set(id, {
            outcome,
            originalPath: document.originalPath,
          })
          this.logger.warn({ documentId: id, code: errorCode(updateError) })
        }
        if (!signal.aborted)
          this.logger.warn({
            documentId: id,
            state: 'error',
            code: errorCode(error),
          })
      }
      if (claimed) return true
    }
    return false
  }

  private async originalMissing(storedPath: string) {
    // An archived row can precede the rename. Let the scan settle and restore
    // the original, while other pending documents remain eligible for OCR.
    try {
      await lstat(await resolveArchivePath(this.archiveDir, storedPath))
      return false
    } catch (error) {
      return errorCode(error) === 'ENOENT'
    }
  }

  private async originalIsFile(storedPath: string) {
    try {
      return (
        await lstat(await resolveArchivePath(this.archiveDir, storedPath))
      ).isFile()
    } catch {
      return false
    }
  }

  private async process(
    document: PendingDocument,
    stagingDir: string,
    signal: AbortSignal,
  ) {
    const original = await resolveArchivePath(
      this.archiveDir,
      document.originalPath,
    )
    const paths = derivativePaths(document.originalPath)
    const ocr = await resolveArchivePath(this.archiveDir, paths.ocr)
    const thumbnails = await resolveArchivePath(
      this.archiveDir,
      paths.thumbnails,
    )
    const stored = originalKind(document.originalPath)
    // The limits for photos are checked before the working copy is made,
    // so an oversized original takes no second place on the disk.
    const limit =
      stored === 'photos'
        ? { bytes: maxPhotoUploadBytes, code: 'PHOTOS_TOO_LARGE' as const }
        : stored === 'jpeg' || stored === 'png' || stored === 'webp'
          ? { bytes: maxPhotoBytes, code: 'IMAGE_TOO_LARGE' as const }
          : undefined
    if (limit) {
      const { size } = await lstat(original).catch((error: unknown) => {
        if (errorCode(error) === 'ENOENT')
          throw new ProcessingError('ORIGINAL_MISSING')
        throw error
      })
      if (size > limit.bytes) throw new ProcessingError(limit.code)
    }
    const workspace = await mkdtemp(join(stagingDir, 'ocr-'))
    try {
      const copy = join(workspace, stored === 'pdf' ? 'eingabe.pdf' : 'eingabe')
      const kind = await copyOriginal(
        original,
        copy,
        document.sha256,
        stored,
        signal,
      )
      // Photos become a PDF first, made without their metadata; only that
      // PDF and what is made from it are kept and analysed (#26).
      let input = copy
      let qualityWarning: QualityWarning | null = null
      if (kind !== 'pdf' && kind !== 'heif' && kind !== 'other') {
        input = join(workspace, 'aus-fotos.pdf')
        ;({ qualityWarning } = await this.pdfTools.imagesToPdf(
          await preparePhotos(kind, copy, workspace, signal),
          input,
          signal,
        ))
      }
      const pageCount = await this.pdfTools.pageCount(input, signal)
      if (
        pageCount > maxAutoProcessedPages &&
        document.pageLimitReleasedAt === null
      )
        return { heldPageCount: pageCount }
      const stagedPdf = join(workspace, 'durchsuchbar.pdf')
      // ocrmypdf refuses rights-protected and signed PDFs. Their text and
      // page images then come from the verified copy of the original; the
      // original and its signature stay untouched, and there is no
      // searchable copy.
      const photos = input !== copy
      const searchable = await this.pdfTools
        .recognize(input, stagedPdf, signal, { photos })
        .then(
          () => true,
          (error: unknown) => {
            // The PDF made from photos is neither protected nor signed; a
            // photo letter must never fall back to its original (#26).
            if (error instanceof OcrRefusedError && !photos) return false
            if (error instanceof OcrRefusedError)
              throw new ProcessingError('PHOTO_CONVERSION_FAILED')
            throw error
          },
        )
      // The searchable copy of photos is what the analysis gets; it must
      // stay within the analysis limit.
      if (photos && (await lstat(stagedPdf)).size > maxPdfBytes)
        throw new ProcessingError('PHOTO_PDF_TOO_LARGE')
      const source = searchable ? stagedPdf : input
      const ocrText = await this.pdfTools.extractText(source, signal)
      // Without OCR, a protected scan has no text to search or analyze.
      if (!searchable && !/[\p{L}\p{N}]/u.test(ocrText))
        throw new ProcessingError('PROTECTED_WITHOUT_TEXT')

      const stagedThumbnails = join(workspace, 'seiten')
      await mkdir(stagedThumbnails, { mode: 0o700 })
      await this.pdfTools.renderThumbnails(
        source,
        join(stagedThumbnails, 'seite'),
        signal,
      )
      await normalizeThumbnails(stagedThumbnails, pageCount)
      await syncDirectory(stagedThumbnails)
      let ocrSha256: string | null = null
      if (searchable) {
        const file = await open(stagedPdf, outputReadFlags)
        try {
          ocrSha256 = await hashFile(file, signal)
          await file.chmod(0o600)
          await file.sync()
        } finally {
          await file.close()
        }
      }

      signal.throwIfAborted()
      // A rendering of a larger page (#146) waits, and none made from the
      // previous result stays in the cache.
      await withLetterLock(document.sha256, async () => {
        await rm(thumbnails, { recursive: true, force: true })
        await rename(stagedThumbnails, thumbnails)
        if (searchable) await rename(stagedPdf, ocr)
        // A searchable copy from an earlier run no longer matches this result.
        else await rm(ocr, { force: true })
        await syncDirectory(dirname(thumbnails))
        if (!(await removeLargePages(this.archiveDir, document.sha256)))
          this.logger.warn({
            documentId: document.id,
            code: 'LARGE_PAGE_CLEANUP',
          })
      })
      return {
        pageCount,
        ocrPath: searchable ? paths.ocr : null,
        ocrSha256,
        ocrText,
        qualityWarning,
      }
    } finally {
      await rm(workspace, { recursive: true, force: true }).catch(
        (error: unknown) => {
          this.logger.warn({ documentId: document.id, code: errorCode(error) })
        },
      )
    }
  }
}
