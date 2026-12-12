// Changing transfers (#93): a payment without a letter, undoing a transfer
// as a whole, assigning another payment to it. A collective payment itself
// is created when settling (settlePayments in queries.ts). PostFuchs never
// pays anything and never splits an amount; it records what the user did.
import { createHash } from 'node:crypto'
import { maxPaymentBatch, type TransferDetail } from '@postfuchs/shared'
import { and, eq } from 'drizzle-orm'
import { accountLabelSql } from '../auth/accounts.js'
import { localToday } from '../calendar.js'
import type { openDatabase } from '../database.js'
import { payments, transferCreateRequests, transfers } from '../db/schema.js'
import {
  activeDocument,
  activeDocuments,
  visiblePayment,
} from '../documents/active.js'
import {
  currentRows,
  onePayee,
  refreshCases,
  reopenedStatuses,
  withoutRemainder,
} from './queries.js'
import {
  recordTransferInHistory,
  transferHistoryText,
} from './transfer-history.js'
import { paidCentsSql, transferRef, transferRows } from './transfer-refs.js'
import { endDeferralsOnSettle, restoreDeferralsOnReopen } from './deferrals.js'
import { paymentStamps } from './stamp.js'

type Database = ReturnType<typeof openDatabase>
type Sqlite = Database['sqlite']

const stamp = (now: Date) => now.toISOString().replace('T', ' ').slice(0, 23)

/** One transfer with the payments it covers, oldest letter first. */
export function getTransfer(
  sqlite: Sqlite,
  id: number,
): TransferDetail | undefined {
  const row = transferRows(sqlite, 'WHERE t.id = ?', id).get(id)
  if (!row) return undefined
  const extra = sqlite
    .prepare<
      [number, number],
      {
        senderName: string
        createdAt: string
        createdBy: string | null
      }
    >(
      `SELECT s.name AS senderName, t.created_at AS createdAt,
         ${accountLabelSql('a')} AS createdBy
       FROM transfer t JOIN sender s ON s.id = ?
       LEFT JOIN user_account a ON a.id = t.created_by_account_id
       WHERE t.id = ?`,
    )
    .get(row.senderId, id)!
  const covered = sqlite
    .prepare<
      [number],
      Omit<TransferDetail['payments'][number], 'letterInTrash'> & {
        letterInTrash: 0 | 1
      }
    >(
      // A covered payment is paid and therefore stays visible, also when its
      // letter is in the trash or deleted (#81); the letter's details are
      // then the copy taken when it went to the trash.
      `SELECT p.id AS paymentId, d.id AS documentId,
         CASE WHEN d.id IS NULL THEN p.letter_deleted_at END AS letterDeletedAt,
         (d.id IS NULL AND p.document_id IS NOT NULL) AS letterInTrash,
         ${paidCentsSql('p')} AS paidCents, p.currency,
         CASE WHEN d.id IS NULL THEN coalesce(p.deleted_letter_occasion, c.title)
           ELSE coalesce(d.summary, d.subject, c.title) END AS occasion,
         CASE WHEN d.id IS NULL THEN p.deleted_letter_date ELSE d.letter_date END
           AS letterDate,
         CASE WHEN d.id IS NULL THEN p.deleted_letter_invoice_number
           ELSE d.invoice_number END AS invoiceNumber,
         p.settled_at AS settledAt
       FROM ${visiblePayment} p
       LEFT JOIN ${activeDocument} d ON d.id = p.document_id
       JOIN "case" c ON c.id = p.case_id
       WHERE p.transfer_id = ?
       ORDER BY letterDate IS NULL, letterDate, p.id`,
    )
    .all(id)
  return {
    ...transferRef(row),
    sender: { id: row.senderId, name: extra.senderName },
    iban: row.iban,
    claimOwnerId: row.claimOwnerId,
    createdAt: extra.createdAt,
    createdBy: extra.createdBy,
    payments: covered.map((payment) => ({
      ...payment,
      letterInTrash: payment.letterInTrash === 1,
    })),
  }
}

