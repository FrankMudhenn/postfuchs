import type { AnalysisPolicy, AnalyzeSkipReason } from '@postfuchs/shared'
import {
  and,
  type AnyColumn,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  sql,
  type SQL,
} from 'drizzle-orm'
import { aiSettings, documents } from '../db/schema.js'
import { refile } from '../folders/filing.js'
import { forgetLetter } from '../questions/history.js'
import type { AnalysisDb, AnalysisTransaction } from './cases.js'
import { unanalyzableErrors } from './errors.js'

/** Without stored settings: automatically and right away, as before #170. */
export const defaultAnalysisPolicy: AnalysisPolicy = {
  automatic: true,
  delayMinutes: 0,
}

/** The stored policy; read for every decision, never kept in memory. */
export function readAnalysisPolicy(
  db: AnalysisDb | AnalysisTransaction,
): AnalysisPolicy {
  const row = db
    .select({
      automatic: aiSettings.analysisAutomatic,
      delayMinutes: aiSettings.analysisDelayMinutes,
    })
    .from(aiSettings)
    .where(eq(aiSettings.id, 1))
    .get()
  return row ?? defaultAnalysisPolicy
}

/**
 * Until when a letter that arrived at `receivedAt` waits under the policy,
 * or undefined if the waiting time is over (or there is none). Used only to
 * show the time; whether a letter may go out is decided in SQL below.
 */
export function waitsUntil(
  policy: AnalysisPolicy,
  receivedAt: string,
  now: Date,
): string | undefined {
  if (!policy.automatic || policy.delayMinutes === 0) return undefined
  // Stored as "YYYY-MM-DD HH:MM:SS" in UTC by the ingestion.
  const arrived = Date.parse(
    `${receivedAt.replace(' ', 'T').replace(/Z?$/u, '')}Z`,
  )
  if (Number.isNaN(arrived)) return undefined
  const until = arrived + policy.delayMinutes * 60_000
  return until > now.getTime() ? new Date(until).toISOString() : undefined
}

/**
 * Whether a letter may go to a provider now as far as the user's choice is
 * concerned (#170): it was released by a click, or automatic analysis is on
 * and the waiting time since its arrival has passed. Every letter goes
 * through this condition right before it is claimed for sending and again
 * right before it is sent. A letter whose arrival cannot be read waits.
 */
export function releasedForAnalysis(
  policy: AnalysisPolicy,
  now: Date,
  letter: { analysisReleasedAt: AnyColumn; receivedAt: AnyColumn } = documents,
): SQL {
  const byClick = isNotNull(letter.analysisReleasedAt)
  if (!policy.automatic) return byClick
  if (policy.delayMinutes === 0) return sql`1 = 1`
  const threshold = new Date(now.getTime() - policy.delayMinutes * 60_000)
    .toISOString()
    .slice(0, 19)
    .replace('T', ' ')
  return or(
    byClick,
    sql`datetime(${letter.receivedAt}) <= datetime(${threshold})`,
  )!
}

/** A click on one letter with the revision its page showed (#293). */
export type ClickedLetter = { id: number; revision: number }

/**
 * Raises a letter's analysis revision (#293). Part of every write that
 * changes the user's decision about its analysis, in the same statement.
 */
export const nextAnalysisRevision = sql`${documents.analysisRevision} + 1`

/**
 * Releases letters for the analysis by a click (#170): "Analysieren",
 * "Jetzt analysieren" and the same action for several letters in the list.
 * Only letters from the scan folder that wait for their analysis qualify;
 * private letters and letters in the trash never do. A letter whose
 * revision is no longer the one the page showed is left alone (#293).
 */
export function releaseForAnalysis(
  db: AnalysisDb | AnalysisTransaction,
  letters: readonly ClickedLetter[],
  now: Date,
): number[] {
  return letters.flatMap(({ id, revision }) =>
    db
      .update(documents)
      .set({
        analysisReleasedAt: now.toISOString(),
        analysisRevision: nextAnalysisRevision,
      })
      .where(
        and(
          eq(documents.id, id),
          eq(documents.analysisRevision, revision),
          eq(documents.source, 'scan'),
          isNull(documents.deletedAt),
          eq(documents.ocrStatus, 'complete'),
          eq(documents.analysisStatus, 'pending'),
        ),
      )
      .returning({ id: documents.id })
      .all()
      .map((row) => row.id),
  )
}

