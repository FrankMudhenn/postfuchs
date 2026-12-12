// Tasks put off by the user (#116): what is stored at a task, and the
// actions. The rules (until when, the deadline, a newer letter) are the
// ones of payments (#88) in deferral.ts and are applied on every read, in
// taskBoard. A follow-up ("wiedervorlage") is never put off; it has its own
// "Verschieben". This file only reads; the actions are in defer-actions.ts.
import type { TaskDeferral, TaskKind } from '@postfuchs/shared'
import type { openDatabase } from '../database.js'
import { type CaseLetter, deferralOutcome, later } from '../deferral.js'
import { activeDocument } from '../documents/active.js'

type Database = ReturnType<typeof openDatabase>
type Sqlite = Database['sqlite']

/** What the board reads of a task to work out its deferral. */
export type DeferralInput = {
  id: number
  documentId: number
  caseId: number | null
  kind: TaskKind
  dueOn: string | null
  status: string
  /** Null once the user lifted it. */
  deferredUntil: string | null
  deferredDeadlineCleared: number
  deferredAt: string | null
  deferredBy: string | null
}

/**
 * The deferral each open task shows (#116), for the tasks that have one
 * stored. A newer letter of the case is any other letter PostFuchs got to
 * know after the task was put off (see deferralOutcome); the task's own
 * letter never counts, and neither do old letters scanned later
 * ("Altbestand") or letters in the trash. Unlike payments there is no
 * exception for copies of the same letter: a new letter is a new letter.
 */
export function taskDeferrals(
  sqlite: Sqlite,
  tasks: DeferralInput[],
  today: string,
): Map<number, TaskDeferral> {
  const result = new Map<number, TaskDeferral>()
  const put = tasks.filter(
    (task) =>
      task.status === 'offen' &&
      task.kind !== 'wiedervorlage' &&
      task.deferredUntil !== null &&
      task.deferredAt !== null,
  )
  if (put.length === 0) return result
  const caseIds = [
    ...new Set(put.flatMap(({ caseId }) => (caseId === null ? [] : [caseId]))),
  ]
  // When PostFuchs got to know each letter: its arrival, or its first
  // complete analysis when that came later; a re-analysis changes neither.
  const letters = new Map<number, (CaseLetter & { caseId: number })[]>()
  if (caseIds.length > 0)
    for (const row of sqlite
      .prepare<
        number[],
        {
          documentId: number
          caseId: number
          receivedAt: string
          analyzedFirst: string | null
        }
      >(
        `SELECT d.id AS documentId, d.case_id AS caseId,
           d.received_at AS receivedAt,
           (SELECT min(r.finished_at) FROM analysis_run r
             WHERE r.document_id = d.id AND r.outcome = 'complete') AS analyzedFirst
         FROM ${activeDocument} d
         WHERE d.legacy = 0
           AND d.case_id IN (${caseIds.map(() => '?').join(',')})`,
      )
      .all(...caseIds)) {
      const list = letters.get(row.caseId) ?? []
      list.push({
        documentId: row.documentId,
        caseId: row.caseId,
        knownSince: later(row.receivedAt, row.analyzedFirst),
      })
      letters.set(row.caseId, list)
    }
  for (const task of put) {
    const until = task.deferredUntil!
    const deferredAt = task.deferredAt!
    const news = (
      task.caseId === null ? [] : (letters.get(task.caseId) ?? [])
    ).filter(({ documentId }) => documentId !== task.documentId)
    const deadlineCleared = task.deferredDeadlineCleared === 1
    const outcome = deferralOutcome(
      { until, deadlineCleared, deferredAt },
      task.dueOn,
      news,
      today,
    )
    result.set(task.id, {
      taskId: task.id,
      until,
      deadlineCleared,
      returnsOn: outcome.returnsOn,
      deferredAt,
      deferredBy: task.deferredBy,
      state: outcome.state,
      newLetter:
        outcome.newLetter === null
          ? null
          : {
              documentId: outcome.newLetter.documentId,
              arrivedAt: outcome.newLetter.knownSince,
            },
    })
  }
  return result
}
