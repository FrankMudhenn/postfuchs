import {
  householdSettingsSchema,
  householdSettingsUpdateSchema,
} from '@postfuchs/shared'
import type { FastifyInstance } from 'fastify'
import { sendError } from '../api-errors.js'
import type { Database } from '../auth/accounts.js'
import { householdLanguage, setHouseholdLanguage } from './household.js'

/**
 * Settings of the whole household (#133). Every signed-in account may
 * change them, like the AI settings. Deliberately apart from those: a
 * change of language neither touches their revision, hold or releases nor
 * wakes the analysis, so it can never send a letter anywhere.
 */
export function registerHouseholdRoutes(
  app: FastifyInstance,
  database: Pick<Database, 'db'>,
) {
  const answer = () =>
    householdSettingsSchema.parse({ language: householdLanguage(database.db) })

  app.get('/api/settings/household', (_request, reply) => reply.send(answer()))

  app.put('/api/settings/household', (request, reply) => {
    const parsed = householdSettingsUpdateSchema.safeParse(request.body)
    if (!parsed.success) return sendError(reply, 400, 'invalid-input')
    setHouseholdLanguage(database.db, parsed.data.language)
    return reply.send(answer())
  })
}
