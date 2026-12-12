import {
  senderDetailSchema,
  senderIbanConfirmSchema,
  senderIdParamsSchema,
  senderListQuerySchema,
  senderListSchema,
  senderMergeSchema,
  senderPairParamsSchema,
  senderReferenceCreateSchema,
  senderReferenceParamsSchema,
  senderSplitResponseSchema,
  senderSplitSchema,
  senderUpdateSchema,
} from '@postfuchs/shared'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { sendError } from '../api-errors.js'
import { z } from 'zod'
import { localToday } from '../calendar.js'
import type { openDatabase } from '../database.js'
import {
  addReference,
  confirmIban,
  dismissSuggestion,
  getSender,
  listSenders,
  mergeSenders,
  removeReference,
  revokeIban,
  splitSender,
  updateSender,
} from './queries.js'

type Database = ReturnType<typeof openDatabase>

const ibanParamsSchema = z.strictObject({
  id: senderIdParamsSchema.shape.id,
  iban: z.string().min(1).max(64),
})

export function registerSenderRoutes(
  app: FastifyInstance,
  database: Database,
  now: () => Date = () => new Date(),
) {
  const { sqlite } = database

  function detail(reply: FastifyReply, id: number) {
    const sender = getSender(sqlite, id, localToday(now()))
    if (!sender) return sendError(reply, 404, 'sender-not-found')
    return reply.send(senderDetailSchema.parse(sender))
  }

  function senderId(request: FastifyRequest) {
    const params = senderIdParamsSchema.safeParse(request.params)
    return params.success ? params.data.id : undefined
  }

  app.get('/api/senders', (request, reply) => {
    const query = senderListQuerySchema.safeParse(request.query)
    if (!query.success) return sendError(reply, 400, 'invalid-input')
    return reply.send(senderListSchema.parse(listSenders(sqlite, query.data)))
  })

  app.get('/api/senders/:id', (request, reply) => {
    const id = senderId(request)
    if (id === undefined) return sendError(reply, 404, 'sender-not-found')
    return detail(reply, id)
  })

  app.patch('/api/senders/:id', (request, reply) => {
    const id = senderId(request)
    if (id === undefined) return sendError(reply, 404, 'sender-not-found')
    const update = senderUpdateSchema.safeParse(request.body)
    if (!update.success) return sendError(reply, 400, 'invalid-input')
    const result = updateSender(sqlite, id, update.data)
    if (result === 'not-found') return sendError(reply, 404, 'sender-not-found')
    if (result === 'invalid-name')
      return sendError(reply, 400, 'sender-name-required')
    if (typeof result === 'object')
      return sendError(reply, 409, 'sender-name-taken', {
        extra: { senderId: result.conflict },
      })
    return detail(reply, id)
  })

  app.post('/api/senders/:id/merge', (request, reply) => {
    const id = senderId(request)
    if (id === undefined) return sendError(reply, 404, 'sender-not-found')
    const body = senderMergeSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    const result = mergeSenders(database, id, body.data.sourceId)
    if (result === 'not-found') return sendError(reply, 404, 'sender-not-found')
    if (result === 'same') return sendError(reply, 400, 'merge-same-sender')
    if (result === 'source-not-found')
      return sendError(reply, 400, 'merge-sender-not-found')
    return detail(reply, id)
  })

  app.post('/api/senders/:id/split', (request, reply) => {
    const id = senderId(request)
    if (id === undefined) return sendError(reply, 404, 'sender-not-found')
    const body = senderSplitSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    const result = splitSender(database, id, body.data.spelling)
    if (result === 'not-found') return sendError(reply, 404, 'sender-not-found')
    if (result === 'main') return sendError(reply, 400, 'main-sender-name')
    if (result === 'unknown-spelling')
      return sendError(reply, 400, 'alias-not-found')
    if ('conflict' in result)
      return sendError(reply, 409, 'alias-taken', {
        extra: { senderId: result.conflict },
      })
    return reply.code(201).send(senderSplitResponseSchema.parse(result))
  })

  app.post('/api/senders/:id/ibans', (request, reply) => {
    const id = senderId(request)
    if (id === undefined) return sendError(reply, 404, 'sender-not-found')
    const body = senderIbanConfirmSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    const result = confirmIban(
      sqlite,
      id,
      body.data.iban,
      request.account!.id,
      now(),
    )
    if (result === 'not-found') return sendError(reply, 404, 'sender-not-found')
    if (result === 'invalid-iban')
      return sendError(reply, 400, 'sender-invalid-iban')
    return detail(reply, id)
  })

  app.delete('/api/senders/:id/ibans/:iban', (request, reply) => {
    const params = ibanParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'sender-not-found')
    const result = revokeIban(sqlite, params.data.id, params.data.iban)
    if (result === 'not-found') return sendError(reply, 404, 'sender-not-found')
    return detail(reply, params.data.id)
  })

  app.post('/api/senders/:id/references', (request, reply) => {
    const id = senderId(request)
    if (id === undefined) return sendError(reply, 404, 'sender-not-found')
    const body = senderReferenceCreateSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    const result = addReference(sqlite, id, body.data.kind, body.data.value)
    if (result === 'not-found') return sendError(reply, 404, 'sender-not-found')
    return detail(reply, id)
  })

  app.delete('/api/senders/:id/references/:referenceId', (request, reply) => {
    const params = senderReferenceParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'sender-not-found')
    removeReference(sqlite, params.data.id, params.data.referenceId)
    return detail(reply, params.data.id)
  })

  app.post(
    '/api/senders/:id/suggestions/:otherId/dismiss',
    (request, reply) => {
      const params = senderPairParamsSchema.safeParse(request.params)
      if (!params.success) return sendError(reply, 404, 'sender-not-found')
      const result = dismissSuggestion(
        sqlite,
        params.data.id,
        params.data.otherId,
      )
      if (result === 'not-found')
        return sendError(reply, 404, 'sender-not-found')
      if (result === 'same') return sendError(reply, 400, 'invalid-input')
      return detail(reply, params.data.id)
    },
  )
}
