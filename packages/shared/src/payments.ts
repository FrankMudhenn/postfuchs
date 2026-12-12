import { z } from 'zod'
import { ibanWarningSchema } from './senders.js'
import { letterDateStateSchema } from './letter-date.js'
import {
  maxTransferCents,
  settleTransferSchema,
  transferRefSchema,
} from './transfers.js'
import { isValidIban, normalizeIban } from './iban.js'
import { agendaEntrySchema } from './notes.js'
import { taskItemSchema } from './tasks.js'
import {
  deferChoicesSchema,
  deferFields,
  deferralStateSchema,
  deferResponseSchema,
  reasonGiven,
  type DeferralState,
  type DeferResponse,
} from './deferral.js'

const idSchema = z.int().positive()
const idString = z
  .string()
  .regex(/^[1-9][0-9]{0,14}$/u)
  .transform(Number)
  .pipe(idSchema)
const calendarDate = z.iso.date()

/** Statuses the user sets; the analysis never changes them. */
export const settledPaymentStatuses = ['bezahlt', 'nicht_zu_bezahlen'] as const
export const settledPaymentStatusSchema = z.enum(settledPaymentStatuses)
export type SettledPaymentStatus = z.infer<typeof settledPaymentStatusSchema>

/**
 * Status of a payment from an old letter scanned later (#15). It is not
 * open, and the user can open it by hand.
 */
export const legacyPaymentStatus = 'altbestand'

/** Views of the to-do page: open payments, or settled ones. */
const paymentViews = ['offen', 'erledigt'] as const

/**
 * Orders of the open payments: by due date (the default; overdue payments
 * and reminders first) or by letter date, each ascending or descending.
 */
export const paymentSorts = [
  'frist-auf',
  'frist-ab',
  'briefdatum-auf',
  'briefdatum-ab',
] as const
export type PaymentSort = (typeof paymentSorts)[number]
export const defaultPaymentSort: PaymentSort = 'frist-auf'

/** Filters of the to-do list, also the query parameters of the page address. */
export const paymentListQuerySchema = z.object({
  ansicht: z.enum(paymentViews).optional(),
  /** Order of the open payments; settled ones are always newest first. */
  sortierung: z.enum(paymentSorts).optional(),
  absender: idString.optional(),
  /** Letter date from (inclusive). */
  von: calendarDate.optional(),
  /** Letter date until (inclusive). */
  bis: calendarDate.optional(),
})

/** An earlier settled payment the user should know about. */
const settledPaymentRefSchema = z.strictObject({
  paymentId: idSchema,
  /** Null when its letter was deleted (#81). */
  documentId: idSchema.nullable(),
  status: settledPaymentStatusSchema,
  amountCents: z.int(),
  currency: z.string(),
  paidAt: z.string().nullable(),
  settledAt: z.string().nullable(),
  /**
   * What was paid: for a reminder paid with a confirmed remainder (#35) that
   * remainder, otherwise the amount of the letter.
   */
  paidCents: z.int(),
  /** The transfer that paid it (#93); left out when there is none. */
  transfer: transferRefSchema.optional(),
})
export type SettledPaymentRef = z.infer<typeof settledPaymentRefSchema>

/**
 * A reminder after a payment (#35): what the user already paid in the same
 * case (same currency). When the reminder names exactly that sum as its
 * principal, the rest is suggested as still open; it counts only after the
 * user confirmed it.
 */
const paidInCaseSchema = z.strictObject({
  paidCents: z.int(),
  payments: z.array(settledPaymentRefSchema),
  suggestedRemainderCents: z.int().positive().nullable(),
  /**
   * The reminder names the invoice number of a paid payment of the case.
   * Otherwise it may have joined by its amount alone: the user should check
   * that it belongs here, and a suggestion comes only within tight limits
   * (#121, see assessReminder).
   */
  invoiceNumberMatches: z.boolean(),
})
export type PaidInCase = z.infer<typeof paidInCaseSchema>

/** A reminder that crossed the payment and may still ask for fees (#122). */
export const crossedReminderHintSchema = z.strictObject({
  reminderPaymentId: idSchema,
  documentId: idSchema,
  letterDate: z.string().nullable(),
  amountCents: z.int(),
  currency: z.string(),
  paidCents: z.int(),
  remainderCents: z.int().nullable(),
  /** The reminder names the invoice number of one of the paid payments. */
  invoiceNumberMatches: z.boolean(),
  dismissed: z.boolean(),
  paid: z.array(settledPaymentRefSchema),
})
export type CrossedReminderHint = z.infer<typeof crossedReminderHintSchema>

