// Trash (#81). "Löschen" moves letters into the trash: they disappear from
// everything (see documents/active.ts) but keep every row, so restoring them
// brings tags, case, payments and the user's corrections back unchanged.
// Deleting for good removes the files and every row only this letter had.
//
// Deleting for good runs in three steps, so that stopping at any point (crash,
// power loss, full disk) never leaves half a letter or orphaned files:
//   1. One transaction marks the letters (purge_started_at). The row stays as
//      a lock: a new scan of the same file waits (see ingestion/scanner.ts),
//      restoring is refused, and nothing reads the letter any more.
//   2. The files are removed (trash/files.ts); repeating this is harmless.
//   3. One transaction removes the rows.
// A purge that stopped after step 1 is finished by sweepTrash, which runs at
// start and every hour and also deletes letters older than the retention.
//
// Nothing here ever sends anything to an AI provider or starts an analysis.
// The log gets letter numbers and codes only.
import {
  trashRetentionDays,
  type TrashItem,
  type TrashList,
  type TrashPreview,
} from '@postfuchs/shared'
import { and, eq, inArray } from 'drizzle-orm'
import { posix } from 'node:path'
import type { FastifyBaseLogger } from 'fastify'
import type { openDatabase } from '../database.js'
import { documents } from '../db/schema.js'
import { interruptedAnalysis } from '../analysis/dispatch.js'
import { refreshCase, removeEmptyCase } from '../analysis/cases.js'
import { accountLabelSql } from '../auth/accounts.js'
import { effectiveLetterDateSql, localDaySql } from '../calendar.js'
import { ibanTrust } from '../senders/ibans.js'
import { transferSenderSql } from '../payments/transfer-refs.js'
import { removeLargePages } from '../documents/large-pages.js'
import { withLetterLock } from '../ingestion/letter-lock.js'
import { compactNoteIndex, deleteLetterHistory } from '../notes/queries.js'
import { deleteLetterTasks } from '../tasks/queries.js'
import { forgetLetter } from '../questions/history.js'
import { refile } from '../folders/filing.js'
import { letterFolder, removeLetterFiles } from './files.js'

type Database = ReturnType<typeof openDatabase>
type Sqlite = Database['sqlite']
type Transaction = Parameters<Parameters<Database['db']['transaction']>[0]>[0]

const day = 24 * 60 * 60 * 1000

/** Placeholders for a list of numbers in SQL. */
function list(ids: readonly number[]) {
  return ids.map(() => '?').join(',')
}

/** Cases the letters or their payments belong to. */
function affectedCases(sqlite: Sqlite, ids: readonly number[]) {
  return sqlite
    .prepare<number[], number>(
      `SELECT case_id FROM document WHERE id IN (${list(ids)}) AND case_id IS NOT NULL
       UNION SELECT case_id FROM payment WHERE document_id IN (${list(ids)})`,
    )
    .pluck()
    .all(...ids, ...ids)
}

/**
 * What moving these letters into the trash affects, for the question before.
 * Letters already gone or in the trash are not counted.
 */
export function previewTrash(
  sqlite: Sqlite,
  ids: readonly number[],
): TrashPreview {
  const row = sqlite
    .prepare<number[], { count: number; open: number; paid: number }>(
      `SELECT
         (SELECT count(*) FROM document WHERE id IN (${list(ids)}) AND deleted_at IS NULL) AS count,
         (SELECT count(*) FROM payment p JOIN document d ON d.id = p.document_id
           WHERE d.id IN (${list(ids)}) AND d.deleted_at IS NULL AND p.status = 'offen') AS open,
         (SELECT count(*) FROM payment p JOIN document d ON d.id = p.document_id
           WHERE d.id IN (${list(ids)}) AND d.deleted_at IS NULL AND p.status = 'bezahlt') AS paid`,
    )
    .get(...ids, ...ids, ...ids)!
  return { count: row.count, openPayments: row.open, paidPayments: row.paid }
}

