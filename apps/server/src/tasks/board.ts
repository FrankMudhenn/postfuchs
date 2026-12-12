// How tasks (#104) stand: open or not, listed under "Zu erledigen" or not,
// and how tasks of several letters about the same thing relate. Everything
// here is worked out when read, never stored, so a letter put into the
// trash, restored, re-analysed or moved into another case is judged anew.
//
// "Today" and the day a task was done come from calendar.ts only.
import type {
  RelatedTask,
  TaskItem,
  TaskKind,
  TaskState,
} from '@postfuchs/shared'
import { accountLabelSql } from '../auth/accounts.js'
import { dayOfStored } from '../calendar.js'
import type { openDatabase } from '../database.js'
import { activeDocument, caseTitleSql } from '../documents/active.js'
import { letterDateState } from '../uncertain-fields.js'
import { taskDeferrals } from './deferrals.js'
import { taskVersionSql } from './version.js'

type Sqlite = ReturnType<typeof openDatabase>['sqlite']

type TaskRow = {
  id: number
  version: string
  documentId: number
  source: 'ki' | 'nutzer'
  kind: TaskKind
  title: string
  dueOn: string | null
  dueTime: string | null
  place: string | null
  dueUncertain: number
  status: 'offen' | 'erledigt' | 'nicht_noetig'
  doneAt: string | null
  doneBy: string | null
  userChangedAt: string | null
  deletedAt: string | null
  noteId: number | null
  noteKind: string | null
  noteText: string | null
  noteContactName: string | null
  legacy: number
  letterSource: 'scan' | 'privat'
  caseId: number | null
  caseTitle: string | null
  letterDate: string | null
  receivedAt: string
  uncertainFields: string
  letterDateFromArrival: number | null
  occasion: string | null
  senderId: number | null
  senderName: string | null
  deferredUntil: string | null
  deferredDeadlineCleared: number
  deferredAt: string | null
  deferredBy: string | null
}

/** A task as worked out here, with what the callers filter on. */
export type BoardTask = TaskItem & {
  /** Open in fact: not done, not "Altbestand", not standing back. */
  open: boolean
  /** The day of its letter (letter date, else the day it arrived). */
  letterDay: string
}

const selectTasks = `SELECT t.id, ${taskVersionSql} AS version,
    t.document_id AS documentId, t.source, t.kind,
    t.title, t.due_on AS dueOn, t.due_time AS dueTime, t.place,
    t.due_uncertain AS dueUncertain, t.status, t.done_at AS doneAt,
    ${accountLabelSql('a')} AS doneBy, t.user_changed_at AS userChangedAt,
    t.deleted_at AS deletedAt, t.note_id AS noteId, n.kind AS noteKind,
    n.text AS noteText, n.contact_name AS noteContactName, d.legacy,
    d.source AS letterSource, d.case_id AS caseId,
    CASE WHEN c.id IS NULL THEN NULL ELSE ${caseTitleSql('c')} END AS caseTitle,
    d.letter_date AS letterDate, d.received_at AS receivedAt,
    d.uncertain_fields AS uncertainFields,
    d.letter_date_from_arrival AS letterDateFromArrival,
    coalesce(d.summary, d.subject) AS occasion,
    s.id AS senderId, s.name AS senderName,
    t.deferred_until AS deferredUntil,
    t.deferred_deadline_cleared AS deferredDeadlineCleared,
    t.deferred_at AS deferredAt, ${accountLabelSql('f')} AS deferredBy
  FROM task t
  JOIN ${activeDocument} d ON d.id = t.document_id
  LEFT JOIN note n ON n.id = t.note_id
  LEFT JOIN "case" c ON c.id = d.case_id
  LEFT JOIN sender s ON s.id = coalesce(d.sender_id, c.sender_id)
  LEFT JOIN user_account a ON a.id = t.done_by_account_id
  LEFT JOIN user_account f ON f.id = t.deferred_by_account_id`

type FilingLetter = { id: number; caseId: number | null }

