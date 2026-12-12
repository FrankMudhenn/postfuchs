// The actions that put tasks off and take them back (#116); what a task
// shows on reading is worked out in deferrals.ts. The rules are those of
// payments (#88), in deferral.ts.
import type { TaskDefer, TaskKind, TaskUndefer } from '@postfuchs/shared'
import { localToday } from '../calendar.js'
import type { openDatabase } from '../database.js'
import {
  deferChoices,
  removeDeferralNotes,
  restored,
  returnDay,
  shownDay,
  snapshot,
  storedNow,
} from '../deferral.js'
import { activeDocument } from '../documents/active.js'
import { addHistoryEntry } from '../notes/history-entry.js'
import { compactNoteIndex } from '../notes/queries.js'
import { taskStatusForLetters } from './board.js'

type Database = ReturnType<typeof openDatabase>

type StoredRow = {
  id: number
  kind: TaskKind
  dueOn: string | null
  /** Null when the letter is in the trash. */
  letter: number | null
  caseId: number | null
  until: string | null
  deadlineCleared: 0 | 1
  deferredAt: string | null
  byAccountId: number | null
  noteId: number | null
  previous: string | null
}

const selectStored = (ids: number[]) =>
  `SELECT t.id, t.kind, t.due_on AS dueOn, d.id AS letter, d.case_id AS caseId,
     t.deferred_until AS "until",
     t.deferred_deadline_cleared AS deadlineCleared,
     t.deferred_at AS deferredAt,
     t.deferred_by_account_id AS byAccountId, t.deferred_note_id AS noteId,
     t.deferred_previous AS previous
   FROM task t LEFT JOIN ${activeDocument} d ON d.id = t.document_id
   WHERE t.deleted_at IS NULL AND t.id IN (${ids.map(() => '?').join(',')})`

function currentTasks(
  sqlite: Database['sqlite'],
  rows: StoredRow[],
  now: Date,
) {
  // Callers have already rejected letters in the trash.
  return taskStatusForLetters(
    sqlite,
    localToday(now),
    rows.map(({ letter, caseId }) => ({ id: letter!, caseId })),
  )
}

export type DeferResult =
  | { deferredAt: string; backBeforeDeadline: number[] }
  | 'conflict'
  | 'deferral-changed'
  | 'letter-deleted'
  | 'follow-up'
  | 'until-past'
  | 'until-far'

/**
 * Puts open tasks off (#116), all of them or none if one is no longer open.
 * The reason goes into the history of each task's letter, once per letter.
 * Tasks with an earlier due date come back three days before it unless the
 * deadline is settled; they are returned as such.
 */
export function deferTasks(
  database: Database,
  defer: TaskDefer & { reason: string | null },
  accountId: number,
  now: Date,
): DeferResult {
  const choices = deferChoices(now)
  if (defer.until < choices.tomorrow) return 'until-past'
  if (defer.until > choices.latest) return 'until-far'
  const { sqlite } = database
  return sqlite.transaction((): DeferResult => {
    const rows = sqlite
      .prepare<number[], StoredRow>(selectStored(defer.ids))
      .all(...defer.ids)
    if (rows.some(({ letter }) => letter === null)) return 'letter-deleted'
    if (rows.length !== defer.ids.length) return 'conflict'
    if (rows.some(({ kind }) => kind === 'wiedervorlage')) return 'follow-up'
    const { openIds, deferrals } = currentTasks(sqlite, rows, now)
    // Only tasks open in fact: not done, not "Altbestand", not standing back.
    if (rows.some(({ id }) => !openIds.has(id))) return 'conflict'
    // "Zurückstellen ändern" from a page that saw another deferral (e.g.
    // changed meanwhile in another tab) changes nothing.
    if (
      defer.expectedDeferredAt !== undefined &&
      rows.some(({ id }) => {
        const current = deferrals.get(id)
        return (
          (current?.state === 'zurueckgestellt' ? current.deferredAt : null) !==
          defer.expectedDeferredAt
        )
      })
    )
      return 'deferral-changed'
    const deferredAt = storedNow(now)
    // The reason, once per letter.
    const entries = new Map<number, number>()
    if (defer.reason !== null)
      for (const { letter } of rows) {
        if (letter === null || entries.has(letter)) continue
        const entry = addHistoryEntry(sqlite, {
          documentId: letter,
          kind: 'notiz',
          text: `Aufgabe zurückgestellt bis ${shownDay(defer.until)}${
            defer.deadlineCleared ? ' (Frist ist geklärt)' : ''
          }. Grund: ${defer.reason}`,
          event: {
            event: 'task-deferred',
            params: {
              until: defer.until,
              deadlineCleared: defer.deadlineCleared,
              reason: defer.reason,
            },
          },
          accountId,
          now,
        })
        if (entry !== 'not-found') entries.set(letter, entry)
      }
    const update = sqlite.prepare(
      `UPDATE task SET deferred_until = @until,
         deferred_deadline_cleared = @cleared, deferred_at = @deferredAt,
         deferred_by_account_id = @accountId, deferred_note_id = @noteId,
         deferred_previous = @previous
       WHERE id = @id`,
    )
    for (const row of rows)
      update.run({
        id: row.id,
        until: defer.until,
        cleared: defer.deadlineCleared ? 1 : 0,
        deferredAt,
        accountId,
        noteId: row.letter === null ? null : (entries.get(row.letter) ?? null),
        // What "Rückgängig" brings back, e.g. after "Zurückstellen ändern".
        previous: snapshot({
          until: row.until,
          deadlineCleared: row.deadlineCleared === 1,
          deferredAt: row.deferredAt,
          byAccountId: row.byAccountId,
          noteId: row.noteId,
          previous: row.previous,
        }),
      })
    return {
      deferredAt,
      backBeforeDeadline: rows
        .filter(
          (row) =>
            returnDay(
              { until: defer.until, deadlineCleared: defer.deadlineCleared },
              row.dueOn,
            ) < defer.until,
        )
        .map(({ id }) => id)
        .sort((first, second) => first - second),
    }
  })()
}

