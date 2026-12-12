// Tasks (#104) the user makes, changes, ticks off or deletes. Every change
// of the user marks the task as the user's (user_changed_at): a new analysis
// then leaves it as it is (see detected.ts). Deleting keeps the row with
// deleted_at, so a detected task the user deleted never comes back and the
// history can still name it. Everything the user does stands in the history
// of the letter (and so of its case).
//
// Nothing here logs the text of a task.
import {
  taskKindLabels,
  type HistoryEvent,
  type TaskKind,
  type TaskStatus,
  type TaskStatusUpdate,
  type TaskUpdate,
} from '@postfuchs/shared'
import { localToday, sureLetterDateSql } from '../calendar.js'
import type { openDatabase } from '../database.js'
import { activeDocument } from '../documents/active.js'
import { addHistoryEntry } from '../notes/history-entry.js'
import { taskVersionSql } from './version.js'

type Database = ReturnType<typeof openDatabase>
type Sqlite = Database['sqlite']

/** Time and place belong to appointments only, as in the form. */
function appointmentOnly<T extends TaskInput>(input: T): T {
  return input.kind === 'termin'
    ? input
    : { ...input, dueTime: null, place: null }
}

/** How far ahead a date of a task may lie when the user enters it. */
export const maxTaskYears = 10

/**
 * The same calendar day `years` years later, as text: compared as text, a
 * 29 February that year does not have still lies between the 28th and the
 * 1 March.
 */
function addYears(day: string, years: number) {
  return `${Number(day.slice(0, 4)) + years}${day.slice(4)}`
}

export type TaskInput = {
  kind: TaskKind
  title: string
  dueOn: string | null
  dueTime: string | null
  place: string | null
}

type StoredTask = {
  id: number
  version: string
  documentId: number
  source: 'ki' | 'nutzer'
  kind: TaskKind
  title: string
  dueOn: string | null
  dueTime: string | null
  place: string | null
  status: TaskStatus
  noteId: number | null
  userChangedAt: string | null
  deletedAt: string | null
}

/** A task of a letter not in the trash. Deleted tasks are excluded by default. */
export function storedTask(
  sqlite: Sqlite,
  id: number,
  { includeDeleted = false } = {},
) {
  return sqlite
    .prepare<[number, number], StoredTask>(
      `SELECT t.id, ${taskVersionSql} AS version,
         t.document_id AS documentId, t.source, t.kind, t.title,
         t.due_on AS dueOn, t.due_time AS dueTime, t.place, t.status,
         t.note_id AS noteId, t.user_changed_at AS userChangedAt,
         t.deleted_at AS deletedAt
       FROM task t JOIN ${activeDocument} d ON d.id = t.document_id
       WHERE t.id = ? AND (? OR t.deleted_at IS NULL)`,
    )
    .get(id, Number(includeDeleted))
}

/** The letter metadata included in a task's calendar export. */
export function taskCalendarLetter(sqlite: Sqlite, documentId: number) {
  return sqlite
    .prepare<
      [number],
      {
        senderName: string | null
        letterDate: string | null
        letterPrivate: number
      }
    >(
      `SELECT s.name AS senderName, ${sureLetterDateSql()} AS letterDate,
         d.source = 'privat' AS letterPrivate
       FROM ${activeDocument} d
       LEFT JOIN "case" c ON c.id = d.case_id
       LEFT JOIN sender s ON s.id = coalesce(d.sender_id, c.sender_id)
       WHERE d.id = ?`,
    )
    .get(documentId)
}

/** A calendar day as shown in the history, e.g. "03.12.2026". */
export function shownDay(day: string) {
  const [year, month, date] = day.split('-')
  return `${date}.${month}.${year}`
}

/** How the history names a task, e.g. "Frist „Widerspruch einlegen“ (15.12.2026)". */
function taskName(task: Pick<StoredTask, 'kind' | 'title' | 'dueOn'>) {
  const date = task.dueOn ? ` (${shownDay(task.dueOn)})` : ''
  return `${taskKindLabels[task.kind]} „${task.title}“${date}`
}

function taskRef({
  kind,
  title,
  dueOn,
}: Pick<StoredTask, 'kind' | 'title' | 'dueOn'>) {
  return { taskKind: kind, title, dueOn }
}

/**
 * Records a change of a task in the history of its letter. A follow-up of a
 * note is recorded as before (#87), naming the note; any other task names
 * itself.
 */
export function recordTask(
  sqlite: Sqlite,
  task: Pick<StoredTask, 'id' | 'documentId' | 'noteId'>,
  text: string,
  event: HistoryEvent,
  accountId: number,
  now: Date,
) {
  addHistoryEntry(sqlite, {
    documentId: task.documentId,
    kind: task.noteId === null ? 'aufgabe' : 'wiedervorlage',
    text,
    event,
    relatedNoteId: task.noteId,
    relatedTaskId: task.noteId === null ? task.id : null,
    accountId,
    now,
  })
}

export type DateProblem = 'date-past' | 'date-far'

