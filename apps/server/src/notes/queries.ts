// History (#87): notes, phone calls, e-mails and letters written, with an
// optional follow-up day. A follow-up is a task of the kind "wiedervorlage"
// (#104, table task with note_id); the functions here keep their meaning. Every entry belongs to exactly one letter ("there I
// see whom to call"); the history of a case is the entries of all its
// letters. An entry moves with its letter into another case, so no trigger
// and no special case for merging cases is needed.
//
// Notes are the household's own words, never part of a letter's text:
// nothing here is read by the analysis, and nothing here is ever logged.
// Letters in the trash (#81) hide their entries everywhere; restoring brings
// them back, deleting a letter for good deletes them.
import {
  historyEventSchema,
  type HistoryEvent,
  contactPhonePattern,
  isRecordedHistoryEntryKind as isRecorded,
  maxContactPhoneLength,
  recordedHistoryEntryKinds,
  type FollowUp,
  type FollowUpChoice,
  type FollowUpComplete,
  type HistoryEntry,
  type HistoryEntryKind,
  type HistoryLetter,
  type HistoryResponse,
  type NoteKind,
  type NoteUpdate,
} from '@postfuchs/shared'
import { accountLabelSql } from '../auth/accounts.js'
import { addDays, effectiveLetterDateSql, localToday } from '../calendar.js'
import type { openDatabase } from '../database.js'
import { withoutDeferralNotes } from '../deferral.js'
import {
  activeDocument,
  shownCase,
  visiblePayment,
} from '../documents/active.js'
import {
  insertUserTask,
  recordTask,
  setTaskStatus,
  shownDay,
} from '../tasks/queries.js'
import { taskVersionSql } from '../tasks/version.js'
import { addHistoryEntry } from './history-entry.js'

export { addHistoryEntry } from './history-entry.js'

type Database = ReturnType<typeof openDatabase>
type Sqlite = Database['sqlite']

/**
 * A moment entered by hand may lie a little ahead: the clocks of a phone and
 * the server rarely agree to the second. Within this margin the moment is
 * taken as now, so no entry is ever stored in the future.
 */
const futureTolerance = 10 * 60 * 1000

/** How far ahead a follow-up may lie. */
const maxFollowUpDays = 10 * 366

/** What PostFuchs records itself; never edited, never searched. */
const recordedKinds = `(${recordedHistoryEntryKinds.map((kind) => `'${kind}'`).join(', ')})`

/**
 * The phone number of a letter's sender (alias `x`), or of its case's
 * sender, from the sender directory (#19).
 */
const letterPhoneSql = `(SELECT s.phone FROM sender s WHERE s.id = coalesce(x.sender_id,
  (SELECT c.sender_id FROM "case" c WHERE c.id = x.case_id)))`

/**
 * A number to suggest for a call: one the history would accept (no other
 * characters, not too long), otherwise none.
 */
function usablePhone(phone: string | null) {
  const trimmed = phone?.trim()
  if (!trimmed || trimmed.length > maxContactPhoneLength) return null
  return new RegExp(`^${contactPhonePattern}$`, 'v').test(trimmed)
    ? trimmed
    : null
}

type LetterRow = Omit<HistoryLetter, 'phone'> & { phone: string | null }

function toLetter(row: LetterRow): HistoryLetter {
  return { ...row, phone: usablePhone(row.phone) }
}

/** Newest letter first, as everywhere in the filing. */
const newestFirst = `${effectiveLetterDateSql('x.')} DESC, x.id DESC`

/**
 * Letters (alias `d`) one search word (an FTS5 query in the named parameter)
 * matches: in the letter's own text, or in one of its notes. A note leads
 * only to its own letter, so the filters of the filing (e.g. "Quelle")
 * decide about it as about the letter. What PostFuchs recorded itself
 * (e.g. "Wiedervorlage … erledigt", "Zahlung geändert …") is not searched.
 */
export function letterMatchesWordSql(word: string) {
  // Not correlated with `d`: SQLite runs each full-text search once per
  // word, not once per letter (a frequent prefix would otherwise block the
  // server for seconds).
  return `d.id IN (SELECT rowid FROM document_fts WHERE document_fts MATCH ${word}
    UNION SELECT n.document_id FROM note n
      WHERE n.kind NOT IN ${recordedKinds}
        AND n.id IN (SELECT rowid FROM note_fts WHERE note_fts MATCH ${word}))`
}

type FollowUpProblem = 'follow-up-past' | 'follow-up-far'

/**
 * The day a follow-up choice means, counted from today. The one place where
 * follow-up days are counted, through calendar.ts (#84 sets the time zone
 * there).
 */
