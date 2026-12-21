// Sums of stored payments (stage 2): worked out here, never by the
// provider, and never sent to it. The page gets the sum and the payments.
//
// What counts:
// - Only payments whose letter is outside the trash and not private. A
//   paid payment outlives its letter (documents/active.ts, #81); once the
//   letter is in the trash or deleted for good it is not part of a sum.
//   Payments of private letters are only counted (`privatePaymentsExcluded`).
// - "paid": status "bezahlt", with what was paid (a confirmed remainder,
//   else the amount; payments/remainder.ts paidAmount).
// - "open": status "offen" (at most one per case, so a reminder and the
//   invoice it replaced never add up), with what is still to pay
//   (payments/queries.ts payableAmounts).
// - Never: "ersetzt", "nicht_zu_bezahlen" and "altbestand" (counts as
//   settled; only counted in `legacyPaymentsExcluded`).
// - A transfer paying several payments at once ("Sammelzahlung") is not
//   added: each payment counts once, with its own amount.
// - One total per currency.
// The date that decides the period: the day it was paid, else its due
// date, else the letter's date (or arrival day).
import {
  maxSumPayments,
  type PaymentSumStatus,
  type QuestionLetter,
  type QuestionSumPayment,
  type QuestionSumTotal,
} from '@postfuchs/shared'
import { effectiveLetterDateSql } from '../calendar.js'
import type { openDatabase } from '../database.js'
import { activeDocument, visiblePayment } from '../documents/active.js'
import { payableAmounts } from '../payments/queries.js'
import { paidAmount } from '../payments/remainder.js'
import { fold } from './search.js'

type Sqlite = ReturnType<typeof openDatabase>['sqlite']

export interface SumRequest {
  status: PaymentSumStatus
  /** The cleaned hint; null: all senders. */
  senderHint: string | null
  senders: { senderId: number; name: string }[]
  period: { from: string | null; to: string | null } | null
}

export interface SumResult {
  status: PaymentSumStatus
  senderHint: string | null
  senders: { senderId: number; name: string }[]
  recipientMatched: boolean
  period: { from: string | null; to: string | null } | null
  totals: QuestionSumTotal[]
  paymentCount: number
  payments: QuestionSumPayment[]
  morePayments: number
  privatePaymentsExcluded: number
  legacyPaymentsExcluded: number
  /** Every letter whose payment is in the sum (also those not listed). */
  letterIds: number[]
}

type Row = {
  paymentId: number
  documentId: number
  status: 'bezahlt' | 'offen' | 'altbestand'
  amountCents: number
  remainderCents: number | null
  currency: string
  recipient: string
  private: 0 | 1
  senderId: number | null
  creditorId: number | null
  caseSenderId: number | null
  date: string
  dateKind: 'paid' | 'due' | 'letter'
  subject: string | null
  senderName: string | null
  letterDate: string | null
}

/** Compared without case, accents, spaces and punctuation. */
function compact(text: string) {
  return fold(text).replace(/[^\p{L}\p{N}]/gu, '')
}

const statusesOf: Record<PaymentSumStatus, string[]> = {
  paid: ['bezahlt'],
  open: ['offen'],
  all: ['bezahlt', 'offen'],
}

export function sumPayments(sqlite: Sqlite, request: SumRequest): SumResult {
  const letterDate = effectiveLetterDateSql('d.')
  // Read as well: "altbestand", only to count what was left out.
  const statuses = [...statusesOf[request.status], 'altbestand']
  const rows = sqlite
    .prepare<{ statuses: string; from: string | null; to: string | null }, Row>(
      `SELECT * FROM (
         SELECT p.id AS paymentId, p.document_id AS documentId, p.status,
           p.amount_cents AS amountCents, p.remainder_cents AS remainderCents,
           p.currency, p.recipient, d.source = 'privat' AS private,
           d.sender_id AS senderId, d.creditor_id AS creditorId,
           c.sender_id AS caseSenderId,
           CASE WHEN p.status = 'bezahlt' AND p.paid_at IS NOT NULL THEN p.paid_at
             WHEN p.due_date IS NOT NULL THEN p.due_date
             ELSE ${letterDate} END AS date,
           CASE WHEN p.status = 'bezahlt' AND p.paid_at IS NOT NULL THEN 'paid'
             WHEN p.due_date IS NOT NULL THEN 'due'
             ELSE 'letter' END AS dateKind,
           d.subject, s.name AS senderName, d.letter_date AS letterDate
         FROM ${visiblePayment} p
         JOIN ${activeDocument} d ON d.id = p.document_id
         JOIN "case" c ON c.id = p.case_id
         LEFT JOIN sender s ON s.id = d.sender_id
         WHERE p.status IN (SELECT value FROM json_each(@statuses))
       )
       WHERE (@from IS NULL OR date >= @from) AND (@to IS NULL OR date <= @to)
       ORDER BY date DESC, paymentId DESC`,
    )
    .all({
      statuses: JSON.stringify(statuses),
      from: request.period?.from ?? null,
      to: request.period?.to ?? null,
    })

  const senderIds = new Set(request.senders.map((sender) => sender.senderId))
  const wanted =
    request.senderHint === null ? null : compact(request.senderHint)
  let recipientMatched = false
  const matching = rows.filter((row) => {
    if (wanted === null) return true
    if (
      [row.senderId, row.creditorId, row.caseSenderId].some(
        (id) => id !== null && senderIds.has(id),
      )
    )
      return true
    if (wanted.length > 0 && compact(row.recipient).includes(wanted)) {
      if (row.private === 0 && row.status !== 'altbestand')
        recipientMatched = true
      return true
    }
    return false
  })

  let privatePaymentsExcluded = 0
  let legacyPaymentsExcluded = 0
  const included: Row[] = []
  for (const row of matching) {
    if (row.private === 1) {
      if (row.status !== 'altbestand') privatePaymentsExcluded++
    } else if (row.status === 'altbestand') legacyPaymentsExcluded++
    else included.push(row)
  }

  const open = payableAmounts(
    sqlite,
    included
      .filter((row) => row.status === 'offen')
      .map((row) => row.paymentId),
  )
  const amountOf = (row: Row) =>
    row.status === 'offen'
      ? (open.get(row.paymentId) ?? row.amountCents)
      : paidAmount(row)

  const totals = new Map<string, QuestionSumTotal>()
  for (const row of included) {
    const total = totals.get(row.currency) ?? {
      currency: row.currency,
      amountCents: 0,
      count: 0,
    }
    total.amountCents += amountOf(row)
    total.count++
    totals.set(row.currency, total)
  }

  const payments = included.slice(0, maxSumPayments).map((row) => {
    const letter: QuestionLetter = {
      documentId: row.documentId,
      subject: row.subject,
      senderName: row.senderName,
      letterDate: row.letterDate,
    }
    return {
      paymentId: row.paymentId,
      letter,
      recipient: row.recipient,
      amountCents: amountOf(row),
      currency: row.currency,
      status: row.status as 'bezahlt' | 'offen',
      date: row.date,
      dateKind: row.dateKind,
    }
  })

  return {
    status: request.status,
    senderHint: request.senderHint,
    senders: request.senders,
    recipientMatched,
    period: request.period,
    totals: [...totals.values()].sort((a, b) =>
      a.currency.localeCompare(b.currency),
    ),
    paymentCount: included.length,
    payments,
    morePayments: included.length - payments.length,
    privatePaymentsExcluded,
    legacyPaymentsExcluded,
    letterIds: [...new Set(included.map((row) => row.documentId))],
  }
}
