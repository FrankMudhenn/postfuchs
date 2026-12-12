import { archiveFixtureLetter, seedViews } from '../support/seed-helpers.mjs'

export const vorgangZuordnen = {
  name: 'vorgang-zuordnen',
  run(sqlite, { archiveDir, attempts = 1 }) {
    const addSender = sqlite
      .prepare(
        'INSERT INTO sender (name, normalized_name) VALUES (?, ?) RETURNING id',
      )
      .pluck()
    const addCase = sqlite
      .prepare(
        `INSERT INTO "case" (title, sender_id, origin) VALUES (?, ?, 'user') RETURNING id`,
      )
      .pluck()
    const addLetter = sqlite
      .prepare(
        `INSERT INTO document (sha256, original_file_name, original_path, source,
         page_count, sender_id, doc_type, summary, letter_date, received_at,
         ocr_status, analysis_status)
       VALUES (?, 'faltkajakbeitrag.pdf', ?, 'scan', 1, ?, 'rechnung',
         'Beitrag zum Faltkajakfest', '2022-10-10', '2022-10-11 08:00:00',
         'complete', 'complete') RETURNING id`,
      )
      .pluck()
    const addPayment = sqlite.prepare(
      `INSERT INTO payment (document_id, case_id, amount_cents, recipient, status)
       VALUES (?, ?, 830, ?, 'offen')`,
    )

    sqlite.transaction(() => {
      for (const view of seedViews) {
        for (let attempt = 1; attempt <= attempts; attempt += 1) {
          const suffix = `${view} ${attempt}`
          const senderName = `Kieselotter-Paddelpost ${suffix}`
          const otherName = `Faltkajak-Kontor ${suffix}`
          const senderId = addSender.get(senderName, senderName.toLowerCase())
          const otherId = addSender.get(otherName, otherName.toLowerCase())
          const paymentCase = addCase.get(
            `Paddelpost Beitrag ${suffix}`,
            senderId,
          )
          addCase.get(`Faltkajakfest Uferzelt ${suffix}`, otherId)
          const { sha256, originalPath } = archiveFixtureLetter(
            archiveDir,
            '2022/10',
            `faltkajakfest-${suffix}`,
          )
          // A payment keeps its case when its letter is detached.
          const letterId = addLetter.get(sha256, originalPath, senderId)
          addPayment.run(letterId, paymentCase, senderName)
        }
      }
    })()
  },
}
