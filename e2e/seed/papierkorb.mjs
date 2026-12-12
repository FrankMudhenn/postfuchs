import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { fixturePath, seedViews } from '../support/seed-helpers.mjs'

const fixture = fixturePath('erfundene-musterrechnung.pdf')

export function trashSenders(view, retry) {
  const suffix = `${view} Lauf ${retry + 1}`
  return {
    move: `Drachenpost Verschieben ${suffix}`,
    undo: `Drachenpost Rückgängig ${suffix}`,
    open: `Drachenpost Offen ${suffix}`,
    paid: `Drachenpost Bezahlt ${suffix}`,
    restore: `Drachenpost Wiederherstellen ${suffix}`,
    purge: `Drachenpost Löschen ${suffix}`,
    tag: `Papierfest ${suffix}`,
    // Waiting for the analysis: trash while "Analysieren" is on its way (#293).
    analysisFirst: `Drachenpost Analyse zuerst ${suffix}`,
    trashFirst: `Drachenpost Papierkorb zuerst ${suffix}`,
  }
}

export const papierkorb = {
  name: 'papierkorb',
  run(sqlite, { archiveDir }) {
    // Keep the trash fixtures inside their retention period on any run date.
    const deletedAt = new Date(Date.now() - 86_400_000).toISOString()
    const insertSender = sqlite
      .prepare(
        'INSERT INTO sender (name, normalized_name) VALUES (?, ?) RETURNING id',
      )
      .pluck()
    const insertCase = sqlite
      .prepare(
        'INSERT INTO "case" (title, sender_id) VALUES (?, ?) RETURNING id',
      )
      .pluck()
    const insertLetter = sqlite
      .prepare(
        `INSERT INTO document (sha256, source, original_file_name, original_path,
         sender_id, summary, case_id, doc_type, letter_date,
         ocr_status, analysis_status, deleted_at, rescanned_at)
       VALUES (@sha256, 'scan', @fileName, @originalPath, @senderId, @name, @caseId,
         @docType, '2026-11-18', 'complete', @analysisStatus, @deletedAt, @rescannedAt)
       RETURNING id`,
      )
      .pluck()
    const insertTag = sqlite
      .prepare('INSERT INTO tag (name) VALUES (?) RETURNING id')
      .pluck()
    const linkTag = sqlite.prepare(
      'INSERT INTO document_tag (document_id, tag_id) VALUES (?, ?)',
    )
    const insertPayment = sqlite.prepare(
      `INSERT INTO payment (document_id, case_id, amount_cents, currency,
         recipient, status, paid_at, settled_at)
       VALUES (?, ?, 1350, 'EUR', ?, ?, ?, ?)`,
    )

    function letter(
      name,
      {
        trashed = false,
        rescanned = false,
        payment = null,
        tag = null,
        waiting = false,
      } = {},
    ) {
      const senderId = insertSender.get(name, name.toLowerCase())
      const caseId = payment ? insertCase.get(name, senderId) : null
      const sha256 = createHash('sha256')
        .update(`papierkorb-${name}`)
        .digest('hex')
      const directory = `2026/11/${sha256}`
      const originalPath = `${directory}/original.pdf`
      mkdirSync(join(archiveDir, directory), { recursive: true })
      copyFileSync(fixture, join(archiveDir, originalPath))
      const id = insertLetter.get({
        sha256,
        fileName: 'erfundener-papierkorb-brief.pdf',
        originalPath,
        senderId,
        name,
        caseId,
        docType: payment ? 'rechnung' : 'info',
        analysisStatus: waiting ? 'pending' : 'complete',
        deletedAt: trashed ? deletedAt : null,
        rescannedAt: rescanned ? new Date().toISOString() : null,
      })
      if (payment) {
        const paid = payment === 'bezahlt'
        insertPayment.run(
          id,
          caseId,
          name,
          payment,
          paid ? '2026-11-19' : null,
          paid ? '2026-11-19 12:00:00' : null,
        )
      }
      if (tag) linkTag.run(id, insertTag.get(tag))
    }

    sqlite.transaction(() => {
      for (const view of seedViews) {
        // One independent set for the initial run and one for the CI retry.
        for (let retry = 0; retry < 2; retry += 1) {
          const names = trashSenders(view, retry)
          for (const name of [names.move, names.undo]) {
            letter(`${name} Ost`)
            letter(`${name} West`)
          }
          letter(names.open, { payment: 'offen' })
          letter(names.paid, { payment: 'bezahlt' })
          letter(names.restore, { trashed: true, tag: names.tag })
          letter(names.purge, { trashed: true })
          letter(names.analysisFirst, { waiting: true })
          letter(names.trashFirst, { waiting: true })
        }
        letter(`Drachenpost Erneuter Scan ${view}`, {
          trashed: true,
          rescanned: true,
        })
      }
    })()
  },
}