/** The amounts the user saw before opening the reminder. */
export const crossedReminderOpenSchema = z.strictObject({
  amountCents: z.int(),
  remainderCents: z.int().nullable(),
})

/** The remainder the user confirmed for a reminder after a payment. */
const confirmedRemainderSchema = z.strictObject({
  remainderCents: z.int(),
  /** The reminder amount it was confirmed for. */
  basisCents: z.int(),
  confirmedAt: z.string(),
  confirmedBy: z.string().nullable(),
  /** False when the amounts changed since; then the full amount counts. */
  current: z.boolean(),
})
export type ConfirmedRemainder = z.infer<typeof confirmedRemainderSchema>

/**
 * Where a payment put off (#88) stands today. Only "zurueckgestellt" keeps it
 * out of the main list; the others say why it came back:
 * - "neuer-brief": a newer letter of its case ended it;
 * - "frist": back before the chosen day, three days before the due date;
 * - "abgelaufen": the chosen day has come.
 */
const paymentDeferralStateSchema = deferralStateSchema
export type PaymentDeferralState = DeferralState

/**
 * A payment put off (#88). Not a status: the payment stays open, with its
 * hints, GiroCode and remainder. Once a newer letter replaced it, the open
 * payment of the case shows the earlier one's deferral as ended
 * ("neuer-brief"), with `paymentId` naming the earlier payment.
 */
const paymentDeferralSchema = z.strictObject({
  /** The payment it was set on. */
  paymentId: idSchema,
  /** The day the user chose. */
  until: calendarDate,
  /** The user stated the deadline is settled: it holds past the due date. */
  deadlineCleared: z.boolean(),
  /** The day it comes back, deadline included. */
  returnsOn: calendarDate,
  /** When it was put off (as stored; also identifies the action for undo). */
  deferredAt: z.string(),
  deferredBy: z.string().nullable(),
  state: paymentDeferralStateSchema,
  /** The letter that ended it (state "neuer-brief") and when it came. */
  newLetter: z
    .strictObject({ documentId: idSchema, arrivedAt: z.string() })
    .nullable(),
})
export type PaymentDeferral = z.infer<typeof paymentDeferralSchema>

const paymentStampSchema = z.string().min(1)

const paymentListItemSchema = z.strictObject({
  stamp: paymentStampSchema,
  id: idSchema,
  status: z.enum([
    'offen',
    'ersetzt',
    legacyPaymentStatus,
    ...settledPaymentStatuses,
  ]),
  /** The amount the letter asks for. */
  amountCents: z.int(),
  /**
   * What counts as open (totals, selection, GiroCode): the letter's amount,
   * or the remainder the user confirmed. For a paid payment, what was paid.
   */
  payableCents: z.int(),
  currency: z.string(),
  recipient: z.string(),
  /** The account to pay to; one transfer goes to one account (#93). */
  iban: z.string().nullable(),
  /**
   * Who the claim belongs to: the creditor a collector writes for (#19),
   * else the sender. One transfer pays the claims of one owner (#93).
   */
  claimOwnerId: idSchema.nullable(),
  dueDate: z.string().nullable(),
  dunningLevel: z.int().nonnegative(),
  overdue: z.boolean(),
  /** What the payment is for, in one sentence. */
  occasion: z.string().nullable(),
  /**
   * Null when the letter was deleted (#81): only a paid payment stays then,
   * in the history, with the letter's details as they were.
   */
  documentId: idSchema.nullable(),
  letterDeletedAt: z.string().nullable(),
  /** The letter lies in the trash and can still be restored (#81). */
  letterInTrash: z.boolean(),
  letterDate: z.string().nullable(),
  /** Read from the letter, read uncertainly, or only the arrival day. */
  letterDateState: letterDateStateSchema,
  /** When the letter arrived (UTC). */
  receivedAt: z.string(),
  sender: z.strictObject({ id: idSchema, name: z.string() }).nullable(),
  /**
   * The letter's own sender, never one taken from its case: the payee of a
   * transfer (#93). Null without a recognised sender or without a letter.
   */
  letterSenderId: idSchema.nullable(),
  caseId: idSchema,
  paidAt: z.string().nullable(),
  settledAt: z.string().nullable(),
  settledBy: z.string().nullable(),
  note: z.string().nullable(),
  /** The latest settled payment of the same case (the case was reopened). */
  reopenedAfter: settledPaymentRefSchema.nullable(),
  /**
   * Paid payments of the same sender with the same invoice number, or the
   * same amount and payment reference: possibly paid twice.
   */
  duplicates: z.array(settledPaymentRefSchema),
  /**
   * The payment's bank account is not one PostFuchs trusts for its sender
   * (possible fraud). Only for open payments.
   */
  ibanWarning: ibanWarningSchema.nullable(),
  /** Paid payments of the same case, for a reminder after a payment. */
  paidInCase: paidInCaseSchema.nullable(),
  remainder: confirmedRemainderSchema.nullable(),
  /**
   * A reminder without invoice number: paid payments of the same sender in
   * other cases whose amount or principal it repeats. It may belong to one
   * of them; PostFuchs does not decide which.
   */
  relatedPaid: z.array(settledPaymentRefSchema),
  /** The analysis could not put the letter into one case for sure. */
  caseUncertain: z.boolean(),
  /** The transfer that paid this payment (#93). */
  transfer: transferRefSchema.nullable(),
  /**
   * For an open payment: transfers to its sender whose amount not assigned
   * yet matches it (e.g. a payment without a letter, #93), or whose note
   * names its invoice number. Perhaps paid already; the user decides.
   */
  possibleTransfers: z.array(transferRefSchema),
  /**
   * Other open payments of the same sender under the same file number or
   * invoice number (#75): this letter may replace one (e.g. an amended
   * notice), or both are claims of their own (e.g. two years). PostFuchs
   * keeps both open. The amount is what counts as open.
   */
  sameFileOpen: z.array(
    z.strictObject({
      paymentId: idSchema,
      documentId: idSchema,
      amountCents: z.int(),
      currency: z.string(),
      letterDate: z.string().nullable(),
    }),
  ),
  /** Put off by the user (#88), or why it came back; open payments only. */
  deferral: paymentDeferralSchema.nullable(),
})
export type PaymentListItem = z.infer<typeof paymentListItemSchema>

