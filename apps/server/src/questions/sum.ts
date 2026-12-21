// Sums of stored payments (stage 2): worked out here, never by the
// provider, and never sent to it. The page gets the sum and the payments.
//
// A sum is never wider than the question. It is narrowed by:
// - the matched senders (`sender`), and by the content words of the
//   question that do not belong to the sender ("Strom"): only payments
//   whose letter matches them in the full-text index (`words`, or
//   `sender-and-words`);
// - only when the question names neither a sender nor anything else
//   (just "bezahlt", "2026" …) does it take all payments of the period
//   (`all`);
// - a sender or period the provider named but that cannot be used (no
//   sender matches, invalid dates) stops it: nothing is summed (`none`,
//   `unclear`).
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
// - Paid and open are never added up: a paid invoice and the open reminder
//   of the same claim would count twice. "all" gives both totals apart.
// - Never: "ersetzt", "nicht_zu_bezahlen" and "altbestand" (counts as
//   settled; only counted in `legacyPaymentsExcluded`).
// - A transfer paying several payments at once ("Sammelzahlung") is not
//   added: each payment counts once, with its own amount. Transfers whose
//   amount differs, and transfers without any payment (entered without a
//   letter: no letter to tell what they were for or whether they are
//   private), are only counted.
// - One total per currency.
// The date that decides the period: the day it was paid, else its due
// date, else the letter's date (or arrival day).
import {
  maxSumPayments,
  type PaymentSumStatus,
  type QuestionLetter,
  type QuestionSumPayment,
  type QuestionSumTotal,
  type sumBases,
} from '@postfuchs/shared'
import { effectiveLetterDateSql } from '../calendar.js'
import type { openDatabase } from '../database.js'
import { activeDocument, visiblePayment } from '../documents/active.js'
import { payableAmounts } from '../payments/queries.js'
import { paidAmount } from '../payments/remainder.js'
import { nameMatches } from './criteria.js'
import { fold, ftsQuery, questionWords, wordPattern } from './search.js'

type Sqlite = ReturnType<typeof openDatabase>['sqlite']

// Words of a question about a sum that say nothing about what was paid for:
// paying, amounts, totals and periods (compared folded, like questionWords).
const sumFillerWords = new Set(
  // German
  (
    'bezahlt bezahlte bezahlten bezahlen bezahle gezahlt gezahlte zahlen ' +
    'zahle zahlung zahlungen uberwiesen uberweisung uberweisungen ' +
    'ausgegeben ausgaben kosten gekostet insgesamt summe gesamt gesamte ' +
    'betrag betrage euro eur geld wieviel viele jahr jahres jahre jahren ' +
    'monat monate monaten monats quartal woche wochen tag tage letzten ' +
    'letztes letzte letzter letztem diesem dieses diese dieser vergangenen ' +
    'vergangenes vergangene bisher seit heute offen offene offenen offener ' +
    'alle alles noch zusammen ' +
    'januar februar marz maerz april mai juni juli august september ' +
    'oktober november dezember ' +
    // English
    'paid pay payed pays paying spent spend owe owed open total sum amount ' +
    'amounts money year years month months week last this so far all ' +
    'altogether january february march june july october december'
  ).split(' '),
)

/**
 * The words of the question that name what was paid for: without stop
 * words, words of paying and periods, numbers (years, amounts) and words
 * of the sender.
 */
export function contentWords(
  question: string,
  senderNames: readonly string[],
): string[] {
  const senderWords = new Set(
    senderNames.flatMap((name) =>
      [...fold(name).matchAll(wordPattern)].map(([word]) => word),
    ),
  )
  return questionWords(question).filter(
    (word) =>
      !sumFillerWords.has(word) &&
      !/^\p{N}+$/u.test(word) &&
      !senderWords.has(word),
  )
}

export interface SumRequest {
  status: PaymentSumStatus
  /** The cleaned hint; null: all senders. */
  senderHint: string | null
  senders: { senderId: number; name: string }[]
  period: { from: string | null; to: string | null } | null
  /** The content words of the question (contentWords). */
  words: readonly string[]
  /** What the provider named but could not be used. */
  rejected: readonly ('sender' | 'period')[]
}

