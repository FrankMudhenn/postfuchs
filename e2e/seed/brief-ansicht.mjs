import {
  archiveFixtureLetter,
  normalizeSeedName,
  seedViews,
} from '../support/seed-helpers.mjs'

export function briefAnsichtSender(view, retry) {
  return `Flimmerfalter Faltpost ${view} ${retry + 1}`
}

export const briefAnsicht = {
  name: 'brief-ansicht',
  run(sqlite, { archiveDir, attempts = 1 }) {
    const insertSender = sqlite
      .prepare(
        'INSERT INTO sender (name, normalized_name) VALUES (?, ?) RETURNING id',
      )
      .pluck()
    const insertLetter = sqlite.prepare(
      `INSERT INTO document (
        sha256, source, original_file_name, original_path, page_count,
        received_at, letter_date, sender_id, doc_type, summary, ocr_status,
        analysis_status
      ) VALUES (?, 'scan', ?, ?, 1, '2026-10-06 09:00:00', '2026-10-05',
        ?, 'info', 'Faltplan für das Wolkenarchiv', 'complete', 'complete')`,
    )

    sqlite.transaction(() => {
      for (const view of seedViews) {
        for (let retry = 0; retry < attempts; retry += 1) {
          const sender = briefAnsichtSender(view, retry)
          const senderId = insertSender.get(sender, normalizeSeedName(sender))
          const fileName = `wolkenarchiv-${view}-${retry + 1}.pdf`
          const { sha256, originalPath } = archiveFixtureLetter(
            archiveDir,
            '2026/10',
            fileName,
          )
          insertLetter.run(sha256, fileName, originalPath, senderId)
        }
      }
    })()
  },
}
