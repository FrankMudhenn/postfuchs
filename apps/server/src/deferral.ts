// Putting something off ("zurückstellen", #88): the one place that decides
// until when it stays out of the main to-do list and when it comes back.
// It knows nothing about tables: payments (#88) and tasks (#116) pass what
// they stored and the letters of their case. The same goes for what is
// stored and restored ("Rückgängig"), which both use.
//
// Rules, in this order:
// 1. A newer letter of the case ends it at once (a new reminder, an answer):
//    a letter PostFuchs got to know after it was put off, while it was
//    still put off. Old letters scanned later ("Altbestand") are no news
//    and are left out by the caller.
// 2. It comes back on the chosen day.
// 3. The deadline goes first: with a due date before the chosen day it
//    comes back three calendar days before the due date, unless the user
//    stated that the deadline is settled (e.g. an agreed deferment).
// Why it came back early (a letter, the deadline) is told until the chosen
// day; from then on it would be back anyway, and the hint ends.
//
// Whether it is put off is worked out on every read, never stored, so a
// re-analysis that changes the due date takes effect at once and nothing
// has to run at midnight. Days are calendar days (calendar.ts).
import {
  backBeforeDeadline,
  type DeferChoices,
  maxDeferralDays,
  type PaymentDeferralState,
} from '@postfuchs/shared'
import {
  addDays,
  addMonths,
  dayOfStored,
  instantOfStored,
  localToday,
} from './calendar.js'
import type { openDatabase } from './database.js'

/** How many days before the due date something put off comes back. */
export const daysBeforeDeadline = 3

/** What the user stored when putting something off. */
export type StoredDeferral = {
  /** The chosen day (YYYY-MM-DD) it comes back. */
  until: string
  deadlineCleared: boolean
  /** When it was put off (stored point in time, UTC). */
  deferredAt: string
}

/** A letter of the case and when PostFuchs got to know it. */
export type CaseLetter = {
  documentId: number
  /** Stored point in time (UTC): arrival, or its first complete analysis if later. */
  knownSince: string
}

export type DeferralOutcome = {
  /** The day it comes back, deadline included. */
  returnsOn: string
  state: PaymentDeferralState
  /** The letter that ended it (state "neuer-brief"). */
  newLetter: CaseLetter | null
}

/**
 * The day something put off comes back: the chosen day, or three calendar
 * days before an earlier due date unless the deadline is settled.
 */
export function returnDay(
  deferral: Pick<StoredDeferral, 'until' | 'deadlineCleared'>,
  dueDate: string | null,
) {
  if (
    deferral.deadlineCleared ||
    !backBeforeDeadline(dueDate, deferral.until, daysBeforeDeadline)
  )
    return deferral.until
  return addDays(dueDate!, -daysBeforeDeadline)
}

/**
 * Whether something is put off today, and if not, why it came back:
 * - "zurueckgestellt": put off, not in the main list;
 * - "neuer-brief": a newer letter of the case ended it;
 * - "frist": back before the chosen day because of the deadline;
 * - "abgelaufen": the chosen day has come.
 */
export function deferralOutcome(
  deferral: StoredDeferral,
  dueDate: string | null,
  letters: CaseLetter[],
  today: string,
): DeferralOutcome {
  const returnsOn = returnDay(deferral, dueDate)
  const since = instantOfStored(deferral.deferredAt)
  // The first letter known after it was put off, on a day it was still put
  // off: once it is back anyway, a letter is no reason for a hint. An
  // unreadable time counts as news rather than hiding a letter.
  const newLetter =
    letters
      .filter((letter) => {
        const known = instantOfStored(letter.knownSince)
        const day = dayOfStored(letter.knownSince)
        return (
          (since === null ||
            known === null ||
            known.getTime() > since.getTime()) &&
          (day === null || day < returnsOn)
        )
      })
      .sort(
        (first, second) =>
          (instantOfStored(first.knownSince)?.getTime() ?? 0) -
            (instantOfStored(second.knownSince)?.getTime() ?? 0) ||
          first.documentId - second.documentId,
      )[0] ?? null
  if (today >= deferral.until)
    return { returnsOn, state: 'abgelaufen', newLetter: null }
  if (newLetter !== null) return { returnsOn, state: 'neuer-brief', newLetter }
  if (today < returnsOn)
    return { returnsOn, state: 'zurueckgestellt', newLetter: null }
  return { returnsOn, state: 'frist', newLetter: null }
}

/** The days the dialog offers, counted from today (calendar.ts). */
export function deferChoices(now: Date): DeferChoices {
  const today = localToday(now)
  return {
    today,
    tomorrow: addDays(today, 1),
    inAWeek: addDays(today, 7),
    inAMonth: addMonths(today, 1),
    latest: addDays(today, maxDeferralDays),
    daysBeforeDeadline,
  }
}

/** A calendar day as written in the history, e.g. "15.12.2026". */
export function shownDay(day: string) {
  const [year, month, date] = day.split('-')
  return `${date}.${month}.${year}`
}

/** As stored for putting off and settling: UTC to the millisecond. */
export function storedNow(now: Date) {
  return now.toISOString().replace('T', ' ').slice(0, 23)
}

