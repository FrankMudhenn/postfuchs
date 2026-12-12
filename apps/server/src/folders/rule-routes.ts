import {
  filingRuleCreatedSchema,
  filingRuleCreateSchema,
  filingRuleListSchema,
  filingRulePreviewInputSchema,
  filingRuleUpdateSchema,
  folderIdParamsSchema,
  type FilingRuleCondition,
  type FilingRuleCreate,
  type FilingRuleUpdate,
} from '@postfuchs/shared'
import type { FastifyInstance, FastifyReply } from 'fastify'
import { sendError } from '../api-errors.js'
import type { openDatabase } from '../database.js'
import { createRule, deleteRule, updateRule } from './manage.js'
import { previewCounts, readFilingRules } from './queries.js'

type Database = ReturnType<typeof openDatabase>
type RuleStatus = ReturnType<typeof updateRule>['status']

function ruleError(
  reply: FastifyReply,
  status: RuleStatus,
  condition?: FilingRuleCondition,
) {
  switch (status) {
    case 'ok':
      return
    case 'duplicate':
      return sendError(reply, 409, 'rule-exists')
    case 'folder-not-found':
      return sendError(reply, 404, 'folder-not-found')
    case 'condition-not-found':
      return sendError(
        reply,
        404,
        condition && 'senderId' in condition
          ? 'sender-not-found'
          : 'contract-not-found',
      )
    case 'not-found':
      return sendError(reply, 404, 'rule-not-found')
  }
}

export function registerFilingRuleRoutes(
  app: FastifyInstance,
  { sqlite }: Database,
  now: () => Date,
) {
  function create({ folderId, ...rule }: FilingRuleCreate, at: Date) {
    return createRule(sqlite, { ...rule, tagId: folderId }, at)
  }

  function update(
    id: number,
    { folderId, ...fields }: FilingRuleUpdate,
    at: Date,
  ) {
    return updateRule(sqlite, id, { ...fields, tagId: folderId }, at)
  }

  app.get('/api/filing-rules', (_request, reply) =>
    reply.send(filingRuleListSchema.parse(readFilingRules(sqlite))),
  )

  app.post('/api/filing-rules', (request, reply) => {
    const body = filingRuleCreateSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    const result = create(body.data, now())
    if (result.status !== 'ok')
      return ruleError(reply, result.status, body.data.condition)
    return reply
      .code(201)
      .send(filingRuleCreatedSchema.parse({ id: result.id }))
  })

  app.patch('/api/filing-rules/:id', (request, reply) => {
    const params = folderIdParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'rule-not-found')
    const body = filingRuleUpdateSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    const result = update(params.data.id, body.data, now())
    return (
      ruleError(reply, result.status, body.data.condition) ??
      reply.code(204).send()
    )
  })

  app.delete('/api/filing-rules/:id', (request, reply) => {
    const params = folderIdParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'rule-not-found')
    const status = deleteRule(sqlite, params.data.id, now())
    return ruleError(reply, status) ?? reply.code(204).send()
  })

  app.post('/api/filing-rules/preview', (request, reply) => {
    const body = filingRulePreviewInputSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    const change = body.data
    const at = now()
    const condition =
      'create' in change
        ? change.create.condition
        : 'update' in change
          ? change.update.condition
          : undefined
    let status: RuleStatus = 'ok'
    const result = previewCounts(sqlite, at, () => {
      if ('create' in change) status = create(change.create, at).status
      else if ('update' in change) {
        const { id, ...fields } = change.update
        status = update(id, fields, at).status
      } else status = deleteRule(sqlite, change.delete.id, at)
    })
    return ruleError(reply, status, condition) ?? reply.send(result)
  })
}
