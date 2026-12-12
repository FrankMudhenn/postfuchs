// Folders and filing rules (#113): creating, changing and removing them.
// Every change works the letters' folders out again (filing.ts) in the same
// transaction; previewFiling() shows beforehand what that would move.
import type {
  DocumentType,
  FilingRuleCondition,
  FolderColor,
  FolderRestore,
} from '@postfuchs/shared'
import type { openDatabase } from '../database.js'
import { refile } from './filing.js'

type Sqlite = ReturnType<typeof openDatabase>['sqlite']
type FolderPlacement = Omit<FolderRestore, 'name'>

function tagIdByName(sqlite: Sqlite, name: string) {
  const key = name.toLowerCase()
  return sqlite
    .prepare<[], { id: number; name: string }>(
      'SELECT id, name FROM tag ORDER BY id',
    )
    .all()
    .find((tag) => tag.name.toLowerCase() === key)?.id
}

/**
 * Puts a tag on the shelf as a folder, or a new tag of that name. The letters
 * that already have the tag lie in the folder at once: links the user set
 * stay the user's, links the analysis set count as its suggestion.
 */
export function makeFolder(
  sqlite: Sqlite,
  {
    name,
    color,
    aiFiling,
  }: { name: string; color: FolderColor; aiFiling: boolean },
  now: Date,
): number {
  return sqlite.transaction(() => {
    const position =
      sqlite
        .prepare<[], number | null>('SELECT max(shelf_position) FROM tag')
        .pluck()
        .get() ?? 0
    let tagId = tagIdByName(sqlite, name)
    if (tagId === undefined)
      tagId = Number(
        sqlite
          .prepare(`INSERT INTO tag (name, origin) VALUES (?, 'user')`)
          .run(name).lastInsertRowid,
      )
    else {
      const isFolder = sqlite
        .prepare<[number], number | null>(
          'SELECT shelf_position FROM tag WHERE id = ?',
        )
        .pluck()
        .get(tagId)
      if (isFolder !== null) return tagId
    }
    placeFolder(
      sqlite,
      tagId,
      { position: position + 1, color, aiFiling },
      false,
      now,
    )
    return tagId
  })()
}

/** Puts a dissolved folder back by ID, or reapplies its settings on retry. */
export function restoreFolder(
  sqlite: Sqlite,
  tagId: number,
  placement: FolderPlacement,
  now: Date,
): 'ok' | 'not-found' {
  return sqlite
    .transaction(() => {
      const shelfPosition = sqlite
        .prepare<[number], number | null>(
          'SELECT shelf_position FROM tag WHERE id = ?',
        )
        .pluck()
        .get(tagId)
      if (shelfPosition === undefined) return 'not-found' as const
      placeFolder(sqlite, tagId, placement, shelfPosition !== null, now)
      return 'ok' as const
    })
    .immediate()
}

function placeFolder(
  sqlite: Sqlite,
  tagId: number,
  { position, color, aiFiling }: FolderPlacement,
  wasOnShelf: boolean,
  now: Date,
) {
  sqlite
    .prepare(
      `UPDATE tag SET shelf_position = ?, color = ?, ai_filing = ?,
         origin = CASE WHEN shelf_position IS NULL THEN 'user' ELSE origin END
       WHERE id = ?`,
    )
    .run(position, color, aiFiling ? 1 : 0, tagId)
  if (wasOnShelf) return
  // Tags the analysis gave earlier are its suggestion of this folder.
  // Letters in the trash keep theirs for their restore.
  sqlite
    .prepare(
      `INSERT INTO folder_suggestion (document_id, tag_id)
       -- trash-guard: all links of this tag, also of letters in the trash
       SELECT dt.document_id, dt.tag_id FROM document_tag dt
       -- trash-guard: the same letters, to leave out private ones
       JOIN document d ON d.id = dt.document_id
       WHERE dt.tag_id = ? AND dt.origin = 'ai' AND d.source <> 'privat'
       ON CONFLICT DO NOTHING`,
    )
    .run(tagId)
  sqlite
    .prepare(
      `UPDATE document_tag SET filed_by = 'ai', rule_id = NULL
       WHERE tag_id = ? AND origin = 'ai'
         -- A private letter's old keyword stays a keyword: private letters
         -- get no filing from the analysis.
         -- trash-guard: private letters in the trash are left out as well
         AND document_id NOT IN (SELECT id FROM document WHERE source = 'privat')`,
    )
    .run(tagId)
  refile(sqlite, now)
}