/**
 * Moves letters into the trash, all of them or none (one is gone or already
 * in the trash). The payments keep a copy of the letter's details, so a paid
 * one stays understandable in the history without its letter. Returns the
 * letters whose analysis was running, so the caller can stop the request.
 */
export function moveToTrash(
  database: Database,
  ids: readonly number[],
  accountId: number,
  now: Date,
): { count: number; analysing: number[] } | 'conflict' {
  const { sqlite } = database
  return database.db.transaction((tx) => {
    const active = sqlite
      .prepare<number[], { id: number; analysisStatus: string }>(
        `SELECT id, analysis_status AS analysisStatus FROM document
         WHERE id IN (${list(ids)}) AND deleted_at IS NULL`,
      )
      .all(...ids)
    if (active.length !== ids.length) return 'conflict'
    const at = now.toISOString()
    sqlite
      .prepare(
        // A click to analyse does not outlast the trash (#170): restored, a
        // letter follows the settings again. A click still on its way is
        // refused by the new analysis revision (#293).
        `UPDATE document SET deleted_at = ?, deleted_by_account_id = ?,
           rescanned_at = NULL, analysis_released_at = NULL,
           analysis_revision = analysis_revision + 1
         WHERE id IN (${list(ids)})`,
      )
      .run(at, accountId, ...ids)
    // A running analysis is stopped and its answer never applied. A
    // restored letter needs a new click if it may have reached the provider.
    const analysing = active
      .filter(({ analysisStatus }) => analysisStatus === 'running')
      .map(({ id }) => id)
    if (analysing.length > 0)
      tx.update(documents)
        .set(interruptedAnalysis())
        .where(
          and(
            inArray(documents.id, analysing),
            eq(documents.analysisStatus, 'running'),
            eq(documents.source, 'scan'),
          ),
        )
        .run()
    sqlite
      .prepare(
        `UPDATE payment SET
           letter_deleted_at = @at,
           deleted_letter_date = (SELECT ${effectiveLetterDateSql()}
             FROM document d WHERE d.id = payment.document_id),
           deleted_letter_occasion = (SELECT coalesce(d.summary, d.subject, c.title)
             FROM document d LEFT JOIN "case" c ON c.id = payment.case_id
             WHERE d.id = payment.document_id),
           deleted_letter_invoice_number = (SELECT d.invoice_number
             FROM document d WHERE d.id = payment.document_id),
           deleted_letter_doc_type = (SELECT d.doc_type
             FROM document d WHERE d.id = payment.document_id),
           deleted_letter_sender_id = (SELECT coalesce(d.sender_id, c.sender_id)
             FROM document d LEFT JOIN "case" c ON c.id = payment.case_id
             WHERE d.id = payment.document_id),
           deleted_letter_creditor_id = (SELECT d.creditor_id
             FROM document d WHERE d.id = payment.document_id)
         WHERE document_id IN (SELECT value FROM json_each(@ids))`,
      )
      .run({ at, ids: JSON.stringify(ids) })
    refreshCases(tx, affectedCases(sqlite, ids))
    // The other letters of their cases no longer follow their folders (#113).
    refile(sqlite, new Date())
    return { count: ids.length, analysing }
  })
}

/**
 * Restores letters from the trash, all of them or none (one is not in the
 * trash, or is already being deleted for good). Nothing else changes: tags,
 * case, payments and corrections are as they were.
 */
