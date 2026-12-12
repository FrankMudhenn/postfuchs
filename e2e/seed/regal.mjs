import { createHash } from 'node:crypto'
import { seedViews } from '../support/seed-helpers.mjs'

export function shelfFolderName(view) {
  return `Faltpläne ${view}`
}

export function shelfTagName(view, attempt) {
  return `Papiermodelle ${view} ${attempt + 1}`
}

export const regal = {
  name: 'regal',
  run(sqlite) {
    sqlite.exec(
      "INSERT INTO shelf (id, set_up_at) VALUES (1, '2026-11-28T10:00:00.000Z')",
    )
    const tag = sqlite
      .prepare(
        `INSERT INTO tag (name, origin, color, shelf_position)
       VALUES (?, 'user', ?, ?) RETURNING id`,
      )
      .pluck()
    const letter = sqlite
      .prepare(
        `INSERT INTO document (sha256, source, original_file_name, original_path,
         letter_date, received_at, summary, doc_type, ocr_status, analysis_status)
       VALUES (?, 'scan', ?, ?, ?, '2012-09-12T10:00:00Z', ?, 'info', 'complete', 'complete')
       RETURNING id`,
      )
      .pluck()
    const link = sqlite.prepare(
      `INSERT INTO document_tag (document_id, tag_id, origin) VALUES (?, ?, 'user')`,
    )
    function writeLetter(name, summary, date) {
      const hash = createHash('sha256').update(`regal-${name}`).digest('hex')
      return letter.get(
        hash,
        `${name}.pdf`,
        `2012/09/${hash}/original.pdf`,
        date,
        summary,
      )
    }

    for (const [index, view] of seedViews.entries()) {
      const folder = tag.get(shelfFolderName(view), 'tuerkis', index + 1)
      const yearFolder = tag.get(`Jahresmappe ${view}`, 'gelb', index + 4)
      const newPlan = writeLetter(
        `faltplan-neu-${view}`,
        `Neuer Faltplan ${view}`,
        '2012-09-01',
      )
      link.run(newPlan, folder)
      link.run(newPlan, yearFolder)
      link.run(
        writeLetter(
          `faltplan-alt-${view}`,
          `Alter Faltplan ${view}`,
          '2011-05-02',
        ),
        folder,
      )
      writeLetter(
        `faltpapier-${view}`,
        `Notiz zum Faltpapier ${view}`,
        '2012-04-07',
      )
      for (const attempt of [0, 1]) {
        const looseTag = tag.get(shelfTagName(view, attempt), null, null)
        link.run(
          writeLetter(
            `papiermodell-${view}-${attempt}`,
            `Bauanleitung ${view} ${attempt + 1}`,
            '2012-04-06',
          ),
          looseTag,
        )
      }
    }
  },
}
