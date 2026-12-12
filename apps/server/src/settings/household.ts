import {
  householdLanguageSchema,
  type HouseholdLanguage,
} from '@postfuchs/shared'
import { eq } from 'drizzle-orm'
import type { Database } from '../auth/accounts.js'
import { householdSettings } from '../db/schema.js'

type Db = Database['db']

/**
 * The language of the household; German until someone chooses another, and
 * for a stored value this version does not know.
 */
export function householdLanguage(db: Db): HouseholdLanguage {
  const stored = db
    .select({ language: householdSettings.language })
    .from(householdSettings)
    .where(eq(householdSettings.id, 1))
    .get()?.language
  const known = householdLanguageSchema.safeParse(stored)
  return known.success ? known.data : 'de'
}

/**
 * Stores the language of the household. It changes nothing else: no letter,
 * no analysis state, no AI setting, hold or release, and it sends nothing.
 */
export function setHouseholdLanguage(db: Db, language: HouseholdLanguage) {
  db.insert(householdSettings)
    .values({ id: 1, language })
    .onConflictDoUpdate({ target: householdSettings.id, set: { language } })
    .run()
}
