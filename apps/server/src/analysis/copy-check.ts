import { eq, sql } from 'drizzle-orm'
import { cases, payments } from '../db/schema.js'
import { activeDocuments } from '../documents/active.js'
import {
  dueUncertainSql,
  isCopyOf,
  refreshCase,
  type AnalysisDb,
} from './cases.js'
import { normalizeReference } from './conversions.js'
import { letterDateOf } from '../calendar.js'

/** A payment that counts as superseded but would be open under the case rules. */
export type WronglySuperseded = {
  paymentId: number
  documentId: number
  caseId: number
  letterDate: string
  amountCents: number
  currency: string
}

class DryRun extends Error {}
class Changed extends Error {}

/** A status the case rules would change. */
export type PlannedChange = WronglySuperseded & { from: string; to: string }

type Transaction = Parameters<Parameters<AnalysisDb['transaction']>[0]>[0]

/** Recomputes the cases (all, or the given ones) and lists what changed. */
function recompute(tx: Transaction, only?: number[]): PlannedChange[] {
  const before = tx
    .select({
      paymentId: payments.id,
      documentId: activeDocuments.id,
      caseId: payments.caseId,
      status: payments.status,
      letterDate: letterDateOf(activeDocuments),
      amountCents: payments.amountCents,
      currency: payments.currency,
    })
    // trash-guard: payments of letters not in the trash (inner join, #81)
    .from(payments)
    .innerJoin(activeDocuments, eq(activeDocuments.id, payments.documentId))
    .all()
    .filter((row) => only === undefined || only.includes(row.caseId))
  for (const caseId of new Set(before.map((row) => row.caseId)))
    refreshCase(tx, caseId)
  const after = new Map(
    tx
      .select({ id: payments.id, status: payments.status })
      // trash-guard: the statuses of the payments read above, by their ID
      .from(payments)
      .all()
      .map((row) => [row.id, row.status]),
  )
  return before.flatMap((row) => {
    const to = after.get(row.paymentId)
    return to === undefined || to === row.status
      ? []
      : [
          {
            paymentId: row.paymentId,
            documentId: row.documentId,
            caseId: row.caseId,
            letterDate: row.letterDate,
            amountCents: row.amountCents,
            currency: row.currency,
            from: row.status,
            to,
          },
        ]
  })
}

const key = (changes: PlannedChange[]) =>
  changes
    .map(({ paymentId, from, to }) => `${paymentId}:${from}:${to}`)
    .sort()
    .join(',')

/**
 * Recomputes the cases inside a transaction and rolls it back: lists every
 * payment status the case rules would change, and changes nothing. Payments
 * the user settled are never among them; the case rules leave them alone.
 */
function dryRun(db: AnalysisDb, only?: number[]): PlannedChange[] {
  let changes: PlannedChange[] = []
  try {
    db.transaction((tx) => {
      changes = recompute(tx, only)
      throw new DryRun()
    })
  } catch (error) {
    if (!(error instanceof DryRun)) throw error
  }
  return changes
}

/**
 * Finds payments that are "ersetzt" although the current case rules would
 * show them as open, e.g. a yearly notice an older rule took for a copy of
 * the paid notice of the year before (#75). Changes nothing.
 */
export function findWronglySuperseded(db: AnalysisDb): WronglySuperseded[] {
  return dryRun(db)
    .filter(({ from, to }) => from === 'ersetzt' && to === 'offen')
    .map((row) => ({
      paymentId: row.paymentId,
      documentId: row.documentId,
      caseId: row.caseId,
      letterDate: row.letterDate,
      amountCents: row.amountCents,
      currency: row.currency,
    }))
}

/** Every status change recomputing these cases would make. Changes nothing. */
export function plannedChanges(db: AnalysisDb, caseIds: number[]) {
  return dryRun(db, caseIds)
}

