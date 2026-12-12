import { createHash } from 'node:crypto'
import { copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { seedViews, writeArchivedFixture } from '../support/seed-helpers.mjs'

const scenarios = [
  'Anlegen',
  'Korrigieren',
  'Entfernen',
  'Ungültige IBAN',
  'Wiederholen',
  'Sammelzahlung wechseln',
  // Only receives the letter of "Sammelzahlung wechseln".
  'Sammelzahlung Ziel',
]
export const manualPaymentAttempts = 3

/** A separate invented sender per scenario, view and CI attempt. */
export function manualPaymentSender(scenario, view, attempt) {
  return `Musterkasse ${scenario} ${view} Lauf ${attempt + 1}`
}

export const zahlungVonHand = {
  name: 'zahlung-von-hand',
  run(sqlite, { archiveDir }) {
    const insertSender = sqlite
      .prepare(
        'INSERT INTO sender (name, normalized_name) VALUES (?, ?) RETURNING id',
      )
      .pluck()
    const insertCase = sqlite
      .prepare(
        'INSERT INTO "case" (title, sender_id) VALUES (?, ?) RETURNING id',
      )
      .pluck()
    const insertLetter = sqlite
      .prepare(
        `INSERT INTO document (sha256, source, original_file_name, original_path,
           page_count, letter_date, doc_type, sender_id, case_id, summary,
           ocr_status, analysis_status, ocr_path, ocr_text)
         VALUES (@sha256, 'scan', @fileName, @originalPath,
           1, '2026-11-19', 'rechnung', @senderId, @caseId, @summary,
           'complete', 'complete', @ocrPath, @ocrText)
         RETURNING id`,
      )
      .pluck()
    const insertPayment = sqlite.prepare(
      `INSERT INTO payment (case_id, document_id, amount_cents, currency, recipient,
         due_date, status, origin)
       VALUES (?, ?, ?, 'EUR', ?, '2099-08-17', 'offen', 'ai')`,
    )

    sqlite.transaction(() => {
      for (const view of seedViews) {
        for (let attempt = 0; attempt < manualPaymentAttempts; attempt += 1) {
          for (const scenario of scenarios) {
            const name = manualPaymentSender(scenario, view, attempt)
            const senderId = insertSender.get(
              name,
              name.toLowerCase().replaceAll('ü', 'ue'),
            )
            const hasPayment =
              scenario === 'Korrigieren' || scenario === 'Entfernen'
            // Searches for "Musterrechnung" in other specs list one page of
            // letters: the later scenarios stay out of those results.
            const older = scenarios.indexOf(scenario) < 4
            const summary = older
              ? `Musterrechnung zum Test ${scenario}`
              : `Testbrief zum Ablauf ${scenario}`
            const caseId = hasPayment ? insertCase.get(summary, senderId) : null
            const sha256 = createHash('sha256')
              .update(`zahlung-von-hand-${name}`)
              .digest('hex')
            const directory = `2026/11/${sha256}`
            const originalPath = writeArchivedFixture(archiveDir, directory)
            // Only this scenario exercises zoom from a searchable copy.
            // The synthetic hash used to keep seed letters distinct is not the PDF's hash.
            const ocrPath =
              scenario === 'Korrigieren'
                ? `${directory}/durchsuchbar.pdf`
                : null
            if (ocrPath)
              copyFileSync(
                join(archiveDir, originalPath),
                join(archiveDir, ocrPath),
              )
            const documentId = insertLetter.get({
              sha256,
              fileName: older
                ? 'erfundene-musterrechnung.pdf'
                : 'erfundener-testbrief.pdf',
              originalPath,
              ocrPath,
              ocrText: ocrPath
                ? 'Erfundene Briefvorschau\nBitte überweise an DE89 3704 0044 0532 0130 00\f'
                : null,
              senderId,
              caseId,
              summary,
            })
            if (hasPayment) insertPayment.run(caseId, documentId, 4000, name)
          }
        }
      }
    })()
  },
}
