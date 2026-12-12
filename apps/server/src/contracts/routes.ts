import {
  contractCreateSchema,
  contractDetailSchema,
  contractIdParamsSchema,
  contractListSchema,
  contractMergeSchema,
  contractUpdateSchema,
} from '@postfuchs/shared'
import type { FastifyInstance, FastifyReply } from 'fastify'
import { sendError } from '../api-errors.js'
import { localToday } from '../calendar.js'
import type { openDatabase } from '../database.js'
import {
  createContract,
  getContract,
  listContracts,
  mergeContracts,
  updateContract,
} from './queries.js'

type Database = ReturnType<typeof openDatabase>

export function registerContractRoutes(
  app: FastifyInstance,
  { sqlite }: Database,
  now: () => Date = () => new Date(),
) {
  function detail(reply: FastifyReply, id: number, code = 200) {
    const contract = getContract(sqlite, id, localToday(now()))
    if (!contract) return sendError(reply, 404, 'contract-not-found')
    return reply.code(code).send(contractDetailSchema.parse(contract))
  }

  app.get('/api/contracts', (_request, reply) =>
    reply.send(contractListSchema.parse(listContracts(sqlite))),
  )

  app.post('/api/contracts', (request, reply) => {
    const body = contractCreateSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    const id = createContract(sqlite, body.data)
    if (id === 'invalid-provider')
      return sendError(reply, 400, 'provider-required')
    return detail(reply, id, 201)
  })

  app.get('/api/contracts/:id', (request, reply) => {
    const params = contractIdParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'contract-not-found')
    return detail(reply, params.data.id)
  })

  app.patch('/api/contracts/:id', (request, reply) => {
    const params = contractIdParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'contract-not-found')
    const update = contractUpdateSchema.safeParse(request.body)
    if (!update.success) return sendError(reply, 400, 'invalid-input')
    const result = updateContract(sqlite, params.data.id, update.data)
    if (result === 'not-found')
      return sendError(reply, 404, 'contract-not-found')
    if (result === 'invalid-provider')
      return sendError(reply, 400, 'provider-required')
    return detail(reply, params.data.id)
  })

  app.post('/api/contracts/:id/merge', (request, reply) => {
    const params = contractIdParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'contract-not-found')
    const body = contractMergeSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    const result = mergeContracts(sqlite, params.data.id, body.data.sourceId)
    if (result === 'not-found')
      return sendError(reply, 404, 'contract-not-found')
    if (result === 'same') return sendError(reply, 400, 'merge-same-contract')
    if (result === 'source-not-found')
      return sendError(reply, 400, 'merge-contract-not-found')
    return detail(reply, params.data.id)
  })
}
