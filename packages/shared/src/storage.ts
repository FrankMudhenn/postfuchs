import { z } from 'zod'

/**
 * Free space PostFuchs keeps on every drive it writes to (#69). Below
 * `warnBytes` every page shows a notice; below `reserveBytes` PostFuchs takes
 * no new letters (uploads and the scanner receiver refuse, scans wait in their
 * folder) instead of failing halfway through filing one.
 */
export const storageLimits = {
  // Decimal units, as the page and file managers show them.
  warnBytes: 5_000_000_000,
  reserveBytes: 1_000_000_000,
} as const

/** What PostFuchs keeps on a drive. */
const storageRoles = [
  'archiv',
  'daten',
  'eingang',
  'eingang-privat',
  'eingang-altbestand',
] as const
const storageRoleSchema = z.enum(storageRoles)
export type StorageRole = z.infer<typeof storageRoleSchema>

const storageLevels = ['ok', 'warning', 'full'] as const
const storageLevelSchema = z.enum(storageLevels)
export type StorageLevel = z.infer<typeof storageLevelSchema>

const storageVolumeSchema = z.strictObject({
  /** Folders of PostFuchs on this drive; one drive can hold several. */
  roles: z.array(storageRoleSchema).min(1),
  /** Null if the drive could not be examined. */
  freeBytes: z.number().nonnegative().nullable(),
  totalBytes: z.number().nonnegative().nullable(),
  level: storageLevelSchema,
})
export type StorageVolume = z.infer<typeof storageVolumeSchema>

const storageMonthSchema = z.strictObject({
  /** Month of arrival (UTC), as the archive files it: "2026-11". */
  month: z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])$/u),
  bytes: z.number().nonnegative(),
})
export type StorageMonth = z.infer<typeof storageMonthSchema>

export const storageStatusSchema = z.strictObject({
  /** The worst level of all drives. */
  level: storageLevelSchema,
  volumes: z.array(storageVolumeSchema),
  /** All files in the archive; null until first measured. */
  archiveBytes: z.number().nonnegative().nullable(),
  archiveMeasureFailed: z.boolean(),
  databaseBytes: z.number().nonnegative().nullable(),
  /** The last twelve months with letters, oldest first. */
  months: z.array(storageMonthSchema).max(12),
  /**
   * Average growth over the last complete months (at most six); null while
   * there is no complete month yet.
   */
  averageMonthlyBytes: z.number().nonnegative().nullable(),
  /** When the archive was last measured. */
  measuredAt: z.iso.datetime().nullable(),
  warnBytes: z.number().positive(),
  reserveBytes: z.number().positive(),
})
export type StorageStatus = z.infer<typeof storageStatusSchema>
