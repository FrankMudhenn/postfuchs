// Payments put off by the user (#88): what is stored at a payment, and the
// actions. The rules (until when, the deadline, a newer letter) live in
// deferral.ts and are applied on every read.
import {
  type PaymentDeferral,
  paymentDeferSchema,
  paymentUndeferSchema,
} from '@postfuchs/shared'
import { eq, inArray } from 'drizzle-orm'
import type { z } from 'zod'
import { type ClaimIdentity, isCopyOf } from '../analysis/cases.js'
import { normalizeReference } from '../analysis/conversions.js'
import { accountLabelSql } from '../auth/accounts.js'
import { instantOfStored, localToday } from '../calendar.js'
import type { openDatabase } from '../database.js'
import { payments } from '../db/schema.js'
import {
  type CaseLetter,
  deferChoices,
  deferralOutcome,
  later,
  liftedDeferral,
  removeDeferralNotes,
  restored,
  returnDay,
  shownDay,
  type SnapshotRow,
  snapshot,
  storedNow,
} from '../deferral.js'
import {
  activeDocument,
  activeDocuments,
  visiblePayment,
} from '../documents/active.js'
import { addHistoryEntry, compactNoteIndex } from '../notes/queries.js'

type Database = ReturnType<typeof openDatabase>
type Sqlite = Database['sqlite']
type Defer = z.output<typeof paymentDeferSchema>
type Undefer = z.output<typeof paymentUndeferSchema>

type DeferralRow = IdentityRow & {
  id: number
  caseId: number
  status: string
  dueDate: string | null
  /** Null once the user lifted it (or settled the payment). */
  until: string | null
  deadlineCleared: 0 | 1
  deferredAt: string
  deferredBy: string | null
}

/** What tells a copy of the same letter (#75), as in analysis/cases.ts. */
const identitySql = (p: string, d: string) => `${p}.amount_cents AS amountCents,
  ${p}.currency AS currency, ${p}.dunning_level AS dunningLevel,
  CASE WHEN ${d}.letter_date IS NULL OR 'letter_date' IN
    (SELECT value FROM json_each(${d}.uncertain_fields)) THEN ''
    ELSE ${d}.letter_date END AS certainDate,
  CASE WHEN 'payment.due_date' IN (SELECT value FROM json_each(${d}.uncertain_fields))
    THEN NULL ELSE ${p}.due_date END AS identityDue,
  ${d}.invoice_number AS invoiceNumber`

type IdentityRow = {
  amountCents: number | null
  currency: string | null
  dunningLevel: number | null
  certainDate: string | null
  identityDue: string | null
  invoiceNumber: string | null
}

function identityOf(row: IdentityRow): ClaimIdentity | null {
  if (
    row.amountCents === null ||
    row.currency === null ||
    row.dunningLevel === null
  )
    return null
  return {
    amountCents: row.amountCents,
    currency: row.currency,
    dunningLevel: row.dunningLevel,
    certainDate: row.certainDate ?? '',
    dueDate: row.identityDue,
    invoice: normalizeReference(row.invoiceNumber),
  }
}

type LetterRow = IdentityRow & {
  paymentId: number | null
  documentId: number
  caseId: number
  receivedAt: string
  analyzedFirst: string | null
}

/**
 * The deferral each open payment shows (#88): its own; that of a payment
 * put off whose copy it is (it holds that deferral, `paymentId` names the
 * payment that stores it); or, once a newer letter superseded a payment put
 * off, that one's as ended ("neuer-brief") on the payment of the newer
 * letter. A payment whose own deferral was lifted or ended by settling
 * shows nothing, not an earlier one.
 */