/** A transfer without a letter, entered at its sender. */
export function createTransfer(
  database: Database,
  input: {
    senderId: number
    amountCents: number
    currency: string
    paidAt: string | null
    note: string | null
    requestId: string
  },
  accountId: number,
  now: Date,
): { id: number } | 'sender-not-found' | 'request-conflict' | 'request-undone' {
  const { requestId, ...fields } = input
  const signature = createHash('sha256')
    .update(
      JSON.stringify([
        accountId,
        fields.senderId,
        fields.amountCents,
        fields.currency,
        fields.paidAt,
        fields.note,
      ]),
    )
    .digest('hex')
  return database.db.transaction(
    (tx) => {
      const previous = tx
        .select()
        .from(transferCreateRequests)
        .where(eq(transferCreateRequests.id, requestId))
        .get()
      if (previous) {
        if (previous.signature !== signature) return 'request-conflict'
        return (
          tx
            .select({ id: transfers.id })
            .from(transfers)
            .where(eq(transfers.id, previous.transferId))
            .get() ?? 'request-undone'
        )
      }
      const sender = database.sqlite
        .prepare<[number], number>('SELECT 1 FROM sender WHERE id = ?')
        .pluck()
        .get(fields.senderId)
      if (!sender) return 'sender-not-found'
      const transfer = tx
        .insert(transfers)
        .values({
          ...fields,
          createdAt: stamp(now),
          createdByAccountId: accountId,
        })
        .returning({ id: transfers.id })
        .get()
      tx.insert(transferCreateRequests)
        .values({ id: requestId, signature, transferId: transfer.id })
        .run()
      return transfer
    },
    { behavior: 'immediate' },
  )
}

/** The payments a transfer covers, with whether their letter still exists. */
function coveredPayments(database: Database, transferId: number) {
  return (
    database.db
      .select({
        id: payments.id,
        status: payments.status,
        caseId: payments.caseId,
        letter: activeDocuments.id,
      })
      // trash-guard: joined with the letters not in the trash
      .from(payments)
      .leftJoin(activeDocuments, eq(activeDocuments.id, payments.documentId))
      .where(eq(payments.transferId, transferId))
      .all()
  )
}

/**
 * Undoes a transfer as a whole: reopens exactly the payments it covers and
 * removes it, but only if those are still the payments the user saw. A
 * payment whose letter is in the trash or deleted cannot reopen (#81), so
 * the transfer then stays as it is.
 */
export function undoTransfer(
  database: Database,
  id: number,
  seenPaymentIds: number[],
  accountId: number,
  now: Date,
): { superseded: number[] } | 'not-found' | 'conflict' | 'letter-deleted' {
  return database.db.transaction((tx) => {
    const exists = tx.select().from(transfers).where(eq(transfers.id, id)).get()
    if (!exists) return 'not-found'
    const covered = coveredPayments(database, id)
    const seen = new Set(seenPaymentIds)
    if (
      covered.length !== seen.size ||
      covered.some((payment) => !seen.has(payment.id))
    )
      return 'conflict'
    if (covered.some(({ letter }) => letter === null)) return 'letter-deleted'
    if (covered.some(({ status }) => status !== 'bezahlt')) return 'conflict'
    // Undoing the transfer brings back what paying ended (#88).
    restoreDeferralsOnReopen(
      database.sqlite,
      covered.map(({ id }) => id),
    )
    tx.update(payments)
      .set({
        status: 'offen',
        paidAt: null,
        note: null,
        paidByAccountId: null,
        settledAt: null,
        transferId: null,
      })
      .where(eq(payments.transferId, id))
      .run()
    tx.delete(transfers).where(eq(transfers.id, id)).run()
    refreshCases(
      tx,
      covered.map(({ caseId }) => caseId),
    )
    const reopened = reopenedStatuses(
      tx,
      covered.map(({ id }) => id),
    )
    for (const { id: paymentId, letter } of covered)
      recordTransferInHistory(
        database.sqlite,
        transferHistoryText.undone(id, reopened.get(paymentId)!),
        [letter],
        accountId,
        now,
      )
    return {
      superseded: [...reopened]
        .filter(([, status]) => status !== 'offen')
        .map(([paymentId]) => paymentId),
    }
  })
}

