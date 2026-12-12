import {
  paymentInputSchema,
  paymentUserFields,
  type PaymentInputParsed,
  type PaymentRemove,
  type PaymentUpdateParsed,
  type PaymentUserField,
} from '@postfuchs/shared'
import { refile } from '../folders/filing.js'
import { eq, sql } from 'drizzle-orm'
import { refreshCase, removeEmptyCase } from '../analysis/cases.js'
import { localToday } from '../calendar.js'
import type { openDatabase } from '../database.js'
import { cases, documents, payments } from '../db/schema.js'
import { activeDocuments } from '../documents/active.js'
import { markUserFields } from '../documents/queries.js'
import { addHistoryEntry } from '../notes/queries.js'
import {
  paymentHistoryText,
  type PaymentHistory,
  type PaymentSnapshot,
} from './history-text.js'
import { getPayment, unknownRecipient } from './queries.js'
import { paymentStamps } from './stamp.js'

type Database = ReturnType<typeof openDatabase>
type Transaction = Parameters<Parameters<Database['db']['transaction']>[0]>[0]
type PaymentRow = typeof payments.$inferSelect

/** Who changed a payment by hand, and when: for the letter's history. */
export type ByHand = { accountId: number; now: Date }

/** A payment as the history describes it. */
function snapshot(
  row: Pick<
    PaymentRow,
    | 'amountCents'
    | 'principalCents'
    | 'currency'
    | 'recipient'
    | 'iban'
    | 'referenceText'
    | 'dueDate'
  >,
  invoiceNumber: string | null,
): PaymentSnapshot {
  return {
    amountCents: row.amountCents,
    principalCents: row.principalCents,
    currency: row.currency,
    recipient: row.recipient,
    iban: row.iban,
    referenceText: row.referenceText,
    dueDate: row.dueDate,
    invoiceNumber,
  }
}

/**
 * Records a change by hand in the letter's history (#124), inside the
 * caller's transaction: the text is fixed now and never recomputed.
 */
function record(
  database: Database,
  documentId: number,
  history: PaymentHistory | null,
  by: ByHand,
) {
  if (history === null) return
  addHistoryEntry(database.sqlite, {
    documentId,
    kind: 'zahlung',
    ...history,
    accountId: by.accountId,
    now: by.now,
  })
}

// Payments by hand (#118). The user has the last word: what they add,
// change or remove the analysis never undoes (see analysis/apply-result.ts).
// One payment per letter, as the case rules expect: a letter that already
// has one gets it corrected instead.

const settled = new Set(['bezahlt', 'nicht_zu_bezahlen'])

function stamp(now: Date) {
  return now.toISOString().replace('T', ' ').slice(0, 23)
}

/** The payment details of an input, as stored. */
function storedDetails(input: PaymentInputParsed) {
  return {
    amountCents: input.amountCents,
    principalCents: input.principalCents,
    currency: input.currency,
    // Stored on one line, as the form and the GiroCode show it.
    recipient: shownText(input.recipient) ?? input.recipient,
    iban: input.iban,
    referenceText: shownText(input.referenceText),
    dueDate: input.dueDate,
  }
}

/**
 * Text as the form shows it: on one line (line breaks and runs of spaces as
 * one space), trimmed, empty as missing.
 */
function shownText(value: string | null) {
  const trimmed = value?.replace(/\s+/gu, ' ').trim() ?? ''
  return trimmed === '' ? null : trimmed
}

/** Whether a changed field keeps the limits of a payment entered by hand. */
function withinLimits(field: PaymentUserField, input: PaymentUpdateParsed) {
  const parsed = paymentInputSchema.shape
  switch (field) {
    case 'amount':
      return parsed.amountCents.safeParse(input.amountCents).success
    case 'principal_amount':
      return parsed.principalCents.safeParse(input.principalCents).success
    case 'recipient':
      return parsed.recipient.safeParse(input.recipient).success
    case 'reference':
      return parsed.referenceText.safeParse(input.referenceText).success
    default:
      return true
  }
}

/**
 * The fields whose value the input changes, with their new stored values.
 * Text the analysis read with spaces around it is the same text: the form
 * shows it trimmed.
 */
function changedFields(row: PaymentRow, input: PaymentUpdateParsed) {
  const values: {
    [field in PaymentUserField]: [boolean, Partial<PaymentRow>]
  } = {
    amount: [
      row.amountCents !== input.amountCents,
      { amountCents: input.amountCents },
    ],
    principal_amount: [
      row.principalCents !== input.principalCents,
      { principalCents: input.principalCents },
    ],
    currency: [
      shownText(row.currency)?.toUpperCase() !== input.currency,
      { currency: input.currency },
    ],
    recipient: [
      shownText(row.recipient) !== shownText(input.recipient),
      { recipient: shownText(input.recipient) ?? input.recipient },
    ],
    // A misread account of the letter no longer matters once the user
    // entered or cleared the account by hand.
    // Typed by hand: it no longer vouches for the sender (senders/ibans.ts).
    iban: [
      row.iban !== input.iban,
      { iban: input.iban, invalidIban: null, ibanByHand: true },
    ],
    reference: [
      shownText(row.referenceText) !== shownText(input.referenceText),
      { referenceText: shownText(input.referenceText) },
    ],
    due_date: [row.dueDate !== input.dueDate, { dueDate: input.dueDate }],
  }
  const fields = paymentUserFields.filter((field) => values[field][0])
  return {
    fields,
    set: Object.assign(
      {},
      ...fields.map((field) => values[field][1]),
    ) as Partial<PaymentRow>,
  }
}

