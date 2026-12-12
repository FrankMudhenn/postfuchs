import {
  backupCertificateConfirmSchema,
  backupCertificateFetchSchema,
  backupCertificateSchema,
  backupCheckResultSchema,
  backupHostKeyConfirmSchema,
  backupHostKeySchema,
  backupIssueErrorCode,
  backupPasswordMaxLength,
  backupSettingsPatchSchema,
  backupSettingsUpdateSchema,
  backupStatusSchema,
  type ApiErrorCode,
  type ApiErrorParams,
} from '@postfuchs/shared'
import { carriesFields, sendOutdatedPage } from '../outdated-page.js'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { sendError } from '../api-errors.js'
import { BackupSettingsError, type BackupService } from './service.js'
import { BackupError } from './target.js'

const validationErrorParams: Partial<Record<ApiErrorCode, ApiErrorParams>> = {
  'backup-password-invalid': { maxLength: backupPasswordMaxLength },
}

/**
 * The page "Speicher und Sicherung" (#69). Every signed-in account may
 * change it, like the other settings of the household. The NAS password is
 * never part of a response; the bodies of these requests are never logged.
 */
export function registerBackupRoutes(
  app: FastifyInstance,
  service: BackupService,
) {
  function accountId(request: FastifyRequest) {
    const id = request.account?.id
    if (id === undefined) throw new Error('Keine Anmeldung.')
    return id
  }
  const sendStatus = () => backupStatusSchema.parse(service.status())

  app.get('/api/backup', { exposeHeadRoute: false }, (_request, reply) =>
    reply.send(sendStatus()),
  )

  app.route({
    method: ['PUT', 'PATCH'],
    url: '/api/backup/settings',
    async handler(request, reply) {
      const schema =
        request.method === 'PATCH'
          ? backupSettingsPatchSchema
          : backupSettingsUpdateSchema
      const body = schema.safeParse(request.body)
      if (!body.success) {
        // Instant settings left this route; a page from before says so.
        if (
          request.method === 'PUT' &&
          carriesFields(
            request.body,
            Object.keys(backupSettingsPatchSchema.shape),
          )
        )
          return sendOutdatedPage(reply)
        // Only the explanations written for these fields, never zod's own.
        const first = body.error.issues[0]
        const code =
          (first?.code === 'invalid_format' ||
          first?.code === 'custom' ||
          (first?.code === 'too_small' && first.origin === 'string')
            ? backupIssueErrorCode(first.message)
            : undefined) ?? 'invalid-input'
        return sendError(reply, 400, code, {
          params: validationErrorParams[code],
        })
      }
      try {
        await service.updateSettings(body.data, accountId(request))
      } catch (error) {
        if (error instanceof BackupSettingsError)
          return sendError(reply, 409, error.code, { params: error.params })
        throw error
      }
      return reply.send(sendStatus())
    },
  })

  app.post('/api/backup/host-key/fetch', async (_request, reply) => {
    try {
      return reply.send(backupHostKeySchema.parse(await service.fetchHostKey()))
    } catch (error) {
      if (!(error instanceof BackupError)) throw error
      return sendError(
        reply,
        502,
        error.kind === 'not-configured'
          ? 'backup-host-not-configured'
          : error.kind === 'not-home-network'
            ? 'backup-host-outside-home-network'
            : error.kind === 'negotiation-failed'
              ? 'backup-negotiation-failed'
              : 'backup-ssh-unreachable',
        { extra: { errorKind: error.kind } },
      )
    }
  })

  app.post('/api/backup/host-key/confirm', (request, reply) => {
    const body = backupHostKeyConfirmSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    if (!service.confirmHostKey(body.data.fingerprint, accountId(request)))
      return sendError(reply, 409, 'host-key-changed')
    return reply.send(sendStatus())
  })

  app.post('/api/backup/certificate/fetch', async (request, reply) => {
    const body = backupCertificateFetchSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    try {
      const certificate = await service.fetchCertificate(body.data.target)
      return reply.send(backupCertificateSchema.parse(certificate))
    } catch (error) {
      if (!(error instanceof BackupError)) throw error
      return sendError(
        reply,
        502,
        error.kind === 'not-configured'
          ? 'backup-tls-not-configured'
          : error.kind === 'not-home-network'
            ? 'backup-host-outside-home-network'
            : error.kind === 'encryption-unavailable' &&
                body.data.target === 'ftp'
              ? 'ftps-unavailable'
              : 'backup-tls-unreachable',
        { extra: { errorKind: error.kind } },
      )
    }
  })

  app.post('/api/backup/certificate/confirm', async (request, reply) => {
    const body = backupCertificateConfirmSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    const { target, fingerprint } = body.data
    if (
      !(await service.confirmCertificate(
        target,
        fingerprint,
        accountId(request),
      ))
    )
      return sendError(reply, 409, 'certificate-changed')
    return reply.send(sendStatus())
  })

  app.post('/api/backup/check', async (_request, reply) =>
    reply.send(backupCheckResultSchema.parse(await service.check())),
  )

  app.post('/api/backup/run', (_request, reply) => {
    const result = service.runNow()
    if (result === 'running') return sendError(reply, 409, 'backup-running')
    if (result === 'not-configured')
      return sendError(reply, 409, 'backup-incomplete')
    return reply.code(202).send(sendStatus())
  })
}
