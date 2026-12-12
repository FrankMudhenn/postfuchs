import {
  documentTypeLabels,
  folderPreviewSchema,
  starterFolders,
  type DocumentDetail,
  type DocumentType,
  type FilingRule,
  type Folder,
  type FolderRef,
  type RuleOffer,
} from '@postfuchs/shared'
import { effectiveLetterDateSql } from '../calendar.js'
import type { openDatabase } from '../database.js'
import { activeDocument, activeDocumentTag } from '../documents/active.js'

type Sqlite = ReturnType<typeof openDatabase>['sqlite']

/**
 * A link to a folder makes the letter lie in it when the user set it or
 * PostFuchs filed it. An analysis keyword PostFuchs does not manage (the old
 * keyword of a letter that is private now) stays a keyword.
 */
export const isFolderLinkSql = (dt: string) =>
  `(${dt}.origin = 'user' OR ${dt}.filed_by IS NOT NULL)`

export const folderLinksSql = `(SELECT dt.document_id, dt.tag_id
  FROM ${activeDocumentTag} dt JOIN tag t ON t.id = dt.tag_id
  WHERE t.shelf_position IS NOT NULL AND ${isFolderLinkSql('dt')})`

type YearCount = { year: string | null; letterCount: number }
type LetterStats = Pick<Folder, 'letterCount' | 'years'>

const letterYearSql = `substr(${effectiveLetterDateSql()}, 1, 4)`

function addYearCount(stats: LetterStats, { year, letterCount }: YearCount) {
  stats.letterCount += letterCount
  if (year !== null && /^\d{4}$/u.test(year)) {
    stats.years.push({ year, letterCount })
  }
}

export function isShelfSetUp(sqlite: Sqlite) {
  return (
    sqlite
      .prepare('SELECT 1 FROM shelf WHERE id = 1 AND set_up_at IS NOT NULL')
      .pluck()
      .get() === 1
  )
}

export function readShelfStarter(sqlite: Sqlite) {
  const starterNames = new Set(
    starterFolders.map(({ name }) => name.toLowerCase()),
  )
  const tags = sqlite
    .prepare<[], { name: string; letterCount: number }>(
      `SELECT t.name, count(*) AS letterCount
       FROM tag t JOIN ${activeDocumentTag} dt ON dt.tag_id = t.id
       WHERE t.shelf_position IS NULL
       GROUP BY t.id HAVING count(*) >= 2
       ORDER BY letterCount DESC, t.id`,
    )
    .iterate()
  const fromTags = []
  for (const tag of tags) {
    if (starterNames.has(tag.name.toLowerCase())) continue
    fromTags.push(tag)
    if (fromTags.length === 12) break
  }
  return { starter: starterFolders, fromTags }
}

export function readShelf(sqlite: Sqlite) {
  const folders = sqlite
    .prepare<
      [],
      Omit<Folder, keyof LetterStats | 'aiFiling'> & { aiFiling: number }
    >(
      `SELECT id, name, coalesce(color, 'grau') AS color,
         ai_filing AS aiFiling, shelf_position AS position
       FROM tag WHERE shelf_position IS NOT NULL ORDER BY shelf_position, id`,
    )
    .all()
  const counts = sqlite
    .prepare<[], YearCount & { folderId: number | null }>(
      `SELECT f.tag_id AS folderId, ${letterYearSql} AS year, count(*) AS letterCount
       FROM ${activeDocument} d LEFT JOIN ${folderLinksSql} f ON f.document_id = d.id
       GROUP BY folderId, year ORDER BY year DESC`,
    )
    .iterate()

  const stats = new Map<number | null, LetterStats>()
  for (const row of counts) {
    const entry = stats.get(row.folderId) ?? { letterCount: 0, years: [] }
    addYearCount(entry, row)
    stats.set(row.folderId, entry)
  }
  const allCounts = sqlite
    .prepare<[], YearCount>(
      `SELECT ${letterYearSql} AS year, count(*) AS letterCount
       FROM ${activeDocument} d GROUP BY year ORDER BY year DESC`,
    )
    .iterate()
  const all: LetterStats = { letterCount: 0, years: [] }
  for (const row of allCounts) {
    addYearCount(all, row)
  }
  const empty = { letterCount: 0, years: [] }
  return {
    setUp: isShelfSetUp(sqlite),
    folders: folders.map((folder) => ({
      ...folder,
      aiFiling: folder.aiFiling === 1,
      ...(stats.get(folder.id) ?? empty),
    })),
    unfiled: stats.get(null) ?? empty,
    all,
  }
}

