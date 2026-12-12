import { legacyPaymentStatus } from '@postfuchs/shared'
import {
  and,
  asc,
  count,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  sql,
} from 'drizzle-orm'
import type { openDatabase } from '../database.js'
import { cases, documents, payments, senders } from '../db/schema.js'
import {
  letterDateOf,
  settledOnOfPayment,
  sureLetterDateOf,
} from '../calendar.js'
import { activeDocument, activeDocuments } from '../documents/active.js'
import { normalizeReference } from './conversions.js'
import type { Extraction, StoredUncertainField } from './extraction-schema.js'

export type AnalysisDb = ReturnType<typeof openDatabase>['db']
export type AnalysisTransaction = Parameters<
  Parameters<AnalysisDb['transaction']>[0]
>[0]

const documentTypeLabels: Record<Extraction['document_type'], string> = {
  rechnung: 'Rechnung',
  mahnung: 'Mahnung',
  bescheid: 'Bescheid',
  vertrag: 'Vertrag',
  info: 'Information',
  werbung: 'Werbung',
  sonstiges: 'Sonstiges',
}

/** Statuses the case rules derive; the user sets the others. */
const analysisPaymentStatuses = ['offen', 'ersetzt', 'altbestand'] as const

/**
 * Closed claims a reminder without matching reference numbers may still
 * belong to, by its amount, only when no open claim fits: a paid one (#35,
 * the reminder may have crossed the payment) or one from "Altbestand" (#15,
 * an old invoice that may not have been paid). Several of them are a hint,
 * never an assignment.
 */
const settledClaimStatuses: readonly string[] = ['bezahlt', legacyPaymentStatus]

export function isAnalysisPaymentStatus(status: string): boolean {
  return analysisPaymentStatuses.some((candidate) => candidate === status)
}

type CaseRow = typeof cases.$inferSelect
type Match = { case?: CaseRow; ambiguous: boolean }
type CasePayment = {
  amountCents: number
  principalCents: number | null
  currency: string
  referenceText: string | null
  dueDate: string | null
  dunningLevel: number
}

/** What tells two letters with the same claim apart, or shows they are one. */
export type ClaimIdentity = {
  amountCents: number
  currency: string
  dunningLevel: number
  /** Letter date, '' when it is not certain. */
  certainDate: string
  dueDate: string | null
  /** Normalized invoice number, '' without one. */
  invoice: string
}

/**
 * A copy of the same letter (#75): same amount, currency and dunning level,
 * and something that shows it is the same letter, not the same claim of
 * another period: the same certain letter date or the same due date. Two
 * different invoice numbers are never a copy; an equal one alone is not
 * enough. A yearly notice over the same amount is therefore a new claim.
 */
export function isCopyOf(letter: ClaimIdentity, other: ClaimIdentity) {
  if (
    letter.amountCents !== other.amountCents ||
    letter.currency !== other.currency ||
    letter.dunningLevel !== other.dunningLevel
  )
    return false
  // Two invoice numbers that differ tell the claims apart; an equal one
  // alone does not prove a copy (a number repeated every year).
  if (
    letter.invoice !== '' &&
    other.invoice !== '' &&
    letter.invoice !== other.invoice
  )
    return false
  return (
    (letter.certainDate !== '' && letter.certainDate === other.certainDate) ||
    (letter.dueDate !== null && letter.dueDate === other.dueDate)
  )
}

/** Whether the letter date is missing or was read uncertainly. */
const dateUncertainSql = sql<number>`${activeDocuments.letterDate} IS NULL OR 'letter_date' IN (SELECT value FROM json_each(${activeDocuments.uncertainFields}))`

/**
 * Whether the due date was read uncertainly (e.g. computed from "within two
 * weeks"): then it proves nothing about a copy (#75).
 */
export const dueUncertainSql = sql<number>`'payment.due_date' IN (SELECT value FROM json_each(${activeDocuments.uncertainFields}))`

/**
 * The claims (payments of letters other than reminders) of a case, apart
 * from the letter being analysed. A paid claim whose letter is in the trash
 * or deleted (#81) still counts, with the letter's details copied to its
 * payment: it is still the claim of its case, so a new invoice with the
 * same (reused) number joins it only as a copy.
 */
function caseClaims(
  tx: AnalysisTransaction,
  caseId: number,
  document: CaseDocument,
  /**
   * Whether a paid claim without its letter counts. It holds back a letter
   * joining the case, but never moves a letter out of the case it is in
   * (e.g. the copy of a paid letter on re-analysis): it can never prove a
   * copy, having no certain date.
   */
  withoutLetter = true,
) {
  return (
    tx
      .select({
        amountCents: payments.amountCents,
        currency: payments.currency,
        dunningLevel: payments.dunningLevel,
        dueDate: payments.dueDate,
        // Without its letter nothing tells whether the due date was read
        // surely either: in doubt it proves no copy, and the claim stays
        // apart and open.
        dueUncertain: sql<number>`${activeDocuments.id} IS NULL OR ${dueUncertainSql}`,
        date: paymentDate,
        // Without its letter nothing tells whether the date was read
        // surely: it then proves no copy (dateUncertainSql is true).
        dateUncertain: dateUncertainSql,
        invoiceNumber: sql<
          string | null
        >`coalesce(${activeDocuments.invoiceNumber}, ${payments.deletedLetterInvoiceNumber})`,
      })
      // trash-guard: claims of letters not in the trash, and paid ones
      .from(payments)
      .leftJoin(activeDocuments, eq(activeDocuments.id, payments.documentId))
      .where(
        and(
          eq(payments.caseId, caseId),
          inCurrency(document),
          or(isNull(payments.documentId), ne(payments.documentId, document.id)),
          withoutLetter
            ? or(isNotNull(activeDocuments.id), eq(payments.status, 'bezahlt'))
            : isNotNull(activeDocuments.id),
          sql`coalesce(${activeDocuments.docType}, ${payments.deletedLetterDocType}, '') <> 'mahnung'`,
          // A collector's letter reminds of the creditor's claim (#19).
          sql`coalesce(${activeDocuments.creditorId}, ${payments.deletedLetterCreditorId}) IS NULL`,
          eq(payments.dunningLevel, 0),
        ),
      )
      .all()
      .map((row): ClaimIdentity => ({
        amountCents: row.amountCents,
        currency: row.currency,
        dunningLevel: row.dunningLevel,
        certainDate: row.dateUncertain ? '' : row.date,
        dueDate: row.dueUncertain ? null : row.dueDate,
        invoice: normalizeReference(row.invoiceNumber),
      }))
  )
}