/**
 * A date the user enters. A follow-up may not lie in the past (it would
 * never come up); any other task may, e.g. a deadline noted late. Neither
 * lies more than ten years ahead.
 */
export function checkTaskDate(
  kind: TaskKind,
  dueOn: string | null,
  now: Date,
): DateProblem | null {
  if (dueOn === null) return null
  const today = localToday(now)
  if (kind === 'wiedervorlage' && dueOn < today) return 'date-past'
  if (dueOn > addYears(today, maxTaskYears)) return 'date-far'
  return null
}

/** Makes a task of the user's for a letter; "not-found" for a letter in the trash. */
export function createTask(
  database: Database,
  entered: TaskInput & { documentId: number },
  accountId: number,
  now: Date,
): { id: number } | 'not-found' | DateProblem {
  const input = appointmentOnly(entered)
  const problem = checkTaskDate(input.kind, input.dueOn, now)
  if (problem) return problem
  const { sqlite } = database
  return sqlite.transaction(() => {
    const letter = sqlite
      .prepare<[number], number>(
        `SELECT d.id FROM ${activeDocument} d WHERE d.id = ?`,
      )
      .pluck()
      .get(input.documentId)
    if (letter === undefined) return 'not-found' as const
    const id = insertUserTask(
      sqlite,
      { ...input, documentId: letter },
      accountId,
      now,
    )
    recordTask(
      sqlite,
      { id, documentId: letter, noteId: null },
      `${taskName(input)} angelegt.`,
      { event: 'task-created', params: taskRef(input) },
      accountId,
      now,
    )
    return { id }
  })()
}

export function insertUserTask(
  sqlite: Sqlite,
  task: TaskInput & { documentId: number; noteId?: number | null },
  accountId: number,
  now: Date,
) {
  return Number(
    sqlite
      .prepare(
        `INSERT INTO task (document_id, source, kind, title, due_on, due_time,
           place, note_id, created_at, created_by_account_id,
           user_changed_at, user_changed_by_account_id)
         VALUES (@documentId, 'nutzer', @kind, @title, @dueOn, @dueTime,
           @place, @noteId, @now, @accountId, @now, @accountId)`,
      )
      .run({
        documentId: task.documentId,
        kind: task.kind,
        title: task.title,
        dueOn: task.dueOn,
        dueTime: task.dueTime,
        place: task.place,
        noteId: task.noteId ?? null,
        now: now.toISOString(),
        accountId,
      }).lastInsertRowid,
  )
}

/**
 * A detected task of a letter from "Altbestand" the user never touched: not
 * open (see board.ts) until the user opens or changes it.
 */
export function isUntouchedLegacy(sqlite: Sqlite, task: StoredTask) {
  return (
    task.source === 'ki' &&
    task.userChangedAt === null &&
    sqlite
      .prepare<[number], number>(
        `SELECT legacy FROM ${activeDocument} d WHERE d.id = ?`,
      )
      .pluck()
      .get(task.documentId) === 1
  )
}

/** A follow-up of a note is changed at its note (see notes/queries.ts). */
export type TaskProblem = 'not-found' | 'follow-up' | 'task-changed'

/** Changes what a task says; from then on it is the user's. */
export function updateTask(
  database: Database,
  id: number,
  entered: TaskInput & Pick<TaskUpdate, 'seen'>,
  accountId: number,
  now: Date,
): 'ok' | TaskProblem | DateProblem {
  const input = appointmentOnly(entered)
  const { sqlite } = database
  return sqlite.transaction(() => {
    const task = storedTask(sqlite, id)
    if (!task) return 'not-found' as const
    if (task.noteId !== null) return 'follow-up' as const
    const { seen } = entered
    if (
      seen &&
      (task.kind !== seen.kind ||
        task.title !== seen.title ||
        task.dueOn !== seen.dueOn ||
        task.dueTime !== seen.dueTime ||
        task.place !== seen.place)
    )
      return 'task-changed' as const
    // Only a date the user enters now is checked: a title can always be
    // corrected, also of an overdue follow-up or a date read far ahead.
    const dateChanged = task.dueOn !== input.dueOn || task.kind !== input.kind
    const problem = dateChanged
      ? checkTaskDate(input.kind, input.dueOn, now)
      : null
    if (problem) return problem
    const unchanged =
      task.kind === input.kind &&
      task.title === input.title &&
      task.dueOn === input.dueOn &&
      task.dueTime === input.dueTime &&
      task.place === input.place
    if (unchanged) return 'ok' as const
    sqlite
      .prepare(
        `UPDATE task SET kind = @kind, title = @title, due_on = @dueOn,
           due_time = @dueTime, place = @place,
           due_uncertain = CASE WHEN @dateSet THEN 0 ELSE due_uncertain END,
           user_changed_at = @now, user_changed_by_account_id = @accountId
         WHERE id = @id`,
      )
      .run({
        ...input,
        id,
        // A date the user sets is no longer uncertain.
        dateSet: task.dueOn !== input.dueOn ? 1 : 0,
        now: now.toISOString(),
        accountId,
      })
    const fromBacklog = isUntouchedLegacy(sqlite, task)
    const opened = fromBacklog ? ' Aus dem Altbestand geöffnet.' : ''
    const dateChange =
      task.dueOn !== input.dueOn ? { from: task.dueOn, to: input.dueOn } : null
    const moved = dateChange
      ? ` Datum: ${task.dueOn ? shownDay(task.dueOn) : 'keins'} → ${input.dueOn ? shownDay(input.dueOn) : 'keins'}.`
      : ''
    recordTask(
      sqlite,
      task,
      `${taskName(input)} geändert.${moved}${opened}`,
      {
        event: 'task-changed',
        params: { ...taskRef(input), dateChange, fromBacklog },
      },
      accountId,
      now,
    )
    return 'ok' as const
  })()
}

