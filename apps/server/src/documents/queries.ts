import {
  analysisErrorMessage,
  shownAnalysisErrorCode,
} from '../analysis/error-messages.js'
import {
  canFileWithoutAnalysis,
  defaultAnalysisPolicy,
  isFiledWithoutAnalysis,
  waitsUntil,
} from '../analysis/release.js'
import { documentAnalysisCost } from '../analysis/costs.js'
import { localToday } from '../calendar.js'
import {
  byDueDate,
  openTasksByLetter,
  taskBoard,
  toTaskItem,
} from '../tasks/board.js'
import type { AnalysisErrorCode } from '../analysis/errors.js'
import {
  documentPageSize,
  type AnalysisPolicy,
  type CaseAssignment,
  type CaseSummary,
  type DocumentDetail,
  type DocumentListItem,
  type DocumentListResponse,
  type DocumentSelectionResponse,
  type DocumentStatus,
  type FilterOptions,
  type TagAssignment,
  type UserEditableField,
  documentListQuerySchema,
  documentUpdateSchema,
} from '@postfuchs/shared'
import { posix } from 'node:path'
import { eq } from 'drizzle-orm'
import type { z } from 'zod'
import type { openDatabase } from '../database.js'
import { documents, payments } from '../db/schema.js'
import {
  activeContractDocument,
  activeDocument,
  activeDocumentTag,
  activeDocuments,
  caseTitleSql,
  shownCase,
  shownWithActiveLetters,
  visiblePayment,
} from './active.js'
import {
  isFolder,
  markHandFiling,
  markHandRemoval,
  refile,
} from '../folders/filing.js'
import {
  documentFolderRefs,
  documentFolders,
  folderLinksSql,
  isFolderLinkSql,
  removedDocumentFolders,
} from '../folders/queries.js'
import { refreshCase, removeEmptyCase } from '../analysis/cases.js'
import { inOwnFolder } from '../ingestion/archive.js'
import { processingErrorCode } from '../ingestion/errors.js'
import { addHistoryEntry } from '../notes/history-entry.js'
import { letterMatchesWordSql } from '../notes/queries.js'
import { normalizeSenderName } from '../analysis/senders.js'
import { reprocessDocument } from '../ingestion/processor.js'
import { letterDateState } from '../uncertain-fields.js'
import { reanalyzeByClick, terminalErrors } from '../analysis/queue.js'
import {
  clearCrossedOpenings,
  crossedReminderOfCase,
} from '../payments/crossed.js'
import {
  crossedHintResponses,
  crossedOpenedSql,
  payableAmounts,
} from '../payments/queries.js'
import { effectiveLetterDateSql } from '../calendar.js'
import { letterStates } from './letter-state.js'
import { pageLimitHeldSql } from './page-limit.js'

type Database = ReturnType<typeof openDatabase>
type Sqlite = Database['sqlite']
type ListQuery = z.output<typeof documentListQuerySchema>
type DocumentUpdate = z.output<typeof documentUpdateSchema>

/**
 * Without a usable API key no analysis runs: a letter waiting for one says so,
 * and is analysed by itself as soon as a key is set. While the analysis is
 * held (#64), a waiting letter says that it waits, not that it is in work.
 */
function statusSql({
  analysisConfigured,
  analysisHeld,
  policy = defaultAnalysisPolicy,
  now = new Date(),
}: StatusOptions) {
  const queued = analysisHeld ? `'analyse-angehalten'` : `'in-arbeit'`
  // Released by a click, or automatic analysis is on and the waiting time
  // is over; the same rule as for sending (analysis/release.ts, #170).
  const threshold = new Date(now.getTime() - policy.delayMinutes * 60_000)
    .toISOString()
    .slice(0, 19)
    .replace('T', ' ')
  const waiting = !policy.automatic
    ? `'nicht-analysiert'`
    : policy.delayMinutes === 0
      ? queued
      : `CASE WHEN datetime(d.received_at) <= datetime('${threshold}')
          THEN ${queued} ELSE 'wartet' END`
  return `CASE
  WHEN d.ocr_status = 'error' THEN 'fehler'
  WHEN ${pageLimitHeldSql} THEN 'zu-viele-seiten'
  WHEN d.analysis_status = 'error' THEN 'fehler'
  WHEN d.ocr_status IN ('pending', 'running')
    OR d.analysis_status = 'running' THEN 'in-arbeit'
  WHEN d.analysis_status = 'pending' THEN ${
    !analysisConfigured
      ? `'wartet-auf-schluessel'`
      : `CASE WHEN d.analysis_released_at IS NOT NULL THEN ${queued}
          ELSE ${waiting} END`
  }
  ELSE 'fertig' END`
}

export type StatusOptions = {
  analysisConfigured: boolean
  analysisHeld?: boolean
  /** When letters go to the analysis by themselves (#170). */
  policy?: AnalysisPolicy
  /** The clock for the waiting time and for clicks (#170). */
  now?: Date
  /** Today (calendar.ts) for open tasks (#104); defaults to the clock. */
  today?: string
  /**
   * Whether the analysis is sending this letter right now. A click does not
   * queue it again then: its request is still out (#297).
   */
  isSending?: (documentId: number) => boolean
}

// Letter date when known, otherwise the day the scan arrived.
const sortDateSql = effectiveLetterDateSql()

/**
 * Turns free text into FTS5 queries, one per word, each matching the word
 * as a prefix. Words are quoted, so operators and special characters typed
 * by the user never reach the FTS5 query parser.
 */
export function ftsWords(text: string): string[] {
  // Control characters (e.g. a NUL) would end a quoted word inside FTS5.
  return text
    .replace(/\p{Cc}/gu, ' ')
    .split(/\s+/u)
    .filter((word) => /[\p{L}\p{N}]/u.test(word))
    .slice(0, 20)
    .map((word) => `"${word.replaceAll('"', '""')}"*`)
}

// Only a finished text recognition has a say about the photos' quality.
const qualityWarningSql = `CASE WHEN d.ocr_status = 'complete'
  THEN d.quality_warning END AS qualityWarning`

type ListRow = {
  id: number
  letterDate: string | null
  receivedAt: string
  docType: DocumentListItem['docType']
  senderId: number | null
  senderName: string | null
  summary: string | null
  originalFileName: string
  source: DocumentListItem['source']
  legacy: 0 | 1
  status: DocumentStatus
  analysisStatus: DocumentDetail['analysisStatus']
  analysisErrorCode: AnalysisErrorCode | null
  analysisNextAttemptAt: string | null
  analysisRevision: number
  qualityWarning: DocumentListItem['qualityWarning']
  caseId: number | null
}

