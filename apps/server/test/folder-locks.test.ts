import { spawnSync } from 'node:child_process'
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import {
  acquireArchiveLock,
  acquireFolderLocks,
} from '../src/ingestion/lock.js'

function folder(name: string) {
  const path = mkdtempSync(join(tmpdir(), `postfuchs-${name}-`))
  onTestFinished(() => rmSync(path, { recursive: true, force: true }))
  return path
}

it('refuses a second connection that shares only the data folder (#157)', () => {
  const data = folder('daten')
  const release = acquireFolderLocks(folder('archiv'), data)
  const otherArchive = folder('anderes-archiv')
  try {
    expect(() => acquireFolderLocks(otherArchive, data)).toThrow(
      'Ein anderer PostFuchs-Prozess verwendet bereits diesen Datenordner.',
    )
    // The archive lock taken before the refusal was given back.
    acquireArchiveLock(otherArchive)()
  } finally {
    release()
  }
  // Released: the data folder can be locked again.
  acquireFolderLocks(otherArchive, data)()
})

it('refuses a second connection that shares only the archive', () => {
  const archive = folder('archiv')
  const release = acquireFolderLocks(archive, folder('daten'))
  try {
    expect(() => acquireFolderLocks(archive, folder('andere-daten'))).toThrow(
      'Ein anderer PostFuchs-Prozess verwendet bereits dieses Archiv.',
    )
  } finally {
    release()
  }
})

it('locks one folder used as archive and data folder at once', () => {
  const both = folder('beides')
  const release = acquireFolderLocks(both, both)
  try {
    expect(() => acquireFolderLocks(both, both)).toThrow(
      'Ein anderer PostFuchs-Prozess verwendet bereits dieses Archiv.',
    )
    expect(() => acquireFolderLocks(folder('anderes-archiv'), both)).toThrow(
      'Ein anderer PostFuchs-Prozess verwendet bereits diesen Datenordner.',
    )
  } finally {
    release()
  }
  acquireFolderLocks(both, both)()
})

it('refuses a child process that shares only the data folder', () => {
  const lockModule = new URL('../src/ingestion/lock.ts', import.meta.url).href
  const data = folder('daten')
  const otherArchive = folder('anderes-archiv')
  const outputPath = join(otherArchive, 'ausgabe.txt')
  const release = acquireFolderLocks(folder('archiv'), data)
  try {
    const output = openSync(outputPath, 'wx', 0o600)
    try {
      const child = spawnSync(
        process.execPath,
        [
          '--import',
          'tsx',
          '--input-type=module',
          '-e',
          `
              import { acquireFolderLocks } from ${JSON.stringify(lockModule)}
              try {
                acquireFolderLocks(process.argv[1], process.argv[2])()
              } catch (error) {
                console.log(error.message)
              }
            `,
          otherArchive,
          data,
        ],
        {
          stdio: ['ignore', output, 'inherit'],
          timeout: 20_000,
          killSignal: 'SIGKILL',
        },
      )
      expect(child.error).toBeUndefined()
      expect(child.status).toBe(0)
      expect(readFileSync(outputPath, 'utf8').trim()).toBe(
        'Ein anderer PostFuchs-Prozess verwendet bereits diesen Datenordner.',
      )
    } finally {
      closeSync(output)
    }
  } finally {
    release()
  }
})
