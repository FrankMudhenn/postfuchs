import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { tempEnvironment } from './fixtures.js'

// Issue #102: every answer names the web build, so an open page notices that
// the server was updated.
function appWithWebRoot(buildFile: string | undefined) {
  const environment = tempEnvironment()
  const webRoot = join(environment.POSTFUCHS_DATA_DIR, '..', 'web')
  mkdirSync(webRoot)
  if (buildFile !== undefined)
    writeFileSync(join(webRoot, 'build.json'), buildFile)
  return buildApp(loadConfig(environment), undefined, { webRoot })
}

it('nennt die Bauversion der Oberfläche in jeder Antwort, auch ohne Anmeldung und bei Fehlern', async () => {
  const app = appWithWebRoot('{"build":"m3k9x2-4f1a2b3c"}')
  try {
    const status = await app.inject({ url: '/api/status' })
    expect(status.statusCode).toBe(200)
    expect(status.headers['x-postfuchs-build']).toBe('m3k9x2-4f1a2b3c')

    const session = await app.inject({ url: '/api/auth/session' })
    expect(session.statusCode).toBe(200)
    expect(session.headers['x-postfuchs-build']).toBe('m3k9x2-4f1a2b3c')

    const protectedRoute = await app.inject({ url: '/api/documents' })
    expect(protectedRoute.statusCode).toBe(401)
    expect(protectedRoute.headers['x-postfuchs-build']).toBe('m3k9x2-4f1a2b3c')

    // Without a CSRF token, the server rejects the write.
    const rejected = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'content-type': 'application/json' },
      payload: '{',
    })
    expect(rejected.statusCode).toBe(403)
    expect(rejected.headers['x-postfuchs-build']).toBe('m3k9x2-4f1a2b3c')
  } finally {
    await app.close()
  }
})

it.each([
  ['ohne gebaute Oberfläche', undefined],
  ['mit kaputter Datei', '{"build":'],
  ['mit unerwartetem Inhalt', '{"build":"<script>"}'],
  ['mit zu langer Kennung', `{"build":"${'a'.repeat(65)}"}`],
])('schickt %s keine Bauversion', async (_case, buildFile) => {
  const app = appWithWebRoot(buildFile)
  try {
    const status = await app.inject({ url: '/api/status' })
    expect(status.statusCode).toBe(200)
    expect(status.headers['x-postfuchs-build']).toBeUndefined()
  } finally {
    await app.close()
  }
})
