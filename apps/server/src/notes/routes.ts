import {
  followUpChoiceSchema,
  followUpCompleteSchema,
  historyResponseSchema,
  noteCreateSchema,
  noteIdParamsSchema,
  noteUpdateSchema,
  type ApiErrorCode,
} from '@postfuchs/shared'
import type { FastifyInstance, FastifyReply } from 'fastify'
import { sendError } from '../api-errors.js'
import { localToday } from '../calendar.js'
import type { openDatabase } from '../database.js'
import { requestCompaction } from '../trash/trash.js'
import {
  completeFollowUp,
  createNote,
  deleteNote,
  getHistory,
  setFollowUp,
  updateNote,
  type HistoryScope,
} from './queries.js'

type Database = ReturnType<typeof openDatabase>

const messageCodes = {
  'not-found': 'entry-not-found',
  future: 'future-time',
  'follow-up-past': 'follow-up-past',
  'follow-up-far': 'follow-up-far',
  recorded: 'recorded-entry',
  conflict: 'follow-up-done',
  'follow-up-changed': 'follow-up-changed',
  'note-changed': 'note-changed',
} as const

const codes = {
  'not-found': 404,
  future: 400,
  'follow-up-past': 400,
  'follow-up-far': 400,
  recorded: 409,
  conflict: 409,
  'follow-up-changed': 409,
  'note-changed': 409,
} as const

function problem(reply: FastifyReply, result: keyof typeof messageCodes) {
  return sendError(reply, codes[result], messageCodes[result], {
    ...(result === 'note-changed' || result === 'follow-up-changed'
      ? { kind: 'seen-changed' }
      : {}),
  })
}

/**
 * History of cases and letters (#87). Routes are only reached when signed
 * in (see auth/plugin.ts). Nothing here logs the text of an entry.
 */
export function registerNoteRoutes(
  app: FastifyInstance,
  database: Database,
  now: () => Date = () => new Date(),
) {
  const { sqlite } = database

  function history(
    reply: FastifyReply,
    scope: HistoryScope,
    notFound: ApiErrorCode,
  ) {
    const result = getHistory(sqlite, scope, localToday(now()))
    if (!result) return sendError(reply, 404, notFound)
    return reply.send(historyResponseSchema.parse(result))
  }

  app.get('/api/documents/:id/history', (request, reply) => {
    const params = noteIdParamsSchema.safeParse(request.params)
    const notFound = 'letter-not-found'
    if (!params.success) return sendError(reply, 404, notFound)
    return history(reply, { documentId: params.data.id }, notFound)
  })

  app.get('/api/cases/:id/history', (request, reply) => {
    const params = noteIdParamsSchema.safeParse(request.params)
    const notFound = 'case-not-found'
    if (!params.success) return sendError(reply, 404, notFound)
    return history(reply, { caseId: params.data.id }, notFound)
  })

  app.get('/api/payments/:id/history', (request, reply) => {
    const params = noteIdParamsSchema.safeParse(request.params)
    const notFound = 'payment-not-found'
    if (!params.success) return sendError(reply, 404, notFound)
    return history(reply, { paymentId: params.data.id }, notFound)
  })

  app.post('/api/notes', (request, reply) => {
    const body = noteCreateSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    const result = createNote(database, body.data, request.account!.id, now())
    if (typeof result === 'string') {
      if (result === 'not-found')
        return sendError(reply, 404, 'letter-not-found')
      return problem(reply, result)
    }
    return reply.code(201).send(result)
  })

  app.put('/api/notes/:id', (request, reply) => {
    const params = noteIdParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'entry-not-found')
    const body = noteUpdateSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    const result = updateNote(
      database,
      params.data.id,
      body.data,
      request.account!.id,
      now(),
    )
    if (result !== 'ok') return problem(reply, result)
    // The old text leaves the write-ahead log at the next sweep.
    requestCompaction()
    return reply.send({ id: params.data.id })
  })

  app.delete('/api/notes/:id', (request, reply) => {
    const params = noteIdParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'entry-not-found')
    const result = deleteNote(database, params.data.id)
    if (result !== 'ok') return problem(reply, result)
    requestCompaction()
    return reply.send({ id: params.data.id })
  })

  app.put('/api/notes/:id/follow-up', (request, reply) => {
    const params = noteIdParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'entry-not-found')
    const body = followUpChoiceSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    const result = setFollowUp(
      database,
      params.data.id,
      body.data,
      request.account!.id,
      now(),
    )
    if (result !== 'ok') return problem(reply, result)
    return reply.send({ id: params.data.id })
  })

  app.post('/api/notes/:id/follow-up/done', (request, reply) => {
    const params = noteIdParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'entry-not-found')
    const body = followUpCompleteSchema.safeParse(request.body ?? {})
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    const result = completeFollowUp(
      database,
      params.data.id,
      request.account!.id,
      now(),
      body.data.seen,
    )
    if (result !== 'ok') return problem(reply, result)
    return reply.send({ id: params.data.id })
  })
}