export function paymentDeferrals(
  sqlite: Sqlite,
  open: {
    id: number
    caseId: number
    documentId: number | null
    dueDate: string | null
  }[],
  today: string,
): Map<number, PaymentDeferral> {
  const result = new Map<number, PaymentDeferral>()
  if (open.length === 0) return result
  const stored = sqlite
    .prepare<[], DeferralRow>(
      `SELECT p.id, p.case_id AS caseId, p.status, p.due_date AS dueDate,
         p.deferred_until AS "until",
         p.deferred_deadline_cleared AS deadlineCleared,
         p.deferred_at AS deferredAt, ${accountLabelSql('f')} AS deferredBy,
         ${identitySql('p', 'd')}
       FROM ${visiblePayment} p
       LEFT JOIN ${activeDocument} d ON d.id = p.document_id
       LEFT JOIN user_account f ON f.id = p.deferred_by_account_id
       WHERE p.deferred_at IS NOT NULL AND p.status IN ('offen', 'ersetzt')
       ORDER BY p.deferred_at DESC, p.id DESC`,
    )
    .all()
    .filter(({ caseId }) => open.some((payment) => payment.caseId === caseId))
  if (stored.length === 0) return result
  const caseIds = [...new Set(stored.map(({ caseId }) => caseId))]
  // When PostFuchs got to know each letter: its arrival, or its first
  // complete analysis when that came later (it may have waited for a key).
  // A re-analysis changes neither. Old letters scanned later ("Altbestand")
  // are no news about a claim. A letter has a row per payment (or one
  // without), to tell copies apart.
  const letters = new Map<
    number,
    (CaseLetter & {
      identities: { paymentId: number; identity: ClaimIdentity }[]
    })[]
  >()
  for (const row of sqlite
    .prepare<number[], LetterRow>(
      `SELECT d.id AS documentId, d.case_id AS caseId,
         d.received_at AS receivedAt,
         (SELECT min(r.finished_at) FROM analysis_run r
           WHERE r.document_id = d.id AND r.outcome = 'complete') AS analyzedFirst,
         q.id AS paymentId, ${identitySql('q', 'd')}
       FROM ${activeDocument} d
       LEFT JOIN ${visiblePayment} q ON q.document_id = d.id
       WHERE d.legacy = 0
         AND d.case_id IN (${caseIds.map(() => '?').join(',')})`,
    )
    .all(...caseIds)) {
    const list = letters.get(row.caseId) ?? []
    let letter = list.find(({ documentId }) => documentId === row.documentId)
    if (!letter) {
      letter = {
        documentId: row.documentId,
        knownSince: later(row.receivedAt, row.analyzedFirst),
        identities: [],
      }
      list.push(letter)
    }
    const identity = identityOf(row)
    if (identity && row.paymentId !== null)
      letter.identities.push({ paymentId: row.paymentId, identity })
    letters.set(row.caseId, list)
  }
  const outcomes = new Map(
    stored.flatMap((row) => {
      const until = row.until
      if (until === null) return []
      // A copy of the payment's own letter (scanned twice, the same letter
      // sent again) is no news either: a decision of the user (#88).
      const own = identityOf(row)
      const news = (letters.get(row.caseId) ?? []).filter(
        ({ identities }) =>
          own === null ||
          // A letter is a copy only when all its payments are copies: a
          // new claim in it is news.
          identities.length === 0 ||
          !identities.every(({ identity }) => isCopyOf(identity, own)),
      )
      const storedDeferral = {
        until,
        deadlineCleared: row.deadlineCleared === 1,
        deferredAt: row.deferredAt,
      }
      const outcome = deferralOutcome(storedDeferral, row.dueDate, news, today)
      const deferral: PaymentDeferral = {
        paymentId: row.id,
        until,
        deadlineCleared: row.deadlineCleared === 1,
        returnsOn: outcome.returnsOn,
        deferredAt: row.deferredAt,
        deferredBy: row.deferredBy,
        state: outcome.state,
        newLetter:
          outcome.newLetter === null
            ? null
            : {
                documentId: outcome.newLetter.documentId,
                arrivedAt: outcome.newLetter.knownSince,
              },
      }
      return [
        [
          row.id,
          {
            caseId: row.caseId,
            status: row.status,
            identity: own,
            stored: storedDeferral,
            news,
            deferral,
          },
        ] as const,
      ]
    }),
  )
  const ownRows = new Set(stored.map(({ id }) => id))
  for (const payment of open) {
    const own = outcomes.get(payment.id)
    if (own) {
      result.set(payment.id, own.deferral)
      continue
    }
    // Lifted by the user or ended by settling: no earlier one either.
    if (ownRows.has(payment.id)) continue
    const ownLetter = (letters.get(payment.caseId) ?? []).find(
      ({ documentId }) => documentId === payment.documentId,
    )
    // A copy of a payment put off took its place (the case rules keep the
    // newer copy open): it stays put off as that payment was (#88).
    const copied = [...outcomes.values()].find(
      ({ caseId, status, identity }) =>
        caseId === payment.caseId &&
        status === 'ersetzt' &&
        identity !== null &&
        ownLetter !== undefined &&
        // Only this payment, not another claim of the same letter.
        ownLetter.identities.some(
          (mine) =>
            mine.paymentId === payment.id && isCopyOf(mine.identity, identity),
        ),
    )
    if (copied) {
      // With the copy's own due date, which may be earlier.
      const outcome = deferralOutcome(
        copied.stored,
        payment.dueDate,
        copied.news,
        today,
      )
      result.set(payment.id, {
        ...copied.deferral,
        returnsOn: outcome.returnsOn,
        state: outcome.state,
        newLetter:
          outcome.newLetter === null
            ? null
            : {
                documentId: outcome.newLetter.documentId,
                arrivedAt: outcome.newLetter.knownSince,
              },
      })
      continue
    }
    // Stored newest first: the latest deferral of a payment a newer letter
    // superseded, shown on the payment of a letter that came after it. A
    // settled payment was not superseded and hands on nothing.
    const earlier = [...outcomes.values()].find(
      ({ caseId, status, deferral }) =>
        caseId === payment.caseId &&
        status === 'ersetzt' &&
        deferral.state === 'neuer-brief' &&
        ownLetter !== undefined &&
        (instantOfStored(ownLetter.knownSince)?.getTime() ?? Infinity) >
          (instantOfStored(deferral.deferredAt)?.getTime() ?? 0),
    )
    if (earlier) result.set(payment.id, earlier.deferral)
  }
  return result
}