function listFilters(
  sqlite: Sqlite,
  query: ListQuery,
  statusExpression: string,
  openTasks?: ReturnType<typeof openTasksByLetter>,
) {
  const where: string[] = []
  const params: Record<string, string | number> = {}
  if (query.q) {
    const words = ftsWords(query.q)
    params.like = `%${query.q.replace(/[\\%_]/gu, (char) => `\\${char}`)}%`
    const senderMatches = `unicode_lower(s.name) LIKE unicode_lower(@like) ESCAPE '\\'`
    // Every word must occur in the letter or in one of its notes (#87); the
    // words may be spread over both ("Stromrechnung Meier").
    words.forEach((word, index) => {
      params[`word${index}`] = word
    })
    where.push(
      words.length === 0
        ? senderMatches
        : `((${words.map((_, index) => letterMatchesWordSql(`@word${index}`)).join(' AND ')})
            OR ${senderMatches})`,
    )
  }
  if (query.absender !== undefined) {
    where.push('d.sender_id = @senderId')
    params.senderId = query.absender
  }
  if (query.typ !== undefined) {
    where.push('d.doc_type = @docType')
    params.docType = query.typ
  }
  if (query.schlagwort !== undefined) {
    // Same rule as the analysis: tags differing only in case are one tag.
    const ids = tagIdsByName(sqlite, query.schlagwort)
    where.push(
      ids.length === 0
        ? '0'
        : `EXISTS (SELECT 1 FROM ${activeDocumentTag} dt WHERE dt.document_id = d.id
            AND dt.tag_id IN (${ids.map(Number).join(',')}))`,
    )
  }
  if (query.ordner === 'ohne') {
    where.push(
      `NOT EXISTS (SELECT 1 FROM ${folderLinksSql} f WHERE f.document_id = d.id)`,
    )
  } else if (query.ordner !== undefined) {
    where.push(`EXISTS (SELECT 1 FROM ${folderLinksSql} f
      WHERE f.document_id = d.id AND f.tag_id = @folderId)`)
    params.folderId = query.ordner
  }
  if (query.jahr !== undefined) {
    where.push(`substr(${sortDateSql}, 1, 4) = @year`)
    params.year = query.jahr
  }
  if (query.status !== undefined) {
    where.push(`${statusExpression} = @status`)
    params.status = query.status
  }
  if (query.quelle !== undefined) {
    where.push('d.source = @source')
    params.source = query.quelle
  }
  if (query.altbestand !== undefined)
    where.push(query.altbestand === 'ja' ? 'd.legacy = 1' : 'd.legacy = 0')
  if (openTasks) {
    // Letters with a task open in fact (#104), worked out as on the to-do page.
    where.push('d.id IN (SELECT value FROM json_each(@openTaskLetters))')
    params.openTaskLetters = JSON.stringify([...openTasks.keys()])
  }
  if (query.vorgang !== undefined) {
    where.push('d.case_id = @caseId')
    params.caseId = query.vorgang
  }
  return {
    clause: where.length > 0 ? `WHERE ${where.join(' AND ')}` : '',
    params,
  }
}

/** Tags with this name, ignoring case (also for umlauts), oldest first. */
export function tagIdsByName(sqlite: Sqlite, name: string) {
  const key = name.toLowerCase()
  return sqlite
    .prepare<[], { id: number; name: string }>(
      'SELECT id, name FROM tag ORDER BY id',
    )
    .all()
    .filter((tag) => tag.name.toLowerCase() === key)
    .map(({ id }) => id)
}

// The same link must count as a keyword in the list, the letter and a removal.
const keywordLinkSql = `(t.shelf_position IS NULL OR NOT ${isFolderLinkSql('dt')})`

function tagsByDocument(sqlite: Sqlite, ids: number[]) {
  const result = new Map<number, { id: number; name: string }[]>()
  if (ids.length === 0) return result
  const rows = sqlite
    .prepare<number[], { documentId: number; id: number; name: string }>(
      `SELECT dt.document_id AS documentId, t.id, t.name
       FROM ${activeDocumentTag} dt JOIN tag t ON t.id = dt.tag_id
       WHERE dt.document_id IN (${ids.map(() => '?').join(',')})
         AND ${keywordLinkSql}
       ORDER BY t.name COLLATE NOCASE, t.name`,
    )
    .all(...ids)
  for (const { documentId, id, name } of rows) {
    const list = result.get(documentId) ?? []
    list.push({ id, name })
    result.set(documentId, list)
  }
  return result
}

function listRefresh(rows: ListRow[]): DocumentListResponse['refresh'] {
  if (rows.some(({ status }) => status === 'in-arbeit')) return 'soon'
  const canResume = rows.some(
    ({ status, analysisStatus, analysisNextAttemptAt, analysisErrorCode }) =>
      status === 'wartet' ||
      status === 'analyse-angehalten' ||
      status === 'wartet-auf-schluessel' ||
      (status === 'fehler' &&
        analysisStatus === 'error' &&
        analysisNextAttemptAt !== null &&
        (analysisErrorCode === null ||
          !terminalErrors.includes(analysisErrorCode))),
  )
  return canResume ? 'later' : null
}

function listColumns(statusExpression: string) {
  return `d.id,
    d.letter_date AS letterDate, d.received_at AS receivedAt,
    d.doc_type AS docType, d.sender_id AS senderId, s.name AS senderName,
    d.summary, d.original_file_name AS originalFileName, d.source,
    d.legacy, ${statusExpression} AS status, ${qualityWarningSql},
    d.case_id AS caseId, d.analysis_status AS analysisStatus,
    d.analysis_error_code AS analysisErrorCode,
    d.analysis_next_attempt_at AS analysisNextAttemptAt,
    d.analysis_revision AS analysisRevision`
}

function listItems(
  sqlite: Sqlite,
  rows: ListRow[],
  today: string,
  matchingTasks?: ReturnType<typeof openTasksByLetter>,
) {
  const ids = rows.map(({ id }) => id)
  const tags = tagsByDocument(sqlite, ids)
  const folders = documentFolderRefs(sqlite, ids)
  const states = letterStates(sqlite, ids, today, matchingTasks)
  return rows.map((row): DocumentListItem => ({
    id: row.id,
    letterDate: row.letterDate,
    receivedAt: row.receivedAt,
    docType: row.docType,
    summary: row.summary,
    originalFileName: row.originalFileName,
    source: row.source,
    legacy: row.legacy === 1,
    status: row.status,
    qualityWarning: row.qualityWarning,
    caseId: row.caseId,
    ...states.get(row.id)!,
    sender:
      row.senderId === null
        ? null
        : { id: row.senderId, name: row.senderName ?? '' },
    tags: tags.get(row.id) ?? [],
    folders: folders.get(row.id) ?? [],
  }))
}

