import {
  trashActionResultSchema,
  trashIdsSchema,
  trashListSchema,
  trashPreviewSchema,
  trashPurgeSchema,
} from '@postfuchs/shared'
import type { FastifyInstance } from 'fastify'
import { sendError } from '../api-errors.js'
import type { openDatabase } from '../database.js'
import {
  listTrash,
  moveToTrash,
  previewTrash,
  purgeLetters,
  restoreFromTrash,
} from './trash.js'

type Database = ReturnType<typeof openDatabase>

/**
 * The one place that keeps every route of a single letter away from letters
 * in the trash (#81): reading, correcting, tags, case, contracts, "Erneut
 * versuchen", "Neu analysieren", PDF and page images all answer 404 with
 * this message. Must be registered before those routes.
 */
export function guardLettersInTrash(app: FastifyInstance, database: Database) {
  const trashed = database.sqlite.prepare<[number], number>(
    'SELECT 1 FROM document WHERE id = ? AND deleted_at IS NOT NULL',
  )
  app.addHook('preHandler', async (request, reply) => {
    if (!request.routeOptions.url?.startsWith('/api/documents/:id')) return
    const id = Number((request.params as { id?: string }).id)
    if (!Number.isSafeInteger(id) || id <= 0) return
    if (trashed.pluck().get(id) === 1) return sendError(reply, 404, 'in-trash')
  })
}

export function registerTrashRoutes(
  app: FastifyInstance,
  database: Database,
  options: {
    archiveDir: string
    now: () => Date
    /** Stops the analysis of letters moved into the trash while it runs. */
    onTrashed: (analysing: number[]) => void
  },
) {
  app.get('/api/trash', (_request, reply) =>
    reply.send(
      trashListSchema.parse(listTrash(database.sqlite, options.now())),
    ),
  )

  app.post('/api/trash/preview', (request, reply) => {
    const body = trashIdsSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    return reply.send(
      trashPreviewSchema.parse(previewTrash(database.sqlite, body.data.ids)),
    )
  })

  app.post('/api/trash', (request, reply) => {
    const body = trashIdsSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    // Routes are only reached when signed in (see auth/plugin.ts).
    const result = moveToTrash(
      database,
      body.data.ids,
      request.account!.id,
      options.now(),
    )
    if (result === 'conflict')
      return sendError(reply, 409, 'trash-letters-changed')
    if (result.analysing.length > 0) options.onTrashed(result.analysing)
    request.log.info({ documents: body.data.ids, state: 'trashed' })
    return reply.send(trashActionResultSchema.parse({ count: result.count }))
  })

  app.post('/api/trash/restore', (request, reply) => {
    const body = trashIdsSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    const result = restoreFromTrash(database, body.data.ids)
    if (result === 'conflict')
      return sendError(reply, 409, 'trash-letters-changed')
    request.log.info({ documents: body.data.ids, state: 'restored' })
    return reply.send(trashActionResultSchema.parse(result))
  })

  app.post('/api/trash/purge', async (request, reply) => {
    const body = trashPurgeSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    const result = await purgeLetters(
      database,
      options.archiveDir,
      body.data.ids,
      options.now(),
      request.log,
      body.data.seenAt,
    )
    if (result === 'conflict')
      return sendError(reply, 409, 'trash-letters-changed')
    if (result === 'busy')
      return sendError(reply, 409, 'trash-letter-processing')
    if (result === 'rescanned')
      return sendError(reply, 409, 'trash-letter-rescanned')
    if ('failed' in result) return sendError(reply, 500, 'purge-incomplete')
    return reply.send(trashActionResultSchema.parse(result))
  })
}