// Letters in the trash do not count for cases (#81): read through
// activeDocuments (see documents/active.ts).
const effectiveDate = letterDateOf(activeDocuments)
// The same for a payment, whose letter may be in the trash or deleted: then
// the letter date copied to the payment counts.
const paymentDate = sql<string>`coalesce(${effectiveDate}, ${payments.deletedLetterDate})`

/**
 * All cases of one sender with the reference numbers of their letters (other
 * than the letter being analysed). A case the analysis created takes its
 * numbers only from its letters, so an outdated reading of this letter does
 * not count; a case the user created also counts its own numbers.
 */
function senderCases(
  tx: AnalysisTransaction,
  senderId: number,
  documentId: number,
  /** Cases of letters written on the sender's behalf instead (#19). */
  onBehalf = false,
) {
  const rows = tx
    .select({
      case: cases,
      documentInvoice: activeDocuments.invoiceNumber,
      documentFile: activeDocuments.fileNumber,
    })
    .from(cases)
    .leftJoin(
      activeDocuments,
      and(
        eq(activeDocuments.caseId, cases.id),
        ne(activeDocuments.id, documentId),
      ),
    )
    .where(
      onBehalf
        ? sql`${cases.id} IN (SELECT x.case_id FROM ${sql.raw(activeDocument)} x WHERE x.creditor_id = ${senderId} AND x.id <> ${documentId})`
        : eq(cases.senderId, senderId),
    )
    .orderBy(asc(cases.id))
    .all()
  const byId = new Map<
    number,
    { case: CaseRow; invoices: Set<string>; files: Set<string> }
  >()
  for (const row of rows) {
    const entry = byId.get(row.case.id) ?? {
      case: row.case,
      invoices: new Set<string>(),
      files: new Set<string>(),
    }
    const own = row.case.origin === 'user'
    for (const number of [
      own ? row.case.invoiceNumber : null,
      row.documentInvoice,
    ]) {
      const normalized = normalizeReference(number)
      if (normalized) entry.invoices.add(normalized)
    }
    for (const number of [own ? row.case.fileNumber : null, row.documentFile]) {
      const normalized = normalizeReference(number)
      if (normalized) entry.files.add(normalized)
    }
    byId.set(row.case.id, entry)
  }
  // A paid claim whose letter was deleted (#81) keeps its invoice number on
  // the payment, so a later reminder still finds its case.
  const kept = tx
    .select({
      caseId: payments.caseId,
      invoice: payments.deletedLetterInvoiceNumber,
    })
    // trash-guard: paid payments without a letter, by their copied number
    .from(payments)
    .leftJoin(activeDocuments, eq(activeDocuments.id, payments.documentId))
    .where(
      and(
        eq(payments.status, 'bezahlt'),
        isNull(activeDocuments.id),
        inArray(payments.caseId, [...byId.keys()]),
      ),
    )
    .all()
  for (const { caseId, invoice } of kept) {
    const normalized = normalizeReference(invoice)
    if (normalized) byId.get(caseId)?.invoices.add(normalized)
  }
  return [...byId.values()]
}

/**
 * The file numbers of a case's claim: those of its letters other than
 * reminders and letters on a creditor's behalf (and the case's own number,
 * if the user created the case).
 */
function claimFiles(
  tx: AnalysisTransaction,
  found: CaseRow,
  documentId: number,
  /**
   * For a claim (not a reminder) the creditor's own reminders count too:
   * an invoice never joins reminders under another file number. Letters
   * on a creditor's behalf never count (#19), nor letters without a
   * payment (e.g. an accompanying letter with a file number of its own).
   */
  withReminders = false,
) {
  const files = new Set<string>()
  if (found.origin === 'user') {
    const own = normalizeReference(found.fileNumber)
    if (own) files.add(own)
  }
  for (const { file } of tx
    .select({ file: activeDocuments.fileNumber })
    .from(activeDocuments)
    .where(
      and(
        eq(activeDocuments.caseId, found.id),
        ne(activeDocuments.id, documentId),
        isNull(activeDocuments.creditorId),
        withReminders
          ? // trash-guard: the payment of an active letter, which is checked here
            sql`EXISTS (SELECT 1 FROM ${payments} p WHERE p.document_id = ${activeDocuments.id})`
          : and(
              or(
                isNull(activeDocuments.docType),
                ne(activeDocuments.docType, 'mahnung'),
              ),
              // Only a letter with a claim of its own (a payment without a
              // dunning level), never an accompanying letter (#156).
              // trash-guard: the payment of an active letter, which is checked here
              sql`EXISTS (SELECT 1 FROM ${payments} p WHERE p.document_id = ${activeDocuments.id} AND p.dunning_level = 0)`,
            ),
      ),
    )
    .all()) {
    const normalized = normalizeReference(file)
    if (normalized) files.add(normalized)
  }
  return files
}

function single(candidates: { case: CaseRow }[]): Match {
  return candidates.length === 1
    ? { case: candidates[0]!.case, ambiguous: false }
    : { ambiguous: candidates.length > 1 }
}

/**
 * A different invoice number means a different claim, even under the same
 * file number (e.g. two tax assessments with one tax number).
 */
function conflicts(invoice: string, invoices: Set<string>) {
  return invoice !== '' && invoices.size > 0 && !invoices.has(invoice)
}

function matchByReference(
  candidates: ReturnType<typeof senderCases>,
  invoice: string,
  file: string,
): Match {
  if (invoice) {
    const match = single(candidates.filter((c) => c.invoices.has(invoice)))
    if (match.case || match.ambiguous) return match
  }
  if (!file) return { ambiguous: false }
  return single(
    candidates.filter(
      (c) => c.files.has(file) && !conflicts(invoice, c.invoices),
    ),
  )
}

