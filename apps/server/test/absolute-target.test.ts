import { request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, it, onTestFinished } from 'vitest'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { tempEnvironment } from './fixtures.js'

// HTTP allows the full address as the request target ("absolute form"), and
// the router still finds the /api route. Its answer must not be cacheable
// either.
it('marks API answers as not cacheable when the request names the full address', async () => {
  const app = buildApp(loadConfig(tempEnvironment()), { enabled: false })
  onTestFinished(() => app.close())
  await app.listen({ port: 0, host: '127.0.0.1' })
  const { port } = app.server.address() as AddressInfo

  const answer = await new Promise<{ status?: number; cache?: string }>(
    (resolve, reject) => {
      const sent = request(
        {
          host: '127.0.0.1',
          port,
          method: 'GET',
          path: `http://127.0.0.1:${port}/api/documents`,
          timeout: 5_000,
        },
        (response) => {
          response.resume()
          resolve({
            status: response.statusCode,
            cache: response.headers['cache-control'],
          })
        },
      )
      sent.on('timeout', () => sent.destroy(new Error('Zeitüberschreitung')))
      sent.on('error', reject)
      sent.end()
    },
  )
  expect(answer).toEqual({ status: 401, cache: 'no-store' })
})