export function restoreFromTrash(
  database: Database,
  ids: readonly number[],
): { count: number } | 'conflict' {
  const { sqlite } = database
  return database.db.transaction((tx) => {
    const trashed = sqlite
      .prepare<number[], number>(
        `SELECT count(*) FROM document WHERE id IN (${list(ids)})
           AND deleted_at IS NOT NULL AND purge_started_at IS NULL`,
      )
      .pluck()
      .get(...ids)!
    if (trashed !== ids.length) return 'conflict'
    sqlite
      .prepare(
        // A new analysis revision (#293): a click from before the trash
        // stays refused, also from a page that never saw the trash.
        `UPDATE document SET deleted_at = NULL, deleted_by_account_id = NULL,
           rescanned_at = NULL, analysis_revision = analysis_revision + 1
         WHERE id IN (${list(ids)})`,
      )
      .run(...ids)
    sqlite
      .prepare(
        `UPDATE payment SET letter_deleted_at = NULL, deleted_letter_date = NULL,
           deleted_letter_occasion = NULL, deleted_letter_invoice_number = NULL,
           deleted_letter_doc_type = NULL,
           deleted_letter_sender_id = NULL, deleted_letter_creditor_id = NULL
         WHERE document_id IN (${list(ids)})`,
      )
      .run(...ids)
    refreshCases(tx, affectedCases(sqlite, ids))
    refile(sqlite, new Date())
    return { count: ids.length }
  })
}

function refreshCases(tx: Transaction, caseIds: readonly number[]) {
  for (const caseId of new Set(caseIds)) refreshCase(tx, caseId)
}

function storedToIso(value: string) {
  // Stored as an ISO time stamp; older forms ("YYYY-MM-DD HH:MM:SS") are UTC.
  return value.includes('T') ? value : `${value.replace(' ', 'T')}Z`
}

/** The letters in the trash, the most recently deleted first. */
export function listTrash(sqlite: Sqlite, now: Date): TrashList {
  const rows = sqlite
    .prepare<[], Omit<TrashItem, 'legacy' | 'purgeAt'> & { legacy: 0 | 1 }>(
      `SELECT d.id, d.letter_date AS letterDate, d.received_at AS receivedAt,
         s.name AS senderName, d.summary, d.original_file_name AS originalFileName,
         d.source, d.legacy, d.deleted_at AS deletedAt,
         ${accountLabelSql('a')} AS deletedBy, d.rescanned_at AS rescannedAt,
         d.purge_started_at AS purgeStartedAt,
         (SELECT count(*) FROM payment p WHERE p.document_id = d.id
           AND p.status = 'offen') AS openPayments,
         (SELECT count(*) FROM payment p WHERE p.document_id = d.id
           AND p.status = 'bezahlt') AS paidPayments
       FROM document d
       LEFT JOIN sender s ON s.id = d.sender_id
       LEFT JOIN user_account a ON a.id = d.deleted_by_account_id
       WHERE d.deleted_at IS NOT NULL
       ORDER BY d.deleted_at DESC, d.id DESC`,
    )
    .all()
  return {
    retentionDays: trashRetentionDays,
    listedAt: now.toISOString(),
    items: rows.map((row) => {
      const deletedAt = storedToIso(row.deletedAt)
      const rescannedAt = row.rescannedAt && storedToIso(row.rescannedAt)
      // Scanned again: the retention starts anew (see sweepTrash).
      const from = Math.max(
        Date.parse(deletedAt),
        rescannedAt ? Date.parse(rescannedAt) : 0,
      )
      return {
        ...row,
        legacy: row.legacy === 1,
        deletedAt,
        rescannedAt,
        purgeAt: new Date(from + trashRetentionDays * day).toISOString(),
      }
    }),
  }
}

/** Letters in the trash whose file was scanned again, for the hint. */
export function rescannedInTrash(db: Database['db']) {
  return (
    db.$client
      .prepare<[], number>(
        `SELECT count(*) FROM document WHERE deleted_at IS NOT NULL
           AND purge_started_at IS NULL AND rescanned_at IS NOT NULL`,
      )
      .pluck()
      .get() ?? 0
  )
}

export type PurgeResult =
  { count: number } | 'conflict' | 'busy' | 'rescanned' | { failed: number }