function taskRows(sqlite: Sqlite, letters?: readonly FilingLetter[]) {
  if (letters?.length === 0) return []
  // A task can stand behind one on a letter further down in the filing, so
  // include all active letters of any case shown on the page.
  return sqlite
    .prepare<[{ ids: string; cases: string }?], TaskRow>(
      `${selectTasks}
       WHERE t.deleted_at IS NULL
       ${
         letters
           ? `AND t.document_id IN (
         SELECT value FROM json_each(@ids)
         UNION ALL SELECT id FROM ${activeDocument}
         WHERE case_id IN (SELECT value FROM json_each(@cases))
       )`
           : ''
       }
       ORDER BY t.id`,
    )
    .all(
      ...(letters
        ? [
            {
              ids: JSON.stringify(letters.map(({ id }) => id)),
              cases: JSON.stringify(
                letters.flatMap(({ caseId }) =>
                  caseId === null ? [] : [caseId],
                ),
              ),
            },
          ]
        : []),
    )
}

/**
 * A detected task of an old letter scanned later (#15) that the user never
 * touched counts as "Altbestand", not as open.
 */
function stateOf(row: TaskRow): TaskState {
  if (row.status !== 'offen') return row.status
  return row.source === 'ki' && row.legacy === 1 && row.userChangedAt === null
    ? 'altbestand'
    : 'offen'
}

function letterDayOf(row: TaskRow) {
  // A letter without a readable date carries the day it arrived (see
  // apply-result.ts); either way this is the letter's place in time.
  return row.letterDate ?? dayOfStored(row.receivedAt) ?? ''
}

function related(row: TaskRow): RelatedTask {
  return {
    taskId: row.id,
    documentId: row.documentId,
    letterDate: row.letterDate,
    receivedAt: row.receivedAt,
  }
}

/** Same kind, same day and same time (or both without a time). */
function sameMatter(first: TaskRow, second: TaskRow) {
  return (
    first.kind === second.kind &&
    first.dueOn !== null &&
    first.dueOn === second.dueOn &&
    (first.dueTime ?? '') === (second.dueTime ?? '') &&
    first.documentId !== second.documentId
  )
}

/** `first` was there before `second`: made by the user, or made earlier. */
function earlier(first: TaskRow, second: TaskRow) {
  if (first.source === 'nutzer' && second.source === 'ki') return true
  if (first.source === 'ki' && second.source === 'nutzer') return false
  return first.id < second.id
}

/**
 * The day an earlier task stopped being open: when the user ticked it off,
 * or, for one from "Altbestand", the day of its letter.
 */
function closedOn(row: TaskRow, state: TaskState) {
  if (state === 'altbestand') return letterDayOf(row)
  return row.doneAt === null ? null : dayOfStored(row.doneAt)
}

/** A follow-up comes up on its day; a deferral keeps an open task out. */
function isListed(
  row: TaskRow,
  today: string,
  deferral?: BoardTask['deferral'],
) {
  return (
    (row.kind !== 'wiedervorlage' || row.dueOn! <= today) &&
    deferral?.state !== 'zurueckgestellt'
  )
}

