import {
  contractIdParamsSchema,
  scannerAccountCreateSchema,
  scannerAccountUpdateSchema,
  scannerFolders,
  scannerHostKeySchema,
  scannerPasswordUpdateSchema,
  scannerSettingsSchema,
  scannerSettingsUpdateSchema,
} from '@postfuchs/shared'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { sendError } from '../api-errors.js'
import { hashPassword } from '../auth/passwords.js'
import type { openDatabase } from '../database.js'
import type { ScannerStore } from './accounts.js'
import type { ScannerActivity } from './activity.js'
import type { HostKey } from './host-keys.js'

const keyParamsSchema = z.strictObject({
  algorithm: scannerHostKeySchema.shape.algorithm,
})

interface Options {
  store: ScannerStore
  sqlite: ReturnType<typeof openDatabase>['sqlite']
  sessionIsCurrent: (request: FastifyRequest) => boolean
  activity: ScannerActivity
  hostKeys: () => readonly HostKey[]
  legacyAvailable: () => boolean
  /** The receiver's port while it listens, else undefined. */
  listeningPort: () => number | undefined
  /** Ends the connections of an account (disabled, deleted, new password). */
  disconnectAccount: (id: number) => void
  /** Whether the "altbestand" folder is offered (its scan folder is set up). */
  legacyFolder: boolean
}

/**
 * The settings page "Scanner" (#68). Every signed-in account may change it,
 * like the other settings of the household. Passwords are only ever hashed;
 * neither they nor the private host keys appear in a response.
 */
export function registerScannerRoutes(
  app: FastifyInstance,
  {
    store,
    sqlite,
    sessionIsCurrent,
    activity,
    hostKeys,
    legacyAvailable,
    listeningPort,
    disconnectAccount,
    legacyFolder,
  }: Options,
) {
  function accountId(request: FastifyRequest) {
    const id = request.account?.id
    if (id === undefined) throw new Error('Keine Anmeldung.')
    return id
  }

  // Unreadable key files must not take the whole page (and its accounts) down.
  function safeHostKeys() {
    try {
      return hostKeys()
    } catch {
      app.log.error({ code: 'SFTP_HOST_KEY_INVALID' })
      return []
    }
  }

  function sendSettings(reply: FastifyReply) {
    const port = listeningPort()
    return reply.send(
      scannerSettingsSchema.parse({
        running: port !== undefined,
        port: port ?? null,
        folders: scannerFolders.filter(
          (folder) => folder !== 'altbestand' || legacyFolder,
        ),
        hostKeys: safeHostKeys().map(
          ({ algorithm, fingerprint, publicKey }) => ({
            algorithm,
            fingerprint,
            publicKey,
          }),
        ),
        legacyAlgorithms: store.legacyAlgorithms(),
        legacyAvailable: legacyAvailable(),
        accounts: store.list(),
        lastHandshake: activity.lastHandshake(),
      }),
    )
  }

  app.get('/api/scanner', (_request, reply) => sendSettings(reply))

  app.put('/api/scanner', (request, reply) => {
    const body = scannerSettingsUpdateSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    const updated = sqlite
      .transaction(() => {
        if (!sessionIsCurrent(request)) return 'revoked'
        store.setLegacyAlgorithms(
          body.data.legacyAlgorithms,
          accountId(request),
        )
      })
      .immediate()
    if (updated === 'revoked') return sendError(reply, 401, 'sign-in-required')
    return sendSettings(reply)
  })

  app.post('/api/scanner/accounts', async (request, reply) => {
    const body = scannerAccountCreateSchema.safeParse(request.body)
    // The fixed message never repeats the input, so a password cannot come back.
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    const hash = await hashPassword(body.data.password)
    const created = sqlite
      .transaction(() => {
        if (!sessionIsCurrent(request)) return 'revoked'
        return store.create(body.data.username, hash, accountId(request))
      })
      .immediate()
    if (created === 'revoked') return sendError(reply, 401, 'sign-in-required')
    if (!created) return sendError(reply, 409, 'username-taken')
    reply.code(201)
    return sendSettings(reply)
  })

  app.put('/api/scanner/accounts/:id/password', async (request, reply) => {
    const params = contractIdParamsSchema.safeParse(request.params)
    if (!params.success)
      return sendError(reply, 404, 'scanner-account-not-found')
    const body = scannerPasswordUpdateSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    const hash = await hashPassword(body.data.password)
    const updated = sqlite
      .transaction(() => {
        if (!sessionIsCurrent(request)) return 'revoked'
        return store.setPassword(params.data.id, hash)
      })
      .immediate()
    if (updated === 'revoked') return sendError(reply, 401, 'sign-in-required')
    if (!updated) return sendError(reply, 404, 'scanner-account-not-found')
    disconnectAccount(params.data.id)
    return sendSettings(reply)
  })

  app.put('/api/scanner/accounts/:id', (request, reply) => {
    const params = contractIdParamsSchema.safeParse(request.params)
    if (!params.success)
      return sendError(reply, 404, 'scanner-account-not-found')
    const body = scannerAccountUpdateSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    const updated = sqlite
      .transaction(() => {
        if (!sessionIsCurrent(request)) return 'revoked'
        return store.setDisabled(params.data.id, body.data.disabled)
      })
      .immediate()
    if (updated === 'revoked') return sendError(reply, 401, 'sign-in-required')
    if (!updated) return sendError(reply, 404, 'scanner-account-not-found')
    if (body.data.disabled) disconnectAccount(params.data.id)
    return sendSettings(reply)
  })

  app.delete('/api/scanner/accounts/:id', (request, reply) => {
    const params = contractIdParamsSchema.safeParse(request.params)
    if (!params.success)
      return sendError(reply, 404, 'scanner-account-not-found')
    const removed = sqlite
      .transaction(() => {
        if (!sessionIsCurrent(request)) return 'revoked'
        return store.remove(params.data.id)
      })
      .immediate()
    if (removed === 'revoked') return sendError(reply, 401, 'sign-in-required')
    if (!removed) return sendError(reply, 404, 'scanner-account-not-found')
    disconnectAccount(params.data.id)
    return sendSettings(reply)
  })

  // The public key as a file, for scanners that import it (e.g. Brother).
  app.get(
    '/api/scanner/keys/:algorithm',
    { exposeHeadRoute: false },
    (request, reply) => {
      const params = keyParamsSchema.safeParse(request.params)
      if (!params.success) return sendError(reply, 404, 'unknown-host-key')
      const key = safeHostKeys().find(
        ({ algorithm }) => algorithm === params.data.algorithm,
      )
      if (!key) return sendError(reply, 404, 'unknown-host-key')
      return reply
        .header('Content-Type', 'text/plain; charset=utf-8')
        .header(
          'Content-Disposition',
          `attachment; filename="postfuchs-${key.algorithm}.pub"`,
        )
        .send(`${key.publicKey}\n`)
    },
  )
}
