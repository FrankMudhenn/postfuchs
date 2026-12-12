import { randomBytes } from 'node:crypto'
import {
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import { expect, it, onTestFinished } from 'vitest'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { tempEnvironment } from './fixtures.js'

function start(dataDir?: string) {
  const config = loadConfig(tempEnvironment())
  const logs: string[] = []
  const app = buildApp(
    { ...config, logLevel: 'warn', dataDir: dataDir ?? config.dataDir },
    { enabled: false },
    {
      logStream: new Writable({
        write(chunk, _encoding, done) {
          logs.push(String(chunk))
          done()
        },
      }),
    },
  )
  onTestFinished(() => app.close())
  return { app, logs }
}

function startError(prepare: (dataDir: string) => void) {
  const config = loadConfig(tempEnvironment())
  prepare(config.dataDir)
  try {
    start(config.dataDir)
  } catch (error) {
    return error instanceof Error && error.cause instanceof Error
      ? error.cause.message
      : String(error)
  }
  return 'gestartet'
}

it('does not start when a secret file is a symbolic link', () => {
  expect(
    startError((dataDir) => {
      const elsewhere = join(dataDir, 'anderswo')
      writeFileSync(elsewhere, randomBytes(32))
      symlinkSync(elsewhere, join(dataDir, 'ai-key-secret'))
    }),
  ).toBe(
    'Die Datei „ai-key-secret“ im Datenordner ist ein symbolischer Link. PostFuchs startet so nicht; bitte ersetze den Link durch die Datei selbst.',
  )
  expect(
    startError((dataDir) => {
      const elsewhere = join(dataDir, 'anderswo')
      writeFileSync(elsewhere, randomBytes(32))
      symlinkSync(elsewhere, join(dataDir, 'session-secret'))
    }),
  ).toBe(
    'Die Datei „session-secret“ im Datenordner ist ein symbolischer Link. PostFuchs startet so nicht; bitte ersetze den Link durch die Datei selbst.',
  )
})

it('does not start when a secret file is no ordinary file', () => {
  expect(
    startError((dataDir) => mkdirSync(join(dataDir, 'ai-key-secret'))),
  ).toBe(
    '„ai-key-secret“ im Datenordner ist keine gewöhnliche Datei. PostFuchs startet so nicht; bitte prüfe den Datenordner.',
  )
})

it('narrows secret files readable by others and logs that without the secret', () => {
  const config = loadConfig(tempEnvironment())
  const secret = randomBytes(32)
  const path = join(config.dataDir, 'ai-key-secret')
  writeFileSync(path, secret, { mode: 0o644 })
  expect(statSync(path).mode & 0o777).toBe(0o644)

  const { logs } = start(config.dataDir)
  expect(statSync(path).mode & 0o777).toBe(0o600)
  // The same secret is kept: stored keys stay readable.
  expect(readFileSync(path).equals(secret)).toBe(true)
  const warnings = logs
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter(({ code }) => code === 'DATA_FILE_PERMISSIONS_FIXED')
  expect(warnings).toMatchObject([{ file: 'ai-key-secret' }])
  const written = logs.join('')
  expect(written).not.toContain(secret.toString('hex'))
  expect(written).not.toContain(secret.toString('base64'))
})

it.each([
  {
    file: 'backup-key-secret',
    message:
      'Die Datei „backup-key-secret“ im Datenordner ist ein symbolischer Link. PostFuchs startet so nicht; bitte ersetze den Link durch die Datei selbst.',
  },
  {
    file: 'calendar-key-secret',
    message:
      'Die Datei „calendar-key-secret“ im Datenordner ist ein symbolischer Link. PostFuchs startet so nicht; bitte ersetze den Link durch die Datei selbst.',
  },
])('treats $file like the other secret files', ({ file, message }) => {
  expect(
    startError((dataDir) => {
      const elsewhere = join(dataDir, 'anderswo')
      writeFileSync(elsewhere, randomBytes(32))
      symlinkSync(elsewhere, join(dataDir, file))
    }),
  ).toBe(message)

  const config = loadConfig(tempEnvironment())
  const path = join(config.dataDir, file)
  writeFileSync(path, randomBytes(32), { mode: 0o644 })
  const { logs } = start(config.dataDir)
  expect(statSync(path).mode & 0o777).toBe(0o600)
  expect(
    logs
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter(({ code }) => code === 'DATA_FILE_PERMISSIONS_FIXED'),
  ).toMatchObject([{ file }])
})
