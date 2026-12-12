// Reading transfers (#93): what each one covers and how it is mentioned at
// payments. PostFuchs never splits the amount of a transfer: assigned is the
// sum of what its payments paid, the difference is only ever computed here.
import { maxPaymentBatch, type TransferRef } from '@postfuchs/shared'
import { normalizeReference } from '../analysis/conversions.js'
import type { openDatabase } from '../database.js'
import { effectiveLetterDateSql, localToday } from '../calendar.js'
import { activeDocument, visiblePayment } from '../documents/active.js'

type Sqlite = ReturnType<typeof openDatabase>['sqlite']

export type TransferRow = TransferRef & {
  /** The payee: see transferSenderSql. */
  senderId: number
  /** The year counts by this day: see transferDateSql. */
  date: string
  /** The one account of its payments, if they name one. */
  iban: string | null
  /**
   * Who the covered claims belong to (the creditor a collector writes for,
   * #19, else the sender); null without payments or with several owners.
   */
  claimOwnerId: number | null
}

/** The payments of transfer `alias`, with their letter (also in the trash). */
const membersOf = (alias: string) => `${visiblePayment} m
  LEFT JOIN ${activeDocument} md ON md.id = m.document_id
  JOIN "case" mc ON mc.id = m.case_id
  WHERE m.transfer_id = ${alias}.id`

/**
 * Who a transfer went to: the one sender of its payments, so it follows a
 * letter that moves to another sender (splitting, a correction by hand);
 * without payments, or while they have several senders, the sender it was
 * entered for.
 */
export const transferSenderSql = (alias: string) => `coalesce(
  (SELECT CASE WHEN count(DISTINCT x.sender) = 1 THEN min(x.sender) END
     FROM (SELECT coalesce(md.sender_id, m.deleted_letter_sender_id,
       mc.sender_id) AS sender FROM ${membersOf(alias)}) x),
  ${alias}.sender_id)`

/**
 * The day a transfer counts for (yearly sums, order): its payment date;
 * without one the newest letter date of its payments, as for a payment paid
 * without a date; else (null here) the day it was entered, see transferRows.
 */
const transferDateSql = (alias: string) => `coalesce(${alias}.paid_at,
  (SELECT max(coalesce(${effectiveLetterDateSql('md.')},
     m.deleted_letter_date)) FROM ${membersOf(alias)}))`

/**
 * What a paid payment paid: a confirmed remainder (#35), else its amount.
 * The same rule as paidAmount in remainder.ts, in SQL.
 */
export const paidCentsSql = (alias: string) =>
  `coalesce(${alias}.remainder_cents, ${alias}.amount_cents)`

/** All transfers with their assigned sum, by id. */
export function transferRows(sqlite: Sqlite, where = '', ...params: number[]) {
  return new Map(
    sqlite
      .prepare<
        number[],
        Omit<TransferRow, 'unassignedCents' | 'date'> & {
          date: string | null
          createdAt: string
        }
      >(
        // Covered payments are always paid, and paid payments stay visible
        // also once their letter is gone (#81): nothing is left out here.
        `SELECT t.id, t.amount_cents AS amountCents, t.currency,
           t.paid_at AS paidAt, t.note, ${transferSenderSql('t')} AS senderId,
           ${transferDateSql('t')} AS date, t.created_at AS createdAt,
           coalesce(t.iban, (SELECT min(m.iban) FROM ${membersOf('t')}
              AND m.iban IS NOT NULL AND m.iban <> '')) AS iban,
           (SELECT CASE WHEN count(DISTINCT x.owner) = 1 THEN min(x.owner) END
              FROM (SELECT coalesce(md.creditor_id, m.deleted_letter_creditor_id,
                md.sender_id, m.deleted_letter_sender_id, mc.sender_id) AS owner
                FROM ${membersOf('t')}) x) AS claimOwnerId,
           count(p.id) AS paymentCount,
           coalesce(sum(${paidCentsSql('p')}), 0) AS assignedCents
         FROM transfer t
         LEFT JOIN ${visiblePayment} p ON p.transfer_id = t.id
         ${where}
         GROUP BY t.id`,
      )
      .all(...params)
      .map(({ createdAt, ...row }): [number, TransferRow] => [
        row.id,
        {
          ...row,
          // Entered at (UTC, "YYYY-MM-DD HH:MM:SS.SSS"): that calendar day.
          date:
            row.date ?? localToday(new Date(`${createdAt.replace(' ', 'T')}Z`)),
          unassignedCents: row.amountCents - row.assignedCents,
        },
      ]),
  )
}

export function transferRef(row: TransferRow): TransferRef {
  return {
    id: row.id,
    amountCents: row.amountCents,
    currency: row.currency,
    paidAt: row.paidAt,
    note: row.note,
    assignedCents: row.assignedCents,
    unassignedCents: row.unassignedCents,
    paymentCount: row.paymentCount,
  }
}

/** Invoice numbers shorter than this say too little to match a note. */
const minInvoiceLength = 4

/**
 * Transfers an open payment may already be paid by: to the payment's sender
 * (one transfer, one payee: also the same owner of the claim and a fitting
 * account, as assigning demands), in its currency, with an amount
 * not assigned yet that equals what the payment asks for (also its
 * principal), or with a note naming its invoice number. Once everything of
 * a transfer is assigned, it matches nothing any more.
 */
export function possibleTransfers(
  payment: {
    status: string
    /** The letter's own sender, never one inherited from its case. */
    documentSenderId: number | null
    ownerId: number | null
    iban: string | null
    currency: string
    amountCents: number
    principalCents: number | null
    invoiceNumber: string | null
  },
  payableCents: number,
  transfers: Iterable<TransferRow>,
): TransferRef[] {
  if (payment.status !== 'offen') return []
  const invoice = normalizeReference(payment.invoiceNumber)
  const amounts = [payableCents, payment.amountCents, payment.principalCents]
  return [...transfers]
    .filter(
      (transfer) =>
        transfer.senderId === payment.documentSenderId &&
        // A full transfer takes no more payments (see assignToTransfer).
        transfer.paymentCount < maxPaymentBatch &&
        // Covered claims of several owners: nothing more fits (onePayee).
        (transfer.paymentCount === 0 ||
          transfer.claimOwnerId === payment.ownerId) &&
        (!payment.iban || !transfer.iban || transfer.iban === payment.iban) &&
        transfer.currency === payment.currency &&
        transfer.unassignedCents > 0 &&
        (amounts.includes(transfer.unassignedCents) ||
          (invoice.length >= minInvoiceLength &&
            normalizeReference(transfer.note).includes(invoice))),
    )
    .map(transferRef)
}
