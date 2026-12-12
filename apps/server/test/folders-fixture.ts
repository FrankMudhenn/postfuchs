import { createHash } from 'node:crypto'
import type { DocumentType, FilingRuleCondition } from '@postfuchs/shared'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { expect, onTestFinished } from 'vitest'
import { openDatabase } from '../src/database.js'
import { createRule, makeFolder } from '../src/folders/manage.js'
import { tempEnvironment } from './fixtures.js'
import { createTextPdf } from './letters/pdf.js'

type Database = ReturnType<typeof openDatabase>

export function foldersFixture() {
  const environment = tempEnvironment()
  mkdirSync(environment.POSTFUCHS_DATA_DIR)
  const database = openDatabase(environment.POSTFUCHS_DATA_DIR)
  onTestFinished(() => {
    database.sqlite.close()
  })
  return { ...database, ...folderData(database) }
}

export function folderData({ sqlite }: Database) {
  const now = new Date('2026-11-28T10:00:00.000Z')

  function folder(name: string) {
    return makeFolder(sqlite, { name, color: 'blau', aiFiling: true }, now)
  }

  function rule(
    id: number,
    tagId: number,
    condition: FilingRuleCondition,
    enabled = true,
  ) {
    expect(createRule(sqlite, { condition, tagId, enabled }, now)).toEqual({
      status: 'ok',
      id,
    })
  }

  function letter(
    id: number,
    {
      caseId = null,
      senderId = null,
      docType = null,
      source = 'scan',
      archiveDir,
    }: {
      caseId?: number | null
      senderId?: number | null
      docType?: DocumentType | null
      source?: 'scan' | 'privat'
      archiveDir?: string
    } = {},
  ) {
    const sha = id.toString(16).padStart(64, '0')
    const originalPath = `2026/11/${sha}/original.pdf`
    sqlite
      .prepare(
        `INSERT INTO document
           (id, sha256, source, original_file_name, original_path, received_at,
            case_id, sender_id, doc_type, ocr_status)
         VALUES (?, ?, ?, 'testbrief.pdf', ?, '2026-11-27T10:00:00.000Z',
                 ?, ?, ?, 'complete')`,
      )
      .run(id, sha, source, originalPath, caseId, senderId, docType)
    if (archiveDir !== undefined) {
      const path = join(archiveDir, originalPath)
      mkdirSync(dirname(path), { recursive: true })
      const pdf = createTextPdf([
        'Wombat Wasser AG',
        'Erfundener Brief zur Ablesung',
      ])
      writeFileSync(path, pdf)
      const ocrPath = `2026/11/${sha}/durchsuchbar.pdf`
      writeFileSync(join(archiveDir, ocrPath), pdf)
      sqlite
        .prepare(
          'UPDATE document SET ocr_path = ?, ocr_sha256 = ? WHERE id = ?',
        )
        .run(ocrPath, createHash('sha256').update(pdf).digest('hex'), id)
    }
  }

  function sender(id: number, name: string, normalizedName: string) {
    sqlite
      .prepare(
        'INSERT INTO sender (id, name, normalized_name) VALUES (?, ?, ?)',
      )
      .run(id, name, normalizedName)
  }

  function caseFile(id: number) {
    sqlite
      .prepare(
        `INSERT INTO "case" (id, title, origin) VALUES (?, 'Zählerwechsel', 'user')`,
      )
      .run(id)
  }

  function hand(documentId: number, tagId: number) {
    sqlite
      .prepare(
        "INSERT INTO document_tag (document_id, tag_id, origin) VALUES (?, ?, 'user')",
      )
      .run(documentId, tagId)
  }

  function suggest(documentId: number, tagId: number) {
    sqlite
      .prepare(
        'INSERT INTO folder_suggestion (document_id, tag_id) VALUES (?, ?)',
      )
      .run(documentId, tagId)
  }

  const links = () =>
    sqlite
      .prepare(
        `SELECT document_id, tag_id, origin, filed_by, rule_id
         FROM document_tag ORDER BY document_id, tag_id`,
      )
      .raw()
      .all()
  const removals = () =>
    sqlite
      .prepare(
        'SELECT document_id, tag_id FROM folder_removal ORDER BY document_id, tag_id',
      )
      .raw()
      .all()

  return {
    now,
    folder,
    rule,
    letter,
    sender,
    caseFile,
    hand,
    suggest,
    links,
    removals,
  }
}
