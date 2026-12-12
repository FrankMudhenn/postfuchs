// A reminder after a payment (#35): what the user already paid in the same
// case, and the remainder PostFuchs suggests. PostFuchs never subtracts on
// its own: a remainder counts only after the user confirmed it, and only as
// long as it is still exactly the suggestion.

import { addMonths } from '../calendar.js'

/**
 * Without a matching invoice number (#121), a reminder gets a suggestion only
 * when it is dated at most this many months after the one paid letter of its
 * case: a case may span years of equal invoices, and a suggestion must never
 * reach back across them (#75).
 */
export const REMINDER_WITHOUT_NUMBER_MONTHS = 6

export type RemainderPayment = {
  id: number
  caseId: number
  status: string
  amountCents: number
  principalCents: number | null
  currency: string
  /** The letter is a reminder (dunning letter or dunning level above 0). */
  reminder: boolean
  /**
   * The letter's invoice number, normalized ('' without one). Only when it
   * is the number of a paid payment of the case does the number tie the
   * reminder to that payment; otherwise it may have joined by its amount
   * alone (equal monthly invoices). Then only a reminder without any number
   * gets a suggestion, and only within tight limits (#121); one naming
   * another number gets the hint alone.
   */
  normalizedInvoice: string
  remainderCents: number | null
  remainderBasisCents: number | null
  /**
   * The letter's date (YYYY-MM-DD) when read with certainty, else null (no
   * date, read uncertainly, the scan day standing in, or the letter gone).
   */
  sureLetterDate: string | null
  /**
   * The remainder was confirmed by opening a crossed reminder (#122) in
   * another case than the one the payment is in now: it was judged against
   * that case's payments and never counts here.
   */
  confirmedElsewhere?: boolean
}

/**
 * What a paid payment paid: the remainder the user confirmed (stale
 * confirmations are dropped when settling, see settlePayments), else the
 * amount of its letter.
 */
export function paidAmount(payment: {
  amountCents: number
  remainderCents: number | null
}) {
  return payment.remainderCents ?? payment.amountCents
}

export type ReminderAssessment<P> = {
  /** Paid payments of the same case in the same currency. */
  paid: P[]
  /**
   * The reminder names the invoice number of one of them. Without it, a
   * suggestion needs a single paid payment dated shortly before (#121).
   */
  invoiceNumberMatches: boolean
  paidCents: number
  /**
   * The reminder names exactly the paid sum as its principal and asks for
   * more: the rest is probably still open.
   */
  suggestedRemainderCents: number | null
  /** The stored confirmation fits the current suggestion. */
  confirmationCurrent: boolean
  /** What counts as open: the confirmed remainder, else the full amount. */
  payableCents: number
}

/**
 * Assesses an open payment against the paid payments of its case. A crossed
 * reminder (principal 100, total 120, 100 paid) suggests 20. A reminder that
 * names no principal (e.g. only the fee) or another one (e.g. after a part
 * payment) gets no suggestion; the full amount counts, with a hint.
 */
export function assessReminder<P extends RemainderPayment>(
  payment: RemainderPayment,
  others: readonly P[],
): ReminderAssessment<P> {
  const paid =
    payment.status === 'offen'
      ? others.filter(
          (other) =>
            other.id !== payment.id &&
            other.caseId === payment.caseId &&
            other.status === 'bezahlt' &&
            other.currency === payment.currency,
        )
      : []
  const paidCents = paid.reduce((sum, other) => sum + paidAmount(other), 0)
  const invoiceNumberMatches =
    payment.normalizedInvoice !== '' &&
    paid.some((other) => other.normalizedInvoice === payment.normalizedInvoice)
  const suggestedRemainderCents =
    paid.length > 0 &&
    payment.reminder &&
    (invoiceNumberMatches ||
      (payment.normalizedInvoice === '' && recentSinglePaid(payment, paid))) &&
    payment.principalCents !== null &&
    payment.principalCents === paidCents &&
    payment.amountCents > paidCents
      ? payment.amountCents - paidCents
      : null
  const confirmationCurrent =
    suggestedRemainderCents !== null &&
    payment.confirmedElsewhere !== true &&
    payment.remainderCents === suggestedRemainderCents &&
    payment.remainderBasisCents === payment.amountCents
  return {
    paid,
    invoiceNumberMatches,
    paidCents,
    suggestedRemainderCents,
    confirmationCurrent,
    payableCents:
      payment.status === 'bezahlt'
        ? paidAmount(payment)
        : confirmationCurrent
          ? suggestedRemainderCents
          : payment.amountCents,
  }
}

