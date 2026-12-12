import { constants } from 'node:fs'
import { mkdir, open, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { and, eq, lte, max } from 'drizzle-orm'
import type { Intake } from '@postfuchs/shared'
import type { FastifyBaseLogger } from 'fastify'
import type { Config } from '../config.js'
import type { openDatabase } from '../database.js'
import { documents } from '../db/schema.js'
import { activeDocuments } from '../documents/active.js'
import { canProcessPages } from '../documents/page-limit.js'
import { removeStaleUploads } from '../documents/upload.js'
import { resolveArchivePath } from './archive.js'
import { errorCode } from './errors.js'
import { Processor } from './processor.js'
import { arrivalOf } from './arrival.js'
import { ReceiveError, Scanner } from './scanner.js'
import { pdfTools, type PdfTools } from './tools.js'

export { reprocessDocument } from './processor.js'

const uploadCleanupIntervalMs = 2 * 60_000

export type IngestionOptions = {
  enabled?: boolean
  pollIntervalMs?: number
  stableMs?: number
  incompletePdfMs?: number
  retryDelayMs?: number
  missingOriginalGraceMs?: number
  tools?: PdfTools
  /** Called after a document's text was recognised (e.g. to start analysis). */
  onTextRecognized?: () => void
  /** Monotonic milliseconds for all waiting periods; tests pass their own. */
  clock?: () => number
  /** Wall clock for the times shown with problems; tests pass their own. */
  now?: () => Date
  /** Scan folders whose handover folder could not be created at startup. */
  uncreatedHandovers?: readonly string[]
  /** Whether the file fits in the archive while keeping the free reserve. */
  roomForFiling?: (bytes: number) => Promise<boolean>
}

export function startIngestion(
  config: Pick<
    Config,
    'scanDir' | 'scanPrivateDir' | 'scanLegacyDir' | 'archiveDir' | 'dataDir'
  >,
  db: ReturnType<typeof openDatabase>['db'],
  logger: FastifyBaseLogger,
  options: IngestionOptions = {},
) {
  const {
    enabled = true,
    pollIntervalMs = 2_000,
    stableMs = 10_000,
    incompletePdfMs = 10 * 60_000,
    retryDelayMs = 60_000,
    missingOriginalGraceMs = 120_000,
    tools = pdfTools,
    onTextRecognized,
    clock = () => performance.now(),
    now = () => new Date(),
    uncreatedHandovers = [],
    roomForFiling,
  } = options

  const controller = new AbortController()
  const { signal } = controller
  // The scan folders and the way into PostFuchs each one stands for. The
  // folder for "Altbestand" (#15) is optional.
  const scanFolders: { directory: string; intake: Intake }[] = [
    { directory: config.scanDir, intake: 'scan' },
    ...(config.scanLegacyDir === undefined
      ? []
      : [{ directory: config.scanLegacyDir, intake: 'altbestand' as const }]),
    { directory: config.scanPrivateDir, intake: 'privat' },
  ]
  const scanner = new Scanner(
    db,
    config.archiveDir,
    logger,
    stableMs,
    incompletePdfMs,
    retryDelayMs,
    [
      ...scanFolders.map(({ directory }) => directory),
      config.archiveDir,
      config.dataDir,
    ],
    clock,
    now,
    uncreatedHandovers,
    // Only called during a scan round, after the processor below exists.
    () => processor.forgetLeftDocuments(),
    roomForFiling,
  )
  const intakeOf = (directory: string): Intake =>
    scanFolders.find((folder) => folder.directory === directory)?.intake ??
    'scan'
  const processor = new Processor(
    db,
    config.archiveDir,
    tools,
    logger,
    missingOriginalGraceMs,
    retryDelayMs,
    onTextRecognized,
    clock,
  )
  let preparation: Promise<string> | undefined

  async function initialize() {
    const directory = await resolveArchivePath(config.archiveDir, '.staging')
    await mkdir(directory, { recursive: true, mode: 0o700 })
    for (const entry of await readdir(directory)) {
      await rm(join(directory, entry), { recursive: true, force: true })
    }
    db.update(documents)
      .set({ ocrStatus: 'pending', processingError: null })
      .where(eq(documents.ocrStatus, 'running'))
      .run()
    return directory
  }

  // Both loops share the staging folder, which is cleared once before either
  // of them uses it. A failed preparation is retried by the next round.
  function stagingDir() {
    preparation ??= initialize().catch((error: unknown) => {
      preparation = undefined
      throw error
    })
    return preparation
  }

  // Text recognition (and the analysis after it) only takes documents whose
  // scan round has read all scan folders in full: a private copy of the same
  // letter taken later in that round must first make the document private.
  // While a folder cannot be read, new documents wait.
  let settledId: number | undefined
  // Whether the latest scan round could not read all scan folders, so new
  // documents above `settledId` wait for text recognition.
  let holding = false
  let nextUploadCleanup = clock() + uploadCleanupIntervalMs

  // Collecting scans and recognising text run as two independent loops, so
  // a long OCR run never holds up taking new scans out of the scan folders.
  const loops = [
    async () => {
      let read = 0
      // A file being received into "privat" (#68) may be the private copy
      // of a letter taken from the other folder in this round; until it is
      // handed over, the round has not read "privat" in full.
      const receivingBefore = scanner.receiveActivity(config.scanPrivateDir)
      try {
        const staging = await stagingDir()
        const startedAt = clock()
        const cleanUploads = startedAt >= nextUploadCleanup
        if (cleanUploads)
          nextUploadCleanup = startedAt + uploadCleanupIntervalMs
        for (const { directory, intake } of scanFolders) {
          // Only a scan folder the scanner just checked and read in full;
          // its open handle then keeps the cleanup in that folder.
          const checked = await scanner.poll(directory, intake, staging, signal)
          if (checked) read += 1
          if (checked && cleanUploads && !signal.aborted) {
            try {
              const folder = await open(
                directory,
                constants.O_RDONLY |
                  constants.O_DIRECTORY |
                  constants.O_NOFOLLOW,
              )
              try {
                const stat = await folder.stat({ bigint: true })
                // Keep cleanup in this folder even if its path is replaced.
                if (
                  `${stat.dev}:${stat.ino}` ===
                  scanner.listedIdentity(directory)
                )
                  await removeStaleUploads(`/proc/self/fd/${folder.fd}`)
              } finally {
                await folder.close()
              }
            } catch (error) {
              logger.warn({ code: errorCode(error) })
            }
          }
        }
      } finally {
        const receivingAfter = scanner.receiveActivity(config.scanPrivateDir)
        // A failed round has not read all folders either.
        holding =
          read < scanFolders.length ||
          receivingBefore.active > 0 ||
          receivingAfter.active > 0 ||
          receivingAfter.begun !== receivingBefore.begun
      }
      processor.forgetLeftDocuments()
      if (holding) return pollIntervalMs
      settledId =
        db
          .select({ id: max(documents.id) })
          // trash-guard: the highest number handed out, a mark in time
          .from(documents)
          .get()?.id ?? 0
      return pollIntervalMs
    },
    async () => {
      if (settledId === undefined) return pollIntervalMs
      const settled = settledId
      const processed = await processor.processNext(
        await stagingDir(),
        signal,
        settled,
      )
      const morePending =
        processed &&
        db
          .select({ id: activeDocuments.id })
          .from(activeDocuments)
          .where(
            and(
              eq(activeDocuments.ocrStatus, 'pending'),
              canProcessPages(activeDocuments),
              lte(activeDocuments.id, settled),
            ),
          )
          .limit(1)
          .get()
      return morePending ? 0 : pollIntervalMs
    },
  ].map((round) => {
    const loop: {
      timer?: ReturnType<typeof setTimeout>
      running?: Promise<void>
      passes: number
      wakeRequested?: boolean
      /** Since when every round fails (e.g. the archive is not writable). */
      failingSince?: Date
      start: (delay: number) => void
    } = {
      passes: 0,
      start(delay) {
        loop.timer = setTimeout(() => {
          loop.timer = undefined
          loop.running = (async () => {
            let nextDelay = pollIntervalMs
            try {
              nextDelay = await round()
              loop.failingSince = undefined
            } catch (error) {
              if (!signal.aborted) {
                logger.warn({ code: errorCode(error) })
                loop.failingSince ??= now()
              }
            } finally {
              loop.passes += 1
              if (loop.wakeRequested) nextDelay = 0
              loop.wakeRequested = false
              if (!signal.aborted) loop.start(nextDelay)
            }
          })()
        }, delay)
      },
    }
    return loop
  })

  if (enabled) for (const loop of loops) loop.start(0)
  return {
    /** A released letter can join the next OCR pass. */
    wakeTextRecognition() {
      const loop = loops[1]
      if (!enabled || signal.aborted || !loop) return
      if (loop.timer === undefined) {
        loop.wakeRequested = true
      } else {
        clearTimeout(loop.timer)
        loop.start(0)
      }
    },
    /**
     * Begins receiving a file into a scan folder (the SFTP receiver, #68);
     * it is handed over like a scan from that folder.
     */
    receive(intake: Intake) {
      const folder = scanFolders.find(
        (candidate) => candidate.intake === intake,
      )
      // "altbestand" without its scan folder: the receiver never offers it.
      if (!folder) return Promise.reject(new ReceiveError('blocked'))
      return scanner.beginReceive(folder.directory, arrivalOf(intake))
    },
    /** Removes files of receives cut short by a crash or restart. */
    async removeStaleReceives() {
      for (const { directory } of scanFolders)
        await scanner.removeStaleReceives(directory)
    },
    /**
     * Completed passes of each loop: over the scan folders, and over the
     * OCR queue.
     */
    passes: () => loops.map((loop) => loop.passes),
    /** What keeps letters from coming in, for the status page (#17). */
    problems() {
      const failing = loops
        .map((loop) => loop.failingSince)
        .filter((since) => since !== undefined)
        .sort((first, second) => first.getTime() - second.getTime())
      return {
        stoppedSince: failing[0],
        folders: scanner.folderProblems().map(({ directory, ...problem }) => ({
          ...problem,
          folder: intakeOf(directory),
        })),
        entries: scanner.entryProblems().map(({ directory, ...problem }) => ({
          ...problem,
          folder: intakeOf(directory),
        })),
        /** New documents above this ID wait for text recognition. */
        heldAbove: holding ? (settledId ?? 0) : undefined,
        /** Documents whose text recognition is tried again (#42). */
        retrying: processor.retrying(),
      }
    },
    async stop() {
      controller.abort()
      for (const loop of loops) clearTimeout(loop.timer)
      await Promise.all(loops.map((loop) => loop.running))
    },
  }
}