function taskContext(sqlite: Sqlite, rows: TaskRow[], today: string) {
  const states = new Map(rows.map((row) => [row.id, stateOf(row)]))
  // Tasks put off (#116) by the rules of payments (deferral.ts).
  const deferrals = taskDeferrals(
    sqlite,
    rows.map((row) => ({ ...row, status: states.get(row.id)! })),
    today,
  )
  const behind = new Map<number, TaskRow>()
  const doneBefore = new Map<number, { task: TaskRow; doneOn: string }>()
  // Standing back is decided only among tasks of the same case and matter.
  const byMatter = new Map<string, TaskRow[]>()
  const matter = (task: TaskRow) =>
    JSON.stringify([task.caseId, task.kind, task.dueOn, task.dueTime ?? ''])
  for (const row of rows) {
    if (row.caseId === null || row.dueOn === null) continue
    const key = matter(row)
    const list = byMatter.get(key)
    if (list) list.push(row)
    else byMatter.set(key, [row])
  }

  for (const task of rows) {
    if (
      task.source !== 'ki' ||
      states.get(task.id) !== 'offen' ||
      task.caseId === null ||
      task.dueOn === null
    )
      continue
    const group = byMatter.get(matter(task))!
    const matches = (other: TaskRow) =>
      other.documentId !== task.documentId && earlier(other, task)
    // Open in fact: an earlier task that stands back itself (a copy
    // scanned later) holds nothing back. Earlier detected tasks have a
    // smaller number and were judged already; tasks of the user never
    // stand back.
    const open = group.find(
      (other) =>
        matches(other) &&
        states.get(other.id) === 'offen' &&
        !behind.has(other.id),
    )
    if (open) {
      behind.set(task.id, open)
      continue
    }
    const day = letterDayOf(task)
    for (const other of group) {
      if (!matches(other)) continue
      const state = states.get(other.id)!
      const closed = closedOn(other, state)
      if (closed === null) continue
      if (day < closed) {
        behind.set(task.id, other)
        doneBefore.delete(task.id)
        break
      }
      if (!doneBefore.has(task.id))
        doneBefore.set(task.id, { task: other, doneOn: closed })
    }
  }
  return { states, deferrals, behind, doneBefore }
}

/**
 * All tasks of letters not in the trash, except deleted ones, worked out
 * for `today` (from calendar.ts). Several letters, one matter (#104): a detected task stands
 * back behind an earlier task of another letter of the same case with the
 * same kind and date
 *  - while that one is open (it is listed once, naming both letters);
 *  - when that one was done or found not needed before this letter came
 *    (a copy scanned later). A letter dated (or, without a date, arrived) on
 *    that day or later is the sender reminding again: it is listed, with a
 *    hint.
 * A deleted earlier task never holds a new one back. Tasks of the same
 * sender in different cases (or without a case) are never held back, only
 * marked as maybe the same.
 */
export function taskBoard(sqlite: Sqlite, today: string): BoardTask[] {
  const rows = taskRows(sqlite)
  const { states, deferrals, behind, doneBefore } = taskContext(
    sqlite,
    rows,
    today,
  )
  const alsoIn = new Map<number, RelatedTask[]>()
  const maybeSame = new Map<number, RelatedTask[]>()
  const byDay = new Map<string, TaskRow[]>()
  for (const row of rows) {
    if (row.dueOn === null) continue
    const day = byDay.get(row.dueOn)
    if (day) day.push(row)
    else byDay.set(row.dueOn, [row])
  }
  const sameDay = (row: TaskRow) =>
    row.dueOn === null ? [] : (byDay.get(row.dueOn) ?? [])
  const byId = new Map(rows.map((row) => [row.id, row]))
  const push = (map: Map<number, RelatedTask[]>, id: number, row: TaskRow) => {
    const list = map.get(id)
    if (list) list.push(related(row))
    else map.set(id, [related(row)])
  }
  // Follow the chain to the task that is listed, and name every letter there.
  const head = (row: TaskRow) => {
    let current = row
    for (let step = 0; step < rows.length && behind.has(current.id); step++)
      current = behind.get(current.id)!
    return current
  }
  for (const [id] of behind) {
    const row = byId.get(id)!
    push(alsoIn, head(row).id, row)
  }
  for (const task of rows) {
    if (behind.has(task.id)) continue
    for (const other of sameDay(task))
      if (
        other.id !== task.id &&
        !behind.has(other.id) &&
        task.senderId !== null &&
        other.senderId === task.senderId &&
        (task.caseId === null || other.caseId !== task.caseId) &&
        sameMatter(other, task)
      )
        push(maybeSame, task.id, other)
  }

  return rows.map((row) => {
    const state = states.get(row.id)!
    const standing = behind.get(row.id)
    const open = state === 'offen' && !standing
    const done = doneBefore.get(row.id)
    const deferral = open ? (deferrals.get(row.id) ?? null) : null
    return {
      id: row.id,
      version: row.version,
      source: row.source,
      kind: row.kind,
      title: row.noteId !== null ? (row.noteText ?? '') : row.title,
      dueOn: row.dueOn,
      dueTime: row.dueTime,
      place: row.place,
      dueUncertain: row.dueUncertain === 1,
      state,
      overdue: open && row.dueOn !== null && row.dueOn < today,
      // Put off (#116): out of "Zu erledigen" until it comes back.
      listed: open && isListed(row, today, deferral),
      deferral,
      doneAt: row.doneAt,
      doneBy: row.doneBy,
      note:
        row.noteId === null
          ? null
          : {
              id: row.noteId,
              kind: row.noteKind as NonNullable<TaskItem['note']>['kind'],
              contactName: row.noteContactName,
            },
      changedByUser: row.userChangedAt !== null,
      alsoIn: alsoIn.get(row.id) ?? [],
      doneBefore: done
        ? { task: related(done.task), doneOn: done.doneOn }
        : null,
      standsBehind: standing ? related(standing) : null,
      maybeSame: maybeSame.get(row.id) ?? [],
      documentId: row.documentId,
      letterPrivate: row.letterSource === 'privat',
      caseId: row.caseId,
      caseTitle: row.caseTitle,
      letterDate: row.letterDate,
      letterDateState: letterDateState(
        row.letterDate,
        row.receivedAt,
        row.uncertainFields,
        row.letterDateFromArrival,
      ),
      receivedAt: row.receivedAt,
      occasion: row.occasion,
      sender:
        row.senderId === null
          ? null
          : { id: row.senderId, name: row.senderName ?? '' },
      open,
      letterDay: letterDayOf(row),
    }
  })
}