const currencyTotalSchema = z.strictObject({
  currency: z.string(),
  amountCents: z.int(),
})
export type CurrencyTotal = z.infer<typeof currencyTotalSchema>

export const paymentListResponseSchema = z.strictObject({
  /** The view's payments; in the open view without those put off (#88). */
  items: z.array(paymentListItemSchema),
  /**
   * Open payments put off right now (#88), in the open view only, with the
   * same filters; the day they come back first.
   */
  deferred: z.array(paymentListItemSchema),
  /** Dismissed hints are left out. Only in the open view. */
  crossedHints: z.array(crossedReminderHintSchema),
  /**
   * All open payments, independent of the filters. Count, overdue and totals
   * are those of the main list; payments put off are counted on their own.
   */
  summary: z.strictObject({
    openCount: z.int().nonnegative(),
    overdueCount: z.int().nonnegative(),
    totals: z.array(currencyTotalSchema),
    deferredCount: z.int().nonnegative(),
    deferredTotals: z.array(currencyTotalSchema),
    /** Tasks put off right now (#116), independent of the filters. */
    taskDeferredCount: z.int().nonnegative(),
    /**
     * Letters from the scan folder not analysed yet: their payments are not
     * listed until the analysis has read them.
     */
    unreadLetters: z.int().nonnegative(),
    /** How many unread letters are held by the page limit. */
    pageLimitHeldLetters: z.int().nonnegative(),
    /** No usable API key: the analysis waits until one is set. */
    waitingForKey: z.boolean(),
    /**
     * Tasks listed under "Zu erledigen" (#104), independent of the filters:
     * open ones, follow-ups (#87) from their day on.
     */
    taskCount: z.int().nonnegative(),
    /** Of those, the ones with a date before today. */
    taskOverdueCount: z.int().nonnegative(),
  }),
  /**
   * Listed tasks (#104), in the open view only; empty in the settled view.
   * They follow the same filters as the payments.
   */
  tasks: z.array(taskItemSchema),
  /**
   * Open tasks put off right now (#116), in the open view only, with the
   * same filters; the day they come back first.
   */
  deferredTasks: z.array(taskItemSchema),
  /**
   * The order of the open view: payments and tasks together. By due date, a
   * task stands at its day; by letter date, at the date of its letter, with
   * due follow-ups first. Selecting "all visible" still means payments only.
   */
  agenda: z.array(agendaEntrySchema),
  /** Senders with payments in this view, for the filter. */
  senders: z.array(z.strictObject({ id: idSchema, name: z.string() })),
})
export type PaymentListResponse = z.infer<typeof paymentListResponseSchema>

/** Payment fields the analysis may mark as uncertain. */
export const paymentFields = [
  'amount',
  'principal_amount',
  'currency',
  'recipient',
  'iban',
  'reference',
  'due_date',
  'dunning_level',
] as const
const paymentFieldSchema = z.enum(paymentFields)
export type PaymentField = z.infer<typeof paymentFieldSchema>

