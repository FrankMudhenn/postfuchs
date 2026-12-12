export const basis = {
  name: 'basis',
  run(sqlite) {
    sqlite.transaction(() => {
      const sender = sqlite
        .prepare(
          'INSERT INTO sender (name, normalized_name, origin) VALUES (?, ?, ?)',
        )
        .run('Stadtwerke Musterstadt', 'stadtwerke musterstadt', 'user')

      // The filing seed (ablage.mjs) puts an invented PDF behind this row.
      const fileName = '2026-11-01-musterrechnung.pdf'
      sqlite
        .prepare(
          `
          INSERT INTO document (
            sha256, source, original_file_name, original_path, letter_date,
            doc_type, sender_id, ocr_status, analysis_status, origin
          ) VALUES (?, 'scan', ?, ?, '2026-11-01', 'rechnung', ?, 'skipped', 'skipped', 'user')
        `,
        )
        .run('ab'.repeat(32), fileName, fileName, sender.lastInsertRowid)
    })()
  },
}
