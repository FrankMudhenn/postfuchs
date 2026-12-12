import {
  detectedTaskKindSchema,
  contractCategorySchema,
  contractKindSchema,
  documentTypeSchema,
  premiumIntervalSchema,
  senderKindSchema,
} from '@postfuchs/shared'
import { z } from 'zod'

const uncertainFieldSchema = z.enum([
  'sender_name',
  'creditor_name',
  'letter_date',
  'document_type',
  'customer_number',
  'contract_number',
  'file_number',
  'invoice_number',
  'payment.amount',
  'payment.principal_amount',
  'payment.currency',
  'payment.recipient',
  'payment.iban',
  'payment.reference',
  'payment.due_date',
  'payment.dunning_level',
  'contract.contract_number',
  'contract.premium_amount',
  'contract.end_date',
  'contract.notice_period',
  'contract.next_premium_change',
])

/*
 * Two shapes of the same result:
 *
 * - The wire schema is what the providers are asked to return. Anthropic's
 *   structured outputs allow at most 16 parameters with a union type
 *   ("anyOf" or a type array such as ["string", "null"]) per request, so an
 *   absent text value is an empty string there. Only payment, contract and
 *   contract.premium_interval stay "value or null".
 * - The extraction is what the rest of PostFuchs works with: an absent value
 *   is null. fromWire() is the one place that turns one into the other.
 */

const wirePaymentSchema = z.strictObject({
  amount: z.string(),
  principal_amount: z.string(),
  currency: z.string(),
  recipient: z.string(),
  iban: z.string(),
  reference: z.string(),
  due_date: z.string(),
  dunning_level: z.int(),
})

/*
 * Tasks (#104): what the letter asks of the household apart from paying.
 * Every field is required and never null (no union), the date is text like
 * every other date, and an empty list means "nothing to do".
 */
const wireTaskSchema = z.strictObject({
  kind: detectedTaskKindSchema,
  title: z.string(),
  due_date: z.string(),
  due_time: z.string(),
  place: z.string(),
  due_date_uncertain: z.boolean(),
})

const wireContractSchema = z.strictObject({
  kind: contractKindSchema,
  title: z.string(),
  contract_number: z.string(),
  premium_amount: z.string(),
  premium_interval: premiumIntervalSchema.nullable(),
  category: contractCategorySchema,
  end_date: z.string(),
  notice_period: z.string(),
  next_premium_change: z.string(),
})

export const extractionWireSchema = z.strictObject({
  sender_name: z.string(),
  sender_kind: senderKindSchema,
  sender_address: z.string(),
  sender_phone: z.string(),
  sender_email: z.string(),
  sender_website: z.string(),
  creditor_name: z.string(),
  letter_date: z.string(),
  document_type: documentTypeSchema,
  subject: z.string(),
  summary: z.string(),
  keywords: z.array(z.string()),
  // One of the folder names sent with the letter, or "" (#113).
  folder: z.string(),
  customer_number: z.string(),
  contract_number: z.string(),
  file_number: z.string(),
  invoice_number: z.string(),
  payment: wirePaymentSchema.nullable(),
  contract: wireContractSchema.nullable(),
  tasks: z.array(wireTaskSchema),
  uncertain_fields: z.array(uncertainFieldSchema),
})

export type WireExtraction = z.infer<typeof extractionWireSchema>

const paymentSchema = z.strictObject({
  amount: z.string(),
  principal_amount: z.string().nullable(),
  currency: z.string().nullable(),
  recipient: z.string().nullable(),
  iban: z.string().nullable(),
  reference: z.string().nullable(),
  due_date: z.string().nullable(),
  dunning_level: z.int(),
})

const contractSchema = z.strictObject({
  kind: contractKindSchema,
  title: z.string().nullable(),
  contract_number: z.string().nullable(),
  premium_amount: z.string().nullable(),
  premium_interval: premiumIntervalSchema.nullable(),
  category: contractCategorySchema,
  end_date: z.string().nullable(),
  notice_period: z.string().nullable(),
  next_premium_change: z.string().nullable(),
})