/**
 * Letters without matching reference numbers, compared in the same currency:
 * a dunning letter belongs to the open claim whose amount it repeats (as total
 * or as principal) and whose invoice is not dated after it, and only without
 * such an open claim to the one paid or old ("Altbestand") claim it repeats
 * (a reminder that crossed the payment, or the reminder of an old invoice);
 * an invoice scanned after
 * its dunning letters belongs to the case whose dunning letter (not dated
 * before it) names its amount as principal, or as total when the dunning
 * letter adds no fees. Two invoices are only joined as copies of one another
 * (same date, amount and payment reference), never by amount alone, because
 * monthly invoices often have equal amounts.
 */
function matchByAmount(
  tx: AnalysisTransaction,
  candidates: ReturnType<typeof senderCases>,
  documentType: Extraction['document_type'],
  invoice: string,
  letterDate: string | null,
  payment: CasePayment,
  documentId: number,
): Match {
  // A letter with a dunning level is a reminder, whatever type was read.
  const reminderLike = documentType === 'mahnung' || payment.dunningLevel > 0
  if (!reminderLike && documentType !== 'rechnung') return { ambiguous: false }
  const amounts = [payment.amountCents, payment.principalCents].filter(
    (amount): amount is number => amount !== null,
  )
  const allowed = candidates.filter((c) => !conflicts(invoice, c.invoices))
  if (allowed.length === 0) return { ambiguous: false }
  const rows = tx
    .select({
      caseId: payments.caseId,
      amountCents: payments.amountCents,
      principalCents: payments.principalCents,
      referenceText: payments.referenceText,
      // A paid claim whose letter is in the trash or deleted (#81) still
      // counts, with the letter's details copied to its payment.
      docType: sql<
        Extraction['document_type'] | null
      >`coalesce(${activeDocuments.docType}, ${payments.deletedLetterDocType})`,
      date: paymentDate,
      status: payments.status,
      legacy: sql<boolean>`coalesce(${activeDocuments.legacy}, 0) = 1`.mapWith(
        Boolean,
      ),
      legacyOpenedAt: payments.legacyOpenedAt,
      dunningLevel: payments.dunningLevel,
      onBehalf: sql<boolean>`coalesce(${activeDocuments.creditorId}, ${payments.deletedLetterCreditorId}) IS NOT NULL`,
    })
    // trash-guard: payments of letters not in the trash, and paid ones
    .from(payments)
    .leftJoin(activeDocuments, eq(activeDocuments.id, payments.documentId))
    .where(
      and(
        eq(payments.currency, payment.currency),
        or(isNotNull(activeDocuments.id), eq(payments.status, 'bezahlt')),
        inArray(
          payments.caseId,
          allowed.map((c) => c.case.id),
        ),
        // On re-analysis the letter's own payment is no other claim.
        or(isNull(payments.documentId), ne(payments.documentId, documentId)),
      ),
    )
    .all()
  const reference = normalizeReference(payment.referenceText)
  const casesOf = (keep: (row: (typeof rows)[number]) => boolean) => {
    const matching = new Set(rows.filter(keep).map((row) => row.caseId))
    return allowed.filter((c) => matching.has(c.case.id))
  }
  // Cases with a payment that is really open (not only by their status, and
  // not only through the letter being analysed).
  const openCases = new Set(
    rows.filter((row) => row.status === 'offen').map((row) => row.caseId),
  )
  // The date of each case's claim (its oldest letter that is no reminder).
  const claimStart = new Map<number, string>()
  for (const row of rows) {
    if (row.docType === 'mahnung' || row.dunningLevel > 0 || row.onBehalf)
      continue
    const start = claimStart.get(row.caseId)
    if (start === undefined || row.date < start)
      claimStart.set(row.caseId, row.date)
  }
  if (reminderLike) {
    const repeats = (row: (typeof rows)[number]) =>
      // A claim is never older than the letter it starts with; other
      // dunning letters of the claim may come in any order.
      (row.docType === 'mahnung' ||
        letterDate === null ||
        row.date <= letterDate) &&
      (amounts.includes(row.amountCents) ||
        (row.principalCents !== null && amounts.includes(row.principalCents)))
    // An open claim: any of its letters counts, also one a later reminder
    // superseded (e.g. the original notice under a fee-only reminder).
    const open = casesOf(
      (row) =>
        (row.status === 'offen' || row.status === 'ersetzt') &&
        openCases.has(row.caseId) &&
        // Never a claim younger than the reminder (#75).
        (letterDate === null ||
          (claimStart.get(row.caseId) ?? '') <= letterDate) &&
        // An old letter not opened by hand is a closed claim (see below).
        !(row.legacy && row.legacyOpenedAt === null) &&
        repeats(row),
    )
    if (open.length > 0) return single(open)
    // A reminder after a payment (#35) or of an old invoice (#15). Several
    // such claims of the same amount stay a hint, never an assignment.
    // The claim itself (the case's oldest letter) must not be younger than
    // the reminder, also when the matching payment is a later reminder.
    const startOf = new Map<number, string>()
    for (const row of rows) {
      const start = startOf.get(row.caseId)
      if (start === undefined || row.date < start)
        startOf.set(row.caseId, row.date)
    }
    return single(
      casesOf(
        (row) =>
          (settledClaimStatuses.includes(row.status) ||
            // An old letter not opened by hand stays a candidate even once
            // a newer letter of its case superseded it, e.g. on re-analysis.
            (row.legacy && row.legacyOpenedAt === null)) &&
          repeats(row) &&
          (letterDate === null ||
            (startOf.get(row.caseId) ?? '') <= letterDate),
      ),
    )
  }
  return single(
    casesOf((row) => {
      // A letter with a dunning level, or one on a creditor's behalf, is a
      // reminder whatever type was read (as for the letter itself above),
      // so the order of scanning never decides.
      if (row.docType === 'mahnung' || row.dunningLevel > 0 || row.onBehalf)
        return (
          (letterDate === null || row.date >= letterDate) &&
          (row.principalCents ?? row.amountCents) === payment.amountCents
        )
      return (
        row.docType === 'rechnung' &&
        reference !== '' &&
        normalizeReference(row.referenceText) === reference &&
        row.date === letterDate &&
        row.amountCents === payment.amountCents
      )
    }),
  )
}

/**
 * Whether the case has a claim of its own (no reminder) that is open or only
 * superseded, apart from this letter: it would be open without it.
 */