/**
 * Step 1: marks letters in the trash for deletion for good, all of them or
 * none. Letters whose text recognition or analysis is running right now are
 * refused ("busy"); they are retried by hand or by the sweep.
 */
export function markForPurge(
  sqlite: Sqlite,
  ids: readonly number[],
  now: Date,
  /** For the sweep: only letters still due at this point (see sweepTrash). */
  dueBefore?: string,
  /** By hand: when the user last saw the trash (see trashPurgeSchema). */
  seenAt?: string,
): 'ok' | 'conflict' | 'busy' | 'rescanned' {
  return sqlite
    .transaction(() => {
      const rows = sqlite
        .prepare<
          (number | string)[],
          {
            purging: string | null
            busy: 0 | 1
            rescanned: string | null
            deleted: string
          }
        >(
          `SELECT purge_started_at AS purging, rescanned_at AS rescanned,
           deleted_at AS deleted,
           (ocr_status = 'running' OR analysis_status = 'running') AS busy
         FROM document WHERE id IN (${list(ids)}) AND deleted_at IS NOT NULL
           ${
             dueBefore === undefined
               ? ''
               : `AND (purge_started_at IS NOT NULL OR (deleted_at <= ?
                   AND (rescanned_at IS NULL OR rescanned_at <= ?)))`
           }`,
        )
        .all(...ids, ...(dueBefore === undefined ? [] : [dueBefore, dueBefore]))
      if (rows.length !== ids.length) return 'conflict' as const
      if (rows.some(({ busy }) => busy === 1)) return 'busy' as const
      // Scanned again after the user last saw the trash: the user decides
      // again. Checked in the same step that marks; a scan registered later
      // finds the mark and waits (ingestion/scanner.ts).
      if (
        seenAt !== undefined &&
        rows.some(
          ({ purging, rescanned }) =>
            purging === null &&
            // Scanned again after the user saw the trash. As points in
            // time: "…:00Z" and
            // "…:00.400Z" compare wrongly as text.
            rescanned !== null &&
            Date.parse(rescanned) > Date.parse(seenAt),
        )
      )
        return 'rescanned' as const
      // (Restored and) moved into the trash again after the user saw it.
      if (
        seenAt !== undefined &&
        rows.some(
          ({ purging, deleted }) =>
            purging === null && Date.parse(deleted) > Date.parse(seenAt),
        )
      )
        return 'conflict' as const
      sqlite
        .prepare(
          `UPDATE document SET purge_started_at = coalesce(purge_started_at, ?)
         WHERE id IN (${list(ids)})`,
        )
        .run(now.toISOString(), ...ids)
      return 'ok' as const
    })
    .immediate()
}

/**
 * Deletes letters in the trash for good: files first, then rows. Letters a
 * step fails for stay marked and are finished by the next sweep.
 */
export async function purgeLetters(
  database: Database,
  archiveDir: string,
  ids: readonly number[],
  now: Date,
  logger: FastifyBaseLogger,
  seenAt?: string,
): Promise<PurgeResult> {
  const marked = markForPurge(database.sqlite, ids, now, undefined, seenAt)
  if (marked !== 'ok') return marked
  let failed = 0
  let purged = 0
  for (const id of ids) {
    const result = await finishPurge(database, archiveDir, id, now, logger)
    if (result === 'failed') failed += 1
    if (result === 'purged') purged += 1
  }
  if (purged > 0) compactionPending = true
  return failed > 0 ? { failed } : { count: purged }
}

