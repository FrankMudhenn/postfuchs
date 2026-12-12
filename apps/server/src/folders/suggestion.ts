// The analysis' folder suggestion (#113). The AI provider gets only the names
// of folders, never anything of other letters, and only of folders that
// - the user allowed for it (tag.ai_filing), and
// - hold no private letter, unless they also hold a letter that is not
//   private (a folder of private letters only could tell what they are about)
//   other than by its case, which may have put it there after a private one.
// Private letters themselves are never analysed (see analysis/queue.ts).
import { maxSuggestedFolders } from '@postfuchs/shared'
import type { openDatabase } from '../database.js'

type Sqlite = ReturnType<typeof openDatabase>['sqlite']

export interface OfferedFolder {
  id: number
  name: string
}

/** The folders whose names may go to the AI provider, in shelf order. */
export function offeredFolders(sqlite: Sqlite): OfferedFolder[] {
  return sqlite
    .prepare<[number], OfferedFolder>(
      `SELECT t.id, t.name FROM tag t
       WHERE t.shelf_position IS NOT NULL AND t.ai_filing = 1
         AND (
           NOT EXISTS (
             -- trash-guard: a private letter in the trash may come back
             SELECT 1 FROM document_tag dt JOIN document d ON d.id = dt.document_id
             WHERE dt.tag_id = t.id AND d.source = 'privat')
           OR EXISTS (
             -- trash-guard: the letter's own deleted_at is checked here
             SELECT 1 FROM document_tag dt JOIN document d ON d.id = dt.document_id
             WHERE dt.tag_id = t.id AND d.source <> 'privat'
               AND d.deleted_at IS NULL
               -- A case link may stem from a private letter of the case.
               AND dt.filed_by IS NOT 'case')
         )
       ORDER BY t.shelf_position, t.id
       LIMIT ?`,
    )
    .all(maxSuggestedFolders)
}

/**
 * Keeps what the analysis suggested for a letter. It replaces the earlier
 * suggestion among the folders offered this time; suggestions of folders not
 * offered (switched off for the analysis, or holding only private letters)
 * stay as they were, since the analysis could not choose them. Only a name
 * exactly as offered counts; anything else is dropped, so the AI never
 * creates or picks another folder.
 */
export function applyFolderSuggestion(
  sqlite: Sqlite,
  documentId: number,
  name: string | null | undefined,
  offered: readonly OfferedFolder[],
) {
  sqlite
    .prepare(
      `DELETE FROM folder_suggestion
       WHERE document_id = ? AND tag_id IN (SELECT value FROM json_each(?))`,
    )
    .run(documentId, JSON.stringify(offered.map(({ id }) => id)))
  const folder =
    name == null ? undefined : offered.find((entry) => entry.name === name)
  if (folder === undefined) return
  // While the request ran, the folder may have been taken off the shelf,
  // switched off for the analysis, or received its first private letter: it
  // must still be one the analysis may be shown now.
  if (!offeredFolders(sqlite).some(({ id }) => id === folder.id)) return
  sqlite
    .prepare(
      'INSERT INTO folder_suggestion (document_id, tag_id) VALUES (?, ?)',
    )
    .run(documentId, folder.id)
}