function hasOpenClaim(
  tx: AnalysisTransaction,
  caseId: number,
  document: CaseDocument,
  /** Only claims over more than this amount count. */
  above?: number,
) {
  return (
    tx
      .select({ id: payments.id })
      // trash-guard: claims of letters not in the trash only (inner join, #81)
      .from(payments)
      .innerJoin(activeDocuments, eq(activeDocuments.id, payments.documentId))
      .where(
        and(
          eq(payments.caseId, caseId),
          inCurrency(document),
          ne(payments.documentId, document.id),
          or(
            isNull(activeDocuments.docType),
            ne(activeDocuments.docType, 'mahnung'),
          ),
          // A collector's letter reminds of the creditor's claim (#19).
          isNull(activeDocuments.creditorId),
          eq(payments.dunningLevel, 0),
          inArray(payments.status, ['offen', 'ersetzt']),
          above === undefined
            ? undefined
            : sql`${payments.amountCents} > ${above}`,
          or(
            eq(activeDocuments.legacy, false),
            sql`${payments.legacyOpenedAt} IS NOT NULL`,
          ),
        ),
      )
      .get() !== undefined
  )
}

/** Whether a payment of the case, apart from this letter, has the amount or principal the reminder names. */
function repeatsCase(
  tx: AnalysisTransaction,
  caseId: number,
  documentId: number,
  payment: CasePayment,
) {
  const amounts = [payment.amountCents, payment.principalCents].filter(
    (amount): amount is number => amount !== null,
  )
  return (
    tx
      .select({
        amountCents: payments.amountCents,
        principalCents: payments.principalCents,
        currency: payments.currency,
      })
      // trash-guard: claims of letters not in the trash only (inner join, #81)
      .from(payments)
      .innerJoin(activeDocuments, eq(activeDocuments.id, payments.documentId))
      .where(
        and(eq(payments.caseId, caseId), ne(payments.documentId, documentId)),
      )
      .all()
      .some(
        (row) =>
          row.currency === payment.currency &&
          (amounts.includes(row.amountCents) ||
            (row.principalCents !== null &&
              amounts.includes(row.principalCents))),
      )
  )
}

/** Date of the oldest claim (no reminder) in a case, apart from this letter. */
function caseStart(
  tx: AnalysisTransaction,
  caseId: number,
  document: CaseDocument,
) {
  return (
    tx
      .select({ start: sql<string | null>`min(${effectiveDate})` })
      // trash-guard: claims of letters not in the trash only (inner join, #81)
      .from(payments)
      .innerJoin(activeDocuments, eq(activeDocuments.id, payments.documentId))
      .where(
        and(
          eq(payments.caseId, caseId),
          inCurrency(document),
          ne(payments.documentId, document.id),
          or(
            isNull(activeDocuments.docType),
            ne(activeDocuments.docType, 'mahnung'),
          ),
          // A collector's letter reminds of the creditor's claim (#19).
          isNull(activeDocuments.creditorId),
          eq(payments.dunningLevel, 0),
        ),
      )
      .get()?.start ?? null
  )
}

/**
 * A case of reminders only fits a claim scanned after them when one of them
 * names its amount (as principal, or as total without principal) and none
 * is dated before it (as in matchByAmount).
 */
function remindersFit(
  tx: AnalysisTransaction,
  caseId: number,
  documentId: number,
  payment: CasePayment,
  letterDate: string | null,
  /**
   * The reminders name the claim's invoice number: a principal that covers
   * the claim (e.g. with the creditor's own fees, #19) is enough.
   */
  byNumber = false,
) {
  const rows = tx
    .select({
      amountCents: payments.amountCents,
      principalCents: payments.principalCents,
      date: effectiveDate,
    })
    // trash-guard: claims of letters not in the trash only (inner join, #81)
    .from(payments)
    .innerJoin(activeDocuments, eq(activeDocuments.id, payments.documentId))
    .where(
      and(
        eq(payments.caseId, caseId),
        eq(payments.currency, payment.currency),
        ne(payments.documentId, documentId),
      ),
    )
    .all()
  return (
    (rows.length === 0 ||
      rows.some((row) =>
        row.principalCents === null
          ? // Principal not read: its total covers the claim plus fees.
            row.amountCents >= payment.amountCents
          : byNumber
            ? row.principalCents >= payment.amountCents
            : row.principalCents === payment.amountCents,
      )) &&
    (letterDate === null || rows.every((row) => row.date >= letterDate))
  )
}

type CaseDocument = {
  id: number
  origin: 'ai' | 'user'
  /** Currency of the payment the letter will keep after this analysis. */
  currency: string | undefined
  settled: boolean
}

function inCurrency(document: CaseDocument) {
  return document.currency
    ? eq(payments.currency, document.currency)
    : undefined
}

/**
 * Check the currency of the matching invoice, then the file number, just
 * like matchByReference. A different invoice in a mixed case cannot supply
 * the currency. Without a matching number, consider all its payments.
 */
function otherCurrencyCases(
  tx: AnalysisTransaction,
  caseIds: number[],
  document: CaseDocument,
  invoice: string,
  file: string,
) {
  const excluded = new Set<number>()
  if (!document.currency || caseIds.length === 0) return excluded
  const rows = tx
    .select({
      caseId: payments.caseId,
      currency: payments.currency,
      invoice: sql<
        string | null
      >`coalesce(${activeDocuments.invoiceNumber}, ${payments.deletedLetterInvoiceNumber})`,
      file: activeDocuments.fileNumber,
    })
    // trash-guard: payments of active letters and retained paid claims
    .from(payments)
    .leftJoin(activeDocuments, eq(activeDocuments.id, payments.documentId))
    .where(
      and(
        inArray(payments.caseId, caseIds),
        or(isNotNull(activeDocuments.id), eq(payments.status, 'bezahlt')),
        // Keep the original in its own mixed case on an unchanged reading.
        // Its old currency must not count against a corrected reading.
        or(
          isNull(payments.documentId),
          ne(payments.documentId, document.id),
          eq(payments.currency, document.currency),
        ),
      ),
    )
    .all()
  const byCase = new Map<number, typeof rows>()
  for (const row of rows) {
    const group = byCase.get(row.caseId) ?? []
    group.push(row)
    byCase.set(row.caseId, group)
  }
  for (const [id, group] of byCase) {
    const byInvoice = group.filter(
      (p) => invoice && normalizeReference(p.invoice) === invoice,
    )
    const byFile = group.filter(
      (p) => file && normalizeReference(p.file) === file,
    )
    const relevant = byInvoice.length
      ? byInvoice
      : byFile.length
        ? byFile
        : group
    if (!relevant.some((p) => p.currency === document.currency))
      excluded.add(id)
  }
  return excluded
}

