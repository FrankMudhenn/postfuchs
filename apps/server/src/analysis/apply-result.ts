import {
  contractUncertainFields,
  maxTagLength,
  type ContractCategory,
  type ContractUncertainField,
  type PaymentUserField,
} from '@postfuchs/shared'
import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  sql,
} from 'drizzle-orm'
import {
  contractDatedFields,
  contractDocuments,
  type ContractDatedField,
  type ContractFieldDates,
  contracts,
  documents,
  documentTags,
  payments,
  tags,
} from '../db/schema.js'
import {
  assignCase,
  isAnalysisPaymentStatus,
  refreshCase,
  removeEmptyCase,
  type AnalysisTransaction,
} from './cases.js'
import {
  convertExtraction,
  normalizeReference,
  toCalendarDate,
} from './conversions.js'
import type { Extraction, StoredUncertainField } from './extraction-schema.js'
import { applyDetectedTasks } from '../tasks/detected.js'
import { activeDocuments } from '../documents/active.js'
import {
  applySenderDetails,
  findOrCreateSenderByName,
  resolveSender,
} from './senders.js'
import { assessReminder } from '../payments/remainder.js'
import { dayOfStored, letterDateOf, sureLetterDateOf } from '../calendar.js'

/**
 * Whether the user's confirmed remainder of this payment still counts
 * (#35), as the user saw it before this analysis.
 */
function confirmedRemainderCounts(
  tx: AnalysisTransaction,
  payment: typeof payments.$inferSelect,
) {
  if (payment.remainderConfirmedAt === null) return false
  const rows = tx
    .select({
      id: payments.id,
      caseId: payments.caseId,
      status: payments.status,
      amountCents: payments.amountCents,
      principalCents: payments.principalCents,
      currency: payments.currency,
      remainderCents: payments.remainderCents,
      remainderBasisCents: payments.remainderBasisCents,
      // A paid payment whose letter is in the trash or deleted still counts
      // as paid (#81), with the letter's details copied to it.
      docType: sql<
        string | null
      >`coalesce(${activeDocuments.docType}, ${payments.deletedLetterDocType})`,
      invoiceNumber: sql<
        string | null
      >`coalesce(${activeDocuments.invoiceNumber}, ${payments.deletedLetterInvoiceNumber})`,
      dunningLevel: payments.dunningLevel,
      // The letter date read with certainty (see sureLetterDateSql).
      sureLetterDate: sureLetterDateOf(activeDocuments),
      onBehalf: sql<boolean>`coalesce(${activeDocuments.creditorId}, ${payments.deletedLetterCreditorId}) IS NOT NULL`,
      // Confirmed by opening a crossed reminder in another case (#122).
      confirmedElsewhere: sql<number>`${payments.crossedOpenedAt} IS NOT NULL AND ${payments.remainderConfirmedAt} = ${payments.crossedOpenedAt} AND ${payments.crossedOpenedCaseId} IS NOT ${payments.caseId}`,
    })
    // trash-guard: payments of letters not in the trash, and paid ones
    .from(payments)
    .leftJoin(activeDocuments, eq(activeDocuments.id, payments.documentId))
    .where(
      and(
        eq(payments.caseId, payment.caseId),
        or(isNotNull(activeDocuments.id), eq(payments.status, 'bezahlt')),
      ),
    )
    .all()
    .map((row) => ({
      ...row,
      reminder:
        row.docType === 'mahnung' ||
        row.dunningLevel > 0 ||
        Boolean(row.onBehalf),
      normalizedInvoice: normalizeReference(row.invoiceNumber),
      confirmedElsewhere: Boolean(row.confirmedElsewhere),
    }))
  const self = rows.find(({ id }) => id === payment.id)
  return self !== undefined && assessReminder(self, rows).confirmationCurrent
}

