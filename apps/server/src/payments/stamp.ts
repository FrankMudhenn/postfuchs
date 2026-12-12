import { createHash } from 'node:crypto'
import type { openDatabase } from '../database.js'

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

function letterOnly(row: { id: number | null }) {
  if (row.id === null) return null
  const kept: Record<string, unknown> = { ...row }
  for (const column of unrelatedLetterColumns) delete kept[column]
  return kept
}

export function paymentStamps(
  sqlite: Sqlite,
  states: ReadonlyMap<number, object>,
): Map<number, string> {
  const stamps = new Map<number, string>()
  if (states.size === 0) return stamps
  // Keep the full rows in SQLite's column order. expand() separates the
  // two tables' columns, including both ids. Stream one letter at a time
  // so its OCR text does not stay in memory while hashing the other rows.
  const rows = sqlite
    .prepare<
      [string],
      {
        payment: { id: number }
        document: { id: number | null }
      }
    >(
      // trash-guard: paid payments keep their letter's state even in the trash
      `SELECT p.*, d.* FROM payment p LEFT JOIN document d ON d.id = p.document_id
       WHERE p.id IN (SELECT value FROM json_each(?))`,
    )
    .expand()
  for (const { payment, document } of rows.iterate(
    JSON.stringify([...states.keys()]),
  )) {
    const letter = letterOnly(document)
    const stamp = createHash('sha256')
      .update(JSON.stringify([payment, letter, states.get(payment.id)]))
      .digest('hex')
    stamps.set(payment.id, stamp)
  }
  return stamps
}