const taskSchema = z.strictObject({
  kind: detectedTaskKindSchema,
  title: z.string(),
  due_date: z.string().nullable(),
  due_time: z.string().nullable(),
  place: z.string().nullable(),
  due_date_uncertain: z.boolean(),
})

export type ExtractedTask = z.infer<typeof taskSchema>

export const extractionSchema = z.strictObject({
  sender_name: z.string().nullable(),
  // Sender directory (#19); absent means "not read" (e.g. an extraction
  // stored before these fields existed).
  sender_kind: senderKindSchema.optional(),
  sender_address: z.string().nullable().optional(),
  sender_phone: z.string().nullable().optional(),
  sender_email: z.string().nullable().optional(),
  sender_website: z.string().nullable().optional(),
  creditor_name: z.string().nullable().optional(),
  letter_date: z.string().nullable(),
  document_type: documentTypeSchema,
  subject: z.string().nullable(),
  summary: z.string(),
  keywords: z.array(z.string()),
  // Absent in an extraction stored before #113.
  folder: z.string().nullable().optional(),
  customer_number: z.string().nullable(),
  contract_number: z.string().nullable(),
  file_number: z.string().nullable(),
  invoice_number: z.string().nullable(),
  payment: paymentSchema.nullable(),
  contract: contractSchema.nullable(),
  // Absent in an extraction stored before #104.
  tasks: z.array(taskSchema).optional(),
  uncertain_fields: z.array(uncertainFieldSchema),
})

export type Extraction = z.infer<typeof extractionSchema>
export type StoredUncertainField = z.infer<typeof uncertainFieldSchema> | 'case'

/** An empty or blank text value on the wire means "not in the letter". */
function absent(value: string): string | null {
  return value.trim() === '' ? null : value
}

/** Turns a provider's answer into the extraction PostFuchs stores. */
export function fromWire(wire: WireExtraction): Extraction {
  const { payment, contract } = wire
  return {
    sender_name: absent(wire.sender_name),
    sender_kind: wire.sender_kind,
    sender_address: absent(wire.sender_address),
    sender_phone: absent(wire.sender_phone),
    sender_email: absent(wire.sender_email),
    sender_website: absent(wire.sender_website),
    creditor_name: absent(wire.creditor_name),
    letter_date: absent(wire.letter_date),
    document_type: wire.document_type,
    subject: absent(wire.subject),
    summary: wire.summary,
    keywords: wire.keywords,
    folder: absent(wire.folder),
    customer_number: absent(wire.customer_number),
    contract_number: absent(wire.contract_number),
    file_number: absent(wire.file_number),
    invoice_number: absent(wire.invoice_number),
    payment: payment && {
      amount: payment.amount,
      principal_amount: absent(payment.principal_amount),
      currency: absent(payment.currency),
      recipient: absent(payment.recipient),
      iban: absent(payment.iban),
      reference: absent(payment.reference),
      due_date: absent(payment.due_date),
      dunning_level: payment.dunning_level,
    },
    contract: contract && {
      kind: contract.kind,
      title: absent(contract.title),
      contract_number: absent(contract.contract_number),
      premium_amount: absent(contract.premium_amount),
      premium_interval: contract.premium_interval,
      category: contract.category,
      end_date: absent(contract.end_date),
      notice_period: absent(contract.notice_period),
      next_premium_change: absent(contract.next_premium_change),
    },
    tasks: wire.tasks.map((task) => ({
      kind: task.kind,
      title: task.title.trim(),
      due_date: absent(task.due_date),
      due_time: absent(task.due_time),
      place: absent(task.place),
      due_date_uncertain: task.due_date_uncertain,
    })),
    uncertain_fields: wire.uncertain_fields,
  }
}