function replaceTags(
  tx: AnalysisTransaction,
  documentId: number,
  keywords: string[],
  userEdited: boolean,
) {
  // Once the user edited a letter's tags, they are the letter's tags: removed
  // AI tags stay removed and no new ones are added.
  if (userEdited) return
  // Folder links PostFuchs made (#113) are not keywords: folders/filing.ts
  // works them out after the analysis.
  tx.delete(documentTags)
    .where(
      and(
        eq(documentTags.documentId, documentId),
        eq(documentTags.origin, 'ai'),
        isNull(documentTags.filedBy),
      ),
    )
    .run()
  const unique = new Map<string, string>()
  for (const keyword of keywords) {
    const name = keyword
      .trim()
      .slice(0, maxTagLength)
      .replace(/[\uD800-\uDBFF]$/u, '')
      .trimEnd()
    const key = name.toLowerCase()
    if (name && !unique.has(key)) unique.set(key, name)
    if (unique.size === 6) break
  }
  if (unique.size === 0) return

  const userNames = new Set(
    tx
      .select({ name: tags.name })
      // trash-guard: the tags of the letter being analysed
      .from(documentTags)
      .innerJoin(tags, eq(tags.id, documentTags.tagId))
      .where(
        and(
          eq(documentTags.documentId, documentId),
          eq(documentTags.origin, 'user'),
        ),
      )
      .all()
      .map(({ name }) => name.toLowerCase()),
  )
  const known = tx.select().from(tags).orderBy(asc(tags.id)).all()
  for (const [key, name] of unique) {
    if (userNames.has(key)) continue
    const existing = known.find(
      (candidate) => candidate.name.toLowerCase() === key,
    )
    // A keyword that names a folder would put the letter into it past the
    // order of filing (#113); only the analysis' folder suggestion may.
    if (existing?.shelfPosition != null) continue
    const tag = existing ?? tx.insert(tags).values({ name }).returning().get()
    tx.insert(documentTags)
      .values({ documentId, tagId: tag.id })
      .onConflictDoNothing()
      .run()
  }
}

type Converted = ReturnType<typeof convertExtraction>

/** The contract details this letter marks as uncertain, by contract field. */
function contractUncertainty(
  result: Extraction,
  uncertain: Converted['uncertain'],
): Set<ContractUncertainField> {
  const fields = new Set<ContractUncertainField>()
  const numberFromLetter = result.contract?.contract_number == null
  if (
    uncertain.has('contract.contract_number') ||
    (numberFromLetter && uncertain.has('contract_number'))
  )
    fields.add('contract_number')
  if (uncertain.has('contract.premium_amount')) fields.add('premium')
  if (uncertain.has('contract.end_date')) fields.add('end_date')
  if (uncertain.has('contract.notice_period')) fields.add('notice_period')
  if (uncertain.has('contract.next_premium_change'))
    fields.add('next_premium_change')
  return fields
}

