import { isValidIban, normalizeIban } from '@postfuchs/shared'
import type { Extraction, StoredUncertainField } from './extraction-schema.js'

export function toAmountCents(value: string): number | null {
  const amount = value.trim()
  if (!/^\d{1,9}(\.\d{1,2})?$/u.test(amount)) return null
  const [whole, fraction = ''] = amount.split('.')
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
}

/**
 * Fallback for amounts the model did not write in the requested format:
 * German notation ("1.234,56", "1234,56") and currency symbols or codes are
 * accepted. Callers mark the amount as uncertain when this was needed.
 */
export function toAmountCentsLenient(value: string): number | null {
  let amount = value.trim().replace(/^(?:€|EUR)\s*|\s*(?:€|EUR)$/u, '')
  // Thousands grouped by any kind of space, with a decimal comma or point, or ",–".
  if (/^\d{1,3}(?:\s\d{3})+(?:[,.]\d{1,2}|,[-–])?$/u.test(amount))
    amount = amount.replace(/\s/gu, '')
  if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/u.test(amount))
    return toAmountCents(amount.replaceAll('.', '').replace(',', '.'))
  if (/^\d+,\d{1,2}$/u.test(amount))
    return toAmountCents(amount.replace(',', '.'))
  if (/^\d+,[-–]$/u.test(amount)) return toAmountCents(amount.slice(0, -2))
  if (/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/u.test(amount))
    return toAmountCents(amount.replaceAll(',', ''))
  return toAmountCents(amount)
}

export function toCalendarDate(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value) || value.startsWith('0000-'))
    return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ||
    date.toISOString().slice(0, 10) !== value
    ? null
    : value
}

export function normalizeReference(value: string | null): string {
  return value?.toUpperCase().replace(/[\s./-]/gu, '') ?? ''
}

export function convertExtraction(result: Extraction) {
  const uncertain = new Set<StoredUncertainField>(result.uncertain_fields)
  function convert<T>(
    key: StoredUncertainField,
    value: string | null,
    parse: (value: string) => T | null,
  ): T | null {
    if (value === null) return null
    const parsed = parse(value)
    if (parsed === null) uncertain.add(key)
    return parsed
  }

  const letterDate = convert('letter_date', result.letter_date, toCalendarDate)
  const premiumCents = convert(
    'contract.premium_amount',
    result.contract?.premium_amount ?? null,
    toAmountCents,
  )
  const contractDates = {
    endDate: convert(
      'contract.end_date',
      result.contract?.end_date ?? null,
      toCalendarDate,
    ),
    nextPremiumChange: convert(
      'contract.next_premium_change',
      result.contract?.next_premium_change ?? null,
      toCalendarDate,
    ),
  }
  const payment = result.payment
  if (!payment)
    return {
      letterDate,
      premiumCents,
      contractDates,
      uncertain,
      payment: null,
      paymentUnreadable: false,
    }

  const lenientAmount = (key: StoredUncertainField, value: string | null) =>
    convert(key, value, (raw) => {
      const strict = toAmountCents(raw)
      if (strict !== null) return strict
      uncertain.add(key)
      return toAmountCentsLenient(raw)
    })
  const amountCents = lenientAmount('payment.amount', payment.amount)
  const principalCents = lenientAmount(
    'payment.principal_amount',
    payment.principal_amount,
  )
  const dueDate = convert('payment.due_date', payment.due_date, toCalendarDate)
  const iban = convert('payment.iban', payment.iban, (value) =>
    isValidIban(value) ? normalizeIban(value) : null,
  )
  // A readable code in another spelling ("usd") stays that currency, marked
  // uncertain; only an unreadable one falls back to EUR.
  const currencyCode = payment.currency?.trim().toUpperCase() ?? null
  const currency =
    currencyCode !== null && /^[A-Z]{3}$/u.test(currencyCode)
      ? currencyCode
      : null
  if (currency === null || currency !== payment.currency)
    uncertain.add('payment.currency')
  if (payment.dunning_level < 0 || payment.dunning_level > 3)
    uncertain.add('payment.dunning_level')
  const dunningLevel = Math.max(
    result.document_type === 'mahnung' ? 1 : 0,
    Math.min(3, payment.dunning_level),
  )

  const ignored =
    result.document_type === 'werbung' || result.document_type === 'info'
  if (!ignored && amountCents === null) uncertain.add('payment.amount')
  return {
    letterDate,
    premiumCents,
    contractDates,
    uncertain,
    // A payment whose amount cannot be read is not "no payment": an existing
    // claim stays as it is until the letter is checked.
    paymentUnreadable: !ignored && amountCents === null,
    payment:
      amountCents === null || ignored
        ? null
        : {
            amountCents,
            principalCents,
            currency: currency ?? 'EUR',
            recipient: payment.recipient,
            iban,
            invalidIban: iban === null ? payment.iban : null,
            referenceText: payment.reference,
            dueDate,
            dunningLevel,
          },
  }
}