/** Steps 2 and 3 for one marked letter; "failed" if it must be retried. */
async function finishPurge(
  database: Database,
  archiveDir: string,
  id: number,
  now: Date,
  logger: FastifyBaseLogger,
): Promise<'purged' | 'failed'> {
  const { sqlite } = database
  const letter = sqlite
    .prepare<[number], { sha256: string; originalPath: string }>(
      `SELECT sha256, original_path AS originalPath FROM document
       WHERE id = ? AND purge_started_at IS NOT NULL`,
    )
    .get(id)
  if (!letter) return 'purged'
  try {
    // A new scan of the same file waits until this letter is gone.
    await withLetterLock(letter.sha256, async () => {
      // The cache of larger page images (#146) holds letter content too.
      // Like the other files: if it fails, the letter stays marked and the
      // next run tries again.
      if (!(await removeLargePages(archiveDir, letter.sha256)))
        throw Object.assign(new Error(), { code: 'LARGE_PAGE_CLEANUP' })
      const folder = letterFolder(letter.sha256, letter.originalPath)
      if (folder === undefined) {
        // Not a path PostFuchs writes: nothing is deleted on the disk.
        logger.warn({ documentId: id, code: 'TRASH_PATH_UNEXPECTED' })
      } else if (!sharedFolder(sqlite, id, folder)) {
        const { left } = await removeLetterFiles(archiveDir, folder)
        if (left > 0)
          logger.warn({ documentId: id, code: 'TRASH_FILES_LEFT', count: left })
      }
      database.db.transaction((tx) => deleteLetterRows(tx, sqlite, id, now))
    })
  } catch (error) {
    logger.warn({
      documentId: id,
      code: 'TRASH_PURGE_FAILED',
      error: (error as { code?: unknown }).code,
    })
    return 'failed'
  }
  logger.info({ documentId: id, state: 'purged' })
  return 'purged'
}

/**
 * Whether another entry still refers to files in this folder. Stored paths
 * are compared as the archive reads them (normalized), so "2026/./11/..."
 * counts as well.
 */
function sharedFolder(sqlite: Sqlite, id: number, folder: string) {
  const inside = (stored: string | null) =>
    stored !== null && posix.normalize(stored).startsWith(`${folder}/`)
  return sqlite
    .prepare<
      [number, string, string],
      { originalPath: string; ocrPath: string | null }
    >(
      // Every path into the folder contains its SHA-256 (the folder's name);
      // only those rows are compared in full.
      `SELECT original_path AS originalPath, ocr_path AS ocrPath
       FROM document WHERE id <> ?
         AND (instr(original_path, ?) > 0 OR instr(ocr_path, ?) > 0)`,
    )
    .all(id, posix.basename(folder), posix.basename(folder))
    .some(
      ({ originalPath, ocrPath }) => inside(originalPath) || inside(ocrPath),
    )
}

/**
 * Step 3: removes the letter's rows and what only it had. A paid payment
 * stays without its letter (its details were copied when it went to the
 * trash); every other payment goes. Empty cases the analysis made, contracts
 * the analysis made for this letter alone, and senders and tags only the
 * analysis created and nothing else uses any more go too.
 */