function replaceContract(
  tx: AnalysisTransaction,
  document: typeof documents.$inferSelect,
  senderId: number | undefined,
  result: Extraction,
  converted: Converted,
  letterDate: string | null,
) {
  // Contracts assigned or detached by hand are the letter's contracts: the
  // analysis neither adds nor removes any of its links.
  if (document.userFields.includes('contract')) return
  const documentId = document.id
  const links = tx
    .select()
    // trash-guard: the links of the letter being analysed
    .from(contractDocuments)
    .where(eq(contractDocuments.documentId, documentId))
    .all()
  const previousAiContracts = links
    .filter(({ origin }) => origin === 'ai')
    .map(({ contractId }) => contractId)
  tx.delete(contractDocuments)
    .where(
      and(
        eq(contractDocuments.documentId, documentId),
        eq(contractDocuments.origin, 'ai'),
      ),
    )
    .run()
  // Contracts the analysis created that no letter points to any more are removed,
  // so repeated analyses never leave duplicates behind. Anything the user
  // touched (notes, corrected details, marked as ended) stays.
  const removeOrphans = () => {
    for (const contractId of previousAiContracts) {
      const stillLinked = tx
        .select({ id: contractDocuments.contractId })
        // trash-guard: a letter in the trash keeps its contract for its restore
        .from(contractDocuments)
        .where(eq(contractDocuments.contractId, contractId))
        .get()
      if (!stillLinked) {
        tx.delete(contracts)
          .where(
            and(
              eq(contracts.id, contractId),
              eq(contracts.origin, 'ai'),
              isNull(contracts.notes),
              isNull(contracts.endedOn),
              sql`${contracts.userFields} = '[]'`,
              // A filing rule of the user names it (#113).
              sql`NOT EXISTS (SELECT 1 FROM filing_rule WHERE contract_id = ${contracts.id})`,
            ),
          )
          .run()
      }
    }
  }
  const details = result.contract
  // A contract the user assigned by hand is the letter's contract.
  const userLinked = links.some(({ origin }) => origin === 'user')
  if (!details || senderId === undefined || userLinked) {
    // A contract the user worked on (created, corrected or ended it) keeps
    // the letters the analysis gave it, even if the letter no longer names a
    // contract (architektur.md, "Von Hand").
    for (const contract of previousAiContracts.length === 0
      ? []
      : tx
          .select()
          .from(contracts)
          .where(inArray(contracts.id, previousAiContracts))
          .all()) {
      if (
        contract.origin === 'user' ||
        contract.userFields.length > 0 ||
        contract.endedOn !== null
      )
        tx.insert(contractDocuments)
          .values({ contractId: contract.id, documentId, origin: 'ai' })
          .run()
    }
    removeOrphans()
    return
  }

  const contractNumber = details.contract_number ?? result.contract_number
  const normalizedNumber = normalizeReference(contractNumber)
  const providerContracts = tx
    .select()
    .from(contracts)
    .where(eq(contracts.providerId, senderId))
    .orderBy(asc(contracts.id))
    .all()
  // Without a number, a contract of the same kind is only the same contract if
  // the titles do not contradict each other (Hausrat is not Haftpflicht).
  const title = details.title?.trim().toLowerCase() ?? ''
  const sameKind = providerContracts.filter(
    (contract) =>
      // A category set by hand decides whether it is an insurance.
      (contract.userFields.includes('category')
        ? (contract.category === 'versicherung') ===
          (details.kind === 'versicherung')
        : contract.kind === details.kind) &&
      (!title ||
        !contract.title ||
        contract.title.trim().toLowerCase() === title),
  )
  const withoutNumber = (candidates: typeof sameKind) =>
    candidates.find(({ id }) => previousAiContracts.includes(id)) ??
    (candidates.length === 1 ? candidates[0] : undefined)
  // A contract the user worked on (created, corrected or ended it) keeps the
  // letters the analysis gave it, even if a detail no longer matches, e.g.
  // after the user corrected a misread contract number.
  const touchedContracts =
    previousAiContracts.length === 0
      ? []
      : tx
          .select()
          .from(contracts)
          .where(inArray(contracts.id, previousAiContracts))
          .orderBy(asc(contracts.id))
          .all()
          .filter(
            (contract) =>
              // A provider corrected by hand is the right one, whatever
              // sender the analysis reads.
              (contract.providerId === senderId ||
                contract.userFields.includes('provider')) &&
              (contract.origin === 'user' ||
                contract.userFields.length > 0 ||
                contract.endedOn !== null),
          )
  const touched = touchedContracts[0]
  // A number found for the first time joins the one fitting contract that has
  // no number yet, just as the reverse order does.
  // A contract with exactly the number read comes first, then the touched one.
  const byNumber = normalizedNumber
    ? providerContracts.find(
        (contract) =>
          normalizeReference(contract.contractNumber) === normalizedNumber &&
          // A category set by hand keeps letters read as the other kind
          // away; a letter already linked to the contract stays with it.
          (previousAiContracts.includes(contract.id) ||
            !contract.userFields.includes('category') ||
            (contract.category === 'versicherung') ===
              (details.kind === 'versicherung')),
      )
    : undefined
  const existing =
    byNumber ??
    touched ??
    (normalizedNumber
      ? withoutNumber(sameKind.filter((c) => !c.contractNumber))
      : withoutNumber(sameKind))

  // An insurance is always grouped as one, whatever the category says.
  const category: ContractCategory =
    details.kind === 'versicherung'
      ? 'versicherung'
      : details.category === 'versicherung'
        ? 'sonstiges'
        : details.category
  const noticePeriod = details.notice_period?.trim() || null
  const read = {
    title: details.title,
    contractNumber,
    premiumCents: converted.premiumCents,
    premiumInterval: details.premium_interval,
    endDate: converted.contractDates.endDate,
    noticePeriod,
    nextPremiumChange: converted.contractDates.nextPremiumChange,
  }
  const letterUncertain = contractUncertainty(result, converted.uncertain)
  // Each detail remembers the date of the letter it came from (#177).
  const datedValues: Record<ContractDatedField, unknown> = {
    title: read.title,
    premium: read.premiumCents,
    end_date: read.endDate,
    notice_period: read.noticePeriod,
    next_premium_change: read.nextPremiumChange,
  }
  const readValues = { ...datedValues, contract_number: read.contractNumber }
  // Only values this letter actually gave can be uncertain readings.
  const isUncertainReading = (field: ContractUncertainField) =>
    letterUncertain.has(field) && readValues[field] != null
  const contract =
    existing ??
    tx
      .insert(contracts)
      .values({
        ...read,
        kind: details.kind,
        category,
        providerId: senderId,
        uncertainFields: contractUncertainFields.filter(isUncertainReading),
        fieldDates:
          letterDate === null
            ? {}
            : Object.fromEntries(
                contractDatedFields
                  .filter((field) => datedValues[field] != null)
                  .map((field) => [field, letterDate]),
              ),
      })
      .returning()
      .get()
  if (existing?.origin === 'ai') {
    // The premium and dates shown are the ones in force: an older letter (e.g.
    // the original policy after a premium adjustment) does not overwrite them.
    const otherLetterDate = letterDateOf(documents)
    const otherLetters = tx
      .select({
        newest: sql<string | null>`max(${otherLetterDate})`,
        sameDateCount: sql<number>`count(*) FILTER (WHERE ${otherLetterDate} = ${letterDate})`,
      })
      // Letters in the trash still count, so restoring them brings their
      // details back (#81).
      // trash-guard: see above
      .from(contractDocuments)
      // trash-guard: see above
      .innerJoin(documents, eq(documents.id, contractDocuments.documentId))
      .where(
        and(
          eq(contractDocuments.contractId, existing.id),
          ne(contractDocuments.documentId, documentId),
        ),
      )
      .get()
    const newest = otherLetters?.newest
    const hasSameDateLetter = (otherLetters?.sameDateCount ?? 0) > 0
    const current =
      newest == null || (letterDate !== null && letterDate >= newest)
    // Details corrected by hand stay as the user set them.
    const own = new Set(existing.userFields)
    const flags = new Set(existing.uncertainFields)
    const take = (field: ContractUncertainField, value: unknown) => {
      if (own.has(field) || value == null) return false
      if (isUncertainReading(field)) flags.add(field)
      else flags.delete(field)
      return true
    }
    const takeNumber = !existing.contractNumber
    const update: Partial<typeof contracts.$inferInsert> = {}
    if (current && !own.has('category')) {
      update.kind = details.kind
      update.category = category
    }
    if (takeNumber && take('contract_number', read.contractNumber))
      update.contractNumber = read.contractNumber
    // A detail is replaced only by a letter at least as new as the one it
    // came from, so the newest letter that states it wins, whatever the scan
    // order (#177). A detail without a stored date counts as coming from the
    // newest other letter.
    const fieldDates: ContractFieldDates = { ...existing.fieldDates }
    const fills = (field: ContractDatedField, known: unknown) => {
      if (known == null) return true
      const from = existing.fieldDates[field] ?? newest
      return from == null || (letterDate !== null && letterDate >= from)
    }
    const rememberDate = (field: ContractDatedField) => {
      if (letterDate === null) delete fieldDates[field]
      else fieldDates[field] = letterDate
    }
    const takeDated = (
      field: Exclude<ContractDatedField, 'title'>,
      known: string | number | null,
      value: string | number | null,
      intervalChanged = false,
    ) => {
      if (!fills(field, known) || !take(field, value)) return false
      rememberDate(field)
      // Two letters of the same date that disagree: the value kept is unsure.
      if (
        known !== null &&
        existing.fieldDates[field] === letterDate &&
        (known !== value || intervalChanged) &&
        hasSameDateLetter
      )
        flags.add(field)
      return true
    }
    if (fills('title', existing.title) && !own.has('title') && read.title) {
      update.title = read.title
      rememberDate('title')
    }
    if (
      takeDated(
        'premium',
        existing.premiumCents,
        read.premiumCents,
        existing.premiumInterval !== read.premiumInterval,
      )
    ) {
      // Amount and interval come from the same letter (#177).
      update.premiumCents = read.premiumCents
      update.premiumInterval = read.premiumInterval
    } else if (
      current &&
      existing.premiumCents == null &&
      !own.has('premium') &&
      read.premiumInterval
    ) {
      // Without any amount, an interval alone comes from the newest letter.
      update.premiumInterval = read.premiumInterval
    }
    if (takeDated('end_date', existing.endDate, read.endDate))
      update.endDate = read.endDate
    if (takeDated('notice_period', existing.noticePeriod, read.noticePeriod))
      update.noticePeriod = read.noticePeriod
    if (
      takeDated(
        'next_premium_change',
        existing.nextPremiumChange,
        read.nextPremiumChange,
      )
    )
      update.nextPremiumChange = read.nextPremiumChange
    update.fieldDates = fieldDates
    update.uncertainFields = contractUncertainFields.filter((field) =>
      flags.has(field),
    )
    tx.update(contracts).set(update).where(eq(contracts.id, existing.id)).run()
  }
  tx.insert(contractDocuments)
    .values({ documentId, contractId: contract.id })
    .onConflictDoNothing()
    .run()
  // What the user touched wins: each contract they worked on keeps the
  // letter, even when another contract matches the number read (#212).
  for (const { id } of touchedContracts)
    tx.insert(contractDocuments)
      .values({ documentId, contractId: id })
      .onConflictDoNothing()
      .run()
  removeOrphans()
}

