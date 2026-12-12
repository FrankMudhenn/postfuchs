// Filing letters into folders (#113). A folder is a tag with a shelf position;
// a letter lies in a folder when it has a link to that tag.
//
// Who decides, per letter and folder:
// - A folder link with origin "user" was added by hand. PostFuchs never
//   changes or removes it.
// - A row in folder_removal means the user took the letter out by hand.
//   PostFuchs never puts it back in, whatever case, rule or analysis say.
// - Every other folder link (origin "ai", with filed_by) belongs to
//   PostFuchs. refile() works it out again from scratch, from the first of
//   these levels that names a folder after the removals are left out:
//   1. case and rule: a letter goes into the folders its own enabled filing
//      rules name, and the letters of one case lie together: each goes into
//      every folder any letter of the case lies in by hand or by its own
//      rules. Folders letters lie in by case or analysis do not spread, so
//      a case cannot keep itself in a folder.
//   2. ai: the folders the analysis suggested (never for private letters).
//   A level may name several folders; the letter goes into all of them.
// refile() never touches hand links or removals, and never re-analyses.
import type { openDatabase } from '../database.js'
import {
  activeContractDocument,
  activeDocument,
  activeDocumentTag,
} from '../documents/active.js'
import type { FilingChange, FilingSource } from '@postfuchs/shared'

type Sqlite = ReturnType<typeof openDatabase>['sqlite']

interface Letter {
  id: number
  senderId: number | null
  docType: string | null
  caseId: number | null
  source: string
}

interface Rule {
  id: number
  senderId: number | null
  contractId: number | null
  docType: string | null
  tagId: number
}

interface ManagedLink {
  tagId: number
  filedBy: FilingSource | null
  ruleId: number | null
}

interface Wanted {
  filedBy: FilingSource
  ruleId: number | null
}

function groupBy<T>(rows: T[], key: (row: T) => number) {
  const groups = new Map<number, T[]>()
  for (const row of rows) {
    const id = key(row)
    const group = groups.get(id)
    if (group) group.push(row)
    else groups.set(id, [row])
  }
  return groups
}

/**
 * Works out every letter's folders again and writes the difference. Runs in
 * one transaction (nested in the caller's, if any). Returns the letters whose
 * folders changed, with the folders added and removed.
 */
