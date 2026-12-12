import { z } from 'zod'
import { letterDateStateSchema } from './letter-date.js'
import { noteKindSchema } from './notes.js'
import { deferFields, deferralStateSchema, reasonGiven } from './deferral.js'
import { maxPaymentBatch } from './limits.js'

// Tasks (#104): what a letter asks of the household apart from paying, such
// as an appointment, a deadline to object, a form to send or a decision.
// A task is either detected by the analysis ("von PostFuchs erkannt") or
// made by the user; the follow-ups of #87 are tasks of the kind
// "wiedervorlage" that belong to a note. Every task belongs to one letter
// and moves with it into another case, like a note.

const idSchema = z.int().positive()
const idString = z
  .string()
  .regex(/^[1-9][0-9]{0,14}$/u)
  .transform(Number)
  .pipe(idSchema)
const calendarDate = z.iso.date()

/** Kinds the analysis detects. */
const detectedTaskKinds = [
  'termin',
  'frist',
  'einreichen',
  'entscheiden',
  'sonstiges',
] as const
export const detectedTaskKindSchema = z.enum(detectedTaskKinds)

/**
 * All kinds. A "wiedervorlage" comes up under "Zu erledigen" only from its
 * day on; every other open task is listed at once.
 */
export const taskKinds = [...detectedTaskKinds, 'wiedervorlage'] as const
export const taskKindSchema = z.enum(taskKinds)
export type TaskKind = z.infer<typeof taskKindSchema>

export const taskKindLabels: Record<TaskKind, string> = {
  termin: 'Termin',
  frist: 'Frist',
  einreichen: 'Einreichen',
  entscheiden: 'Entscheiden',
  sonstiges: 'Sonstiges',
  wiedervorlage: 'Wiedervorlage',
}

export const taskSources = ['ki', 'nutzer'] as const
const taskSourceSchema = z.enum(taskSources)

/** What the user sets: open, done, or not needed. */
export const taskStatuses = ['offen', 'erledigt', 'nicht_noetig'] as const
const taskStatusSchema = z.enum(taskStatuses)
export type TaskStatus = z.infer<typeof taskStatusSchema>

/**
 * How a task stands. "altbestand": detected in an old letter scanned later
 * (#15); it is not open until the user opens it.
 */
const taskStates = [...taskStatuses, 'altbestand'] as const
const taskStateSchema = z.enum(taskStates)
export type TaskState = z.infer<typeof taskStateSchema>

export const taskStateLabels: Record<TaskState, string> = {
  offen: 'Offen',
  erledigt: 'Erledigt',
  nicht_noetig: 'Nicht nötig',
  altbestand: 'Altbestand',
}

export const maxTaskTitleLength = 300
export const maxTaskPlaceLength = 300
/** A time of day as HH:MM (24 hours). */
const taskTimePattern = '^([01][0-9]|2[0-3]):[0-5][0-9]$'

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((value) => (value === '' ? null : value))
    .nullable()
    .optional()
    .transform((value) => value ?? null)

const taskFields = {
  kind: taskKindSchema,
  title: z.string().trim().min(1).max(maxTaskTitleLength),
  /** The day it is due or takes place; missing for a task without a date. */
  dueOn: calendarDate
    .nullable()
    .optional()
    .transform((v) => v ?? null),
  dueTime: z
    .string()
    .regex(new RegExp(taskTimePattern, 'u'))
    .nullable()
    .optional()
    .transform((v) => v ?? null),
  place: optionalText(maxTaskPlaceLength),
}

export const taskCreateSchema = z
  .strictObject({
    /** The letter the task belongs to. */
    documentId: idSchema,
    ...taskFields,
  })
  .refine((task) => task.kind !== 'wiedervorlage' || task.dueOn !== null, {
    path: ['dueOn'],
  })
export type TaskCreate = z.input<typeof taskCreateSchema>

export const taskUpdateSchema = z
  .strictObject({
    ...taskFields,
    seen: z
      .strictObject({
        kind: taskKindSchema,
        title: z.string(),
        dueOn: calendarDate.nullable(),
        dueTime: z.string().nullable(),
        place: z.string().nullable(),
      })
      .optional(),
  })
  .refine((task) => task.kind !== 'wiedervorlage' || task.dueOn !== null, {
    path: ['dueOn'],
  })
export type TaskUpdate = z.input<typeof taskUpdateSchema>

export const taskStatusUpdateSchema = z.strictObject({
  status: taskStatusSchema,
  seen: z.strictObject({ version: z.string() }).optional(),
})
export type TaskStatusUpdate = z.infer<typeof taskStatusUpdateSchema>

const taskIds = z
  .array(idSchema)
  .min(1)
  .max(maxPaymentBatch)
  .refine((ids) => new Set(ids).size === ids.length)