/** Removes the letter's uncertain flags of these payment fields (or all). */
function clearPaymentFlags(
  tx: Transaction,
  documentId: number,
  fields: readonly PaymentUserField[] | 'all',
) {
  const names =
    fields === 'all' ? null : fields.map((field) => `payment.${field}`)
  tx.update(documents)
    .set({
      uncertainFields: sql`(
        SELECT coalesce(json_group_array(value), '[]')
        FROM json_each(${documents.uncertainFields})
        WHERE ${
          names === null
            ? sql`value NOT LIKE 'payment.%'`
            : sql`value NOT IN (SELECT value FROM json_each(${JSON.stringify(names)}))`
        }
      )`,
    })
    .where(eq(documents.id, documentId))
    .run()
}

/** Sets the letter's invoice number by hand, if the input changes it. */
function setInvoiceNumber(
  database: Database,
  document: { id: number; invoiceNumber: string | null },
  invoiceNumber: string | null,
  /** Typed into the form for a new payment: the user's even if equal. */
  typed = false,
) {
  if (!typed && shownText(document.invoiceNumber) === shownText(invoiceNumber))
    return
  database.sqlite
    .prepare('UPDATE document SET invoice_number = ? WHERE id = ?')
    .run(invoiceNumber, document.id)
  // Only this field: the rest of the letter stays open to a new analysis.
  markUserFields(database.sqlite, document.id, ['invoice_number'], {
    protectRow: false,
  })
}

/**
 * Adds a payment to a letter that has none (`POST /api/documents/<id>/payment`).
 * Also for letters from "privat" and "Altbestand" (there not open unless
 * `open` is set, as "Öffnen" does) and after the user removed one.
 */
export function createLetterPayment(
  database: Database,
  documentId: number,
  input: PaymentInputParsed & { open: boolean },
  by: ByHand,
): { id: number } | 'not-found' | 'exists' {
  const { now } = by
  return database.db.transaction((tx) => {
    const document = tx
      .select()
      .from(activeDocuments)
      .where(eq(activeDocuments.id, documentId))
      .get()
    if (!document) return 'not-found'
    const existing = tx
      .select({ id: payments.id })
      // trash-guard: the payments of a letter not in the trash (checked above)
      .from(payments)
      .where(eq(payments.documentId, documentId))
      .get()
    if (existing) return 'exists'

    let caseId = document.caseId
    if (caseId === null) {
      caseId = tx
        .insert(cases)
        .values({
          title:
            document.subject ??
            document.summary ??
            `Zahlung an ${input.recipient}`,
          senderId: document.senderId,
          fileNumber: document.fileNumber,
          invoiceNumber: input.invoiceNumber,
        })
        .returning({ id: cases.id })
        .get().id
      tx.update(documents)
        .set({ caseId })
        .where(eq(documents.id, documentId))
        .run()
    }
    const id = tx
      .insert(payments)
      .values({
        ...storedDetails(input),
        caseId,
        documentId,
        origin: 'user',
        ibanByHand: input.iban !== null,
        legacyOpenedAt: document.legacy && input.open ? stamp(now) : null,
      })
      .returning({ id: payments.id })
      .get().id
    clearPaymentFlags(tx, documentId, 'all')
    // An empty field keeps the number the analysis read: the form for a new
    // payment does not know it (the letter's details do not include it).
    if (input.invoiceNumber !== null)
      setInvoiceNumber(database, document, input.invoiceNumber, true)
    refreshCase(tx, caseId)
    record(
      database,
      documentId,
      paymentHistoryText.created(
        snapshot(
          storedDetails(input),
          input.invoiceNumber ?? document.invoiceNumber,
        ),
      ),
      by,
    )
    return { id }
  })
}

/**
 * Corrects a payment (`PUT /api/payments/<id>`). Every field it changes, and
 * every field shown as uncertain, counts as set by the user from now on; the
 * analysis never changes it again. A settled payment keeps what it was
 * settled with: only the letter's invoice number can change, the rest only
 * after "Wieder öffnen" (this also keeps a transfer's sums as they are).
 */
