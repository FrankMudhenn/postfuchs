import type { LetterDateState } from '@postfuchs/shared'

/** The names in a stored `uncertain_fields` list (JSON); empty if unreadable. */
export function storedUncertain(value: string): unknown[] {
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

/**
 * Where a letter date comes from. Without a readable date the analysis
 * stores the arrival day (analysis/apply-result.ts) as the letter date,
 * marks it uncertain and sets `fromArrival` (#90); such a date counts as the
 * arrival day. `fromArrival` is null (SQLite: the integer column) for
 * letters analysed before that marker existed.
 */
export function letterDateState(
  letterDate: string | null,
  receivedAt: string,
  uncertainFields: string,
  fromArrival: number | boolean | null,
): LetterDateState {
  if (letterDate === null) return 'eingang'
  if (!storedUncertain(uncertainFields).includes('letter_date'))
    return 'gelesen'
  if (fromArrival !== null) return fromArrival ? 'eingang' : 'unsicher'
  // Analysed before #90: the analysis stored the arrival day in UTC then, so
  // an uncertain date equal to it is taken as that stand-in.
  return letterDate === receivedAt.slice(0, 10) ? 'eingang' : 'unsicher'
}
