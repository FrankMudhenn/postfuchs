import { randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { openPrivateDataFile } from '../src/auth/secret.js'
import { loadConfig } from '../src/config.js'
import { tempEnvironment } from './fixtures.js'

// A file owned by another account (e.g. restored as root) cannot be narrowed
// by PostFuchs: the system refuses the change of permissions. The tests run
// as the file's owner, so that refusal is simulated at the file system.
const fileSystem = vi.hoisted(() => ({
  chmod: 'refused' as 'refused' | 'ignored',
}))
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>()
  return {
    ...fs,
    fchmodSync: () => {
      // A share with fixed permissions reports success and changes nothing.
      if (fileSystem.chmod === 'ignored') return
      throw Object.assign(new Error('Operation not permitted'), {
        code: 'EPERM',
      })
    },
  }
})

it('explains a file readable by others that PostFuchs cannot narrow', () => {
  const { dataDir } = loadConfig(tempEnvironment())
  const path = join(dataDir, 'ai-key-secret')
  writeFileSync(path, randomBytes(32), { mode: 0o644 })
  expect(() =>
    openPrivateDataFile(path, 'ai-key-secret', () => undefined),
  ).toThrow(
    'Die Datei „ai-key-secret“ im Datenordner ist auch für andere Konten lesbar, und PostFuchs kann das nicht ändern. Bitte gib sie dem Konto, unter dem PostFuchs läuft, und setze die Rechte auf „nur dieses Konto“ (chmod 600).',
  )
})

it('does not start with a file whose permissions stay open after the change', () => {
  fileSystem.chmod = 'ignored'
  onTestFinished(() => {
    fileSystem.chmod = 'refused'
  })
  const { dataDir } = loadConfig(tempEnvironment())
  const path = join(dataDir, 'session-secret')
  writeFileSync(path, randomBytes(32), { mode: 0o644 })
  const fixed: string[] = []
  expect(() =>
    openPrivateDataFile(path, 'session-secret', (name) => fixed.push(name)),
  ).toThrow(
    'Die Datei „session-secret“ im Datenordner ist auch für andere Konten lesbar, und PostFuchs kann das nicht ändern. Bitte gib sie dem Konto, unter dem PostFuchs läuft, und setze die Rechte auf „nur dieses Konto“ (chmod 600).',
  )
  expect(fixed).toEqual([])
})
