// One lock per archived file (by its SHA-256), within the PostFuchs process.
// Archiving a scan (from finding its row until the handed-over scan is gone)
// and deleting a letter for good (#81) never run at the same time for the
// same file; otherwise a scan arriving during the deletion could find the old
// row, rely on its original, and be lost with it. The archive lock
// (ingestion/lock.ts) keeps a second process away.
const tails = new Map<string, Promise<void>>()

/** Waits for the lock of this file; call the result to release it. */
export async function lockLetter(sha256: string): Promise<() => void> {
  const previous = tails.get(sha256) ?? Promise.resolve()
  let release!: () => void
  const current = new Promise<void>((resolve) => {
    release = resolve
  })
  const tail = previous.then(() => current)
  tails.set(sha256, tail)
  await previous
  let released = false
  return () => {
    if (released) return
    released = true
    release()
    if (tails.get(sha256) === tail) tails.delete(sha256)
  }
}

export async function withLetterLock<T>(
  sha256: string,
  task: () => Promise<T>,
): Promise<T> {
  const release = await lockLetter(sha256)
  try {
    return await task()
  } finally {
    release()
  }
}
