import { createHash } from 'node:crypto'
import type { openDatabase } from '../database.js'
import { actionStates, currentRows } from './queries.js'

type Sqlite = ReturnType<typeof openDatabase>['sqlite']

/**
 * Letter columns that change without changing what a payment dialog shows:
 * a tag or a contract only touch `updated_at` and the list of fields set by
 * hand (the values themselves stay in the stamp), and analysis retries and
 * the recognised text never change the payment.
 */
const unrelatedLetterColumns = [
  'updated_at',
  'user_fields',
  'ocr_text',
  'analysis_attempts',
  'analysis_next_attempt_at',
]

function letterOnly(row: object | undefined) {
  if (!row) return null
  const kept: Record<string, unknown> = { ...row }
  for (const column of unrelatedLetterColumns) delete kept[column]
  return kept
}

export function paymentStamps(
  sqlite: Sqlite,
  ids: number[],
  today: string,
  current = currentRows(sqlite, ids),
): Map<number, string> {
  const stamps = new Map<number, string>()
  if (ids.length === 0) return stamps
  const states = actionStates(sqlite, current, today)
  // Hash whole rows in SQLite's column order so no stored field can be
  // missed; of the letter, all but the columns above.
  const paymentById = sqlite.prepare<[number], { document_id: number | null }>(
    // trash-guard: the stamp covers the full stored payment even in the trash
    'SELECT * FROM payment WHERE id = ?',
  )
  const letterById = sqlite.prepare<[number | null], object>(
    // trash-guard: a paid payment retains its letter's state while it is in the trash
    'SELECT * FROM document WHERE id = ?',
  )
  for (const id of ids) {
    const payment = paymentById.get(id)
    if (!payment) continue
    const letter = letterOnly(letterById.get(payment.document_id))
    const stamp = createHash('sha256')
      .update(JSON.stringify([payment, letter, states.get(id) ?? null]))
      .digest('hex')
    stamps.set(id, stamp)
  }
  return stamps
}
