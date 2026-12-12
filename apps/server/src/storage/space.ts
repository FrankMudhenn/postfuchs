import { lstat, opendir, stat, statfs } from 'node:fs/promises'
import { join } from 'node:path'
import {
  storageLimits,
  type StorageLevel,
  type StorageMonth,
  type StorageRole,
  type StorageStatus,
  type StorageVolume,
} from '@postfuchs/shared'
import type { FastifyBaseLogger } from 'fastify'
import type { Config } from '../config.js'
import { errorCode } from '../ingestion/errors.js'

export type Measurement = {
  freeBytes: number
  totalBytes: number
  /** Identifies the drive, so folders on one drive are counted once. */
  device: string
}

/** Free and total space of the drive a folder lies on. */
export type Measure = (directory: string) => Promise<Measurement>

const measureDrive: Measure = async (directory) => {
  const [drive, folder] = await Promise.all([
    statfs(directory),
    stat(directory),
  ])
  return {
    freeBytes: Number(drive.bavail) * Number(drive.bsize),
    totalBytes: Number(drive.blocks) * Number(drive.bsize),
    device: String(folder.dev),
  }
}

export function levelOf(freeBytes: number | null): StorageLevel {
  if (freeBytes === null) return 'ok'
  if (freeBytes < storageLimits.reserveBytes) return 'full'
  return freeBytes < storageLimits.warnBytes ? 'warning' : 'ok'
}

const levelOrder: Record<StorageLevel, number> = { ok: 0, warning: 1, full: 2 }
const worst = (levels: StorageLevel[]) =>
  levels.reduce<StorageLevel>(
    (current, level) =>
      levelOrder[level] > levelOrder[current] ? level : current,
    'ok',
  )

const yearPattern = /^\d{4}$/u
const monthPattern = /^(?:0[1-9]|1[0-2])$/u

async function openArchiveEntry(directory: string) {
  try {
    return await opendir(directory)
  } catch (error) {
    const code =
      error instanceof Error && 'code' in error ? error.code : undefined
    if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error
    return undefined
  }
}

/**
 * Adds up the regular files below a folder without following links. Entries
 * that vanish meanwhile are skipped. Other read errors abort the measurement.
 * The depth is bounded.
 */
async function folderBytes(
  directory: string,
  depth = 0,
): Promise<number | undefined> {
  if (depth > 8) return 0
  let total = 0
  const folder = await openArchiveEntry(directory)
  if (!folder) return undefined
  for await (const entry of folder) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) total += (await folderBytes(path, depth + 1)) ?? 0
    else if (entry.isFile()) {
      try {
        const stats = await lstat(path)
        if (stats.isFile()) total += stats.size
      } catch (error) {
        if (!(
          error instanceof Error &&
          'code' in error &&
          error.code === 'ENOENT'
        ))
          throw error
      }
    }
  }
  return total
}

/** Sizes per month of arrival from a complete walk of `<Jahr>/<Monat>/`. */
export async function measureArchive(archiveDir: string) {
  const months: StorageMonth[] = []
  const years = await opendir(archiveDir)
  for await (const year of years) {
    if (!year.isDirectory() || !yearPattern.test(year.name)) continue
    const yearPath = join(archiveDir, year.name)
    const entries = await openArchiveEntry(yearPath)
    if (!entries) continue
    for await (const month of entries) {
      if (!month.isDirectory() || !monthPattern.test(month.name)) continue
      const bytes = await folderBytes(join(yearPath, month.name))
      if (bytes !== undefined)
        months.push({ month: `${year.name}-${month.name}`, bytes })
    }
  }
  return months.sort((first, second) => first.month.localeCompare(second.month))
}

