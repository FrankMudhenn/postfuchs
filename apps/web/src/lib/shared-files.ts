import { z } from 'zod'

/**
 * Files shared with the installed app wait in this cache. The service worker
 * (apps/web/public/share-target.js) writes it; this module reads and empties
 * it. Both sides are tested together in shared-files.test.ts.
 */
export const sharedFilesCache = 'postfuchs-geteilt'
const metaPath = '/teilen/geteilt.json'

const metaSchema = z.object({
  version: z.literal(1),
  sharedAt: z.iso.datetime(),
  files: z
    .array(
      z.object({
        key: z.string().regex(/^\/teilen\/datei\/\d{1,2}$/u),
        name: z.string(),
        type: z.string(),
        size: z.number(),
      }),
    )
    .max(20),
  skipped: z
    .array(
      z.object({
        name: z.string(),
        reason: z.enum(['empty', 'too-large', 'too-many']),
      }),
    )
    .max(1000),
  text: z.boolean(),
  failed: z.boolean(),
})

export type SharedFile = { key: string; file: File }
export type SkippedFile = z.infer<typeof metaSchema>['skipped'][number]

export type SharedFiles = {
  sharedAt: Date
  files: SharedFile[]
  skipped: SkippedFile[]
  /** Text or a link came along; PostFuchs takes only files. */
  text: boolean
  /** The share arrived but could not be stored. */
  failed: boolean
}

function cacheStorage(): CacheStorage | undefined {
  // Only in secure contexts (HTTPS or this device), where sharing works.
  return typeof caches === 'undefined' ? undefined : caches
}

/** The files waiting from the last share, or null if nothing waits. */
export async function readSharedFiles(): Promise<SharedFiles | null> {
  const storage = cacheStorage()
  if (!storage || !(await storage.has(sharedFilesCache))) return null
  const cache = await storage.open(sharedFilesCache)
  const answer = await cache.match(metaPath)
  if (!answer) return null
  const parsed = metaSchema.safeParse(await answer.json().catch(() => null))
  if (!parsed.success) return null
  const meta = parsed.data
  const files: SharedFile[] = []
  for (const { key, name, type } of meta.files) {
    const stored = await cache.match(key)
    if (!stored) continue
    files.push({
      key,
      file: new File([await stored.blob()], name, { type }),
    })
  }
  return {
    sharedAt: new Date(meta.sharedAt),
    files,
    skipped: meta.skipped,
    text: meta.text,
    failed: meta.failed,
  }
}

/**
 * Forgets single files after they were uploaded, so a reload of the page
 * does not offer them again. Empties the cache when no file is left.
 */
export async function removeSharedFiles(keys: readonly string[]) {
  const storage = cacheStorage()
  if (!storage || !(await storage.has(sharedFilesCache))) return
  const cache = await storage.open(sharedFilesCache)
  const answer = await cache.match(metaPath)
  const parsed = metaSchema.safeParse(await answer?.json().catch(() => null))
  if (!parsed.success) {
    await storage.delete(sharedFilesCache)
    return
  }
  const left = parsed.data.files.filter(({ key }) => !keys.includes(key))
  if (left.length === 0) {
    await storage.delete(sharedFilesCache)
    return
  }
  for (const key of keys) await cache.delete(key)
  await cache.put(
    metaPath,
    new Response(
      JSON.stringify({ ...parsed.data, files: left, skipped: [], text: false }),
      { headers: { 'Content-Type': 'application/json' } },
    ),
  )
}

/** Discards everything shared; also on sign-out. */
export async function clearSharedFiles() {
  await cacheStorage()?.delete(sharedFilesCache)
}