export function refile(sqlite: Sqlite, now: Date): FilingChange[] {
  return sqlite.transaction(() => {
    const folderIds = new Set(
      sqlite
        .prepare<[], number>(
          'SELECT id FROM tag WHERE shelf_position IS NOT NULL',
        )
        .pluck()
        .all(),
    )
    // Without folders there is nothing to file: links on tags that are no
    // folder are never PostFuchs' filing.
    if (folderIds.size === 0) return []
    const letters = sqlite
      .prepare<[], Letter>(
        `SELECT id, sender_id AS senderId, doc_type AS docType,
           case_id AS caseId, source FROM ${activeDocument} d ORDER BY id`,
      )
      .all()
    const contracts = groupBy(
      sqlite
        .prepare<[], { documentId: number; contractId: number }>(
          `SELECT document_id AS documentId, contract_id AS contractId
           FROM ${activeContractDocument} cd`,
        )
        .all(),
      (row) => row.documentId,
    )
    const rules = sqlite
      .prepare<[], Rule>(
        `SELECT id, sender_id AS senderId, contract_id AS contractId,
           doc_type AS docType, tag_id AS tagId
         FROM filing_rule WHERE enabled = 1 ORDER BY id`,
      )
      .all()
      .filter((rule) => folderIds.has(rule.tagId))
    const links = sqlite
      .prepare<
        [],
        {
          documentId: number
          tagId: number
          origin: 'ai' | 'user'
          filedBy: FilingSource | null
          ruleId: number | null
        }
      >(
        `SELECT document_id AS documentId, tag_id AS tagId, origin,
           filed_by AS filedBy, rule_id AS ruleId
         FROM ${activeDocumentTag} dt
         WHERE tag_id IN (SELECT id FROM tag WHERE shelf_position IS NOT NULL)`,
      )
      .all()
    const hand = new Map<number, Set<number>>()
    const managed = new Map<number, Map<number, ManagedLink>>()
    const kept = new Map<number, Set<number>>()
    for (const link of links) {
      if (link.origin === 'user') {
        const set = hand.get(link.documentId) ?? new Set<number>()
        set.add(link.tagId)
        hand.set(link.documentId, set)
      } else if (link.filedBy !== null) {
        const map = managed.get(link.documentId) ?? new Map()
        map.set(link.tagId, link)
        managed.set(link.documentId, map)
      } else {
        // An analysis keyword of a letter that is private now: it stays as
        // it was, PostFuchs neither files by it nor removes it.
        const set = kept.get(link.documentId) ?? new Set<number>()
        set.add(link.tagId)
        kept.set(link.documentId, set)
      }
    }
    const removed = groupBy(
      sqlite
        .prepare<[], { documentId: number; tagId: number }>(
          // trash-guard: removals of letters in the trash are not read below
          'SELECT document_id AS documentId, tag_id AS tagId FROM folder_removal',
        )
        .all(),
      (row) => row.documentId,
    )
    const suggested = groupBy(
      sqlite
        .prepare<[], { documentId: number; tagId: number }>(
          // trash-guard: suggestions of letters in the trash are not read below
          'SELECT document_id AS documentId, tag_id AS tagId FROM folder_suggestion ORDER BY tag_id',
        )
        .all(),
      (row) => row.documentId,
    )
    const isRemoved = (documentId: number, tagId: number) =>
      removed.get(documentId)?.some((row) => row.tagId === tagId) ?? false

    // The folders each matching rule names; the oldest rule wins a folder.
    const ruleFolders = new Map<number, Map<number, number>>()
    for (const letter of letters) {
      const own = new Set(
        (contracts.get(letter.id) ?? []).map((row) => row.contractId),
      )
      const folders = new Map<number, number>()
      for (const rule of rules) {
        const matches =
          (rule.senderId !== null && rule.senderId === letter.senderId) ||
          (rule.contractId !== null && own.has(rule.contractId)) ||
          (rule.docType !== null && rule.docType === letter.docType)
        if (
          matches &&
          !folders.has(rule.tagId) &&
          !isRemoved(letter.id, rule.tagId)
        )
          folders.set(rule.tagId, rule.id)
      }
      ruleFolders.set(letter.id, folders)
    }

    const byCase = groupBy(
      letters.filter((letter) => letter.caseId !== null),
      (letter) => letter.caseId!,
    )
    const wantedFor = (letter: Letter): Map<number, Wanted> => {
      const wanted = new Map<number, Wanted>(
        [...ruleFolders.get(letter.id)!].map(([tagId, ruleId]) => [
          tagId,
          { filedBy: 'rule', ruleId },
        ]),
      )
      // The other letters of the case: by hand or by their own rules. The
      // letter's own hand folders are no decision of PostFuchs, so they do
      // not keep the analysis from suggesting one, as for any other letter.
      for (const other of letter.caseId === null
        ? []
        : byCase.get(letter.caseId)!) {
        if (other.id === letter.id) continue
        for (const tagId of [
          ...(hand.get(other.id) ?? []),
          ...ruleFolders.get(other.id)!.keys(),
        ])
          if (!wanted.has(tagId) && !isRemoved(letter.id, tagId))
            wanted.set(tagId, { filedBy: 'case', ruleId: null })
      }
      // A folder the user added by hand is the user's, whatever the level;
      // so it does not count as a decision either.
      for (const tagId of hand.get(letter.id) ?? []) wanted.delete(tagId)
      if (wanted.size > 0) return wanted
      // The analysis never sees a private letter; its folders come only from
      // the user, the case and the rules.
      if (letter.source === 'privat') return new Map()
      return new Map(
        (suggested.get(letter.id) ?? [])
          .filter(
            ({ tagId }) =>
              folderIds.has(tagId) &&
              !isRemoved(letter.id, tagId) &&
              // Already in it by hand: no second link.
              !hand.get(letter.id)?.has(tagId),
          )
          .map(({ tagId }) => [tagId, { filedBy: 'ai', ruleId: null }]),
      )
    }

    const insert = sqlite.prepare(
      `INSERT INTO document_tag (document_id, tag_id, origin, filed_by, rule_id)
       VALUES (?, ?, 'ai', ?, ?)`,
    )
    const update = sqlite.prepare(
      `UPDATE document_tag SET filed_by = ?, rule_id = ?
       WHERE document_id = ? AND tag_id = ? AND origin = 'ai'`,
    )
    const remove = sqlite.prepare(
      `DELETE FROM document_tag
       WHERE document_id = ? AND tag_id = ? AND origin = 'ai'`,
    )
    const filedByRules = new Set<number>()
    const changes: FilingChange[] = []
    for (const letter of letters) {
      const wanted = wantedFor(letter)
      const current = managed.get(letter.id) ?? new Map<number, ManagedLink>()
      const added: number[] = []
      const dropped: number[] = []
      for (const [tagId] of current) {
        if (wanted.has(tagId)) continue
        remove.run(letter.id, tagId)
        dropped.push(tagId)
      }
      for (const [tagId, want] of wanted) {
        const link = current.get(tagId)
        if (!link) {
          if (kept.get(letter.id)?.has(tagId)) continue
          insert.run(letter.id, tagId, want.filedBy, want.ruleId)
          added.push(tagId)
        } else if (
          link.filedBy !== want.filedBy ||
          link.ruleId !== want.ruleId
        ) {
          update.run(want.filedBy, want.ruleId, letter.id, tagId)
        } else continue
        if (want.ruleId !== null) filedByRules.add(want.ruleId)
      }
      if (added.length > 0 || dropped.length > 0)
        changes.push({
          documentId: letter.id,
          added: added.sort((a, b) => a - b),
          removed: dropped.sort((a, b) => a - b),
        })
    }
    const stamp = sqlite.prepare(
      'UPDATE filing_rule SET last_filed_at = ? WHERE id = ?',
    )
    for (const ruleId of filedByRules) stamp.run(now.toISOString(), ruleId)
    return changes
  })()
}