/**
 * The case holds exactly one paid payment, and the reminder is dated on or
 * after its letter and at most REMINDER_WITHOUT_NUMBER_MONTHS later (#121).
 * Several paid payments (e.g. equal invoices of several years) or a date
 * not read with certainty give no suggestion, only the hint.
 */
function recentSinglePaid(
  payment: RemainderPayment,
  paid: readonly RemainderPayment[],
) {
  if (paid.length !== 1) return false
  const paidDate = paid[0]!.sureLetterDate
  const reminderDate = payment.sureLetterDate
  if (paidDate === null || reminderDate === null) return false
  return (
    reminderDate >= paidDate &&
    reminderDate <= addMonths(paidDate, REMINDER_WITHOUT_NUMBER_MONTHS)
  )
}

/** A payment of a case as the crossed reminder rule sees it (#122). */
export type CrossedCaseLetter = RemainderPayment & {
  /** The letter date, the scan day standing in for a missing one. */
  date: string
  /** The day a settled payment was paid (see settledOnSql). */
  settledOn: string | null
  /** The letter is from "Altbestand" (#15). */
  legacy: boolean
  /** Null when the letter is in the trash or deleted (#81). */
  documentId: number | null
  crossedOpenedAt: string | null
  hintDismissedAt: string | null
}

export type CrossedReminder<P> = {
  reminder: P
  /** Paid payments of the case in the reminder's currency. */
  paid: P[]
  paidCents: number
  /**
   * The remainder the rules of #35 and #121 give (the reminder names the
   * paid sum as its principal and the paid invoice by number, or without a
   * number the one paid letter shortly before), else null: then PostFuchs
   * names no amount.
   */
  remainderCents: number | null
  /** The user marked the hint as done; it shows only on the letter. */
  dismissed: boolean
}

/**
 * A reminder that crossed the payment (#122): the newest letter of its case
 * is a reminder dated on or before the day a claim of the case was paid, so
 * the case rules keep it from opening anything (see refreshCase). It may
 * still ask for fees. It counts as crossed only while it asks for more than
 * was paid in its currency; not for a letter from "Altbestand", in the
 * trash, or one the user already opened.
 *
 * `ordered` are the payments of one case, newest letter first, as
 * casePaymentsInOrder returns them. Only the first can be a crossed
 * reminder: a newer letter (e.g. a second reminder) follows the usual rules.
 */
export function crossedReminder<P extends CrossedCaseLetter>(
  ordered: readonly P[],
): CrossedReminder<P> | null {
  const reminder = ordered[0]
  if (
    reminder === undefined ||
    reminder.status !== 'ersetzt' ||
    !reminder.reminder ||
    reminder.legacy ||
    reminder.documentId === null ||
    reminder.crossedOpenedAt !== null ||
    // An open payment of the case (e.g. an earlier crossed reminder the user
    // opened) already stands for the claim.
    ordered.some(({ status }) => status === 'offen')
  )
    return null
  const paid = ordered.filter(
    (other) =>
      other.status === 'bezahlt' && other.currency === reminder.currency,
  )
  // Held back by the day a claim was paid, not for another reason.
  const crossed = paid.some(
    ({ settledOn }) => settledOn !== null && reminder.date <= settledOn,
  )
  if (!crossed) return null
  const paidCents = paid.reduce((sum, other) => sum + paidAmount(other), 0)
  if (reminder.amountCents <= paidCents) return null
  // The same rule as for an open reminder after a payment (#35, #121).
  const { suggestedRemainderCents } = assessReminder(
    { ...reminder, status: 'offen' },
    paid,
  )
  return {
    reminder,
    paid,
    paidCents,
    remainderCents: suggestedRemainderCents,
    dismissed: reminder.hintDismissedAt !== null,
  }
}
