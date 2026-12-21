import {
  questionHistoryDeletedSchema,
  questionHistoryListSchema,
  questionHistoryQuerySchema,
  questionRequestSchema,
  questionResponseSchema,
} from '@postfuchs/shared'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { sendError } from '../api-errors.js'
import { deleteAllHistory, deleteHistoryEntry, listHistory } from './history.js'
import { createInstanceLimit } from './limit.js'
import { askQuestion, type QuestionOptions } from './service.js'

const historyIdSchema = z.strictObject({
  id: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER),
})

/**
 * "Fragen an deine Briefe": one question, one answer; each account keeps
 * its own history and sees only that.
 */
export function registerQuestionRoutes(
  app: FastifyInstance,
  questionOptions: QuestionOptions,
) {
  const options: QuestionOptions = {
    ...questionOptions,
    limit:
      questionOptions.limit ??
      createInstanceLimit(questionOptions.now ?? (() => new Date())),
  }
  const { sqlite } = options.database
  app.post(
    '/api/questions',
    {
      config: {
        // Each question is a paid request to the provider.
        rateLimit: {
          max: 10,
          timeWindow: 60 * 1000,
          keyGenerator: (request) => `questions|${String(request.account?.id)}`,
        },
      },
    },
    async (request, reply) => {
      const body = questionRequestSchema.safeParse(request.body)
      // The fixed message never repeats the question.
      if (!body.success) return sendError(reply, 400, 'invalid-input')
      // A closed connection (the page's cancel button, a closed tab) stops
      // the request to the provider.
      const controller = new AbortController()
      const giveUp = () => {
        if (!reply.raw.writableFinished) controller.abort()
      }
      // The response's connection ended before the answer, or the request
      // stream broke off (reset connection, an aborted test request).
      reply.raw.on('close', giveUp)
      request.raw.on('error', giveUp)
      request.raw.on('aborted', giveUp)
      const outcome = await askQuestion(
        options,
        body.data.question,
        controller.signal,
        request.account!.id,
      )
      if (outcome.error)
        return sendError(reply, outcome.error.status, outcome.error.code)
      return reply.send(questionResponseSchema.parse(outcome.response))
    },
  )

  app.get('/api/questions/history', (request, reply) => {
    const query = questionHistoryQuerySchema.safeParse(request.query)
    if (!query.success) return sendError(reply, 400, 'invalid-input')
    return reply.send(
      questionHistoryListSchema.parse(
        listHistory(sqlite, request.account!.id, query.data),
      ),
    )
  })

  app.delete('/api/questions/history/:id', (request, reply) => {
    const params = historyIdSchema.safeParse(request.params)
    if (!params.success)
      return sendError(reply, 404, 'question-history-not-found')
    // Only the account's own entry: another account's is "not found".
    const deleted = deleteHistoryEntry(
      sqlite,
      request.account!.id,
      params.data.id,
    )
    if (deleted === 0)
      return sendError(reply, 404, 'question-history-not-found')
    return reply.send(questionHistoryDeletedSchema.parse({ deleted }))
  })

  app.delete('/api/questions/history', (request, reply) =>
    reply.send(
      questionHistoryDeletedSchema.parse({
        deleted: deleteAllHistory(sqlite, request.account!.id),
      }),
    ),
  )
}
