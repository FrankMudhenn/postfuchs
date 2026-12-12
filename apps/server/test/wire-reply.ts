/**
 * The tests describe letters as the extraction PostFuchs stores (absent value
 * = null). A real provider answers in the wire format instead, where an
 * absent text value is an empty string. This turns the one into the other
 * for the fake providers, with its own field list, independent of the code
 * under test.
 */
const topLevelText = [
  'sender_name',
  'sender_address',
  'sender_phone',
  'sender_email',
  'sender_website',
  'creditor_name',
  'letter_date',
  'subject',
  'customer_number',
  'contract_number',
  'file_number',
  'invoice_number',
]
const paymentText = [
  'principal_amount',
  'currency',
  'recipient',
  'iban',
  'reference',
  'due_date',
]
const contractText = [
  'title',
  'contract_number',
  'premium_amount',
  'end_date',
  'notice_period',
  'next_premium_change',
]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function emptyForNull(record: Record<string, unknown>, fields: string[]) {
  const copy = { ...record }
  // A field the test letter leaves out was not in the letter.
  for (const field of fields)
    if (copy[field] === null || copy[field] === undefined) copy[field] = ''
  return copy
}

export function asWireReply(data: unknown): unknown {
  if (!isRecord(data) || !('sender_name' in data)) return data
  const wire = emptyForNull(data, topLevelText)
  wire.sender_kind ??= 'sonstiges'
  if (isRecord(wire.payment))
    wire.payment = emptyForNull(wire.payment, paymentText)
  if (isRecord(wire.contract))
    wire.contract = emptyForNull(wire.contract, contractText)
  return wire
}
