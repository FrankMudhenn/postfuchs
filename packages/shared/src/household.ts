import { z } from 'zod'

/**
 * Languages the household can choose for what PostFuchs writes for it
 * (#133): analysis results and calendar entries.
 * Only languages the server can write.
 */
export const householdLanguages = ['de', 'en'] as const
export type HouseholdLanguage = (typeof householdLanguages)[number]
export const householdLanguageSchema = z.enum(householdLanguages)

export const householdSettingsSchema = z.strictObject({
  language: householdLanguageSchema,
})
export type HouseholdSettings = z.infer<typeof householdSettingsSchema>

export const householdSettingsUpdateSchema = householdSettingsSchema
