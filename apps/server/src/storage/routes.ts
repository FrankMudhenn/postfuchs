import { storageStatusSchema } from '@postfuchs/shared'
import type { FastifyInstance } from 'fastify'
import type { Storage } from './space.js'

/** Free space and growth for the page "Speicher und Sicherung" (#69). */
export function registerStorageRoutes(app: FastifyInstance, storage: Storage) {
  app.get('/api/storage', { exposeHeadRoute: false }, async (_request, reply) =>
    reply.send(storageStatusSchema.parse(await storage.status())),
  )
}
