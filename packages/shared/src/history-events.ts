import { z } from 'zod'

// What PostFuchs records itself in the history of a letter (#133): a fixed
// event name and its values, stored next to the German sentence in
// note.text. The page writes the entry in its own language from these; an
// unknown event or values that do not fit always show the sentence instead.
// Free texts (reasons, recipients, titles, notes) are the household's own
// data, like note.text: never in logs.

const cents = z.int()
const day = z.iso.date()
/** A currency code as the amount in the sentence was formatted with. */
const currency = z.string().regex(/^[A-Za-z]{3}$/u)
/**
 * An IBAN only as masked for the sentence ("DE89 … 3000", or "…4567" for a
 * short value): a full or empty value makes the event unreadable, so the
 * page shows the stored sentence instead.
 */
const maskedIban = z.string().regex(/^(?:\S{4} … \S{4}|…\S{0,4})$/u)
/**
 * Free text as written into the sentence, however long it is. Never blank:
 * the writers leave out an empty value or send null, so a blank one would
 * only leave a gap in the sentence.
 */
const freeText = z.string().regex(/\S/u)
const transferId = z.int().positive()

/** Fields of a payment the history names; order as the sentence lists them. */
export const paymentHistoryFields = [
  'amount',
  'principal_amount',
  'currency',
  'recipient',
  'iban',
  'reference',
  'due_date',
  'invoice_number',
] as const
const paymentHistoryField = z.enum(paymentHistoryFields)

/** One change of "Zahlung geändert". Values as the sentence shows them. */
const paymentChange = z.discriminatedUnion('field', [
  z.strictObject({
    field: z.enum(['amount', 'principal_amount']),
    from: cents.nullable(),
    to: cents.nullable(),
    fromCurrency: z.string().max(3),
    toCurrency: z.string().max(3),
  }),
  z.strictObject({
    field: z.literal('currency'),
    // A payment without a currency gives the stored sentence.
    from: currency,
    to: currency,
  }),
  z.strictObject({
    field: z.enum(['recipient', 'invoice_number']),
    from: freeText.nullable(),
    to: freeText.nullable(),
  }),
  // Masked as in the sentence ("DE12 … 3456"), never the full IBAN.
  z.strictObject({
    field: z.literal('iban'),
    from: maskedIban.nullable(),
    to: maskedIban.nullable(),
  }),
  z.strictObject({ field: z.literal('reference') }),
  z.strictObject({
    field: z.literal('due_date'),
    from: day.nullable(),
    to: day.nullable(),
  }),
])

/** After a transfer is undone or a payment taken out of it. */
const reopenedAs = z.enum(['open', 'replaced', 'backlog'])

// The task kind as stored (see taskKinds in tasks.ts, which imports
// notes.ts, so it cannot be imported here); the page shows the text for a
// kind it does not know.
const taskRef = {
  taskKind: z.string().regex(/^[a-z_]{1,40}$/u),
  title: freeText,
  dueOn: day.nullable(),
}

export const historyEventSchema = z.discriminatedUnion('event', [
  z.strictObject({
    event: z.literal('page-limit-released'),
    params: z.strictObject({ pages: z.int().positive() }),
  }),
  z.strictObject({
    event: z.enum(['payment-deferred', 'task-deferred']),
    params: z.strictObject({
      until: day,
      deadlineCleared: z.boolean(),
      reason: freeText,
    }),
  }),
  z.strictObject({
    event: z.literal('payment-created'),
    params: z.strictObject({
      amountCents: cents,
      currency,
      recipient: freeText.nullable(),
      dueDate: day.nullable(),
      iban: maskedIban.nullable(),
    }),
  }),
  z.strictObject({
    event: z.literal('payment-changed'),
    params: z.strictObject({
      changes: z.array(paymentChange).min(1),
      checked: z.array(paymentHistoryField),
    }),
  }),
  z.strictObject({
    event: z.literal('payment-checked'),
    params: z.strictObject({ checked: z.array(paymentHistoryField).min(1) }),
  }),
  z.strictObject({
    event: z.literal('payment-removed'),
    params: z.strictObject({
      amountCents: cents,
      currency,
      recipient: freeText.nullable(),
    }),
  }),
  z.strictObject({
    event: z.literal('transfer-paid'),
    params: z.strictObject({
      transferId,
      amountCents: cents,
      currency,
      paidAt: day.nullable(),
      note: freeText.nullable(),
    }),
  }),
  z.strictObject({
    event: z.enum(['transfer-undone', 'transfer-payment-removed']),
    params: z.strictObject({ transferId, reopenedAs }),
  }),
  z.strictObject({
    event: z.enum(['task-created', 'task-deleted']),
    params: z.strictObject(taskRef),
  }),
  z.strictObject({
    event: z.literal('task-changed'),
    params: z.strictObject({
      ...taskRef,
      /** Set when the date changed; null stands for "keins". */
      dateChange: z
        .strictObject({ from: day.nullable(), to: day.nullable() })
        .nullable(),
      fromBacklog: z.boolean(),
    }),
  }),
  z.strictObject({
    event: z.literal('task-status'),
    params: z.strictObject({
      ...taskRef,
      status: z.enum(['done', 'not-needed', 'reopened', 'from-backlog']),
    }),
  }),
  z.strictObject({
    event: z.literal('follow-up-status'),
    params: z.strictObject({
      day,
      status: z.enum(['done', 'not-needed', 'reopened']),
    }),
  }),
  z.strictObject({
    event: z.literal('follow-up-deleted'),
    params: z.strictObject({ day }),
  }),
  z.strictObject({
    event: z.literal('follow-up-moved'),
    params: z.strictObject({ from: day, to: day }),
  }),
])
export type HistoryEvent = z.infer<typeof historyEventSchema>
export type HistoryEventName = HistoryEvent['event']
