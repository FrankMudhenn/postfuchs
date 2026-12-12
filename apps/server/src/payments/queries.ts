import {
  type AgendaEntry,
  defaultPaymentSort,
  legacyPaymentStatus,
  paymentFields,
  paymentUserFields,
  type PaymentUserField,
  settledPaymentStatuses,
  type ConfirmedRemainder,
  type CrossedReminderHint,
  type PaidInCase,
  type PaymentDeferral,
  type PaymentDetail,
  type PaymentListItem,
  type PaymentListResponse,
  type PaymentSort,
  type SettledPaymentRef,
  type SettledPaymentStatus,
  paymentListQuerySchema,
  paymentSettleSchema,
} from '@postfuchs/shared'
import { and, eq, inArray } from 'drizzle-orm'
import type { z } from 'zod'
import { refreshCase } from '../analysis/cases.js'
import { accountLabelSql } from '../auth/accounts.js'
import { normalizeReference } from '../analysis/conversions.js'
import type { openDatabase } from '../database.js'
import { payments, transfers as transferTable } from '../db/schema.js'
import { taskBoard, toTaskItem, type BoardTask } from '../tasks/board.js'
import { ibanTrust, ibanWarning, type IbanTrust } from '../senders/ibans.js'
import {
  activeDocument,
  activeDocuments,
  visiblePayment,
} from '../documents/active.js'
import { pageLimitHeldSql } from '../documents/page-limit.js'
import {
  assessReminder,
  paidAmount,
  type RemainderPayment,
} from './remainder.js'
import { letterDateState, storedUncertain } from '../uncertain-fields.js'
import { paymentStamps } from './stamp.js'
import { crossedReminderHints, type CrossedHint } from './crossed.js'
import {
  endDeferralsOnSettle,
  paymentDeferrals,
  restoreDeferralsOnReopen,
} from './deferrals.js'
import {
  effectiveLetterDateSql,
  localToday,
  settledOnSql,
  sureLetterDateSql,
} from '../calendar.js'
import {
  recordTransferInHistory,
  transferHistoryText,
} from './transfer-history.js'
import {
  possibleTransfers,
  transferRef,
  transferRows,
  type TransferRow,
} from './transfer-refs.js'

type Database = ReturnType<typeof openDatabase>
type Sqlite = Database['sqlite']
type ListQuery = z.output<typeof paymentListQuerySchema>
type Settle = z.output<typeof paymentSettleSchema>

const settledList = settledPaymentStatuses
  .map((status) => `'${status}'`)
  .join(',')

// Letter date when known, otherwise the day the scan arrived; used to filter
// and to sort by letter date. A paid payment whose letter was deleted (#81)
// keeps a copy of these details.
const letterDateSql = `coalesce(${effectiveLetterDateSql()}, p.deleted_letter_date)`
// The sender of the letter, or of its case when the letter has none.
const senderSql = `coalesce(d.sender_id, p.deleted_letter_sender_id, c.sender_id)`
const invoiceSql = `coalesce(d.invoice_number, p.deleted_letter_invoice_number, c.invoice_number)`
// The creditor a collector's letter names (#19), also once it was deleted.
const creditorSql = `coalesce(d.creditor_id, p.deleted_letter_creditor_id)`
// The letter's own type and invoice number, also once it was deleted.
const docTypeSql = `CASE WHEN d.id IS NULL THEN p.deleted_letter_doc_type ELSE d.doc_type END`
const letterInvoiceSql = `CASE WHEN d.id IS NULL THEN p.deleted_letter_invoice_number ELSE d.invoice_number END`
// A remainder confirmed by opening a crossed reminder in another case (#122).
const confirmedElsewhereSql = `(p.crossed_opened_at IS NOT NULL AND p.remainder_confirmed_at = p.crossed_opened_at AND p.crossed_opened_case_id IS NOT p.case_id)`
export const crossedOpenedSql = `p.crossed_opened_at IS NOT NULL AND p.crossed_opened_case_id = p.case_id AND p.status IN ('offen', 'ersetzt')`
// Visible payments with their letter, which is missing once it was deleted.
// Without its letter (#81) a payment has no arrival day; the copied letter
// date stands in (receivedAt below).
const paymentsWithLetter = `FROM ${visiblePayment} p
  LEFT JOIN ${activeDocument} d ON d.id = p.document_id
  JOIN "case" c ON c.id = p.case_id`

type Row = {
  id: number
  status: PaymentListItem['status']
  amountCents: number
  principalCents: number | null
  currency: string
  recipient: string
  iban: string | null
  invalidIban: string | null
  referenceText: string | null
  dueDate: string | null
  dunningLevel: number
  documentId: number | null
  letterDeletedAt: string | null
  letterInTrash: 0 | 1
  caseId: number
  letterDate: string | null
  receivedAt: string
  senderId: number | null
  /** Who the claim belongs to: the creditor a collector writes for (#19), else the sender. */
  ownerId: number | null
  /** Written on a creditor's behalf: a reminder of the creditor's claim. */
  onBehalf: number
  senderName: string | null
  documentSenderId: number | null
  occasion: string | null
  paidAt: string | null
  settledAt: string | null
  settledBy: string | null
  note: string | null
  invoiceNumber: string | null
  fileNumber: string | null
  uncertainFields: string
  /** 1 if the analysis put the arrival day in for the letter date (#90). */
  letterDateFromArrival: number | null
  docType: string | null
  /** The letter's own invoice number, without the case's. */
  letterInvoiceNumber: string | null
  /** The letter date, or the day the letter arrived (also the sort key). */
  effectiveDate: string
  /** The letter date read with certainty (see sureLetterDateSql). */
  sureLetterDate: string | null
  remainderCents: number | null
  remainderBasisCents: number | null
  remainderConfirmedAt: string | null
  remainderConfirmedBy: string | null
  crossedOpened: 0 | 1
  confirmedElsewhere: 0 | 1
  /** Other payments in the same case. */
  caseOthers: number
  /** The transfer that paid it (#93). */
  transferId: number | null
  /** Added by the user, or found by the analysis (#118). */
  origin: 'ai' | 'user'
  /** JSON list of the fields the user set or confirmed by hand (#118). */
  userFields: string
  /** 1 if the user typed or changed the account by hand (#118). */
  ibanByHand: number
}

/** The fields of a payment the user set or confirmed by hand (#118). */
export function handFields(
  row: Pick<Row, 'origin' | 'userFields'>,
): PaymentUserField[] {
  if (row.origin === 'user') return [...paymentUserFields]
  const stored = storedUncertain(row.userFields)
  return paymentUserFields.filter((field) => stored.includes(field))
}

