import { randomBytes } from 'node:crypto'
import { lstat, mkdir, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { errorCode } from '../ingestion/errors.js'
import { acquireArchiveLock, ArchiveInUseError } from '../ingestion/lock.js'

const prefix = '.wiederherstellung-download-'
const downloadName =
  /^\.wiederherstellung-download-(?:0|[1-9][0-9]{0,15})-[0-9a-f]{12}$/u

export async function createRestoreDownload(dataDir: string) {
  const folder = join(
    dataDir,
    prefix + Date.now() + '-' + randomBytes(6).toString('hex'),
  )
  await mkdir(folder, { mode: 0o700 })
  const release = acquireArchiveLock(folder)
  return {
    folder,
    async remove() {
      try {
        await rm(folder, { recursive: true, force: true })
      } finally {
        release()
      }
    },
  }
}

export async function removeRestoreDownloads(dataDir: string) {
  const names = await readdir(dataDir).catch((error: unknown) => {
    if (errorCode(error) === 'ENOENT') return []
    throw error
  })
  for (const name of names) {
    if (!downloadName.test(name)) continue
    const path = join(dataDir, name)
    try {
      if (!(await lstat(path)).isDirectory()) continue
    } catch (error) {
      if (errorCode(error) === 'ENOENT') continue
      throw error
    }

    // Another restore can be downloading into the same data folder.
    let release: () => void
    try {
      release = acquireArchiveLock(path)
    } catch (error) {
      if (error instanceof ArchiveInUseError) continue
      throw error
    }
    try {
      await rm(path, { recursive: true, force: true })
    } finally {
      release()
    }
  }
}