/**
 * The basket of the filing (#291): the letters it holds by number, as the
 * filing list shows them and in the order asked for. Only letters the
 * filing shows can come back: letters in the trash and unknown numbers are
 * left out, so the basket learns that they are gone.
 */
export function selectedDocuments(
  sqlite: Sqlite,
  ids: readonly number[],
  options: StatusOptions,
): DocumentSelectionResponse {
  const read = sqlite.transaction(() => {
    const rows = sqlite
      .prepare<{ ids: string }, ListRow>(
        `SELECT ${listColumns(statusSql(options))}
         FROM ${activeDocument} d LEFT JOIN sender s ON s.id = d.sender_id
         WHERE d.id IN (SELECT value FROM json_each(@ids))`,
      )
      .all({ ids: JSON.stringify(ids) })
    const revisions = new Map(
      rows.map(({ id, analysisRevision }) => [id, analysisRevision]),
    )
    const found = new Map(
      listItems(sqlite, rows, options.today ?? localToday()).map((item) => [
        item.id,
        { ...item, analysisRevision: revisions.get(item.id)! },
      ]),
    )
    return {
      items: ids.flatMap((id) => {
        const item = found.get(id)
        return item ? [item] : []
      }),
    }
  })
  return read.deferred()
}

export function listDocuments(
  sqlite: Sqlite,
  query: ListQuery,
  options: StatusOptions,
): DocumentListResponse {
  const readPage = sqlite.transaction(() => {
    const today = options.today ?? localToday()
    const matchingTasks =
      query.aufgabe === 'offen' ? openTasksByLetter(sqlite, today) : undefined
    const statusExpression = statusSql(options)
    const { clause, params } = listFilters(
      sqlite,
      query,
      statusExpression,
      matchingTasks,
    )
    const from = `FROM ${activeDocument} d LEFT JOIN sender s ON s.id = d.sender_id ${clause}`
    const total = sqlite
      .prepare<Record<string, string | number>, { total: number }>(
        `SELECT count(*) AS total ${from}`,
      )
      .get(params)!.total
    const { groesse: pageSize = documentPageSize, seite = 1 } = query
    const pageCount = Math.max(1, Math.ceil(total / pageSize))
    const page = Math.min(seite, pageCount)
    const rows = sqlite
      .prepare<Record<string, string | number | null>, ListRow>(
        `SELECT ${listColumns(statusExpression)}
         ${from}
         ORDER BY ${sortDateSql} DESC, d.id DESC
         LIMIT @limit OFFSET @offset`,
      )
      .all({
        ...params,
        limit: pageSize,
        offset: (page - 1) * pageSize,
      })
    return {
      items: listItems(sqlite, rows, today, matchingTasks),
      total,
      page,
      pageSize,
      pageCount,
      refresh: listRefresh(rows),
    }
  })
  return readPage.deferred()
}

function caseSummaries(sqlite: Sqlite, where = '', ...params: number[]) {
  return sqlite
    .prepare<number[], CaseSummary>(
      `SELECT c.id, ${caseTitleSql('c')} AS title, c.status,
         (SELECT count(*) FROM ${activeDocument} d WHERE d.case_id = c.id) AS documentCount
       FROM "case" c
       WHERE ${shownCase('c')}
         ${where ? `AND ${where}` : ''}
       ORDER BY c.status = 'erledigt', c.id DESC`,
    )
    .all(...params)
}

// The same tags can be offered for selection and assigned by ID.
const selectableTagSql = `t.shelf_position IS NULL
  AND ${shownWithActiveLetters({ table: 'document_tag', column: 'tag_id' }, 't.id')}`

export function filterOptions(sqlite: Sqlite): FilterOptions {
  return {
    senders: sqlite
      .prepare<[], { id: number; name: string }>(
        `SELECT s.id, s.name FROM sender s
         WHERE EXISTS (SELECT 1 FROM ${activeDocument} d WHERE d.sender_id = s.id)
         ORDER BY s.name COLLATE NOCASE`,
      )
      .all(),
    tags: sqlite
      .prepare<[], { id: number; name: string }>(
        `SELECT id, name FROM tag t
         WHERE ${selectableTagSql}
         ORDER BY name COLLATE NOCASE, name`,
      )
      .all(),
    years: sqlite
      .prepare<[], string>(
        `SELECT DISTINCT substr(${sortDateSql}, 1, 4) AS year
         FROM ${activeDocument} d ORDER BY year DESC`,
      )
      .pluck()
      .all(),
    cases: caseSummaries(sqlite),
  }
}

type DetailRow = {
  analysisReleasedAt: string | null
  analysisRevision: number
  sentToProvider: 0 | 1
  id: number
  letterDate: string | null
  receivedAt: string
  docType: DocumentDetail['docType']
  senderId: number | null
  senderName: string | null
  summary: string | null
  originalFileName: string
  originalPath: string
  ocrPath: string | null
  source: DocumentDetail['source']
  legacy: 0 | 1
  status: DocumentStatus
  ocrStatus: DocumentDetail['ocrStatus']
  analysisStatus: DocumentDetail['analysisStatus']
  processingError: string | null
  qualityWarning: DocumentDetail['qualityWarning']
  analysisErrorCode: AnalysisErrorCode | null
  pageCount: number | null
  heldPageCount: number | null
  caseId: number | null
  paymentCaseId: number | null
  userFields: string
  paymentDismissedAt: string | null
  crossedOpened: 0 | 1
  uncertainFields: string
  /** 1 if the analysis put the arrival day in for the letter date (#90). */
  letterDateFromArrival: number | null
}