/**
 * Assigns another open payment to a transfer: it becomes paid with the
 * transfer's date. Only a payment to the transfer's payee (same sender,
 * currency and account) fits, and only while the payment and the unassigned
 * amount still match what the user saw.
 */
export function assignToTransfer(
  database: Database,
  transferId: number,
  paymentId: number,
  seenStamp: string,
  unassignedCents: number,
  accountId: number,
  now: Date,
): 'ok' | 'not-found' | 'conflict' | 'not-one-payee' | 'full' {
  return database.db.transaction((tx) => {
    const transfer = tx
      .select()
      .from(transfers)
      .where(eq(transfers.id, transferId))
      .get()
    if (!transfer) return 'not-found'
    // Only visible payments: an open payment of a letter in the trash is not
    // found, so it cannot be assigned (#81).
    const [current] = currentRows(database.sqlite, [paymentId])
    if (!current) return 'not-found'
    if (
      current.row.status !== 'offen' ||
      paymentStamps(database.sqlite, [paymentId], localToday(now), [
        current,
      ]).get(paymentId) !== seenStamp
    )
      return 'conflict'
    const covered = coveredPayments(database, transferId)
    // Undo names every covered payment in one request, at most this many.
    if (covered.length >= maxPaymentBatch) return 'full'
    const members = currentRows(
      database.sqlite,
      covered.map(({ id }) => id),
    ).map(({ row }) => row)
    // The letter's own sender, never one inherited from its case.
    const candidate = { ...current.row, senderId: current.row.documentSenderId }
    const payee = onePayee([...members, candidate])
    // One transfer, one payee: the sender it went to (see transferSenderSql).
    const seen = transferRows(
      database.sqlite,
      'WHERE t.id = ?',
      transferId,
    ).get(transferId)!
    // What the user saw as not assigned must still be so: two tabs must not
    // both fill the same rest without the user seeing the difference.
    if (seen.unassignedCents !== unassignedCents) return 'conflict'
    if (
      payee === null ||
      payee.currency !== transfer.currency ||
      candidate.senderId !== seen.senderId ||
      // The account the transfer went to, kept also when payments left it.
      (transfer.iban !== null &&
        current.row.iban !== null &&
        current.row.iban !== '' &&
        current.row.iban !== transfer.iban)
    )
      return 'not-one-payee'
    if (transfer.iban === null && payee.iban !== null)
      tx.update(transfers)
        .set({ iban: payee.iban })
        .where(eq(transfers.id, transferId))
        .run()
    if (current.remainder !== null && !current.remainder.current)
      tx.update(payments)
        .set(withoutRemainder)
        .where(eq(payments.id, paymentId))
        .run()
    const settledAt = stamp(now)
    // Paid: no longer put off (#88), as when settling.
    endDeferralsOnSettle(database.sqlite, [paymentId], settledAt, now)
    tx.update(payments)
      .set({
        status: 'bezahlt',
        paidAt: transfer.paidAt,
        note: null,
        paidByAccountId: accountId,
        settledAt,
        transferId,
      })
      .where(and(eq(payments.id, paymentId), eq(payments.status, 'offen')))
      .run()
    recordTransferInHistory(
      database.sqlite,
      transferHistoryText.paid(transfer),
      [current.row.documentId],
      accountId,
      now,
    )
    refreshCases(tx, [current.row.caseId])
    return 'ok'
  })
}