export function folderNameTaken(sqlite: Sqlite, name: string) {
  const key = name.toLowerCase()
  return sqlite
    .prepare<[], string>(
      'SELECT name FROM tag WHERE shelf_position IS NOT NULL',
    )
    .pluck()
    .all()
    .some((other) => other.toLowerCase() === key)
}

function foldersByLetter(sqlite: Sqlite) {
  const rows = sqlite
    .prepare<[], { documentId: number; tagId: number }>(
      `SELECT document_id AS documentId, tag_id AS tagId
       FROM ${folderLinksSql} f ORDER BY document_id, tag_id`,
    )
    .all()
  const result = new Map<number, number[]>()
  for (const { documentId, tagId } of rows) {
    const folders = result.get(documentId)
    if (folders) folders.push(tagId)
    else result.set(documentId, [tagId])
  }
  return result
}

// The folder operations already file their letters, and hand links can
// become folder links without changing rows. Compare membership inside
// the preview transaction, including the change of the tag itself.
export function previewCounts(sqlite: Sqlite, change: () => void) {
  const rollback = Symbol('preview')
  let before: ReturnType<typeof foldersByLetter> = new Map()
  let after = before
  try {
    sqlite.transaction(() => {
      before = foldersByLetter(sqlite)
      change()
      after = foldersByLetter(sqlite)
      throw rollback
    })()
  } catch (error) {
    if (error !== rollback) throw error
  }
  let letters = 0
  let nowUnfiled = 0
  let newlyFiled = 0
  for (const [id, previous] of before) {
    const current = after.get(id) ?? []
    if (
      previous.length === current.length &&
      previous.every((tagId, index) => tagId === current[index])
    )
      continue
    letters += 1
    if (current.length === 0) nowUnfiled += 1
  }
  for (const id of after.keys()) {
    if (before.has(id)) continue
    newlyFiled += 1
    letters += 1
  }
  return folderPreviewSchema.parse({ letters, nowUnfiled, newlyFiled })
}

export function documentFolderRefs(sqlite: Sqlite, ids: number[]) {
  const result = new Map<number, FolderRef[]>()
  if (ids.length === 0) return result
  const rows = sqlite
    .prepare<number[], FolderRef & { documentId: number }>(
      `SELECT f.document_id AS documentId, t.id, t.name, coalesce(t.color, 'grau') AS color
       FROM ${folderLinksSql} f JOIN tag t ON t.id = f.tag_id
       WHERE f.document_id IN (${ids.map(() => '?').join(',')})
       ORDER BY t.shelf_position, t.id`,
    )
    .all(...ids)
  for (const { documentId, ...folder } of rows) {
    const list = result.get(documentId) ?? []
    list.push(folder)
    result.set(documentId, list)
  }
  return result
}

type RuleLabelFields = {
  senderName: string | null
  contractName: string | null
  docType: DocumentType | null
}

const ruleLabelColumns = `s.name AS senderName, r.doc_type AS docType,
  coalesce(nullif(c.title, ''), nullif(c.contract_number, ''), p.name) AS contractName`
const ruleLabelJoins = `LEFT JOIN sender s ON s.id = r.sender_id
  LEFT JOIN contract c ON c.id = r.contract_id
  LEFT JOIN sender p ON p.id = c.provider_id`

type RuleLabel = Pick<FilingRule, 'label' | 'kind' | 'value'>

function ruleLabel({
  senderName,
  contractName,
  docType,
}: RuleLabelFields): RuleLabel {
  if (senderName !== null)
    return {
      label: `Absender: ${senderName}`,
      kind: 'sender',
      value: senderName,
    }
  if (contractName !== null)
    return {
      label: `Vertrag: ${contractName}`,
      kind: 'contract',
      value: contractName,
    }
  return {
    label: `Briefart: ${documentTypeLabels[docType!]}`,
    kind: 'documentType',
    value: docType!,
  }
}

type RuleRow = Omit<
  FilingRule,
  keyof RuleLabel | 'condition' | 'folder' | 'enabled'
