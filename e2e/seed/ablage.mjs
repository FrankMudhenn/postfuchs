import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  fixturePath,
  normalizeSeedName,
  seedViews,
} from '../support/seed-helpers.mjs'
import { legacySeedLetterCount } from './altbestand.mjs'

// Invented letters for the filing tests (issue #5). Everything here is made
// up: names, texts, and the PDF in e2e/fixtures/.

/** One account per view; all views share one test server. */
export const ablageAccounts = Object.fromEntries(
  seedViews.map((view) => [view, `Ablage.${view}`]),
)

/**
 * How often the correction test may run per view against one test server:
 * the first run and the retries in the CI (retries: 1 in playwright.config.ts),
 * with room for one more. Each run corrects a letter of its own.
 */
export const correctionAttempts = 3

/** The letter the correction test changes in this view and run (#55). */
export function correctionLetter(view, attempt) {
  return {
    sender: `Testversand ${view} Lauf ${attempt + 1}`,
    summary: `Korrekturbrief für ${view} Lauf ${attempt + 1}`,
  }
}

/** Letters that only one view changes, so parallel views never collide. */
export function viewLetter(view, attempt = 0) {
  const suffix = attempt === 0 ? view : `${view} Lauf ${attempt + 1}`
  return {
    dragSender: `Ziehversand ${view}`,
    menuSender: `Menüversand ${view}`,
    retrySender: `Wiederholversand ${view}`,
    tag: `Ziel-${suffix}`,
    caseTitle: `Vorgang ${suffix}`,
  }
}

export const bulkLetterCount = 5000

const passwordHash =
  '$argon2id$v=19$m=65536,t=3,p=4$rp7jNQUS8TYmUGzPhsAKqA$wLRvIBV4lsobDKp6/FK0hdrexdw2OV1wh0HRbPRf96w'

