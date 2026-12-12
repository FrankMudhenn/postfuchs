import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { fixturePath, seedViews } from '../support/seed-helpers.mjs'

// The invented PDF from e2e/fixtures/, so the letter pages show a document.
const pdf = fixturePath('erfundene-musterrechnung.pdf')

const attempts = 3
export const legacySeedLetterCount = seedViews.length * attempts * 3

// The views share a database. Every view and retry gets its own letters.
export function legacySender(view, attempt) {
  return `Altwerke Musterhausen ${view} Lauf ${attempt + 1}`
}

export const altbestand = {
  name: 'altbestand',
  run(sqlite, { archiveDir }) {
    const addSender = sqlite
      .prepare(
        'INSERT INTO sender (name, normalized_name) VALUES (?, ?) RETURNING id',
      )
      .pluck()
    const addCase = sqlite
      .prepare(
        `INSERT INTO "case" (title, sender_id, status)
        VALUES ('Alte Rechnung', ?, 'erledigt') RETURNING id`,
      )
      .pluck()
    const addDocument = sqlite
      .prepare(
        `INSERT INTO document (
        sha256, source, legacy, original_file_name, original_path, letter_date,
        doc_type, sender_id, case_id, summary, ocr_status, analysis_status
      ) VALUES (
        @sha256, 'scan', @legacy, @fileName, @originalPath, @date,
        @docType, @senderId, @caseId, @summary, 'complete', 'complete'
      ) RETURNING id`,
      )
      .pluck()
    const addPayment = sqlite.prepare(`INSERT INTO payment (
      case_id, document_id, amount_cents, currency, recipient, status
    ) VALUES (?, ?, 8765, 'EUR', ?, 'altbestand')`)

    sqlite.transaction(() => {
      for (const view of seedViews) {
        for (let attempt = 0; attempt < attempts; attempt += 1) {
          const name = legacySender(view, attempt)
          const senderId = addSender.get(name, name.toLowerCase())
          const caseId = addCase.get(senderId)
          const letter = (summary, date, docType, legacy, caseId = null) => {
            const sha256 = createHash('sha256')
              .update(`${name} ${summary}`)
              .digest('hex')
            const directory = join(archiveDir, '2023', '04', sha256)
            mkdirSync(directory, { recursive: true })
            copyFileSync(pdf, join(directory, 'original.pdf'))
            return addDocument.get({
              sha256,
              legacy,
              fileName: 'erfundener-altbestand-brief.pdf',
              originalPath: `2023/04/${sha256}/original.pdf`,
              date,
              docType,
              senderId,
              caseId,
              summary,
            })
          }
          const bill = letter(
            'Alte Rechnung',
            '2023-04-12',
            'rechnung',
            1,
            caseId,
          )
          addPayment.run(caseId, bill, name)
          letter('Alte Mitteilung', '2023-04-11', 'info', 1)
          // A regular letter from the same sender makes the filter observable.
          letter('Mitteilung ohne Altbestand', '2023-04-10', 'info', 0)
        }
      }
    })()
  },
}
