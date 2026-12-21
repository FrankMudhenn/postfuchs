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
  id: z.string().min(1).max(100),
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
    .max(50),
  text: z.boolean(),
  failed: z.boolean(),
})

export type SharedFile = { key: string; file: File }
export type SkippedFile = z.infer<typeof metaSchema>['skipped'][number]

export type SharedFiles = {
  /** Which share this is; a new share gets a new id. */
  id: string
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

// When a sign-in ended (ms since 1970): shares from before then are
// discarded before the page shows anything, even if the clearing started at
// that moment was cut short by the reload.
const endedKey = 'postfuchs-geteilt-ende'

function endedAt() {
  try {
    const value = Number(localStorage.getItem(endedKey))
    return Number.isFinite(value) && value > 0 ? value : null
  } catch {
    return null
  }
}

function forgetEnd() {
  try {
    localStorage.removeItem(endedKey)
  } catch {
    // Storage blocked: the clearing started at the end is all there is.
  }
}

/**
 * Called when a sign-in ends (sign-out, another account, expired session).
 * Synchronous and quick, so the end of the page is never held up: it notes
 * the moment and starts discarding without waiting.
 */
export function discardSharedFilesOnEnd() {
  try {
    localStorage.setItem(endedKey, String(Date.now()))
  } catch {
    // Storage blocked: only the clearing below remains.
  }
  void clearSharedFiles().catch(() => undefined)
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
  const ended = endedAt()
  if (ended !== null) {
    forgetEnd()
    // Shared before a sign-in ended: never shown afterwards.
    if (Date.parse(meta.sharedAt) <= ended) {
      await storage.delete(sharedFilesCache)
      return null
    }
  }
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
    id: meta.id,
    sharedAt: new Date(meta.sharedAt),
    files,
    skipped: meta.skipped,
    text: meta.text,
    failed: meta.failed,
  }
}

/** The share in the cache now, if any and readable. */
async function currentShare(storage: CacheStorage) {
  if (!(await storage.has(sharedFilesCache))) return null
  const cache = await storage.open(sharedFilesCache)
  const answer = await cache.match(metaPath)
  const parsed = metaSchema.safeParse(await answer?.json().catch(() => null))
  return parsed.success ? { cache, meta: parsed.data } : null
}

/** The id of the share waiting now, or null. */
export async function sharedFilesId() {
  const storage = cacheStorage()
  return storage ? ((await currentShare(storage))?.meta.id ?? null) : null
}

/**
 * Forgets single files of the share `id` after they were uploaded, so a
 * reload of the page does not offer them again. Empties the cache when no
 * file is left. Returns false and changes nothing if another share has
 * arrived since (or one is being stored right now).
 */
export async function removeSharedFiles(id: string, keys: readonly string[]) {
  const storage = cacheStorage()
  if (!storage) return true
  const current = await currentShare(storage)
  if (current?.meta.id !== id) return false
  const left = current.meta.files.filter(({ key }) => !keys.includes(key))
  if (left.length === 0) {
    await storage.delete(sharedFilesCache)
    return true
  }
  for (const key of keys) await current.cache.delete(key)
  await current.cache.put(
    metaPath,
    new Response(
      JSON.stringify({
        ...current.meta,
        files: left,
        skipped: [],
        text: false,
      }),
      { headers: { 'Content-Type': 'application/json' } },
    ),
  )
  return true
}

/**
 * Discards the share `id`; returns false and keeps the cache if another
 * share has arrived since. Without an id (sign-out), discards everything.
 */
export async function clearSharedFiles(id?: string) {
  const storage = cacheStorage()
  if (!storage) return true
  if (id !== undefined) {
    const current = await currentShare(storage)
    // Nothing readable: no share of ours left, and one being stored stays.
    if (!current) return true
    if (current.meta.id !== id) return false
  }
  await storage.delete(sharedFilesCache)
  return true
}