function monthKey(date: Date) {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`
}

/**
 * Average growth over the complete months (at most the last six) after the
 * first month with letters; months without letters in between count as 0.
 * The first month is left out: PostFuchs rarely starts on the 1st, so it is
 * only part of a month.
 */
export function averageGrowth(months: readonly StorageMonth[], now: Date) {
  const start = months[0]?.month
  if (start === undefined) return null
  const [year, month] = start.split('-').map(Number)
  const first = monthKey(new Date(Date.UTC(year!, month!, 1)))
  const sizes = new Map(months.map(({ month, bytes }) => [month, bytes]))
  const complete: number[] = []
  const cursor = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1),
  )
  while (complete.length < 6 && monthKey(cursor) >= first) {
    complete.push(sizes.get(monthKey(cursor)) ?? 0)
    cursor.setUTCMonth(cursor.getUTCMonth() - 1)
  }
  if (complete.length === 0) return null
  return Math.round(
    complete.reduce((sum, bytes) => sum + bytes, 0) / complete.length,
  )
}

export type StorageOptions = {
  measure?: Measure
  logger?: Pick<FastifyBaseLogger, 'warn'>
  /** Wall clock (the adjustable clock of the app). */
  now?: () => Date
  /** How long a measurement of the archive is reused. */
  archiveTtlMs?: number
}

/**
 * The one place that knows how much room PostFuchs has (#69): the status
 * page and the notice read it, and every way a letter comes in asks it
 * before writing.
 */
export function createStorage(
  config: Pick<
    Config,
    'archiveDir' | 'dataDir' | 'scanDir' | 'scanPrivateDir' | 'scanLegacyDir'
  >,
  options: StorageOptions = {},
) {
  const measure = options.measure ?? measureDrive
  const now = options.now ?? (() => new Date())
  const archiveTtlMs = options.archiveTtlMs ?? 15 * 60_000
  const folders: { role: StorageRole; directory: string }[] = [
    { role: 'archiv', directory: config.archiveDir },
    { role: 'daten', directory: config.dataDir },
    { role: 'eingang', directory: config.scanDir },
    { role: 'eingang-privat', directory: config.scanPrivateDir },
    ...(config.scanLegacyDir === undefined
      ? []
      : [
          {
            role: 'eingang-altbestand' as const,
            directory: config.scanLegacyDir,
          },
        ]),
  ]

  let archive: { months: StorageMonth[]; measuredAt: Date } | undefined
  let measuring: Promise<void> | undefined
  /** A failed measurement is not repeated before the next period. */
  let failedAt: number | undefined
  function refreshArchive() {
    if (failedAt !== undefined && now().getTime() - failedAt < archiveTtlMs)
      return Promise.resolve()
    measuring ??= measureArchive(config.archiveDir)
      .then((months) => {
        archive = { months, measuredAt: now() }
        failedAt = undefined
      })
      .catch((error: unknown) => {
        failedAt = now().getTime()
        options.logger?.warn({
          code: 'STORAGE_MEASURE_FAILED',
          error: errorCode(error),
        })
      })
      .finally(() => {
        measuring = undefined
      })
    return measuring
  }

  async function volumes(): Promise<StorageVolume[]> {
    const measured = await Promise.all(
      folders.map(async (folder) => ({
        ...folder,
        measurement: await measure(folder.directory).catch(() => undefined),
      })),
    )
    const byDrive = new Map<string, StorageVolume>()
    for (const { role, directory, measurement } of measured) {
      const key = measurement?.device ?? `unbekannt:${directory}`
      const volume = byDrive.get(key)
      if (volume) {
        volume.roles.push(role)
        continue
      }
      const freeBytes = measurement?.freeBytes ?? null
      byDrive.set(key, {
        roles: [role],
        freeBytes,
        totalBytes: measurement?.totalBytes ?? null,
        level: levelOf(freeBytes),
      })
    }
    return [...byDrive.values()]
  }

  /**
   * Whether each drive has the reserve and any requested additional space
   * free. If a drive cannot be examined, writing reports its own error.
   */
  async function hasRoom(directories: readonly string[], additionalBytes = 0) {
    const free = await Promise.all(
      directories.map((directory) =>
        measure(directory)
          .then(({ freeBytes }) => freeBytes)
          .catch(() => null),
      ),
    )
    return free.every(
      (bytes) =>
        bytes === null || bytes >= storageLimits.reserveBytes + additionalBytes,
    )
  }

  return {
    hasRoom,
    /**
     * Room for a new letter in a scan folder: the folder, archive and data.
     * Rejects if the scan folder itself cannot be examined.
     */
    async roomForLetter(scanDirectory: string) {
      const scan = await measure(scanDirectory)
      if (scan.freeBytes < storageLimits.reserveBytes) return false
      return hasRoom([config.archiveDir, config.dataDir])
    },
    /** The staged copy is renamed into the archive, so only one copy needs room. */
    async roomForFiling(bytes: number) {
      const [archive, data] = await Promise.all([
        hasRoom([config.archiveDir], bytes),
        hasRoom([config.dataDir]),
      ])
      return archive && data
    },

    async status(): Promise<StorageStatus> {
      const stale =
        !archive ||
        now().getTime() - archive.measuredAt.getTime() > archiveTtlMs
      // Measured in the background: on a large archive the first walk takes
      // a while, and the notices on every page wait for this answer. Until
      // then the archive size is null ("wird gemessen").
      if (stale) void refreshArchive()
      const drives = await volumes()
      const databaseBytes = await Promise.all(
        ['postfuchs.sqlite', 'postfuchs.sqlite-wal'].map((name) =>
          lstat(join(config.dataDir, name))
            .then((stats) => (stats.isFile() ? stats.size : 0))
            .catch(() => 0),
        ),
      )
      // Read once after the last await: the background measurement may end
      // while this answer waits, and sizes and time must come from one result.
      const measured = archive
      const months = measured?.months ?? []
      return {
        level: worst(drives.map((drive) => drive.level)),
        volumes: drives,
        archiveBytes: measured
          ? months.reduce((sum, month) => sum + month.bytes, 0)
          : null,
        archiveMeasureFailed: failedAt !== undefined,
        databaseBytes: databaseBytes.reduce((sum, bytes) => sum + bytes, 0),
        months: months.slice(-12),
        // Against the time of the measurement shown: a kept older one must
        // not count its then current month as complete later on.
        averageMonthlyBytes: measured
          ? averageGrowth(months, measured.measuredAt)
          : null,
        measuredAt: measured?.measuredAt.toISOString() ?? null,
        warnBytes: storageLimits.warnBytes,
        reserveBytes: storageLimits.reserveBytes,
      }
    },
  }
}

export type Storage = ReturnType<typeof createStorage>
