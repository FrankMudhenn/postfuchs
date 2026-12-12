// A reminder that crossed the payment (#122): dated on or before the day
// the claim was paid, it opens nothing, but it may still ask for fees.
// PostFuchs shows a hint; the user opens the remainder or marks it as done.

import {
  and,
  eq,
  exists,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
  type SQL,
} from 'drizzle-orm'
import {
  casePaymentsInOrder,
  crossedOpenedHere,
  refreshCase,
  type AnalysisTransaction,
  type OrderedCasePayment,
} from '../analysis/cases.js'
import { normalizeReference } from '../analysis/conversions.js'
import type { openDatabase } from '../database.js'
import { documents, payments } from '../db/schema.js'
import { letterDateOf, settledOnSql } from '../calendar.js'
import { activeDocuments } from '../documents/active.js'
import {
  crossedReminder,
  type CrossedCaseLetter,
  type CrossedReminder,
} from './remainder.js'

type Database = ReturnType<typeof openDatabase>

export type CrossedLetter = CrossedCaseLetter & { row: OrderedCasePayment }
export type CrossedHint = CrossedReminder<CrossedLetter>

function stamp(now: Date) {
  return now.toISOString().replace('T', ' ').slice(0, 23)
}

function asCrossedLetter(row: OrderedCasePayment, caseId: number) {
  return {
    row,
    id: row.id,
    caseId,
    status: row.status,
    amountCents: row.amountCents,
    principalCents: row.principalCents,
    currency: row.currency,
    reminder: Boolean(row.reminder),
    normalizedInvoice: normalizeReference(row.letterInvoiceNumber),
    remainderCents: row.remainderCents,
    remainderBasisCents: row.remainderBasisCents,
    sureLetterDate: row.sureLetterDate,
    date: row.date,
    settledOn: row.settledOn,
    legacy: Boolean(row.legacy),
    documentId: row.documentId,
    crossedOpenedAt: crossedOpenedHere(row) ? row.crossedOpenedAt : null,
    hintDismissedAt: row.hintDismissedAt,
  } satisfies CrossedLetter
}

/** The crossed reminder in this currency, even when its hint was dismissed. */
export function crossedReminderOfCase(
  tx: AnalysisTransaction,
  caseId: number,
  currency: string,
): CrossedHint | null {
  return crossedReminder(
    casePaymentsInOrder(tx, caseId)
      .filter((row) => row.currency === currency)
      .map((row) => asCrossedLetter(row, caseId)),
  )
}

/**
 * The crossed reminders of all cases, dismissed ones included (the caller
 * leaves them out of the lists). Only cases with a superseded payment and a
 * paid one can hold one.
 */
export function crossedReminderHints(database: Database): CrossedHint[] {
  return database.db.transaction((tx) => crossedHintsIn(tx))
}

function crossedHintsIn(db: AnalysisTransaction): CrossedHint[] {
  // Candidates in one query, so that the list does not look at every case
  // with history: a superseded reminder (not from "Altbestand", not opened)
  // that asks for more than its case paid in its currency and is dated on
  // or before the day of such a payment. The rule (crossedReminder) then
  // considers all payments in that currency, just like refreshCase.
  // trash-guard: a paid payment counts also without its letter (#81)
  const paidCents = sql`(select sum(coalesce(paid.remainder_cents, paid.amount_cents)) from ${payments} paid where paid.case_id = ${payments.caseId} and paid.status = 'bezahlt' and paid.currency = ${payments.currency})`
  // trash-guard: the same paid payments
  const paidLater = sql`(select 1 from ${payments} paid where paid.case_id = ${payments.caseId} and paid.status = 'bezahlt' and paid.currency = ${payments.currency} and ${letterDateOf(activeDocuments)} <= ${sql.raw(settledOnSql('paid.'))})`
  const candidates = db
    .selectDistinct({ caseId: payments.caseId, currency: payments.currency })
    // trash-guard: only reminders of letters not in the trash (inner join)
    .from(payments)
    .innerJoin(activeDocuments, eq(activeDocuments.id, payments.documentId))
    .where(
      and(
        eq(payments.status, 'ersetzt'),
        // Not opened here (see crossedOpenedHere).
        or(
          isNull(payments.crossedOpenedAt),
          sql`${payments.crossedOpenedCaseId} IS NOT ${payments.caseId}`,
        ),
        sql`coalesce(${activeDocuments.legacy}, 0) = 0`,
        or(
          eq(activeDocuments.docType, 'mahnung'),
          sql`${payments.dunningLevel} > 0`,
          isNotNull(activeDocuments.creditorId),
        ),
        exists(paidLater),
        sql`${payments.amountCents} > ${paidCents}`,
      ),
    )
    .all()
  return candidates
    .map(({ caseId, currency }) => crossedReminderOfCase(db, caseId, currency))
    .filter((hint): hint is CrossedHint => hint !== null)
}

/** The crossed reminder whose payment has this id, if it is one now. */
function hintOfPayment(tx: AnalysisTransaction, paymentId: number) {
  const row = tx
    .select({ caseId: payments.caseId, currency: payments.currency })
    // trash-guard: only case and currency, the rule reads active letters
    .from(payments)
    .where(eq(payments.id, paymentId))
    .get()
  if (!row) return null
  const hint = crossedReminderOfCase(tx, row.caseId, row.currency)
  return hint?.reminder.id === paymentId ? hint : null
}

