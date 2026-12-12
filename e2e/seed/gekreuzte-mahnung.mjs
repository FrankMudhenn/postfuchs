import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { fixturePath, seedViews } from '../support/seed-helpers.mjs'

const pdf = fixturePath('erfundene-musterrechnung.pdf')

export const readOnlySender = 'Wolkenklammer Musterversand'

export function crossedReminderSender(flow, view, retry) {
  return `${readOnlySender} ${flow} ${view} ${retry + 1}`
}

export const gekreuzteMahnung = {
  name: 'gekreuzte-mahnung',
  run(sqlite, { archiveDir }) {
    const addSender = sqlite
      .prepare(
        'INSERT INTO sender (name, normalized_name) VALUES (?, ?) RETURNING id',
      )
      .pluck()
    const addCase = sqlite
      .prepare(
        `INSERT INTO "case" (title, sender_id, status)
         VALUES (?, ?, 'erledigt') RETURNING id`,
      )
      .pluck()
    const addDocument = sqlite
      .prepare(
        `INSERT INTO document (sha256, source, original_file_name, original_path,
          letter_date, received_at, doc_type, sender_id, case_id, summary,
          invoice_number, ocr_status, analysis_status)
         VALUES (@sha256, 'scan', @fileName, @path, @date, @receivedAt, @type,
          @senderId, @caseId, @summary, @invoiceNumber, 'complete', 'complete')
         RETURNING id`,
      )
      .pluck()
    const addPayment = sqlite.prepare(
      `INSERT INTO payment (case_id, document_id, amount_cents, principal_cents,
        currency, recipient, iban, reference_text, status, paid_at, settled_at,
        dunning_level)
       VALUES (@caseId, @documentId, @amount, @principal, 'EUR', @name,
        'DE89370400440532013000', @invoiceNumber, @status, @paidAt,
        @settledAt, @dunningLevel)`,
    )

    function seedCase(name, invoiceNumber) {
      const senderId = addSender.get(name, name.toLowerCase())
      const caseId = addCase.get(`Rechnung ${invoiceNumber}`, senderId)
      function letter(type, date, receivedAt, summary) {
        const sha256 = createHash('sha256')
          .update(`gekreuzte-mahnung ${invoiceNumber} ${type}`)
          .digest('hex')
        const directory = `2026/${receivedAt.slice(5, 7)}/${sha256}`
        mkdirSync(join(archiveDir, directory), { recursive: true })
        copyFileSync(pdf, join(archiveDir, directory, 'original.pdf'))
        return addDocument.get({
          sha256,
          fileName: `erfundene-${type}-${invoiceNumber}.pdf`,
          path: `${directory}/original.pdf`,
          type,
          date,
          receivedAt,
          summary,
          senderId,
          caseId,
          invoiceNumber,
        })
      }
      addPayment.run({
        caseId,
        documentId: letter(
          'rechnung',
          '2026-10-20',
          '2026-10-21 09:00:00',
          'Rechnung über 120 Euro',
        ),
        name,
        invoiceNumber,
        amount: 12000,
        principal: null,
        status: 'bezahlt',
        paidAt: '2026-11-10',
        settledAt: '2026-11-10 18:00:00.000',
        dunningLevel: 0,
      })
      addPayment.run({
        caseId,
        documentId: letter(
          'mahnung',
          '2026-11-08',
          '2026-11-12 09:00:00',
          'Mahnung über 125 Euro zur bezahlten Rechnung',
        ),
        name,
        invoiceNumber,
        amount: 12500,
        principal: 12000,
        // The payment of the invoice held the reminder back when it arrived.
        status: 'ersetzt',
        paidAt: null,
        settledAt: null,
        dunningLevel: 1,
      })
    }

    sqlite.transaction(() => {
      seedCase(readOnlySender, 'WK-LESEN')
      // Each write uses its own case, also when CI retries a failed test.
      for (const view of seedViews) {
        for (const flow of ['Restbetrag', 'Ausblenden']) {
          for (const retry of [0, 1]) {
            seedCase(
              crossedReminderSender(flow, view, retry),
              `WK-${flow}-${view}-${retry}`,
            )
          }
        }
      }
    })()
  },
}
