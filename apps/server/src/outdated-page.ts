import type { FastifyReply } from 'fastify'
import { sendError } from './api-errors.js'

/**
 * A page loaded before an update may still send a request this server no
 * longer takes, e.g. a settings change that now goes field by field. Pages
 * show this text from the answer, so the user learns what to do.
 */
export function sendOutdatedPage(reply: FastifyReply) {
  return sendError(reply, 409, 'outdated-page')
}

/** Whether a request body carries one of the fields that left this route. */
export function carriesFields(body: unknown, fields: readonly string[]) {
  return (
    typeof body === 'object' &&
    body !== null &&
    fields.some((field) => Object.hasOwn(body, field))
  )
}
