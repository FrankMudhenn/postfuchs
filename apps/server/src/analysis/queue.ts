import {
  and,
  asc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  notInArray,
  or,
  sql,
} from 'drizzle-orm'
import type { Config } from '../config.js'
import { analysisRuns, documents } from '../db/schema.js'
import type { activeDocuments } from '../documents/active.js'
import { canProcessPages } from '../documents/page-limit.js'
import { refile } from '../folders/filing.js'
import { householdLanguage } from '../settings/household.js'
import {
  applyFolderSuggestion,
  offeredFolders,
  type OfferedFolder,
} from '../folders/suggestion.js'
import { applyAnalysisResult } from './apply-result.js'
import type { AnalysisDb, AnalysisTransaction } from './cases.js'
import { interruptedAnalysis } from './dispatch.js'
import { AnalysisFileError } from './document-path.js'
import { fileErrorCodes, type AnalysisErrorCode } from './errors.js'
import {
  analysisHold,
  isAcceptedAnswer,
  isHoldReason,
  isRejection,
  type AnalysisHold,
  type RequestShape,
} from './hold.js'
import type { ExtractionOutcome, Extractor } from './provider.js'
import { readDocumentPdf } from './read-pdf.js'
import {
  readAnalysisPolicy,
  nextAnalysisRevision,
  releaseForAnalysis,
  releasedForAnalysis,
} from './release.js'
import type { AnalysisPolicy } from '@postfuchs/shared'

const retryDelaysMs = [
  60_000, 300_000, 1_800_000, 7_200_000, 21_600_000, 86_400_000, 86_400_000,
  86_400_000,
]

export function backoffMs(attempts: number): number {
  const index = Math.min(Math.max(attempts, 1), retryDelaysMs.length) - 1
  return retryDelaysMs[index]!
}

// Errors that will most likely repeat with the same PDF get few retries.
const repeatingErrors = new Set<AnalysisErrorCode>([
  'bad_request',
  'file_invalid',
  'file_too_large',
])
const maxRepeatingAttempts = 3

// The SDK cannot rule out delivery for these failures.
const uncertainTransportErrors: AnalysisErrorCode[] = [
  'network',
  'timeout',
  'server_error',
  'unknown',
]

/**
 * A click counts until a transmission uses it up or the user takes it back
 * (#297). After these failures nothing reached the provider, so the click
 * still stands: the PDF could not be read or the shipment not be stored
 * (before sending), or the provider was not reached (no connection came
 * about) or declined the request as overloaded before reading it. Any other
 * failed attempt went out and used the click. The queue keeps the click on
 * these failures and, at a hold, reads a missing click after one of them as
 * taken back (trash, private, new text recognition).
 */
export const clickKeepingErrors: readonly AnalysisErrorCode[] = [
  ...fileErrorCodes,
  'preflight_failed',
  'unreachable',
  'overloaded',
]

// Existing letters may still carry an automatic retry from an older version.
export const terminalErrors: AnalysisErrorCode[] = [
  'file_path_rejected',
  'file_protected',
  'file_integrity',
  'refusal',
  'max_tokens',
  'invalid_output',
  'apply_failed',
  'request_interrupted',
  'receipt_unknown',
  ...uncertainTransportErrors,
  'response_failed',
]

/** Errors that a new key, provider or model may resolve. */
export const settingsErrors = new Set<AnalysisErrorCode>([
  'auth',
  'billing',
  'model_unavailable',
])

/**
 * Local preparation failures and rejected requests may get an automatic
 * retry. Rate limit, exhausted balance and authentication errors back off
 * up to a day; repeated bad requests stop after three attempts.
 */
export function nextAttemptAt(
  errorCode: AnalysisErrorCode,
  attempts: number,
  finishedAt: Date,
): string | null {
  if (terminalErrors.includes(errorCode)) return null
  // The provider rejected how PostFuchs built the request, before reading the
  // letter: sending it again would only send the letter out again. A new
  // model or provider, or "Erneut versuchen" after an update, tries again.
  if (errorCode === 'request_format') return null
  if (repeatingErrors.has(errorCode) && attempts >= maxRepeatingAttempts)
    return null
  return new Date(finishedAt.getTime() + backoffMs(attempts)).toISOString()
}

/**
 * The one condition every letter passes before it is claimed for a provider
 * (#170). Only letters from the scan folder, with recognised text, waiting
 * or due for a retry, and released by the user's choice: by a click, or by
 * automatic analysis once the waiting time is over.
 */
function due(now: Date, policy: AnalysisPolicy) {
  return and(
    isNull(documents.deletedAt),
    releasedForAnalysis(policy, now),
    waitingForAnalysis(documents, now),
  )
}

/**
 * Without a deadline the settings preview includes later retries and scans
 * still awaiting OCR. A retry also waits for OCR when a scan is reprocessed.
 */