function documentRow(sqlite: Sqlite, id: number, options: StatusOptions) {
  return sqlite
    .prepare<[number], DetailRow>(
      `SELECT d.id, d.letter_date AS letterDate, d.received_at AS receivedAt,
         d.doc_type AS docType, d.sender_id AS senderId, s.name AS senderName,
         d.summary, d.original_file_name AS originalFileName,
         d.original_path AS originalPath, d.ocr_path AS ocrPath, d.source,
         d.legacy, ${statusSql(options)} AS status, d.ocr_status AS ocrStatus,
         d.analysis_status AS analysisStatus,
         d.analysis_released_at AS analysisReleasedAt,
         d.analysis_revision AS analysisRevision,
         -- Sent before #170 recorded it: a finished analysis or a stored
         -- run shows that the content went to a provider. A run that failed
         -- on the PDF itself (file_*) stopped before sending.
         (d.analysis_sent_at IS NOT NULL OR d.analyzed_at IS NOT NULL
           OR EXISTS (SELECT 1 FROM analysis_run r WHERE r.document_id = d.id
             AND coalesce(r.error_code, '') NOT IN ('file_too_large',
               'file_invalid', 'file_missing', 'file_path_rejected',
               'file_protected', 'file_integrity'))
         ) AS sentToProvider,
         d.processing_error AS processingError, ${qualityWarningSql},
         d.analysis_error_code AS analysisErrorCode, d.page_count AS pageCount,
         d.held_page_count AS heldPageCount,
         d.case_id AS caseId, d.user_fields AS userFields,
         d.uncertain_fields AS uncertainFields,
         d.letter_date_from_arrival AS letterDateFromArrival,
         d.payment_dismissed_at AS paymentDismissedAt,
         (SELECT p.case_id FROM ${visiblePayment} p
           WHERE p.document_id = d.id) AS paymentCaseId,
         EXISTS (SELECT 1 FROM ${visiblePayment} p
           WHERE p.document_id = d.id AND ${crossedOpenedSql}) AS crossedOpened
       FROM ${activeDocument} d LEFT JOIN sender s ON s.id = d.sender_id
       WHERE d.id = ?`,
    )
    .get(id)
}

function parseUserFields(value: string): UserEditableField[] {
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed) ? (parsed as UserEditableField[]) : []
  } catch {
    return []
  }
}

/** Archive path of the PDF to show: the searchable copy, else the original PDF. */
export function documentPdfPath(sqlite: Sqlite, id: number) {
  const row = sqlite
    .prepare<
      [number],
      {
        sha256: string
        originalPath: string
        ocrPath: string | null
        ocrStatus: string
      }
    >(
      `SELECT sha256, original_path AS originalPath, ocr_path AS ocrPath,
         ocr_status AS ocrStatus FROM ${activeDocument} d WHERE id = ?`,
    )
    .get(id)
  if (!row) return undefined
  // The searchable copy first; the original if that copy is missing (e.g.
  // after restoring only the originals). Non-PDF originals are never served.
  // Both only from the letter's own folder (see inOwnFolder).
  const candidates: string[] = []
  if (
    row.ocrStatus === 'complete' &&
    row.ocrPath &&
    posix.basename(row.ocrPath) === 'durchsuchbar.pdf' &&
    inOwnFolder(row.ocrPath, row.sha256)
  )
    candidates.push(row.ocrPath)
  if (
    posix.basename(row.originalPath) === 'original.pdf' &&
    inOwnFolder(row.originalPath, row.sha256)
  )
    candidates.push(row.originalPath)
  return candidates
}

/**
 * The page images of an active letter, read from beside its original; none
 * if the stored original is not in the letter's own folder.
 */
export function documentPages(sqlite: Sqlite, id: number) {
  const row = sqlite
    .prepare<
      [number],
      { sha256: string; originalPath: string; pageCount: number | null }
    >(
      `SELECT sha256, original_path AS originalPath, page_count AS pageCount
       FROM ${activeDocument} d WHERE id = ? AND ocr_status = 'complete'`,
    )
    .get(id)
  if (!row || !inOwnFolder(row.originalPath, row.sha256)) return undefined
  return { originalPath: row.originalPath, pageCount: row.pageCount }
}

/**
 * The recognized text of an active letter: null while there is none (not
 * finished or failed), undefined if there is no such letter.
 */
export function documentText(sqlite: Sqlite, id: number) {
  const row = sqlite
    .prepare<[number], { text: string | null; status: string }>(
      `SELECT ocr_text AS text, ocr_status AS status
       FROM ${activeDocument} d WHERE id = ?`,
    )
    .get(id)
  if (!row) return undefined
  return row.status === 'complete' ? row.text : null
}

/**
 * Splits text from pdftotext into pages: each page ends with a form feed.
 * Text without form feeds stays one page; no text gives no pages.
 */
export function textPages(text: string | null) {
  if (text === null || text.trim() === '') return []
  const pages = text.split('\f')
  if (pages.length > 1 && pages.at(-1)?.trim() === '') pages.pop()
  return pages
}