/**
 * "Analysieren" for several letters (#292): releases them like
 * releaseForAnalysis and tells, in the same transaction, why each other
 * letter was left out. The server decides here, never the caller: a letter
 * that became private or went to the trash meanwhile is not released.
 */
export function releaseSelectionForAnalysis(
  db: AnalysisDb,
  letters: readonly ClickedLetter[],
  now: Date,
): {
  queuedIds: number[]
  skipped: { id: number; reason: AnalyzeSkipReason }[]
} {
  // The same letter asked for twice counts once (the schema refuses two
  // different revisions for one letter).
  const shown = new Map(letters.map(({ id, revision }) => [id, revision]))
  const asked = [...shown.keys()]
  return db.transaction((tx) => {
    // Released before and still waiting: not started again, and its place
    // in the queue (the time of the first click) stays.
    const waiting = new Set(
      tx
        .select({ id: documents.id })
        // trash-guard: a letter in the trash never counts as waiting
        .from(documents)
        .where(
          and(
            inArray(documents.id, asked),
            isNull(documents.deletedAt),
            isNotNull(documents.analysisReleasedAt),
            eq(documents.analysisStatus, 'pending'),
          ),
        )
        .all()
        .map(({ id }) => id),
    )
    const released = new Set(
      releaseForAnalysis(
        tx,
        asked
          .filter((id) => !waiting.has(id))
          .map((id) => ({ id, revision: shown.get(id)! })),
        now,
      ),
    )
    const others = asked.filter((id) => !released.has(id))
    const rows = new Map(
      (others.length === 0
        ? []
        : tx
            .select({
              id: documents.id,
              source: documents.source,
              deletedAt: documents.deletedAt,
              ocrStatus: documents.ocrStatus,
              heldPageCount: documents.heldPageCount,
              pageLimitReleasedAt: documents.pageLimitReleasedAt,
              analysisStatus: documents.analysisStatus,
              analysisRevision: documents.analysisRevision,
            })
            // trash-guard: a letter in the trash is reported as gone
            .from(documents)
            .where(inArray(documents.id, others))
            .all()
      ).map((row) => [row.id, row]),
    )
    return {
      queuedIds: asked.filter((id) => released.has(id)),
      skipped: others.map((id) => {
        const row = rows.get(id)
        const reason = skipReason(row)
        // A waiting letter that was not released: either a click released
        // it before (as the basket showed), or the basket showed an older
        // state of it (#293), also if another click released it meanwhile.
        if (reason === 'not-waiting' && row?.analysisStatus === 'pending')
          return {
            id,
            reason:
              row.analysisRevision === shown.get(id)
                ? ('already-queued' as const)
                : ('changed' as const),
          }
        return { id, reason }
      }),
    }
  })
}

function skipReason(
  row:
    | {
        source: string
        deletedAt: string | null
        ocrStatus: string
        heldPageCount: number | null
        pageLimitReleasedAt: string | null
        analysisStatus: string
      }
    | undefined,
): AnalyzeSkipReason {
  if (!row || row.deletedAt !== null) return 'gone'
  if (row.source !== 'scan') return 'private'
  if (
    row.ocrStatus === 'pending' &&
    row.heldPageCount !== null &&
    row.pageLimitReleasedAt === null
  )
    return 'too-many-pages'
  if (row.ocrStatus === 'error' || row.ocrStatus === 'skipped')
    return 'unreadable'
  if (row.ocrStatus !== 'complete') return 'reading'
  if (row.analysisStatus === 'running') return 'running'
  if (row.analysisStatus === 'complete') return 'done'
  if (row.analysisStatus === 'error') return 'failed'
  return 'not-waiting'
}

/**
 * "Doch privat" (#170) and a private copy both stop future analysis.
 * Only a rescan may reach a letter in the trash. It runs inside the
 * scanner's transaction, after checking for a purge. The route also stops
 * a running request. `analysisSentAt` keeps a past transmission visible.
 */