/** What was stored before something was put off again. */
type Previous = {
  until: string | null
  deadlineCleared: boolean
  deferredAt: string
  byAccountId: number | null
  noteId: number | null
  /** What undoing this one would bring back. */
  previous?: string | null
}

/**
 * A deferral ended by the user ("Zurückstellen aufheben") or by settling:
 * when and by whom stay, so the payment shows no earlier payment's deferral
 * either; it no longer keeps anything out of the list. The property names
 * are those of both tables (payment, task).
 */
export const liftedDeferral = {
  deferredUntil: null,
  deferredDeadlineCleared: false,
  deferredNoteId: null,
  deferredPrevious: null,
}

export type SnapshotRow = {
  until: string | null
  deadlineCleared: boolean
  deferredAt: string | null
  byAccountId: number | null
  noteId: number | null
  previous: string | null
}

/**
 * What "Rückgängig" brings back: the stored deferral with what it would
 * bring back in turn (a long chain of changes is cut off).
 */
export function snapshot(row: SnapshotRow): string | null {
  if (row.deferredAt === null) return null
  return JSON.stringify({
    until: row.until,
    deadlineCleared: row.deadlineCleared,
    deferredAt: row.deferredAt,
    byAccountId: row.byAccountId,
    noteId: row.noteId,
    previous:
      row.previous !== null && row.previous.length <= 20_000
        ? row.previous
        : null,
  } satisfies Previous)
}

export function restored(previous: string | null) {
  if (previous === null)
    return {
      ...liftedDeferral,
      deferredAt: null,
      deferredByAccountId: null,
    }
  const value = JSON.parse(previous) as Previous
  return {
    deferredUntil: value.until,
    deferredDeadlineCleared: value.deadlineCleared,
    deferredAt: value.deferredAt,
    deferredByAccountId: value.byAccountId,
    deferredNoteId: value.noteId,
    deferredPrevious: value.previous ?? null,
  }
}

/** Clears deleted reasons without changing what undo restores otherwise. */
export function withoutDeferralNotes(
  previous: string,
  noteIds: ReadonlySet<number>,
): string {
  let entry: Previous | null
  try {
    entry = JSON.parse(previous) as Previous | null
  } catch {
    return previous
  }
  if (!entry || typeof entry !== 'object') return previous
  const earlier = entry.previous
  const cleared =
    typeof earlier === 'string'
      ? withoutDeferralNotes(earlier, noteIds)
      : earlier
  const deleted = entry.noteId !== null && noteIds.has(entry.noteId)
  if (!deleted && cleared === earlier) return previous
  if (deleted) entry.noteId = null
  if (cleared !== earlier) entry.previous = cleared
  return JSON.stringify(entry)
}

/** The history entries a stored chain of earlier deferrals names. */
function notesInChain(previous: string | null, into: Set<number>) {
  // The chain is cut off when stored (see snapshot), so this ends.
  for (let value = previous; value !== null;) {
    let entry: Previous
    try {
      entry = JSON.parse(value) as Previous
    } catch {
      return
    }
    if (entry.noteId !== null) into.add(entry.noteId)
    value = entry.previous ?? null
  }
}

/**
 * "Rückgängig" removes the history entries with the reason, but only an
 * entry nobody changed meanwhile (edited, follow-up added) and no payment
 * or task still names, now or in what a later "Rückgängig" brings back:
 * the user's words are never lost. Call after the undo is stored.
 */
export function removeDeferralNotes(
  sqlite: ReturnType<typeof openDatabase>['sqlite'],
  noteIds: number[],
) {
  if (noteIds.length === 0) return 0
  const kept = new Set<number>()
  for (const previous of sqlite
    .prepare<[], string>(
      `SELECT deferred_previous FROM task WHERE deferred_previous IS NOT NULL
       UNION ALL
       -- trash-guard: only which payments name the entry, not letters
       SELECT deferred_previous FROM payment
         WHERE deferred_previous IS NOT NULL`,
    )
    .pluck()
    .all())
    notesInChain(previous, kept)
  const remove = sqlite.prepare(
    `DELETE FROM note WHERE id = @id AND kind = 'notiz'
       AND updated_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM note r WHERE r.related_note_id = @id)
       AND NOT EXISTS (SELECT 1 FROM task t WHERE t.note_id = @id)
       AND NOT EXISTS (SELECT 1 FROM task o WHERE o.deferred_note_id = @id)
       -- trash-guard: only which payments and tasks name the entry
       AND NOT EXISTS (SELECT 1 FROM payment o WHERE o.deferred_note_id = @id)`,
  )
  let removed = 0
  for (const id of new Set(noteIds))
    if (!kept.has(id)) removed += remove.run({ id }).changes
  return removed
}

/** The later of two stored points in time; an unreadable one loses. */
export function later(first: string, second: string | null) {
  if (second === null) return first
  const a = instantOfStored(first)?.getTime()
  const b = instantOfStored(second)?.getTime()
  if (b === undefined) return first
  if (a === undefined) return second
  return b > a ? second : first
}
