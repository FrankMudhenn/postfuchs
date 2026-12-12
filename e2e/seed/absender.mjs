import { archiveFixtureLetter, seedViews } from '../support/seed-helpers.mjs'

// Invented senders, letters and payments for issue #19.
// One run and one retry, as in the CI (`retries: 1`): every letter counts
// towards the total the filing tests expect (5.000 to 5.199).
const attempts = 2

export const absenderAccounts = Object.fromEntries(
  seedViews.map((view) => [view, `Absender.${view}`]),
)

export function senderSuffix(view, attempt) {
  if (attempt >= attempts) {
    throw new Error('Für diese Wiederholung fehlen eigene Absender-Testdaten.')
  }
  return view === 'chromium' && attempt === 0
    ? ''
    : ` (${view} Lauf ${attempt + 1})`
}

const testAccountHash =
  '$argon2id$v=19$m=65536,t=3,p=4$rp7jNQUS8TYmUGzPhsAKqA$wLRvIBV4lsobDKp6/FK0hdrexdw2OV1wh0HRbPRf96w'

const knownIban = 'DE89370400440532013000'

export const absender = {
  name: 'absender',
  run(sqlite, { archiveDir }) {
    const insertSender = sqlite
      .prepare(
        'INSERT INTO sender (name, normalized_name, kind, origin) VALUES (?, ?, ?, ?) RETURNING id',
      )
      .pluck()
    const sender = (name, kind, origin = 'ai') => {
      const normalized = name
        .toLowerCase()
        .replace(/[()]/gu, '')
        .replace(/ (gmbh|ag)$/u, '')
      return { id: insertSender.get(name, normalized, kind, origin), name }
    }

    const insertDocument = sqlite
      .prepare(
        `INSERT INTO document (sha256, source, original_file_name, original_path,
           page_count, letter_date, doc_type, sender_id, sender_name_read,
           creditor_id, case_id, summary, customer_number, invoice_number,
           ocr_status, analysis_status)
         VALUES (@sha256, 'scan', @fileName, @originalPath, 1, @letterDate,
           @docType, @senderId, @senderName, @creditorId, @caseId, @summary,
           @customerNumber, @invoiceNumber, 'complete', 'complete')
         RETURNING id`,
      )
      .pluck()
    let counter = 0
    const letter = (
      sender,
      {
        letterDate,
        summary,
        docType = 'info',
        creditorId = null,
        caseId = null,
        customerNumber = null,
        invoiceNumber = null,
      },
    ) => {
      counter += 1
      const { sha256, originalPath } = archiveFixtureLetter(
        archiveDir,
        `${letterDate.slice(0, 4)}/${letterDate.slice(5, 7)}`,
        `absender-${counter}`,
      )
      return insertDocument.get({
        sha256,
        fileName: `erfundener-absenderbrief-${counter}.pdf`,
        originalPath,
        letterDate,
        docType,
        senderId: sender.id,
        senderName: sender.name,
        creditorId,
        caseId,
        summary,
        customerNumber,
        invoiceNumber,
      })
    }

    const insertCase = sqlite
      .prepare(
        'INSERT INTO "case" (title, sender_id, status) VALUES (?, ?, ?) RETURNING id',
      )
      .pluck()
    const insertPayment = sqlite.prepare(
      `INSERT INTO payment (case_id, document_id, amount_cents, recipient,
         iban, reference_text, status, paid_at, settled_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    const invoice = (
      sender,
      {
        letterDate,
        summary,
        amountCents,
        paidAt = null,
        iban = knownIban,
        recipient = sender.name,
        reference = null,
      },
    ) => {
      const caseId = insertCase.get(
        summary,
        sender.id,
        paidAt ? 'erledigt' : 'offen',
      )
      const documentId = letter(sender, {
        letterDate,
        summary,
        caseId,
        docType: 'rechnung',
        invoiceNumber: reference,
      })
      insertPayment.run(
        caseId,
        documentId,
        amountCents,
        recipient,
        iban,
        reference,
        paidAt ? 'bezahlt' : 'offen',
        paidAt,
        paidAt ? `${paidAt} 12:00:00` : null,
      )
    }

    sqlite.transaction(() => {
      const insertAccount = sqlite.prepare(
        'INSERT INTO user_account (username, display_name, password_hash) VALUES (?, ?, ?)',
      )
      for (const name of Object.values(absenderAccounts))
        insertAccount.run(name.toLowerCase(), name, testAccountHash)

      const water = sender('Muster Wasserwerk GmbH', 'firma')
      invoice(water, {
        letterDate: '2025-11-01',
        summary: 'Wasserrechnung November',
        amountCents: 4550,
        paidAt: '2025-11-15',
      })
      invoice(water, {
        letterDate: '2026-02-01',
        summary: 'Wasserrechnung Februar',
        amountCents: 12000,
        paidAt: '2026-02-10',
      })
      invoice(water, {
        letterDate: '2026-05-01',
        summary: 'Wasserrechnung Mai',
        amountCents: 8999,
        paidAt: '2026-05-20',
      })
      invoice(water, {
        letterDate: '2026-10-01',
        summary: 'Wasserrechnung Oktober',
        amountCents: 3001,
      })

      const collector = sender('Muster Inkasso GmbH', 'inkasso_anwalt')
      for (const view of seedViews) {
        for (let attempt = 0; attempt < attempts; attempt += 1) {
          const suffix = senderSuffix(view, attempt)
          sender(`Muster Briefdienst${suffix}`, 'firma', 'user')
          const energy = sender(
            `Muster Energie AG <Fernwärmeversorgungsgenossenschaft>${suffix}`,
            'firma',
          )
          invoice(energy, {
            letterDate: '2026-01-10',
            summary: 'Energierechnung Januar',
            amountCents: 6400,
            paidAt: '2026-01-20',
            recipient: 'Muster Energie AG',
          })
          invoice(energy, {
            letterDate: '2026-09-10',
            summary: 'Energierechnung September',
            amountCents: 7770,
            iban: 'DE02120300000000202051',
            recipient: 'Muster Energie AG',
            reference: 'RE-9090',
          })
          if (!suffix)
            letter(collector, {
              letterDate: '2026-10-15',
              docType: 'mahnung',
              summary: 'Inkassoschreiben zur Energierechnung',
              creditorId: energy.id,
            })

          letter(sender(`Muster Krankenkasse${suffix}`, 'firma'), {
            letterDate: '2026-04-10',
            summary: 'Mitgliedsbescheinigung',
            customerNumber: 'KV-445566',
          })
          letter(sender(`MKK Muster Krankenkasse${suffix}`, 'firma'), {
            letterDate: '2026-07-10',
            summary: 'Hinweis zum Mitgliedsbeitrag',
            customerNumber: 'KV-445566',
          })
        }
      }
    })()
  },
}