> &
  RuleLabelFields & {
    senderId: number | null
    contractId: number | null
    folderId: number
    name: string
    color: FolderRef['color']
    position: number
    enabled: number
  }

export function readFilingRules(sqlite: Sqlite): FilingRule[] {
  const labels = new Intl.Collator('de')
  return sqlite
    .prepare<[], RuleRow>(
      `SELECT r.id, r.sender_id AS senderId, r.contract_id AS contractId,
         r.tag_id AS folderId, r.enabled, r.created_at AS createdAt,
         r.last_filed_at AS lastFiledAt, t.name, coalesce(t.color, 'grau') AS color,
         t.shelf_position AS position, ${ruleLabelColumns},
         (SELECT count(DISTINCT dt.document_id) FROM ${activeDocumentTag} dt
          WHERE dt.rule_id = r.id) AS letterCount
       FROM filing_rule r
       JOIN tag t ON t.id = r.tag_id
       ${ruleLabelJoins}
       WHERE t.shelf_position IS NOT NULL`,
    )
    .all()
    .map((row) => ({ ...row, ...ruleLabel(row) }))
    .sort(
      (a, b) =>
        a.position - b.position ||
        a.folderId - b.folderId ||
        labels.compare(a.label, b.label) ||
        a.id - b.id,
    )
    .map((row) => ({
      id: row.id,
      condition:
        row.senderId !== null
          ? { senderId: row.senderId }
          : row.contractId !== null
            ? { contractId: row.contractId }
            : { docType: row.docType! },
      label: row.label,
      kind: row.kind,
      value: row.value,
      folder: { id: row.folderId, name: row.name, color: row.color },
      enabled: row.enabled === 1,
      letterCount: row.letterCount,
      lastFiledAt: row.lastFiledAt,
      createdAt: row.createdAt,
    }))
}

type DocumentFolder = DocumentDetail['folders'][number]

export function documentFolders(sqlite: Sqlite, id: number): DocumentFolder[] {
  return sqlite
    .prepare<
      [number],
      Omit<DocumentFolder, 'rule'> & RuleLabelFields & { ruleId: number | null }
    >(
      `SELECT t.id, t.name, coalesce(t.color, 'grau') AS color,
         CASE WHEN dt.origin = 'user' THEN 'user' ELSE coalesce(dt.filed_by, 'ai') END AS filedBy,
         r.id AS ruleId, ${ruleLabelColumns}
       FROM ${activeDocumentTag} dt
       JOIN tag t ON t.id = dt.tag_id
       LEFT JOIN filing_rule r ON r.id = dt.rule_id AND dt.filed_by = 'rule'
       ${ruleLabelJoins}
       WHERE dt.document_id = ? AND t.shelf_position IS NOT NULL
         AND ${isFolderLinkSql('dt')}
       ORDER BY t.shelf_position, t.id`,
    )
    .all(id)
    .map(({ ruleId, senderName, contractName, docType, ...folder }) => ({
      ...folder,
      rule:
        ruleId === null
          ? null
          : {
              id: ruleId,
              ...ruleLabel({ senderName, contractName, docType }),
            },
    }))
}

export function removedDocumentFolders(sqlite: Sqlite, id: number) {
  return sqlite
    .prepare<[number], DocumentDetail['removedFolders'][number]>(
      `SELECT t.id, t.name FROM folder_removal r JOIN tag t ON t.id = r.tag_id
       WHERE r.document_id = ? AND t.shelf_position IS NOT NULL
       ORDER BY t.shelf_position, t.id`,
    )
    .all(id)
}

export function filingRuleOffer(
  sqlite: Sqlite,
  id: number,
  folderIds: number[],
) {
  return (
    sqlite
      .prepare<[string, number], RuleOffer>(
        `SELECT s.id AS senderId, s.name AS senderName, t.id AS folderId, t.name AS folderName
       FROM ${activeDocument} d
       JOIN sender s ON s.id = d.sender_id
       JOIN json_each(?) requested
       JOIN tag t ON t.id = requested.value
       WHERE d.id = ? AND s.folder_rule_declined_at IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM filing_rule r WHERE r.sender_id = s.id AND r.tag_id = t.id
         )
       ORDER BY requested.key LIMIT 1`,
      )
      .get(JSON.stringify(folderIds), id) ?? null
  )
}
