import {
  crossedReminderOpenSchema,
  documentIdParamsSchema,
  maxPaymentBatch,
  paymentCreateSchema,
  paymentUpdateSchema,
  paymentRemoveSchema,
  remainderWithdrawSchema,
  paymentChangeResponseSchema,
  paymentDeferChoicesSchema,
  paymentDeferResponseSchema,
  paymentDeferSchema,
  paymentUndeferSchema,
  paymentDetailSchema,
  paymentIdParamsSchema,
  paymentListQuerySchema,
  paymentListResponseSchema,
  paymentOpenLegacySchema,
  paymentReopenSchema,
  paymentSettleResponseSchema,
  paymentSettleSchema,
  remainderConfirmSchema,
  transferAssignSchema,
  transferCreateResponseSchema,
  transferCreateSchema,
  transferDetailSchema,
  transferIdParamsSchema,
  transferUndoResponseSchema,
  transferUndoSchema,
  type ApiErrorCode,
} from '@postfuchs/shared'
import type { FastifyInstance, FastifyReply } from 'fastify'
import { sendError } from '../api-errors.js'
import { localToday } from '../calendar.js'
import type { openDatabase } from '../database.js'
import { activeDocument, visiblePayment } from '../documents/active.js'
import {
  crossedReminderOfCase,
  dismissCrossedHint,
  openCrossedReminder,
  restoreCrossedHint,
  undoCrossedOpening,
} from './crossed.js'
import {
  confirmRemainder,
  crossedHintResponses,
  getPaymentWithHistory,
  listCrossedHintResponses,
  listPayments,
  openLegacyPayments,
  paymentHistory,
  reopenPayments,
  settlePayments,
  withdrawRemainder,
} from './queries.js'
import { deferPayments, undeferPayments } from './deferrals.js'
import { deferChoices } from '../deferral.js'
import { createLetterPayment, deletePayment, updatePayment } from './manual.js'
import {
  assignToTransfer,
  createTransfer,
  getTransfer,
  undoTransfer,
} from './transfers.js'

type Database = ReturnType<typeof openDatabase>

/** The error code for invalid payment input: the IBAN gets its own. */
function inputErrorCode(issues: { path: PropertyKey[] }[]): ApiErrorCode {
  return issues.some(({ path }) => path[0] === 'iban')
    ? 'invalid-iban'
    : 'invalid-input'
}

