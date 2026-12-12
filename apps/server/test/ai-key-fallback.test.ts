import { aiSettingsSchema } from '@postfuchs/shared'
import { expect, it, onTestFinished } from 'vitest'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import { aiProviderSettings } from '../src/db/schema.js'
import { apiClient } from './api-client.js'
import { anthropicModel, fakeAnthropic } from './fake-anthropic.js'
import { tempEnvironment } from './fixtures.js'

const environmentKey = 'sk-ant-umgebung-erfunden-Ulme3Espe5-7G8H'

// A stored key value that is present but empty (e.g. after a faulty restore)
// is a stored key that cannot be read: the analysis rests instead of quietly
// sending letters with ANTHROPIC_API_KEY.
it('does not fall back to ANTHROPIC_API_KEY when the stored key value is empty', async () => {
  const config = loadConfig({
    ...tempEnvironment(),
    ANTHROPIC_API_KEY: environmentKey,
  })
  const { db, sqlite } = openDatabase(config.dataDir)
  db.insert(aiProviderSettings)
    .values({ provider: 'anthropic', encryptedKey: '', keyHint: '7G8H' })
    .run()
  sqlite.close()

  const fake = fakeAnthropic(anthropicModel('claude-opus-5-5'))
  const app = buildApp(
    config,
    { enabled: false },
    { analysis: { fetch: fake.fetch, start: false } },
  )
  onTestFinished(() => app.close())
  const client = apiClient(app)
  await client.signUp('Ida.Test', 'synthetic-fallback-password-1')

  const settings = aiSettingsSchema.parse(
    (await client.send('GET', '/api/settings/ai')).json<unknown>(),
  )
  expect(settings).toMatchObject({
    analysisReady: false,
    providers: { anthropic: { keySource: 'unreadable' } },
  })
  const check = await client.send(
    'POST',
    '/api/settings/ai/keys/anthropic/check',
  )
  expect(check.json<unknown>()).toEqual({
    result: 'unreadable',
    message:
      'Der gespeicherte Schlüssel kann nicht mehr gelesen werden. Bitte trage ihn neu ein.',
  })
  expect(fake.calls).toHaveLength(0)
})