function deleteLetterRows(
  tx: Transaction,
  sqlite: Sqlite,
  id: number,
  now: Date,
) {
  const row = sqlite
    .prepare<
      [number],
      {
        senderId: number | null
        creditorId: number | null
        caseId: number | null
        subject: string | null
      }
    >(
      `SELECT sender_id AS senderId, creditor_id AS creditorId,
         case_id AS caseId, subject FROM document
       WHERE id = ? AND purge_started_at IS NOT NULL`,
    )
    .get(id)
  if (!row) return
  // What the sender's first letter vouches for, before this letter goes
  // (see senders/ibans.ts); kept on the sender below.
  const trustBefore =
    row.senderId === null ? undefined : ibanTrust(sqlite, row.senderId)
  const anchor =
    row.senderId === null
      ? undefined
      : (trustBefore!.oldest.get(row.senderId) ?? null)
  // Deleting the first letter itself always fixes what it vouched for, even
  // nothing (e.g. its account was read uncertainly): a later letter must
  // never become the first one (#156).
  const wasFirst =
    row.senderId !== null && trustBefore!.firstLetters.get(row.senderId) === id
  const caseIds = affectedCases(sqlite, [id])
  // The senders of these cases go too if nothing uses them any more.
  const caseSenders = caseIds.length
    ? sqlite
        .prepare<number[], number>(
          `SELECT sender_id FROM "case" WHERE id IN (${list(caseIds)})
             AND sender_id IS NOT NULL`,
        )
        .pluck()
        .all(...caseIds)
    : []
  const tagIds = sqlite
    .prepare<[number], number>(
      'SELECT tag_id FROM document_tag WHERE document_id = ?',
    )
    .pluck()
    .all(id)
  const contracts = sqlite
    .prepare<[number], { id: number; providerId: number }>(
      `SELECT c.id, c.provider_id AS providerId FROM contract_document cd
       JOIN contract c ON c.id = cd.contract_id WHERE cd.document_id = ?`,
    )
    .all(id)

  sqlite
    .prepare(
      `UPDATE payment SET document_id = NULL, letter_deleted_at = ?
       WHERE document_id = ? AND status = 'bezahlt'`,
    )
    .run(now.toISOString(), id)
  sqlite.prepare('DELETE FROM payment WHERE document_id = ?').run(id)
  sqlite.prepare('DELETE FROM document_tag WHERE document_id = ?').run(id)
  sqlite.prepare('DELETE FROM contract_document WHERE document_id = ?').run(id)
  // The money for its analyses was spent: the cost estimate keeps the usage
  // figures, without any link to the letter (#38).
  sqlite
    .prepare(
      `INSERT INTO deleted_analysis_run (month, provider, model,
         input_tokens, output_tokens, cache_creation_input_tokens,
         cache_read_input_tokens, usage_partial)
       SELECT substr(${localDaySql}(started_at), 1, 7), provider, model,
         input_tokens, output_tokens, cache_creation_input_tokens,
         cache_read_input_tokens, usage_partial
       FROM analysis_run WHERE document_id = ?`,
    )
    .run(id)
  sqlite.prepare('DELETE FROM analysis_run WHERE document_id = ?').run(id)
  deleteLetterTasks(sqlite, id)
  deleteLetterHistory(sqlite, id)
  // Questions whose answer or sum named the letter may repeat its content.
  forgetLetter(sqlite, id)
  // The full-text entry goes with the row (trigger document_fts_delete).
  sqlite.prepare('DELETE FROM document WHERE id = ?').run(id)

  const hasLetters = sqlite.prepare<[number], number>(
    'SELECT 1 FROM document WHERE case_id = ?',
  )
  // A case the analysis named after this letter's subject no longer shows
  // it: it takes another letter's subject, else "Vorgang".
  if (row.subject !== null)
    for (const caseId of new Set(caseIds))
      sqlite
        .prepare(
          `UPDATE "case" SET title = coalesce((SELECT subject FROM document
             WHERE case_id = "case".id AND subject IS NOT NULL AND subject <> ?
             ORDER BY deleted_at IS NOT NULL, id LIMIT 1), 'Vorgang')
           WHERE id = ? AND origin = 'ai' AND title = ?
             AND NOT EXISTS (SELECT 1 FROM document
               WHERE case_id = "case".id AND subject = ?)`,
        )
        .run(row.subject, caseId, row.subject, row.subject)
  for (const caseId of new Set(caseIds)) {
    refreshCase(tx, caseId)
    // Only a case without any letter left is tidied up; other letters keep
    // their case (also those in the trash, for their restore).
    if (hasLetters.pluck().get(caseId) !== 1) removeEmptyCase(tx, caseId)
  }
  for (const contract of contracts) {
    sqlite
      .prepare(
        `DELETE FROM contract WHERE id = ? AND origin = 'ai'
           AND notes IS NULL AND ended_on IS NULL AND user_fields = '[]'
           AND NOT EXISTS (SELECT 1 FROM contract_document WHERE contract_id = contract.id)
           AND NOT EXISTS (SELECT 1 FROM filing_rule WHERE contract_id = contract.id)`,
      )
      .run(contract.id)
  }
  if (tagIds.length > 0)
    sqlite
      .prepare(
        `DELETE FROM tag WHERE id IN (${list(tagIds)}) AND origin = 'ai'
           AND shelf_position IS NULL
           AND NOT EXISTS (SELECT 1 FROM document_tag WHERE tag_id = tag.id)`,
      )
      .run(...tagIds)
  const senderIds = [
    ...(row.senderId === null ? [] : [row.senderId]),
    ...(row.creditorId === null ? [] : [row.creditorId]),
    ...caseSenders,
    ...contracts.map(({ providerId }) => providerId),
  ]
  removeUnusedSenders(sqlite, senderIds)
  // The sender stays: deleting this letter must not change which accounts
  // are trusted for it (e.g. make a later, possibly forged letter its
  // "first" one). A sender that went entirely starts afresh.
  // Only when deleting this letter changed what is trusted (it was the
  // first letter, or made another one first): otherwise nothing is fixed,
  // and e.g. a corrected reading of the first letter still counts later.
  if (
    row.senderId !== null &&
    anchor !== undefined &&
    (wasFirst ||
      (ibanTrust(sqlite, row.senderId).oldest.get(row.senderId) ?? null) !==
        anchor)
  )
    sqlite
      .prepare(
        `UPDATE sender SET iban_anchor_fixed = 1, iban_anchor = ?
         WHERE id = ? AND iban_anchor_fixed = 0`,
      )
      .run(anchor, row.senderId)
}

