import type { AiProvider } from '@postfuchs/shared'
import { analysisHoldReasons } from '@postfuchs/shared'
import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  sql,
} from 'drizzle-orm'
import { analysisRuns } from '../db/schema.js'
import { activeDocuments } from '../documents/active.js'
import type { AnalysisDb } from './cases.js'
import type { AnalysisErrorCode } from './errors.js'

export type HoldReason = (typeof analysisHoldReasons)[number]

export interface AnalysisHold {
  reason: HoldReason
  /** The letter whose answer caused the hold; it may go out to try again. */
  documentId: number
}

/** A hold found in the stored runs, with the run that caused it. */
export interface StoredHold extends AnalysisHold {
  run: number
}

/** What shapes the request: a new key changes nothing about its format. */
export interface RequestShape {
  provider: AiProvider
  model: string
}

/**
 * Answers in which the provider decided about a request it accepted: a
 * finished analysis, or a rejection about the letter itself. They show that
 * the request format and the balance were fine at that moment.
 */
const answeredLetter = [
  'bad_request',
  'refusal',
  'max_tokens',
  'invalid_output',
  'apply_failed',
] as const satisfies readonly AnalysisErrorCode[]

/**
 * Answers that show the provider was reachable and replied: they end a hold
 * after a request whose delivery was unclear. "Overloaded" does not count:
 * the provider is still in the outage.
 */
const providerAnswered = [
  ...answeredLetter,
  'billing',
  'request_format',
  'rate_limit',
  'auth',
  'model_unavailable',
] as const satisfies readonly AnalysisErrorCode[]

/** A definitive rejection by the provider, not a failure in transport. */
export function isRejection(code: AnalysisErrorCode | undefined | null) {
  return code === 'billing' || code === 'request_format'
}

/** The provider accepted the request and decided about the letter. */
export function isAcceptedAnswer(code: AnalysisErrorCode | undefined | null) {
  return (answeredLetter as readonly unknown[]).includes(code)
}

export function isHoldReason(
  code: AnalysisErrorCode | undefined | null,
): code is HoldReason {
  return (analysisHoldReasons as readonly unknown[]).includes(code)
}

/**
 * Whether the analysis is held for the given provider and model. Derived from
 * the stored runs, so the hold survives a restart without a new attempt.
 * An exhausted balance holds the provider: its latest run that decided
 * anything about the balance (an accepted request or a balance failure) was
 * a balance failure. A rejected request format holds the provider's model:
 * its latest run with that model that decided anything about the format
 * was a rejection. A request whose delivery is unclear holds the provider:
 * its latest run that was either unclear or answered by the provider was
 * unclear. The letter of that run waits for a click, so no further letter
 * runs into the same outage. Either way the letter of that run must still
 * wait for the analysis. If several apply, the newest one is reported.
 */