/**
 * Payment fields the user can set by hand (#118). Once set or confirmed,
 * they are listed in `userFields` and the analysis never changes them.
 */
export const paymentUserFields = [
  'amount',
  'principal_amount',
  'currency',
  'recipient',
  'iban',
  'reference',
  'due_date',
] as const
const paymentUserFieldSchema = z.enum(paymentUserFields)
export type PaymentUserField = z.infer<typeof paymentUserFieldSchema>

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((value) => (value === '' ? null : value))
    .nullable()

/** An amount entered by hand, in cents: at least 0,01, at most 999.999.999,99. */
const enteredCents = z.int().min(1).max(maxTransferCents)

/**
 * A payment as the user enters or corrects it (#118). PostFuchs never
 * converts currencies; the IBAN must pass the check digits.
 */
export const paymentInputSchema = z.strictObject({
  amountCents: enteredCents,
  principalCents: enteredCents.nullable(),
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/u),
  recipient: z.string().trim().min(1).max(200),
  iban: z
    .string()
    // Only an empty field means "no account": separators alone are no IBAN.
    .refine((value) => value.trim() === '' || normalizeIban(value) !== '', {
      message: 'IBAN ungültig',
    })
    .transform(normalizeIban)
    .transform((value) => (value === '' ? null : value))
    .refine((value) => value === null || isValidIban(value), {
      message: 'IBAN ungültig',
    })
    .nullable(),
  referenceText: optionalText(500),
  dueDate: calendarDate.nullable(),
  /** The letter's invoice number (a detail of the letter, not the payment). */
  invoiceNumber: optionalText(100),
})
export type PaymentInputParsed = z.output<typeof paymentInputSchema>
export type PaymentUpdateParsed = z.output<typeof paymentUpdateSchema>

/** Adds a payment to a letter that has none (`POST /api/documents/<id>/payment`). */
export const paymentCreateSchema = paymentInputSchema.extend({
  /** For a letter from "Altbestand": open it right away (as "Öffnen" does). */
  open: z.boolean().default(false),
})
export type PaymentCreate = z.input<typeof paymentCreateSchema>

export const paymentRemoveSchema = z.strictObject({
  stamp: paymentStampSchema,
})
export type PaymentRemove = z.infer<typeof paymentRemoveSchema>

/**
 * Corrects a payment (`PUT /api/payments/<id>`). The form sends back what it
 * does not change, and the analysis may have stored values the form would not
 * accept (e.g. a principal of 0,00 €); the server applies the limits above
 * only to the fields that change.
 */
export const paymentUpdateSchema = paymentInputSchema.extend({
  amountCents: z.int().min(0).max(maxTransferCents),
  principalCents: z.int().min(0).max(maxTransferCents).nullable(),
  recipient: z.string().trim().min(1).max(10_000),
  referenceText: optionalText(10_000),
  invoiceNumber: optionalText(10_000),
  /**
   * Fields shown as uncertain that the user ticked as checked against the
   * letter ("geprüft"); only these and changed fields lose the mark.
   */
  confirmed: z
    .array(paymentUserFieldSchema)
    .max(paymentUserFields.length)
    .default([]),
  /**
   * The stamp of the payment the form showed. If the payment changed since
   * (a new analysis, another tab), the server refuses instead of undoing it.
   */
  stamp: paymentStampSchema,
})
export type PaymentUpdate = z.input<typeof paymentUpdateSchema>

export const paymentDetailSchema = paymentListItemSchema.extend({
  crossedHint: crossedReminderHintSchema.nullable(),
  /** The user can still undo opening this crossed reminder. */
  crossedOpened: z.boolean(),
  principalCents: z.int().nullable(),
  /** An IBAN as read from the letter that failed the check digits. */
  invalidIban: z.string().nullable(),
  referenceText: z.string().nullable(),
  uncertain: z.array(paymentFieldSchema),
  /** Added by the user (#118) or found by the analysis. */
  origin: z.enum(['ai', 'user']),
  /** Fields the user set or confirmed by hand (#118). */
  userFields: z.array(paymentUserFieldSchema),
  /** The letter's invoice number (editable with the payment). */
  letterInvoiceNumber: z.string().nullable(),
  /** For a letter written on behalf of someone else's claim: the creditor. */
  creditor: z.strictObject({ id: idSchema, name: z.string() }).nullable(),
})
export type PaymentDetail = z.infer<typeof paymentDetailSchema>

import { maxPaymentBatch } from './limits.js'
export { maxPaymentBatch }

const paymentIds = z
  .array(idSchema)
  .min(1)
  .max(maxPaymentBatch)
  .refine((ids) => new Set(ids).size === ids.length)