/**
 * "Restbetrag öffnen": the reminder becomes the open payment of its case.
 * With a remainder the rules give, the user confirmed it by this click, so
 * only the remainder counts. `seen` is what the hint showed; when the
 * reminder or the remainder changed meanwhile, nothing happens.
 */
export function openCrossedReminder(
  database: Database,
  paymentId: number,
  seen: { amountCents: number; remainderCents: number | null },
  accountId: number,
  now: Date,
): 'ok' | 'conflict' {
  try {
    return database.db.transaction((tx) => {
      const hint = hintOfPayment(tx, paymentId)
      if (
        !hint ||
        hint.reminder.amountCents !== seen.amountCents ||
        hint.remainderCents !== seen.remainderCents
      )
        return 'conflict'
      const at = stamp(now)
      tx.update(payments)
        .set({
          crossedOpenedAt: at,
          crossedOpenedCaseId: hint.reminder.caseId,
          ...(hint.remainderCents === null
            ? {}
            : {
                remainderCents: hint.remainderCents,
                remainderBasisCents: hint.reminder.amountCents,
                // The same moment marks the confirmation as part of the
                // opening, so taking the opening back also takes it back.
                remainderConfirmedAt: at,
                remainderConfirmedByAccountId: accountId,
              }),
        })
        .where(eq(payments.id, paymentId))
        .run()
      refreshCase(tx, hint.reminder.caseId)
      // The case rules may still hold it back (e.g. as a copy of an old
      // letter): then nothing changes.
      const opened = tx
        .select({ status: payments.status })
        // trash-guard: the payment itself, by its ID
        .from(payments)
        .where(eq(payments.id, paymentId))
        .get()
      if (opened?.status !== 'offen') throw notOpened
      return 'ok' as const
    })
  } catch (error) {
    if (error === notOpened) return 'conflict'
    throw error
  }
}

const notOpened = new Error('crossed reminder not opened')

/**
 * Takes "Restbetrag öffnen" back: the reminder is a hint again. A remainder
 * confirmed with the opening goes with it, unless the user changed the
 * payment by hand since (#118). Not once the reminder was settled.
 */
export function undoCrossedOpening(
  database: Database,
  paymentId: number,
): 'ok' | 'conflict' {
  return database.db.transaction((tx) => {
    const row = tx
      .select({
        caseId: payments.caseId,
        status: payments.status,
        crossedOpenedAt: payments.crossedOpenedAt,
        crossedOpenedCaseId: payments.crossedOpenedCaseId,
      })
      // trash-guard: the payment itself, by its ID
      .from(payments)
      .where(eq(payments.id, paymentId))
      .get()
    if (
      !row ||
      !crossedOpenedHere(row) ||
      (row.status !== 'offen' && row.status !== 'ersetzt')
    )
      return 'conflict'
    clearCrossedOpenings(tx, eq(payments.id, paymentId))
    refreshCase(tx, row.caseId)
    return 'ok'
  })
}

/**
 * Clears the mark "opened by hand" of the payments matched by `which`, and
 * a remainder confirmed with the opening (the same moment), unless the user
 * changed the payment by hand since (#118). The caller refreshes the cases.
 */
export function clearCrossedOpenings(tx: AnalysisTransaction, which: SQL) {
  tx.update(payments)
    .set({
      remainderCents: null,
      remainderBasisCents: null,
      remainderConfirmedAt: null,
      remainderConfirmedByAccountId: null,
    })
    .where(
      and(
        which,
        isNotNull(payments.crossedOpenedAt),
        eq(payments.remainderConfirmedAt, payments.crossedOpenedAt),
        // What a settled payment paid stays as it was.
        inArray(payments.status, ['offen', 'ersetzt', 'altbestand']),
        sql`${payments.userFields} = '[]'`,
      ),
    )
    .run()
  tx.update(payments)
    .set({ crossedOpenedAt: null, crossedOpenedCaseId: null })
    .where(and(which, isNotNull(payments.crossedOpenedAt)))
    .run()
}

/**
 * "Erledigt": the hint leaves the lists for good, also through a new
 * analysis; it stays on the reminder's letter, where it can be shown again.
 */
export function dismissCrossedHint(
  database: Database,
  paymentId: number,
  seen: { amountCents: number; remainderCents: number | null },
  now: Date,
): 'ok' | 'conflict' {
  return database.db.transaction((tx) => {
    const hint = hintOfPayment(tx, paymentId)
    // `seen` is what the hint showed: a changed reminder or remainder is a
    // new hint the user has not seen yet (#214).
    if (
      !hint ||
      hint.dismissed ||
      hint.reminder.documentId === null ||
      hint.reminder.amountCents !== seen.amountCents ||
      hint.remainderCents !== seen.remainderCents
    )
      return 'conflict'
    tx.update(documents)
      .set({ crossedHintDismissedAt: stamp(now) })
      .where(eq(documents.id, hint.reminder.documentId))
      .run()
    return 'ok'
  })
}

/** Shows a dismissed hint again (on the reminder's letter). */
export function restoreCrossedHint(
  database: Database,
  paymentId: number,
): 'ok' | 'conflict' {
  return database.db.transaction((tx) => {
    const hint = hintOfPayment(tx, paymentId)
    if (!hint || !hint.dismissed || hint.reminder.documentId === null)
      return 'conflict'
    tx.update(documents)
      .set({ crossedHintDismissedAt: null })
      .where(eq(documents.id, hint.reminder.documentId))
      .run()
    return 'ok'
  })
}
