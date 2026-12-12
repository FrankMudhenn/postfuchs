import { createHash } from 'node:crypto'
import { writeSync } from 'node:fs'
import { mkdir, open, stat, statfs, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { BackupErrorKind } from '@postfuchs/shared'
import { errorCode } from '../ingestion/errors.js'
import {
  layout,
  manifestName,
  parseManifest,
  maxManifestBytes,
  objectPath,
  standPattern,
  type Manifest,
} from './layout.js'
import {
  createRestoreDownload,
  removeRestoreDownloads,
} from './restore-downloads.js'
import type { RemoteSession } from './remote-session.js'
import {
  acquireRestoreLocks,
  RestoreError,
  restoreBackup,
  type RestoreOptions,
} from './restore.js'
import { newestFirst } from './run.js'
import { BackupError, checkRelativePath } from './target.js'

export const skipDamagedRemote =
  'Beschädigte Dateien auslassen geht nur mit --quelle: hole dazu den Ordner vom NAS oder häng die Freigabe ein.'

export type RemoteSource = {
  open(signal?: AbortSignal): Promise<RemoteSession>
  /** Texts for connection errors of this way, by BackupError kind. */
  connectionErrors: Partial<Record<BackupErrorKind, string>>
}

async function withRemoteSession<T>(
  source: RemoteSource,
  action: (session: RemoteSession) => Promise<T>,
  signal?: AbortSignal,
) {
  try {
    const session = await source.open(signal)
    try {
      return await action(session)
    } finally {
      await session.close()
    }
  } catch (error) {
    if (error instanceof BackupError) {
      throw new RestoreError(
        source.connectionErrors[error.kind] ??
          'Die Sicherung lässt sich vom NAS nicht lesen.',
        { cause: error },
      )
    }
    throw error
  }
}

async function readStands(session: RemoteSession) {
  const root = await session.list(layout.root)
  const entries = ['staende', 'objekte'].every((folder) =>
    root?.some(({ name, kind }) => name === folder && kind === 'folder'),
  )
    ? await session.list(layout.stands)
    : undefined
  if (!entries)
    throw new RestoreError(
      'Im angegebenen Ordner liegt keine PostFuchs-Sicherung.',
    )
  return entries
    .filter(({ name, kind }) => kind === 'folder' && standPattern.test(name))
    .map(({ name }) => name)
    .sort(newestFirst)
}

export function listRemoteStands(source: RemoteSource) {
  return withRemoteSession(source, readStands)
}

async function readManifest(
  session: RemoteSession,
  path: string,
  stand: string,
) {
  const bytes = await session
    .readFile(path, maxManifestBytes)
    .catch((error: unknown) => {
      if (
        error instanceof BackupError &&
        (error.kind === 'failed' || error.kind === 'target-missing')
      )
        throw new RestoreError(
          'Die Liste des Stands ist beschädigt oder fehlt.',
          { cause: error },
        )
      throw error
    })
  try {
    const manifest = parseManifest(bytes.toString('utf8'))
    if (manifest.stand !== stand)
      throw new RestoreError('Die Liste gehört zu einem anderen Stand.')
    return { bytes, manifest }
  } catch (error) {
    if (error instanceof RestoreError) throw error
    throw new RestoreError(
      'Die Liste des Stands ist beschädigt oder unvollständig.',
      { cause: error },
    )
  }
}

async function existingFolder(
  path: string,
): Promise<{ path: string; device: bigint }> {
  try {
    const { dev } = await stat(path, { bigint: true })
    return { path, device: dev }
  } catch (error) {
    if (errorCode(error) !== 'ENOENT' || path === dirname(path)) throw error
    return existingFolder(dirname(path))
  }
}

type RestoreDisk = { device: bigint; blockSize: bigint }

function allocatedBytes(size: number, blockSize: bigint) {
  return ((BigInt(size) + blockSize - 1n) / blockSize) * blockSize
}

export function planRestoreSpace(
  manifest: Pick<Manifest, 'database' | 'files'>,
  manifestBytes: number,
  disks: { download: RestoreDisk; archive: RestoreDisk; data: RestoreDisk },
) {
  const objects = new Map<string, Manifest['database']>()
  let downloadBytes = allocatedBytes(manifestBytes, disks.download.blockSize)
  for (const { sha256, size } of [manifest.database, ...manifest.files]) {
    const previous = objects.get(sha256)
    if (previous) {
      if (previous.size !== size)
        throw new RestoreError(
          'Die Liste des Stands enthält widersprüchliche Dateigrößen.',
        )
    } else {
      objects.set(sha256, { sha256, size })
      downloadBytes += allocatedBytes(size, disks.download.blockSize)
    }
  }
  let archiveBytes = 0n
  for (const { size } of manifest.files)
    archiveBytes += allocatedBytes(size, disks.archive.blockSize)
  const requiredBytes = new Map<bigint, bigint>()
  for (const [{ device }, bytes] of [
    [disks.download, downloadBytes],
    [disks.archive, archiveBytes],
    [disks.data, allocatedBytes(manifest.database.size, disks.data.blockSize)],
  ] as const) {
    requiredBytes.set(
      device,
      (requiredBytes.get(device) ?? 1_000_000_000n) + bytes,
    )
  }
  return { objects, requiredBytes }
}

/**
 * The unit each restored file is rounded up to: the block size of its disk,
 * at most 4 KiB. ZFS reports its largest record size as the block size,
 * which small files never take.
 */
export function allocationUnit(blockSize: bigint) {
  return blockSize < 4096n ? blockSize : 4096n
}

async function checkRestoreSpace(
  manifest: Manifest,
  manifestBytes: number,
  dataDir: string,
  archiveDir: string,
) {
  const dataFolder = await existingFolder(dataDir)
  const archiveFolder = await existingFolder(archiveDir)
  async function diskFor({ path, device }: typeof dataFolder) {
    const { bavail, bsize } = await statfs(path, { bigint: true })
    return {
      device,
      blockSize: allocationUnit(bsize),
      availableBytes: bavail * bsize,
    }
  }
  const data = await diskFor(dataFolder)
  const archive =
    archiveFolder.device === data.device ? data : await diskFor(archiveFolder)
  const { objects, requiredBytes } = planRestoreSpace(manifest, manifestBytes, {
    download: data,
    data,
    archive,
  })
  for (const { device, availableBytes } of [data, archive]) {
    if (availableBytes < requiredBytes.get(device)!)
      throw new RestoreError(
        'Auf der Platte ist zu wenig Platz für den Download, das Wiederherstellen und 1 GB Reserve.',
      )
  }
  return objects
}

async function downloadObject(
  session: RemoteSession,
  folder: string,
  { sha256, size }: Manifest['database'],
) {
  const path = objectPath(sha256)
  const destination = join(folder, ...checkRelativePath(path))
  const hash = createHash('sha256')
  const damaged =
    'Eine Datei der Sicherung ist beschädigt oder fehlt. Bitte nimm einen anderen Stand.'
  try {
    await mkdir(dirname(destination), { recursive: true, mode: 0o700 })
    const file = await open(destination, 'wx', 0o600)
    try {
      // Let the client send only as fast as the file can be written.
      await session.downloadFile(path, size, (chunk) => {
        let offset = 0
        while (offset < chunk.length) {
          const written = writeSync(
            file.fd,
            chunk,
            offset,
            chunk.length - offset,
          )
          if (written === 0) throw new Error('No bytes written')
          offset += written
        }
        hash.update(chunk)
      })
    } finally {
      await file.close()
    }
  } catch (error) {
    if (error instanceof BackupError) {
      if (error.kind === 'failed' || error.kind === 'target-missing')
        throw new RestoreError(damaged, { cause: error })
      throw error
    }
    throw new RestoreError(
      errorCode(error) === 'ENOSPC'
        ? 'Auf der Platte ist nicht genug Platz für den Download.'
        : 'Die heruntergeladene Datei ließ sich nicht schreiben.',
      { cause: error },
    )
  }
  if (hash.digest('hex') !== sha256) throw new RestoreError(damaged)
}

export async function restoreFromRemote(
  source: RemoteSource,
  options: Omit<RestoreOptions, 'source'>,
  onDownloadProgress: (done: number, total: number) => void,
  signal?: AbortSignal,
) {
  if (options.skipDamaged) throw new RestoreError(skipDamagedRemote)
  const release = acquireRestoreLocks(options, { existingOnly: true })
  release()
  let removeDownload: (() => Promise<void>) | undefined
  const download = async (session: RemoteSession) => {
    const stands = await readStands(session)
    const stand = options.stand ?? stands[0]
    if (stand === undefined)
      throw new RestoreError(
        'Die Sicherung enthält noch keinen fertigen Stand.',
      )
    if (!stands.includes(stand))
      throw new RestoreError('Den gewählten fertigen Stand gibt es nicht.')

    const path = checkRelativePath(`${layout.stands}/${stand}/${manifestName}`)
    const { bytes, manifest } = await readManifest(
      session,
      path.join('/'),
      stand,
    )
    signal?.throwIfAborted()
    await mkdir(options.dataDir, { recursive: true, mode: 0o700 })
    await removeRestoreDownloads(options.dataDir)
    const objects = await checkRestoreSpace(
      manifest,
      bytes.length,
      options.dataDir,
      options.archiveDir,
    )
    signal?.throwIfAborted()
    const { folder, remove } = await createRestoreDownload(options.dataDir)
    removeDownload = remove
    const destination = join(folder, ...path)
    await mkdir(dirname(destination), { recursive: true, mode: 0o700 })
    await writeFile(destination, bytes, { flag: 'wx', mode: 0o600 })
    let done = 0
    let lastUpdate = -Infinity
    for (const object of objects.values()) {
      const now = performance.now()
      if (now - lastUpdate >= 3_000) {
        onDownloadProgress(done + 1, objects.size)
        lastUpdate = now
      }
      await downloadObject(session, folder, object)
      done += 1
    }
    return { source: folder, stand }
  }
  try {
    let downloaded: Awaited<ReturnType<typeof download>>
    try {
      downloaded = await withRemoteSession(source, download, signal)
      signal?.throwIfAborted()
    } catch (error) {
      if (signal?.aborted)
        throw new RestoreError('Wiederherstellen abgebrochen.', {
          cause: error,
        })
      throw error
    }
    return await restoreBackup({ ...options, ...downloaded })
  } finally {
    await removeDownload?.()
  }
}
