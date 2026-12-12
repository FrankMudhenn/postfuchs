import { z } from 'zod'
import { invalidInputMessage, type ApiErrorCode } from './api-errors.js'
import { taskKindSchema, type TaskKind } from './tasks.js'

// Calendar connection over CalDAV (#127): PostFuchs writes its tasks with a
// date into one calendar of the household and keeps them up to date. It only
// ever writes; changes made in the calendar do not come back. The password
// never leaves the server: responses only say whether one is stored.

/** Kinds that go to the calendar unless switched off. */
export const defaultCalendarKinds: readonly TaskKind[] = [
  'termin',
  'frist',
  'einreichen',
  'wiedervorlage',
]

export const maxCalendarReminderDays = 14

/** What went wrong, as a fixed code; never a message from the server. */
export const calendarErrorCodes = [
  // The address itself: not https, with sign-in data, malformed.
  'address-invalid',
  // An address of this machine, or of the home network without permission.
  'address-not-allowed',
  // No answer, refused, timed out, or no calendar service there.
  'unreachable',
  // The certificate of the calendar server is not trusted.
  'certificate',
  // The calendar server refused the user name or password.
  'auth-rejected',
  // The server sent PostFuchs on to another machine.
  'redirect-elsewhere',
  // Signed in, but no calendar for appointments was found.
  'no-calendars',
  // The chosen calendar is gone.
  'calendar-missing',
  // The server answered something PostFuchs cannot use.
  'bad-response',
  // The server refused one entry (too big, quota, rejected content).
  'entry-rejected',
  // At the place of a PostFuchs entry lies something else; left alone.
  'foreign-entry',
  // The stored password cannot be read with this installation's key (e.g.
  // after a restore); it has to be entered again.
  'password-unreadable',
] as const
const calendarErrorCodeSchema = z.enum(calendarErrorCodes)
export type CalendarErrorCode = z.infer<typeof calendarErrorCodeSchema>

export const calendarIssueMessages = {
  'invalid-input': invalidInputMessage,
  'calendar-username-colon':
    'Der Benutzername darf keinen Doppelpunkt enthalten.',
  'calendar-input-invalid': 'Bitte überprüfe die Kalenderangaben.',
} satisfies Partial<Record<ApiErrorCode, string>>

export function calendarIssueErrorCode(
  message: string,
): ApiErrorCode | undefined {
  return (
    Object.keys(calendarIssueMessages) as (keyof typeof calendarIssueMessages)[]
  ).find((code) => calendarIssueMessages[code] === message)
}

const days = z.int().min(0).max(maxCalendarReminderDays)

/** An https address (http only for the home network), without sign-in data. */
const address = z.string().trim().min(1).max(2000)
const username = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .refine((value) => !value.includes(':'), {
    message: calendarIssueMessages['calendar-username-colon'],
  })
// Kept exactly as typed: spaces may belong to a password.
const password = z.string().min(1).max(1024)

export const calendarTestSchema = z.strictObject({
  serverUrl: address,
  username,
  /** Leave out to test with the stored password. */
  password: password.optional(),
})
export type CalendarTest = z.infer<typeof calendarTestSchema>

const calendarChoiceSchema = z.strictObject({
  url: z.string(),
  name: z.string(),
})
export type CalendarChoice = z.infer<typeof calendarChoiceSchema>

export const calendarTestResultSchema = z.discriminatedUnion('ok', [
  z.strictObject({
    ok: z.literal(true),
    calendars: z.array(calendarChoiceSchema),
  }),
  z.strictObject({ ok: z.literal(false), error: calendarErrorCodeSchema }),
])
export type CalendarTestResult = z.infer<typeof calendarTestResultSchema>

export const calendarSettingsUpdateSchema = z.strictObject({
  serverUrl: address,
  username,
  /** Leave out to keep the stored password. */
  password: password.optional(),
  /** One of the calendars the test offered; empty until one is chosen. */
  calendarUrl: z.string().trim().max(2000),
  calendarName: z.string().trim().max(200),
  /**
   * Switching to another calendar while PostFuchs entries are still in the
   * old one: true leaves them there for good. Without it the switch is
   * refused, so nothing is left behind unnoticed.
   */
  leaveOldEntries: z.boolean().optional(),
})
export type CalendarSettingsUpdate = z.infer<
  typeof calendarSettingsUpdateSchema
>

export const calendarSettingsPatchSchema = z
  .strictObject({
    enabled: z.boolean().optional(),
    includePrivate: z.boolean().optional(),
    kinds: z
      .partialRecord(taskKindSchema, z.boolean())
      .refine(
        (kinds) => Object.keys(kinds).length > 0,
        calendarIssueMessages['calendar-input-invalid'],
      )
      .optional(),
    reminderTerminDays: days.optional(),
    reminderFristDays: days.optional(),
    allowHomeNetwork: z.boolean().optional(),
  })
  .refine(
    (patch) => Object.keys(patch).length > 0,
    calendarIssueMessages['invalid-input'],
  )
export type CalendarSettingsPatch = z.infer<typeof calendarSettingsPatchSchema>

const calendarSyncStates = [
  // Not set up or switched off.
  'off',
  // Everything is in the calendar.
  'ok',
  // Entries are waiting to be written (also while retrying after an error).
  'pending',
  // Stopped until the user acts: password refused or unreadable, calendar gone.
  'stopped',
  // "Alle PostFuchs-Einträge entfernen" is running.
  'removing',
] as const
const calendarSyncStateSchema = z.enum(calendarSyncStates)

export const calendarStatusSchema = z.strictObject({
  configured: z.boolean(),
  enabled: z.boolean(),
  serverUrl: z.string(),
  username: z.string(),
  hasPassword: z.boolean(),
  calendarUrl: z.string(),
  calendarName: z.string(),
  allowHomeNetwork: z.boolean(),
  includePrivate: z.boolean(),
  kinds: z.array(taskKindSchema),
  reminderTerminDays: days,
  reminderFristDays: days,
  state: calendarSyncStateSchema,
  /** The last error, while it lasts. */
  error: calendarErrorCodeSchema.nullable(),
  errorAt: z.string().nullable(),
  lastSuccessAt: z.string().nullable(),
  /** PostFuchs entries in the calendar as far as PostFuchs knows. */
  entryCount: z.int().nonnegative(),
  /** Entries waiting to be written, changed or removed. */
  pendingCount: z.int().nonnegative(),
  /** Entries the calendar refused; tried again after a change. */
  failedCount: z.int().nonnegative(),
})
export type CalendarStatus = z.infer<typeof calendarStatusSchema>
