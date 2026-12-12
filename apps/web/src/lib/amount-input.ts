import { formatLocale } from '@/lib/i18n'

/**
 * How amounts are typed into PostFuchs fields, by display language. The
 * reader never guesses: anything that could mean two different amounts is
 * rejected, never reinterpreted.
 *
 * German (as before): comma for cents, dot only to group thousands ("1.234"
 * is 1,234.00 €), an optional "€" at the end.
 * English: dot for cents, comma only to group thousands, and only when the
 * cents follow ("1,234.56"); "1,234" is ambiguous and rejected. One optional
 * "€" before or after the number.
 *
 * A language without an entry here is a mistake (a test checks every
 * language folder): reading and writing an amount then both fail loudly
 * instead of guessing a notation.
 */
export const amountNotations: Record<
  string,
  { pattern: RegExp; group: string; decimal: string; currency: RegExp }
> = {
  de: {
    pattern: /^(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2}))?$/u,
    group: '.',
    decimal: ',',
    currency: /^(.*?)\s*€$/su,
  },
  en: {
    pattern: /^([1-9]\d{0,2}(?:,\d{3})+(?=\.)|\d+)(?:\.(\d{1,2}))?$/u,
    group: ',',
    decimal: '.',
    currency: /^€\s*([^€]*)$|^([^€]*?)\s*€$/u,
  },
}

/** The language whose notation amount fields read right now. */
export function amountNotationCode(): string {
  return formatLocale().split('-')[0]!
}

function notation() {
  const language = amountNotationCode()
  const rule = amountNotations[language]
  if (!rule)
    // eslint-disable-next-line postfuchs/no-literal-text -- Internal diagnostic for a missing notation.
    throw new Error(`No amount notation for language "${language}"`)
  return rule
}

/**
 * Cents for an amount as the user typed it in the display language, null
 * for an empty field and 'invalid' for anything else.
 */
export function readAmount(text: string): number | null | 'invalid' {
  const trimmed = text.trim()
  if (trimmed === '') return null
  const rule = notation()
  const sign = rule.currency.exec(trimmed)
  const value = sign ? (sign[1] ?? sign[2] ?? '') : trimmed
  const match = rule.pattern.exec(value)
  if (!match) return 'invalid'
  const euros = Number(match[1]!.replaceAll(rule.group, ''))
  const cents = euros * 100 + Number((match[2] ?? '').padEnd(2, '0'))
  // Beyond this, the number no longer holds every cent exactly.
  return Number.isSafeInteger(cents) ? cents : 'invalid'
}

/** Cents as the user would type them in the display language ("9,90"). */
export function writeAmount(cents: number | null): string {
  if (cents === null) return ''
  const { decimal } = notation()
  return `${Math.floor(cents / 100)}${decimal}${String(cents % 100).padStart(2, '0')}`
}