export function assignCase(
  tx: AnalysisTransaction,
  document: CaseDocument,
  previousCaseId: number | null,
  sender: typeof senders.$inferSelect | undefined,
  result: Extraction,
  letterDate: string | null,
  payment: CasePayment | null,
  uncertain: Set<StoredUncertainField>,
  /**
   * For a letter written on behalf of someone else's claim (debt collector,
   * lawyer): the original creditor. The creditor's cases are candidates too,
   * so the letter joins the claim it is about (#19).
   */
  creditor?: typeof senders.$inferSelect,
): number | null {
  const references = {
    customerNumber: result.customer_number,
    contractNumber: result.contract_number,
    fileNumber: result.file_number,
    invoiceNumber: result.invoice_number,
  }

  // A letter the user corrected keeps its case, including "no case".
  if (document.origin === 'user') return previousCaseId
  const previous =
    previousCaseId === null
      ? undefined
      : tx.select().from(cases).where(eq(cases.id, previousCaseId)).get()
  if (previous?.origin === 'user') return previous.id

  // The single place where a letter is assigned to a case. On re-analysis the
  // letter's own old numbers do not count, so a corrected reading can move it
  // to the right case; without a new match it stays where it was.
  let current = previous
  const invoice = normalizeReference(result.invoice_number)
  const file = normalizeReference(result.file_number)
  if (sender) {
    const otherLetters =
      previous === undefined
        ? 0
        : (tx
            .select({ count: count() })
            // trash-guard: letters in the trash keep their case
            .from(documents)
            .where(
              and(
                eq(documents.caseId, previous.id),
                ne(documents.id, document.id),
              ),
            )
            .get()?.count ?? 0)
    const all = senderCases(tx, sender.id, document.id)
    // A debt collector's letter belongs to a claim of the creditor it names:
    // the creditor's own cases and those opened on the creditor's behalf (by
    // any collector), never another claim the collector handles. The
    // creditor's own letter also finds a claim a collector wrote about (#19).
    const onBehalf = creditor && creditor.id !== sender.id
    // A letter on a creditor's behalf (debt collector, lawyer) reminds of the
    // creditor's claim, whatever type was read: never a claim of its own.
    const claimType: Extraction['document_type'] = onBehalf
      ? 'mahnung'
      : result.document_type
    if (onBehalf) all.length = 0
    const known = new Set(all.map((entry) => entry.case.id))
    for (const entry of onBehalf
      ? [
          ...senderCases(tx, creditor.id, document.id),
          ...senderCases(tx, creditor.id, document.id, true),
        ]
      : senderCases(tx, sender.id, document.id, true))
      if (!known.has(entry.case.id)) {
        known.add(entry.case.id)
        all.push(entry)
      }
    // A case a collector or lawyer runs for another creditor is that
    // creditor's claim, not one of the claimant's own (the case's sender is
    // the collector who opened it).
    const claimant = onBehalf ? creditor.id : sender.id
    const foreign = new Set(
      tx
        .select({ caseId: activeDocuments.caseId })
        .from(activeDocuments)
        .where(
          and(
            inArray(
              activeDocuments.caseId,
              all.map((entry) => entry.case.id),
            ),
            ne(activeDocuments.id, document.id),
            sql`${activeDocuments.creditorId} IS NOT NULL`,
            ne(activeDocuments.creditorId, claimant),
          ),
        )
        .all()
        .map((row) => row.caseId),
    )
    for (let index = all.length - 1; index >= 0; index -= 1)
      if (foreign.has(all[index]!.case.id)) all.splice(index, 1)
    const otherCurrencies = otherCurrencyCases(
      tx,
      all.map((entry) => entry.case.id),
      document,
      invoice,
      file,
    )
    if (previous && document.settled && otherCurrencies.has(previous.id)) {
      // A reference read in another currency must not move a settled claim
      // away from its copies and open them again.
      uncertain.add('case')
      return previous.id
    }
    // Without a new match the letter stays in its previous case only if that
    // case is its own or still fits the new reading (same sender, no other
    // invoice number).
    const previousEntry = all.find((c) => c.case.id === previous?.id)
    // Whether the letter names another file number than the case's claim:
    // for a reminder only the claim's own letters count, since reminders
    // and letters on a creditor's behalf may print numbers of their own;
    // for a claim also the creditor's reminders (never a collector's, #19).
    const otherFileThan = (found: CaseRow) => {
      if (file === '') return false
      const files = claimFiles(tx, found, document.id, identity !== null)
      return files.size > 0 && !files.has(file)
    }
    // One claim per case (#75): a letter with a claim of its own (not a
    // reminder) joins a case by its file number alone only as a copy of a
    // claim there, or a case without a claim of its own (e.g. its reminders
    // scanned first). A yearly notice under the same file number is a new
    // claim with a case of its own.
    const identity: ClaimIdentity | null =
      payment && claimType !== 'mahnung' && payment.dunningLevel === 0
        ? {
            amountCents: payment.amountCents,
            currency: payment.currency,
            dunningLevel: payment.dunningLevel,
            certainDate: uncertain.has('letter_date') ? '' : (letterDate ?? ''),
            dueDate: uncertain.has('payment.due_date') ? null : payment.dueDate,
            invoice,
          }
        : null
    const candidates = all.filter(
      ({ case: { id } }) =>
        (id !== previous?.id || otherLetters > 0) && !otherCurrencies.has(id),
    )
    const fitsClaimsOf = (caseId: number) => {
      if (!identity || !payment) return true
      const claims = caseClaims(tx, caseId, document)
      return claims.length === 0
        ? remindersFit(tx, caseId, document.id, payment, letterDate)
        : claims.some((claim) => isCopyOf(identity, claim))
    }
    // On re-analysis a letter stays in its case unless another claim of its
    // own is there that it is no copy of (#75).
    const keepPrevious =
      previous !== undefined &&
      !otherCurrencies.has(previous.id) &&
      (otherLetters === 0 ||
        (previousEntry !== undefined &&
          !conflicts(invoice, previousEntry.invoices) &&
          // A reminder that now reads another file number than its claim
          // does not stay with that claim (#156): in doubt both stay open.
          (identity !== null || onBehalf || !otherFileThan(previous)) &&
          (!identity ||
            caseClaims(tx, previous.id, document, false).every(
              (claim) => identity !== null && isCopyOf(identity, claim),
            ))))
    let match = matchByReference(candidates, invoice, file)
    const byInvoice =
      invoice !== '' && candidates.some((c) => c.invoices.has(invoice))
    // A reused invoice number (e.g. every year) is no proof either (#75):
    // with a claim of its own there, only a copy joins. A case of reminders
    // only takes the invoice they name.
    if (identity && byInvoice) {
      const invoiceCases = candidates.filter((c) => c.invoices.has(invoice))
      const copies = invoiceCases.filter((c) =>
        caseClaims(tx, c.case.id, document).some((claim) =>
          isCopyOf(identity, claim),
        ),
      )
      match = single(
        copies.length > 0
          ? copies
          : invoiceCases.filter(
              (c) =>
                caseClaims(tx, c.case.id, document).length === 0 &&
                // Reminders only that fit it (amount, none older); a date
                // read uncertainly says nothing about the order.
                remindersFit(
                  tx,
                  c.case.id,
                  document.id,
                  payment!,
                  identity.certainDate === '' ? null : identity.certainDate,
                  true,
                ),
            ),
      )
    }
    // A reminder whose invoice number several claims share (a number reused
    // every year) belongs to the one whose amount it repeats, never to a
    // younger claim (as with file numbers below).
    if (!identity && byInvoice && payment) {
      const notYounger = candidates.filter(
        (c) =>
          c.invoices.has(invoice) &&
          (letterDate === null ||
            (caseStart(tx, c.case.id, document) ?? '') <= letterDate),
      )
      // Also a single match must not be a claim younger than the reminder.
      const single_ = match.case
      if (single_ && !notYounger.some((c) => c.case.id === single_.id))
        match = { ambiguous: false }
    }
    if (!identity && byInvoice && match.ambiguous && payment) {
      const byAmount = matchByAmount(
        tx,
        candidates.filter(
          (c) =>
            c.invoices.has(invoice) &&
            (letterDate === null ||
              (caseStart(tx, c.case.id, document) ?? '') <= letterDate),
        ),
        claimType,
        invoice,
        letterDate,
        payment,
        document.id,
      )
      if (byAmount.case) match = byAmount
    }
    if (payment && file && !byInvoice && (match.case || match.ambiguous)) {
      const fileCases = candidates.filter(
        (c) => c.files.has(file) && !conflicts(invoice, c.invoices),
      )
      if (identity) {
        // A copy decides first; otherwise only a case without a claim.
        const copies = fileCases.filter((c) => {
          const claims = caseClaims(tx, c.case.id, document)
          return claims.some((claim) => isCopyOf(identity, claim))
        })
        match = single(
          copies.length > 0
            ? copies
            : fileCases.filter(
                (c) =>
                  caseClaims(tx, c.case.id, document).length === 0 &&
                  remindersFit(tx, c.case.id, document.id, payment, letterDate),
              ),
        )
      } else {
        // A reminder never joins a claim younger than itself; one whose file
        // number several claims share (e.g. yearly notices) belongs to the
        // one whose amount it repeats.
        const notYounger = fileCases.filter(
          (c) =>
            letterDate === null ||
            (caseStart(tx, c.case.id, document) ?? '') <= letterDate,
        )
        const single_ = match.case
        if (single_ && !notYounger.some((c) => c.case.id === single_.id))
          match = { ambiguous: false }
        const byAmount = matchByAmount(
          tx,
          notYounger,
          claimType,
          invoice,
          letterDate,
          payment,
          document.id,
        )
        if (byAmount.case && (match.ambiguous || !match.case)) match = byAmount
        // By its file number alone, a reminder that names no principal and
        // asks for less than the case's claim (e.g. a re-analysis now reads
        // only a fee) must not supersede that open claim: in doubt it stays
        // apart, unsure. A named principal, or a total covering the claim
        // plus fees, ties it to the claim.
        const one = match.case
        if (
          one &&
          payment.principalCents === null &&
          !repeatsCase(tx, one.id, document.id, payment) &&
          hasOpenClaim(tx, one.id, document, payment.amountCents)
        )
          match = { ambiguous: true }
      }
    }
    if (!match.case && !match.ambiguous && payment) {
      match = matchByAmount(
        tx,
        candidates,
        claimType,
        invoice,
        letterDate,
        payment,
        document.id,
      )
      // The amount alone never puts a claim into a case of another claim,
      // nor any letter (also a reminder) into a case of another file
      // number (#75). A reminder stays apart, unsure: it may still be about
      // that claim, but in doubt both stay open.
      const found = match.case
      const otherFile = found !== undefined && otherFileThan(found)
      if (found && identity && (!fitsClaimsOf(found.id) || otherFile))
        match = { ambiguous: false }
      // Not for a letter on a creditor's behalf: a collector or lawyer
      // prints a file number of its own (#19).
      else if (found && !identity && otherFile && !onBehalf)
        match = { ambiguous: true }
    }
    // An unclear reminder does not stay in a case whose own claim it would
    // otherwise supersede (e.g. a re-analysis now reads only a fee).
    const hidesClaim =
      !identity &&
      match.ambiguous &&
      previous !== undefined &&
      hasOpenClaim(tx, previous.id, document)
    current = match.case ?? (keepPrevious && !hidesClaim ? previous : undefined)
    const rejected = matchByReference(
      all.filter((entry) => otherCurrencies.has(entry.case.id)),
      invoice,
      file,
    )
    if (
      match.ambiguous ||
      (!match.case && (rejected.case || rejected.ambiguous))
    )
      uncertain.add('case')
  } else if (
    previous &&
    otherCurrencyCases(tx, [previous.id], document, invoice, file).size > 0
  ) {
    // A re-analysis without a sender must not fall back to another currency.
    if (!document.settled) current = undefined
    uncertain.add('case')
  }

  if (!current) {
    if (!payment) return null
    return tx
      .insert(cases)
      .values({
        ...references,
        senderId: sender?.id,
        title:
          result.subject ??
          `${documentTypeLabels[result.document_type]} ${sender?.name ?? 'Unbekannt'}`,
      })
      .returning({ id: cases.id })
      .get().id
  }

  return current.id
}

