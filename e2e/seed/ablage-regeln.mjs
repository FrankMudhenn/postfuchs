import { createHash } from 'node:crypto'
import { seedViews } from '../support/seed-helpers.mjs'

export function filingRuleNames(view, retry) {
  const suffix = `${view} ${retry + 1}`
  return {
    sender: `Fabelmarder Faltwerk ${suffix}`,
    folder: `Faltwerkstatt ${suffix}`,
  }
}

export const ablageRegeln = {
  name: 'ablage-regeln',
  run(sqlite) {
    const sender = sqlite
      .prepare(
        'INSERT INTO sender (name, normalized_name) VALUES (?, ?) RETURNING id',
      )
      .pluck()
    const folder = sqlite.prepare(
      `INSERT INTO tag (name, origin, color, shelf_position)
       VALUES (?, 'user', 'gruen', (SELECT coalesce(max(shelf_position), 0) + 1 FROM tag))`,
    )
    const letter = sqlite.prepare(
      `INSERT INTO document (sha256, source, original_file_name, original_path,
        received_at, letter_date, sender_id, doc_type, ocr_status, analysis_status)
       VALUES (?, 'scan', ?, ?, '2013-03-06T10:00:00Z', '2013-03-05',
        ?, 'info', 'complete', 'complete')`,
    )
    for (const view of seedViews) {
      for (const retry of [0, 1]) {
        const names = filingRuleNames(view, retry)
        const senderId = sender.get(names.sender, names.sender.toLowerCase())
        folder.run(names.folder)
        for (const number of [1, 2]) {
          const name = `faltwerkbrief-${view}-${retry + 1}-${number}.pdf`
          const hash = createHash('sha256').update(name).digest('hex')
          letter.run(hash, name, `2013/03/${hash}/original.pdf`, senderId)
        }
      }
    }
  },
}
