import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fixturePath, seedViews } from '../support/seed-helpers.mjs'

export function heldLetterName(view, retry) {
  return `seitenprobe-${view}-${retry + 1}.pdf`
}

export const seitengrenze = {
  name: 'seitengrenze',
  run(sqlite, { archiveDir }) {
    const pdf = readFileSync(fixturePath('erfundene-musterrechnung.pdf'))
    const insert = sqlite.prepare(
      `INSERT INTO document (sha256, source, original_file_name, original_path,
         received_at, ocr_status, analysis_status, held_page_count)
       VALUES (?, 'privat', ?, ?, '2026-10-03 08:00:00', 'pending', 'skipped', 312)`,
    )
    sqlite.transaction(() => {
      for (const view of seedViews) {
        // The first run and its retry each release a different letter.
        for (let retry = 0; retry < 2; retry++) {
          const fileName = heldLetterName(view, retry)
          const content = Buffer.concat([pdf, Buffer.from(`\n% ${fileName}\n`)])
          const sha256 = createHash('sha256').update(content).digest('hex')
          const directory = `2026/10/${sha256}`
          const path = `${directory}/original.pdf`
          mkdirSync(join(archiveDir, directory), { recursive: true })
          writeFileSync(join(archiveDir, path), content)
          insert.run(sha256, fileName, path)
        }
      }
    })()
  },
}