function followUpDay(
  choice: FollowUpChoice,
  now: Date,
): string | FollowUpProblem {
  const today = localToday(now)
  const day = 'inDays' in choice ? addDays(today, choice.inDays) : choice.on
  if (day < today) return 'follow-up-past'
  if (day > addDays(today, maxFollowUpDays)) return 'follow-up-far'
  return day
}

function isFuture(at: Date, now: Date) {
  return at.getTime() > now.getTime() + futureTolerance
}

/** A moment a little ahead (clocks differ) counts as now. */
function notAfter(at: Date, now: Date) {
  return at.getTime() > now.getTime() ? now : at
}

export type NoteInput = {
  kind: NoteKind
  text: string
  contactName: string | null
  contactPhone: string | null
}

export type NoteProblem = 'not-found' | 'future' | FollowUpProblem

export function createNote(
  database: Database,
  input: NoteInput & {
    documentId: number
    occurredAt?: string | null
    followUp?: FollowUpChoice | null
  },
  accountId: number,
  now: Date,
): { id: number } | NoteProblem {
  const entered = input.occurredAt ? new Date(input.occurredAt) : now
  if (isFuture(entered, now)) return 'future'
  const occurredAt = notAfter(entered, now)
  const followUpOn = input.followUp ? followUpDay(input.followUp, now) : null
  if (followUpOn === 'follow-up-past' || followUpOn === 'follow-up-far')
    return followUpOn
  const { sqlite } = database
  return sqlite.transaction(() => {
    const id = addHistoryEntry(sqlite, {
      documentId: input.documentId,
      kind: input.kind,
      text: input.text,
      contactName: input.contactName,
      contactPhone: input.contactPhone,
      occurredAt,
      accountId,
      now,
    })
    if (id === 'not-found') return id
    if (followUpOn !== null)
      insertUserTask(
        sqlite,
        {
          documentId: input.documentId,
          kind: 'wiedervorlage',
          title: '',
          dueOn: followUpOn,
          dueTime: null,
          place: null,
          noteId: id,
        },
        accountId,
        now,
      )
    return { id }
  })()
}

type NoteRow = {
  id: number
  documentId: number
  kind: HistoryEntryKind
  text: string
  contactName: string | null
  contactPhone: string | null
  occurredAt: string
  /** The note's follow-up (#104: a task), if it has one. */
  taskId: number | null
  followUpOn: string | null
  followUpOpen: number | null
  followUpVersion: string | null
}

/** A note whose letter is not in the trash; hidden ones count as missing. */
function noteRow(sqlite: Sqlite, id: number) {
  return sqlite
    .prepare<[number], NoteRow>(
      `SELECT n.id, n.document_id AS documentId, n.kind, n.text,
         n.contact_name AS contactName, n.contact_phone AS contactPhone,
         n.occurred_at AS occurredAt, t.id AS taskId, t.due_on AS followUpOn,
         t.status = 'offen' AS followUpOpen,
         ${taskVersionSql} AS followUpVersion
       FROM note n JOIN ${activeDocument} d ON d.id = n.document_id
       LEFT JOIN task t ON t.id = (SELECT max(id) FROM task
         WHERE note_id = n.id AND deleted_at IS NULL)
       WHERE n.id = ?`,
    )
    .get(id)
}

/** Entries PostFuchs recorded itself can be neither edited nor deleted. */
export type ChangeProblem = 'not-found' | 'recorded'

export function updateNote(
  database: Database,
  id: number,
  input: NoteInput & Pick<NoteUpdate, 'occurredAt' | 'seen'>,
  accountId: number,
  now: Date,
): 'ok' | ChangeProblem | 'future' | 'note-changed' {
  const entered = new Date(input.occurredAt)
  const { sqlite } = database
  return sqlite.transaction(() => {
    const row = noteRow(sqlite, id)
    if (!row) return 'not-found'
    if (isRecorded(row.kind)) return 'recorded'
    const { seen } = input
    if (
      seen &&
      (row.kind !== seen.kind ||
        row.text !== seen.text ||
        row.contactName !== seen.contactName ||
        row.contactPhone !== seen.contactPhone ||
        row.occurredAt !== seen.occurredAt)
    )
      return 'note-changed'
    if (isFuture(entered, now)) return 'future'
    const occurredAt = notAfter(entered, now)
    sqlite
      .prepare(
        `UPDATE note SET kind = @kind, text = @text,
           contact_name = @contactName, contact_phone = @contactPhone,
           occurred_at = @occurredAt, updated_at = @updatedAt,
           updated_by_account_id = @accountId,
           -- An edited text no longer says what the event says (#133).
           event = CASE WHEN text = @text THEN event END,
           event_params = CASE WHEN text = @text THEN event_params END
         WHERE id = @id`,
      )
      .run({
        id,
        kind: input.kind,
        text: input.text,
        contactName: input.contactName,
        contactPhone: input.contactPhone,
        occurredAt: occurredAt.toISOString(),
        updatedAt: now.toISOString(),
        accountId,
      })
    compactNoteIndex(sqlite)
    return 'ok'
  })()
}