const selectRows = (extra = '') => `
  SELECT p.id, p.status, p.amount_cents AS amountCents,
    p.principal_cents AS principalCents, p.currency, p.recipient, p.iban,
    p.invalid_iban AS invalidIban, p.reference_text AS referenceText,
    p.due_date AS dueDate, p.dunning_level AS dunningLevel,
    d.id AS documentId,
    CASE WHEN d.id IS NULL THEN p.letter_deleted_at END AS letterDeletedAt,
    (d.id IS NULL AND p.document_id IS NOT NULL) AS letterInTrash,
    p.case_id AS caseId,
    CASE WHEN d.id IS NULL THEN p.deleted_letter_date ELSE d.letter_date END
      AS letterDate,
    coalesce(d.received_at, p.deleted_letter_date) AS receivedAt,
    ${senderSql} AS senderId, s.name AS senderName,
    coalesce(${creditorSql}, ${senderSql}) AS ownerId,
    (${creditorSql} IS NOT NULL) AS onBehalf,
    d.sender_id AS documentSenderId,
    CASE WHEN d.id IS NULL THEN coalesce(p.deleted_letter_occasion, c.title)
      ELSE coalesce(d.summary, d.subject, c.title) END AS occasion,
    p.paid_at AS paidAt, p.settled_at AS settledAt,
    ${accountLabelSql('a')} AS settledBy, p.note,
    ${invoiceSql} AS invoiceNumber,
    coalesce(d.file_number, c.file_number) AS fileNumber,
    coalesce(d.uncertain_fields, '[]') AS uncertainFields, ${docTypeSql} AS docType,
    d.letter_date_from_arrival AS letterDateFromArrival,
    ${letterInvoiceSql} AS letterInvoiceNumber,
    ${letterDateSql} AS effectiveDate,
    ${sureLetterDateSql()} AS sureLetterDate,
    p.remainder_cents AS remainderCents,
    p.remainder_basis_cents AS remainderBasisCents,
    p.remainder_confirmed_at AS remainderConfirmedAt,
    ${accountLabelSql('r')} AS remainderConfirmedBy,
    (${crossedOpenedSql}) AS crossedOpened,
    ${confirmedElsewhereSql} AS confirmedElsewhere,
    (SELECT count(*) FROM ${visiblePayment} o
      WHERE o.case_id = p.case_id AND o.id <> p.id) AS caseOthers,
    p.transfer_id AS transferId,
    p.origin, p.user_fields AS userFields, p.iban_by_hand AS ibanByHand${extra}
  ${paymentsWithLetter}
  LEFT JOIN sender s ON s.id = ${senderSql}
  LEFT JOIN user_account a ON a.id = p.paid_by_account_id
  LEFT JOIN user_account r ON r.id = p.remainder_confirmed_by_account_id`

type SettledRow = RemainderPayment &
  Pick<
    Row,
    | 'documentId'
    | 'ownerId'
    | 'invoiceNumber'
    | 'fileNumber'
    | 'referenceText'
    | 'paidAt'
    | 'settledAt'
  > & {
    status: SettledPaymentStatus
    caseStart: string
    transfer: SettledPaymentRef['transfer']
  }

const closedStatus = `p.status IN (${settledList}, '${legacyPaymentStatus}')`

/** Settled payments in history order, shared with the crossed hints of one response. */
export function paymentHistory(
  sqlite: Sqlite,
  view: ListQuery['ansicht'] = 'offen',
) {
  const transfers = transferRows(sqlite)
  const includeLegacy = view === 'erledigt'
  // Date of the case's oldest letter with a payment.
  const caseStart = `, (SELECT min(coalesce(${effectiveLetterDateSql('d2.')},
        p2.deleted_letter_date))
      FROM ${visiblePayment} p2
      LEFT JOIN ${activeDocument} d2 ON d2.id = p2.document_id
      WHERE p2.case_id = p.case_id) AS caseStart`
  const rows = sqlite
    .prepare<[], Row & { caseStart: string }>(
      `${selectRows(caseStart)}
       WHERE ${includeLegacy ? closedStatus : `p.status IN (${settledList})`}
       ORDER BY ${settledOnSql()} DESC, p.id DESC`,
    )
    .all()
  const settled = rows.flatMap((row): SettledRow[] => {
    // Letters from "Altbestand" belong in the closed list only.
    if (row.status !== 'bezahlt' && row.status !== 'nicht_zu_bezahlen')
      return []
    const transfer =
      row.transferId === null ? undefined : transfers.get(row.transferId)
    return [
      {
        ...asReminder(row),
        status: row.status,
        documentId: row.documentId,
        ownerId: row.ownerId,
        invoiceNumber: row.invoiceNumber,
        fileNumber: row.fileNumber,
        referenceText: row.referenceText,
        paidAt: row.paidAt,
        settledAt: row.settledAt,
        caseStart: row.caseStart,
        transfer: transfer ? transferRef(transfer) : undefined,
      },
    ]
  })
  return { closed: includeLegacy ? rows : [], settled, transfers }
}

/**
 * Settled payments grouped by case and by claim owner, newest first as
 * paymentHistory orders them. Every rule below compares a payment only with
 * payments of its own case or of its own claim owner, so looking into its
 * group gives the same result in the same order as scanning the whole
 * history, without comparing every open payment with every settled one
 * (#162).
 */
type SettledGroups = {
  byCase: Map<number, SettledRow[]>
  byOwner: Map<number, SettledRow[]>
}

/** Open payments by claim owner, in the order of the query. */
type OpenByOwner = Map<number, Row[]>

function groupBy<T>(rows: readonly T[], key: (row: T) => number | null) {
  const groups = new Map<number, T[]>()
  for (const row of rows) {
    const value = key(row)
    if (value === null) continue
    const group = groups.get(value)
    if (group) group.push(row)
    else groups.set(value, [row])
  }
  return groups
}

function groupSettled(rows: SettledRow[]): SettledGroups {
  return {
    byCase: groupBy(rows, ({ caseId }) => caseId),
    byOwner: groupBy(rows, ({ ownerId }) => ownerId),
  }
}

function groupOpen(rows: Row[]): OpenByOwner {
  return groupBy(rows, ({ ownerId }) => ownerId)
}

function reference(row: SettledRow): SettledPaymentRef {
  return {
    paymentId: row.id,
    documentId: row.documentId,
    status: row.status,
    amountCents: row.amountCents,
    currency: row.currency,
    paidAt: row.paidAt,
    settledAt: row.settledAt,
    paidCents: row.status === 'bezahlt' ? paidAmount(row) : row.amountCents,
    ...(row.transfer ? { transfer: row.transfer } : {}),
  }
}

export function crossedHintResponses(
  sqlite: Sqlite,
  hints: readonly CrossedHint[],
  history?: ReturnType<typeof paymentHistory>,
): CrossedReminderHint[] {
  if (hints.length === 0) return []
  const paidById = new Map(
    (history ?? paymentHistory(sqlite)).settled.map((row) => [row.id, row]),
  )
  const letterDate = sqlite.prepare<[number], { letterDate: string | null }>(
    `SELECT letter_date AS letterDate FROM ${activeDocument} WHERE id = ?`,
  )
  return hints.flatMap(
    ({ reminder, paid, paidCents, remainderCents, dismissed }) => {
      if (reminder.documentId === null) return []
      const letter = letterDate.get(reminder.documentId)
      if (!letter) return []
      return [
        {
          reminderPaymentId: reminder.id,
          documentId: reminder.documentId,
          letterDate: letter.letterDate,
          amountCents: reminder.amountCents,
          currency: reminder.currency,
          paidCents,
          remainderCents,
          invoiceNumberMatches:
            reminder.normalizedInvoice !== '' &&
            paid.some(
              (payment) =>
                payment.normalizedInvoice === reminder.normalizedInvoice,
            ),
          dismissed,
          paid: paid.flatMap(({ id }) => {
            const row = paidById.get(id)
            return row ? [reference(row)] : []
          }),
        },
      ]
    },
  )
}

