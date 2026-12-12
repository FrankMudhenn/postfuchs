import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { tempEnvironment } from './fixtures.js'

it('prevents embedding the production interface at direct and client-side routes', async () => {
  const config = {
    ...loadConfig(tempEnvironment()),
    nodeEnv: 'production' as const,
  }
  const webRoot = join(config.dataDir, 'web')
  mkdirSync(webRoot)
  writeFileSync(
    join(webRoot, 'index.html'),
    '<!doctype html><title>PostFuchs-Test</title>',
  )
  writeFileSync(join(webRoot, 'app.js'), '/* Test */')
  const app = buildApp(config, { enabled: false }, { webRoot })
  onTestFinished(() => app.close())

  for (const url of ['/', '/index.html', '/einstellungen/scanner', '/app.js']) {
    for (const method of ['GET', 'HEAD'] as const) {
      const response = await app.inject({
        method,
        url,
        headers: { accept: 'text/html' },
      })
      expect(response.statusCode).toBe(200)
      expect(response.headers['content-security-policy']).toBe(
        "frame-ancestors 'none'",
      )
      expect(response.headers['x-frame-options']).toBe('DENY')
    }
  }
})

it('adds frame protection to production HTTP parser errors', async () => {
  const config = {
    ...loadConfig(tempEnvironment()),
    nodeEnv: 'production' as const,
  }
  const app = buildApp(config, { enabled: false })
  onTestFinished(() => app.close())
  await app.ready()

  let response = ''
  app.server.emit(
    'clientError',
    { code: 'HPE_INVALID_METHOD' },
    {
      writable: true,
      end: (body: string) => {
        response = body
      },
    },
  )
  expect(response).toContain('HTTP/1.1 400 Bad Request\r\n')
  expect(response).toContain(
    "Content-Security-Policy: frame-ancestors 'none'\r\n",
  )
  expect(response).toContain('X-Frame-Options: DENY\r\n')
  expect(JSON.parse(response.split('\r\n\r\n')[1]!).code).toBe('malformed-http')
})

it('adds frame protection to production router errors for page paths', async () => {
  const config = {
    ...loadConfig(tempEnvironment()),
    nodeEnv: 'production' as const,
  }
  const app = buildApp(config, { enabled: false })
  onTestFinished(() => app.close())

  const response = await app.inject({ method: 'GET', url: '/einstellungen/%' })
  expect(response.statusCode).toBe(400)
  expect(response.json().code).toBe('invalid-request')
  expect(response.headers['content-security-policy']).toBe(
    "frame-ancestors 'none'",
  )
  expect(response.headers['x-frame-options']).toBe('DENY')
})