/**
 * Recomputes the current state of a case from all of its letters, ordered by
 * letter date (receipt date when the letter date is missing), so the order in
 * which letters are scanned never matters. Within each currency the newest
 * letter's payment is the open one and carries its amount, due date and
 * dunning level. Older open or superseded payments in that currency are
 * superseded.
 *
 * A payment of an old letter scanned later ("Altbestand", #15) counts as
 * settled on its letter date: it is never open, and like a settled payment it
 * keeps the case closed against every other letter dated on or before it and
 * against copies of it (same letter date, amount, currency and dunning
 * level). Without a certain letter date it holds back nothing. It has the status "altbestand" while it is the newest claim of the
 * case, else it is superseded. Once the user opens it by hand, it holds back
 * no other letter, and no letter from "Altbestand" holds it back: the user
 * decided it is open. A newer letter reopens the case.
 *
 * A payment the user settled (paid or "nothing to pay") is never changed. It
 * keeps the case closed against every letter dated on or before the day it
 * was paid (the payment date the user gave, else the day it was marked), so a
 * belatedly scanned older letter never reopens it; a copy of a settled letter
 * (see isCopyOf: same amount, currency and dunning level, and the same
 * certain letter date or due date) never reopens it. Only a newer letter with another claim (e.g. a reminder dated after
 * the payment) reopens the case. A case the analysis created also takes its
 * status (open while one of its payments is open), sender and reference
 * numbers from its letters; a case the user created or edited keeps them.
 */