/** Strips what only the server filters on. */
export function toTaskItem(task: BoardTask): TaskItem {
  const item: Partial<BoardTask> = { ...task }
  delete item.open
  delete item.letterDay
  return item as TaskItem
}

/** Earliest date first, tasks without a date last, then by number. */
export function byDueDate(
  first: Pick<TaskItem, 'id' | 'dueOn' | 'dueTime'>,
  second: Pick<TaskItem, 'id' | 'dueOn' | 'dueTime'>,
) {
  if (first.dueOn !== second.dueOn) {
    if (first.dueOn === null) return 1
    if (second.dueOn === null) return -1
    return first.dueOn < second.dueOn ? -1 : 1
  }
  return (
    (first.dueTime ?? '99:99').localeCompare(second.dueTime ?? '99:99') ||
    first.id - second.id
  )
}

/**
 * Letters with a task open in fact (#104): for the mark "Aufgabe offen" in
 * the filing and its filter. The link goes to the task that is listed, so a
 * reminder whose task stands back leads to the earlier letter's task.
 */
export function openTasksByLetter(
  sqlite: Sqlite,
  today: string,
  letters?: readonly FilingLetter[],
) {
  const rows = taskRows(sqlite, letters)
  const { states, deferrals, behind } = taskContext(sqlite, rows, today)
  const pageIds = letters && new Set(letters.map(({ id }) => id))
  const candidates = []
  for (const row of rows) {
    if (pageIds && !pageIds.has(row.documentId)) continue
    if (states.get(row.id) !== 'offen') continue
    const shown = behind.get(row.id) ?? row
    if (states.get(shown.id) !== 'offen' || behind.has(shown.id)) continue
    candidates.push({
      row,
      shown,
      listed: shown === row && isListed(row, today, deferrals.get(row.id)),
    })
  }
  // A listed task first, so a follow-up not yet due never hides one.
  candidates.sort(
    (first, second) =>
      Number(second.listed) - Number(first.listed) ||
      byDueDate(first.row, second.row),
  )
  const result = new Map<
    number,
    { id: number; documentId: number; deferredUntil: string | null }
  >()
  for (const { row, shown } of candidates) {
    const deferral = deferrals.get(shown.id)
    if (!result.has(row.documentId))
      result.set(row.documentId, {
        id: shown.id,
        documentId: shown.documentId,
        deferredUntil:
          deferral?.state === 'zurueckgestellt' ? deferral.returnsOn : null,
      })
  }
  return result
}
