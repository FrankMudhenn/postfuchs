// Issue #162, finding 9: the payment list must not compare every open
// payment with every settled one. Measured in work steps, not time: reads
// of fields of the rows SQLite returns, and the payments handed to the
// remainder check. Both are observed on dependencies; the list is unchanged.
import { expect, it, onTestFinished, vi } from 'vitest'
import { loadConfig } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import { listPayments } from '../src/payments/queries.js'
import { tempEnvironment } from './fixtures.js'

const work = vi.hoisted(() => ({ assessments: 0, remainderOthers: 0 }))

vi.mock('../src/payments/remainder.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../src/payments/remainder.js')>()
  return {
    ...actual,
    assessReminder: ((payment, others) => {
      work.assessments += 1
      work.remainderOthers += others.length
      return actual.assessReminder(payment, others)
    }) satisfies typeof actual.assessReminder,
  }
})

// 150 senders with 10 settled and 10 open payments each: 1500 of each.
const SENDERS = 150
const PER_SENDER = 10

it('compares each payment only with its case and its sender', () => {
  const { sqlite } = openDatabase(loadConfig(tempEnvironment()).dataDir)
  onTestFinished(() => {
    sqlite.close()
  })
  // Invented: sender s has settled invoices R-s-k in cases 2k-1 and open
  // copies of them in cases 2k, all under its file number F-s.
  sqlite.exec(`
    WITH RECURSIVE s(id) AS (VALUES (1) UNION ALL SELECT id + 1 FROM s WHERE id < ${SENDERS})
    INSERT INTO sender (id, name, normalized_name)
    SELECT id, 'Absender ' || id, 'absender ' || id FROM s;
    WITH RECURSIVE n(id) AS (VALUES (1) UNION ALL SELECT id + 1 FROM n WHERE id < ${2 * SENDERS * PER_SENDER})
    INSERT INTO "case" (id, title, sender_id)
    SELECT id, 'Vorgang ' || id, (id - 1) / ${2 * PER_SENDER} + 1 FROM n;
    INSERT INTO document (id, sha256, source, original_file_name, original_path,
      ocr_status, analysis_status, received_at, letter_date, doc_type, sender_id,
      case_id, invoice_number, file_number)
    SELECT id, printf('%064x', id), 'scan', 'brief.pdf', 'brief-' || id || '.pdf',
      'complete', 'complete', '2026-10-01 08:00:00', '2026-10-01', 'rechnung',
      sender_id, id, 'R-' || sender_id || '-' || (((id - 1) % ${2 * PER_SENDER}) / 2),
      'F-' || sender_id
    FROM "case";
    INSERT INTO payment (id, case_id, document_id, amount_cents, status, currency,
      recipient, paid_at, settled_at)
    SELECT id, id, id, 1000 + id % 7, CASE WHEN id % 2 = 1 THEN 'bezahlt' ELSE 'offen' END,
      'EUR', 'Empfänger', CASE WHEN id % 2 = 1 THEN '2026-10-10' END,
      CASE WHEN id % 2 = 1 THEN '2026-10-10 12:00:00' END
    FROM "case";
  `)

  let fieldReads = 0
  const prepare = sqlite.prepare.bind(sqlite)
  const spy = vi.spyOn(sqlite, 'prepare').mockImplementation((source) => {
    const statement = prepare(source)
    const all = statement.all.bind(statement)
    vi.spyOn(statement, 'all').mockImplementation((...args) =>
      all(...args).map((row) =>
        typeof row === 'object' && row !== null
          ? new Proxy(row, {
              get(target, key, receiver) {
                fieldReads += 1
                return Reflect.get(target, key, receiver)
              },
            })
          : row,
      ),
    )
    return statement
  })
  onTestFinished(() => spy.mockRestore())
  work.assessments = 0
  work.remainderOthers = 0

  const list = listPayments(sqlite, {}, '2026-11-22')

  expect(list.items).toHaveLength(1500)
  // Every open copy names its paid invoice and the 9 other open payments
  // of its sender under the same file number.
  const first = list.items.find(({ id }) => id === 2)!
  expect(first.duplicates.map(({ paymentId }) => paymentId)).toEqual([1])
  expect(first.sameFileOpen).toHaveLength(9)
  // Each open payment is assessed once, including all references, totals
  // and dialog stamps that use it.
  expect(work.assessments).toBe(1500)
  // Comparing all with all needs 1500 × 1500 = 2,250,000 steps per rule;
  // measured before #162: 47,250,000 payments handed to the remainder check
  // and 50,587,626 field reads, after it 0 and about 1.4 million.
  expect(work.remainderOthers).toBeLessThanOrEqual(100_000)
  expect(fieldReads).toBeLessThanOrEqual(3_000_000)
})
