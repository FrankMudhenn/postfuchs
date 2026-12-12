// IBAN lengths from the SWIFT IBAN registry: SEPA countries and common
// neighbours. A country missing here is reported as an invalid IBAN.
const countryLengths: Readonly<Record<string, number | undefined>> = {
  AD: 24,
  AE: 23,
  AL: 28,
  AT: 20,
  BA: 20,
  BE: 16,
  BG: 22,
  CH: 21,
  CY: 28,
  CZ: 24,
  DE: 22,
  DK: 18,
  EE: 20,
  ES: 24,
  FI: 18,
  FO: 18,
  FR: 27,
  GB: 22,
  GI: 23,
  GL: 18,
  GR: 27,
  HR: 21,
  HU: 28,
  IE: 22,
  IL: 23,
  IS: 26,
  IT: 27,
  LI: 21,
  LT: 20,
  LU: 20,
  LV: 21,
  MC: 27,
  MD: 24,
  ME: 22,
  MK: 19,
  MT: 31,
  NL: 18,
  NO: 15,
  PL: 28,
  PT: 25,
  RO: 24,
  RS: 22,
  SA: 24,
  SE: 24,
  SI: 19,
  SK: 24,
  SM: 27,
  TR: 26,
  UA: 29,
  VA: 22,
  XK: 20,
}

export function normalizeIban(input: string): string {
  return input.replace(/[ \t\u00a0\u202f.-]/gu, '').toUpperCase()
}

export function isValidIban(input: string): boolean {
  const iban = normalizeIban(input)
  if (
    !/^[A-Z]{2}\d{2}[A-Z0-9]+$/u.test(iban) ||
    iban.length !== countryLengths[iban.slice(0, 2)]
  ) {
    return false
  }
  // Check digits are 02 to 98 (ISO 13616); 00, 01 and 99 pass the remainder
  // test whenever 97, 98 or 02 would be correct.
  const checkDigits = Number(iban.slice(2, 4))
  if (checkDigits < 2 || checkDigits > 98) return false

  let remainder = 0
  for (const character of iban.slice(4) + iban.slice(0, 4)) {
    const code = character.charCodeAt(0)
    const isDigit = code <= 57
    remainder =
      (remainder * (isDigit ? 10 : 100) + code - (isDigit ? 48 : 55)) % 97
  }
  return remainder === 1
}