/** The crossed reminder hints for "Zu erledigen", without dismissed ones. */
export function listCrossedHintResponses(
  database: Database,
  history: ReturnType<typeof paymentHistory>,
) {
  return crossedHintResponses(
    database.sqlite,
    crossedReminderHints(database).filter(({ dismissed }) => !dismissed),
    history,
  )
}

/** The payment as the remainder rules see it (see remainder.ts). */
function asReminder(row: Row): RemainderPayment {
  return {
    id: row.id,
    caseId: row.caseId,
    status: row.status,
    amountCents: row.amountCents,
    principalCents: row.principalCents,
    currency: row.currency,
    reminder:
      row.docType === 'mahnung' ||
      row.dunningLevel > 0 ||
      Boolean(row.onBehalf),
    normalizedInvoice: normalizeReference(row.letterInvoiceNumber),
    remainderCents: row.remainderCents,
    remainderBasisCents: row.remainderBasisCents,
    sureLetterDate: row.sureLetterDate,
    confirmedElsewhere: row.confirmedElsewhere === 1,
  }
}

/**
 * What already was paid in the payment's case, the suggested remainder and
 * the user's confirmation of it (#35).
 */
function remainderOf(row: Row, settled: SettledGroups) {
  // Only paid payments of the same case count (assessReminder).
  const reminder = asReminder(row)
  const assessment = assessReminder(
    reminder,
    settled.byCase.get(row.caseId) ?? [],
  )
  // Only a reminder gets the hint; another letter that reopened a paid
  // case keeps the warning "Wieder offen".
  const paidInCase: PaidInCase | null =
    assessment.paid.length === 0 || !reminder.reminder
      ? null
      : {
          paidCents: assessment.paidCents,
          payments: assessment.paid.map(reference),
          suggestedRemainderCents: assessment.suggestedRemainderCents,
          invoiceNumberMatches: assessment.invoiceNumberMatches,
        }
  const remainder: ConfirmedRemainder | null =
    row.status === 'offen' &&
    row.remainderCents !== null &&
    row.remainderBasisCents !== null &&
    row.remainderConfirmedAt !== null
      ? {
          remainderCents: row.remainderCents,
          basisCents: row.remainderBasisCents,
          confirmedAt: row.remainderConfirmedAt,
          confirmedBy: row.remainderConfirmedBy,
          current: assessment.confirmationCurrent,
        }
      : null
  return { payableCents: assessment.payableCents, paidInCase, remainder }
}

/**
 * A reminder without invoice number that stands alone in its case (the
 * analysis could not put it into one paid claim): paid payments of the same sender in other cases whose
 * amount or principal it repeats, not dated after it (as in matchByAmount).
 */
function relatedPaid(row: Row, settled: SettledGroups) {
  if (
    row.status !== 'offen' ||
    row.docType !== 'mahnung' ||
    row.ownerId === null ||
    // A reminder the analysis put into a claim belongs to that claim.
    row.caseOthers > 0 ||
    // A reminder naming its invoice was assigned by that number.
    normalizeReference(row.letterInvoiceNumber) !== ''
  )
    return []
  const amounts = [row.amountCents, row.principalCents]
  return (settled.byOwner.get(row.ownerId) ?? []).filter(
    (other) =>
      other.status === 'bezahlt' &&
      other.caseId !== row.caseId &&
      other.ownerId === row.ownerId &&
      other.currency === row.currency &&
      // As in matchByAmount: the claim (the case's oldest letter) must not
      // be younger than the reminder.
      other.caseStart <= row.effectiveDate &&
      (amounts.includes(other.amountCents) ||
        (other.principalCents !== null &&
          amounts.includes(other.principalCents))),
  )
}

/**
 * Hints for an open payment: the latest settled payment of its case (the
 * case was reopened by a newer letter), paid payments of the same sender
 * with the same invoice number, or the same amount and payment reference,
 * and paid claims a reminder without invoice number may belong to.
 */
function hints(row: Row, settled: SettledGroups) {
  if (row.status !== 'offen')
    return { reopenedAfter: null, duplicates: [], relatedPaid: [] }
  const previous = settled.byCase
    .get(row.caseId)
    ?.find((other) => other.currency === row.currency)
  const invoice = normalizeReference(row.invoiceNumber)
  const text = normalizeReference(row.referenceText)
  const file = normalizeReference(row.fileNumber)
  // A duplicate always has the same claim owner (see below).
  const sameOwner =
    row.ownerId === null ? [] : (settled.byOwner.get(row.ownerId) ?? [])
  const duplicates = sameOwner.filter(
    (other) =>
      other.id !== row.id &&
      // Earlier payments of the same case are the case's history, not a
      // second claim: the reopened case already names the latest one.
      other.caseId !== row.caseId &&
      row.ownerId !== null &&
      other.ownerId === row.ownerId &&
      ((other.status === 'bezahlt' &&
        ((invoice !== '' &&
          normalizeReference(other.invoiceNumber) === invoice) ||
          (text !== '' &&
            other.amountCents === row.amountCents &&
            other.currency === row.currency &&
            normalizeReference(other.referenceText) === text))) ||
        // The same amount under the same file number without anything that
        // tells the claims apart (#75): perhaps paid already, perhaps the
        // same claim of another period, also when it was marked as nothing
        // to pay (e.g. direct debit). Open, with this hint.
        (file !== '' &&
          normalizeReference(other.fileNumber) === file &&
          other.amountCents === row.amountCents &&
          other.currency === row.currency &&
          (invoice === '' ||
            normalizeReference(other.invoiceNumber) === '' ||
            normalizeReference(other.invoiceNumber) === invoice))),
  )
  const shown = new Set(duplicates.map(({ id }) => id))
  return {
    reopenedAfter: previous ? reference(previous) : null,
    duplicates: duplicates.map(reference),
    relatedPaid: relatedPaid(row, settled)
      .filter(({ id }) => !shown.has(id))
      .map(reference),
  }
}

function isOverdue(
  row: { status: string; dueDate: string | null },
  today: string,
) {
  return row.status === 'offen' && row.dueDate !== null && row.dueDate < today
}

type RemainderOf = (row: Row) => ReturnType<typeof remainderOf>

/**
 * Other open payments of the same sender under the same file number, in
 * other cases, unless two different invoice numbers tell them apart (#75).
 */