export const ablage = {
  name: 'ablage',
  run(sqlite, { archiveDir }) {
    const insertAccount = sqlite.prepare(
      'INSERT INTO user_account (username, display_name, password_hash) VALUES (?, ?, ?)',
    )
    const senders = new Map()
    const sender = (name) => {
      if (!senders.has(name)) {
        senders.set(
          name,
          sqlite
            .prepare(
              'INSERT INTO sender (name, normalized_name) VALUES (?, ?) RETURNING id',
            )
            .pluck()
            .get(name, normalizeSeedName(name)),
        )
      }
      return senders.get(name)
    }
    const tags = new Map()
    const tag = (name) => {
      if (!tags.has(name)) {
        tags.set(
          name,
          sqlite
            .prepare('INSERT INTO tag (name) VALUES (?) RETURNING id')
            .pluck()
            .get(name),
        )
      }
      return tags.get(name)
    }
    let counter = 0
    const insertDocument = sqlite.prepare(`
      INSERT INTO document (
        sha256, source, original_file_name, original_path, letter_date,
        received_at, doc_type, sender_id, summary, ocr_text, ocr_status,
        analysis_status, processing_error
      ) VALUES (
        @sha256, @source, @fileName, @originalPath, @letterDate, @receivedAt,
        @docType, @senderId, @summary, @ocrText, @ocrStatus, @analysisStatus,
        @processingError
      ) RETURNING id`)
    const letter = ({
      sender: senderName,
      tags: tagNames = [],
      source = 'scan',
      ocrStatus = 'complete',
      withPdf = true,
      ...fields
    }) => {
      counter += 1
      const sha256 = createHash('sha256')
        .update(`ablage-${counter}`)
        .digest('hex')
      const id = insertDocument.pluck().get({
        sha256,
        source,
        fileName: `erfundener-brief-${counter}.pdf`,
        originalPath: `2026/01/${sha256}/original.pdf`,
        letterDate: null,
        receivedAt: '2026-11-20 08:00:00',
        docType: null,
        senderId: senderName ? sender(senderName) : null,
        summary: null,
        ocrText: null,
        ocrStatus,
        analysisStatus: source === 'privat' ? 'skipped' : 'complete',
        processingError: null,
        ...fields,
      })
      // Hand-made letters get the invented PDF, so their view shows a document.
      if (withPdf) {
        const directory = join(archiveDir, '2026', '01', sha256)
        mkdirSync(directory, { recursive: true })
        copyFileSync(
          fixturePath('erfundene-musterrechnung.pdf'),
          join(directory, 'original.pdf'),
        )
      }
      const link = sqlite.prepare(
        'INSERT INTO document_tag (document_id, tag_id) VALUES (?, ?)',
      )
      for (const name of tagNames) link.run(id, tag(name))
      return id
    }

    sqlite.transaction(() => {
      for (const name of Object.values(ablageAccounts)) {
        insertAccount.run(name.toLowerCase(), name, passwordHash)
      }

      // The letter from the basis seed gets the invented PDF and page image.
      const pdf = readFileSync(fixturePath('erfundene-musterrechnung.pdf'))
      const sha256 = createHash('sha256').update(pdf).digest('hex')
      const directory = `2026/11/${sha256}`
      mkdirSync(join(archiveDir, directory, 'seiten'), { recursive: true })
      copyFileSync(
        fixturePath('erfundene-musterrechnung.pdf'),
        join(archiveDir, directory, 'original.pdf'),
      )
      copyFileSync(
        fixturePath('erfundene-musterrechnung.pdf'),
        join(archiveDir, directory, 'durchsuchbar.pdf'),
      )
      copyFileSync(
        fixturePath('erfundene-musterrechnung-seite-001.jpg'),
        join(archiveDir, directory, 'seiten', 'seite-001.jpg'),
      )
      sqlite
        .prepare(
          `UPDATE document SET sha256 = ?, original_path = ?, ocr_path = ?,
             page_count = 1, ocr_status = 'complete',
             summary = 'Abschlag für Strom im November',
             ocr_text = 'Stadtwerke Musterstadt Erfundene Musterrechnung Abschlag Strom November 2026'
           WHERE original_file_name = '2026-11-01-musterrechnung.pdf'`,
        )
        .run(
          sha256,
          `${directory}/original.pdf`,
          `${directory}/durchsuchbar.pdf`,
        )
      tag('Strom')
      sqlite
        .prepare(
          `INSERT INTO document_tag (document_id, tag_id)
           SELECT id, ? FROM document WHERE original_file_name = '2026-11-01-musterrechnung.pdf'`,
        )
        .run(tags.get('Strom'))

      // Letters for search and filters; nobody changes them.
      letter({
        sender: 'Finanzamt Beispielstadt',
        docType: 'bescheid',
        letterDate: '2024-03-15',
        summary: 'Einkommensteuerbescheid 2023',
        ocrText: 'Bescheid über Einkommensteuer für 2023 Zitronenfalter',
        tags: ['Steuer'],
      })
      letter({
        sender: 'Finanzamt Beispielstadt',
        docType: 'info',
        letterDate: '2025-06-01',
        summary: 'Hinweis zur Grundsteuer',
        ocrText: 'Information zur neuen Grundsteuer',
        tags: ['Steuer'],
      })
      // A second notice without the tag "Steuer": only type and tag together
      // single out the income tax notice (#55).
      letter({
        sender: 'Landratsamt Beispielkreis',
        docType: 'bescheid',
        letterDate: '2024-07-01',
        summary: 'Bescheid über Abfallgebühren',
        ocrText: 'Gebührenbescheid Abfall 2024',
        tags: ['Abfall'],
      })
      letter({
        sender: 'Hausarztpraxis Sonnenweg',
        docType: 'rechnung',
        letterDate: '2025-02-10',
        summary: 'Privatrechnung Untersuchung',
        source: 'privat',
        tags: ['Gesundheit'],
      })
      // Two unreadable letters in different years: only status and year
      // together single out one of them (#55).
      for (const year of ['2025', '2024']) {
        letter({
          fileName: `unlesbarer-scan-${year}.pdf`,
          docType: null,
          letterDate: year === '2025' ? '2025-04-04' : '2024-09-09',
          ocrStatus: 'error',
          withPdf: year === '2025',
          processingError:
            year === '2025'
              ? 'Das PDF ist beschädigt und kann nicht gelesen werden.'
              : 'Das Original fehlt im Archiv.',
        })
      }

      // Letters and targets that only one view changes.
      for (const view of seedViews) {
        const names = viewLetter(view)
        for (let attempt = 0; attempt < correctionAttempts; attempt += 1) {
          const correction = correctionLetter(view, attempt)
          letter({
            sender: correction.sender,
            docType: 'info',
            letterDate: '2026-10-01',
            summary: correction.summary,
          })
        }
        letter({
          sender: names.dragSender,
          docType: 'werbung',
          letterDate: '2026-10-02',
          summary: `Ziehbrief für ${view}`,
        })
        letter({
          sender: names.menuSender,
          docType: 'werbung',
          letterDate: '2026-10-03',
          summary: `Menübrief für ${view}`,
        })
        letter({
          sender: names.retrySender,
          docType: 'werbung',
          letterDate: '2026-10-04',
          summary: `Wiederholbrief für ${view}`,
        })
        tag(names.tag)
        const filingCase = sqlite.prepare(
          'INSERT INTO "case" (title) VALUES (?)',
        )
        for (const attempt of [0, 1])
          filingCase.run(viewLetter(view, attempt).caseTitle)
      }

      // Many letters, to keep the list fast with a realistic archive. They are
      // all older than the letters above and never use the type "bescheid".
      // Reserve room for the separate Altbestand seed so the total stays fixed.
      const types = ['rechnung', 'info', 'werbung', 'vertrag']
      const fillerCount = bulkLetterCount - legacySeedLetterCount
      for (let index = 0; index < fillerCount; index += 1) {
        const year = 2015 + (index % 8)
        const month = String((index % 12) + 1).padStart(2, '0')
        const day = String((index % 28) + 1).padStart(2, '0')
        letter({
          sender: `Massenabsender ${String((index % 20) + 1).padStart(2, '0')}`,
          docType: types[index % types.length],
          letterDate: `${year}-${month}-${day}`,
          summary: `Erfundener Massenbrief Nummer ${index + 1}`,
          ocrText: `Massenbrief ${index + 1} Thema${index % 50}`,
          tags: [`Massenthema ${(index % 10) + 1}`],
          // Nobody opens these; 5,000 file copies would only slow down the start.
          withPdf: false,
        })
      }
    })()
  },
}