/**
 * Puts open tasks off until a day (#116), all of them or none; the same
 * rules as for payments (#88). A follow-up ("wiedervorlage") has its own
 * "Verschieben" and cannot be put off.
 */
export const taskDeferSchema = z
  .strictObject({ ids: taskIds, ...deferFields })
  .refine(reasonGiven, { path: ['reason'] })
export type TaskDefer = z.input<typeof taskDeferSchema>

/**
 * Ends putting tasks off ("Zurückstellen aufheben", or "Rückgängig" right
 * after putting them off): only tasks still put off by the action the user
 * sees (`deferredAt`) change.
 */
export const taskUndeferSchema = z.strictObject({
  ids: taskIds,
  deferredAt: z.string().min(1).max(40),
  undo: z.boolean(),
})
export type TaskUndefer = z.input<typeof taskUndeferSchema>

export const taskIdParamsSchema = z.strictObject({ id: idString })

/** Another letter's task this one is about (#104, "Mehrere Briefe, eine Sache"). */
const relatedTaskSchema = z.strictObject({
  taskId: idSchema,
  documentId: idSchema,
  letterDate: z.string().nullable(),
  receivedAt: z.string(),
})
export type RelatedTask = z.infer<typeof relatedTaskSchema>

/**
 * A task put off (#116). Not a status: the task stays open. Only the state
 * "zurueckgestellt" keeps it out of the main list; the other states say why
 * it came back (see `deferralStateSchema`).
 */
const taskDeferralSchema = z.strictObject({
  taskId: idSchema,
  /** The day the user chose. */
  until: calendarDate,
  /** The user stated the deadline is settled: it holds past the due date. */
  deadlineCleared: z.boolean(),
  /** The day it comes back, deadline included. */
  returnsOn: calendarDate,
  /** When it was put off (as stored; also identifies the action for undo). */
  deferredAt: z.string(),
  deferredBy: z.string().nullable(),
  state: deferralStateSchema,
  /** The letter that ended it (state "neuer-brief") and when it came. */
  newLetter: z
    .strictObject({ documentId: idSchema, arrivedAt: z.string() })
    .nullable(),
})
export type TaskDeferral = z.infer<typeof taskDeferralSchema>

export const taskItemSchema = z.strictObject({
  id: idSchema,
  /** The version the user sees before changing the status. */
  version: z.string(),
  source: taskSourceSchema,
  kind: taskKindSchema,
  /** For a follow-up of a note: the note's text. */
  title: z.string(),
  dueOn: calendarDate.nullable(),
  dueTime: z.string().nullable(),
  place: z.string().nullable(),
  /** The analysis read the date uncertainly (e.g. computed from a period). */
  dueUncertain: z.boolean(),
  state: taskStateSchema,
  /** Open, with a date before today. */
  overdue: z.boolean(),
  /** Listed under "Zu erledigen" now (not while put off). */
  listed: z.boolean(),
  /** Put off by the user (#116), or why it came back; open tasks only. */
  deferral: taskDeferralSchema.nullable(),
  doneAt: z.string().nullable(),
  doneBy: z.string().nullable(),
  /** The note of a follow-up (#87). */
  note: z
    .strictObject({
      id: idSchema,
      kind: noteKindSchema,
      contactName: z.string().nullable(),
    })
    .nullable(),
  /** The user changed the task; a new analysis leaves it as it is. */
  changedByUser: z.boolean(),
  /**
   * The same task (same kind and date) from other letters of the case that
   * stand back behind this one; it is shown once.
   */
  alsoIn: z.array(relatedTaskSchema),
  /**
   * A task of an older letter with the same kind and date was done before
   * this letter came: the sender reminds again.
   */
  doneBefore: z
    .strictObject({
      task: relatedTaskSchema,
      /** The day it was done (an old letter's task: its letter date). */
      doneOn: calendarDate,
    })
    .nullable(),
  /**
   * This detected task stands back behind the same task of another letter
   * of the case (open, or done before this letter came) and is not listed.
   */
  standsBehind: relatedTaskSchema.nullable(),
  /** Tasks with the same date from the same sender in another case: maybe the same. */
  maybeSame: z.array(relatedTaskSchema),
  /** The letter the task belongs to, and its case. */
  documentId: idSchema,
  /** The letter came in through "privat" (#151: a hint at the calendar). */
  letterPrivate: z.boolean(),
  caseId: idSchema.nullable(),
  caseTitle: z.string().nullable(),
  letterDate: z.string().nullable(),
  letterDateState: letterDateStateSchema,
  receivedAt: z.string(),
  occasion: z.string().nullable(),
  sender: z.strictObject({ id: idSchema, name: z.string() }).nullable(),
})
export type TaskItem = z.infer<typeof taskItemSchema>
