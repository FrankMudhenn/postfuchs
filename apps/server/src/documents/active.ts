// The one place that decides which letters exist for the rest of PostFuchs
// (#81). A letter in the trash keeps every row (tags, case, payments,
// contracts) so that restoring it brings everything back; it must therefore
// be left out wherever letters are read: filing, search, payments, contracts,
// cases, text recognition and analysis.
//
// Read letters and their links only through these table expressions, never
// from the tables themselves. test/trash-guard.test.ts fails for a query that
// reads "document", "payment", "document_tag" or "contract_document"
// directly outside the trash module and the few places listed there.
//
// A database VIEW would be the obvious tool, but SQLite then refuses every
// later rebuild of the "document" table ("error in view"), which migrations
// need; so the expressions live here.
import { isNull } from 'drizzle-orm'
import { QueryBuilder } from 'drizzle-orm/sqlite-core'
import { documents } from '../db/schema.js'

/** Letters not in the trash. Use as a table: `FROM ${activeDocument} d`. */
export const activeDocument =
  '(SELECT * FROM document WHERE deleted_at IS NULL)'

/**
 * Payments that are shown: those of letters not in the trash, and those the
 * user marked as paid, even once the letter is gone. A paid payment stays so
 * that the hint about paying twice keeps working; its letter is then shown
 * as deleted (see payments/queries.ts).
 */
export const visiblePayment = `(SELECT * FROM payment
  WHERE status = 'bezahlt' OR document_id IN (SELECT id FROM document WHERE deleted_at IS NULL))`

/** Tags of letters not in the trash. */
export const activeDocumentTag = `(SELECT * FROM document_tag
  WHERE document_id IN (SELECT id FROM document WHERE deleted_at IS NULL))`

/** Contract links of letters not in the trash. */
export const activeContractDocument = `(SELECT * FROM contract_document
  WHERE document_id IN (SELECT id FROM document WHERE deleted_at IS NULL))`

const builder = new QueryBuilder()

/**
 * Letters not in the trash, for drizzle queries: select from this instead of
 * `documents`. Writes still go to `documents`, by the ID of a letter read here.
 */
export const activeDocuments = builder
  .select()
  .from(documents)
  .where(isNull(documents.deletedAt))
  .as('active_document')

/**
 * Cases, tags and contracts that only letters in the trash belong to are
 * left out as well; those without any letter (e.g. made by hand) stay.
 * `alias` names the row being tested; `column` its column in the letter's
 * table (document.case_id) or link table.
 */
export function shownWithActiveLetters(
  links:
    | { table: 'document'; column: 'case_id' | 'sender_id' }
    | { table: 'document_tag'; column: 'tag_id' }
    | { table: 'contract_document'; column: 'contract_id' },
  outer: string,
) {
  const active =
    links.table === 'document'
      ? activeDocument
      : links.table === 'document_tag'
        ? activeDocumentTag
        : activeContractDocument
  return `(EXISTS (SELECT 1 FROM ${active} x WHERE x.${links.column} = ${outer})
    OR NOT EXISTS (SELECT 1 FROM ${links.table} x WHERE x.${links.column} = ${outer}))`
}

/**
 * Contracts shown: those the user created or touched, and those the analysis
 * created while a letter not in the trash still belongs to them (or none
 * ever did). The rest are the ones deleting their letters for good removes.
 */
export function shownContract(alias: string) {
  return `(${alias}.origin = 'user' OR ${alias}.notes IS NOT NULL
    OR ${alias}.ended_on IS NOT NULL OR ${alias}.user_fields <> '[]'
    OR ${shownWithActiveLetters({ table: 'contract_document', column: 'contract_id' }, `${alias}.id`)})`
}

/**
 * Cases shown: those with a letter not in the trash, those the user made
 * (also while all their letters are in the trash), and those without any
 * letter or payment. A case the analysis made whose letters are all in the
 * trash or deleted (it may keep a paid payment) is not shown.
 */
export function shownCase(alias: string) {
  return `(EXISTS (SELECT 1 FROM ${activeDocument} x WHERE x.case_id = ${alias}.id)
    -- A case the user made stays, also while its letters are in the trash.
    OR ${alias}.origin = 'user'
    OR (NOT EXISTS (SELECT 1 FROM document x WHERE x.case_id = ${alias}.id)
      AND NOT EXISTS (SELECT 1 FROM payment x WHERE x.case_id = ${alias}.id)))`
}

/**
 * The title of a case as shown. The analysis names a case after the subject
 * of a letter; while that letter is in the trash (and no letter not in the
 * trash has the same subject), the subject of another letter of the case
 * stands in, else "Vorgang". Titles the user gave are shown as they are.
 */
export function caseTitleSql(alias: string) {
  return `CASE WHEN ${alias}.origin = 'ai'
      AND EXISTS (SELECT 1 FROM document x WHERE x.case_id = ${alias}.id
        AND x.deleted_at IS NOT NULL AND x.subject = ${alias}.title)
      AND NOT EXISTS (SELECT 1 FROM ${activeDocument} x WHERE x.case_id = ${alias}.id
        AND x.subject = ${alias}.title)
    THEN coalesce((SELECT x.subject FROM ${activeDocument} x
        WHERE x.case_id = ${alias}.id AND x.subject IS NOT NULL
        ORDER BY x.id LIMIT 1), 'Vorgang')
    ELSE ${alias}.title END`
}
