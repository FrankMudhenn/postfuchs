import {
  chmodSync,
  mkdirSync,
  renameSync,
  statSync,
  symlinkSync,
} from 'node:fs'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import { expect, it, onTestFinished } from 'vitest'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import { tempEnvironment } from './fixtures.js'

function existingDatabase() {
  const config = loadConfig(tempEnvironment())
  const { sqlite } = openDatabase(config.dataDir)
  sqlite.exec(
    "CREATE TABLE probe (value TEXT); INSERT INTO probe VALUES ('bleibt')",
  )
  sqlite.close()
  return config
}

it('narrows a database file readable by others and keeps its data', () => {
  const { dataDir } = existingDatabase()
  const path = join(dataDir, 'postfuchs.sqlite')
  chmodSync(path, 0o644)

  const fixed: string[] = []
  const { sqlite } = openDatabase(dataDir, (name) => fixed.push(name))
  onTestFinished(() => {
    sqlite.close()
  })
  expect(statSync(path).mode & 0o777).toBe(0o600)
  expect(fixed).toEqual(['postfuchs.sqlite'])
  expect(sqlite.prepare('SELECT value FROM probe').pluck().get()).toBe('bleibt')
})

it('does not open a database file that is a symbolic link', () => {
  const { dataDir } = existingDatabase()
  const path = join(dataDir, 'postfuchs.sqlite')
  const elsewhere = join(dataDir, 'anderswo.sqlite')
  renameSync(path, elsewhere)
  symlinkSync(elsewhere, path)
  expect(() => openDatabase(dataDir)).toThrow(
    'Die Datei „postfuchs.sqlite“ im Datenordner ist ein symbolischer Link. PostFuchs startet so nicht; bitte ersetze den Link durch die Datei selbst.',
  )
})

it('does not open a database whose WAL file is no ordinary file', () => {
  const { dataDir } = existingDatabase()
  mkdirSync(join(dataDir, 'postfuchs.sqlite-wal'))
  expect(() => openDatabase(dataDir)).toThrow(
    '„postfuchs.sqlite-wal“ im Datenordner ist keine gewöhnliche Datei. PostFuchs startet so nicht; bitte prüfe den Datenordner.',
  )
})

it('logs the narrowed database file on start, without content', () => {
  const config = existingDatabase()
  chmodSync(join(config.dataDir, 'postfuchs.sqlite'), 0o644)
  const logs: string[] = []
  const app = buildApp(
    { ...config, logLevel: 'warn' },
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
  const warnings = logs
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter(({ code }) => code === 'DATA_FILE_PERMISSIONS_FIXED')
  expect(warnings).toMatchObject([{ file: 'postfuchs.sqlite' }])
  expect(logs.join('')).not.toContain('bleibt')
})