/** Settles open payments: paid, or nothing to pay. */
export const paymentSettleSchema = z
  .strictObject({
    ids: paymentIds,
    status: settledPaymentStatusSchema,
    /** Payment date; empty means "paid before PostFuchs" or unknown. */
    paidAt: calendarDate.nullable(),
    note: z
      .string()
      .trim()
      .max(500)
      .transform((value) => (value === '' ? null : value))
      .nullable(),
    /** The stamps of the payments shown before confirming the action. */
    expected: z
      .array(z.strictObject({ id: idSchema, stamp: paymentStampSchema }))
      .max(maxPaymentBatch),
    /** A collective payment (#93): the amount actually transferred. */
    transfer: settleTransferSchema.optional(),
  })
  .refine((body) => body.status === 'bezahlt' || body.paidAt === null)
  .refine((body) => body.transfer === undefined || body.status === 'bezahlt')
  .refine(
    ({ expected, ids }) =>
      expected.length === ids.length &&
      ids.every((id) => expected.some((entry) => entry.id === id)),
    { path: ['expected'] },
  )
export type PaymentSettle = z.input<typeof paymentSettleSchema>

/**
 * When a settle action happened, as stored (UTC, "YYYY-MM-DD HH:MM:SS.SSS";
 * entries from before milliseconds were kept end at the seconds).
 */
const settledAtSchema = z.string().nullable()

export const paymentSettleResponseSchema = z.strictObject({
  ids: z.array(idSchema),
  settledAt: settledAtSchema,
  /** The transfer created for a collective payment (#93), if any. */
  transferId: idSchema.optional(),
})
export type PaymentSettleResponse = z.infer<typeof paymentSettleResponseSchema>

/**
 * Reopens settled payments, e.g. to undo a settle action as a whole. Only
 * payments still settled at `settledAt` (the action the user sees) reopen:
 * if another account reopened and settled one again meanwhile, an outdated
 * undo must not wipe that newer entry.
 */
export const paymentReopenSchema = z.strictObject({
  ids: paymentIds,
  settledAt: settledAtSchema,
})
export type PaymentReopen = z.input<typeof paymentReopenSchema>

/**
 * Opens payments from "Altbestand" by hand (#15): all of them, or none if
 * one is no longer in "Altbestand" (e.g. changed in another tab).
 */
export const paymentOpenLegacySchema = z.strictObject({ ids: paymentIds })
export type PaymentOpenLegacy = z.input<typeof paymentOpenLegacySchema>

export const paymentChangeResponseSchema = z.strictObject({
  ids: z.array(idSchema),
  /** Reopened or opened payments a newer letter of their case supersedes. */
  superseded: z.array(idSchema),
})

export const paymentIdParamsSchema = z.strictObject({ id: idString })

export const remainderWithdrawSchema = z.strictObject({
  stamp: z.string().min(1),
})

/** Confirms the suggested remainder while it still matches what was shown. */
export const remainderConfirmSchema = z.strictObject({
  remainderCents: z.int().positive().max(99_999_999_999),
  /** The reminder amount the user saw. */
  basisCents: z.int(),
})

/**
 * Puts open payments off until a day (#88), all of them or none. With the
 * deadline settled, they stay put off past their due date; that needs a
 * reason. The reason goes into the history of each payment's letter.
 */
export const paymentDeferSchema = z
  .strictObject({
    ids: paymentIds,
    ...deferFields,
    seen: z
      .array(
        z.strictObject({
          id: idSchema,
          deferredAt: z.string().max(40).nullable(),
        }),
      )
      .max(maxPaymentBatch)
      .optional(),
  })
  .refine(reasonGiven, { path: ['reason'] })
  .refine(
    ({ ids, seen }) =>
      seen === undefined ||
      (seen.length === ids.length &&
        ids.every((id) => seen.some((entry) => entry.id === id))),
    { path: ['seen'] },
  )
export type PaymentDefer = z.input<typeof paymentDeferSchema>

export const paymentDeferResponseSchema = deferResponseSchema
export type PaymentDeferResponse = DeferResponse

/**
 * Ends putting payments off: "Zurückstellen aufheben", or "Rückgängig" right
 * after putting them off (`undo`, which also removes the history entries
 * with the reason). Only payments still put off by the action the user sees
 * (`deferredAt`) change, all of them or none.
 */
export const paymentUndeferSchema = z.strictObject({
  ids: paymentIds,
  deferredAt: z.string().min(1).max(40),
  undo: z.boolean(),
})
export type PaymentUndefer = z.input<typeof paymentUndeferSchema>

export const paymentDeferChoicesSchema = deferChoicesSchema
