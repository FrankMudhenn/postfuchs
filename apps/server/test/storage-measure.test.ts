import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { loadConfig } from '../src/config.js'
import { createStorage, measureArchive } from '../src/storage/space.js'
import { tempEnvironment } from './fixtures.js'
import { waitLimit } from './ingestion-fixtures.js'

const fsError = vi.hoisted(() => ({
  open: undefined as
    { directory: string; code: string; wait?: Promise<void> } | undefined,
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  const opendir: typeof actual.opendir = async (path, options) => {
    const failure = fsError.open
    if (failure && String(path) === failure.directory) {
      await failure.wait
      throw Object.assign(new Error('Simulated directory error'), {
        code: failure.code,
      })
    }
    return actual.opendir(path, options)
  }
  return { ...actual, opendir }
})

afterEach(() => {
  fsError.open = undefined
})

async function archiveFixture() {
  const config = loadConfig(tempEnvironment())
  const monthDir = join(config.archiveDir, '2026', '10')
  await mkdir(monthDir, { recursive: true })
  await writeFile(join(monthDir, 'original.pdf'), Buffer.alloc(128))
  return { config, monthDir }
}

it('rejects the archive measurement when a month cannot be read', async () => {
  const { config, monthDir } = await archiveFixture()
  fsError.open = { directory: monthDir, code: 'EIO' }
  await expect(measureArchive(config.archiveDir)).rejects.toMatchObject({
    code: 'EIO',
  })

  fsError.open = undefined
  expect(await measureArchive(config.archiveDir)).toEqual([
    { month: '2026-10', bytes: 128 },
  ])
})

it.each(['ENOENT', 'ENOTDIR'])(
  'skips a month when opening it returns %s',
  async (code) => {
    const { config } = await archiveFixture()
    const vanishedMonth = join(config.archiveDir, '2026', '11')
    await mkdir(vanishedMonth)
    fsError.open = { directory: vanishedMonth, code }
    expect(await measureArchive(config.archiveDir)).toEqual([
      { month: '2026-10', bytes: 128 },
    ])
  },
)

it('reports a failed archive measurement, keeps the last values and clears the failure after recovery', async () => {
  const { config, monthDir } = await archiveFixture()
  let clock = new Date('2026-11-15T12:00:00Z')
  const warn = vi.fn()
  const storage = createStorage(config, {
    now: () => clock,
    logger: { warn },
    measure: async () => ({
      freeBytes: 50_000_000_000,
      totalBytes: 100_000_000_000,
      device: 'platte-1',
    }),
  })
  const wait = { interval: 10, timeout: waitLimit }
  await vi.waitFor(async () => {
    expect(await storage.status()).toMatchObject({
      archiveBytes: 128,
      archiveMeasureFailed: false,
      measuredAt: '2026-11-15T12:00:00.000Z',
    })
  }, wait)

  clock = new Date('2026-11-15T12:16:00Z')
  let release!: () => void
  const failure = new Promise<void>((resolve) => (release = resolve))
  fsError.open = { directory: monthDir, code: 'EACCES', wait: failure }
  expect((await storage.status()).archiveMeasureFailed).toBe(false)
  release()
  await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce(), wait)
  expect(warn).toHaveBeenCalledWith({
    code: 'STORAGE_MEASURE_FAILED',
    error: 'EACCES',
  })

  expect(await storage.status()).toMatchObject({
    archiveBytes: 128,
    archiveMeasureFailed: true,
    measuredAt: '2026-11-15T12:00:00.000Z',
  })

  fsError.open = undefined
  await writeFile(join(monthDir, 'original.pdf'), Buffer.alloc(256))
  clock = new Date('2026-11-15T12:32:00Z')
  await vi.waitFor(async () => {
    expect(await storage.status()).toMatchObject({
      archiveBytes: 256,
      archiveMeasureFailed: false,
      measuredAt: '2026-11-15T12:32:00.000Z',
    })
  }, wait)
})

it('works out the growth for the time of the kept measurement, not for today', async () => {
  // Letters only in October: on 15 November no month after the first is
  // complete yet; counted for December, November would be a complete,
  // empty month (0 bytes).
  const { config, monthDir } = await archiveFixture()
  let clock = new Date('2026-11-15T12:00:00Z')
  const warn = vi.fn()
  const storage = createStorage(config, {
    now: () => clock,
    logger: { warn },
    measure: async () => ({
      freeBytes: 50_000_000_000,
      totalBytes: 100_000_000_000,
      device: 'platte-1',
    }),
  })
  const wait = { interval: 10, timeout: waitLimit }
  await vi.waitFor(async () => {
    expect(await storage.status()).toMatchObject({
      measuredAt: '2026-11-15T12:00:00.000Z',
      averageMonthlyBytes: null,
    })
  }, wait)

  clock = new Date('2026-12-02T12:00:00Z')
  fsError.open = { directory: monthDir, code: 'EIO' }
  await storage.status()
  await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce(), wait)

  expect(await storage.status()).toMatchObject({
    archiveMeasureFailed: true,
    measuredAt: '2026-11-15T12:00:00.000Z',
    averageMonthlyBytes: null,
  })
})
