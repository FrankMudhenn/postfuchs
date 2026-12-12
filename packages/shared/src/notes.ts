import { z } from 'zod'
import { historyEventSchema } from './history-events.js'

// Notes and follow-ups (#87). Every note belongs to one letter and moves with
// it into another case; the history of a case shows the notes of all its
// letters. Notes are never part of a letter's text: they never reach an AI
// provider and survive every re-analysis.

const idSchema = z.int().positive()
const idString = z
  .string()
  .regex(/^[1-9][0-9]{0,14}$/u)
  .transform(Number)
  .pipe(idSchema)
const calendarDate = z.iso.date()

/** Kinds of entries the user writes. */
export const noteKinds = ['notiz', 'telefonat', 'email', 'brief'] as const
export const noteKindSchema = z.enum(noteKinds)
export type NoteKind = z.infer<typeof noteKindSchema>

/**
 * Kinds of history entries: the user's notes, and what PostFuchs records
 * itself when a follow-up is done or moved ("wiedervorlage") or a task is
 * done, changed or deleted ("aufgabe", #104), or a payment is entered,
 * changed or removed by hand ("zahlung", #124), or a letter is released
 * despite its page count ("verarbeitung", #157). Recorded entries cannot be
 * edited or deleted directly.
 */
export const recordedHistoryEntryKinds = [
  'wiedervorlage',
  'aufgabe',
  'zahlung',
  'verarbeitung',
] as const
export const historyEntryKinds = [
  ...noteKinds,
  ...recordedHistoryEntryKinds,
] as const
const historyEntryKindSchema = z.enum(historyEntryKinds)
export type HistoryEntryKind = z.infer<typeof historyEntryKindSchema>

export function isRecordedHistoryEntryKind(
  kind: HistoryEntryKind,
): kind is (typeof recordedHistoryEntryKinds)[number] {
  return recordedHistoryEntryKinds.some((recordedKind) => recordedKind === kind)
}

export const noteKindLabels: Record<HistoryEntryKind, string> = {
  notiz: 'Notiz',
  telefonat: 'Telefonat',
  email: 'E-Mail',
  brief: 'Brief geschrieben',
  wiedervorlage: 'Wiedervorlage',
  aufgabe: 'Aufgabe',
  zahlung: 'Zahlung',
  verarbeitung: 'Verarbeitung',
}

/** Quick choices for a follow-up, in days from today. */
const followUpQuickDays = [1, 3, 7] as const

/**
 * When a follow-up is due: a number of days from today (the server counts
 * the calendar days, see calendar.ts), or a date picked by the user.
 */
export const followUpChoiceSchema = z.union([
  z.strictObject({
    inDays: z.union(followUpQuickDays.map((days) => z.literal(days))),
  }),
  z.strictObject({ on: calendarDate }),
])
export type FollowUpChoice = z.infer<typeof followUpChoiceSchema>

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((value) => (value === '' ? null : value))
    .nullable()
    .optional()
    .transform((value) => value ?? null)

export const maxNoteLength = 10_000
export const maxContactNameLength = 200
export const maxContactPhoneLength = 40
/**
 * Characters of a phone number, as an HTML `pattern` (compiled with the
 * "v" flag by browsers, so the punctuation is escaped).
 */
export const contactPhonePattern = '[0-9+\\(\\)\\/ .\\-]*'

const noteFields = {
  kind: noteKindSchema,
  text: z.string().trim().min(1).max(maxNoteLength),
  /** Who the user talked to (phone calls). */
  contactName: optionalText(maxContactNameLength),
  contactPhone: optionalText(maxContactPhoneLength).refine(
    (value) =>
      value === null || new RegExp(`^${contactPhonePattern}$`, 'v').test(value),
  ),
}

export const noteCreateSchema = z.strictObject({
  /** The letter the note belongs to. */
  documentId: idSchema,
  ...noteFields,
  /** When it happened (UTC); missing means now. Never in the future. */
  occurredAt: z.iso.datetime().nullable().optional(),
  followUp: followUpChoiceSchema.nullable().optional(),
})
export type NoteCreate = z.input<typeof noteCreateSchema>