/**
 * Everything that refers to a sender. A sender the analysis created goes with
 * the last letter deleted for good only if none of these refers to it any
 * more; a sender the user created or edited (origin "user") always stays.
 * New references to senders belong in this list.
 */
const senderReferences = [
  { table: 'document', column: 'sender_id' },
  // The original creditor of a collector's letter (#19).
  { table: 'document', column: 'creditor_id' },
  { table: '"case"', column: 'sender_id' },
  { table: 'contract', column: 'provider_id' },
  { table: 'payment', column: 'deleted_letter_sender_id' },
  { table: 'payment', column: 'deleted_letter_creditor_id' },
  // A transfer the user entered (#93), also one without any payment.
  { table: 'transfer', column: 'sender_id' },
  // What the user set by hand at a sender (#19): a confirmed IBAN, a
  // spelling (aliases come only from renaming and merging), a number, a
  // dismissed merge suggestion. Such a sender is never tidied up, so a
  // confirmed IBAN never vanishes and the next letter is not warned anew.
  { table: 'sender_iban', column: 'sender_id' },
  { table: 'sender_alias', column: 'sender_id' },
  { table: 'sender_reference', column: 'sender_id' },
  { table: 'sender_suggestion_dismissed', column: 'sender_id' },
  { table: 'sender_suggestion_dismissed', column: 'other_sender_id' },
  // A filing rule of the user (#113).
  { table: 'filing_rule', column: 'sender_id' },
] as const

function removeUnusedSenders(sqlite: Sqlite, ids: readonly number[]) {
  if (ids.length === 0) return
  // A transfer belongs to the sender its payments went to (#93); its stored
  // sender catches up first, so a sender its letters moved away from can go.
  // Only transfers of the senders tidied up here.
  sqlite
    .prepare(
      `UPDATE transfer SET sender_id = ${transferSenderSql('transfer')}
       WHERE sender_id IN (${list(ids)})
         AND sender_id <> ${transferSenderSql('transfer')}`,
    )
    .run(...ids)
  const unused = senderReferences
    .map(
      ({ table, column }) =>
        `AND NOT EXISTS (SELECT 1 FROM ${table} WHERE ${column} = sender.id)`,
    )
    .join('\n')
  sqlite
    .prepare(
      `DELETE FROM sender WHERE id IN (${list(ids)}) AND origin = 'ai'
         -- Notes or details changed by hand (#19) keep it as well.
         AND notes IS NULL AND user_fields = '[]'
         AND folder_rule_declined_at IS NULL ${unused}`,
    )
    .run(...ids)
}

