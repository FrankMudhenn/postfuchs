// The one rule that decides whose text may go to the provider with a
// question. Every query of this module reads letters through
// `eligibleDocument`, and the check right before sending uses it again.
//
// A letter qualifies only if all of this holds:
// - it is not in the trash (activeDocument),
// - it came in normally (source 'scan'): a private letter never leaves
//   the home network, also not after "Doch privat",
// - the provider in use has already analysed it successfully: its content
//   is already there, so a question sends nothing new to a new place. A
//   letter only another provider has seen stays out. A run without a
//   provider is from before #25 and was Anthropic (see analysis/hold.ts).
//   "Successfully" is stricter than `sentToProvider` (documents/queries.ts):
//   a run that failed (also one that failed before sending, file_*, or
//   whose delivery is unclear) does not count; a finished analysis that
//   was discarded afterwards does, as the provider had answered.
// Notes are never part of it: they live in their own table and are never
// read here.
import type { AiProvider } from '@postfuchs/shared'
import type { openDatabase } from '../database.js'
import { activeDocument } from '../documents/active.js'

type Sqlite = ReturnType<typeof openDatabase>['sqlite']

/**
 * Letters whose text may go to the provider named by the parameter
 * `@provider`. Use as a table: `FROM ${eligibleDocument} d`.
 */
export const eligibleDocument = `(SELECT * FROM ${activeDocument} e
  WHERE e.source = 'scan'
    AND EXISTS (SELECT 1 FROM analysis_run r
      WHERE r.document_id = e.id
        AND coalesce(r.provider, 'anthropic') = @provider
        AND (r.outcome = 'complete'
          OR (r.outcome = 'discarded' AND r.error_code IS NULL))))`

/** Of the given letters, those that may go to `provider` right now. */
export function eligibleIds(
  sqlite: Sqlite,
  provider: AiProvider,
  ids: readonly number[],
): Set<number> {
  if (ids.length === 0) return new Set()
  const rows = sqlite
    .prepare<{ provider: AiProvider; ids: string }, number>(
      `SELECT d.id FROM ${eligibleDocument} d
       WHERE d.id IN (SELECT value FROM json_each(@ids))`,
    )
    .pluck()
    .all({ provider, ids: JSON.stringify(ids) })
  return new Set(rows)
}