const statusTexts: Record<TaskStatus, string> = {
  erledigt: 'erledigt',
  nicht_noetig: 'als „nicht nötig“ markiert',
  offen: 'wieder geöffnet',
}

const historyStatuses = {
  erledigt: 'done',
  nicht_noetig: 'not-needed',
  offen: 'reopened',
} as const satisfies Record<TaskStatus, string>

/**
 * Ticks a task off, marks it as not needed, or opens it again (also one
 * from "Altbestand", #15). Setting the status it already has is a conflict
 * (another tab, a double click), except opening a task from "Altbestand".
 */
export function setTaskStatus(
  database: Database,
  id: number,
  { status, seen }: TaskStatusUpdate,
  accountId: number,
  now: Date,
): 'ok' | 'not-found' | 'conflict' | 'task-changed' {
  const { sqlite } = database
  return sqlite.transaction(() => {
    const task = storedTask(sqlite, id)
    if (!task) return 'not-found' as const
    if (seen && task.version !== seen.version) return 'task-changed' as const
    const legacyOpen =
      status === 'offen' &&
      task.status === 'offen' &&
      isUntouchedLegacy(sqlite, task)
    if (task.status === status && !legacyOpen) return 'conflict' as const
    const done = status !== 'offen'
    sqlite
      .prepare(
        `UPDATE task SET status = @status, done_at = @doneAt,
           done_by_account_id = @doneBy, user_changed_at = @now,
           user_changed_by_account_id = @accountId
         WHERE id = @id`,
      )
      .run({
        id,
        status,
        doneAt: done ? now.toISOString() : null,
        doneBy: done ? accountId : null,
        now: now.toISOString(),
        accountId,
      })
    const followUpDay = task.noteId !== null ? task.dueOn : null
    const text = followUpDay
      ? `Wiedervorlage vom ${shownDay(followUpDay)} ${statusTexts[status]}.`
      : `${taskName(task)} ${legacyOpen ? 'aus dem Altbestand geöffnet' : statusTexts[status]}.`
    const event: HistoryEvent = followUpDay
      ? {
          event: 'follow-up-status',
          params: { day: followUpDay, status: historyStatuses[status] },
        }
      : {
          event: 'task-status',
          params: {
            ...taskRef(task),
            status: legacyOpen ? 'from-backlog' : historyStatuses[status],
          },
        }
    recordTask(sqlite, task, text, event, accountId, now)
    return 'ok' as const
  })()
}

/**
 * Deletes a task. The row stays (deleted_at), so a new analysis never makes
 * a deleted detected task again; it is gone from every list.
 */
export function deleteTask(
  database: Database,
  id: number,
  accountId: number,
  now: Date,
): 'ok' | 'not-found' {
  const { sqlite } = database
  return sqlite.transaction(() => {
    const task = storedTask(sqlite, id)
    if (!task) return 'not-found' as const
    sqlite
      .prepare(
        `UPDATE task SET deleted_at = @now, user_changed_at = @now,
           user_changed_by_account_id = @accountId
         WHERE id = @id`,
      )
      .run({ id, now: now.toISOString(), accountId })
    const followUpDay = task.noteId !== null ? task.dueOn : null
    const text = followUpDay
      ? `Wiedervorlage vom ${shownDay(followUpDay)} entfernt.`
      : `${taskName(task)} gelöscht.`
    const event: HistoryEvent = followUpDay
      ? { event: 'follow-up-deleted', params: { day: followUpDay } }
      : { event: 'task-deleted', params: taskRef(task) }
    recordTask(sqlite, task, text, event, accountId, now)
    return 'ok' as const
  })()
}

/**
 * Deleting a letter for good (#81): its tasks go with it, with the links
 * between its tasks and its history entries. Call before its notes and its
 * row are removed.
 */
export function deleteLetterTasks(sqlite: Sqlite, documentId: number) {
  sqlite
    .prepare(
      `UPDATE note SET related_task_id = NULL WHERE related_task_id IN
         (SELECT id FROM task WHERE document_id = ?)`,
    )
    .run(documentId)
  sqlite.prepare('DELETE FROM task WHERE document_id = ?').run(documentId)
}