function sameFileOpen(row: Row, open: OpenByOwner, remainder: RemainderOf) {
  const file = normalizeReference(row.fileNumber)
  const invoice = normalizeReference(row.invoiceNumber)
  if (row.status !== 'offen' || row.ownerId === null) return []
  return (
    (open.get(row.ownerId) ?? [])
      .filter(
        (other) =>
          other.id !== row.id &&
          other.caseId !== row.caseId &&
          other.ownerId === row.ownerId &&
          ((file !== '' && normalizeReference(other.fileNumber) === file) ||
            (invoice !== '' &&
              normalizeReference(other.invoiceNumber) === invoice)),
      )
      // An open payment always has its letter (only "paid" outlives it, #81).
      .flatMap((other) =>
        other.documentId === null
          ? []
          : [
              {
                paymentId: other.id,
                documentId: other.documentId,
                amountCents: remainder(other).payableCents,
                currency: other.currency,
                letterDate: other.letterDate,
              },
            ],
      )
  )
}

function toItem(
  row: Row,
  stamp: string,
  today: string,
  state: Pick<PaymentListItem, 'deferral' | 'possibleTransfers'> & {
    hints: ReturnType<typeof shownHints>
  },
  data: { transfers: Map<number, TransferRow>; remainder: RemainderOf },
): PaymentListItem {
  const transfer =
    row.transferId === null ? undefined : data.transfers.get(row.transferId)
  return {
    id: row.id,
    stamp,
    status: row.status,
    amountCents: row.amountCents,
    currency: row.currency,
    recipient: row.recipient,
    iban: row.iban,
    claimOwnerId: row.ownerId,
    letterSenderId: row.documentSenderId,
    dueDate: row.dueDate,
    dunningLevel: row.dunningLevel,
    overdue: isOverdue(row, today),
    occasion: row.occasion,
    documentId: row.documentId,
    letterDeletedAt: row.letterDeletedAt,
    letterInTrash: row.letterInTrash === 1,
    letterDate: row.letterDate,
    letterDateState: letterDateState(
      row.letterDate,
      row.receivedAt,
      row.uncertainFields,
      row.letterDateFromArrival,
    ),
    receivedAt: row.receivedAt,
    sender:
      row.senderId === null
        ? null
        : { id: row.senderId, name: row.senderName ?? '' },
    caseId: row.caseId,
    paidAt: row.paidAt,
    settledAt: row.settledAt,
    settledBy: row.settledBy,
    note: row.note,
    ...data.remainder(row),
    ...state.hints,
    caseUncertain: storedUncertain(row.uncertainFields).includes('case'),
    transfer: transfer ? transferRef(transfer) : null,
    possibleTransfers: state.possibleTransfers,
    deferral: state.deferral,
  }
}

/**
 * The hints a payment page and its dialogs show next to the payment. They
 * are part of the payment's stamp, so a dialog opened before one of them
 * appeared or went away cannot settle the payment (#214).
 */
function shownHints(
  row: Row,
  settled: SettledGroups,
  open: OpenByOwner,
  trust: IbanTrust,
  remainder: RemainderOf,
) {
  return {
    ...hints(row, settled),
    sameFileOpen: sameFileOpen(row, open, remainder),
    // Checked against the letter's own sender only: a sender inherited from
    // the case says nothing about who names this account (#19).
    ibanWarning: ibanWarning(trust, {
      ...row,
      senderId: row.documentSenderId,
      // Typed by hand, not only confirmed as read (#118).
      ibanByHand: row.origin === 'user' || row.ibanByHand === 1,
    }),
  }
}

/** Put off right now (#88): not in the main list, counted on its own. */
function isDeferred(row: Row, deferrals: Map<number, PaymentDeferral>) {
  // Its own deferral, or that of the payment it is a copy of.
  return (
    row.status === 'offen' && deferrals.get(row.id)?.state === 'zurueckgestellt'
  )
}

/** Totals per currency, euro first, then other currencies alphabetically. */
function totalsOf(rows: Row[], remainder: RemainderOf) {
  const totals = new Map<string, number>()
  // A remainder counts only once the user confirmed it (#35).
  for (const payment of rows)
    totals.set(
      payment.currency,
      (totals.get(payment.currency) ?? 0) + remainder(payment).payableCents,
    )
  return [...totals]
    .map(([currency, amountCents]) => ({ currency, amountCents }))
    .sort(
      (first, second) =>
        Number(second.currency === 'EUR') - Number(first.currency === 'EUR') ||
        first.currency.localeCompare(second.currency),
    )
}

/**
 * Compares two optional values; missing ones go last in either direction.
 * Returns 0 when both are equal or both missing.
 */
function compareValues(
  first: string | null,
  second: string | null,
  direction: 1 | -1,
) {
  if (first === second) return 0
  if (first === null) return 1
  if (second === null) return -1
  return first < second ? -direction : direction
}

/**
 * Order of the open payments. The default puts overdue payments and
 * reminders first, each group by due date. Equal values go by arrival of
 * the letter, then by payment id, in the same direction, so they never
 * swap places.
 */
function compareOpen(today: string, sort: PaymentSort) {
  const direction = sort.endsWith('-ab') ? -1 : 1
  const urgent = (row: Row) =>
    sort === 'frist-auf' && (isOverdue(row, today) || row.dunningLevel > 0)
      ? 0
      : 1
  const value = (row: Row) =>
    sort.startsWith('frist') ? row.dueDate : row.effectiveDate
  return (first: Row, second: Row) =>
    urgent(first) - urgent(second) ||
    compareValues(value(first), value(second), direction) ||
    compareValues(first.receivedAt, second.receivedAt, direction) ||
    (first.id - second.id) * direction
}

type AgendaItem =
  { type: 'payment'; row: Row } | { type: 'task'; task: BoardTask }

/**
 * Order of the open view with tasks (#104, follow-ups #87). By due date, a
 * task stands at its day like a payment at its due date, an overdue one
 * among the urgent payments, one without a date at the end; on the same day
 * payments come first. By letter date, a task stands at the date of its
 * letter like a payment; due follow-ups come first, earliest day first.
 * Equal values go by number, in the same direction.
 */