export function updatePayment(
  database: Database,
  id: number,
  input: PaymentUpdateParsed,
  today: string,
  by: ByHand,
): 'ok' | 'not-found' | 'letter-deleted' | 'settled' | 'invalid' | 'changed' {
  return database.db.transaction((tx) => {
    const row = tx
      .select()
      // trash-guard: the letter is checked against active letters below
      .from(payments)
      .where(eq(payments.id, id))
      .get()
    if (!row) return 'not-found'
    const document =
      row.documentId === null
        ? undefined
        : tx
            .select()
            .from(activeDocuments)
            .where(eq(activeDocuments.id, row.documentId))
            .get()
    if (!document) return 'letter-deleted'
    // The form shows what was stored when it opened; if a new analysis or
    // another tab changed the payment, its letter or a hint shown with it
    // since, saving would undo that unseen (#214).
    if (paymentStamps(database.sqlite, [id], today).get(id) !== input.stamp)
      return 'changed'
    const invoiceChanged =
      shownText(document.invoiceNumber) !== shownText(input.invoiceNumber)
    if (
      invoiceChanged &&
      !paymentInputSchema.shape.invoiceNumber.safeParse(input.invoiceNumber)
        .success
    )
      return 'invalid'
    const { fields: changed, set } = changedFields(row, input)
    const before = snapshot(row, document.invoiceNumber)
    const invoiceAfter = invoiceChanged
      ? input.invoiceNumber
      : document.invoiceNumber
    if (settled.has(row.status) || row.transferId !== null) {
      if (changed.length > 0) return 'settled'
      setInvoiceNumber(database, document, input.invoiceNumber)
      // The case takes its invoice number from its letters.
      refreshCase(tx, row.caseId)
      record(
        database,
        document.id,
        paymentHistoryText.changed(
          before,
          { ...before, invoiceNumber: invoiceAfter },
          [],
        ),
        by,
      )
      return 'ok'
    }
    if (!changed.every((field) => withinLimits(field, input))) return 'invalid'
    // An uncertain field counts as checked only when the user ticked it
    // ("geprüft") or changed it. The placeholder recipient of the analysis
    // is never confirmed as it is: it must not reach a GiroCode.
    const shown = getPayment(database.sqlite, id, today)?.uncertain ?? []
    const confirmed = paymentUserFields.filter(
      (field) =>
        row.userFields.includes(field) ||
        changed.includes(field) ||
        ((shown as string[]).includes(field) &&
          input.confirmed.includes(field) &&
          !(field === 'recipient' && row.recipient === unknownRecipient)),
    )
    tx.update(payments)
      .set({
        ...set,
        userFields: row.origin === 'user' ? [] : confirmed,
      })
      .where(eq(payments.id, id))
      .run()
    // A field still shown as uncertain loses its mark only when the user
    // ticked or changed it now, also when it was set by hand before (#214).
    clearPaymentFlags(
      tx,
      document.id,
      row.origin === 'user'
        ? 'all'
        : confirmed.filter(
            (field) =>
              !(shown as string[]).includes(field) ||
              changed.includes(field) ||
              input.confirmed.includes(field),
          ),
    )
    setInvoiceNumber(database, document, input.invoiceNumber)
    refreshCase(tx, row.caseId)
    // Ticked as checked ("geprüft") now, not changed and not before.
    const checked = confirmed.filter(
      (field) => !row.userFields.includes(field) && !changed.includes(field),
    )
    record(
      database,
      document.id,
      paymentHistoryText.changed(
        before,
        snapshot({ ...row, ...set }, invoiceAfter),
        checked,
      ),
      by,
    )
    return 'ok'
  })
}

/**
 * Removes a payment that is not one (`DELETE /api/payments/<id>`). The
 * letter remembers it: the analysis never adds a payment to it again; only
 * the user can. Settled payments and payments of a transfer stay (reopen
 * them first).
 */
export function deletePayment(
  database: Database,
  id: number,
  by: ByHand,
  seenStamp: PaymentRemove['stamp'] | undefined,
): 'ok' | 'not-found' | 'letter-deleted' | 'settled' | 'changed' {
  const { now } = by
  return database.db.transaction(
    (tx) => {
      const row = tx
        .select()
        // trash-guard: the letter is checked against active letters below
        .from(payments)
        .where(eq(payments.id, id))
        .get()
      if (!row) return 'not-found'
      const document =
        row.documentId === null
          ? undefined
          : tx
              .select({
                id: activeDocuments.id,
                invoiceNumber: activeDocuments.invoiceNumber,
              })
              .from(activeDocuments)
              .where(eq(activeDocuments.id, row.documentId))
              .get()
      if (!document) return 'letter-deleted'
      if (settled.has(row.status) || row.transferId !== null) return 'settled'
      if (
        !seenStamp ||
        paymentStamps(database.sqlite, [id], localToday(now)).get(id) !==
          seenStamp
      )
        return 'changed'
      record(
        database,
        document.id,
        paymentHistoryText.removed(snapshot(row, document.invoiceNumber)),
        by,
      )
      tx.delete(payments).where(eq(payments.id, id)).run()
      tx.update(documents)
        .set({ paymentDismissedAt: stamp(now) })
        .where(eq(documents.id, document.id))
        .run()
      clearPaymentFlags(tx, document.id, 'all')
      refreshCase(tx, row.caseId)
      removeEmptyCase(tx, row.caseId)
      // A dissolved case no longer holds its letters in its folders (#113).
      refile(database.sqlite, now)
      return 'ok'
    },
    { behavior: 'immediate' },
  )
}
