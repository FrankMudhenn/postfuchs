import { createHash } from 'node:crypto'
import { seedViews, writeArchivedFixture } from '../support/seed-helpers.mjs'

const attempts = 2
const bills = [
  ['Grundsteuer 1. Quartal', 12000],
  ['Abfallgebühr', 8550],
  ['Grundsteuer 2. Quartal', 23040],
  ['Straßenreinigung', 4750],
  ['Grundsteuer 3. Quartal', 20000],
]
const municipalIban = 'DE02120300000000202051'

export function sammelzahlungSenders(view, attempt) {
  if (!seedViews.includes(view) || attempt >= attempts)
    throw new Error(
      'Für diese Ansicht oder Wiederholung fehlen Sammelzahlungs-Testdaten.',
    )
  const suffix =
    view === 'chromium' && attempt === 0 ? '' : ` (${view} Lauf ${attempt + 1})`
  return {
    municipality: `Gemeinde Fuchsberg${suffix}`,
    partial: `Gemeinde Fuchsberg – Teilauswahl${suffix}`,
    water: `Wasserverband Fuchsberg${suffix}`,
    district: `Kreiskasse Fuchsberg${suffix}`,
  }
}

export const sammelzahlung = {
  name: 'sammelzahlung',
  run(sqlite, { archiveDir }) {
    const insertSender = sqlite
      .prepare(
        "INSERT INTO sender (name, normalized_name, kind) VALUES (?, ?, 'behoerde') RETURNING id",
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
         page_count, letter_date, doc_type, sender_id, sender_name_read, case_id,
         summary, invoice_number, ocr_status, analysis_status)
       VALUES (@hash, 'scan', @fileName, @path, 1, '2026-11-02', 'rechnung',
         @senderId, @name, @caseId, @occasion, @invoiceNumber, 'complete', 'complete')
       RETURNING id`,
      )
      .pluck()
    const insertPayment = sqlite.prepare(
      `INSERT INTO payment (case_id, document_id, amount_cents, currency,
         recipient, iban, due_date, status)
       VALUES (?, ?, ?, 'EUR', ?, ?, '2099-12-31', 'offen')`,
    )

    function invoices(name, iban, entries) {
      const normalized = name
        .toLowerCase()
        .replace(/[()–]/gu, '')
        .replace(/\s+/gu, ' ')
      const senderId = insertSender.get(name, normalized)
      for (const [occasion, cents] of entries) {
        const caseId = insertCase.get(occasion, senderId)
        const hash = createHash('sha256')
          .update(`sammelzahlung:${name}:${occasion}`)
          .digest('hex')
        const directory = `2026/11/${hash}`
        const path = writeArchivedFixture(archiveDir, directory)
        const documentId = insertLetter.get({
          hash,
          path,
          senderId,
          name,
          caseId,
          occasion,
          fileName: `erfundene-sammelrechnung-${caseId}.pdf`,
          invoiceNumber: `FB-${caseId}`,
        })
        insertPayment.run(caseId, documentId, cents, name, iban)
      }
    }

    sqlite.transaction(() => {
      // Projects share a database. Each attempt also gets untouched bills.
      for (const view of seedViews) {
        for (let attempt = 0; attempt < attempts; attempt += 1) {
          const names = sammelzahlungSenders(view, attempt)
          invoices(names.municipality, municipalIban, bills)
          invoices(names.partial, municipalIban, bills)
          invoices(names.water, 'DE89370400440532013000', [
            ['Wassergebühr', 7250],
          ])
          invoices(names.district, null, [['Hundesteuer 2026', 8990]])
        }
      }
    })()
  },
}