/**
 * Puts open payments off (#88), all of them or none if one is no longer
 * open. The reason goes into the history of each payment's letter, once
 * per letter. Payments with an earlier due date come back three days
 * before it unless the deadline is settled; they are returned as such.
 */
export function deferPayments(
  database: Database,
  defer: Defer,
  accountId: number,
  now: Date,
):
  | { deferredAt: string; backBeforeDeadline: number[] }
  | 'conflict'
  | 'deferral-changed'
  | 'letter-deleted'
  | 'until-past'
  | 'until-far' {
  const choices = deferChoices(now)
  if (defer.until < choices.tomorrow) return 'until-past'
  if (defer.until > choices.latest) return 'until-far'
  return database.db.transaction((tx) => {
    const rows = tx
      .select({
        id: payments.id,
        status: payments.status,
        caseId: payments.caseId,
        documentId: payments.documentId,
        dueDate: payments.dueDate,
        letter: activeDocuments.id,
        until: payments.deferredUntil,
        deadlineCleared: payments.deferredDeadlineCleared,
        deferredAt: payments.deferredAt,
        byAccountId: payments.deferredByAccountId,
        noteId: payments.deferredNoteId,
        previous: payments.deferredPrevious,
      })
      // trash-guard: joined with the letters not in the trash
      .from(payments)
      .leftJoin(activeDocuments, eq(activeDocuments.id, payments.documentId))
      .where(inArray(payments.id, defer.ids))
      .all()
    // A payment whose letter is in the trash or deleted stays as it is (#81).
    if (rows.some(({ letter }) => letter === null)) return 'letter-deleted'
    if (
      rows.length !== defer.ids.length ||
      rows.some(({ status }) => status !== 'offen')
    )
      return 'conflict'
    const shown = paymentDeferrals(database.sqlite, rows, localToday(now))
    if (
      defer.seen?.some(
        ({ id, deferredAt }) =>
          (shown.get(id)?.deferredAt ?? null) !== deferredAt,
      )
    )
      return 'deferral-changed'
    // "Zurückstellen ändern" from a page that saw another deferral (e.g.
    // changed meanwhile in another tab) changes nothing.
    if (
      defer.expectedDeferredAt !== undefined &&
      rows.some(({ id }) => {
        const current = shown.get(id)
        return (
          (current?.state === 'zurueckgestellt' ? current.deferredAt : null) !==
          defer.expectedDeferredAt
        )
      })
    )
      return 'deferral-changed'
    // A copy holding the deferral of the payment it replaced takes it over:
    // its own replaces it, and undoing brings that one back on the copy.
    const holders = new Map(
      rows.flatMap(({ id }) => {
        const current = shown.get(id)
        // In any state: its own replaces it either way.
        return current !== undefined && current.paymentId !== id
          ? [[id, current.paymentId] as const]
          : []
      }),
    )
    const holderRows = new Map(
      [...new Set(holders.values())].map((holder) => [
        holder,
        tx
          .select({
            until: payments.deferredUntil,
            deadlineCleared: payments.deferredDeadlineCleared,
            deferredAt: payments.deferredAt,
            byAccountId: payments.deferredByAccountId,
            noteId: payments.deferredNoteId,
            previous: payments.deferredPrevious,
          })
          // trash-guard: the superseded payment holding a copy's deferral
          .from(payments)
          .where(eq(payments.id, holder))
          .get()!,
      ]),
    )
    const deferredAt = storedNow(now)
    // The reason, once per letter (a letter rarely has two payments).
    const entries = new Map<number, number>()
    if (defer.reason !== null)
      for (const { letter } of rows) {
        if (letter === null || entries.has(letter)) continue
        const entry = addHistoryEntry(database.sqlite, {
          documentId: letter,
          kind: 'notiz',
          text: `Zahlung zurückgestellt bis ${shownDay(defer.until)}${
            defer.deadlineCleared ? ' (Frist ist geklärt)' : ''
          }. Grund: ${defer.reason}`,
          event: {
            event: 'payment-deferred',
            params: {
              until: defer.until,
              deadlineCleared: defer.deadlineCleared,
              reason: defer.reason,
            },
          },
          accountId,
          now,
        })
        if (entry !== 'not-found') entries.set(letter, entry)
      }
    for (const row of rows)
      tx.update(payments)
        .set({
          deferredUntil: defer.until,
          deferredDeadlineCleared: defer.deadlineCleared,
          deferredAt,
          deferredByAccountId: accountId,
          deferredNoteId:
            row.letter === null ? null : (entries.get(row.letter) ?? null),
          // What "Rückgängig" brings back, e.g. after "Zurückstellen ändern".
          deferredPrevious: snapshot(
            holders.has(row.id) ? holderRows.get(holders.get(row.id)!)! : row,
          ),
        })
        .where(eq(payments.id, row.id))
        .run()
    liftHolders(database.sqlite, [...holders.values()])
    return {
      deferredAt,
      backBeforeDeadline: rows
        .filter(
          (row) =>
            returnDay(
              { until: defer.until, deadlineCleared: defer.deadlineCleared },
              row.dueDate,
            ) < defer.until,
        )
        .map(({ id }) => id)
        .sort((first, second) => first - second),
    }
  })
}