function compareAgenda(today: string, sort: PaymentSort) {
  const payments = compareOpen(today, sort)
  const direction = sort.endsWith('-ab') ? -1 : 1
  const byDueDate = sort.startsWith('frist')
  const urgent = (entry: AgendaItem) =>
    sort === 'frist-auf' &&
    (entry.type === 'payment'
      ? isOverdue(entry.row, today) || entry.row.dunningLevel > 0
      : entry.task.overdue)
      ? 0
      : 1
  const followUp = (entry: AgendaItem) =>
    !byDueDate && entry.type === 'task' && entry.task.kind === 'wiedervorlage'
      ? 0
      : 1
  const value = (entry: AgendaItem) =>
    entry.type === 'payment'
      ? byDueDate
        ? entry.row.dueDate
        : entry.row.effectiveDate
      : byDueDate
        ? entry.task.dueOn
        : entry.task.letterDay
  return (first: AgendaItem, second: AgendaItem) => {
    if (first.type === 'payment' && second.type === 'payment')
      return payments(first.row, second.row)
    const followUps = followUp(first) - followUp(second)
    if (followUps !== 0) return followUps
    if (first.type === 'task' && second.type === 'task') {
      if (followUp(first) === 0)
        return (
          compareValues(first.task.dueOn, second.task.dueOn, 1) ||
          first.task.id - second.task.id
        )
      return (
        urgent(first) - urgent(second) ||
        compareValues(value(first), value(second), direction) ||
        (first.task.dueTime ?? '99:99').localeCompare(
          second.task.dueTime ?? '99:99',
        ) * direction ||
        (first.task.id - second.task.id) * direction
      )
    }
    return (
      urgent(first) - urgent(second) ||
      compareValues(value(first), value(second), direction) ||
      (first.type === 'payment' ? -1 : 1)
    )
  }
}

function orderedOpenPayments(
  open: Row[],
  deferrals: Map<number, PaymentDeferral>,
  today: string,
  sort: PaymentSort = defaultPaymentSort,
) {
  // Payments put off (#88) leave the main list for a section of their own.
  const rows = open
    .filter((row) => !isDeferred(row, deferrals))
    .sort(compareOpen(today, sort))
  const deferredRows = open
    .filter((row) => isDeferred(row, deferrals))
    .sort(
      (first, second) =>
        compareValues(
          deferrals.get(first.id)!.returnsOn,
          deferrals.get(second.id)!.returnsOn,
          1,
        ) ||
        compareValues(first.dueDate, second.dueDate, 1) ||
        first.id - second.id,
    )
  return { rows, deferredRows }
}

/** The sender page lists open payments followed by those put off (#88). */
export function openPaymentsForSender(
  sqlite: Sqlite,
  senderId: number,
  today: string,
) {
  const open = sqlite
    .prepare<[number], Row>(
      `${selectRows()} WHERE p.status = 'offen' AND ${senderSql} = ?`,
    )
    .all(senderId)
  const deferrals = paymentDeferrals(sqlite, open, today)
  const { rows, deferredRows } = orderedOpenPayments(open, deferrals, today)

  // Only a confirmed remainder can change what is payable (#35). Include
  // every paid claim of those cases, even one from a different sender.
  const caseIds = open
    .filter((row) => row.remainderCents !== null)
    .map((row) => row.caseId)
  const paid =
    caseIds.length === 0
      ? []
      : sqlite
          .prepare<[string], Row>(
            `${selectRows()} WHERE p.status = 'bezahlt'
             AND p.case_id IN (SELECT value FROM json_each(?))`,
          )
          .all(JSON.stringify(caseIds))
  const byCase = groupBy(paid.map(asReminder), (row) => row.caseId)
  return [...rows, ...deferredRows].flatMap((row) => {
    // Only paid payments can outlive their letters (#81).
    if (row.documentId === null) return []
    const { payableCents } = assessReminder(
      asReminder(row),
      byCase.get(row.caseId) ?? [],
    )
    return [
      {
        id: row.id,
        documentId: row.documentId,
        amountCents: payableCents,
        currency: row.currency,
        dueDate: row.dueDate,
        dunningLevel: row.dunningLevel,
      },
    ]
  })
}

export function listPayments(
  sqlite: Sqlite,
  query: ListQuery,
  today: string,
  analysisReady = true,
  history = paymentHistory(sqlite, query.ansicht),
): Omit<PaymentListResponse, 'crossedHints'> {
  const view = query.ansicht ?? 'offen'
  // Payments from "Altbestand" (#15) count as settled and are listed there.
  const statusClause = view === 'offen' ? `p.status = 'offen'` : closedStatus
  const data = readPayments(sqlite, today, history)
  const { open, deferrals } = data
  // Filters and display order never narrow or reorder the open payments
  // used for totals, related payments and dialog stamps.
  const candidates = view === 'offen' ? open : history.closed
  const all = candidates.filter(
    (row) =>
      (query.absender === undefined || row.senderId === query.absender) &&
      (query.von === undefined || row.effectiveDate >= query.von) &&
      (query.bis === undefined || row.effectiveDate <= query.bis),
  )
  const sort = query.sortierung ?? defaultPaymentSort
  const { rows, deferredRows } =
    view === 'offen'
      ? orderedOpenPayments(all, deferrals, today, sort)
      : {
          rows: [...all].sort(
            (first, second) =>
              (second.settledAt ?? '').localeCompare(first.settledAt ?? '') ||
              second.id - first.id,
          ),
          deferredRows: [],
        }
  // Listed tasks (#104) stand among the open payments, with the same filters.
  const board = taskBoard(sqlite, today)
  const allTasks = board.filter((task) => task.listed)
  const filtered = (list: BoardTask[]) =>
    view !== 'offen'
      ? []
      : list.filter(
          (task) =>
            (query.absender === undefined ||
              task.sender?.id === query.absender) &&
            (query.von === undefined || task.letterDay >= query.von) &&
            (query.bis === undefined || task.letterDay <= query.bis),
        )
  const tasks = filtered(allTasks)
  // Tasks put off (#116) leave the main list like payments, the day they
  // come back first.
  const allDeferredTasks = board.filter(
    (task) => task.open && task.deferral?.state === 'zurueckgestellt',
  )
  const deferredTasks = filtered(allDeferredTasks).sort(
    (first, second) =>
      compareValues(first.deferral!.returnsOn, second.deferral!.returnsOn, 1) ||
      compareValues(first.dueOn, second.dueOn, 1) ||
      first.id - second.id,
  )
  const agendaItems: AgendaItem[] =
    view === 'offen'
      ? [
          ...rows.map((row) => ({ type: 'payment' as const, row })),
          ...tasks.map((task) => ({ type: 'task' as const, task })),
        ].sort(compareAgenda(today, sort))
      : rows.map((row) => ({ type: 'payment' as const, row }))
  const agenda: AgendaEntry[] = agendaItems.map((entry) =>
    entry.type === 'payment'
      ? { type: 'payment', id: entry.row.id }
      : { type: 'task', id: entry.task.id },
  )
  const { item } = data.forRows(all)
  const openMain = open.filter((row) => !isDeferred(row, deferrals))
  const openDeferred = open.filter((row) => isDeferred(row, deferrals))

  // Held scans can still contain payments, and need their own instruction.
  const { unreadLetters, pageLimitHeldLetters } = sqlite
    .prepare<[], { unreadLetters: number; pageLimitHeldLetters: number }>(
      `SELECT count(*) AS unreadLetters,
              count(*) FILTER (WHERE ${pageLimitHeldSql}) AS pageLimitHeldLetters
       FROM ${activeDocument} d
       WHERE d.source = 'scan' AND d.ocr_status <> 'error'
         AND (d.analysis_status IN ('pending', 'running') OR (${pageLimitHeldSql}))`,
    )
    .get()!

  return {
    items: rows.map(item),
    deferred: deferredRows.map(item),
    summary: {
      openCount: openMain.length,
      overdueCount: openMain.filter((payment) =>
        isOverdue({ status: 'offen', dueDate: payment.dueDate }, today),
      ).length,
      totals: totalsOf(openMain, data.remainder),
      deferredCount: openDeferred.length,
      deferredTotals: totalsOf(openDeferred, data.remainder),
      unreadLetters,
      pageLimitHeldLetters,
      waitingForKey: !analysisReady && unreadLetters > pageLimitHeldLetters,
      taskDeferredCount: allDeferredTasks.length,
      taskCount: allTasks.length,
      taskOverdueCount: allTasks.filter((task) => task.overdue).length,
    },
    tasks: agendaItems.flatMap((entry) =>
      entry.type === 'task' ? [toTaskItem(entry.task)] : [],
    ),
    deferredTasks: deferredTasks.map(toTaskItem),
    agenda,
    senders: withFollowUpSenders(
      sqlite
        .prepare<[], { id: number; name: string }>(
          `SELECT DISTINCT s.id, s.name
           ${paymentsWithLetter}
           JOIN sender s ON s.id = ${senderSql}
           WHERE ${statusClause}
           ORDER BY s.name COLLATE NOCASE`,
        )
        .all(),
      view === 'offen' ? [...allTasks, ...allDeferredTasks] : [],
    ),
  }
}

