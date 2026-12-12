import { createCalendarStore, entryUid } from '../caldav/store.js'
import {
  deferResponseSchema,
  taskCreateSchema,
  taskDeferSchema,
  taskIdParamsSchema,
  taskStatusUpdateSchema,
  taskUndeferSchema,
  taskUpdateSchema,
} from '@postfuchs/shared'
import type { FastifyInstance, FastifyReply } from 'fastify'
import { sendError } from '../api-errors.js'
import { atLocalTime } from '../calendar.js'
import type { openDatabase } from '../database.js'
import { householdLanguage } from '../settings/household.js'
import { deferTasks, undeferTasks } from './defer-actions.js'
import { taskCalendarFile } from './ics.js'
import {
  createTask,
  deleteTask,
  isUntouchedLegacy,
  setTaskStatus,
  storedTask,
  taskCalendarLetter,
  updateTask,
} from './queries.js'

type Database = ReturnType<typeof openDatabase>

const messageCodes = {
  'not-found': 'task-not-found',
  'date-past': 'follow-up-past',
  'date-far': 'task-date-far',
  'not-open': 'task-not-open',
  'no-date': 'task-date-missing',
  'follow-up': 'task-from-note',
  conflict: 'task-conflict',
  'task-changed': 'task-changed',
  'deferral-changed': 'deferral-changed',
  'letter-deleted': 'task-letter-deleted',
  'until-past': 'deferral-date-past',
  'until-far': 'deferral-date-far',
} as const
const codes = {
  'not-found': 404,
  'date-past': 400,
  'date-far': 400,
  'not-open': 409,
  'no-date': 409,
  'follow-up': 409,
  conflict: 409,
  'task-changed': 409,
  'deferral-changed': 409,
  'letter-deleted': 409,
  'until-past': 400,
  'until-far': 400,
} as const

function problem(reply: FastifyReply, result: keyof typeof messageCodes) {
  return sendError(reply, codes[result], messageCodes[result], {
    ...(result === 'task-changed' || result === 'deferral-changed'
      ? { kind: 'seen-changed' }
      : {}),
  })
}

/**
 * Tasks (#104). Routes are only reached when signed in (see
 * auth/plugin.ts). Nothing here logs the text of a task.
 */
export function registerTaskRoutes(
  app: FastifyInstance,
  database: Database,
  now: () => Date = () => new Date(),
) {
  app.get('/api/tasks/:id/calendar.ics', (request, reply) => {
    const params = taskIdParamsSchema.safeParse(request.params)
    if (!params.success) return problem(reply, 'not-found')
    const task = storedTask(database.sqlite, params.data.id, {
      includeDeleted: true,
    })
    if (!task) return problem(reply, 'not-found')
    if (
      task.deletedAt !== null ||
      task.status !== 'offen' ||
      isUntouchedLegacy(database.sqlite, task)
    )
      return problem(reply, 'not-open')
    if (task.dueOn === null) return problem(reply, 'no-date')
    const letter = taskCalendarLetter(database.sqlite, task.documentId)
    if (!letter) return problem(reply, 'not-found')

    const { letterPrivate, ...details } = letter
    // A private letter (#151): only the title and when it is due go into a
    // calendar, no sender, letter date or place.
    const shared =
      letterPrivate === 1
        ? { senderName: null, letterDate: null, place: null }
        : details
    const calendar = taskCalendarFile(
      { ...task, ...shared, dueOn: task.dueOn },
      now(),
      (day, time) =>
        atLocalTime(day, Number(time.slice(0, 2)), Number(time.slice(3))),
      // The same UID as the calendar connection (#127) gives the task, so
      // two installations never share one (#160) and a file imported by
      // hand is the same event as the synced one.
      {
        language: householdLanguage(database.db),
        uid: entryUid(
          createCalendarStore(database.sqlite).ensureSettings(now())
            .installationKey,
          task.id,
        ),
      },
    )
    return reply
      .type('text/calendar; charset=utf-8')
      .header('Cache-Control', 'no-store')
      .header(
        'Content-Disposition',
        `attachment; filename="postfuchs-aufgabe-${task.id}.ics"`,
      )
      .send(calendar)
  })

  // Putting tasks off (#116). The days the dialog offers come from
  // GET /api/payments/defer-choices, the same for payments and tasks.
  app.post('/api/tasks/defer', (request, reply) => {
    const body = taskDeferSchema.safeParse(request.body)
    if (!body.success)
      return sendError(
        reply,
        400,
        body.error.issues.some(
          ({ path, code }) => path[0] === 'reason' && code === 'custom',
        )
          ? 'deferral-reason-required'
          : 'invalid-input',
      )
    const result = deferTasks(database, body.data, request.account!.id, now())
    if (typeof result === 'string') return problem(reply, result)
    return reply.send(
      deferResponseSchema.parse({ ids: body.data.ids, ...result }),
    )
  })

  app.post('/api/tasks/undefer', (request, reply) => {
    const body = taskUndeferSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    const result = undeferTasks(database, body.data, now())
    if (result !== 'ok') return problem(reply, result)
    return reply.send({ ids: body.data.ids })
  })

  app.post('/api/tasks', (request, reply) => {
    const body = taskCreateSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    const result = createTask(database, body.data, request.account!.id, now())
    if (typeof result === 'string') {
      if (result === 'not-found')
        return sendError(reply, 404, 'letter-not-found')
      return problem(reply, result)
    }
    return reply.code(201).send(result)
  })

  app.put('/api/tasks/:id', (request, reply) => {
    const params = taskIdParamsSchema.safeParse(request.params)
    if (!params.success) return problem(reply, 'not-found')
    const body = taskUpdateSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    const result = updateTask(
      database,
      params.data.id,
      body.data,
      request.account!.id,
      now(),
    )
    if (result !== 'ok') return problem(reply, result)
    return reply.send({ id: params.data.id })
  })

  app.put('/api/tasks/:id/status', (request, reply) => {
    const params = taskIdParamsSchema.safeParse(request.params)
    if (!params.success) return problem(reply, 'not-found')
    const body = taskStatusUpdateSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    const result = setTaskStatus(
      database,
      params.data.id,
      body.data,
      request.account!.id,
      now(),
    )
    if (result !== 'ok') return problem(reply, result)
    return reply.send({ id: params.data.id })
  })

  app.delete('/api/tasks/:id', (request, reply) => {
    const params = taskIdParamsSchema.safeParse(request.params)
    if (!params.success) return problem(reply, 'not-found')
    const result = deleteTask(
      database,
      params.data.id,
      request.account!.id,
      now(),
    )
    if (result !== 'ok') return problem(reply, result)
    return reply.send({ id: params.data.id })
  })
}
