import { archiveFixtureLetter, seedViews } from '../support/seed-helpers.mjs'

export function protectedLetterName(view, retry) {
  return `formularprobe-${view}-${retry + 1}.pdf`
}

export const ohneAnalyse = {
  name: 'ohne-analyse',
  run(sqlite, { archiveDir }) {
    const insert = sqlite.prepare(
      `INSERT INTO document (
         sha256, source, original_file_name, original_path, received_at,
         ocr_status, analysis_status, analysis_error_code, page_count
       ) VALUES (?, 'scan', ?, ?, '2026-10-04 08:00:00',
         'complete', 'error', 'file_protected', 1)`,
    )
    sqlite.transaction(() => {
      for (const view of seedViews) {
        for (let retry = 0; retry < 2; retry++) {
          const fileName = protectedLetterName(view, retry)
          const { sha256, originalPath } = archiveFixtureLetter(
            archiveDir,
            '2026/10',
            fileName,
          )
          insert.run(sha256, fileName, originalPath)
        }
      }
    })()
  },
}