/** The sender filter also offers the senders of listed tasks (#104). */
function withFollowUpSenders(
  senders: { id: number; name: string }[],
  followUps: { sender: { id: number; name: string } | null }[],
) {
  const known = new Set(senders.map(({ id }) => id))
  const added = new Map<number, { id: number; name: string }>()
  for (const { sender } of followUps)
    if (sender && !known.has(sender.id)) added.set(sender.id, sender)
  if (added.size === 0) return senders
  // As SQLite's NOCASE: only A to Z ignore case.
  const key = (name: string) => name.replace(/[A-Z]/gu, (c) => c.toLowerCase())
  return [...senders, ...added.values()].sort((first, second) =>
    key(first.name) < key(second.name)
      ? -1
      : key(first.name) > key(second.name)
        ? 1
        : 0,
  )
}

/**
 * The detail page and the write transaction must agree about which fields
 * the user could have checked against the letter (#118, #214).
 */
export function paymentFieldState(row: Row) {
  const stored = storedUncertain(row.uncertainFields)
  const uncertain = new Set(
    paymentFields.filter((field) => stored.includes(`payment.${field}`)),
  )
  // The analysis uses this placeholder if neither the letter nor its sender
  // names a recipient. It must never reach a GiroCode unchecked.
  if (row.recipient === unknownRecipient) uncertain.add('recipient')
  // Only the letter's own sender can vouch for its account.
  if (
    row.status === 'offen' &&
    row.iban !== null &&
    row.documentSenderId === null
  )
    uncertain.add('iban')
  // A recipient taken from an uncertain sender is uncertain too.
  if (row.recipient === row.senderName && stored.includes('sender_name'))
    uncertain.add('recipient')

  const userFields = handFields(row)
  for (const field of userFields) {
    // A sender change marks a previously checked account for review again,
    // unless the user typed it by hand.
    if (
      field === 'iban' &&
      row.origin !== 'user' &&
      row.ibanByHand !== 1 &&
      stored.includes('payment.iban')
    )
      continue
    uncertain.delete(field)
  }
  return { userFields, uncertain: [...uncertain] }
}

export function getPayment(sqlite: Sqlite, id: number, today: string) {
  return getPaymentWithHistory(sqlite, id, today)?.payment
}

/** Reuse the history for crossed hints, only after finding a visible payment. */
export function getPaymentWithHistory(
  sqlite: Sqlite,
  id: number,
  today: string,
) {
  const row = sqlite
    .prepare<[number], Row>(`${selectRows()} WHERE p.id = ?`)
    .get(id)
  if (!row) return undefined
  const history = paymentHistory(sqlite)
  const selected = [row]
  const { item } = readPayments(sqlite, today, history, selected).forRows(
    selected,
  )
  const payment: Omit<PaymentDetail, 'crossedHint'> = {
    ...item(row),
    creditor:
      row.documentId === null
        ? null
        : (creditorOf(sqlite, row.documentId) ?? null),
    principalCents: row.principalCents,
    invalidIban: row.invalidIban,
    referenceText: row.referenceText,
    origin: row.origin,
    ...paymentFieldState(row),
    letterInvoiceNumber: row.letterInvoiceNumber,
    crossedOpened: row.crossedOpened === 1,
  }
  return { payment, history }
}

/** The original creditor named in a debt collector's or lawyer's letter. */
function creditorOf(sqlite: Sqlite, documentId: number) {
  return sqlite
    .prepare<[number], { id: number; name: string }>(
      `SELECT s.id, s.name FROM ${activeDocument} d JOIN sender s ON s.id = d.creditor_id
       WHERE d.id = ?`,
    )
    .get(documentId)
}

/** Placeholder recipient of the analysis (see analysis/apply-result.ts). */
export const unknownRecipient = 'Unbekannt'
type Transaction = Parameters<Parameters<Database['db']['transaction']>[0]>[0]

/**
 * After the user settled or reopened payments, each affected case is
 * recomputed with the analysis's case rules. A case the analysis created is
 * then open exactly while one of its payments is open; a case the user
 * created or edited keeps its status (see refreshCase).
 */
export function refreshCases(tx: Transaction, caseIds: number[]) {
  for (const caseId of new Set(caseIds)) refreshCase(tx, caseId)
}

export const withoutRemainder = {
  remainderCents: null,
  remainderBasisCents: null,
  remainderConfirmedAt: null,
  remainderConfirmedByAccountId: null,
}

/**
 * What counts as open for each payment (#35), for other pages that show
 * open payments, e.g. the contract page.
 */
export function payableAmounts(sqlite: Sqlite, ids: number[]) {
  return new Map(
    currentRows(sqlite, ids).map(({ row, payableCents }) => [
      row.id,
      payableCents,
    ]),
  )
}

/** Read the requested visible payments in the caller's order. */
export function paymentRows(sqlite: Sqlite, ids: number[]) {
  if (ids.length === 0) return []
  return sqlite
    .prepare<[string], Row>(
      `${selectRows()}
     JOIN json_each(?) requested ON requested.value = p.id
     ORDER BY requested.key`,
    )
    .all(JSON.stringify(ids))
}

/** Only the remainder is needed on other pages and to confirm it. */
function currentRows(sqlite: Sqlite, ids: number[]) {
  const rows = paymentRows(sqlite, ids)
  if (rows.length === 0) return []
  const settled = groupSettled(paymentHistory(sqlite).settled)
  return rows.map((row) => ({
    row,
    ...remainderOf(row, settled),
  }))
}

/**
 * Read once for this list, detail or write transaction. The database order
 * of all open payments determines sameFileOpen, including deferred and
 * filtered-out payments. A detail or a write needs only its own deferrals.
 */