export function analysisHold(
  db: AnalysisDb,
  shape: RequestShape,
): StoredHold | undefined {
  // Runs from before #25 have no provider: they were all Anthropic.
  const sameProvider = sql`coalesce(${analysisRuns.provider}, 'anthropic') = ${shape.provider}`
  // New runs retain the request separately from the response used for costs.
  // Only older records need the fallback to the historic model column.
  const modelPrefix = `${shape.model}-`
  const date = sql`substr(${analysisRuns.model}, ${modelPrefix.length + 1})`
  const digit = '[0-9]'
  const compactDate = digit.repeat(8)
  const dashedDate = `${digit.repeat(4)}-${digit.repeat(2)}-${digit.repeat(2)}`
  const sameModel = or(
    eq(analysisRuns.requestedModel, shape.model),
    and(
      isNull(analysisRuns.requestedModel),
      or(
        eq(analysisRuns.model, shape.model),
        and(
          or(
            eq(analysisRuns.outcome, 'complete'),
            inArray(analysisRuns.errorCode, answeredLetter),
          ),
          sql`substr(${analysisRuns.model}, 1, ${modelPrefix.length}) = ${modelPrefix}`,
          sql`(${date} GLOB ${compactDate} OR ${date} GLOB ${dashedDate})`,
        ),
      ),
    ),
  )
  // A discarded run (text recognition started again meanwhile) still
  // carries the provider's decision, a discarded finished analysis too.
  const decided = (codes: AnalysisErrorCode[]) =>
    or(
      eq(analysisRuns.outcome, 'complete'),
      and(
        eq(analysisRuns.outcome, 'discarded'),
        isNull(analysisRuns.errorCode),
      ),
      and(
        inArray(analysisRuns.outcome, ['error', 'discarded']),
        inArray(analysisRuns.errorCode, codes),
      ),
    )
  const latestOf = (where: ReturnType<typeof and>) =>
    db
      .select({
        id: analysisRuns.id,
        documentId: analysisRuns.documentId,
        errorCode: analysisRuns.errorCode,
        finishedAt: analysisRuns.finishedAt,
      })
      .from(analysisRuns)
      .where(where)
      // By the time the answer came: an attempt stored only later (the
      // database was busy) does not outrank a letter accepted meanwhile.
      .orderBy(desc(analysisRuns.finishedAt), desc(analysisRuns.id))
      .limit(1)
      .get()

  const candidates = [
    latestOf(and(sameProvider, decided([...answeredLetter, 'billing']))),
    latestOf(
      and(
        sameProvider,
        sameModel,
        decided([...answeredLetter, 'request_format']),
      ),
    ),
    unclearDelivery(
      latestOf(
        and(
          sameProvider,
          or(
            decided([...providerAnswered, 'receipt_unknown']),
            // A restart cut it off. A cancel by the user (trash, private) is
            // stored as discarded and never holds the other letters.
            and(
              eq(analysisRuns.outcome, 'error'),
              eq(analysisRuns.errorCode, 'request_interrupted'),
            ),
          ),
        ),
      ),
    ),
  ]
    .filter(
      (run): run is NonNullable<typeof run> & { errorCode: HoldReason } =>
        run !== undefined && isHoldReason(run.errorCode),
    )
    .filter((run) => stillWaits(db, run.documentId, run.errorCode))
    // The latest; within one millisecond the later run (#297).
    .sort(
      (a, b) =>
        (b.finishedAt ?? '').localeCompare(a.finishedAt ?? '') || b.id - a.id,
    )
  const [held] = candidates
  return (
    held && {
      reason: held.errorCode,
      documentId: held.documentId,
      run: held.id,
    }
  )
}

/**
 * Only an unclear delivery holds from this lookup: a rejected format found
 * here holds just its model (above), not the whole provider.
 */
function unclearDelivery<T extends { errorCode: string | null }>(
  run: T | undefined,
) {
  return (unclearCodes as readonly unknown[]).includes(run?.errorCode)
    ? run
    : undefined
}

/**
 * Attempts that may have reached the provider without an answer: the
 * connection broke off, or a restart cut the transmission off (#212).
 */
const unclearCodes = [
  'receipt_unknown',
  'request_interrupted',
] as const satisfies readonly AnalysisErrorCode[]

/**
 * The letter of the run that caused a hold is the one that tries again. If
 * it no longer waits for the analysis (e.g. it became private, or it failed
 * for good on PostFuchs' side), nothing could ever lift the hold.
 * A retry with uncertain delivery still leaves the format decision open.
 */
function stillWaits(db: AnalysisDb, documentId: number, reason: HoldReason) {
  // A restart or a new text recognition while the letter was out again
  // leaves it interrupted: it still needs a click, so it still holds.
  const waitingErrors: AnalysisErrorCode[] =
    reason === 'request_format'
      ? [reason, 'receipt_unknown', 'request_interrupted']
      : reason === 'receipt_unknown' || reason === 'request_interrupted'
        ? [...unclearCodes]
        : [reason]
  return (
    db
      .select({ id: activeDocuments.id })
      .from(activeDocuments)
      .where(
        and(
          eq(activeDocuments.id, documentId),
          eq(activeDocuments.source, 'scan'),
          // Failed text recognition: no click can send it, so it holds nothing.
          ne(activeDocuments.ocrStatus, 'error'),
          or(
            inArray(activeDocuments.analysisStatus, ['pending', 'running']),
            and(
              eq(activeDocuments.analysisStatus, 'error'),
              or(
                inArray(activeDocuments.analysisErrorCode, waitingErrors),
                isNotNull(activeDocuments.analysisNextAttemptAt),
              ),
            ),
          ),
        ),
      )
      .get() !== undefined
  )
}