const rollback = Symbol('preview')

/**
 * What a change to folders or rules would do to the letters' folders,
 * without keeping it: runs the change and refile() and rolls both back.
 */
export function previewFiling(
  sqlite: Sqlite,
  now: Date,
  change: () => void,
): FilingChange[] {
  let changes: FilingChange[] = []
  try {
    sqlite.transaction(() => {
      change()
      changes = refile(sqlite, now)
      throw rollback
    })()
  } catch (error) {
    if (error !== rollback) throw error
  }
  return changes
}

export function isActiveLetter(sqlite: Sqlite, documentId: number) {
  return (
    sqlite
      .prepare(`SELECT 1 FROM ${activeDocument} d WHERE id = ?`)
      .pluck()
      .get(documentId) === 1
  )
}

export function isFolder(sqlite: Sqlite, tagId: number) {
  return (
    sqlite
      .prepare('SELECT 1 FROM tag WHERE id = ? AND shelf_position IS NOT NULL')
      .pluck()
      .get(tagId) === 1
  )
}

/**
 * Puts a letter into a folder by hand. The folder then stays, whatever
 * PostFuchs works out later; a removal of it by hand is lifted.
 */
export function addToFolderByHand(
  sqlite: Sqlite,
  documentId: number,
  tagId: number,
  now: Date,
): 'ok' | 'not-found' | 'not-a-folder' {
  return sqlite.transaction(() => {
    if (!isActiveLetter(sqlite, documentId)) return 'not-found' as const
    if (!isFolder(sqlite, tagId)) return 'not-a-folder' as const
    markHandFiling(sqlite, documentId, tagId)
    refile(sqlite, now)
    return 'ok' as const
  })()
}

/**
 * Takes a letter out of a folder by hand. PostFuchs never puts it back in,
 * until the user files it there again or allows it again.
 */
export function removeFromFolderByHand(
  sqlite: Sqlite,
  documentId: number,
  tagId: number,
  now: Date,
): 'ok' | 'not-found' | 'not-a-folder' {
  return sqlite.transaction(() => {
    if (!isActiveLetter(sqlite, documentId)) return 'not-found' as const
    if (!isFolder(sqlite, tagId)) return 'not-a-folder' as const
    markHandRemoval(sqlite, documentId, tagId)
    refile(sqlite, now)
    return 'ok' as const
  })()
}

/**
 * Lifts a removal by hand: PostFuchs may put the letter into the folder again
 * if a case, rule or the analysis says so.
 */
export function allowFolderAgain(
  sqlite: Sqlite,
  documentId: number,
  tagId: number,
  now: Date,
): 'ok' | 'not-found' {
  return sqlite.transaction(() => {
    if (!isActiveLetter(sqlite, documentId)) return 'not-found' as const
    sqlite
      .prepare(
        'DELETE FROM folder_removal WHERE document_id = ? AND tag_id = ?',
      )
      .run(documentId, tagId)
    refile(sqlite, now)
    return 'ok' as const
  })()
}

/**
 * The link rows of a hand filing, for callers that run refile() themselves
 * (the tag editor). Works for any tag; for a tag that is no folder it only
 * makes the link the user's.
 */
export function markHandFiling(
  sqlite: Sqlite,
  documentId: number,
  tagId: number,
) {
  sqlite
    .prepare('DELETE FROM folder_removal WHERE document_id = ? AND tag_id = ?')
    .run(documentId, tagId)
  sqlite
    .prepare(
      `INSERT INTO document_tag (document_id, tag_id, origin) VALUES (?, ?, 'user')
       ON CONFLICT (document_id, tag_id)
       DO UPDATE SET origin = 'user', filed_by = NULL, rule_id = NULL`,
    )
    .run(documentId, tagId)
}

/** The rows of a removal by hand; a removal is kept only for folders. */
export function markHandRemoval(
  sqlite: Sqlite,
  documentId: number,
  tagId: number,
) {
  sqlite
    .prepare('DELETE FROM document_tag WHERE document_id = ? AND tag_id = ?')
    .run(documentId, tagId)
  if (isFolder(sqlite, tagId))
    sqlite
      .prepare(
        `INSERT INTO folder_removal (document_id, tag_id) VALUES (?, ?)
         ON CONFLICT DO NOTHING`,
      )
      .run(documentId, tagId)
}