export function waitingForAnalysis(
  letter: typeof documents | typeof activeDocuments,
  at?: Date,
) {
  return and(
    eq(letter.source, 'scan'),
    at
      ? eq(letter.ocrStatus, 'complete')
      : and(
          inArray(letter.ocrStatus, ['pending', 'running', 'complete']),
          canProcessPages(letter),
        ),
    or(
      eq(letter.analysisStatus, 'pending'),
      and(
        eq(letter.analysisStatus, 'error'),
        or(
          isNull(letter.analysisErrorCode),
          notInArray(letter.analysisErrorCode, terminalErrors),
        ),
        isNotNull(letter.analysisNextAttemptAt),
        at ? lte(letter.analysisNextAttemptAt, at.toISOString()) : undefined,
      ),
    ),
  )
}

/** Letters that may be queued for their analysis again. */
function reanalysable(documentId: number) {
  return and(
    eq(documents.id, documentId),
    eq(documents.source, 'scan'),
    isNull(documents.deletedAt),
    eq(documents.ocrStatus, 'complete'),
  )
}

const freshStart = {
  analysisStatus: 'pending',
  analysisAttempts: 0,
  analysisErrorCode: null,
  analysisNextAttemptAt: null,
} as const

/**
 * Queues a finished or failed analysis again under the settings, as the
 * analysis itself would queue it (no click; the tests use it for that). Only letters from the scan
 * folder with recognised text qualify; a letter that is waiting or being
 * analysed right now is left alone, so a second request never causes a
 * second (billed) request to the provider or discards the one in flight.
 */
export function requestReanalysis(db: AnalysisDb, documentId: number): boolean {
  return (
    db
      .update(documents)
      .set(freshStart)
      .where(
        and(
          reanalysable(documentId),
          inArray(documents.analysisStatus, ['complete', 'error']),
        ),
      )
      .run().changes > 0
  )
}

/**
 * "Neu analysieren" and "Erneut versuchen" at a hold: like
 * requestReanalysis, for a click, so the letter goes out without waiting
 * (#170); a letter that already waits is released as it is. Either only
 * while the letter's analysis revision is the one the page showed (#293);
 * "changed" when that alone stood in the way.
 */
export function reanalyzeByClick(
  db: AnalysisDb,
  documentId: number,
  click: { at: Date; revision: number },
): 'queued' | 'released' | 'changed' | 'not-eligible' {
  return db.transaction(
    (tx) => {
      const queued =
        tx
          .update(documents)
          .set({
            ...freshStart,
            analysisReleasedAt: click.at.toISOString(),
            analysisRevision: nextAnalysisRevision,
          })
          .where(
            and(
              reanalysable(documentId),
              eq(documents.analysisRevision, click.revision),
              inArray(documents.analysisStatus, ['complete', 'error']),
            ),
          )
          .run().changes > 0
      if (queued) return 'queued'
      const [released] = releaseForAnalysis(
        tx,
        [{ id: documentId, revision: click.revision }],
        click.at,
      )
      if (released !== undefined) return 'released'
      const other = tx
        .select({ id: documents.id })
        // trash-guard: reanalysable leaves out letters in the trash
        .from(documents)
        .where(
          and(
            reanalysable(documentId),
            ne(documents.analysisRevision, click.revision),
            inArray(documents.analysisStatus, ['complete', 'error', 'pending']),
          ),
        )
        .get()
      // Also a letter another click released meanwhile: this click saw an
      // older state, so it neither counts nor wakes the queue as a click.
      return other ? 'changed' : 'not-eligible'
    },
    { behavior: 'immediate' },
  )
}

interface AnalysisLog {
  documentId: number
  provider: Extractor['provider'] | null
  outcome: 'complete' | 'error' | 'discarded'
  errorCode: AnalysisErrorCode | null
  inputTokens: number | null
  outputTokens: number | null
  durationMs: number
}

interface WorkerOptions {
  db: AnalysisDb
  config: Pick<
    Config,
    'archiveDir' | 'scanDir' | 'scanPrivateDir' | 'scanLegacyDir'
  >
  /**
   * The provider for the next letter, read again for every letter so a change
   * in the settings applies to the next one. Without a usable key there is
   * none, and letters keep waiting as "pending".
   */
  getExtractor: () => Extractor | undefined
  logger: {
    info(fields: AnalysisLog, message: string): void
    warn?(message: string): void
  }
  now?: () => Date
  pollIntervalMs?: number
  /** How often a running request checks that its letter is still not private. */
  sourceCheckIntervalMs?: number
  readPdf?: typeof readDocumentPdf
}