/** A case an older rule gave several claims of their own (#75). */
export type MixedCase = {
  caseId: number
  letters: { documentId: number; letterDate: string }[]
  /**
   * The user created or edited the case, or assigned one of its letters by
   * hand: a re-analysis keeps it as it is, only the user can split it.
   */
  byHand: boolean
}

/**
 * Cases with several claims of their own (letters other than reminders)
 * that are no copies of one another, e.g. several years of one tax notice
 * under one file number. Only the newest of them can be open there; a
 * re-analysis of the newer letters moves them into cases of their own.
 * Changes nothing.
 */
export function findMixedCases(db: AnalysisDb): MixedCase[] {
  const rows = db
    .select({
      caseId: payments.caseId,
      documentId: activeDocuments.id,
      amountCents: payments.amountCents,
      currency: payments.currency,
      dunningLevel: payments.dunningLevel,
      dueDate: payments.dueDate,
      dueUncertain: dueUncertainSql,
      letterDate: letterDateOf(activeDocuments),
      dateUncertain: sql<number>`${activeDocuments.letterDate} IS NULL OR 'letter_date' IN (SELECT value FROM json_each(${activeDocuments.uncertainFields}))`,
      invoiceNumber: activeDocuments.invoiceNumber,
      docType: activeDocuments.docType,
      onBehalf: sql<number>`${activeDocuments.creditorId} IS NOT NULL`,
      byHand: sql<number>`${cases.origin} = 'user' OR ${activeDocuments.origin} = 'user' OR 'case' IN (SELECT value FROM json_each(${activeDocuments.userFields}))`,
    })
    // trash-guard: payments of letters not in the trash (inner join, #81)
    .from(payments)
    .innerJoin(activeDocuments, eq(activeDocuments.id, payments.documentId))
    .innerJoin(cases, eq(cases.id, payments.caseId))
    .all()
    // Reminders, also those read as another type, belong to their claim.
    .filter(
      (row) =>
        row.docType !== 'mahnung' && row.dunningLevel === 0 && !row.onBehalf,
    )
  const byCase = new Map<number, typeof rows>()
  for (const row of rows)
    byCase.set(row.caseId, [...(byCase.get(row.caseId) ?? []), row])
  const identity = (row: (typeof rows)[number]) => ({
    amountCents: row.amountCents,
    currency: row.currency,
    dunningLevel: row.dunningLevel,
    certainDate: row.dateUncertain ? '' : row.letterDate,
    dueDate: row.dueUncertain ? null : row.dueDate,
    invoice: normalizeReference(row.invoiceNumber),
  })
  return [...byCase]
    .filter(([, claims]) =>
      claims.some((claim, index) =>
        claims
          .slice(index + 1)
          .some((other) => !isCopyOf(identity(claim), identity(other))),
      ),
    )
    .map(([caseId, claims]) => ({
      caseId,
      byHand: claims.some((claim) => Boolean(claim.byHand)),
      letters: claims
        .map(({ documentId, letterDate }) => ({ documentId, letterDate }))
        .sort(
          (a, b) =>
            a.letterDate.localeCompare(b.letterDate) ||
            a.documentId - b.documentId,
        ),
    }))
    .sort((a, b) => a.caseId - b.caseId)
}

/** Recomputes the given cases, so their payments show as the rules say. */
export function refreshCases(db: AnalysisDb, caseIds: number[]) {
  db.transaction((tx) => {
    for (const caseId of new Set(caseIds)) refreshCase(tx, caseId)
  })
}

/**
 * Recomputes the given cases only if that changes exactly what the user was
 * shown (plannedChanges); otherwise (e.g. a letter was analysed meanwhile)
 * changes nothing.
 */
export function applyPlannedChanges(
  db: AnalysisDb,
  caseIds: number[],
  shown: PlannedChange[],
): 'ok' | 'changed' {
  try {
    db.transaction((tx) => {
      if (key(recompute(tx, caseIds)) !== key(shown)) throw new Changed()
    })
    return 'ok'
  } catch (error) {
    if (error instanceof Changed) return 'changed'
    throw error
  }
}
