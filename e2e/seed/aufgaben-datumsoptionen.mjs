import { archiveFixtureLetter } from '../support/seed-helpers.mjs'

export const aufgabenDatumsoptionen = {
  name: 'aufgaben-datumsoptionen',
  run(sqlite, { archiveDir }) {
    const { sha256, originalPath } = archiveFixtureLetter(
      archiveDir,
      '2026/11',
      'aufgaben-datumsoptionen-musterpruefung',
    )
    const senderId = sqlite
      .prepare(
        `INSERT INTO sender (name, normalized_name)
         VALUES ('Prüfstelle Musterfeld', 'prüfstelle musterfeld') RETURNING id`,
      )
      .pluck()
      .get()
    const documentId = sqlite
      .prepare(
        `INSERT INTO document (sha256, source, original_file_name, original_path,
           sender_id, summary, doc_type, page_count, ocr_status, analysis_status)
         VALUES (?, 'scan', 'musterpruefung.pdf', ?, ?, 'Hinweis zur Musterprüfung',
           'bescheid', 1, 'complete', 'complete') RETURNING id`,
      )
      .pluck()
      .get(sha256, originalPath, senderId)
    sqlite
      .prepare(
        `INSERT INTO task (id, document_id, source, kind, title, created_at)
         VALUES (161116, ?, 'ki', 'frist', 'Widerspruch einlegen', '2026-11-28 10:00:00')`,
      )
      .run(documentId)
  },
}
