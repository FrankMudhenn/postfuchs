import {
  questionRequestSchema,
  questionResponseSchema,
} from '@postfuchs/shared'
import type { FastifyInstance } from 'fastify'
import { sendError } from '../api-errors.js'
import { askQuestion, type QuestionOptions } from './service.js'

/** "Fragen an deine Briefe": one question, one answer, nothing kept. */
export function registerQuestionRoutes(
  app: FastifyInstance,
  options: QuestionOptions,
) {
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
      const outcome = await askQuestion(options, body.data.question)
      if (outcome.error)
        return sendError(reply, outcome.error.status, outcome.error.code)
      return reply.send(questionResponseSchema.parse(outcome.response))
    },
  )
}