export function markPrivate(
  db: AnalysisDb,
  id: number,
  now: Date,
  origin: 'action' | 'rescan' = 'action',
): boolean {
  return db.transaction((tx) => {
    const marked =
      tx
        .update(documents)
        .set({
          source: 'privat',
          analysisStatus: 'skipped',
          analysisReleasedAt: null,
          analysisNextAttemptAt: null,
          analysisRevision: nextAnalysisRevision,
        })
        .where(
          and(
            eq(documents.id, id),
            eq(documents.source, 'scan'),
            isNull(documents.purgeStartedAt),
            origin === 'rescan' ? undefined : isNull(documents.deletedAt),
          ),
        )
        .run().changes > 0
    if (marked) {
      // Same transaction as the change of source. Hand filing stays (#113).
      db.$client
        .prepare('DELETE FROM folder_suggestion WHERE document_id = ?')
        .run(id)
      // Questions whose answer or sum named the letter may repeat its
      // content: they go with it, like everything else it shared.
      forgetLetter(db.$client, id)
      refile(db.$client, now)
    }
    return marked
  })
}

type LetterState = {
  source: string
  ocrStatus: string
  analysisStatus: string
  analysisErrorCode: string | null
}

/*
 * "Ohne Analyse ablegen" (#49). A private letter is skipped as well, so the
 * rule always takes the source into account; these helpers are the only
 * place that tells the two apart. A letter that becomes private later is
 * private, not "filed without analysis"; nothing turns a private letter back.
 */

/** Filed without an analysis by the user (not a private letter). */
export function isFiledWithoutAnalysis(letter: LetterState): boolean {
  return (
    letter.source !== 'privat' &&
    letter.analysisStatus === 'skipped' &&
    (unanalyzableErrors as readonly string[]).includes(
      letter.analysisErrorCode ?? '',
    )
  )
}

/** The analysis failed on the PDF itself and cannot succeed with it. */
export function canFileWithoutAnalysis(letter: LetterState): boolean {
  return (
    letter.source !== 'privat' &&
    letter.ocrStatus === 'complete' &&
    letter.analysisStatus === 'error' &&
    (unanalyzableErrors as readonly string[]).includes(
      letter.analysisErrorCode ?? '',
    )
  )
}

// The same rules for updates, so a click acts only on a letter whose state
// matches what the page showed.
const notPrivateUnanalyzable = and(
  ne(documents.source, 'privat'),
  inArray(documents.analysisErrorCode, [...unanalyzableErrors]),
)

/**
 * Files the letter without an analysis. Its error code stays, so "Rückgängig"
 * brings back the same message. Nothing is sent, and the letter is no
 * longer offered for sending: only waiting or failed letters are.
 */
export function fileWithoutAnalysis(db: AnalysisDb, id: number): boolean {
  return (
    db
      .update(documents)
      .set({
        analysisStatus: 'skipped',
        analysisNextAttemptAt: null,
        analysisReleasedAt: null,
        analysisRevision: nextAnalysisRevision,
      })
      .where(
        and(
          eq(documents.id, id),
          isNull(documents.deletedAt),
          eq(documents.ocrStatus, 'complete'),
          eq(documents.analysisStatus, 'error'),
          notPrivateUnanalyzable,
        ),
      )
      .run().changes > 0
  )
}

/**
 * Undoes "Ohne Analyse ablegen": the letter shows its analysis error again.
 * It is not released and has no retry time, so it waits for "Erneut
 * versuchen" and is never sent by itself. Only after a finished text
 * recognition, as for filing: while it runs again, the restored error would
 * hide the running recognition and name a button the page cannot offer yet.
 */
export function undoFileWithoutAnalysis(db: AnalysisDb, id: number): boolean {
  return (
    db
      .update(documents)
      .set({ analysisStatus: 'error', analysisRevision: nextAnalysisRevision })
      .where(
        and(
          eq(documents.id, id),
          isNull(documents.deletedAt),
          eq(documents.ocrStatus, 'complete'),
          eq(documents.analysisStatus, 'skipped'),
          notPrivateUnanalyzable,
        ),
      )
      .run().changes > 0
  )
}
