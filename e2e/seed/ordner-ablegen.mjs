import { createHash } from 'node:crypto'
import {
  archivedFixturePath,
  seedViews,
  writeArchivedFixture,
} from '../support/seed-helpers.mjs'

export function handFilingNames(view, retry) {
  const number = retry + 1
  const suffix = `${view} ${number}`
  return {
    sender: `Otter Pegelwerk ${suffix}`,
    house: `Pegelhaus ${suffix}`,
    water: `Wasserpläne ${suffix}`,
    detail: `pegelbrief-${view}-${number}.pdf`,
    list: `pegelnotiz-${view}-${number}.pdf`,
    drop: `pegelkarte-${view}-${number}.pdf`,
    dropFolder: `Pegelatlas ${suffix}`,
    pending: `pegelentwurf-${view}-${number}.pdf`,
    batchPrefix: `pegelmappe-${view}-${number}-`,
    keywordPrefix: `pegelwort-${view}-${number}-`,
    longTag: `Pegelwert ${suffix}${' am Wasser'.repeat(32)}`,
  }
}

export const ordnerAblegen = {
  name: 'ordner-ablegen',
  run(sqlite, { archiveDir }) {
    const sender = sqlite
      .prepare(
        'INSERT INTO sender (name, normalized_name) VALUES (?, ?) RETURNING id',
      )
      .pluck()
    const folder = sqlite
      .prepare(
        `INSERT INTO tag (name, origin, color, shelf_position)
       VALUES (?, 'user', ?, (SELECT coalesce(max(shelf_position), 0) + 1 FROM tag))
       RETURNING id`,
      )
      .pluck()
    const letter = sqlite
      .prepare(
        `INSERT INTO document (sha256, source, original_file_name, original_path,
        letter_date, received_at, sender_id, doc_type, ocr_status, analysis_status,
        page_count)
       VALUES (?, 'scan', ?, ?, '2014-08-08', '2014-08-09T10:00:00Z', ?, 'info',
        'complete', 'complete', ?) RETURNING id`,
      )
      .pluck()
    const link = sqlite.prepare(
      `INSERT INTO document_tag (document_id, tag_id, origin) VALUES (?, ?, 'user')`,
    )

    function addLetter(name, senderId = null) {
      const hash = createHash('sha256').update(name).digest('hex')
      const directory = `2014/08/${hash}`
      const path =
        senderId === null
          ? archivedFixturePath(directory)
          : writeArchivedFixture(archiveDir, directory)
      return letter.get(
        hash,
        name,
        path,
        senderId,
        senderId === null ? null : 1,
      )
    }

    for (const view of seedViews) {
      for (const retry of [0, 1]) {
        const names = handFilingNames(view, retry)
        const senderId = sender.get(names.sender, names.sender.toLowerCase())
        const houseId = folder.get(names.house, 'blau')
        folder.get(names.water, 'tuerkis')
        folder.get(names.dropFolder, 'tuerkis')
        addLetter(names.detail, senderId)
        addLetter(names.list)
        link.run(addLetter(names.drop), houseId)
        addLetter(names.pending)
        addLetter(`${names.batchPrefix}1.pdf`)
        addLetter(`${names.batchPrefix}2.pdf`)

        // Old analysis keywords of a letter later marked private. One of
        // them has since become a folder, the other predates the length cap.
        const first = addLetter(`${names.keywordPrefix}1.pdf`)
        addLetter(`${names.keywordPrefix}2.pdf`)
        sqlite
          .prepare(
            "UPDATE document SET source = 'privat', analysis_status = 'skipped' WHERE id = ?",
          )
          .run(first)
        const longTag = sqlite
          .prepare('INSERT INTO tag (name) VALUES (?)')
          .run(names.longTag)
        sqlite
          .prepare(
            "INSERT INTO document_tag (document_id, tag_id, origin) VALUES (?, ?, 'ai'), (?, ?, 'ai')",
          )
          .run(first, houseId, first, longTag.lastInsertRowid)
      }
    }
  },
}