type Basis = (typeof sumBases)[number]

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
  basis: Basis
  words: string[]
  unclear: ('sender' | 'period')[]
  paidTotals: QuestionSumTotal[]
  openTotals: QuestionSumTotal[]
  transfersWithoutLetterNotCounted: number
  transfersWithDifferentAmount: number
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
  transferId: number | null
  date: string
  dateKind: 'paid' | 'due' | 'letter'
  subject: string | null
  senderName: string | null
  letterDate: string | null
}

const statusesOf: Record<PaymentSumStatus, string[]> = {
  paid: ['bezahlt'],
  open: ['offen'],
  all: ['bezahlt', 'offen'],
}

/** Nothing summed: the question was not clear enough. */
function nothing(request: SumRequest, unclear: SumResult['unclear']) {
  return {
    status: request.status,
    senderHint: request.senderHint,
    senders: request.senders,
    recipientMatched: false,
    period: request.period,
    totals: [],
    paymentCount: 0,
    payments: [],
    morePayments: 0,
    privatePaymentsExcluded: 0,
    legacyPaymentsExcluded: 0,
    basis: 'none' as const,
    words: [...request.words],
    unclear,
    paidTotals: [],
    openTotals: [],
    transfersWithoutLetterNotCounted: 0,
    transfersWithDifferentAmount: 0,
    letterIds: [],
  } satisfies SumResult
}

function totalsOf(rows: Row[], amountOf: (row: Row) => number) {
  const totals = new Map<string, QuestionSumTotal>()
  for (const row of rows) {
    const total = totals.get(row.currency) ?? {
      currency: row.currency,
      amountCents: 0,
      count: 0,
    }
    total.amountCents += amountOf(row)
    total.count++
    totals.set(row.currency, total)
  }
  return [...totals.values()].sort((a, b) =>
    a.currency.localeCompare(b.currency),
  )
}

export function sumPayments(sqlite: Sqlite, request: SumRequest): SumResult {
  if (request.rejected.length > 0)
    return nothing(request, [...request.rejected])
  const letterDate = effectiveLetterDateSql('d.')
  const words = [...request.words]
  // Read as well: "altbestand", only to count what was left out.
  const statuses = [...statusesOf[request.status], 'altbestand']
  const rows = sqlite
    .prepare<
      {
        statuses: string
        from: string | null
        to: string | null
        match: string | null
      },
      Row
    >(
      `SELECT * FROM (
         SELECT p.id AS paymentId, p.document_id AS documentId, p.status,
           p.amount_cents AS amountCents, p.remainder_cents AS remainderCents,
           p.currency, p.recipient, d.source = 'privat' AS private,
           d.sender_id AS senderId, d.creditor_id AS creditorId,
           c.sender_id AS caseSenderId, p.transfer_id AS transferId,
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
           -- Only letters matching the content words, if there are any.
           AND (@match IS NULL OR d.id IN (
             SELECT rowid FROM document_fts WHERE document_fts MATCH @match))
       )
       WHERE (@from IS NULL OR date >= @from) AND (@to IS NULL OR date <= @to)
       ORDER BY date DESC, paymentId DESC`,
    )
    .all({
      statuses: JSON.stringify(statuses),
      from: request.period?.from ?? null,
      to: request.period?.to ?? null,
      match: words.length > 0 ? ftsQuery(words) : null,
    })

  const hint = request.senderHint
  const senderIds = new Set(request.senders.map((sender) => sender.senderId))
  let recipientMatched = false
  const matching = rows.filter((row) => {
    if (hint === null) return true
    if (
      [row.senderId, row.creditorId, row.caseSenderId].some(
        (id) => id !== null && senderIds.has(id),
      )
    )
      return true
    if (nameMatches(row.recipient, hint)) {
      if (row.private === 0 && row.status !== 'altbestand')
        recipientMatched = true
      return true
    }
    return false
  })
  // A sender was named but nothing of the household fits it: rather ask
  // again than sum something else. Checked apart from the words and the
  // period, so "nothing paid then" is not taken for this.
  if (
    hint !== null &&
    request.senders.length === 0 &&
    !recipientMatched &&
    !anyRecipient(sqlite, hint)
  )
    return nothing(request, ['sender'])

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

  const paidTotals = totalsOf(
    included.filter((row) => row.status === 'bezahlt'),
    amountOf,
  )
  const openTotals = totalsOf(
    included.filter((row) => row.status === 'offen'),
    amountOf,
  )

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

  const basis: Basis =
    hint !== null
      ? words.length > 0
        ? 'sender-and-words'
        : 'sender'
      : words.length > 0
        ? 'words'
        : 'all'

  return {
    status: request.status,
    senderHint: hint,
    senders: request.senders,
    recipientMatched,
    period: request.period,
    // Paid and open never add up (see above).
    totals:
      request.status === 'all'
        ? []
        : request.status === 'paid'
          ? paidTotals
          : openTotals,
    paymentCount: included.length,
    payments,
    morePayments: included.length - payments.length,
    privatePaymentsExcluded,
    legacyPaymentsExcluded,
    basis,
    words,
    unclear: [],
    paidTotals,
    openTotals,
    transfersWithoutLetterNotCounted:
      request.status === 'open'
        ? 0
        : transfersWithoutLetter(sqlite, request, senderIds),
    transfersWithDifferentAmount: differingTransfers(
      sqlite,
      included.flatMap((row) =>
        row.status === 'bezahlt' && row.transferId !== null
          ? [row.transferId]
          : [],
      ),
    ),
    letterIds: [...new Set(included.map((row) => row.documentId))],
  }
}

