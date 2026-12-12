import { z } from 'zod'

// Trash (#81): "Löschen" moves letters into the trash, where they can be
// restored or deleted for good. After this many days PostFuchs deletes them
// for good by itself.
export const trashRetentionDays = 30

/** At most this many letters per action, as for payments. */
export const maxTrashBatch = 500

const idSchema = z.int().positive()

/** Letters to move, restore or delete for good; each at most once. */
export const trashIdsSchema = z.strictObject({
  ids: z
    .array(idSchema)
    .min(1)
    .max(maxTrashBatch)
    .refine((ids) => new Set(ids).size === ids.length, {
      message: 'Jeder Brief darf nur einmal vorkommen.',
    }),
})

/**
 * Deleting for good also says when the user last saw the trash: a letter
 * scanned again after that is not deleted, so a new scan is never lost
 * without the user having seen it.
 */
export const trashPurgeSchema = trashIdsSchema.extend({
  seenAt: z.iso.datetime(),
})

/**
 * What moving these letters into the trash affects, for the question before:
 * their open payments disappear from "Zu erledigen"; paid ones stay in the
 * history without the letter.
 */
export const trashPreviewSchema = z.strictObject({
  count: z.int().nonnegative(),
  openPayments: z.int().nonnegative(),
  paidPayments: z.int().nonnegative(),
})
export type TrashPreview = z.infer<typeof trashPreviewSchema>

/** Result of moving, restoring or deleting for good: how many letters. */
export const trashActionResultSchema = z.strictObject({
  count: z.int().nonnegative(),
})

const trashItemSchema = z.strictObject({
  id: idSchema,
  letterDate: z.string().nullable(),
  receivedAt: z.string(),
  senderName: z.string().nullable(),
  summary: z.string().nullable(),
  originalFileName: z.string(),
  source: z.enum(['scan', 'privat']),
  legacy: z.boolean(),
  /** When and by whom the letter was moved into the trash. */
  deletedAt: z.string(),
  deletedBy: z.string().nullable(),
  /** When PostFuchs deletes it for good by itself (deletedAt + 30 days). */
  purgeAt: z.string(),
  /** The same file was scanned again while the letter was in the trash. */
  rescannedAt: z.string().nullable(),
  openPayments: z.int().nonnegative(),
  paidPayments: z.int().nonnegative(),
  /**
   * Being deleted for good: since when. After an hour something went wrong
   * (PostFuchs keeps trying every hour); the letter cannot be restored then.
   */
  purgeStartedAt: z.string().nullable(),
})
export type TrashItem = z.infer<typeof trashItemSchema>

export const trashListSchema = z.strictObject({
  items: z.array(trashItemSchema),
  /** When the server made this list; sent back when deleting for good. */
  listedAt: z.iso.datetime(),
  retentionDays: z.int().positive(),
})
export type TrashList = z.infer<typeof trashListSchema>
