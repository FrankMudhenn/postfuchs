import Database from 'better-sqlite3'
import { expect, it, onTestFinished, vi } from 'vitest'
import { loadConfig, Secret } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import { createAiSettings } from '../src/settings/ai-settings.js'
import { tempEnvironment } from './fixtures.js'

it('takes the write lock before reading the old model settings', () => {
  const { db, sqlite } = openDatabase(loadConfig(tempEnvironment()).dataDir)
  const other = new Database(sqlite.name, { timeout: 0 })
  onTestFinished(() => {
    other.close()
    sqlite.close()
  })
  sqlite.exec(`
    INSERT INTO user_account (id, username, display_name, password_hash)
    VALUES (1, 'test', 'Test', 'unused');
    INSERT INTO ai_provider_settings (provider, model)
    VALUES ('anthropic', 'modell-alt');
    CREATE TABLE other_write (id INTEGER PRIMARY KEY);
  `)
  const write = other.prepare('INSERT INTO other_write (id) VALUES (1)')
  let otherResult: string | undefined
  const prepare = sqlite.prepare.bind(sqlite)
  const spy = vi.spyOn(sqlite, 'prepare').mockImplementation((sql) => {
    const statement = prepare(sql)
    if (/\bfrom\s+"ai_settings"/i.test(sql) && otherResult === undefined) {
      const get = statement.get.bind(statement)
      vi.spyOn(statement, 'get').mockImplementationOnce((...args) => {
        const row = get(...args)
        try {
          write.run()
          otherResult = 'committed'
        } catch (error) {
          if (!(error instanceof Database.SqliteError)) throw error
          otherResult = error.code
        }
        return row
      })
    }
    return statement
  })
  onTestFinished(() => spy.mockRestore())
  const settings = createAiSettings({
    db,
    crypto: { encrypt: vi.fn(), decrypt: vi.fn() },
    now: () => new Date('2026-11-22T11:00:00.000Z'),
  })

  let updateResult: string | undefined
  try {
    settings.update(1, {
      activeProvider: 'anthropic',
      models: { anthropic: 'modell-neu', openai: 'modell-unveraendert' },
    })
  } catch (error) {
    if (!(error instanceof Database.SqliteError)) throw error
    updateResult = error.code
  }

  expect.soft(updateResult).toBeUndefined()
  expect(otherResult).toBe('SQLITE_BUSY')
  expect(settings.get().providers.anthropic.model).toBe('modell-neu')
  expect(write.run().changes).toBe(1)
})

it('rolls back a model change if releasing the letters fails', () => {
  const { db, sqlite } = openDatabase(loadConfig(tempEnvironment()).dataDir)
  onTestFinished(() => {
    sqlite.close()
  })
  sqlite.exec(`
    INSERT INTO user_account (id, username, display_name, password_hash)
    VALUES (1, 'test', 'Test', 'unused');
    INSERT INTO ai_provider_settings (provider, model)
    VALUES ('anthropic', 'modell-alt');
    INSERT INTO document (id, sha256, source, original_path,
      original_file_name, ocr_status, analysis_status, analysis_error_code)
    VALUES (1, 'synthetic-hash', 'scan', 'test.pdf', 'test.pdf',
      'complete', 'error', 'request_format');
    INSERT INTO analysis_run (document_id, started_at, outcome, provider, model)
    VALUES (1, '2026-11-22T10:00:00.000Z', 'error', 'anthropic', 'modell-alt');
    CREATE TEMP TRIGGER reject_release BEFORE UPDATE OF analysis_next_attempt_at ON document
    BEGIN SELECT RAISE(ABORT, 'release failed'); END;
  `)
  const settings = createAiSettings({
    db,
    crypto: { encrypt: vi.fn(), decrypt: vi.fn() },
    now: () => new Date('2026-11-22T11:00:00.000Z'),
  })
  const changeModel = () =>
    settings.update(1, {
      activeProvider: 'anthropic',
      models: { anthropic: 'modell-neu', openai: 'modell-unveraendert' },
    })
  const retryAt = sqlite
    .prepare('SELECT analysis_next_attempt_at FROM document WHERE id = 1')
    .pluck()

  expect(changeModel).toThrow('release failed')
  expect(settings.get().providers.anthropic.model).toBe('modell-alt')
  expect(retryAt.get()).toBeNull()
  expect(
    sqlite.prepare('SELECT revision FROM ai_settings_revision').all(),
  ).toEqual([])
  expect(
    sqlite
      .prepare('SELECT provider, key_revision FROM ai_provider_settings')
      .all(),
  ).toEqual([{ provider: 'anthropic', key_revision: 0 }])

  sqlite.exec('DROP TRIGGER reject_release')
  changeModel()
  expect(settings.get().providers.anthropic.model).toBe('modell-neu')
  expect(retryAt.get()).toBe('2026-11-22T11:00:00.000Z')
})

