import { z } from 'zod'
import { maxPaymentBatch } from './limits.js'

// A bank transfer the user made (#93). One transfer can cover several paid
// payments of one sender (a collective payment), or none at all (a payment
// without a letter). PostFuchs never splits its amount over the payments:
// assigned is the sum of what the covered payments paid (a confirmed
// remainder counts, #35); the difference stays visible on the transfer.

const idSchema = z.int().positive()
const idString = z
  .string()
  .regex(/^[1-9][0-9]{0,14}$/u)
  .transform(Number)
  .pipe(idSchema)
const calendarDate = z.iso.date()

/** Largest amount of a transfer, in cents (999,999,999.99). */
export const maxTransferCents = 99_999_999_999

const transferCents = z.int().positive().max(maxTransferCents)

const optionalNote = z
  .string()
  .trim()
  .max(500)
  .transform((value) => (value === '' ? null : value))
  .nullable()

/** A transfer as other entries mention it (hints, history, payments). */
export const transferRefSchema = z.strictObject({
  id: idSchema,
  amountCents: z.int(),
  currency: z.string(),
  /** Payment date; null when unknown ("paid before PostFuchs"). */
  paidAt: z.string().nullable(),
  note: z.string().nullable(),
  /** Sum of what the covered payments paid. */
  assignedCents: z.int(),
  /**
   * Amount minus assigned: positive when more was transferred (fee,
   * prepayment, rounding), negative when less.
   */
  unassignedCents: z.int(),
  paymentCount: z.int().nonnegative(),
})
export type TransferRef = z.infer<typeof transferRefSchema>

/** A payment a transfer covers. */
const transferPaymentSchema = z.strictObject({
  paymentId: idSchema,
  /** Null when the letter is in the trash or deleted (#81). */
  documentId: idSchema.nullable(),
  letterDeletedAt: z.string().nullable(),
  letterInTrash: z.boolean(),
  /** What this payment paid (a confirmed remainder, else its amount). */
  paidCents: z.int(),
  currency: z.string(),
  occasion: z.string().nullable(),
  letterDate: z.string().nullable(),
  invoiceNumber: z.string().nullable(),
  /** When it was marked as paid, for undoing exactly that action. */
  settledAt: z.string().nullable(),
})
export type TransferPayment = z.infer<typeof transferPaymentSchema>

export const transferDetailSchema = transferRefSchema.extend({
  /** Who it went to: the one sender of its payments, else the one entered. */
  sender: z.strictObject({ id: idSchema, name: z.string() }),
  /** The one bank account its payments name, if any. */
  iban: z.string().nullable(),
  /** The one owner of the covered claims (#19), if any. */
  claimOwnerId: idSchema.nullable(),
  createdAt: z.string(),
  createdBy: z.string().nullable(),
  payments: z.array(transferPaymentSchema),
})
export type TransferDetail = z.infer<typeof transferDetailSchema>

export const transferIdParamsSchema = z.strictObject({ id: idString })

/**
 * The transfer of a collective payment, sent along when settling payments
 * as paid: the amount that actually left the account.
 */
export const settleTransferSchema = z.strictObject({
  amountCents: transferCents,
  /** The account the dialog showed (null: the payments name none). */
  iban: z.string().nullable(),
})

/** A transfer without a letter, entered at its sender. */
export const transferCreateSchema = z.strictObject({
  senderId: idSchema,
  /** Reused when retrying the same submission after losing the reply. */
  requestId: z.string().regex(/^[a-f0-9]{32}$/u),
  amountCents: transferCents,
  /** ISO 4217 code, e.g. EUR. */
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/u)
    .default('EUR'),
  /** Empty means unknown ("paid before PostFuchs"); never in the future. */
  paidAt: calendarDate.nullable(),
  note: optionalNote,
})
export type TransferCreate = z.input<typeof transferCreateSchema>

export const transferCreateResponseSchema = z.strictObject({ id: idSchema })

/**
 * Undoes a transfer as a whole: reopens exactly the payments it covers and
 * removes it. The payments the user saw are sent along; if they changed
 * meanwhile (e.g. in another tab), nothing happens.
 */
export const transferUndoSchema = z.strictObject({
  /** Assigning stops at this many (see transfers.ts). */
  paymentIds: z.array(idSchema).max(maxPaymentBatch),
})

export const transferUndoResponseSchema = z.strictObject({
  /** Reopened payments a newer letter of their case supersedes. */
  superseded: z.array(idSchema),
})

/**
 * Assigns another open payment to a transfer: it becomes paid with the
 * transfer's date. The payment and the unassigned amount must match what
 * was shown.
 */
export const transferAssignSchema = z.strictObject({
  paymentId: idSchema,
  stamp: z.string().min(1),
  /** What the user saw as not assigned yet; it must still be so. */
  unassignedCents: z.int(),
})
export type TransferAssign = z.input<typeof transferAssignSchema>