type Claim = NonNullable<ReturnType<typeof convertExtraction>['payment']>
type PaymentRow = typeof payments.$inferSelect

/** A stored payment as a claim, as the case rules compare claims. */
function claimOf(row: PaymentRow): Claim {
  return {
    amountCents: row.amountCents,
    principalCents: row.principalCents,
    currency: row.currency,
    recipient: row.recipient,
    iban: row.iban,
    invalidIban: row.invalidIban,
    referenceText: row.referenceText,
    dueDate: row.dueDate,
    dunningLevel: row.dunningLevel,
  }
}

/** The new reading, with every field the user set by hand kept (#118). */
function keepHandFields(reading: Claim, row: PaymentRow): Claim {
  const hand = new Set(row.userFields)
  return {
    ...reading,
    ...(hand.has('amount') ? { amountCents: row.amountCents } : {}),
    ...(hand.has('principal_amount')
      ? { principalCents: row.principalCents }
      : {}),
    ...(hand.has('currency') ? { currency: row.currency } : {}),
    ...(hand.has('recipient') ? { recipient: row.recipient } : {}),
    ...(hand.has('iban')
      ? { iban: row.iban, invalidIban: row.invalidIban }
      : {}),
    ...(hand.has('reference') ? { referenceText: row.referenceText } : {}),
    ...(hand.has('due_date') ? { dueDate: row.dueDate } : {}),
  }
}

