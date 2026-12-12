import { z } from 'zod'

// Putting something off ("zurückstellen", #88, #116): what payments and
// tasks have in common. The rules themselves (until when, the deadline, a
// newer letter) are applied by the server (apps/server/src/deferral.ts).

const idSchema = z.int().positive()
const calendarDate = z.iso.date()

/**
 * Where something put off stands today. Only "zurueckgestellt" keeps it out
 * of the main list; the others say why it came back:
 * - "neuer-brief": a newer letter of its case ended it;
 * - "frist": back before the chosen day, three days before the due date;
 * - "abgelaufen": the chosen day has come.
 */
const deferralStates = [
  'zurueckgestellt',
  'neuer-brief',
  'frist',
  'abgelaufen',
] as const
export const deferralStateSchema = z.enum(deferralStates)
export type DeferralState = z.infer<typeof deferralStateSchema>

/** Longest something can be put off, in days from today. */
export const maxDeferralDays = 3 * 366
export const maxDeferralReasonLength = 2000

/** What the user states when putting something off (the ids differ). */
export const deferFields = {
  /** The day it comes back; after today. */
  until: calendarDate,
  deadlineCleared: z.boolean(),
  reason: z
    .string()
    .trim()
    .max(maxDeferralReasonLength)
    .transform((value) => (value === '' ? null : value))
    .nullable(),
  /**
   * "Zurückstellen ändern": the deferral the user saw (`deferredAt`), or
   * null for none. When it changed meanwhile, nothing changes (409).
   */
  expectedDeferredAt: z.string().max(40).nullable().optional(),
}

/** With the deadline settled, a reason is a must. */
export function reasonGiven(body: {
  deadlineCleared: boolean
  reason: string | null
}) {
  return !body.deadlineCleared || body.reason !== null
}

export const deferResponseSchema = z.strictObject({
  ids: z.array(idSchema),
  /** Identifies the action for "Rückgängig". */
  deferredAt: z.string(),
  /** Those that come back before the chosen day because of their deadline. */
  backBeforeDeadline: z.array(idSchema),
})
export type DeferResponse = z.infer<typeof deferResponseSchema>

/** The days the dialog offers, counted by the server (calendar days). */
export const deferChoicesSchema = z.strictObject({
  today: calendarDate,
  /** Earliest day to choose. */
  tomorrow: calendarDate,
  inAWeek: calendarDate,
  inAMonth: calendarDate,
  /** Latest day to choose. */
  latest: calendarDate,
  /** Days before the due date something put off comes back. */
  daysBeforeDeadline: z.int().positive(),
})
export type DeferChoices = z.infer<typeof deferChoicesSchema>