function readPayments(
  sqlite: Sqlite,
  today: string,
  history = paymentHistory(sqlite),
  selected?: Row[],
) {
  const open = sqlite
    .prepare<[], Row>(`${selectRows()} WHERE p.status = 'offen'`)
    .all()
  const openByOwner = groupOpen(open)
  const { transfers } = history
  const settled = groupSettled(history.settled)
  const deferrals = paymentDeferrals(
    sqlite,
    selected ? selected.filter((row) => row.status === 'offen') : open,
    today,
  )
  // A payment without a letter or its own sender has no account to check.
  const senderId =
    selected?.length === 1 ? selected[0]!.documentSenderId : undefined
  const trust: IbanTrust =
    senderId === null
      ? { oldest: new Map(), confirmed: new Map(), firstLetters: new Map() }
      : ibanTrust(sqlite, senderId)
  const amounts = new Map<number, ReturnType<typeof remainderOf>>()
  const remainder: RemainderOf = (row) => {
    let value = amounts.get(row.id)
    if (!value) {
      value = remainderOf(row, settled)
      amounts.set(row.id, value)
    }
    return value
  }

  // Both the fields and their order matter for the dialog stamp (#214).
  function state(row: Row) {
    const amount = remainder(row)
    return {
      status: row.status,
      amountCents: row.amountCents,
      payableCents: amount.payableCents,
      currency: row.currency,
      recipient: row.recipient,
      iban: row.iban,
      letterSenderId: row.documentSenderId,
      claimOwnerId: row.ownerId,
      caseId: row.caseId,
      dueDate: row.dueDate,
      remainder: amount.remainder,
      deferral: deferrals.get(row.id) ?? null,
      hints: shownHints(row, settled, openByOwner, trust, remainder),
      possibleTransfers: possibleTransfers(
        row,
        amount.payableCents,
        transfers.values(),
      ),
    }
  }

  function forRows(rows: Row[]) {
    const states = new Map(rows.map((row) => [row.id, state(row)]))
    const stamps = paymentStamps(sqlite, states)
    const item = (row: Row) =>
      toItem(row, stamps.get(row.id)!, today, states.get(row.id)!, {
        transfers,
        remainder,
      })
    return { stamps, item }
  }
  return { open, transfers, deferrals, remainder, forRows }
}

/** Always called inside the write transaction, before changing any rows. */
export function currentPayments(sqlite: Sqlite, ids: number[], today: string) {
  const rows = paymentRows(sqlite, ids)
  if (rows.length === 0)
    return {
      current: [],
      stamps: new Map<number, string>(),
      transfers: new Map<number, TransferRow>(),
    }
  const data = readPayments(sqlite, today, paymentHistory(sqlite), rows)
  const { stamps } = data.forRows(rows)
  const current = rows.map((row) => ({ row, ...data.remainder(row) }))
  return { current, stamps, transfers: data.transfers }
}

/**
 * Confirms the remainder of a reminder after a payment: only while the
 * payment is open and PostFuchs still suggests exactly the value the user
 * saw. Records who did it and when; the analysis never changes it.
 */
export function confirmRemainder(
  database: Database,
  id: number,
  remainderCents: number,
  basisCents: number,
  accountId: number,
  now: Date,
): 'ok' | 'not-found' | 'conflict' {
  return database.db.transaction((tx) => {
    const [current] = currentRows(database.sqlite, [id])
    if (!current) return 'not-found'
    if (
      current.row.status !== 'offen' ||
      current.row.amountCents !== basisCents ||
      current.paidInCase?.suggestedRemainderCents !== remainderCents
    )
      return 'conflict'
    tx.update(payments)
      .set({
        remainderCents,
        remainderBasisCents: current.row.amountCents,
        remainderConfirmedAt: now.toISOString().replace('T', ' ').slice(0, 23),
        remainderConfirmedByAccountId: accountId,
      })
      .where(eq(payments.id, id))
      .run()
    return 'ok'
  })
}

/** Withdraws a confirmed remainder of an open payment: the full amount counts again. */
export function withdrawRemainder(
  database: Database,
  id: number,
  seenStamp: string,
  now: Date,
): 'ok' | 'not-found' | 'conflict' {
  return database.db.transaction((tx) => {
    const row = tx
      .select({ status: payments.status })
      // trash-guard: only payments of letters not in the trash (inner join)
      .from(payments)
      .innerJoin(activeDocuments, eq(activeDocuments.id, payments.documentId))
      .where(eq(payments.id, id))
      .get()
    if (!row) return 'not-found'
    if (
      row.status !== 'offen' ||
      currentPayments(database.sqlite, [id], localToday(now)).stamps.get(id) !==
        seenStamp
    )
      return 'conflict'
    tx.update(payments).set(withoutRemainder).where(eq(payments.id, id)).run()
    return 'ok'
  })
}

/**
 * Settles open payments as a whole: all of them, or none if one is no
 * longer open (e.g. changed in another tab). Records who did it and when.
 */
export function settlePayments(
  database: Database,
  settle: Settle,
  accountId: number,
  now: Date,
):
  | { settledAt: string; transferId?: number }
  | 'conflict'
  | 'letter-deleted'
  | 'not-one-payee' {
  return database.db.transaction(
    (tx) => {
      const rows = tx
        .select({
          id: payments.id,
          status: payments.status,
          caseId: payments.caseId,
          letter: activeDocuments.id,
        })
        // trash-guard: joined with the letters not in the trash
        .from(payments)
        .leftJoin(activeDocuments, eq(activeDocuments.id, payments.documentId))
        .where(inArray(payments.id, settle.ids))
        .all()
      // A payment whose letter is in the trash or deleted stays as it is (#81).
      if (rows.some(({ letter }) => letter === null)) return 'letter-deleted'
      if (
        rows.length !== settle.ids.length ||
        rows.some(({ status }) => status !== 'offen')
      )
        return 'conflict'
      // To the millisecond: it also tells settle actions apart for undo.
      const settledAt = now.toISOString().replace('T', ' ').slice(0, 23)
      // What a paid reminder paid is its remainder only if that still was the
      // remainder shown; a confirmation that no longer fits is dropped (#35).
      const { current, stamps } = currentPayments(
        database.sqlite,
        settle.ids,
        localToday(now),
      )
      if (
        stamps.size !== rows.length ||
        new Set(settle.expected.map(({ id }) => id)).size !== rows.length ||
        settle.expected.some(({ id, stamp }) => stamps.get(id) !== stamp)
      )
        return 'conflict'
      // One transfer goes to one payee (#93): the same sender, the same
      // creditor, one account and one currency. PostFuchs never guesses which
      // part of the amount went where.
      // The letter's own sender, never one inherited from its case: a
      // collector's letter without a recognised sender is no proof of payee.
      const payee = settle.transfer
        ? onePayee(
            current.map(({ row }) => ({
              ...row,
              senderId: row.documentSenderId,
            })),
          )
        : null
      if (settle.transfer && payee === null) return 'not-one-payee'
      if (settle.transfer && payee?.iban !== settle.transfer.iban)
        return 'conflict'
      const stale = current
        .filter(({ remainder }) => remainder !== null && !remainder.current)
        .map(({ row }) => row.id)
      if (stale.length > 0) {
        tx.update(payments)
          .set(withoutRemainder)
          .where(inArray(payments.id, stale))
          .run()
      }
      const transferId =
        settle.transfer && payee
          ? tx
              .insert(transferTable)
              .values({
                amountCents: settle.transfer.amountCents,
                currency: payee.currency,
                paidAt: settle.paidAt,
                note: settle.note,
                iban: payee.iban,
                senderId: payee.senderId,
                createdAt: settledAt,
                createdByAccountId: accountId,
              })
              .returning({ id: transferTable.id })
              .get().id
          : null
      endDeferralsOnSettle(database.sqlite, settle.ids, settledAt, now)
      tx.update(payments)
        .set({
          status: settle.status satisfies SettledPaymentStatus,
          paidAt: settle.paidAt,
          note: settle.note,
          paidByAccountId: accountId,
          settledAt,
          transferId,
        })
        .where(inArray(payments.id, settle.ids))
        .run()
      if (transferId !== null && settle.transfer && payee)
        recordTransferInHistory(
          database.sqlite,
          transferHistoryText.paid({
            id: transferId,
            amountCents: settle.transfer.amountCents,
            currency: payee.currency,
            paidAt: settle.paidAt,
            note: settle.note,
          }),
          rows.map(({ letter }) => letter),
          accountId,
          now,
        )
      refreshCases(
        tx,
        rows.map((row) => row.caseId),
      )
      // Only a collective payment has a transfer (#93).
      return transferId === null ? { settledAt } : { settledAt, transferId }
    },
    { behavior: 'immediate' },
  )
}