export function getDocument(
  { sqlite, db }: Database,
  id: number,
  options: StatusOptions,
): DocumentDetail | undefined {
  const row = documentRow(sqlite, id, options)
  if (!row) return undefined
  const { paymentCaseId } = row
  const linkedPayments = documentPayments(sqlite, id, row.caseId)
  const ownPayment = linkedPayments.find((payment) => payment.documentId === id)
  const hint =
    paymentCaseId === null || !ownPayment
      ? null
      : db.transaction((tx) =>
          crossedReminderOfCase(tx, paymentCaseId, ownPayment.currency),
        )
  const tags = sqlite
    .prepare<[number], { id: number; name: string; origin: 'ai' | 'user' }>(
      `SELECT t.id, t.name, dt.origin FROM ${activeDocumentTag} dt
       JOIN tag t ON t.id = dt.tag_id
       WHERE dt.document_id = ?
         AND ${keywordLinkSql}
       ORDER BY t.name COLLATE NOCASE, t.name`,
    )
    .all(id)
  const caseSummary =
    row.caseId === null
      ? undefined
      : caseSummaries(sqlite, 'c.id = ?', row.caseId)[0]
  const caseDocuments = caseSummary
    ? sqlite
        .prepare<
          [number],
          Omit<
            NonNullable<DocumentDetail['case']>['documents'][number],
            'letterState'
          >
        >(
          `SELECT d.id, d.letter_date AS letterDate, d.received_at AS receivedAt,
             d.doc_type AS docType, s.name AS senderName, d.summary
           FROM ${activeDocument} d LEFT JOIN sender s ON s.id = d.sender_id
           WHERE d.case_id = ?
           ORDER BY ${sortDateSql} DESC, d.id DESC`,
        )
        .all(row.caseId!)
    : []
  const today = options.today ?? localToday()
  const states = letterStates(
    sqlite,
    [id, ...caseDocuments.map((letter) => letter.id)],
    today,
  )
  const automatic = (options.policy ?? defaultAnalysisPolicy).automatic
  const sentBefore = row.sentToProvider === 1
  return {
    id: row.id,
    letterDate: row.letterDate,
    letterDateState: letterDateState(
      row.letterDate,
      row.receivedAt,
      row.uncertainFields,
      row.letterDateFromArrival,
    ),
    receivedAt: row.receivedAt,
    docType: row.docType,
    sender:
      row.senderId === null
        ? null
        : { id: row.senderId, name: row.senderName ?? '' },
    summary: row.summary,
    originalFileName: row.originalFileName,
    source: row.source,
    legacy: row.legacy === 1,
    status: row.status,
    letterState: states.get(id)?.letterState ?? null,
    ocrStatus: row.ocrStatus,
    analysisStatus: row.analysisStatus,
    analysisCost: documentAnalysisCost(sqlite, id),
    analysisWaitsUntil:
      row.status === 'wartet'
        ? (waitsUntil(
            options.policy ?? defaultAnalysisPolicy,
            row.receivedAt,
            options.now ?? new Date(),
          ) ?? null)
        : null,
    analysisRevision: row.analysisRevision,
    sentToProvider: sentBefore,
    processingError: row.processingError,
    processingErrorCode: processingErrorCode(row.processingError),
    qualityWarning: row.qualityWarning,
    analysisError:
      row.analysisStatus === 'error'
        ? analysisErrorMessage(row.analysisErrorCode, automatic, sentBefore)
        : null,
    // Only for a failed analysis: a letter waiting again keeps its last
    // code, which the sentence never showed. Without a code, the sentence
    // is the general one, as for "unknown".
    analysisErrorDetails:
      row.analysisStatus === 'error'
        ? {
            code: shownAnalysisErrorCode(row.analysisErrorCode),
            automatic,
            sentBefore,
          }
        : null,
    canRetry:
      row.ocrStatus === 'error' ||
      (row.status === 'fehler' &&
        row.analysisStatus === 'error' &&
        row.source !== 'privat' &&
        // Without a searchable copy the analysis stops again before sending;
        // a new text recognition that produced one makes it worth a try.
        !(row.analysisErrorCode === 'file_protected' && row.ocrPath === null) &&
        // Without an API key, nothing would pick the letter up.
        options.analysisConfigured),
    canFileWithoutAnalysis: canFileWithoutAnalysis(row),
    filedWithoutAnalysis: isFiledWithoutAnalysis(row),
    hasPdf:
      (row.ocrStatus === 'complete' && row.ocrPath !== null) ||
      row.originalPath.endsWith('/original.pdf'),
    pageCount: row.ocrStatus === 'complete' ? row.pageCount : null,
    heldPageCount: row.status === 'zu-viele-seiten' ? row.heldPageCount : null,
    userFields: parseUserFields(row.userFields),
    tags,
    folders: documentFolders(sqlite, id),
    removedFolders: removedDocumentFolders(sqlite, id),
    case: caseSummary
      ? {
          ...caseSummary,
          documents: caseDocuments.map((letter) => ({
            ...letter,
            letterState: states.get(letter.id)?.letterState ?? null,
          })),
        }
      : null,
    contracts: documentContracts(sqlite, id),
    onBehalf: onBehalfOf(sqlite, id),
    payments: linkedPayments,
    tasks: taskBoard(sqlite, today)
      .filter((task) => task.documentId === id)
      .sort(byDueDate)
      .map(toTaskItem),
    paymentDismissed: row.paymentDismissedAt !== null,
    crossedHint:
      hint?.reminder.documentId === id
        ? (crossedHintResponses(sqlite, [hint])[0] ?? null)
        : null,
    crossedOpened: row.crossedOpened === 1,
  }
}

/**
 * A debt collector's or lawyer's letter about someone else's claim (#19): the
 * creditor it names, and whether the letter's case holds a letter of that
 * creditor (else the user should assign the case). A letter of a debt
 * collector or lawyer that names no creditor gets the hint, too.
 */
function onBehalfOf(sqlite: Sqlite, id: number): DocumentDetail['onBehalf'] {
  const row = sqlite
    .prepare<
      [number],
      {
        creditorId: number | null
        creditorName: string | null
        senderId: number | null
        senderKind: string | null
        caseFound: number
      }
    >(
      `SELECT d.creditor_id AS creditorId, cr.name AS creditorName,
         d.sender_id AS senderId, s.kind AS senderKind,
         EXISTS (
           SELECT 1 FROM ${activeDocument} other
           WHERE other.case_id = d.case_id AND other.id <> d.id
             AND (other.sender_id = d.creditor_id
               -- another collector's letter for the same creditor
               OR other.creditor_id = d.creditor_id)
         ) OR EXISTS (
           -- A case the user set up for the creditor; a case of the
           -- analysis takes the creditor from this very letter (#19).
           SELECT 1 FROM "case" c
           WHERE c.id = d.case_id AND c.sender_id = d.creditor_id
             AND c.origin = 'user'
         ) AS caseFound
       FROM ${activeDocument} d
       LEFT JOIN sender cr ON cr.id = d.creditor_id
       LEFT JOIN sender s ON s.id = d.sender_id
       WHERE d.id = ?`,
    )
    .get(id)
  if (!row) return null
  // A sender is never its own creditor (e.g. after the user picked the
  // creditor as the letter's actual sender).
  if (row.creditorId !== null && row.creditorId !== row.senderId)
    return {
      creditor: { id: row.creditorId, name: row.creditorName ?? '' },
      creditorCaseFound: row.caseFound === 1,
    }
  if (row.senderKind === 'inkasso_anwalt')
    return { creditor: null, creditorCaseFound: false }
  return null
}

/**
 * The letter's payments in any status, then the open payments of its case
 * from other letters (#86), so the letter leads to what is still to pay.
 */
function documentPayments(sqlite: Sqlite, id: number, caseId: number | null) {
  const rows = sqlite
    .prepare<
      { id: number; caseId: number },
      DocumentDetail['payments'][number]
    >(
      `SELECT p.id, p.document_id AS documentId, p.status,
         p.amount_cents AS amountCents, p.currency, p.recipient,
         p.due_date AS dueDate
       FROM ${visiblePayment} p
       WHERE p.document_id = @id
         OR (p.case_id = @caseId AND p.status = 'offen')
       ORDER BY p.document_id <> @id, p.due_date IS NULL, p.due_date, p.id`,
    )
    .all({ id, caseId: caseId ?? 0 })
  if (rows.length === 0) return []
  // A confirmed remainder or a paid amount counts as on the to-do page.
  const payable = payableAmounts(
    sqlite,
    rows.map((payment) => payment.id),
  )
  return rows.map((payment) => ({
    ...payment,
    amountCents: payable.get(payment.id) ?? payment.amountCents,
  }))
}