/** Whether any payment's recipient fits the hint (any status, any time). */
function anyRecipient(sqlite: Sqlite, hint: string) {
  const recipients = sqlite
    .prepare<[], string>(
      `SELECT DISTINCT p.recipient FROM ${visiblePayment} p
       JOIN ${activeDocument} d ON d.id = p.document_id
       WHERE d.source <> 'privat'`,
    )
    .pluck()
    .all()
  return recipients.some((recipient) => nameMatches(recipient, hint))
}

/**
 * Transfers entered without any payment, paid in the period (an unknown
 * day counts only without a period), of the matched senders if a sender
 * was named. Not summed: there is no letter to tell what they were for or
 * whether they are private.
 */
function transfersWithoutLetter(
  sqlite: Sqlite,
  request: SumRequest,
  senderIds: Set<number>,
) {
  return sqlite
    .prepare<
      {
        from: string | null
        to: string | null
        bySender: 0 | 1
        senders: string
      },
      number
    >(
      `SELECT count(*) FROM transfer t
       WHERE NOT EXISTS (SELECT 1 FROM ${visiblePayment} x WHERE x.transfer_id = t.id)
         AND (@from IS NULL OR t.paid_at >= @from)
         AND (@to IS NULL OR t.paid_at <= @to)
         AND (@bySender = 0
           OR t.sender_id IN (SELECT value FROM json_each(@senders)))`,
    )
    .pluck()
    .get({
      from: request.period?.from ?? null,
      to: request.period?.to ?? null,
      bySender: request.senderHint === null ? 0 : 1,
      senders: JSON.stringify([...senderIds]),
    })!
}

/** Transfers whose amount differs from what all their payments paid. */
function differingTransfers(sqlite: Sqlite, transferIds: number[]) {
  if (transferIds.length === 0) return 0
  const rows = sqlite
    .prepare<[string], { amountCents: number; currency: string; paid: string }>(
      `SELECT t.amount_cents AS amountCents, t.currency,
         json_group_array(json_object('amountCents', x.amount_cents,
           'remainderCents', x.remainder_cents, 'currency', x.currency)) AS paid
       FROM transfer t JOIN ${visiblePayment} x ON x.transfer_id = t.id
       WHERE t.id IN (SELECT value FROM json_each(?))
       GROUP BY t.id`,
    )
    .all(JSON.stringify([...new Set(transferIds)]))
  return rows.filter((row) => {
    const paid = JSON.parse(row.paid) as {
      amountCents: number
      remainderCents: number | null
      currency: string
    }[]
    return (
      paid.some((payment) => payment.currency !== row.currency) ||
      paid.reduce((sum, payment) => sum + paidAmount(payment), 0) !==
        row.amountCents
    )
  }).length
}