/**
 * Merges the parts of the history's full-text index, so the words of a
 * deleted or changed note no longer sit in it as an old version (with
 * secure_delete, see database.ts, the freed pages are overwritten once the
 * write-ahead log is written back). The index of notes is small, so this
 * runs after every such change.
 */
export function compactNoteIndex(sqlite: Sqlite) {
  sqlite.prepare(`INSERT INTO note_fts(note_fts) VALUES ('optimize')`).run()
}

function clearDeferralNotes(sqlite: Sqlite, ids: number[]) {
  if (ids.length === 0) return
  const noteIds = new Set(ids)
  const idsJson = JSON.stringify(ids)
  const batchSize = 100
  for (const table of ['payment', 'task'] as const) {
    sqlite
      .prepare(
        `UPDATE ${table} SET deferred_note_id = NULL
         WHERE deferred_note_id IN (SELECT value FROM json_each(?))`,
      )
      .run(idsJson)
    const select = sqlite
      .prepare<[number | bigint, number], { id: bigint; previous: string }>(
        `SELECT id, deferred_previous AS previous FROM ${table}
         WHERE id > ? AND deferred_previous IS NOT NULL ORDER BY id LIMIT ?`,
      )
      .safeIntegers()
    const update = sqlite.prepare(
      `UPDATE ${table} SET deferred_previous = ? WHERE id = ?`,
    )
    let after: number | bigint = -Infinity
    for (;;) {
      // Finish reading each batch before updating the same table.
      const batch = select.all(after, batchSize)
      for (const { id, previous } of batch) {
        const cleared = withoutDeferralNotes(previous, noteIds)
        if (cleared !== previous) update.run(cleared, id)
        after = id
      }
      if (batch.length < batchSize) break
    }
  }
}

/**
 * Deletes a note with its follow-up and what PostFuchs recorded about it.
 * The full-text entries go with the rows (trigger note_fts_delete).
 */
export function deleteNote(
  database: Database,
  id: number,
): 'ok' | ChangeProblem {
  const { sqlite } = database
  return sqlite.transaction(() => {
    const row = noteRow(sqlite, id)
    if (!row) return 'not-found'
    if (isRecorded(row.kind)) return 'recorded'
    clearDeferralNotes(sqlite, [id])
    sqlite.prepare('DELETE FROM note WHERE related_note_id = ?').run(id)
    sqlite.prepare('DELETE FROM task WHERE note_id = ?').run(id)
    sqlite.prepare('DELETE FROM note WHERE id = ?').run(id)
    compactNoteIndex(sqlite)
    return 'ok'
  })()
}

/**
 * Sets the follow-up of a note, or moves it. Moving an open follow-up is
 * recorded in the history; setting one again after it was done starts it
 * anew (the earlier "done" stays in the history).
 */
export function setFollowUp(
  database: Database,
  id: number,
  choice: FollowUpChoice,
  accountId: number,
  now: Date,
): 'ok' | ChangeProblem | FollowUpProblem {
  const day = followUpDay(choice, now)
  if (day === 'follow-up-past' || day === 'follow-up-far') return day
  const { sqlite } = database
  return sqlite.transaction(() => {
    const row = noteRow(sqlite, id)
    if (!row) return 'not-found'
    if (isRecorded(row.kind)) return 'recorded'
    const open = row.taskId !== null && row.followUpOpen === 1
    if (open && row.followUpOn === day) return 'ok'
    if (row.taskId === null) {
      insertUserTask(
        sqlite,
        {
          documentId: row.documentId,
          kind: 'wiedervorlage',
          title: '',
          dueOn: day,
          dueTime: null,
          place: null,
          noteId: id,
        },
        accountId,
        now,
      )
      return 'ok'
    }
    sqlite
      .prepare(
        `UPDATE task SET due_on = @day, status = 'offen', done_at = NULL,
           done_by_account_id = NULL, user_changed_at = @now,
           user_changed_by_account_id = @accountId
         WHERE id = @taskId`,
      )
      .run({
        day,
        now: now.toISOString(),
        accountId,
        taskId: row.taskId,
      })
    if (open)
      recordTask(
        sqlite,
        { id: row.taskId, documentId: row.documentId, noteId: id },
        `Wiedervorlage vom ${shownDay(row.followUpOn!)} auf den ${shownDay(day)} verschoben.`,
        {
          event: 'follow-up-moved',
          params: { from: row.followUpOn!, to: day },
        },
        accountId,
        now,
      )
    return 'ok'
  })()
}

