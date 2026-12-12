import { z } from 'zod'

/**
 * Where a letter date comes from: read from the letter, read but uncertain,
 * or only the day the letter arrived (no readable date; the analysis then
 * stores that day as the letter date, marked uncertain).
 */
const letterDateStates = ['gelesen', 'unsicher', 'eingang'] as const
export const letterDateStateSchema = z.enum(letterDateStates)
export type LetterDateState = z.infer<typeof letterDateStateSchema>
