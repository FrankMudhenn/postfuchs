import {
  maxShownFileNameLength,
  type IngestionProblem,
  type IngestionStatus,
} from '@postfuchs/shared'
import { and, count, eq, gt, inArray, max } from 'drizzle-orm'
import type { openDatabase } from '../database.js'
import { documents } from '../db/schema.js'
import { rescannedInTrash } from '../trash/trash.js'
import { activeDocuments } from '../documents/active.js'
import { canProcessPages } from '../documents/page-limit.js'
import type { ScannerActivity } from '../sftp/activity.js'
import type { startIngestion } from './index.js'

type Database = ReturnType<typeof openDatabase>['db']
type Ingestion = ReturnType<typeof startIngestion>

/** Entry problems listed at most; the rest are only counted. */
export const maxListedEntryProblems = 20

// Control, format (e.g. bidi overrides), surrogate, private use and line or
// paragraph separator characters: they could disguise or break the text.
const unsafeCharacters = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}]/gu

/**
 * Turns a raw name from the scan folder into text that is safe to show:
 * invalid UTF-8 and unsafe characters become "�", and long names are cut.
 * The page shows it as plain text only.
 */
export function displayFileName(name: Buffer) {
  const characters = Array.from(
    name.toString('utf8').replace(unsafeCharacters, '�'),
  )
  if (characters.length <= maxShownFileNameLength) return characters.join('')
  return `${characters.slice(0, maxShownFileNameLength - 1).join('')}…`
}

/**
 * Whether ingestion runs, nothing keeps a whole folder from being read and
 * text recognition is not held back (a vanished handover folder is a past
 * event; new letters still come in).
 * Cheap: no database query, for the public status.
 */
export function ingestionWorking(ingestion: Ingestion | undefined) {
  if (!ingestion) return false
  const { stoppedSince, folders, heldAbove } = ingestion.problems()
  return (
    !stoppedSince &&
    heldAbove === undefined &&
    !folders.some(({ kind }) => kind !== 'handover-lost')
  )
}

/** "YYYY-MM-DD HH:MM:SS" (UTC, as stored) to ISO 8601. */
function storedTimeToIso(value: string | null | undefined) {
  if (!value || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/u.test(value))
    return null
  return `${value.replace(' ', 'T')}Z`
}

/**
 * The state of the ingestion for the status page: whether it works, when a
 * letter was last taken, and every problem that keeps a letter from coming
 * in. File names come from the scan folders; they never go into a log.
 */
export function ingestionStatus(
  db: Database,
  ingestion: Ingestion | undefined,
  scanner?: ScannerActivity,
  /** Whether a scan folder for "Altbestand" is set up (#15). */
  legacyFolder = false,
): IngestionStatus {
  const problems: IngestionProblem[] = []
  const problem = (
    fields: Pick<IngestionProblem, 'kind'> & Partial<IngestionProblem>,
  ): IngestionProblem => ({
    folder: null,
    fileName: null,
    since: null,
    count: null,
    ...fields,
  })
  const state = ingestion?.problems()
  if (state?.stoppedSince)
    problems.push(
      problem({
        kind: 'ingestion-stopped',
        since: state.stoppedSince.toISOString(),
      }),
    )
  for (const { kind, folder, since } of state?.folders ?? [])
    problems.push(problem({ kind, folder, since: since.toISOString() }))

  if (state?.heldAbove !== undefined) {
    const waiting =
      db
        .select({ count: count() })
        .from(activeDocuments)
        .where(
          and(
            eq(activeDocuments.ocrStatus, 'pending'),
            canProcessPages(activeDocuments),
            gt(activeDocuments.id, state.heldAbove),
          ),
        )
        .get()?.count ?? 0
    if (waiting > 0)
      problems.push(problem({ kind: 'ocr-waiting', count: waiting }))
  }

  const entries = [...(state?.entries ?? [])].sort(
    (first, second) => first.since.getTime() - second.since.getTime(),
  )
  for (const { kind, folder, name, since } of entries.slice(
    0,
    maxListedEntryProblems,
  )) {
    problems.push(
      problem({
        kind,
        folder,
        fileName: displayFileName(name),
        since: since.toISOString(),
      }),
    )
  }

  // The SFTP receiver (#68): failed logins and refused files. Names come
  // from the scanner and are shown like names from the scan folders.
  for (const { kind, folder, name, since, count } of scanner?.current() ?? [])
    problems.push(
      problem({
        kind,
        folder,
        fileName: name ? displayFileName(name) : null,
        since: since.toISOString(),
        count: count > 1 ? count : null,
      }),
    )

  // A letter whose text recognition failed for a passing reason waits for
  // another attempt; it is not failed yet.
  // By status, not by a list of IDs: SQLite limits the number of values in
  // one query.
  let retrying = 0
  if (state?.retrying.length) {
    const waiting = new Set(
      db
        .select({ id: activeDocuments.id })
        .from(activeDocuments)
        .where(
          and(
            inArray(activeDocuments.ocrStatus, ['pending', 'running']),
            canProcessPages(activeDocuments),
          ),
        )
        .all()
        .map(({ id }) => id),
    )
    retrying = state.retrying.filter((id) => waiting.has(id)).length
  }
  if (retrying > 0)
    problems.push(problem({ kind: 'ocr-retrying', count: retrying }))

  const failed =
    db
      .select({ count: count() })
      .from(activeDocuments)
      .where(eq(activeDocuments.ocrStatus, 'error'))
      .get()?.count ?? 0
  if (failed > 0) problems.push(problem({ kind: 'ocr-failed', count: failed }))

  return {
    working: ingestionWorking(ingestion),
    lastIngestedAt: storedTimeToIso(
      db
        .select({ at: max(documents.receivedAt) })
        // trash-guard: when a scan last arrived, also one now in the trash
        .from(documents)
        .get()?.at,
    ),
    problems,
    moreProblems: Math.max(0, entries.length - maxListedEntryProblems),
    legacyFolder,
    rescannedInTrash: rescannedInTrash(db),
  }
}