function documentContracts(sqlite: Sqlite, id: number) {
  return sqlite
    .prepare<[number], DocumentDetail['contracts'][number]>(
      `SELECT c.id, c.category, c.title, s.name AS providerName,
         c.ended_on AS endedOn
       FROM ${activeContractDocument} cd
       JOIN contract c ON c.id = cd.contract_id
       JOIN sender s ON s.id = c.provider_id
       WHERE cd.document_id = ?
       ORDER BY s.name COLLATE NOCASE, c.id`,
    )
    .all(id)
}

export function markUserFields(
  sqlite: Sqlite,
  id: number,
  fields: UserEditableField[],
  { protectRow }: { protectRow: boolean },
) {
  const row = sqlite
    .prepare<[number], { userFields: string }>(
      // trash-guard: a write helper by ID; merging contracts also marks letters in the trash
      'SELECT user_fields AS userFields FROM document WHERE id = ?',
    )
    .get(id)!
  const merged = [...new Set([...parseUserFields(row.userFields), ...fields])]
  // Only a finished analysis hands the whole letter to the user, and so does
  // a private letter, which is never analysed. Before that, and for a letter
  // filed without analysis (#49) that was never analysed, the analysis still
  // fills in every field not listed here.
  const protect = protectRow
    ? `, origin = CASE WHEN analysis_status = 'complete'
         OR (analysis_status = 'skipped'
           AND (source = 'privat' OR analyzed_at IS NOT NULL))
         THEN 'user' ELSE origin END`
    : ''
  // A value the user typed is no longer an uncertain reading.
  const certain = fields.flatMap((field) => uncertainNames[field] ?? [])
  sqlite
    .prepare(
      `UPDATE document SET user_fields = @fields, updated_at = CURRENT_TIMESTAMP,
         uncertain_fields = (
           SELECT coalesce(json_group_array(value), '[]')
           FROM json_each(document.uncertain_fields)
           WHERE value NOT IN (SELECT value FROM json_each(@certain))
         ) ${protect}
       WHERE id = @id`,
    )
    .run({
      fields: JSON.stringify(merged),
      certain: JSON.stringify(certain),
      id,
    })
}

/** Names the analysis uses in uncertain_fields for the editable fields. */
const uncertainNames: Partial<Record<UserEditableField, string[]>> = {
  letter_date: ['letter_date'],
  doc_type: ['document_type'],
  sender: ['sender_name'],
  case: ['case'],
  invoice_number: ['invoice_number'],
}

/** Recomputes a case after one of its letters changed (date, payment). */
function refreshCases(database: Database, caseIds: (number | null)[]) {
  database.db.transaction((tx) => {
    for (const caseId of new Set(caseIds)) {
      if (caseId === null) continue
      refreshCase(tx, caseId)
      removeEmptyCase(tx, caseId)
    }
  })
}

/**
 * Moves a letter into "Altbestand" or out of it (#15), e.g. after the wrong
 * scan profile was used. Its payment then follows the case rules again: what
 * the user settled stays as it is, and an earlier "open by hand" no longer
 * applies. Neither the source ("privat") nor the analysis changes.
 */
export function setLegacy(database: Database, id: number, legacy: boolean) {
  return database.db.transaction((tx) => {
    const document = tx
      .select({ legacy: activeDocuments.legacy })
      .from(activeDocuments)
      .where(eq(activeDocuments.id, id))
      .get()
    if (!document) return false
    if (document.legacy === legacy) return true
    tx.update(documents).set({ legacy }).where(eq(documents.id, id)).run()
    const caseIds = tx
      .select({ caseId: payments.caseId })
      // trash-guard: the payments of this letter, which is not in the trash
      .from(payments)
      .where(eq(payments.documentId, id))
      .all()
      .map(({ caseId }) => caseId)
    tx.update(payments)
      .set({ legacyOpenedAt: null })
      .where(eq(payments.documentId, id))
      .run()
    // Also an opened crossed reminder (#122): the case rules decide anew.
    clearCrossedOpenings(tx, eq(payments.documentId, id))
    for (const caseId of new Set(caseIds)) refreshCase(tx, caseId)
    return true
  })
}

function caseOf(sqlite: Sqlite, id: number) {
  return sqlite
    .prepare<[number], number | null>(
      `SELECT case_id FROM ${activeDocument} d WHERE id = ?`,
    )
    .pluck()
    .get(id)
}

function exists(sqlite: Sqlite, id: number) {
  return (
    sqlite
      .prepare(`SELECT 1 FROM ${activeDocument} d WHERE id = ?`)
      .pluck()
      .get(id) === 1
  )
}

export function findOrCreateSender(sqlite: Sqlite, name: string) {
  const normalized = normalizeSenderName(name)
  // Also the spellings of merged or renamed senders (#19).
  const existing = sqlite
    .prepare<[string, string], number>(
      `SELECT id FROM sender WHERE normalized_name = ?
       UNION ALL
       SELECT sender_id FROM sender_alias WHERE normalized_name = ?`,
    )
    .pluck()
    .get(normalized, normalized)
  if (existing !== undefined) return existing
  return Number(
    sqlite
      .prepare(
        `INSERT INTO sender (name, normalized_name, origin) VALUES (?, ?, 'user')`,
      )
      .run(name, normalized).lastInsertRowid,
  )
}

/**
 * Applies a correction by hand. The document becomes user-owned, so a
 * re-analysis keeps these values (see db/schema.ts).
 */
export function updateDocument(
  database: Database,
  id: number,
  update: DocumentUpdate,
): 'ok' | 'not-found' | 'invalid-sender' | 'sender-not-found' {
  // A name of only a legal form or punctuation ("GmbH") names no sender.
  if (update.senderName && !normalizeSenderName(update.senderName))
    return 'invalid-sender'
  try {
    return applyDocumentUpdate(database, id, update)
  } catch (error) {
    // Rolled back as a whole: nothing of the correction is kept.
    if (error instanceof SenderNotFound) return 'sender-not-found'
    throw error
  }
}

class SenderNotFound extends Error {}