/**
 * Marks an open follow-up as done and records that in the history. A
 * follow-up done meanwhile (another tab, a double click) is a conflict.
 */
export function completeFollowUp(
  database: Database,
  id: number,
  accountId: number,
  now: Date,
  seen: FollowUpComplete['seen'],
): 'ok' | ChangeProblem | 'conflict' | 'follow-up-changed' {
  const { sqlite } = database
  return sqlite.transaction(() => {
    const row = noteRow(sqlite, id)
    if (!row) return 'not-found'
    if (isRecorded(row.kind)) return 'recorded'
    if (
      seen &&
      (row.followUpOn !== seen.on || row.followUpVersion !== seen.version)
    )
      return 'follow-up-changed'
    if (row.taskId === null || row.followUpOpen !== 1) return 'conflict'
    const result = setTaskStatus(
      database,
      row.taskId,
      { status: 'erledigt' },
      accountId,
      now,
    )
    return result === 'task-changed' ? 'follow-up-changed' : result
  })()
}

/**
 * Deleting a letter for good (#81): its notes go with it. Call before the
 * letter's row is removed.
 */
export function deleteLetterHistory(sqlite: Sqlite, documentId: number) {
  clearDeferralNotes(
    sqlite,
    sqlite
      .prepare<[number], number>('SELECT id FROM note WHERE document_id = ?')
      .pluck()
      .all(documentId),
  )
  sqlite
    .prepare(
      'UPDATE task SET note_id = NULL WHERE note_id IN (SELECT id FROM note WHERE document_id = ?)',
    )
    .run(documentId)
  sqlite.prepare('DELETE FROM note WHERE document_id = ?').run(documentId)
}

/** Whose history to show: a letter's, a case's, or a payment's. */
export type HistoryScope =
  { documentId: number } | { caseId: number } | { paymentId: number }

type EntryRow = {
  id: number
  documentId: number
  docType: string | null
  letterDate: string | null
  receivedAt: string
  fileName: string
  phone: string | null
  kind: HistoryEntryKind
  text: string
  contactName: string | null
  contactPhone: string | null
  occurredAt: string
  createdBy: string | null
  updatedAt: string | null
  updatedBy: string | null
  followUpOn: string | null
  followUpVersion: string | null
  followUpStatus: string | null
  followUpDoneAt: string | null
  followUpDoneBy: string | null
  relatedNoteId: number | null
  relatedTaskId: number | null
  event: string | null
  eventParams: string | null
}

/** The stored event, or null if this version cannot read it (#133). */
function storedEvent(row: EntryRow): HistoryEvent | null {
  if (row.event === null || row.eventParams === null) return null
  let params: unknown
  try {
    params = JSON.parse(row.eventParams)
  } catch {
    return null
  }
  const parsed = historyEventSchema.safeParse({ event: row.event, params })
  return parsed.success ? parsed.data : null
}

function followUpOf(row: EntryRow, today: string): FollowUp | null {
  if (row.followUpOn === null || row.followUpVersion === null) return null
  const open = row.followUpStatus === 'offen'
  return {
    on: row.followUpOn,
    version: row.followUpVersion,
    due: open && row.followUpOn <= today,
    overdue: open && row.followUpOn < today,
    doneAt: row.followUpDoneAt,
    doneBy: row.followUpDoneBy,
    notNeeded: row.followUpStatus === 'nicht_noetig',
  }
}

/**
 * The letters (not in the trash) whose entries a history shows, newest
 * first, and the letter preset for a new entry; undefined when the letter,
 * case or payment is not shown.
 *  - A letter: the letters of its case, or itself without a case.
 *  - A case: its letters (none left: still shown, e.g. made by hand).
 *  - A payment: the letters of its case and its own letter (it may have
 *    left that case); without any, e.g. a paid one whose letter is gone,
 *    there is nothing to show or to write to.
 */