export function applyAnalysisResult(
  tx: AnalysisTransaction,
  document: typeof documents.$inferSelect,
  extraction: Extraction,
  now: Date,
) {
  // A type the user chose by hand also decides payment and case rules.
  const result: Extraction =
    document.userFields.includes('doc_type') && document.docType !== null
      ? { ...extraction, document_type: document.docType }
      : extraction
  const converted = convertExtraction(result)
  const { uncertain, payment } = converted
  // Fields the user corrected in the filing before the analysis finished; the
  // analysis fills in everything else (a correction after it marks the whole
  // row as the user's, see db/schema.ts).
  const manual = new Set(document.userFields)
  const own = (field: (typeof document.userFields)[number]) =>
    document.origin === 'user' || manual.has(field)
  // Without a readable letter date the receipt date stands in, marked uncertain,
  // so the letter still has a place in its case's history.
  let letterDate = converted.letterDate
  const dateByHand = manual.has('letter_date')
  if (dateByHand) {
    letterDate = document.letterDate
    uncertain.delete('letter_date')
  }
  // Marked as such (#90): a letter really dated on its arrival day and read
  // uncertainly is not the same.
  const fromArrival = letterDate === null
  if (letterDate === null) {
    letterDate = toCalendarDate(dayOfStored(document.receivedAt) ?? '')
    // Uncertain for the case assignment: the arrival day only places the
    // letter in time and never proves a copy. A date the user emptied on
    // purpose is no uncertain reading, so the mark is not stored (#109).
    uncertain.add('letter_date')
  }
  if (manual.has('sender')) uncertain.delete('sender_name')
  if (manual.has('doc_type')) uncertain.delete('document_type')
  const sender = resolveSender(
    tx,
    { ...document, origin: own('sender') ? 'user' : 'ai' },
    result.sender_name,
  )
  // A debt collector's or lawyer's letter about someone else's claim: the
  // original creditor as named in the letter (#19).
  // A creditor read uncertainly is only kept as read: no claim is joined
  // on a guess, and the letter shows the hint to check its case.
  // Only a debt collector or lawyer writes on someone else's behalf: a
  // creditor read from any other letter is ignored.
  const collector =
    result.sender_kind === 'inkasso_anwalt' || sender?.kind === 'inkasso_anwalt'
  const namedCreditor =
    collector && result.creditor_name && !uncertain.has('creditor_name')
      ? findOrCreateSenderByName(tx, result.creditor_name)
      : undefined
  const creditor =
    namedCreditor && namedCreditor.id !== sender?.id ? namedCreditor : undefined
  const existing = tx
    .select()
    // trash-guard: the payments of the letter being analysed
    .from(payments)
    .where(eq(payments.documentId, document.id))
    .orderBy(asc(payments.id))
    .all()
  const aiPayment = existing.find(({ origin }) => origin === 'ai')
  const userPayment = existing.find(({ origin }) => origin === 'user')
  // What the user set or confirmed by hand on the detected payment (#118).
  const hand = new Set(aiPayment?.userFields ?? [])
  // The claim of this letter as it stands after this analysis:
  // - a payment the user added is never changed and never doubled; its
  //   details still decide the case;
  // - once the user removed the letter's payment, the analysis adds none;
  // - fields the user set on a detected payment stay as they are;
  // - a detected payment the user touched stays even if no payment is read.
  let payable: Claim | null
  if (userPayment) payable = null
  else if (document.paymentDismissedAt !== null && !aiPayment) payable = null
  else if (aiPayment && payment) payable = keepHandFields(payment, aiPayment)
  else payable = payment
  // A detected payment that outlives a reading without payment: one the
  // user touched (#118) or settled; a settled payment the analysis never
  // changes. Its claim still decides the case, so the letter does not leave
  // its payment behind or join another claim's case (#156).
  const kept =
    !payable &&
    aiPayment &&
    (hand.size > 0 ||
      // A payment the user postponed is one the user worked on.
      aiPayment.deferredUntil !== null ||
      !isAnalysisPaymentStatus(aiPayment.status))
      ? claimOf(aiPayment)
      : null
  // One with a confirmed remainder (#35) outlives it while the remainder
  // still counts (decided below, with the letter as now read); until then
  // it is treated as kept.
  const remainderKept =
    !payable && !kept && aiPayment && aiPayment.remainderConfirmedAt !== null
      ? claimOf(aiPayment)
      : null
  const claim = userPayment
    ? claimOf(userPayment)
    : (payable ?? kept ?? remainderKept)
  // A field set by hand is no uncertain reading; without a payment of the
  // analysis there is nothing to be uncertain about.
  for (const name of [...uncertain]) {
    if (!name.startsWith('payment.')) continue
    const field = name.slice('payment.'.length)
    if (
      userPayment ||
      (!payable && !aiPayment) ||
      hand.has(field as PaymentUserField)
    )
      uncertain.delete(name)
  }
  // A payment kept as it was (#118: touched by the user, or its amount
  // unreadable this time) keeps the marks of the fields the user has not
  // checked: they still need checking before a GiroCode.
  if (
    (kept || remainderKept || converted.paymentUnreadable) &&
    aiPayment &&
    !userPayment
  ) {
    for (const name of document.uncertainFields) {
      if (
        name.startsWith('payment.') &&
        !hand.has(name.slice('payment.'.length) as PaymentUserField)
      )
        uncertain.add(name)
    }
  }

  // A later reading alone cannot check an IBAN the user still needs to verify,
  // as long as the payment still has one. A mark set after a change of sender
  // stays even on an account the user only checked: only typing it ends it
  // (#214).
  const ibanAfter = claim ?? (aiPayment ? claimOf(aiPayment) : null)
  if (
    aiPayment &&
    !userPayment &&
    !aiPayment.ibanByHand &&
    (ibanAfter?.iban != null || ibanAfter?.invalidIban != null) &&
    document.uncertainFields.includes('payment.iban')
  ) {
    uncertain.add('payment.iban')
  }
  // A payment whose account this reading does not replace keeps the account
  // read under the letter's former sender: kept without this reading, or
  // settled (the analysis never changes it), or with an account the user
  // marked as checked. That account is unchecked for another sender read
  // now, so it vouches for nothing there (see senders/ibans.ts). Only an
  // account the user typed stays as it is (#214).
  if (
    aiPayment &&
    !userPayment &&
    (payable
      ? hand.has('iban') || !isAnalysisPaymentStatus(aiPayment.status)
      : kept || remainderKept || converted.paymentUnreadable) &&
    !aiPayment.ibanByHand &&
    aiPayment.iban !== null &&
    // Only a change between two known senders: a reading without sender
    // vouches for nothing anyway, and must not taint the one read before.
    sender !== undefined &&
    sender !== null &&
    document.senderId !== null &&
    sender.id !== document.senderId
  ) {
    uncertain.add('payment.iban')
  }

  // A letter with a payment the user added keeps its case (#118): the
  // analysis must not move that claim away and reopen another one.
  // So does a settled payment if the reading finds no payment or a
  // different currency. Moving it could reopen a copy of the paid claim
  // or supersede an unrelated claim (#156).
  const settled =
    aiPayment !== undefined && !isAnalysisPaymentStatus(aiPayment.status)
  const ownCase =
    own('case') ||
    userPayment !== undefined ||
    (settled && payable?.currency !== aiPayment.currency)
  const priorCaseId = ownCase
    ? document.caseId
    : (document.caseId ?? aiPayment?.caseId ?? null)
  // An invoice number set by hand decides the case, not the one read.
  if (manual.has('invoice_number')) uncertain.delete('invoice_number')
  let caseId = assignCase(
    tx,
    {
      id: document.id,
      origin: ownCase ? 'user' : 'ai',
      settled,
      // If the amount is unreadable, the stored payment stays with the letter.
      currency: converted.paymentUnreadable
        ? aiPayment?.currency
        : claim?.currency,
    },
    priorCaseId,
    sender,
    manual.has('invoice_number')
      ? { ...result, invoice_number: document.invoiceNumber }
      : result,
    letterDate,
    claim,
    uncertain,
    creditor,
  )
  // A letter that keeps its case keeps the hint that the case is unsure.
  if (ownCase && document.uncertainFields.includes('case'))
    uncertain.add('case')
  // A kept claim keeps its letter: without a readable amount the letter stays
  // with its payment rather than leaving it behind in the old case.
  if (
    caseId === null &&
    converted.paymentUnreadable &&
    aiPayment &&
    !own('case')
  ) {
    caseId = aiPayment.caseId
  }
  if (caseId !== document.caseId) {
    tx.update(documents)
      .set({ caseId })
      .where(eq(documents.id, document.id))
      .run()
  }

  // What the analysis read, whoever owns the letter: the spelling decides
  // where the letter goes when the user splits a merged sender.
  tx.update(documents)
    .set({
      senderNameRead: result.sender_name,
      creditorId: creditor?.id ?? null,
      creditorNameRead: result.creditor_name ?? null,
      // Whether that name assigned the letter, also when it is the writer's.
      creditorNameUsed: namedCreditor !== undefined,
    })
    .where(eq(documents.id, document.id))
    .run()
  // Kind and contact details belong to the sender the analysis read, not to
  // one the user chose by hand for this letter.
  if (sender && !own('sender') && letterDate)
    applySenderDetails(tx, sender.id, result, letterDate)

  // The payment's marks follow this reading alone only where this analysis
  // writes the payment (below): not without a case and not for a settled
  // payment. Otherwise it also keeps the marks of what it shows (those of
  // fields not set by hand), so no mark is lost: e.g. the uncertain account
  // of a sender's first letter must not turn trusted (#156).
  if (
    payable &&
    aiPayment &&
    (caseId === null || !isAnalysisPaymentStatus(aiPayment.status))
  ) {
    for (const name of document.uncertainFields)
      if (
        name.startsWith('payment.') &&
        !hand.has(name.slice('payment.'.length) as PaymentUserField)
      )
        uncertain.add(name)
  }
  if (document.origin === 'ai') {
    tx.update(documents)
      .set({
        ...(manual.has('sender') ? {} : { senderId: sender?.id ?? null }),
        ...(manual.has('letter_date')
          ? {}
          : { letterDate, letterDateFromArrival: fromArrival }),
        ...(manual.has('doc_type') ? {} : { docType: result.document_type }),
        subject: result.subject,
        ...(manual.has('summary') ? {} : { summary: result.summary }),
        customerNumber: result.customer_number,
        contractNumber: result.contract_number,
        fileNumber: result.file_number,
        // Set by hand with the letter's payment (#118).
        ...(manual.has('invoice_number')
          ? {}
          : { invoiceNumber: result.invoice_number }),
        uncertainFields: [...uncertain].filter(
          (name) => !(dateByHand && name === 'letter_date'),
        ),
      })
      .where(eq(documents.id, document.id))
      .run()
  } else {
    // A letter the user edited keeps its own details, its case and their
    // marks, but the payment below follows this analysis: its marks must,
    // too, or a new uncertain amount or account would reach the GiroCode
    // unchecked.
    const followsAnalysis = (name: StoredUncertainField) =>
      name.startsWith('payment.')
    tx.update(documents)
      .set({
        uncertainFields: [
          ...new Set([
            ...document.uncertainFields.filter(
              (name) => !followsAnalysis(name),
            ),
            ...[...uncertain].filter(followsAnalysis),
          ]),
        ],
      })
      .where(eq(documents.id, document.id))
      .run()
  }

  if (payable && caseId !== null) {
    const fields = {
      ...payable,
      recipient: payable.recipient ?? sender?.name ?? 'Unbekannt',
    }
    if (aiPayment && !isAnalysisPaymentStatus(aiPayment.status)) {
      // A paid (or otherwise settled) payment keeps the amounts it was settled with.
      tx.update(payments)
        .set({ caseId })
        .where(eq(payments.id, aiPayment.id))
        .run()
    } else if (aiPayment) {
      tx.update(payments)
        .set({ ...fields, caseId })
        .where(eq(payments.id, aiPayment.id))
        .run()
    } else {
      tx.insert(payments)
        .values({ ...fields, caseId, documentId: document.id })
        .run()
    }
  } else if ((converted.paymentUnreadable || kept) && aiPayment) {
    // The amount could not be read this time, or the user worked on the
    // payment by hand (#118): the claim stays as it was.
    if (caseId !== null && aiPayment.caseId !== caseId) {
      tx.update(payments)
        .set({ caseId })
        .where(eq(payments.id, aiPayment.id))
        .run()
    }
  } else if (
    !payable &&
    aiPayment &&
    aiPayment.paidAt === null &&
    isAnalysisPaymentStatus(aiPayment.status)
  ) {
    // A remainder the user confirmed keeps its payment (#35): a re-analysis
    // never drops it. The payment moves with its letter where the remainder
    // still counts (#156).
    const target = caseId ?? aiPayment.caseId
    if (remainderKept && target !== aiPayment.caseId) {
      tx.update(payments)
        .set({ caseId: target })
        .where(eq(payments.id, aiPayment.id))
        .run()
      // Where the confirmation does not count, the reminder's full amount
      // must not supersede that case's claim: letter and payment stay in
      // the case the user confirmed the remainder in.
      if (!confirmedRemainderCounts(tx, { ...aiPayment, caseId: target })) {
        tx.update(payments)
          .set({ caseId: aiPayment.caseId })
          .where(eq(payments.id, aiPayment.id))
          .run()
        tx.update(documents)
          .set({ caseId: aiPayment.caseId })
          .where(eq(documents.id, document.id))
          .run()
      }
    }
    if (!remainderKept) {
      tx.delete(payments).where(eq(payments.id, aiPayment.id)).run()
      // Without a payment there is nothing left to check.
      const marks = tx
        .select({ uncertainFields: documents.uncertainFields })
        // trash-guard: the letter being analysed
        .from(documents)
        .where(eq(documents.id, document.id))
        .get()!.uncertainFields
      tx.update(documents)
        .set({
          uncertainFields: marks.filter((name) => !name.startsWith('payment.')),
        })
        .where(eq(documents.id, document.id))
        .run()
    }
  }
  // A payment the user added moves with its letter (#118).
  if (userPayment && caseId !== null && userPayment.caseId !== caseId) {
    tx.update(payments)
      .set({ caseId })
      .where(eq(payments.id, userPayment.id))
      .run()
  }

  const affectedCases = new Set([
    caseId,
    aiPayment?.caseId,
    userPayment?.caseId,
  ])
  affectedCases.add(document.caseId)
  for (const id of affectedCases) {
    if (id == null) continue
    refreshCase(tx, id)
    removeEmptyCase(tx, id)
  }
  replaceTags(
    tx,
    document.id,
    result.keywords,
    document.userFields.includes('tags'),
  )
  replaceContract(tx, document, sender?.id, result, converted, letterDate)
  applyDetectedTasks(tx, document.id, result.tasks, now)
}