function applyDocumentUpdate(
  database: Database,
  id: number,
  update: DocumentUpdate,
) {
  const { sqlite } = database
  return sqlite.transaction(() => {
    if (!exists(sqlite, id)) return 'not-found'
    const fields: UserEditableField[] = []
    const set = (column: string, value: string | number | null) =>
      sqlite
        .prepare(`UPDATE document SET ${column} = ? WHERE id = ?`)
        .run(value, id)
    if (update.letterDate !== undefined) {
      set('letter_date', update.letterDate)
      // A date typed by hand is the user's, not the arrival day (#90).
      set('letter_date_from_arrival', 0)
      fields.push('letter_date')
    }
    if (update.docType !== undefined) {
      set('doc_type', update.docType)
      fields.push('doc_type')
    }
    if (update.summary !== undefined) {
      set('summary', update.summary)
      fields.push('summary')
    }
    if (update.senderName !== undefined) {
      set(
        'sender_id',
        update.senderName === null
          ? null
          : findOrCreateSender(sqlite, update.senderName),
      )
      fields.push('sender')
    }
    if (update.senderId !== undefined) {
      if (
        sqlite
          .prepare('SELECT 1 FROM sender WHERE id = ?')
          .pluck()
          .get(update.senderId) !== 1
      )
        throw new SenderNotFound()
      set('sender_id', update.senderId)
      fields.push('sender')
    }
    // The creditor chosen as the letter's own sender is no creditor of it.
    sqlite
      .prepare(
        'UPDATE document SET creditor_id = NULL WHERE id = ? AND creditor_id = sender_id',
      )
      .run(id)
    markUserFields(sqlite, id, fields, { protectRow: true })
    // The letter date orders the payments of its case; the type tells a
    // reminder from a claim; the sender (and creditor) is the case's own
    // sender, which later letters are matched against.
    if (
      update.letterDate !== undefined ||
      update.docType !== undefined ||
      update.senderName !== undefined ||
      update.senderId !== undefined
    )
      refreshCases(database, [caseOf(sqlite, id) ?? null])
    // Sender and type decide which filing rules match (#113).
    refile(sqlite, new Date())
    return 'ok' as const
  })()
}

export function addTag(
  sqlite: Sqlite,
  id: number,
  assignment: TagAssignment,
): 'ok' | 'not-found' | 'tag-unavailable' {
  return sqlite
    .transaction(() => {
      if (!exists(sqlite, id)) return 'not-found'
      let tagId: number
      if ('tagId' in assignment) tagId = assignment.tagId
      else {
        const name = 'name' in assignment ? assignment.name : assignment.newName
        tagId =
          tagIdsByName(sqlite, name)[0] ??
          Number(
            sqlite
              .prepare(`INSERT INTO tag (name, origin) VALUES (?, 'user')`)
              .run(name).lastInsertRowid,
          )
      }
      // Only the original name request may hand-file a folder (#113).
      // Both the chosen tag and a name just taken must still be selectable.
      if (
        !('name' in assignment) &&
        !sqlite
          .prepare(`SELECT 1 FROM tag t WHERE t.id = ? AND ${selectableTagSql}`)
          .get(tagId)
      )
        return 'tag-unavailable'
      // Even an ordinary tag can lift a removal from a dissolved folder.
      markHandFiling(sqlite, id, tagId)
      markUserFields(sqlite, id, ['tags'], { protectRow: false })
      if ('name' in assignment && isFolder(sqlite, tagId))
        refile(sqlite, new Date())
      return 'ok'
    })
    .immediate()
}

export function removeTag(
  sqlite: Sqlite,
  id: number,
  tagId: number,
  ifKind?: 'tag',
): boolean | 'tag-unavailable' {
  return sqlite
    .transaction(() => {
      const link = sqlite
        .prepare<[number, number], { keyword: number; onShelf: number }>(
          `SELECT ${keywordLinkSql} AS keyword, t.shelf_position IS NOT NULL AS onShelf
           FROM ${activeDocumentTag} dt JOIN tag t ON t.id = dt.tag_id
           WHERE dt.document_id = ? AND dt.tag_id = ?`,
        )
        .get(id, tagId)
      // A second click on a tag already gone must not freeze the letter's tags.
      if (!link) return false
      if (!link.keyword && ifKind === 'tag') return 'tag-unavailable'
      markHandRemoval(sqlite, id, tagId, link.keyword ? 'keyword' : 'folder')
      markUserFields(sqlite, id, ['tags'], { protectRow: false })
      // Removing an old keyword on a private letter can free a folder for a rule.
      if (link.onShelf) refile(sqlite, new Date())
      return true
    })
    .immediate()
}

export function assignCase(
  database: Database,
  id: number,
  assignment: CaseAssignment,
): 'ok' | 'not-found' | 'case-not-found' {
  const { sqlite } = database
  const assign = sqlite.transaction(() => {
    const document = sqlite
      .prepare<[number], { senderId: number | null; caseId: number | null }>(
        `SELECT sender_id AS senderId, case_id AS caseId FROM ${activeDocument} d WHERE id = ?`,
      )
      .get(id)
    if (!document) return 'not-found'
    let caseId: number | null
    if ('title' in assignment) {
      const { title, requestId } = assignment
      const existing = requestId
        ? sqlite
            .prepare<[string], number>(
              'SELECT id FROM "case" WHERE create_request_id = ?',
            )
            .pluck()
            .get(requestId)
        : undefined
      caseId =
        existing ??
        Number(
          sqlite
            .prepare(
              `INSERT INTO "case" (title, sender_id, origin, create_request_id)
               VALUES (?, ?, 'user', ?)`,
            )
            .run(title, document.senderId, requestId ?? null).lastInsertRowid,
        )
    } else {
      caseId = assignment.caseId
      if (
        caseId !== null &&
        sqlite
          .prepare('SELECT 1 FROM "case" WHERE id = ?')
          .pluck()
          .get(caseId) !== 1
      )
        return 'case-not-found'
    }
    sqlite
      .prepare('UPDATE document SET case_id = ? WHERE id = ?')
      .run(caseId, id)
    // The letter's payment moves with it. Without a case it stays in the old
    // one: a payment always belongs to a case.
    const previousCases =
      caseId === null
        ? []
        : sqlite
            .prepare<[number], number>(
              // trash-guard: the payments of this letter, not in the trash
              'SELECT DISTINCT case_id FROM payment WHERE document_id = ?',
            )
            .pluck()
            .all(id)
    if (caseId !== null)
      sqlite
        .prepare('UPDATE payment SET case_id = ? WHERE document_id = ?')
        .run(caseId, id)
    markUserFields(sqlite, id, ['case'], { protectRow: true })
    refreshCases(database, [document.caseId, caseId, ...previousCases])
    // Letters of one case share their folders (#113).
    refile(sqlite, new Date())
    return 'ok'
  })
  return assign.immediate()
}