export function refreshCase(tx: AnalysisTransaction, caseId: number) {
  const ordered = casePaymentsInOrder(tx, caseId)
  // Cases can still include several currencies, e.g. after a manual assignment.
  const groups = new Map<string, OrderedCasePayment[]>()
  for (const payment of ordered) {
    const group = groups.get(payment.currency) ?? []
    group.push(payment)
    groups.set(payment.currency, group)
  }
  for (const group of groups.values()) refreshStatuses(tx, group)
  const current =
    ordered.find((payment) => payment.status === 'offen') ??
    ordered.find((payment) => !isAnalysisPaymentStatus(payment.status))
  refreshCaseDetails(tx, caseId, ordered, current)
}

/**
 * The payments the case rules look at, newest letter first (see
 * refreshCase): payments of letters not in the trash, and what the user paid
 * even when its letter is in the trash or deleted (#81). The crossed
 * reminder hint (#122) reads the same order.
 */
export function casePaymentsInOrder(tx: AnalysisTransaction, caseId: number) {
  return (
    tx
      .select({
        id: payments.id,
        status: payments.status,
        amountCents: payments.amountCents,
        currency: payments.currency,
        dunningLevel: payments.dunningLevel,
        dueDate: payments.dueDate,
        dueUncertain: dueUncertainSql,
        // Without its letter (#81) the copied invoice number counts.
        invoiceNumber: sql<
          string | null
        >`coalesce(${activeDocuments.invoiceNumber}, ${payments.deletedLetterInvoiceNumber})`,
        legacy: activeDocuments.legacy,
        legacyOpenedAt: payments.legacyOpenedAt,
        crossedOpenedAt: payments.crossedOpenedAt,
        crossedOpenedCaseId: payments.crossedOpenedCaseId,
        caseId: payments.caseId,
        // Read uncertainly, the scan day standing in for a missing date, or no
        // letter date at all (e.g. removed by hand, or the letter deleted).
        dateUncertain: dateUncertainSql,
        date: paymentDate,
        settledOn: settledOnOfPayment,
        // For the crossed reminder hint (#122).
        documentId: activeDocuments.id,
        principalCents: payments.principalCents,
        reminder: sql<number>`${activeDocuments.docType} = 'mahnung' OR ${payments.dunningLevel} > 0 OR ${activeDocuments.creditorId} IS NOT NULL`,
        letterInvoiceNumber: sql<
          string | null
        >`coalesce(${activeDocuments.invoiceNumber}, ${payments.deletedLetterInvoiceNumber})`,
        sureLetterDate: sureLetterDateOf(activeDocuments),
        remainderCents: payments.remainderCents,
        remainderBasisCents: payments.remainderBasisCents,
        hintDismissedAt: activeDocuments.crossedHintDismissedAt,
      })
      // Payments of letters not in the trash, and what the user settled even
      // when its letter is in the trash or deleted (#81): a paid claim must
      // keep holding back older letters of the case.
      // trash-guard: joined with active letters, see the condition below
      .from(payments)
      .leftJoin(activeDocuments, eq(activeDocuments.id, payments.documentId))
      .where(
        and(
          eq(payments.caseId, caseId),
          or(
            isNotNull(activeDocuments.id),
            // Only "paid" outlives its letter (#81); "nothing to pay" goes
            // with it, so it holds nothing back once the letter is in the trash.
            eq(payments.status, 'bezahlt'),
          ),
        ),
      )
      .orderBy(
        sql`${paymentDate} desc`,
        // A copy of an already paid letter (same date) never reopens the claim.
        sql`case when ${payments.status} in ('offen', 'ersetzt', 'altbestand') then 1 else 0 end`,
        sql`${payments.dunningLevel} desc`,
        // A payment the user opened by hand comes before a copy of the same day.
        sql`case when ${payments.legacyOpenedAt} is not null then 0 else 1 end`,
        sql`${payments.documentId} desc`,
        sql`${payments.id} desc`,
      )
      .all()
  )
}

export type OrderedCasePayment = ReturnType<typeof casePaymentsInOrder>[number]

/**
 * The user opened this crossed reminder by hand (#122) in the case it is in
 * now; moved to another case, the mark no longer counts.
 */
export function crossedOpenedHere(
  payment: Pick<
    OrderedCasePayment,
    'crossedOpenedAt' | 'crossedOpenedCaseId' | 'caseId'
  >,
) {
  return (
    payment.crossedOpenedAt !== null &&
    payment.crossedOpenedCaseId === payment.caseId
  )
}