function historyLetters(
  sqlite: Sqlite,
  scope: HistoryScope,
): { letters: HistoryLetter[]; preset: number | null } | undefined {
  const select = (where: string, ...params: number[]) =>
    sqlite
      .prepare<number[], LetterRow>(
        `SELECT x.id, x.doc_type AS docType, x.letter_date AS letterDate,
           x.received_at AS receivedAt, x.original_file_name AS fileName,
           ${letterPhoneSql} AS phone
         FROM ${activeDocument} x WHERE ${where} ORDER BY ${newestFirst}`,
      )
      .all(...params)
      .map(toLetter)
  if ('documentId' in scope) {
    const letter = sqlite
      .prepare<[number], { caseId: number | null }>(
        `SELECT d.case_id AS caseId FROM ${activeDocument} d WHERE d.id = ?`,
      )
      .get(scope.documentId)
    if (!letter) return undefined
    const letters =
      letter.caseId === null
        ? select('x.id = ?', scope.documentId)
        : select('x.case_id = ?', letter.caseId)
    return { letters, preset: scope.documentId }
  }
  if ('caseId' in scope) {
    const shown = sqlite
      .prepare<[number], number>(
        `SELECT 1 FROM "case" c WHERE c.id = ? AND ${shownCase('c')}`,
      )
      .pluck()
      .get(scope.caseId)
    if (shown === undefined) return undefined
    const letters = select('x.case_id = ?', scope.caseId)
    return { letters, preset: letters[0]?.id ?? null }
  }
  const payment = sqlite
    .prepare<[number], { caseId: number; documentId: number | null }>(
      `SELECT p.case_id AS caseId, p.document_id AS documentId
       FROM ${visiblePayment} p WHERE p.id = ?`,
    )
    .get(scope.paymentId)
  if (!payment) return undefined
  const letters = select(
    'x.case_id = ? OR x.id = ?',
    payment.caseId,
    payment.documentId ?? 0,
  )
  const own = letters.find(({ id }) => id === payment.documentId)
  return { letters, preset: own?.id ?? letters[0]?.id ?? null }
}

/**
 * The entries of a history, newest first, each with its letter; undefined
 * when the letter, case or payment is not shown.
 */
export function getHistory(
  sqlite: Sqlite,
  scope: HistoryScope,
  today: string,
): HistoryResponse | undefined {
  const found = historyLetters(sqlite, scope)
  if (!found) return undefined
  const ids = found.letters.map(({ id }) => id)
  const rows =
    ids.length === 0
      ? []
      : sqlite
          .prepare<number[], EntryRow>(
            `SELECT n.id, n.document_id AS documentId, x.doc_type AS docType,
               x.letter_date AS letterDate, x.received_at AS receivedAt,
               x.original_file_name AS fileName, ${letterPhoneSql} AS phone,
               n.kind, n.text, n.contact_name AS contactName,
               n.contact_phone AS contactPhone, n.occurred_at AS occurredAt,
               ${accountLabelSql('c')} AS createdBy, n.updated_at AS updatedAt,
               ${accountLabelSql('u')} AS updatedBy, t.due_on AS followUpOn,
               ${taskVersionSql} AS followUpVersion,
               t.status AS followUpStatus, t.done_at AS followUpDoneAt,
               ${accountLabelSql('f')} AS followUpDoneBy,
               n.related_note_id AS relatedNoteId,
               n.related_task_id AS relatedTaskId, n.event,
               n.event_params AS eventParams
             FROM note n
             JOIN ${activeDocument} x ON x.id = n.document_id
             LEFT JOIN task t ON t.id = (SELECT max(id) FROM task
               WHERE note_id = n.id AND deleted_at IS NULL)
             LEFT JOIN user_account c ON c.id = n.created_by_account_id
             LEFT JOIN user_account u ON u.id = n.updated_by_account_id
             LEFT JOIN user_account f ON f.id = t.done_by_account_id
             WHERE n.document_id IN (${ids.map(() => '?').join(',')})
             ORDER BY n.occurred_at DESC, n.id DESC`,
          )
          .all(...ids)
  const entries: HistoryEntry[] = rows.map((row) => ({
    id: row.id,
    letter: toLetter({
      id: row.documentId,
      docType: row.docType,
      letterDate: row.letterDate,
      receivedAt: row.receivedAt,
      fileName: row.fileName,
      phone: row.phone,
    }),
    kind: row.kind,
    text: row.text,
    contactName: row.contactName,
    contactPhone: row.contactPhone,
    occurredAt: row.occurredAt,
    createdBy: row.createdBy,
    updatedAt: row.updatedAt,
    updatedBy: row.updatedBy,
    followUp: followUpOf(row, today),
    relatedNoteId: row.relatedNoteId,
    relatedTaskId: row.relatedTaskId,
    event: storedEvent(row),
  }))
  return {
    entries,
    letters: found.letters,
    defaultDocumentId: found.preset,
  }
}
