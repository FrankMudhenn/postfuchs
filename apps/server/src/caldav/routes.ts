import {
  calendarIssueErrorCode,
  calendarSettingsPatchSchema,
  calendarSettingsUpdateSchema,
  calendarStatusSchema,
  calendarTestResultSchema,
  calendarTestSchema,
  type ApiErrorCode,
} from '@postfuchs/shared'
import { carriesFields, sendOutdatedPage } from '../outdated-page.js'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { ZodError } from 'zod'
import { sendError } from '../api-errors.js'
import { CalendarSettingsError, type CalendarService } from './service.js'

const settingsErrorCodes = {
  'address-invalid': 'calendar-address-invalid',
  'needs-calendar': 'calendar-required',
  'needs-password': 'calendar-password-required',
  'old-entries': 'calendar-old-entries',
  removing: 'calendar-removing',
} as const satisfies Record<string, ApiErrorCode>

function accountId(request: FastifyRequest) {
  const id = request.account?.id
  if (id === undefined) throw new Error('Keine Anmeldung.')
  return id
}

function invalidInput(reply: FastifyReply, error: ZodError) {
  const first = error.issues[0]
  return sendError(
    reply,
    400,
    (first?.code === 'custom'
      ? calendarIssueErrorCode(first.message)
      : undefined) ?? 'invalid-input',
  )
}

function settingsError(reply: FastifyReply, error: unknown) {
  if (!(error instanceof CalendarSettingsError)) throw error
  const { reason } = error
  switch (reason) {
    case 'address-invalid':
    case 'needs-calendar':
    case 'needs-password':
    case 'old-entries':
    case 'removing':
      return sendError(
        reply,
        reason === 'address-invalid' ? 400 : 409,
        settingsErrorCodes[reason],
        { extra: { reason } },
      )
    default:
      throw error
  }
}

export function registerCalendarRoutes(
  app: FastifyInstance,
  service: CalendarService,
) {
  const sendStatus = () => calendarStatusSchema.parse(service.status())

  app.get('/api/calendar', { exposeHeadRoute: false }, (_request, reply) =>
    reply.send(sendStatus()),
  )

  app.route({
    method: ['PUT', 'PATCH'],
    url: '/api/calendar/settings',
    handler(request, reply) {
      const schema =
        request.method === 'PATCH'
          ? calendarSettingsPatchSchema
          : calendarSettingsUpdateSchema
      const body = schema.safeParse(request.body)
      if (!body.success) {
        // Instant settings left this route; a page from before says so.
        if (
          request.method === 'PUT' &&
          carriesFields(
            request.body,
            Object.keys(calendarSettingsPatchSchema.shape),
          )
        )
          return sendOutdatedPage(reply)
        return invalidInput(reply, body.error)
      }
      try {
        service.save(body.data, accountId(request))
      } catch (error) {
        return settingsError(reply, error)
      }
      return reply.send(sendStatus())
    },
  })

  app.post(
    '/api/calendar/test',
    {
      config: {
        rateLimit: {
          max: 10,
          timeWindow: '1 minute',
          keyGenerator: (request) => String(request.account?.id),
        },
      },
    },
    async (request, reply) => {
      const body = calendarTestSchema.safeParse(request.body)
      if (!body.success) {
        if (carriesFields(request.body, ['allowHomeNetwork']))
          return sendOutdatedPage(reply)
        return invalidInput(reply, body.error)
      }
      try {
        return reply.send(
          calendarTestResultSchema.parse(await service.test(body.data)),
        )
      } catch (error) {
        if (
          error instanceof CalendarSettingsError &&
          error.reason === 'needs-password'
        )
          return sendError(reply, 400, settingsErrorCodes['needs-password'], {
            extra: { reason: error.reason },
          })
        throw error
      }
    },
  )

  app.post('/api/calendar/remove-all', (request, reply) => {
    try {
      void service.removeAll(accountId(request))
    } catch (error) {
      return settingsError(reply, error)
    }
    return reply.code(202).send(sendStatus())
  })

  app.post('/api/calendar/sync', (_request, reply) => {
    void service.syncNow(true)
    return reply.code(202).send(sendStatus())
  })
}