export function createAnalysisWorker({
  db,
  config,
  getExtractor,
  logger,
  now = () => new Date(),
  pollIntervalMs = 60_000,
  sourceCheckIntervalMs = 250,
  readPdf = readDocumentPdf,
}: WorkerOptions) {
  let timer: ReturnType<typeof setInterval> | undefined
  let stopping = false
  let scheduled = false
  let tail = Promise.resolve()

  function serialize<T>(task: () => Promise<T>): Promise<T> {
    const result = tail.then(task)
    tail = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  function mayHaveCost(outcome: ExtractionOutcome) {
    return (
      outcome.retry === false ||
      outcome.errorCode === 'receipt_unknown' ||
      outcome.errorCode === 'request_interrupted'
    )
  }

  function recordRun(
    tx: AnalysisTransaction,
    documentId: number,
    startedAt: Date,
    finishedAt: Date,
    outcome: ExtractionOutcome,
    shape: RequestShape | undefined,
    label: 'complete' | 'error' | 'discarded',
  ) {
    return tx
      .insert(analysisRuns)
      .values({
        documentId,
        startedAt: startedAt.toISOString(),
        finishedAt: finishedAt.toISOString(),
        outcome: label,
        errorCode: outcome.errorCode ?? null,
        provider: shape?.provider ?? null,
        ...outcome.usage,
        usagePartial: outcome.usage?.usagePartial ?? mayHaveCost(outcome),
        model: outcome.usage?.model ?? shape?.model ?? null,
        requestedModel: shape?.model ?? null,
      })
      .returning({ id: analysisRuns.id })
      .get().id
  }

  function recordReceivedResult(
    documentId: number,
    startedAt: Date,
    finishedAt: Date,
    usage: ExtractionOutcome['usage'],
    shape: RequestShape | undefined,
  ) {
    // The billed usage survives failure of the transaction that applies
    // the answer. Until that transaction commits, the result is unsaved.
    return db.transaction(
      (tx) =>
        recordRun(
          tx,
          documentId,
          startedAt,
          finishedAt,
          { errorCode: 'apply_failed', usage },
          shape,
          'error',
        ),
      { behavior: 'immediate' },
    )
  }

  function recordAttempt(
    documentId: number,
    startedAt: Date,
    finishedAt: Date,
    outcome: ExtractionOutcome,
    extractor: Pick<Extractor, 'provider' | 'model'> | undefined,
    settingsChanged = false,
    offered: readonly OfferedFolder[] = [],
    runId?: number,
    // The click that released this letter, cleared when it was sent.
    releasedAt: string | null = null,
  ): 'complete' | 'error' | 'discarded' {
    return db.transaction(
      (tx) => {
        const current = tx
          .select()
          // Moving a letter into the trash sets it back to "pending", so the
          // answer is discarded below (#81).
          // trash-guard: see the line above
          .from(documents)
          .where(eq(documents.id, documentId))
          .get()
        if (!current) return 'discarded'
        const canApply =
          current.source === 'scan' &&
          current.deletedAt === null &&
          current.analysisStatus === 'running' &&
          current.ocrStatus === 'complete'
        const rejected = isRejection(outcome.errorCode)
        if (
          !canApply &&
          current.source === 'scan' &&
          (current.analysisStatus === 'running' ||
            (rejected &&
              current.deletedAt === null &&
              current.analysisStatus === 'error' &&
              current.analysisErrorCode === 'request_interrupted'))
        ) {
          // A definitive rejection may still hold the backlog, even when
          // OCR had restarted and temporarily marked delivery as uncertain.
          tx.update(documents)
            .set(
              rejected
                ? {
                    analysisStatus: 'pending',
                    analysisDispatch: null,
                    analysisErrorCode: null,
                  }
                : interruptedAnalysis(),
            )
            .where(eq(documents.id, documentId))
            .run()
        }
        if (canApply && outcome.result) {
          applyAnalysisResult(tx, current, outcome.result, finishedAt)
          applyFolderSuggestion(
            db.$client,
            documentId,
            outcome.result.folder,
            offered,
          )
          // Same connection, so in this transaction: the letter's folders
          // and those of its case follow the new reading (#113).
          refile(db.$client, finishedAt)
          tx.update(documents)
            .set({
              analysisStatus: 'complete',
              analysisDispatch: null,
              analyzedAt: finishedAt.toISOString(),
              analysisAttempts: 0,
              analysisNextAttemptAt: null,
              analysisErrorCode: null,
              analysisReleasedAt: null,
            })
            .where(eq(documents.id, documentId))
            .run()
        } else if (canApply && outcome.errorCode) {
          const attempts = current.analysisAttempts + 1
          // Some failures are conveyed by an accepted response even
          // though the same code can also describe a pre-analysis rejection.
          const errorCode =
            outcome.retry === false &&
            (!terminalErrors.includes(outcome.errorCode) ||
              uncertainTransportErrors.includes(outcome.errorCode))
              ? 'response_failed'
              : outcome.errorCode
          // The key, provider or model changed while this request ran: the
          // new settings get their try right away, not after the back-off.
          const retryAt = settingsChanged
            ? finishedAt.toISOString()
            : nextAttemptAt(errorCode, attempts, finishedAt)
          tx.update(documents)
            .set({
              analysisStatus: 'error',
              analysisDispatch: null,
              analysisErrorCode: errorCode,
              analysisAttempts: attempts,
              analysisNextAttemptAt: retryAt,
              // A click counts until a transmission uses it up: it stays
              // after a failure before sending and comes back if the letter
              // did not reach the provider (the shipment marker had taken
              // it). Any other failure went out and used it.
              analysisReleasedAt: clickKeepingErrors.includes(errorCode)
                ? (current.analysisReleasedAt ?? releasedAt)
                : null,
            })
            .where(eq(documents.id, documentId))
            .run()
        }

        const label = !canApply
          ? 'discarded'
          : outcome.errorCode
            ? 'error'
            : 'complete'
        if (runId !== undefined) {
          tx.update(analysisRuns)
            .set({
              outcome: label,
              errorCode: outcome.errorCode ?? null,
            })
            .where(eq(analysisRuns.id, runId))
            .run()
        } else if (
          (canApply && outcome.errorCode !== 'preflight_failed') ||
          outcome.usage ||
          mayHaveCost(outcome) ||
          isHoldReason(outcome.errorCode)
        ) {
          // A rejected format or balance is kept even for a discarded
          // answer: the hold is derived from the stored runs.
          recordRun(
            tx,
            documentId,
            startedAt,
            finishedAt,
            outcome,
            extractor,
            label,
          )
        }
        return label
      },
      { behavior: 'immediate' },
    )
  }

  let inFlight: AbortController | undefined
  // The letter of the request in flight and how to withdraw it (#81).
  let inFlightLetter: { documentId: number; withdraw: () => void } | undefined
  // Letters whose attempt could not be recorded, with the code to record:
  // a rejected request format stays one, so it is never retried by itself.
  const unrecorded = new Map<
    number,
    {
      outcome: Extract<ExtractionOutcome, { errorCode: AnalysisErrorCode }>
      runId?: number
      settingsChanged: boolean
      releasedAt: string | null
      shape: RequestShape | undefined
      startedAt: Date
      finishedAt: Date
    }
  >()
  const unclaimed = new Map<number, 'pending' | 'error'>()

  /** Hands back letters claimed without sending (retried if the DB is busy). */
  function releaseUnclaimed() {
    for (const [documentId, status] of unclaimed) {
      try {
        db.update(documents)
          .set({ analysisStatus: status, analysisDispatch: null })
          .where(
            and(
              eq(documents.id, documentId),
              eq(documents.analysisStatus, 'running'),
            ),
          )
          .run()
        unclaimed.delete(documentId)
      } catch {
        // Still not writable; try again in the next pass.
      }
    }
  }

  function recordUnrecorded() {
    for (const [
      documentId,
      {
        outcome,
        runId,
        settingsChanged,
        releasedAt,
        shape,
        startedAt,
        finishedAt,
      },
    ] of unrecorded) {
      try {
        recordAttempt(
          documentId,
          startedAt,
          finishedAt,
          outcome,
          shape,
          settingsChanged,
          [],
          runId,
          releasedAt,
        )
        unrecorded.delete(documentId)
      } catch {
        // Still not writable; try again in the next pass.
      }
    }
  }

  /** When the provider last accepted a request (answered a letter). */
  let lastAcceptedAt: Date | undefined
  /** Letters started by hand: sent even while the queue is held. */
  const startedByHand = new Set<number>()

  function sameShape(a: RequestShape, b: RequestShape) {
    return a.provider === b.provider && a.model === b.model
  }

  /**
   * After the provider rejected the request format or reported an exhausted
   * balance, or a request's delivery became unclear (an outage), every
   * other letter would fail the same way: no further letter
   * is sent until the provider or model changes or a letter the provider
   * accepts goes through. Only letters that failed the same way (when due
   * again: after their back-off or a change in the settings) and the letter
   * that caused the hold, started by hand (resume()), go out meanwhile. Other
   * letters started by hand wait (#191). The hold is derived from the stored runs,
   * so it survives a restart; an attempt that could not be stored yet holds
   * the queue from memory until it is.
   */
  function holdFor(current: Extractor): AnalysisHold | undefined {
    const stored = analysisHold(db, current)
    if (stored) return stored
    for (const [documentId, entry] of unrecorded) {
      if (
        isHoldReason(entry.outcome.errorCode) &&
        // A letter the provider accepted after this answer disproves it.
        !(lastAcceptedAt && lastAcceptedAt >= entry.finishedAt) &&
        entry.shape &&
        (entry.outcome.errorCode === 'request_format'
          ? sameShape(entry.shape, current)
          : entry.shape.provider === current.provider)
      )
        return { reason: entry.outcome.errorCode, documentId }
    }
    return undefined
  }

  /**
   * A click remembered here counts only while it stands at the letter: the
   * trash takes it back (analysis_released_at), and a restored letter needs
   * a new click to pass a hold (#297).
   */
  function clickStands(
    row: Pick<typeof documents.$inferSelect, 'id' | 'analysisReleasedAt'>,
  ) {
    return startedByHand.has(row.id) && row.analysisReleasedAt !== null
  }

  function mayGoWhileHeld(
    row: Pick<
      typeof documents.$inferSelect,
      'id' | 'analysisStatus' | 'analysisErrorCode' | 'analysisReleasedAt'
    >,
    hold: AnalysisHold,
    byHand = clickStands(row),
  ) {
    // A click lets only the letter that caused the hold go out ("Erneut
    // versuchen"); any other click waits until the hold ends, whether it came
    // from the letter or from "Analysieren" for several letters (#191).
    if (byHand && row.id === hold.documentId) return true
    // Unclear delivery: only that letter, once a click sent it on its way
    // again (or it waits for its retry after the provider was unreachable).
    // It is not due by itself before the click, so nothing is sent twice.
    // The click must still stand: one taken back (by the trash, say) or
    // missing in older data needs a new one (#297).
    if (
      hold.reason === 'receipt_unknown' ||
      hold.reason === 'request_interrupted'
    )
      return row.id === hold.documentId && row.analysisReleasedAt !== null
    // An exhausted balance: the letter that caused the hold and other letters
    // that failed on the balance try again once due (a rejected balance costs
    // nothing), the first also when it waits again after a new text
    // recognition.
    if (hold.reason === 'billing')
      return (
        row.id === hold.documentId ||
        (row.analysisStatus === 'error' && row.analysisErrorCode === 'billing')
      )
    // A rejected format: only the letter that caused it, once due again as a
    // failed letter (after a click it failed again on an outage, say). Other
    // rejected letters and a letter waiting anew need a click, so no letter
    // is sent out again by itself into the same rejection (#63).
    // Due again while still rejected for its format means the settings
    // changed and changed back before it went out: it stays. After a failure
    // that left its click standing, it goes on that click; once the click is
    // taken back, it needs a new one (#297).
    return (
      row.id === hold.documentId &&
      row.analysisStatus === 'error' &&
      row.analysisErrorCode !== 'request_format' &&
      !(
        row.analysisReleasedAt === null &&
        row.analysisErrorCode !== null &&
        clickKeepingErrors.includes(row.analysisErrorCode)
      )
    )
  }

  function currentExtractor() {
    try {
      return getExtractor()
    } catch {
      // The settings cannot be read right now (e.g. a busy database): wait.
      // A fixed message only; the error itself might mention the settings.
      logger.warn?.('Der KI-Anbieter konnte nicht eingerichtet werden.')
      return undefined
    }
  }

  async function processDocument(
    documentId: number,
  ): Promise<AnalysisErrorCode | 'no_provider' | 'held' | undefined> {
    const startedAt = now()
    // Cheap check first: without a usable key no letter is claimed at all.
    const configured = currentExtractor()
    if (!configured) return 'no_provider'
    const hold = holdFor(configured)
    let extractor: Extractor | undefined
    let outcome: ExtractionOutcome
    let offered: OfferedFolder[] = []
    let withdrawn = false
    // The transmission began: the provider may have the letter from here on.
    let dispatched = false
    let byHand = false
    let releasedAt: string | null = null
    let watch: ReturnType<typeof setInterval> | undefined
    try {
      const document = db.transaction(
        (tx) => {
          const row = tx
            .select()
            // trash-guard: due() leaves out letters in the trash
            .from(documents)
            .where(
              and(
                eq(documents.id, documentId),
                due(startedAt, readAnalysisPolicy(tx)),
              ),
            )
            .get()
          if (!row || row.source !== 'scan') return undefined
          if (hold && !mayGoWhileHeld(row, hold)) return 'held' as const
          tx.update(documents)
            .set({
              analysisStatus: 'running',
              analysisDispatch:
                row.analysisStatus === 'error'
                  ? 'preparing_retry'
                  : 'preparing',
            })
            .where(eq(documents.id, documentId))
            .run()
          return row
        },
        { behavior: 'immediate' },
      )
      if (document === 'held') return 'held'
      byHand = document !== undefined && clickStands(document)
      startedByHand.delete(documentId)
      if (!document) return

      const pdf = await readPdf(config, document)
      const current = db
        .select({
          source: documents.source,
          analysisStatus: documents.analysisStatus,
          ocrStatus: documents.ocrStatus,
          deletedAt: documents.deletedAt,
          // The user's choice once more, right before sending (#170): the
          // waiting time or automatic analysis may have changed meanwhile.
          released: sql<number>`${releasedForAnalysis(
            readAnalysisPolicy(db),
            now(),
          )}`,
        })
        // trash-guard: moved into the trash meanwhile, it is "pending" again
        .from(documents)
        .where(eq(documents.id, documentId))
        .get()
      if (current?.source !== 'scan') return
      // In the trash (#81) or no longer released (#170): nothing was sent,
      // back to the state before this attempt.
      if (!current.released || current.deletedAt !== null) {
        unclaimed.set(
          documentId,
          document.analysisStatus === 'error' ? 'error' : 'pending',
        )
        releaseUnclaimed()
        return 'held'
      }
      if (
        current.analysisStatus !== 'running' ||
        current.ocrStatus !== 'complete'
      ) {
        // Text recognition was started again while the PDF was read: this
        // copy is outdated, so nothing is sent; the letter waits for the new
        // text.
        db.update(documents)
          .set(interruptedAnalysis())
          .where(
            and(
              eq(documents.id, documentId),
              eq(documents.analysisStatus, 'running'),
            ),
          )
          .run()
        return
      }
      // stop() during reading: send nothing (the letter goes back to "pending"
      // when the worker starts again).
      if (stopping) return 'aborted'
      // Read the settings again right before sending, so a change made while
      // the PDF was read already applies to this letter.
      extractor = currentExtractor()
      if (!extractor) {
        // Back to the state before this attempt (waiting or due for a retry);
        // nothing was sent, so this is no failed attempt.
        unclaimed.set(
          documentId,
          document.analysisStatus === 'error' ? 'error' : 'pending',
        )
        releaseUnclaimed()
        return 'no_provider'
      }
      // The settings changed while the PDF was read (e.g. back to a model
      // that rejected the request format): the hold applies to them, too.
      const lateHold = holdFor(extractor)
      if (lateHold && !mayGoWhileHeld(document, lateHold, byHand)) {
        unclaimed.set(
          documentId,
          document.analysisStatus === 'error' ? 'error' : 'pending',
        )
        releaseUnclaimed()
        return 'held'
      }
      // Read right before sending, so a folder switched off a moment ago
      // never goes out.
      offered = offeredFolders(db.$client)
      const folderNames = offered.map(({ name }) => name)
      // Read here too, so the letter goes with the language chosen last (#133).
      const language = householdLanguage(db)
      const request = new AbortController()
      inFlight = request
      inFlightLetter = {
        documentId,
        withdraw: () => {
          withdrawn = true
          request.abort()
        },
      }
      // A private copy can arrive or the letter can move into the trash during
      // the request. Cancel it so nothing more goes out and no answer is applied.
      watch = setInterval(() => {
        try {
          const row = db
            .select({
              source: documents.source,
              deletedAt: documents.deletedAt,
            })
            // trash-guard: checks exactly whether the letter went to the trash
            .from(documents)
            .where(eq(documents.id, documentId))
            .get()
          if (row?.source !== 'scan' || row.deletedAt !== null) {
            withdrawn = true
            request.abort()
          }
        } catch {
          // The database is busy: check again on the next tick.
        }
      }, sourceCheckIntervalMs)
      // Kept before the request starts, so a letter marked private later says
      // honestly that its content went out (#170). A click covers this one
      // transmission: an interrupted request (e.g. a restart) needs a new
      // click while automatic analysis is off.
      // The last check before sending: if the letter changed meanwhile
      // (private, in the trash, text recognition started again), nothing
      // goes out.
      releasedAt = document.analysisReleasedAt
      const marked = db
        .update(documents)
        .set({
          analysisSentAt: now().toISOString(),
          analysisReleasedAt: null,
          analysisDispatch: 'sending',
          analysisDispatchProvider: extractor.provider,
          analysisDispatchModel: extractor.model,
        })
        .where(
          and(
            eq(documents.id, documentId),
            eq(documents.source, 'scan'),
            eq(documents.analysisStatus, 'running'),
            eq(documents.ocrStatus, 'complete'),
            isNull(documents.deletedAt),
          ),
        )
        .run()
      if (marked.changes === 0) return
      dispatched = true
      try {
        outcome = await extractor.extract(
          pdf,
          request.signal,
          folderNames,
          language,
        )
        if (
          (outcome.errorCode === 'aborted' && !request.signal.aborted) ||
          (outcome.errorCode !== undefined &&
            outcome.retry !== false &&
            uncertainTransportErrors.includes(outcome.errorCode))
        )
          outcome = { errorCode: 'receipt_unknown' }
      } catch {
        // After invoking the SDK, an unexpected exception can also mean
        // the provider received the request and the reply was lost.
        outcome = { errorCode: 'receipt_unknown' }
      }
    } catch (error) {
      outcome = {
        errorCode:
          error instanceof AnalysisFileError ? error.code : 'preflight_failed',
      }
      if (byHand && outcome.errorCode === 'preflight_failed')
        startedByHand.add(documentId)
    } finally {
      clearInterval(watch)
      inFlight = undefined
      inFlightLetter = undefined
    }

    if (
      withdrawn &&
      !outcome.usage &&
      !outcome.result &&
      !mayHaveCost(outcome)
    ) {
      // The letter is private now or in the trash. If the provider already
      // answered with usage, record it below without applying the result.
      logger.info(
        {
          documentId,
          provider: extractor?.provider ?? null,
          outcome: 'discarded',
          errorCode: null,
          inputTokens: null,
          outputTokens: null,
          durationMs: now().getTime() - startedAt.getTime(),
        },
        'Analyse verworfen',
      )
      // Cancelled after the transmission began: the provider may have
      // billed it, so it counts as an attempt with unknown costs (#212).
      // A cancel by the user never holds other letters (hold.ts).
      if (dispatched && extractor && outcome.errorCode === 'aborted') {
        const shape = { provider: extractor.provider, model: extractor.model }
        try {
          db.transaction(
            (tx) =>
              recordRun(
                tx,
                documentId,
                startedAt,
                now(),
                { errorCode: 'request_interrupted' },
                shape,
                'discarded',
              ),
            { behavior: 'immediate' },
          )
        } catch {
          // The database is busy: the attempt stays uncounted.
          logger.warn?.('Der abgebrochene Versand ließ sich nicht speichern.')
        }
      }
      return undefined
    }
    // Cancelled by stop(): the shipment marker stays until startup puts
    // the letter aside. The provider may already have billed the request.
    if (outcome.errorCode === 'aborted') return outcome.errorCode

    const finishedAt = now()
    const settingsChanged =
      outcome.retry === false
        ? false
        : outcome.errorCode === 'request_format'
          ? // A new provider or model may accept a request format the old one
            // rejected; a new key does not.
            extractor !== undefined &&
            !sameShape(currentExtractor() ?? extractor, extractor)
          : outcome.errorCode !== undefined &&
            settingsErrors.has(outcome.errorCode) &&
            extractor?.fingerprint !== undefined &&
            (currentExtractor()?.fingerprint ?? extractor.fingerprint) !==
              extractor.fingerprint
    // What the provider answered, even if recording it fails below.
    const providerCode = outcome.errorCode
    let label: 'complete' | 'error' | 'discarded' = 'error'
    let runId: number | undefined
    try {
      if (outcome.result)
        runId = recordReceivedResult(
          documentId,
          startedAt,
          finishedAt,
          outcome.usage,
          extractor,
        )
      label = recordAttempt(
        documentId,
        startedAt,
        finishedAt,
        outcome,
        extractor,
        settingsChanged,
        offered,
        runId,
        releasedAt,
      )
    } catch {
      // A received result stays put if it cannot be saved. Other failures
      // keep their original cause and any consumption reported with it.
      outcome = outcome.result
        ? { errorCode: 'apply_failed', usage: outcome.usage }
        : outcome
      try {
        label = recordAttempt(
          documentId,
          startedAt,
          finishedAt,
          outcome,
          extractor,
          settingsChanged,
          [],
          runId,
          releasedAt,
        )
      } catch {
        // The database cannot record this attempt (e.g. a full disk): continue
        // the queue and record the failure at the start of a later pass, so
        // the letter does not stay "running" until the next restart.
        unrecorded.set(documentId, {
          outcome,
          runId,
          settingsChanged,
          releasedAt,
          shape: extractor && {
            provider: extractor.provider,
            model: extractor.model,
          },
          startedAt,
          finishedAt,
        })
      }
    }
    if (providerCode === undefined || isAcceptedAnswer(providerCode))
      lastAcceptedAt = finishedAt

    logger.info(
      {
        documentId,
        provider: extractor?.provider ?? null,
        outcome: label,
        errorCode: outcome.errorCode ?? null,
        inputTokens: outcome.usage?.inputTokens ?? null,
        outputTokens: outcome.usage?.outputTokens ?? null,
        durationMs: finishedAt.getTime() - startedAt.getTime(),
      },
      label === 'complete'
        ? 'Analyse abgeschlossen'
        : label === 'discarded'
          ? 'Analyse verworfen'
          : 'Analyse fehlgeschlagen',
    )
    return outcome.errorCode
  }

  // Outages that affect every letter alike end the current pass, so a backlog
  // is not sent letter by letter into the same wall.
  const passStoppingErrors = new Set<AnalysisErrorCode | 'no_provider'>([
    'no_provider',
    'rate_limit',
    'auth',
    'billing',
    'model_unavailable',
    'network',
    'timeout',
    'unreachable',
    'overloaded',
    'receipt_unknown',
    'aborted',
  ])

  async function processDue(): Promise<number> {
    if (stopping) return 0
    recordUnrecorded()
    releaseUnclaimed()
    const queue = db
      .select({
        id: documents.id,
        analysisStatus: documents.analysisStatus,
        analysisErrorCode: documents.analysisErrorCode,
        analysisReleasedAt: documents.analysisReleasedAt,
      })
      // trash-guard: due() leaves out letters in the trash
      .from(documents)
      .where(due(now(), readAnalysisPolicy(db)))
      .orderBy(asc(documents.receivedAt), asc(documents.id))
      .all()
    if (queue.length === 0) return 0

    // Looked up once and after every letter sent, not for every waiting one.
    const configured = currentExtractor()
    if (!configured) return 0
    let hold = holdFor(configured)
    let processed = 0
    for (const row of queue) {
      if (stopping) break
      // A held queue still sends the letters allowed through further on.
      if (hold && !mayGoWhileHeld(row, hold)) continue
      const errorCode = await processDocument(row.id)
      // No usable key: nothing was claimed, the letters keep waiting.
      if (errorCode === 'no_provider') break
      if (errorCode === 'held') continue
      processed += 1
      if (errorCode && passStoppingErrors.has(errorCode)) break
      const current = currentExtractor()
      if (!current) break
      hold = holdFor(current)
    }
    return processed
  }

  function wake() {
    if (!timer || scheduled) return
    scheduled = true
    void serialize(() => {
      scheduled = false
      return processDue()
    }).catch(() => undefined)
  }

  return {
    start() {
      if (timer) return
      recordUnrecorded()
      // Old runs did not save the raw HTTP status. Their catch-all
      // bad_request may also have meant a timeout or conflict.
      const lastRequestedModel = sql`(SELECT ${analysisRuns.requestedModel}
        FROM ${analysisRuns} WHERE ${analysisRuns.documentId} = ${documents.id}
        ORDER BY ${analysisRuns.id} DESC LIMIT 1)`
      db.update(documents)
        .set({
          analysisErrorCode: 'receipt_unknown',
          analysisNextAttemptAt: null,
        })
        .where(
          and(
            eq(documents.analysisStatus, 'error'),
            or(
              inArray(documents.analysisErrorCode, uncertainTransportErrors),
              and(
                eq(documents.analysisErrorCode, 'bad_request'),
                isNull(lastRequestedModel),
              ),
            ),
          ),
        )
        .run()
      db.update(documents)
        .set({ analysisNextAttemptAt: null })
        .where(
          and(
            eq(documents.analysisStatus, 'error'),
            inArray(documents.analysisErrorCode, terminalErrors),
            isNotNull(documents.analysisNextAttemptAt),
          ),
        )
        .run()
      db.transaction((tx) => {
        const running = and(
          eq(documents.source, 'scan'),
          eq(documents.analysisStatus, 'running'),
        )
        // A transmission cut off by the restart may have reached the
        // provider: it counts as an attempt with unknown costs and unclear
        // delivery, which holds the other letters for that provider (#212).
        const cutOff = tx
          .select({
            id: documents.id,
            sentAt: documents.analysisSentAt,
            provider: documents.analysisDispatchProvider,
            model: documents.analysisDispatchModel,
          })
          // trash-guard: a letter in the trash is not 'running'
          .from(documents)
          .where(and(running, eq(documents.analysisDispatch, 'sending')))
          .all()
        const finishedAt = now()
        for (const letter of cutOff) {
          // Letters sent before the provider was kept have none to blame.
          if (!letter.provider || !letter.model || !letter.sentAt) continue
          // The answer to this transmission was stored already (its usage,
          // say): the provider answered, so it is neither counted twice nor
          // unclear.
          const answered = tx
            .select({ id: analysisRuns.id })
            .from(analysisRuns)
            .where(
              and(
                eq(analysisRuns.documentId, letter.id),
                gte(analysisRuns.finishedAt, letter.sentAt),
              ),
            )
            .get()
          if (answered) continue
          recordRun(
            tx,
            letter.id,
            new Date(letter.sentAt),
            finishedAt,
            { errorCode: 'request_interrupted' },
            { provider: letter.provider, model: letter.model },
            'error',
          )
        }
        tx.update(documents).set(interruptedAnalysis()).where(running).run()
      })
      stopping = false
      timer = setInterval(wake, pollIntervalMs)
      timer.unref()
      wake()
    },
    async stop() {
      stopping = true
      clearInterval(timer)
      timer = undefined
      inFlight?.abort()
      await tail
    },
    wake,
    /**
     * Letters moved into the trash (#81): a request running for one of them
     * is cancelled right away and its answer never applied (the periodic
     * check while the request runs is the fallback).
     */
    withdraw(documentIds: readonly number[]) {
      if (inFlightLetter && documentIds.includes(inFlightLetter.documentId))
        inFlightLetter.withdraw()
    },
    /**
     * A letter started by hand ("Erneut versuchen", "Neu analysieren"): while
     * the queue is held after a rejected request format, only this letter is
     * sent; the others keep waiting unless it goes through.
     */
    resume(documentId: number) {
      // Only a letter waiting for its analysis right now; one queued for text
      // recognition again is not started by hand for the analysis.
      const waiting = db
        .select({ id: documents.id })
        // trash-guard: letters in the trash are left out below
        .from(documents)
        .where(
          and(
            isNull(documents.deletedAt),
            eq(documents.id, documentId),
            eq(documents.source, 'scan'),
            eq(documents.ocrStatus, 'complete'),
            eq(documents.analysisStatus, 'pending'),
          ),
        )
        .get()
      if (waiting) startedByHand.add(documentId)
      wake()
    },
    /** A click started this letter, and the queue has not taken it yet. */
    isStartedByHand: (documentId: number) => startedByHand.has(documentId),
    /** The queue is sending this letter right now; its answer is to come. */
    isSending: (documentId: number) =>
      inFlightLetter?.documentId === documentId,
    runOnce: () => serialize(processDue),
    analyzeDocument: (id: number) =>
      serialize(async () => {
        if (!stopping) await processDocument(id)
      }),
  }
}