function keySettingsWithWaitingLetters() {
  const { db, sqlite } = openDatabase(loadConfig(tempEnvironment()).dataDir)
  onTestFinished(() => {
    sqlite.close()
  })
  sqlite.exec(`
    INSERT INTO user_account (id, username, display_name, password_hash)
    VALUES (1, 'key.test', 'Key Test', 'unused');
    INSERT INTO ai_settings (id, active_provider, updated_at)
    VALUES (1, 'openai', '2026-11-21T11:00:00.000Z');
    INSERT INTO ai_settings_revision (id, revision) VALUES (1, 9);
    INSERT INTO ai_provider_settings
      (provider, encrypted_key, key_hint, key_updated_at, key_revision)
    VALUES ('openai', 'old-ciphertext', 'old1', '2026-11-21T11:00:00.000Z', 6);
    INSERT INTO document (id, sha256, source, original_path, original_file_name,
      ocr_status, analysis_status, analysis_error_code, analysis_next_attempt_at)
    VALUES (1, 'synthetic-format-hash', 'scan', 'format.pdf', 'format.pdf',
      'complete', 'error', 'request_format', NULL),
      (2, 'synthetic-auth-hash', 'scan', 'auth.pdf', 'auth.pdf',
      'complete', 'error', 'auth', '2026-11-23T11:00:00.000Z');
    INSERT INTO analysis_run (document_id, started_at, outcome, provider, model)
    VALUES (1, '2026-11-22T10:00:00.000Z', 'error', 'anthropic', 'synthetic-model');
  `)
  const settings = createAiSettings({
    db,
    crypto: {
      encrypt: vi.fn().mockReturnValue('new-ciphertext'),
      decrypt: vi.fn(),
    },
    now: () => new Date('2026-11-22T11:00:00.000Z'),
  })
  return { sqlite, settings }
}

it.each(['setKey', 'deleteKey'] as const)(
  'rolls back %s and the first letter release if the second release fails',
  (operation) => {
    const { sqlite, settings } = keySettingsWithWaitingLetters()
    // The other provider's rejection is released before the auth retry.
    sqlite.exec(`
      CREATE TEMP TRIGGER reject_auth_release BEFORE UPDATE OF analysis_next_attempt_at ON document
      WHEN OLD.id = 2
      BEGIN SELECT RAISE(ABORT, 'auth release failed'); END;
    `)

    expect(() => {
      if (operation === 'setKey')
        settings.setKey(1, 'openai', new Secret('synthetic-key-new2'))
      else settings.deleteKey(1, 'openai', 'any')
    }).toThrow('auth release failed')

    expect
      .soft(
        sqlite
          .prepare(
            `SELECT encrypted_key, key_hint, key_updated_at, key_updated_by_account_id, key_revision
           FROM ai_provider_settings WHERE provider = 'openai'`,
          )
          .get(),
      )
      .toEqual({
        encrypted_key: 'old-ciphertext',
        key_hint: 'old1',
        key_updated_at: '2026-11-21T11:00:00.000Z',
        key_updated_by_account_id: null,
        key_revision: 6,
      })
    expect(
      sqlite.prepare('SELECT revision FROM ai_settings_revision').all(),
    ).toEqual([{ revision: 9 }])
    expect(
      sqlite
        .prepare(
          `SELECT id, analysis_status, analysis_error_code, analysis_next_attempt_at
           FROM document ORDER BY id`,
        )
        .all(),
    ).toEqual([
      {
        id: 1,
        analysis_status: 'error',
        analysis_error_code: 'request_format',
        analysis_next_attempt_at: null,
      },
      {
        id: 2,
        analysis_status: 'error',
        analysis_error_code: 'auth',
        analysis_next_attempt_at: '2026-11-23T11:00:00.000Z',
      },
    ])
  },
)

it('releases a letter rejected by another provider when setting the active key', () => {
  const { sqlite, settings } = keySettingsWithWaitingLetters()

  settings.setKey(1, 'openai', new Secret('synthetic-key-new2'))

  expect(
    sqlite
      .prepare('SELECT analysis_next_attempt_at FROM document WHERE id = 1')
      .pluck()
      .get(),
  ).toBe('2026-11-22T11:00:00.000Z')
})
