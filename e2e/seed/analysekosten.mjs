import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const fixture = new URL(
  '../fixtures/erfundene-musterrechnung.pdf',
  import.meta.url,
)

export const analysekosten = {
  name: 'analysekosten',
  run(sqlite, { archiveDir }) {
    const insertLetter = sqlite
      .prepare(
        `INSERT INTO document (
          sha256, source, original_file_name, original_path, summary,
          ocr_status, analysis_status, analysis_error_code
        ) VALUES (?, 'scan', ?, ?, ?, 'complete', ?, ?)
        RETURNING id`,
      )
      .pluck()
    const insertRun = sqlite.prepare(
      `INSERT INTO analysis_run (
        document_id, started_at, finished_at, outcome, provider, model,
        input_tokens, output_tokens, cache_creation_input_tokens, cache_read_input_tokens
      ) VALUES (?, ?, ?, 'complete', ?, ?, ?, ?, 0, ?)`,
    )
    const timestamp = new Date().toISOString()
    const archiveMonth = timestamp.slice(0, 7).replace('-', '/')

    sqlite.transaction(() => {
      const letter = (name, summary, errorCode = null) => {
        const hash = createHash('sha256').update(name).digest('hex')
        const directory = `${archiveMonth}/${hash}`
        const originalPath = `${directory}/original.pdf`
        mkdirSync(join(archiveDir, directory), { recursive: true })
        copyFileSync(fixture, join(archiveDir, originalPath))
        return insertLetter.get(
          hash,
          name,
          originalPath,
          summary,
          errorCode ? 'error' : 'complete',
          errorCode,
        )
      }
      const anthropic = letter(
        'kosten-sonnet.pdf',
        'Musterbrief zur Kostenprobe Sonnet',
      )
      const openai = letter('kosten-sol.pdf', 'Musterbrief zur Kostenprobe Sol')
      const unpriced = letter(
        'kosten-ohne-verbrauch.pdf',
        'Musterbrief zu fehlenden Verbrauchsangaben',
        'invalid_output',
      )
      insertRun.run(
        anthropic,
        timestamp,
        timestamp,
        'anthropic',
        'claude-sonnet-5-5',
        10_000,
        2_000,
        0,
      )
      sqlite
        .prepare(
          `INSERT INTO analysis_run (
          document_id, started_at, finished_at, outcome, provider, model,
          error_code, usage_partial
        ) VALUES (?, ?, ?, 'error', 'anthropic', 'claude-sonnet-5-5', 'invalid_output', 1)`,
        )
        .run(unpriced, timestamp, timestamp)
      insertRun.run(
        openai,
        timestamp,
        timestamp,
        'openai',
        'gpt-6.2-sol-2026-11-17',
        50_000,
        3_000,
        40_000,
      )
    })()
  },
}