/** Name, colour, place on the shelf, and whether the analysis may suggest it. */
export function updateFolder(
  sqlite: Sqlite,
  tagId: number,
  update: {
    name?: string
    color?: FolderColor
    aiFiling?: boolean
    shelfPosition?: number
  },
): 'ok' | 'not-found' | 'name-taken' {
  return sqlite.transaction(() => {
    const exists = sqlite
      .prepare('SELECT 1 FROM tag WHERE id = ? AND shelf_position IS NOT NULL')
      .pluck()
      .get(tagId)
    if (exists !== 1) return 'not-found' as const
    if (update.name !== undefined) {
      const other = tagIdByName(sqlite, update.name)
      if (other !== undefined && other !== tagId) return 'name-taken' as const
      sqlite
        .prepare('UPDATE tag SET name = ? WHERE id = ?')
        .run(update.name, tagId)
    }
    if (update.color !== undefined)
      sqlite
        .prepare('UPDATE tag SET color = ? WHERE id = ?')
        .run(update.color, tagId)
    // Switching it off keeps the letters the analysis already put there; it
    // only stops the name from going to the AI provider from now on.
    if (update.aiFiling !== undefined)
      sqlite
        .prepare('UPDATE tag SET ai_filing = ? WHERE id = ?')
        .run(update.aiFiling ? 1 : 0, tagId)
    if (update.shelfPosition !== undefined)
      sqlite
        .prepare('UPDATE tag SET shelf_position = ? WHERE id = ?')
        .run(update.shelfPosition, tagId)
    return 'ok' as const
  })()
}

/**
 * Takes a folder off the shelf; it stays a tag. The links PostFuchs made by
 * case or rule go, the analysis' links stay as plain tags, the user's stay as
 * they are. Its rules, removals and suggestions are kept but have no effect
 * while it is no folder, so putting it back on the shelf brings everything
 * back.
 */
export function dissolveFolder(
  sqlite: Sqlite,
  tagId: number,
  now: Date,
): 'ok' | 'not-found' {
  return sqlite.transaction(() => {
    const changed = sqlite
      .prepare(
        `UPDATE tag SET shelf_position = NULL
         WHERE id = ? AND shelf_position IS NOT NULL`,
      )
      .run(tagId).changes
    if (changed === 0) return 'not-found' as const
    sqlite
      .prepare(
        `DELETE FROM document_tag
         WHERE tag_id = ? AND origin = 'ai' AND filed_by IN ('case', 'rule')`,
      )
      .run(tagId)
    sqlite
      .prepare(
        `UPDATE document_tag SET filed_by = NULL, rule_id = NULL
         WHERE tag_id = ? AND origin = 'ai'`,
      )
      .run(tagId)
    // What the analysis named stays a keyword, also where a case or rule
    // had the say while it was a folder.
    sqlite
      .prepare(
        `INSERT INTO document_tag (document_id, tag_id, origin)
         SELECT s.document_id, s.tag_id, 'ai' FROM folder_suggestion s
         -- trash-guard: letters in the trash keep their keywords for a restore
         JOIN document d ON d.id = s.document_id
         WHERE s.tag_id = ? AND d.source <> 'privat'
           AND NOT EXISTS (SELECT 1 FROM folder_removal r
             WHERE r.document_id = s.document_id AND r.tag_id = s.tag_id)
         ON CONFLICT DO NOTHING`,
      )
      .run(tagId)
    refile(sqlite, now)
    return 'ok' as const
  })()
}

function conditionColumns(condition: FilingRuleCondition) {
  return {
    senderId: 'senderId' in condition ? condition.senderId : null,
    contractId: 'contractId' in condition ? condition.contractId : null,
    docType: 'docType' in condition ? condition.docType : null,
  }
}

function conditionExists(sqlite: Sqlite, condition: FilingRuleCondition) {
  if ('senderId' in condition)
    return (
      sqlite
        .prepare('SELECT 1 FROM sender WHERE id = ?')
        .pluck()
        .get(condition.senderId) === 1
    )
  if ('contractId' in condition)
    return (
      sqlite
        .prepare('SELECT 1 FROM contract WHERE id = ?')
        .pluck()
        .get(condition.contractId) === 1
    )
  return true
}

type RuleResult =
  | { status: 'ok'; id: number }
  | {
      status:
        'not-found' | 'folder-not-found' | 'condition-not-found' | 'duplicate'
    }