/**
 * After deleting letters for good: the full-text index merges its parts, so
 * the deleted text no longer sits in it as an old version, and the write-ahead
 * log is written back and emptied (secure_delete overwrites freed pages, see
 * database.ts). Best effort: a busy database is tried again on the next purge.
 */
// Set by deleting for good by hand; the next sweep compacts (see below), so
// a request does not wait for it.
let compactionPending = false

/**
 * Asks the next sweep to write the log back and empty it, e.g. after a note
 * was deleted or changed (#87), so its old text does not stay in the
 * write-ahead log.
 */
export function requestCompaction() {
  compactionPending = true
}

function compactAfterPurge(sqlite: Sqlite) {
  try {
    sqlite
      .prepare(`INSERT INTO document_fts(document_fts) VALUES ('optimize')`)
      .run()
    // The history's own index (#87) holds deleted notes the same way.
    compactNoteIndex(sqlite)
    // busy = 1 when readers kept the log from being written back in full.
    const [result] = sqlite.pragma('wal_checkpoint(TRUNCATE)') as {
      busy: number
    }[]
    return result?.busy === 0
  } catch {
    // Nothing is lost; the next sweep tries again.
    return false
  }
}

// The first sweep after a start compacts as well: a deletion just before a
// crash or stop may not have been compacted yet (the flag lives in memory).
let compactedSinceStart = false

/**
 * Finishes purges that stopped halfway and deletes letters that have been in
 * the trash longer than the retention. Letters busy right now wait for the
 * next run.
 */
export async function sweepTrash(
  database: Database,
  archiveDir: string,
  now: Date,
  logger: FastifyBaseLogger,
) {
  const { sqlite } = database
  const cutoff = new Date(
    now.getTime() - trashRetentionDays * day,
  ).toISOString()
  const due = sqlite
    .prepare<{ cutoff: string }, number>(
      // A letter scanned again while in the trash gets its 30 days anew,
      // so the hint is not gone before anyone could see it.
      `SELECT id FROM document WHERE purge_started_at IS NOT NULL
         OR (deleted_at IS NOT NULL AND deleted_at <= @cutoff
           AND (rescanned_at IS NULL OR rescanned_at <= @cutoff))
       ORDER BY id`,
    )
    .pluck()
    .all({ cutoff })
  let purged = 0
  for (const id of due) {
    // Still due right now: restored, put back or scanned again meanwhile
    // gives the letter its days anew.
    if (markForPurge(sqlite, [id], now, cutoff) !== 'ok') continue
    if ((await finishPurge(database, archiveDir, id, now, logger)) === 'purged')
      purged += 1
  }
  if (purged > 0 || compactionPending || !compactedSinceStart) {
    // Done only once it fully succeeded; otherwise the next sweep retries.
    const done = compactAfterPurge(sqlite)
    compactionPending = !done
    compactedSinceStart = true
  }
  return purged
}

/** Runs the sweep at start and then every hour until stopped. */
export function startTrashSweeper(
  run: () => Promise<unknown>,
  logger: Pick<FastifyBaseLogger, 'warn'>,
  intervalMs = 60 * 60 * 1000,
) {
  let stopped = false
  let running: Promise<unknown> | undefined
  const tick = () => {
    if (stopped || running) return
    running = run()
      .catch((error: unknown) => {
        // Retried in an hour; the log gets a code only.
        logger.warn({
          code: 'TRASH_SWEEP_FAILED',
          error: (error as { code?: unknown }).code,
        })
      })
      .finally(() => {
        running = undefined
      })
  }
  tick()
  const timer = setInterval(tick, intervalMs)
  timer.unref()
  return async () => {
    stopped = true
    clearInterval(timer)
    await running
  }
}