export const noteUpdateSchema = z.strictObject({
  ...noteFields,
  occurredAt: z.iso.datetime(),
  seen: z
    .strictObject({
      kind: noteKindSchema,
      text: z.string(),
      contactName: z.string().nullable(),
      contactPhone: z.string().nullable(),
      occurredAt: z.string(),
    })
    .optional(),
})
export type NoteUpdate = z.input<typeof noteUpdateSchema>

export const noteIdParamsSchema = z.strictObject({ id: idString })

const followUpSeenSchema = z.strictObject({
  /** Calendar day (YYYY-MM-DD) the note comes up again. */
  on: calendarDate,
  /** Identifies which scheduling of the follow-up is shown. */
  version: z.string(),
})

export const followUpCompleteSchema = z.strictObject({
  seen: followUpSeenSchema.optional(),
})
export type FollowUpComplete = z.input<typeof followUpCompleteSchema>

const followUpSchema = z.strictObject({
  ...followUpSeenSchema.shape,
  /** Due today or earlier and not done: listed under "Zu erledigen". */
  due: z.boolean(),
  /** Due before today and not done. */
  overdue: z.boolean(),
  doneAt: z.string().nullable(),
  doneBy: z.string().nullable(),
  /** Marked as not needed (#104) rather than done. */
  notNeeded: z.boolean(),
})
export type FollowUp = z.infer<typeof followUpSchema>

/** A letter as the history names it, e.g. "Mahnung vom 03.11.2026". */
const historyLetterSchema = z.strictObject({
  id: idSchema,
  docType: z.string().nullable(),
  letterDate: z.string().nullable(),
  /** When it arrived (UTC); stands in for a missing letter date. */
  receivedAt: z.string(),
  /** Tells letters of the same kind and date apart. */
  fileName: z.string(),
  /**
   * The phone number of the letter's sender (or its case's) from the sender
   * directory (#19), suggested for a call; null when unknown or unusable.
   */
  phone: z.string().nullable(),
})
export type HistoryLetter = z.infer<typeof historyLetterSchema>

const historyEntrySchema = z.strictObject({
  id: idSchema,
  /** The letter the entry belongs to. */
  letter: historyLetterSchema,
  kind: historyEntryKindSchema,
  text: z.string(),
  contactName: z.string().nullable(),
  contactPhone: z.string().nullable(),
  /** When it happened (UTC, ISO). */
  occurredAt: z.string(),
  createdBy: z.string().nullable(),
  /** Set once the entry was edited. */
  updatedAt: z.string().nullable(),
  updatedBy: z.string().nullable(),
  followUp: followUpSchema.nullable(),
  /** For recorded entries: the note whose follow-up this is about. */
  relatedNoteId: idSchema.nullable(),
  /** For recorded entries about a task (#104): the task. */
  relatedTaskId: idSchema.nullable(),
  /**
   * For entries PostFuchs wrote itself (#133): what happened, so the page can
   * write it in its language. Null for older entries, entries the user has
   * since edited, and values this version cannot read; then `text` stands.
   */
  // Missing (older server), unknown or unreadable (newer server): null, so
  // the rest of the history still shows.
  event: historyEventSchema.nullable().catch(null),
})
export type HistoryEntry = z.infer<typeof historyEntrySchema>

export const historyResponseSchema = z.strictObject({
  /** Newest first: the entries of all letters of the case (or the letter). */
  entries: z.array(historyEntrySchema),
  /** Letters a new entry can belong to, newest first. */
  letters: z.array(historyLetterSchema),
  /** The letter chosen for a new entry: this letter, the payment's, or the newest. */
  defaultDocumentId: idSchema.nullable(),
})
export type HistoryResponse = z.infer<typeof historyResponseSchema>

/** One line of the open to-do list: a payment or a task (#104). */
export const agendaEntrySchema = z.strictObject({
  type: z.enum(['payment', 'task']),
  id: idSchema,
})
export type AgendaEntry = z.infer<typeof agendaEntrySchema>