/**
 * Starts a failed letter again: failed text recognition is queued for OCR,
 * a failed analysis for analysis. Letters from "privat" are never analyzed.
 * Either way the letter may reach a provider afterwards, so the click counts
 * only while the letter's analysis revision is the one the page showed
 * (#293), checked in the same transaction.
 */
export function retryDocument(
  database: Database,
  id: number,
  revision: number,
  options: StatusOptions,
): ReturnType<typeof reprocessDocument> | 'not-failed' | 'changed' {
  return database.db.transaction(
    () => {
      const row = documentRow(database.sqlite, id, options)
      if (!row) return 'not-found'
      if (row.status === 'zu-viele-seiten') return 'held'
      // A request still out for this letter: nothing restarts until it is
      // back, also not the text recognition (#297). A page showing an older
      // state of the letter hears that first (#293).
      if (options.isSending?.(id))
        return row.analysisRevision !== revision ? 'changed' : 'running'
      const failedText = row.ocrStatus === 'error'
      const failedAnalysis =
        row.analysisStatus === 'error' &&
        row.source !== 'privat' &&
        options.analysisConfigured
      if (!failedText && !failedAnalysis) return 'not-failed'
      // Both writes check the revision themselves and raise it.
      if (failedText)
        return reprocessDocument(database.db, id, options.now, revision)
      const queued = database.sqlite
        .prepare(
          // Same reset as requestReanalysis: a fresh start with no backoff left.
          // A click: the letter goes out without waiting (#170).
          `UPDATE document SET analysis_status = 'pending', analysis_attempts = 0,
             analysis_error_code = NULL, analysis_next_attempt_at = NULL,
             processing_error = NULL, analysis_released_at = ?,
             analysis_revision = analysis_revision + 1
           WHERE id = ? AND analysis_status = 'error' AND source <> 'privat'
             AND deleted_at IS NULL AND analysis_revision = ?`,
        )
        .run((options.now ?? new Date()).toISOString(), id, revision)
      return queued.changes > 0 ? 'queued' : 'changed'
    },
    { behavior: 'immediate' },
  )
}

/**
 * Releases a held letter and records the click in the same transaction.
 * The text recognition may hand it on to the analysis without another
 * click, so only while its analysis revision is the one the page showed
 * (#293).
 */
export function releaseForProcessing(
  sqlite: Sqlite,
  id: number,
  accountId: number,
  revision: number,
  now: Date,
): 'released' | 'not-held' | 'not-found' | 'changed' {
  return sqlite
    .transaction(() => {
      const released = sqlite
        .prepare<[string, number, number], { held_page_count: number }>(
          `UPDATE document AS d SET page_limit_released_at = ?,
           analysis_revision = analysis_revision + 1
         WHERE d.id = ? AND d.deleted_at IS NULL AND ${pageLimitHeldSql}
           AND d.analysis_revision = ?
         RETURNING held_page_count`,
        )
        .get(now.toISOString(), id, revision)
      if (!released) {
        const active = sqlite
          .prepare<[number], { held: 0 | 1 }>(
            `SELECT ${pageLimitHeldSql} AS held FROM ${activeDocument} d
           WHERE d.id = ?`,
          )
          .get(id)
        if (!active) return 'not-found'
        return active.held === 1 ? 'changed' : 'not-held'
      }
      addHistoryEntry(sqlite, {
        documentId: id,
        kind: 'verarbeitung',
        text: `Trotz ${released.held_page_count} Seiten zur Verarbeitung freigegeben.`,
        event: {
          event: 'page-limit-released',
          params: { pages: released.held_page_count },
        },
        accountId,
        now,
      })
      return 'released'
    })
    .immediate()
}

/**
 * Sends a letter to the analysis once more (#31). Only letters from the scan
 * folder with recognised text qualify, and only while a usable key is set.
 * What the user changed by hand stays: the analysis keeps it (see
 * analysis/apply-result.ts). A letter that is already waiting or being
 * analysed is not queued again, so a double click costs nothing extra.
 */
export function reanalyzeDocument(
  database: Database,
  id: number,
  revision: number,
  options: StatusOptions,
):
  | 'queued'
  | 'changed'
  | 'already-queued'
  | 'running'
  | 'not-found'
  | 'private'
  | 'no-key'
  | 'ocr-failed'
  | 'not-ready'
  | 'filed' {
  const state = () =>
    database.sqlite
      .prepare<
        [number],
        {
          source: string
          ocrStatus: string
          analysisStatus: string
          analysisRevision: number
        }
      >(
        `SELECT source, ocr_status AS ocrStatus,
           analysis_status AS analysisStatus,
           analysis_revision AS analysisRevision
         FROM ${activeDocument} d WHERE id = ?`,
      )
      .get(id)
  const before = state()
  if (!before) return 'not-found'
  // Anything but the scan folder stays on the server, whatever its state.
  if (before.source !== 'scan') return 'private'
  // Only a letter filed without analysis (#49) is skipped in the scan folder;
  // a new key does not take that back.
  if (before.analysisStatus === 'skipped') return 'filed'
  // Its request is still out, whatever the letter shows or the key is now
  // (#297). A page showing an older state of the letter hears that first
  // (#293).
  if (options.isSending?.(id))
    return before.analysisRevision !== revision ? 'changed' : 'running'
  if (!options.analysisConfigured) return 'no-key'
  // A second try covers an analysis that finished just between the two.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = reanalyzeByClick(database.db, id, {
      at: options.now ?? new Date(),
      revision,
    })
    if (result === 'queued') return 'queued'
    // It waited already and is released as it is (#170).
    if (result === 'released') return 'already-queued'
    // The page showed another state of its analysis (#293).
    if (result === 'changed') return 'changed'
    const after = state()
    if (!after) return 'not-found'
    if (after.ocrStatus === 'error') return 'ocr-failed'
    if (after.ocrStatus !== 'complete') return 'not-ready'
    if (after.analysisStatus === 'pending') return 'already-queued'
    if (after.analysisStatus === 'running') return 'running'
    // Filed without analysis in the meantime.
    if (after.analysisStatus === 'skipped') return 'filed'
  }
  return 'running'
}
