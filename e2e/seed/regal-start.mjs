import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isAlive } from '../support/run-dirs.mjs'
import { seedTestAccount } from './konten.mjs'

export const shelfStartAccount = 'Regalstart.Test'

export const regalStart = {
  name: 'regal-start',
  run(sqlite) {
    seedTestAccount(sqlite, shelfStartAccount)
    sqlite.exec(`
      INSERT INTO tag (id, name, origin, color, shelf_position)
      VALUES (1, 'Haus und Wohnen', 'user', 'orange', 1),
             (2, 'Faltstrom', 'user', NULL, NULL)
    `)
    const insertLetter = sqlite.prepare(`
      INSERT INTO document (id, sha256, source, original_file_name, original_path,
        received_at, summary, doc_type, ocr_status, analysis_status)
      VALUES (?, ?, 'scan', 'erfunden.pdf', ?, '2026-11-27T09:00:00Z', ?,
        'info', 'complete', 'complete')
    `)
    const tagLetter = sqlite.prepare(`
      INSERT INTO document_tag (document_id, tag_id, origin) VALUES (?, 2, 'user')
    `)
    for (const [id, summary] of [
      [1, 'Ablesung am Faltstromzähler'],
      [2, 'Mitteilung zum Faltstromtarif'],
    ]) {
      const hash = createHash('sha256')
        .update(`regal-start-${id}`)
        .digest('hex')
      insertLetter.run(id, hash, `2026/11/${hash}/original.pdf`, summary)
      tagLetter.run(id)
    }
  },
}

// A retry uses the same test server. Restore the two seeded tags and the
// setup marker so a retry still starts before the first setup.
export function resetShelfStart() {
  const parent = fileURLToPath(new URL('../.run/regal-start/', import.meta.url))
  const running = readdirSync(parent).filter((entry) => {
    const pid = Number(entry)
    // Only this run's server: one left over from an aborted run has another
    // run id (#178).
    let runId = null
    try {
      runId = readFileSync(join(parent, entry, 'run-id'), 'utf8')
    } catch {
      // Not a test server folder.
    }
    return (
      Number.isInteger(pid) &&
      pid > 0 &&
      isAlive(pid) &&
      process.env.POSTFUCHS_E2E_RUN_ID !== undefined &&
      runId === process.env.POSTFUCHS_E2E_RUN_ID
    )
  })
  if (running.length !== 1)
    throw new Error(
      'Die Datenbank für das erste Öffnen des Regals wurde nicht gefunden.',
    )
  const require = createRequire(
    new URL('../../apps/server/package.json', import.meta.url),
  )
  const Database = require('better-sqlite3')
  const sqlite = new Database(
    join(parent, running[0], 'db', 'postfuchs.sqlite'),
    {
      fileMustExist: true,
    },
  )
  try {
    sqlite
      .transaction(() => {
        sqlite.exec(`
        DELETE FROM shelf WHERE id = 1;
        DELETE FROM tag WHERE id > 2;
        UPDATE tag SET color = NULL, shelf_position = NULL, ai_filing = 0 WHERE id = 2;
      `)
      })
      .immediate()
  } finally {
    sqlite.close()
  }
}
