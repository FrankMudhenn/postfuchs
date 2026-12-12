import { expect, it, onTestFinished } from 'vitest'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { apiClient } from './api-client.js'
import { tempEnvironment } from './fixtures.js'

it('revokes only the session generation that authorized the logout', async () => {
  const app = buildApp(loadConfig(tempEnvironment()), { enabled: false })
  onTestFinished(() => app.close())
  let markHeld = () => {}
  let release = () => {}
  const held = new Promise<void>((resolve) => (markHeld = resolve))
  const gate = new Promise<void>((resolve) => (release = resolve))
  app.addHook('preHandler', async (request) => {
    if (request.url !== '/api/auth/logout') return
    markHeld()
    await gate
  })
  const currentPassword = 'Erfundenes-Passwort-42'
  const browser = apiClient(app)
  await browser.signUp('anna', currentPassword)
  const late = browser.send('POST', '/api/auth/logout', undefined)
  try {
    await Promise.race([
      held,
      late.then(({ statusCode }) => {
        throw new Error(`Logout completed early with status ${statusCode}.`)
      }),
    ])
    const changed = await browser.send('PUT', '/api/account/password', {
      currentPassword,
      newPassword: 'Erfundenes-Ersatzpasswort-43',
    })
    expect(changed.statusCode).toBe(204)
  } finally {
    release()
  }

  const logout = await late
  expect(logout.statusCode).toBe(204)
  expect(logout.cookies).toEqual([])
  expect((await browser.send('GET', '/api/accounts')).statusCode).toBe(200)
})