/**
 * Ends putting tasks off, all of them or none: only tasks still open and put
 * off by the action the user sees (`deferredAt`), so an outdated page never
 * ends a newer deferral of another account. "Rückgängig" (`undo`) brings
 * back what was stored before that action and removes the history entry it
 * wrote, unless the entry was changed or is still in use.
 */
export function undeferTasks(
  database: Database,
  undefer: TaskUndefer,
  now: Date,
): 'ok' | 'conflict' | 'letter-deleted' {
  const { sqlite } = database
  return sqlite.transaction((): 'ok' | 'conflict' | 'letter-deleted' => {
    const rows = sqlite
      .prepare<number[], StoredRow>(selectStored(undefer.ids))
      .all(...undefer.ids)
    if (rows.some(({ letter }) => letter === null)) return 'letter-deleted'
    if (rows.length !== undefer.ids.length) return 'conflict'
    const { openIds, deferrals } = currentTasks(sqlite, rows, now)
    if (rows.some(({ id }) => !openIds.has(id))) return 'conflict'
    // "Aufheben" only while it is put off: back meanwhile (a new letter, the
    // deadline), there is nothing to lift, and its hint stays.
    if (
      !undefer.undo &&
      rows.some(({ id }) => deferrals.get(id)?.state !== 'zurueckgestellt')
    )
      return 'conflict'
    if (
      rows.some(
        (row) => row.until === null || row.deferredAt !== undefer.deferredAt,
      )
    )
      return 'conflict'
    const lift = sqlite.prepare(
      `UPDATE task SET deferred_until = NULL, deferred_deadline_cleared = 0,
         deferred_note_id = NULL, deferred_previous = NULL WHERE id = @id`,
    )
    const restore = sqlite.prepare(
      `UPDATE task SET deferred_until = @deferredUntil,
         deferred_deadline_cleared = @deferredDeadlineCleared,
         deferred_at = @deferredAt,
         deferred_by_account_id = @deferredByAccountId,
         deferred_note_id = @deferredNoteId,
         deferred_previous = @deferredPrevious
       WHERE id = @id`,
    )
    for (const row of rows) {
      if (!undefer.undo) {
        lift.run({ id: row.id })
        continue
      }
      const value = restored(row.previous)
      restore.run({
        ...value,
        deferredDeadlineCleared: value.deferredDeadlineCleared ? 1 : 0,
        id: row.id,
      })
    }
    if (undefer.undo) {
      const noteIds = rows.flatMap(({ noteId }) =>
        noteId === null ? [] : [noteId],
      )
      if (removeDeferralNotes(sqlite, noteIds) > 0) compactNoteIndex(sqlite)
    }
    return 'ok'
  })()
}