/** PostFuchs never pays anything; these routes only record what the user did. */
export function registerPaymentRoutes(
  app: FastifyInstance,
  database: Database,
  now: () => Date = () => new Date(),
  analysisReady: () => boolean = () => true,
) {
  const { sqlite } = database

  app.get('/api/payments', (request, reply) => {
    const query = paymentListQuerySchema.safeParse(request.query)
    if (!query.success) return sendError(reply, 400, 'invalid-input')
    const history = paymentHistory(sqlite, query.data.ansicht)
    const list = listPayments(
      sqlite,
      query.data,
      localToday(now()),
      analysisReady(),
      history,
    )
    return reply.send(
      paymentListResponseSchema.parse({
        ...list,
        crossedHints:
          query.data.ansicht === 'erledigt'
            ? []
            : listCrossedHintResponses(database, history),
      }),
    )
  })

  // Putting payments off (#88): the days the dialog offers, counted here.
  app.get('/api/payments/defer-choices', (_request, reply) =>
    reply.send(paymentDeferChoicesSchema.parse(deferChoices(now()))),
  )

  app.post('/api/payments/defer', (request, reply) => {
    const body = paymentDeferSchema.safeParse(request.body)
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
    const result = deferPayments(
      database,
      body.data,
      request.account!.id,
      now(),
    )
    if (result === 'until-past')
      return sendError(reply, 400, 'deferral-date-past')
    if (result === 'until-far')
      return sendError(reply, 400, 'deferral-date-far')
    if (result === 'conflict') return sendError(reply, 409, 'changed-meanwhile')
    if (result === 'deferral-changed')
      return sendError(reply, 409, 'deferral-changed', { kind: 'seen-changed' })
    if (result === 'letter-deleted')
      return sendError(reply, 409, 'letter-deleted')
    return reply.send(
      paymentDeferResponseSchema.parse({ ids: body.data.ids, ...result }),
    )
  })

  app.post('/api/payments/undefer', (request, reply) => {
    const body = paymentUndeferSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    const result = undeferPayments(database, body.data, now())
    if (result === 'conflict') return sendError(reply, 409, 'changed-meanwhile')
    if (result === 'letter-deleted')
      return sendError(reply, 409, 'letter-deleted')
    return reply.send({ ids: body.data.ids })
  })

  app.get('/api/payments/:id', (request, reply) => {
    const params = paymentIdParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'payment-not-found')
    const detail = getPaymentWithHistory(
      sqlite,
      params.data.id,
      localToday(now()),
    )
    if (!detail) return sendError(reply, 404, 'payment-not-found')
    const { payment, history } = detail
    const hint =
      payment.status === 'bezahlt'
        ? database.db.transaction((tx) =>
            crossedReminderOfCase(tx, payment.caseId, payment.currency),
          )
        : null
    const crossedHint =
      hint && !hint.dismissed && hint.paid.some(({ id }) => id === payment.id)
        ? (crossedHintResponses(sqlite, [hint], history)[0] ?? null)
        : null
    return reply.send(paymentDetailSchema.parse({ ...payment, crossedHint }))
  })

  // Payments by hand (#118).
  app.post('/api/documents/:id/payment', (request, reply) => {
    const params = documentIdParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'letter-not-found')
    const body = paymentCreateSchema.safeParse(request.body)
    if (!body.success)
      return sendError(reply, 400, inputErrorCode(body.error.issues))
    const result = createLetterPayment(database, params.data.id, body.data, {
      accountId: request.account!.id,
      now: now(),
    })
    if (result === 'not-found') return sendError(reply, 404, 'letter-not-found')
    if (result === 'exists') return sendError(reply, 409, 'payment-exists')
    return reply.code(201).send({ id: result.id })
  })

  app.put('/api/payments/:id', (request, reply) => {
    const params = paymentIdParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'payment-not-found')
    const body = paymentUpdateSchema.safeParse(request.body)
    if (!body.success)
      return sendError(reply, 400, inputErrorCode(body.error.issues))
    const result = updatePayment(
      database,
      params.data.id,
      body.data,
      localToday(now()),
      { accountId: request.account!.id, now: now() },
    )
    if (result === 'not-found')
      return sendError(reply, 404, 'payment-not-found')
    if (result === 'letter-deleted')
      return sendError(reply, 409, 'letter-deleted')
    if (result === 'settled') return sendError(reply, 409, 'payment-settled')
    if (result === 'invalid') return sendError(reply, 400, 'invalid-input')
    if (result === 'changed') return sendError(reply, 409, 'payment-changed')
    return reply.code(204).send()
  })

  app.delete('/api/payments/:id', (request, reply) => {
    const params = paymentIdParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'payment-not-found')
    const body = paymentRemoveSchema.safeParse(request.body)
    if (
      !body.success &&
      request.body !== undefined &&
      !body.error.issues.every(({ path }) => path[0] === 'stamp')
    )
      return sendError(reply, 400, 'invalid-input')
    const result = deletePayment(
      database,
      params.data.id,
      {
        accountId: request.account!.id,
        now: now(),
      },
      body.data?.stamp,
    )
    if (result === 'not-found')
      return sendError(reply, 404, 'payment-not-found')
    if (result === 'letter-deleted')
      return sendError(reply, 409, 'letter-deleted', { kind: 'seen-changed' })
    if (result === 'settled')
      return sendError(reply, 409, 'payment-settled', { kind: 'seen-changed' })
    if (result === 'changed')
      return sendError(reply, 409, 'payment-changed', { kind: 'seen-changed' })
    return reply.code(204).send()
  })

  app.post('/api/payments/settle', (request, reply) => {
    const body = paymentSettleSchema.safeParse(request.body)
    if (!body.success) {
      if (
        body.error.issues.some(
          ({ path }) => path[0] === 'expected' && path.length > 1,
        )
      )
        return sendError(reply, 409, 'changed-meanwhile', {
          kind: 'seen-changed',
        })
      if (body.error.issues.some(({ path }) => path[0] === 'expected'))
        return sendError(reply, 400, 'payment-state-required')
      return sendError(reply, 400, 'invalid-input')
    }
    if (body.data.paidAt !== null && body.data.paidAt > localToday(now()))
      return sendError(reply, 400, 'future-payment-date')
    // Routes are only reached when signed in (see auth/plugin.ts).
    const result = settlePayments(
      database,
      body.data,
      request.account!.id,
      now(),
    )
    if (result === 'conflict')
      return sendError(reply, 409, 'changed-meanwhile', {
        kind: 'seen-changed',
      })
    if (result === 'letter-deleted')
      return sendError(reply, 409, 'letter-deleted', { kind: 'seen-changed' })
    if (result === 'not-one-payee')
      return sendError(reply, 409, 'different-payees', { kind: 'seen-changed' })
    return reply.send(
      paymentSettleResponseSchema.parse({
        ids: body.data.ids,
        settledAt: result.settledAt,
        transferId: result.transferId,
      }),
    )
  })

  // Transfers (#93): a collective payment or a payment without a letter.
  app.get('/api/transfers/:id', (request, reply) => {
    const params = transferIdParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'transfer-not-found')
    const transfer = getTransfer(sqlite, params.data.id)
    if (!transfer) return sendError(reply, 404, 'transfer-not-found')
    return reply.send(transferDetailSchema.parse(transfer))
  })

  app.post('/api/transfers', (request, reply) => {
    const body = transferCreateSchema.safeParse(request.body)
    if (!body.success) {
      if (
        typeof request.body === 'object' &&
        request.body !== null &&
        !Object.hasOwn(request.body, 'requestId') &&
        body.error.issues.length === 1 &&
        body.error.issues[0]?.path[0] === 'requestId'
      )
        return sendError(reply, 409, 'transfer-page-outdated', {
          kind: 'seen-changed',
        })
      return sendError(reply, 400, 'invalid-input')
    }
    if (body.data.paidAt !== null && body.data.paidAt > localToday(now()))
      return sendError(reply, 400, 'future-payment-date')
    const result = createTransfer(
      database,
      body.data,
      request.account!.id,
      now(),
    )
    if (result === 'sender-not-found')
      return sendError(reply, 404, 'sender-not-found')
    if (result === 'request-conflict')
      return sendError(reply, 409, 'transfer-changed', { kind: 'seen-changed' })
    if (result === 'request-undone')
      return sendError(reply, 409, 'transfer-undone', { kind: 'seen-changed' })
    return reply.send(transferCreateResponseSchema.parse(result))
  })

  app.post('/api/transfers/:id/undo', (request, reply) => {
    const params = transferIdParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'transfer-not-found')
    const body = transferUndoSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    const result = undoTransfer(
      database,
      params.data.id,
      body.data.paymentIds,
      request.account!.id,
      now(),
    )
    if (result === 'not-found')
      return sendError(reply, 404, 'transfer-not-found')
    if (result === 'conflict') return sendError(reply, 409, 'changed-meanwhile')
    if (result === 'letter-deleted')
      return sendError(reply, 409, 'transfer-letter-deleted')
    return reply.send(transferUndoResponseSchema.parse(result))
  })

  app.post('/api/transfers/:id/payments', (request, reply) => {
    const params = transferIdParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'transfer-not-found')
    const body = transferAssignSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    const result = assignToTransfer(
      database,
      params.data.id,
      body.data.paymentId,
      body.data.stamp,
      body.data.unassignedCents,
      request.account!.id,
      now(),
    )
    if (result === 'not-found')
      return sendError(reply, 404, 'transfer-or-payment-not-found')
    if (result === 'conflict')
      return sendError(reply, 409, 'changed-meanwhile', {
        kind: 'seen-changed',
      })
    if (result === 'not-one-payee')
      return sendError(reply, 409, 'different-payees')
    if (result === 'full')
      return sendError(reply, 409, 'transfer-full', {
        params: { maxPayments: maxPaymentBatch },
      })
    return reply.send({ id: params.data.id })
  })

  // Payments from "Altbestand" (#15) are not open until the user opens them.
  app.post('/api/payments/open-legacy', (request, reply) => {
    const body = paymentOpenLegacySchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    const result = openLegacyPayments(database, body.data.ids, now())
    if (result === 'conflict') return sendError(reply, 409, 'changed-meanwhile')
    if (result === 'letter-deleted')
      return sendError(reply, 409, 'letter-deleted')
    return reply.send(
      paymentChangeResponseSchema.parse({
        ids: body.data.ids,
        superseded: result.superseded,
      }),
    )
  })

  app.post('/api/payments/reopen', (request, reply) => {
    const body = paymentReopenSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    const result = reopenPayments(
      database,
      body.data.ids,
      body.data.settledAt,
      {
        accountId: request.account!.id,
        now: now(),
      },
    )
    if (result === 'conflict') return sendError(reply, 409, 'changed-meanwhile')
    if (result === 'letter-deleted')
      return sendError(reply, 409, 'letter-deleted')
    return reply.send(
      paymentChangeResponseSchema.parse({
        ids: body.data.ids,
        superseded: result.superseded,
      }),
    )
  })

  // A reminder after a payment (#35): the user confirms the suggested
  // remainder, or withdraws the confirmation.
  app.post('/api/payments/:id/remainder', (request, reply) => {
    const params = paymentIdParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'payment-not-found')
    const body = remainderConfirmSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    const result = confirmRemainder(
      database,
      params.data.id,
      body.data.remainderCents,
      body.data.basisCents,
      request.account!.id,
      now(),
    )
    if (result === 'not-found')
      return sendError(reply, 404, 'payment-not-found')
    if (result === 'conflict') return sendError(reply, 409, 'remainder-changed')
    return reply.send({ id: params.data.id })
  })

  app.delete('/api/payments/:id/remainder', (request, reply) => {
    const params = paymentIdParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'payment-not-found')
    const body = remainderWithdrawSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    const result = withdrawRemainder(
      database,
      params.data.id,
      body.data.stamp,
      now(),
    )
    if (result === 'not-found')
      return sendError(reply, 404, 'payment-not-found')
    if (result === 'conflict')
      return sendError(reply, 409, 'remainder-changed', {
        kind: 'seen-changed',
      })
    return reply.send({ id: params.data.id })
  })

  const activePayment = sqlite.prepare<[number]>(
    `SELECT 1 FROM ${visiblePayment} p
     JOIN ${activeDocument} d ON d.id = p.document_id
     WHERE p.id = ?`,
  )
  function changeCrossedReminder(
    reply: FastifyReply,
    id: number,
    change: () => 'ok' | 'conflict',
  ) {
    const result = sqlite
      .transaction(() => (activePayment.get(id) ? change() : 'not-found'))
      .immediate()
    if (result === 'not-found')
      return sendError(reply, 404, 'payment-not-found')
    if (result === 'conflict')
      return sendError(reply, 409, 'crossed-changed', { kind: 'seen-changed' })
    return reply.send({ id })
  }

  app.post('/api/payments/:id/crossed', (request, reply) => {
    const params = paymentIdParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'payment-not-found')
    const body = crossedReminderOpenSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    const { id } = params.data
    return changeCrossedReminder(reply, id, () =>
      openCrossedReminder(database, id, body.data, request.account!.id, now()),
    )
  })

  app.delete('/api/payments/:id/crossed', (request, reply) => {
    const params = paymentIdParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'payment-not-found')
    const { id } = params.data
    return changeCrossedReminder(reply, id, () =>
      undoCrossedOpening(database, id),
    )
  })

  app.post('/api/payments/:id/crossed/dismiss', (request, reply) => {
    const params = paymentIdParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'payment-not-found')
    // "Erledigt" checks what the hint showed, as "Restbetrag öffnen" does.
    const body = crossedReminderOpenSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    const { id } = params.data
    return changeCrossedReminder(reply, id, () =>
      dismissCrossedHint(database, id, body.data, now()),
    )
  })

  app.delete('/api/payments/:id/crossed/dismiss', (request, reply) => {
    const params = paymentIdParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'payment-not-found')
    const { id } = params.data
    return changeCrossedReminder(reply, id, () =>
      restoreCrossedHint(database, id),
    )
  })
}
