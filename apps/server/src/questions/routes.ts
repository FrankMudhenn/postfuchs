import {
  questionRequestSchema,
  questionResponseSchema,
} from '@postfuchs/shared'
import type { FastifyInstance } from 'fastify'
import { sendError } from '../api-errors.js'
import { createInstanceLimit } from './limit.js'
import { askQuestion, type QuestionOptions } from './service.js'

/** "Fragen an deine Briefe": one question, one answer, nothing kept. */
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
      )
      if (outcome.error)
        return sendError(reply, outcome.error.status, outcome.error.code)
      return reply.send(questionResponseSchema.parse(outcome.response))
    },
  )
}
