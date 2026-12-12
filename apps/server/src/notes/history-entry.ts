import type { HistoryEntryKind, HistoryEvent } from '@postfuchs/shared'
import type { openDatabase } from '../database.js'
import { activeDocument } from '../documents/active.js'

type Sqlite = ReturnType<typeof openDatabase>['sqlite']

type NewEntry = {
  /** The letter the entry belongs to. */
  documentId: number
  kind: HistoryEntryKind
  /** The German sentence; searched and shown where no event applies. */
  text: string
  /** What happened, for a page in another language (#133). */
  event?: HistoryEvent
  contactName?: string | null
  contactPhone?: string | null
  /** When it happened; defaults to `now`. */
  occurredAt?: Date
  relatedNoteId?: number | null
  relatedTaskId?: number | null
  accountId: number
  now: Date
}

/**
 * Adds one entry to the history of a letter, e.g. the reason a payment was
 * put off (#88, with the payment's letter). Call it inside the transaction
 * of the change it records. Returns the new entry's ID, or "not-found" when
 * the letter is gone or in the trash.
 */
export function addHistoryEntry(
  sqlite: Sqlite,
  entry: NewEntry,
): number | 'not-found' {
  const letter = sqlite
    .prepare<[number], number>(
      `SELECT d.id FROM ${activeDocument} d WHERE d.id = ?`,
    )
    .pluck()
    .get(entry.documentId)
  if (letter === undefined) return 'not-found'
  return Number(
    sqlite
      .prepare(
        `INSERT INTO note (document_id, kind, text, contact_name,
           contact_phone, occurred_at, created_at, created_by_account_id,
           related_note_id, related_task_id, event, event_params)
         VALUES (@documentId, @kind, @text, @contactName,
           @contactPhone, @occurredAt, @createdAt, @accountId,
           @relatedNoteId, @relatedTaskId, @event, @eventParams)`,
      )
      .run({
        documentId: letter,
        kind: entry.kind,
        text: entry.text,
        contactName: entry.contactName ?? null,
        contactPhone: entry.contactPhone ?? null,
        occurredAt: (entry.occurredAt ?? entry.now).toISOString(),
        createdAt: entry.now.toISOString(),
        accountId: entry.accountId,
        relatedNoteId: entry.relatedNoteId ?? null,
        relatedTaskId: entry.relatedTaskId ?? null,
        event: entry.event?.event ?? null,
        eventParams:
          entry.event === undefined ? null : JSON.stringify(entry.event.params),
      }).lastInsertRowid,
  )
}
