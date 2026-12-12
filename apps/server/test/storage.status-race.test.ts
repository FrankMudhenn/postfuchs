// The archive is measured in the background (#69). An answer that waits for
// the database sizes while the measurement ends must still report size and
// time of one measurement, never "measured" with 0 bytes (#138).
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { loadConfig } from '../src/config.js'
import { createStorage } from '../src/storage/space.js'
import { tempEnvironment } from './fixtures.js'
import { waitLimit } from './ingestion-fixtures.js'

// The file system is a dependency of the code under test. This stand-in
// passes every call through and only holds the first look at the database
// file until the test lets it go.
const hooks = vi.hoisted(() => ({
  holdDatabase: undefined as undefined | Promise<void>,
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    lstat: (async (...args: Parameters<typeof actual.lstat>) => {
      const hold = hooks.holdDatabase
      if (hold && String(args[0]).endsWith('postfuchs.sqlite')) {
        hooks.holdDatabase = undefined
        await hold
      }
      return actual.lstat(...args)
    }) as typeof actual.lstat,
  }
})

it('reports size and time of the same measurement when it ends during an answer', async () => {
  const config = loadConfig(tempEnvironment())
  await mkdir(join(config.archiveDir, '2026/10/aaa'), { recursive: true })
  await writeFile(
    join(config.archiveDir, '2026/10/aaa/original.pdf'),
    Buffer.alloc(3 * 1024 * 1024),
  )
  let clock = new Date('2026-11-15T12:00:00Z')
  const storage = createStorage(config, {
    now: () => clock,
    measure: async () => ({
      freeBytes: 50 * 1024 ** 3,
      totalBytes: 100 * 1024 ** 3,
      device: 'platte-1',
    }),
  })

  let release!: () => void
  hooks.holdDatabase = new Promise<void>((resolve) => (release = resolve))
  // Starts the measurement and then waits at the database file.
  const waiting = storage.status()
  // Later answers are not held; once one of them is measured, the
  // measurement has ended while the first answer still waits.
  await vi.waitFor(
    async () => expect((await storage.status()).measuredAt).not.toBeNull(),
    { interval: 10, timeout: waitLimit },
  )
  // Later than the measurement, within the time it is reused (15 minutes):
  // the answer must name when the archive was measured, not when it asked.
  clock = new Date('2026-11-15T12:05:00Z')
  release()

  expect(await waiting).toMatchObject({
    archiveBytes: 3_145_728,
    months: [{ month: '2026-10', bytes: 3_145_728 }],
    measuredAt: '2026-11-15T12:00:00.000Z',
  })
})