type SettleRow = SnapshotRow & {
  id: number
  caseId: number
  documentId: number | null
  dueDate: string | null
}

const snapshotColumns = `deferred_until AS "until",
  deferred_deadline_cleared AS deadlineCleared, deferred_at AS deferredAt,
  deferred_by_account_id AS byAccountId, deferred_note_id AS noteId,
  deferred_previous AS previous`

/**
 * Settling ends putting a payment off (#88), also the deferral a copy holds
 * of the payment it replaced (that payment stores it and would otherwise
 * hand an old hint on to a later letter). What was put off is kept: undoing
 * exactly this settle brings it back (decision of the user), see
 * restoreDeferralsOnReopen. Call before settling, while the payments are
 * open; `settledAt` is the time the settle stores.
 */
export function endDeferralsOnSettle(
  sqlite: Sqlite,
  ids: number[],
  settledAt: string,
  now: Date,
) {
  if (ids.length === 0) return
  const rows = sqlite
    .prepare<number[], SettleRow>(
      `SELECT id, case_id AS caseId, document_id AS documentId,
         -- trash-guard: only payments about to be settled, by their IDs
         due_date AS dueDate, ${snapshotColumns} FROM payment
       WHERE status = 'offen' AND id IN (${ids.map(() => '?').join(',')})`,
    )
    .all(...ids)
  const shown = paymentDeferrals(sqlite, rows, localToday(now))
  const holderRow = sqlite.prepare<[number], SnapshotRow>(
    // trash-guard: the superseded payment holding a copy's deferral
    `SELECT ${snapshotColumns} FROM payment WHERE id = ?`,
  )
  const end = sqlite.prepare(
    `UPDATE payment SET deferred_until = NULL, deferred_deadline_cleared = 0,
       deferred_note_id = NULL, deferred_previous = @previous,
       deferred_at = @settledAt
     WHERE id = @id`,
  )
  const held: number[] = []
  for (const row of rows) {
    const deferral = shown.get(row.id)
    const holder =
      deferral !== undefined && deferral.paymentId !== row.id
        ? holderRow.get(deferral.paymentId)
        : undefined
    if (holder) held.push(deferral!.paymentId)
    const kept =
      row.deferredAt !== null && row.until !== null
        ? row
        : holder && holder.until !== null
          ? holder
          : null
    end.run({
      id: row.id,
      settledAt,
      previous:
        kept === null
          ? null
          : snapshot({
              ...kept,
              deadlineCleared: Boolean(kept.deadlineCleared),
            }),
    })
  }
  liftHolders(sqlite, held)
}

/**
 * Reopening a settled payment ("Rückgängig", "Wieder öffnen") brings back
 * what settling it ended (#88): only for the settle being undone, as
 * recorded by endDeferralsOnSettle. Call before reopening, while
 * `settled_at` is still set.
 */
