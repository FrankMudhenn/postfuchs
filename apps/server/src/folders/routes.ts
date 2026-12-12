import {
  folderCreatedSchema,
  folderCreateSchema,
  folderIdParamsSchema,
  folderNameSchema,
  folderPreviewInputSchema,
  folderRestoreSchema,
  folderUpdateSchema,
  shelfSchema,
  shelfSetUpSchema,
  shelfStarterSchema,
} from '@postfuchs/shared'
import type { FastifyInstance } from 'fastify'
import { sendError } from '../api-errors.js'
import type { openDatabase } from '../database.js'
import {
  dissolveFolder,
  makeFolder,
  restoreFolder,
  updateFolder,
} from './manage.js'
import {
  folderNameTaken,
  isShelfSetUp,
  previewCounts,
  readShelf,
  readShelfStarter,
} from './queries.js'

type Database = ReturnType<typeof openDatabase>

export function registerFolderRoutes(
  app: FastifyInstance,
  { sqlite }: Database,
  now: () => Date,
) {
  app.get('/api/folders', (_request, reply) =>
    reply.send(shelfSchema.parse(readShelf(sqlite))),
  )

  app.post('/api/folders', (request, reply) => {
    const body = folderCreateSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    const id = sqlite
      .transaction(() =>
        folderNameTaken(sqlite, body.data.name)
          ? null
          : makeFolder(sqlite, body.data, now()),
      )
      .immediate()
    if (id === null) return sendError(reply, 409, 'folder-name-taken')
    return reply.code(201).send(folderCreatedSchema.parse({ id }))
  })

  app.post('/api/folders/preview', (request, reply) => {
    const body = folderPreviewInputSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    if (folderNameTaken(sqlite, body.data.name))
      return sendError(reply, 409, 'folder-name-taken')
    const at = now()
    return reply.send(
      previewCounts(sqlite, at, () =>
        makeFolder(
          sqlite,
          { ...body.data, color: 'grau', aiFiling: false },
          at,
        ),
      ),
    )
  })

  app.patch('/api/folders/:id', (request, reply) => {
    const params = folderIdParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'folder-not-found')
    const update = folderUpdateSchema.safeParse(request.body)
    if (!update.success) return sendError(reply, 400, 'invalid-input')
    const { position, ...fields } = update.data
    const result = updateFolder(sqlite, params.data.id, {
      ...fields,
      shelfPosition: position,
    })
    if (result === 'not-found') return sendError(reply, 404, 'folder-not-found')
    if (result === 'name-taken')
      return sendError(reply, 409, 'folder-name-taken')
    return reply.code(204).send()
  })

  app.post('/api/folders/:id/dissolve/preview', (request, reply) => {
    const params = folderIdParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'folder-not-found')
    const at = now()
    let found = false
    const result = previewCounts(sqlite, at, () => {
      found = dissolveFolder(sqlite, params.data.id, at) === 'ok'
    })
    if (!found) return sendError(reply, 404, 'folder-not-found')
    return reply.send(result)
  })

  app.post('/api/folders/:id/dissolve', (request, reply) => {
    const params = folderIdParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'folder-not-found')
    if (dissolveFolder(sqlite, params.data.id, now()) === 'not-found')
      return sendError(reply, 404, 'folder-not-found')
    return reply.code(204).send()
  })

  app.post('/api/folders/:id/restore', (request, reply) => {
    const params = folderIdParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'folder-not-found')
    const body = folderRestoreSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    const { color, aiFiling, position } = body.data
    const result = restoreFolder(
      sqlite,
      params.data.id,
      { color, aiFiling, position },
      now(),
    )
    if (result === 'not-found') return sendError(reply, 404, 'folder-not-found')
    return reply.code(204).send()
  })

  app.get('/api/shelf/starter', (_request, reply) =>
    reply.send(shelfStarterSchema.parse(readShelfStarter(sqlite))),
  )

  app.post('/api/shelf/set-up', (request, reply) => {
    const status = sqlite
      .transaction(() => {
        if (isShelfSetUp(sqlite)) return 409
        const body = shelfSetUpSchema.safeParse(request.body)
        if (!body.success) return 400
        const folders = body.data?.folders ?? []
        // Analysis keywords can be longer than the names a user can enter.
        const existingTag = sqlite
          .prepare('SELECT 1 FROM tag WHERE name = ?')
          .pluck()
        if (
          folders.some(
            ({ name }) =>
              !folderNameSchema.safeParse(name).success &&
              existingTag.get(name) !== 1,
          )
        )
          return 400
        const at = now()
        for (const folder of folders) makeFolder(sqlite, folder, at)
        sqlite
          .prepare(
            `INSERT INTO shelf (id, set_up_at) VALUES (1, ?)
           ON CONFLICT (id) DO UPDATE SET set_up_at = excluded.set_up_at`,
          )
          .run(at.toISOString())
        return 204
      })
      .immediate()
    if (status === 409) return sendError(reply, 409, 'shelf-already-set-up')
    if (status === 400) return sendError(reply, 400, 'invalid-input')
    return reply.code(204).send()
  })
}