function refreshStatuses(
  tx: AnalysisTransaction,
  ordered: readonly OrderedCasePayment[],
) {
  type Row = OrderedCasePayment
  const derived = (payment: Row) => isAnalysisPaymentStatus(payment.status)
  // From "Altbestand" and not opened by hand.
  const held = (payment: Row) =>
    derived(payment) && payment.legacy && payment.legacyOpenedAt === null
  const identityOf = (payment: Row): ClaimIdentity => ({
    amountCents: payment.amountCents,
    currency: payment.currency,
    dunningLevel: payment.dunningLevel,
    certainDate: payment.dateUncertain ? '' : payment.date,
    dueDate: payment.dueUncertain ? null : payment.dueDate,
    invoice: normalizeReference(payment.invoiceNumber),
  })
  const settled = ordered.filter((p) => !derived(p))
  const settledUntil = settled.reduce<string | null>(
    (latest, { settledOn }) =>
      settledOn !== null && (latest === null || settledOn > latest)
        ? settledOn
        : latest,
    null,
  )
  const old = ordered.filter(held)
  // The latest letter date of "Altbestand". An old letter without a certain
  // date (e.g. the scan day standing in for it) says nothing about when its
  // claim was settled: it holds back only copies of itself, never a current
  // claim.
  const oldUntil = old.find((payment) => !payment.dateUncertain)?.date ?? null
  const current = ordered.find(
    (payment) =>
      !derived(payment) ||
      (!held(payment) &&
        (settledUntil === null ||
          payment.date > settledUntil ||
          // A reminder that crossed the payment, opened by hand (#122).
          crossedOpenedHere(payment)) &&
        // A copy of a settled letter (#75: the same letter, not the same
        // claim of another period) never reopens it.
        !settled.some((paid) =>
          isCopyOf(identityOf(payment), identityOf(paid)),
        ) &&
        // Opened by hand: the user decided this one is open.
        (payment.legacyOpenedAt !== null ||
          ((oldUntil === null || payment.date > oldUntil) &&
            // A copy of an old letter carries its date; the same amount in
            // another year (e.g. a yearly tax notice) is a new claim.
            // An old letter without a certain date proves nothing, not
            // even that a letter of the same scan day is a copy of it.
            !old.some(
              (other) =>
                // The same proof as for any copy (#75): letter date or
                // due date.
                !other.dateUncertain &&
                isCopyOf(identityOf(payment), identityOf(other)),
            )))),
  )
  // The newest claim of the case: the open one, a settled one, or one from
  // "Altbestand", which then shows as such.
  const newest = ordered.find(
    (payment) => payment === current || !derived(payment) || held(payment),
  )
  for (const payment of ordered) {
    if (!derived(payment)) continue
    const status =
      payment === current
        ? 'offen'
        : payment === newest
          ? 'altbestand'
          : 'ersetzt'
    if (payment.status !== status) {
      tx.update(payments)
        .set({ status })
        .where(eq(payments.id, payment.id))
        .run()
      payment.status = status
    }
  }
}

function refreshCaseDetails(
  tx: AnalysisTransaction,
  caseId: number,
  ordered: readonly OrderedCasePayment[],
  current: OrderedCasePayment | undefined,
) {
  const row = tx.select().from(cases).where(eq(cases.id, caseId)).get()
  if (row?.origin !== 'ai') return
  const letters = tx
    .select({
      // The claim belongs to the creditor a collector writes for (#19).
      senderId: sql<
        number | null
      >`coalesce(${activeDocuments.creditorId}, ${activeDocuments.senderId})`,
      customerNumber: activeDocuments.customerNumber,
      contractNumber: activeDocuments.contractNumber,
      fileNumber: activeDocuments.fileNumber,
      invoiceNumber: activeDocuments.invoiceNumber,
    })
    .from(activeDocuments)
    .where(eq(activeDocuments.caseId, caseId))
    .orderBy(sql`${effectiveDate} asc`, asc(activeDocuments.id))
    .all()
  const first = <K extends keyof (typeof letters)[number]>(key: K) =>
    letters.find((letter) => letter[key] !== null)?.[key] ?? null
  tx.update(cases)
    .set({
      dunningLevel: (current ?? ordered[0])?.dunningLevel ?? 0,
      // A case with payments is open exactly while one of them is open.
      ...(ordered.length > 0 && {
        status:
          current && isAnalysisPaymentStatus(current.status)
            ? ('offen' as const)
            : ('erledigt' as const),
      }),
      ...(letters.length > 0 && {
        senderId: first('senderId'),
        customerNumber: first('customerNumber'),
        contractNumber: first('contractNumber'),
        fileNumber: first('fileNumber'),
        invoiceNumber: first('invoiceNumber'),
      }),
    })
    .where(eq(cases.id, caseId))
    .run()
}

/**
 * A case the analysis opened exists for a claim. When re-analysis leaves it
 * without any payment, it is dissolved and its letters are detached.
 */
export function removeEmptyCase(tx: AnalysisTransaction, caseId: number) {
  const current = tx.select().from(cases).where(eq(cases.id, caseId)).get()
  if (current?.origin !== 'ai') return
  // A letter in the trash keeps its case, so it comes back with it (#81).
  const letterInTrash = tx
    .select({ id: documents.id })
    // trash-guard: exactly the letters in the trash
    .from(documents)
    .where(and(eq(documents.caseId, caseId), isNotNull(documents.deletedAt)))
    .get()
  if (letterInTrash) return
  // A letter the user corrected keeps its case, so the case stays.
  const userLetter = tx
    .select({ id: documents.id })
    // trash-guard: letters the user corrected, also those in the trash
    .from(documents)
    .where(
      and(
        eq(documents.caseId, caseId),
        or(
          eq(documents.origin, 'user'),
          sql`'case' IN (SELECT value FROM json_each(${documents.userFields}))`,
        ),
      ),
    )
    .get()
  if (userLetter) return
  const hasPayment = tx
    .select({ id: payments.id })
    // trash-guard: so do the payments of letters in the trash
    .from(payments)
    .where(eq(payments.caseId, caseId))
    .get()
  if (hasPayment) return
  tx.update(documents)
    .set({ caseId: null })
    .where(eq(documents.caseId, caseId))
    .run()
  tx.delete(cases).where(eq(cases.id, caseId)).run()
}
