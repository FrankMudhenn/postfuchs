export const formatCents = (
  cents: number,
  currency: string,
  /** Fixed decimals; the currency's own by default. */
  digits?: number,
) =>
  new Intl.NumberFormat('de-DE', {
    style: 'currency',
    currency,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(cents / 100)

/** "2026-11-20" as "20.11.2026"; the day stays as written. */
export const formatDay = (day: string) => day.split('-').reverse().join('.')