/** A new filing rule; letters it matches are filed at once. */
export function createRule(
  sqlite: Sqlite,
  rule: { condition: FilingRuleCondition; tagId: number; enabled?: boolean },
  now: Date,
): RuleResult {
  return sqlite.transaction((): RuleResult => {
    const folder = sqlite
      .prepare('SELECT 1 FROM tag WHERE id = ? AND shelf_position IS NOT NULL')
      .pluck()
      .get(rule.tagId)
    if (folder !== 1) return { status: 'folder-not-found' }
    if (!conditionExists(sqlite, rule.condition))
      return { status: 'condition-not-found' }
    const { senderId, contractId, docType } = conditionColumns(rule.condition)
    const result = sqlite
      .prepare(
        `INSERT INTO filing_rule (sender_id, contract_id, doc_type, tag_id, enabled)
         VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
      )
      .run(
        senderId,
        contractId,
        docType,
        rule.tagId,
        rule.enabled === false ? 0 : 1,
      )
    if (result.changes === 0) return { status: 'duplicate' }
    refile(sqlite, now)
    return { status: 'ok', id: Number(result.lastInsertRowid) }
  })()
}

/** Changes a rule's condition, folder or whether it is on. */
export function updateRule(
  sqlite: Sqlite,
  id: number,
  update: {
    condition?: FilingRuleCondition
    tagId?: number
    enabled?: boolean
  },
  now: Date,
): RuleResult {
  return sqlite.transaction((): RuleResult => {
    const exists = sqlite
      .prepare('SELECT 1 FROM filing_rule WHERE id = ?')
      .pluck()
      .get(id)
    if (exists !== 1) return { status: 'not-found' }
    if (update.tagId !== undefined) {
      const folder = sqlite
        .prepare(
          'SELECT 1 FROM tag WHERE id = ? AND shelf_position IS NOT NULL',
        )
        .pluck()
        .get(update.tagId)
      if (folder !== 1) return { status: 'folder-not-found' }
    }
    if (
      update.condition !== undefined &&
      !conditionExists(sqlite, update.condition)
    )
      return { status: 'condition-not-found' }
    try {
      // One write, so a new condition and a new folder are checked against
      // the other rules together, never in a state in between.
      const current = sqlite
        .prepare<
          [number],
          {
            senderId: number | null
            contractId: number | null
            docType: DocumentType | null
            tagId: number
          }
        >(
          `SELECT sender_id AS senderId, contract_id AS contractId,
             doc_type AS docType, tag_id AS tagId FROM filing_rule WHERE id = ?`,
        )
        .get(id)!
      const { senderId, contractId, docType } =
        update.condition === undefined
          ? current
          : conditionColumns(update.condition)
      sqlite
        .prepare(
          `UPDATE filing_rule SET sender_id = ?, contract_id = ?, doc_type = ?,
             tag_id = ? WHERE id = ?`,
        )
        .run(senderId, contractId, docType, update.tagId ?? current.tagId, id)
    } catch (error) {
      if (
        error instanceof Error &&
        'code' in error &&
        error.code === 'SQLITE_CONSTRAINT_UNIQUE'
      )
        return { status: 'duplicate' }
      throw error
    }
    if (update.enabled !== undefined)
      sqlite
        .prepare('UPDATE filing_rule SET enabled = ? WHERE id = ?')
        .run(update.enabled ? 1 : 0, id)
    refile(sqlite, now)
    return { status: 'ok', id }
  })()
}

/** Deletes a rule; the letters only it filed leave its folder. */
export function deleteRule(
  sqlite: Sqlite,
  id: number,
  now: Date,
): 'ok' | 'not-found' {
  return sqlite.transaction(() => {
    const changed = sqlite
      .prepare('DELETE FROM filing_rule WHERE id = ?')
      .run(id).changes
    if (changed === 0) return 'not-found' as const
    refile(sqlite, now)
    return 'ok' as const
  })()
}

/**
 * Hands the rules of a sender or contract that is merged into another over
 * to that one, before it is deleted; a rule the target already has goes.
 */
export function moveRules(
  sqlite: Sqlite,
  column: 'sender_id' | 'contract_id',
  sourceId: number,
  targetId: number,
) {
  // Where both have a rule for the same folder, it stays on if either was.
  sqlite
    .prepare(
      `UPDATE filing_rule SET enabled = 1 WHERE ${column} = ? AND tag_id IN (
         SELECT tag_id FROM filing_rule WHERE ${column} = ? AND enabled = 1)`,
    )
    .run(targetId, sourceId)
  sqlite
    .prepare(
      `DELETE FROM filing_rule WHERE ${column} = ? AND tag_id IN (
         SELECT tag_id FROM filing_rule WHERE ${column} = ?)`,
    )
    .run(sourceId, targetId)
  sqlite
    .prepare(`UPDATE filing_rule SET ${column} = ? WHERE ${column} = ?`)
    .run(targetId, sourceId)
}
