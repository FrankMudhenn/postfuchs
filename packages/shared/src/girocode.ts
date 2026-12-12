import { isValidIban, normalizeIban } from './iban.js'

type GiroCodeInput = {
  recipient: string
  iban: string | null
  amountCents: number
  currency: string
  referenceText: string | null
}

type GiroCodeResult =
  | { ok: true; payload: string }
  | {
      ok: false
      reason:
        'currency' | 'iban' | 'amount' | 'recipient' | 'reference' | 'length'
    }

/**
 * Line breaks or tabs would shift the fields of the code, and banking apps
 * take name and reference as one line: each run of white space becomes one
 * space. Also used for copying the reference.
 */
export function singleLine(value: string) {
  return value.replace(/\s+/gu, ' ').trim()
}

/**
 * The text of a GiroCode (EPC QR code, version 002, UTF-8) as banking apps
 * read it: service tag, version, character set, SCT, empty BIC (allowed in
 * the EEA since version 002), name, IBAN, amount and unstructured remittance
 * text. Limits from the EPC guidelines (EPC069-12): name up to 70 characters,
 * remittance text up to 140, amount from 0.01 to 999999999.99 EUR, and the
 * whole code at most 331 bytes (umlauts take two bytes in UTF-8). Returns
 * why no code is possible instead of shortening anything.
 */
export function giroCodePayload(input: GiroCodeInput): GiroCodeResult {
  if (input.currency !== 'EUR') return { ok: false, reason: 'currency' }
  if (!input.iban || !isValidIban(input.iban))
    return { ok: false, reason: 'iban' }
  if (
    !Number.isSafeInteger(input.amountCents) ||
    input.amountCents < 1 ||
    input.amountCents > 99_999_999_999
  )
    return { ok: false, reason: 'amount' }
  const name = singleLine(input.recipient)
  if (name === '' || [...name].length > 70)
    return { ok: false, reason: 'recipient' }
  const reference = singleLine(input.referenceText ?? '')
  if ([...reference].length > 140) return { ok: false, reason: 'reference' }
  const euros = Math.floor(input.amountCents / 100)
  const cents = String(input.amountCents % 100).padStart(2, '0')
  const lines = [
    'BCD',
    '002',
    '1',
    'SCT',
    '',
    name,
    normalizeIban(input.iban),
    `EUR${euros}.${cents}`,
  ]
  // Purpose and structured reference stay empty; trailing empty fields are left out.
  if (reference) lines.push('', '', reference)
  const payload = lines.join('\n')
  if (new TextEncoder().encode(payload).length > 331)
    return { ok: false, reason: 'length' }
  return { ok: true, payload }
}
