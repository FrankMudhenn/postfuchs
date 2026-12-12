import {
  documentFolderParamsSchema,
  documentIdParamsSchema,
  fileDocumentResponseSchema,
  fileDocumentSchema,
  fileDocumentsResponseSchema,
  fileDocumentsSchema,
  senderIdParamsSchema,
} from '@postfuchs/shared'
import type { FastifyInstance, FastifyReply } from 'fastify'
import { sendError } from '../api-errors.js'
import type { openDatabase } from '../database.js'
import {
  allowFolderAgain,
  isActiveLetter,
  isFolder,
  markHandFiling,
  refile,
  removeFromFolderByHand,
} from './filing.js'
import { filingRuleOffer } from './queries.js'

type Database = ReturnType<typeof openDatabase>

const invalidFolder = Symbol('invalid folder')
const missingLetter = Symbol('missing letter')

export function registerHandFilingRoutes(
  app: FastifyInstance,
  { sqlite }: Database,
  now: () => Date,
) {
  app.post('/api/documents/:id/folders', (request, reply) => {
    const params = documentIdParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'letter-not-found')
    const body = fileDocumentSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    const { id } = params.data
    const { folderIds } = body.data
    const at = now()
    try {
      const result = sqlite
        .transaction(() => {
          if (!isActiveLetter(sqlite, id)) return null
          const folders = new Set(folderIds)
          for (const folderId of folders)
            if (!isFolder(sqlite, folderId)) throw invalidFolder
          for (const folderId of folders) markHandFiling(sqlite, id, folderId)
          refile(sqlite, at)
          return fileDocumentResponseSchema.parse({
            ruleOffer: filingRuleOffer(sqlite, id, folderIds),
          })
        })
        .immediate()
      if (result === null) return sendError(reply, 404, 'letter-not-found')
      return reply.send(result)
    } catch (error) {
      if (error !== invalidFolder) throw error
      return sendError(reply, 400, 'folder-not-found')
    }
  })

  app.post('/api/folders/file', (request, reply) => {
    const body = fileDocumentsSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    const documentIds = new Set(body.data.documentIds)
    const folderIds = new Set(body.data.folderIds)
    const at = now()
    try {
      const result = sqlite
        .transaction(() => {
          for (const documentId of documentIds)
            if (!isActiveLetter(sqlite, documentId)) throw missingLetter
          for (const folderId of folderIds)
            if (!isFolder(sqlite, folderId)) throw invalidFolder
          for (const documentId of documentIds)
            for (const folderId of folderIds)
              markHandFiling(sqlite, documentId, folderId)
          // Once for all letters: refile() works out every letter anyway.
          refile(sqlite, at)
          return fileDocumentsResponseSchema.parse({ filed: documentIds.size })
        })
        .immediate()
      return reply.send(result)
    } catch (error) {
      if (error === missingLetter)
        return sendError(reply, 404, 'letter-not-found')
      if (error === invalidFolder)
        return sendError(reply, 400, 'folder-not-found')
      throw error
    }
  })

  function changeFolder(
    params: unknown,
    reply: FastifyReply,
    change: typeof removeFromFolderByHand | typeof allowFolderAgain,
  ) {
    const parsed = documentFolderParamsSchema.safeParse(params)
    if (!parsed.success) return sendError(reply, 404, 'letter-not-found')
    const { id, folderId } = parsed.data
    const result = change(sqlite, id, folderId, now())
    if (result === 'not-found') return sendError(reply, 404, 'letter-not-found')
    if (result === 'not-a-folder')
      return sendError(reply, 400, 'folder-not-found')
    return reply.code(204).send()
  }

  app.delete('/api/documents/:id/folders/:folderId', (request, reply) =>
    changeFolder(request.params, reply, removeFromFolderByHand),
  )
  app.post('/api/documents/:id/folders/:folderId/allow', (request, reply) =>
    changeFolder(request.params, reply, allowFolderAgain),
  )

  app.post('/api/senders/:id/folder-rule-declined', (request, reply) => {
    const params = senderIdParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'sender-not-found')
    const { changes } = sqlite
      .prepare(
        `UPDATE sender SET folder_rule_declined_at = coalesce(folder_rule_declined_at, ?)
       WHERE id = ?`,
      )
      .run(now().toISOString(), params.data.id)
    if (changes === 0) return sendError(reply, 404, 'sender-not-found')
    return reply.code(204).send()
  })
}