/**
 * The one payee of these payments, or null: all of them have the same
 * sender and the same owner of the claim (a collector's letter belongs to
 * its creditor, #19), the same currency and at most one bank account.
 */
export function onePayee(
  rows: readonly {
    senderId: number | null
    ownerId: number | null
    currency: string
    iban: string | null
  }[],
) {
  const [first] = rows
  if (!first || first.senderId === null) return null
  const ibans = new Set(rows.flatMap(({ iban }) => (iban ? [iban] : [])))
  if (
    ibans.size > 1 ||
    rows.some(
      (row) =>
        row.senderId !== first.senderId ||
        row.ownerId !== first.ownerId ||
        row.currency !== first.currency,
    )
  )
    return null
  return {
    senderId: first.senderId,
    currency: first.currency,
    iban: [...ibans][0] ?? null,
  }
}

/**
 * Opens payments from "Altbestand" by hand (#15), all of them or none if one
 * is no longer in "Altbestand". Each then counts like the payment of any
 * other letter; the case rules decide which payment of a case is open, so a
 * newer letter of the case can still supersede it (returned as such).
 */
export function openLegacyPayments(
  database: Database,
  ids: number[],
  now: Date,
): { superseded: number[] } | 'conflict' | 'letter-deleted' {
  return database.db.transaction((tx) => {
    const rows = tx
      .select({
        status: payments.status,
        caseId: payments.caseId,
        letter: activeDocuments.id,
      })
      // trash-guard: joined with the letters not in the trash
      .from(payments)
      .leftJoin(activeDocuments, eq(activeDocuments.id, payments.documentId))
      .where(inArray(payments.id, ids))
      .all()
    // A payment whose letter is in the trash or deleted stays as it is (#81).
    if (rows.some(({ letter }) => letter === null)) return 'letter-deleted'
    if (
      rows.length !== ids.length ||
      rows.some(({ status }) => status !== legacyPaymentStatus)
    )
      return 'conflict'
    tx.update(payments)
      .set({ legacyOpenedAt: now.toISOString().replace('T', ' ').slice(0, 23) })
      .where(inArray(payments.id, ids))
      .run()
    refreshCases(
      tx,
      rows.map((row) => row.caseId),
    )
    const superseded = tx
      .select({ id: payments.id })
      // trash-guard: the payments just checked above
      .from(payments)
      .where(and(inArray(payments.id, ids), eq(payments.status, 'ersetzt')))
      .all()
      .map(({ id }) => id)
    return { superseded }
  })
}

export function reopenedStatuses(tx: Transaction, ids: number[]) {
  if (ids.length === 0) return new Map<number, string>()
  const reopened = tx
    .select({ id: payments.id, status: payments.status })
    // trash-guard: the payments just checked by the caller in this transaction
    .from(payments)
    .where(inArray(payments.id, ids))
    .all()
  return new Map(reopened.map(({ id, status }) => [id, status]))
}

/**
 * Reopens settled payments as a whole (undo). The case rules then decide
 * which payment of a case is open; the others count as superseded again
 * (e.g. a newer reminder arrived meanwhile) and are returned as such.
 */
export function reopenPayments(
  database: Database,
  ids: number[],
  settledAt: string | null,
  /** Who reopens, for the letters' history when a payment leaves a transfer. */
  actor?: { accountId: number; now: Date },
): { superseded: number[] } | 'conflict' | 'letter-deleted' {
  return database.db.transaction((tx) => {
    const rows = tx
      .select({
        id: payments.id,
        status: payments.status,
        caseId: payments.caseId,
        settledAt: payments.settledAt,
        letter: activeDocuments.id,
        transferId: payments.transferId,
      })
      // trash-guard: joined with the letters not in the trash
      .from(payments)
      .leftJoin(activeDocuments, eq(activeDocuments.id, payments.documentId))
      .where(inArray(payments.id, ids))
      .all()
    const settled: readonly string[] = settledPaymentStatuses
    // A payment whose letter is in the trash or deleted stays as it is (#81).
    if (rows.some(({ letter }) => letter === null)) return 'letter-deleted'
    if (
      rows.length !== ids.length ||
      rows.some(
        (row) => !settled.includes(row.status) || row.settledAt !== settledAt,
      )
    )
      return 'conflict'
    // Undoing this settle brings back what it ended (#88).
    restoreDeferralsOnReopen(database.sqlite, ids)
    tx.update(payments)
      .set({
        status: 'offen',
        paidAt: null,
        note: null,
        paidByAccountId: null,
        settledAt: null,
        // Taken out of its transfer (#93); the transfer itself stays.
        transferId: null,
      })
      .where(inArray(payments.id, ids))
      .run()
    refreshCases(
      tx,
      rows.map((row) => row.caseId),
    )
    const reopened = reopenedStatuses(tx, ids)
    if (actor)
      for (const row of rows)
        if (row.transferId !== null)
          recordTransferInHistory(
            database.sqlite,
            transferHistoryText.removed(row.transferId, reopened.get(row.id)!),
            [row.letter],
            actor.accountId,
            actor.now,
          )
    return {
      superseded: [...reopened]
        .filter(([, status]) => status !== 'offen')
        .map(([id]) => id),
    }
  })
}