export function restoreDeferralsOnReopen(sqlite: Sqlite, ids: number[]) {
  if (ids.length === 0) return
  const rows = sqlite
    .prepare<number[], { id: number; previous: string }>(
      // trash-guard: only payments about to be reopened, by their IDs
      `SELECT id, deferred_previous AS previous FROM payment
       WHERE deferred_until IS NULL AND deferred_previous IS NOT NULL
         AND deferred_at = settled_at
         AND id IN (${ids.map(() => '?').join(',')})`,
    )
    .all(...ids)
  const restore = sqlite.prepare(
    `UPDATE payment SET deferred_until = @deferredUntil,
       deferred_deadline_cleared = @deferredDeadlineCleared,
       deferred_at = @deferredAt, deferred_by_account_id = @deferredByAccountId,
       deferred_note_id = @deferredNoteId, deferred_previous = @deferredPrevious
     WHERE id = @id`,
  )
  for (const row of rows) {
    const value = restored(row.previous)
    restore.run({
      ...value,
      deferredDeadlineCleared: value.deferredDeadlineCleared ? 1 : 0,
      id: row.id,
    })
  }
}

/** Ends the deferral superseded payments hold for a copy of theirs. */
function liftHolders(sqlite: Sqlite, ids: number[]) {
  const lift = sqlite.prepare(
    `UPDATE payment SET deferred_until = NULL, deferred_deadline_cleared = 0,
       deferred_note_id = NULL, deferred_previous = NULL
     WHERE id = ? AND status = 'ersetzt'`,
  )
  for (const id of new Set(ids)) lift.run(id)
}

/**
 * Ends putting payments off, all of them or none: only payments still open
 * and put off by the action the user sees (`deferredAt`), so an outdated
 * page never ends a newer deferral of another account. "Rückgängig" (`undo`)
 * brings back what was stored before that action and removes the history
 * entry it wrote, unless the entry was changed or is still in use.
 */
export function undeferPayments(
  database: Database,
  undefer: Undefer,
  now: Date,
): 'ok' | 'conflict' | 'letter-deleted' {
  return database.db.transaction((tx) => {
    const requested = tx
      .select({
        id: payments.id,
        status: payments.status,
        caseId: payments.caseId,
        documentId: payments.documentId,
        dueDate: payments.dueDate,
        letter: activeDocuments.id,
      })
      // trash-guard: joined with the letters not in the trash
      .from(payments)
      .leftJoin(activeDocuments, eq(activeDocuments.id, payments.documentId))
      .where(inArray(payments.id, undefer.ids))
      .all()
    if (requested.some(({ letter }) => letter === null)) return 'letter-deleted'
    if (
      requested.length !== undefer.ids.length ||
      requested.some(({ status }) => status !== 'offen')
    )
      return 'conflict'
    // A copy holds the deferral of the payment it replaced: that one stores it.
    const shown = paymentDeferrals(database.sqlite, requested, localToday(now))
    // "Aufheben" only while it is put off: back meanwhile (a new letter, the
    // deadline), there is nothing to lift, and its hint stays.
    if (
      !undefer.undo &&
      requested.some(({ id }) => shown.get(id)?.state !== 'zurueckgestellt')
    )
      return 'conflict'
    const targets = [
      ...new Set(
        requested.map(({ id }) => {
          const deferral = shown.get(id)
          return deferral?.state === 'zurueckgestellt' ? deferral.paymentId : id
        }),
      ),
    ]
    const rows = tx
      .select({
        id: payments.id,
        deferredAt: payments.deferredAt,
        until: payments.deferredUntil,
        noteId: payments.deferredNoteId,
        previous: payments.deferredPrevious,
      })
      // trash-guard: the payments just resolved from open payments above
      .from(payments)
      .where(inArray(payments.id, targets))
      .all()
    if (
      rows.length !== targets.length ||
      rows.some(
        (row) => row.until === null || row.deferredAt !== undefer.deferredAt,
      )
    )
      return 'conflict'
    for (const row of rows)
      tx.update(payments)
        .set(undefer.undo ? restored(row.previous) : liftedDeferral)
        .where(eq(payments.id, row.id))
        .run()
    const notes = [
      ...new Set(
        rows.flatMap(({ noteId }) => (noteId === null ? [] : [noteId])),
      ),
    ]
    if (undefer.undo && removeDeferralNotes(database.sqlite, notes) > 0)
      compactNoteIndex(database.sqlite)
    return 'ok'
  })
}
