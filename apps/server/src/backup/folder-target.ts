import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import {
  lstat,
  mkdir,
  open,
  readdir,
  rename,
  rmdir,
  stat,
  statfs,
  unlink,
} from 'node:fs/promises'
import { join } from 'node:path'
import { addAbortSignal, type Readable } from 'node:stream'
import { errorCode } from '../ingestion/errors.js'
import {
  BackupError,
  checkAborted,
  checkRelativePath,
  checkTemporaryName,
  type BackupTarget,
  type TargetEntry,
  type TargetSession,
} from './target.js'
import { layout } from './layout.js'

function translate(error: unknown): never {
  if (error instanceof BackupError) throw error
  const code = errorCode(error)
  throw new BackupError(
    code === 'ENOSPC' || code === 'EDQUOT'
      ? 'target-full'
      : code === 'EACCES' || code === 'EPERM' || code === 'EROFS'
        ? 'target-not-writable'
        : code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP'
          ? 'target-missing'
          : 'failed',
    { cause: error },
  )
}

export type FolderTargetOptions = {
  /** The folder from `POSTFUCHS_BACKUP_DIR` (already resolved). */
  root: string
  /**
   * Folders the backup must not share a drive with (archive and data). If
   * the share of the NAS is not mounted, its empty mount point lies on the
   * server's own drive: writing there would be no backup at all.
   */
  otherDrivesThan: readonly string[]
  /**
   * Whether the backup folder must lie on a network share (or already hold
   * a backup, which exists only on the mounted share). Separate partitions,
   * btrfs subvolumes or a Docker bind mount give the empty mount point of an
   * unmounted share a device number of its own, so the check above alone
   * does not notice it; the type of file system does.
   */
  requireMount?: boolean
  /** The file system type (statfs magic number); tests pass their own. */
  fileSystemType?: (directory: string) => Promise<number>
}

/**
 * Backups into a folder on the server, for a share of the NAS mounted there
 * (#69). Links are never followed: every folder on the way is checked to be
 * a real folder, files are opened without following links and created only
 * if they do not exist yet.
 */
/**
 * Network file systems (magic numbers from Linux `include/uapi/linux/magic.h`
 * and `fs/smb/client/cifsglob.h`): CIFS, SMB2/3, NFS, FUSE (sshfs and
 * similar), 9P.
 */
const networkFileSystems = new Set([
  0xff534d42, 0xfe534d42, 0x6969, 0x65735546, 0x01021997,
])

async function fileSystemType(directory: string) {
  return Number((await statfs(directory)).type)
}

export function folderTarget(options: FolderTargetOptions): BackupTarget {
  return {
    async open() {
      try {
        const root = await lstat(options.root)
        if (!root.isDirectory()) throw new BackupError('target-missing')
        for (const other of options.otherDrivesThan) {
          if ((await stat(other)).dev === root.dev)
            throw new BackupError('target-missing')
        }
        if (options.requireMount) {
          const existing = await lstat(join(options.root, layout.root)).catch(
            () => undefined,
          )
          const type = await (options.fileSystemType ?? fileSystemType)(
            options.root,
          )
          // A new backup only starts on a network share: on an unmounted
          // mount point it would land on the server's own disk and hide later.
          if (!existing?.isDirectory() && !networkFileSystems.has(type))
            throw new BackupError('target-missing')
        }
      } catch (error) {
        translate(error)
      }
      return folderSession(options.root)
    },
  }
}

function folderSession(root: string): TargetSession {
  /** Absolute path of a checked relative path, after checking its folders. */
  async function resolveParent(path: string) {
    const parts = checkRelativePath(path)
    let current = root
    for (const part of parts.slice(0, -1)) {
      current = join(current, part)
      const stats = await lstat(current)
      if (!stats.isDirectory()) throw new BackupError('target-missing')
    }
    return { folder: current, absolute: join(current, parts.at(-1)!) }
  }

  async function syncFolder(folder: string) {
    const handle = await open(
      folder,
      constants.O_RDONLY | constants.O_DIRECTORY,
    )
    try {
      await handle.sync()
    } catch {
      // Some network file systems cannot flush a folder.
    } finally {
      await handle.close()
    }
  }

  async function writeFile(
    path: string,
    temporaryName: string,
    content: Readable,
    replacing = false,
    signal?: AbortSignal,
  ) {
    try {
      checkAborted(signal)
      const { folder, absolute } = await resolveParent(path)
      const temporary = join(folder, checkTemporaryName(temporaryName))
      // Fails on an existing name, also on a link.
      const handle = await open(
        temporary,
        constants.O_WRONLY |
          constants.O_CREAT |
          constants.O_EXCL |
          constants.O_NOFOLLOW,
        0o600,
      )
      let written = 0
      try {
        try {
          if (signal) addAbortSignal(signal, content)
          for await (const chunk of content) {
            checkAborted(signal)
            const buffer = chunk as Buffer
            let offset = 0
            while (offset < buffer.length) {
              const { bytesWritten } = await handle.write(
                buffer,
                offset,
                buffer.length - offset,
              )
              offset += bytesWritten
            }
            written += buffer.length
          }
          checkAborted(signal)
          await handle.sync()
        } finally {
          await handle.close()
        }
        const existing = replacing
          ? await lstat(absolute)
          : await lstat(absolute).catch(() => undefined)
        if (existing && !existing.isFile())
          throw new BackupError('target-missing')
        checkAborted(signal)
        await rename(temporary, absolute)
      } catch (error) {
        await unlink(temporary).catch(() => undefined)
        throw error
      }
      await syncFolder(folder)
      return written
    } catch (error) {
      checkAborted(signal)
      translate(error)
    }
  }

  return {
    canReplace: true,
    async list(path) {
      try {
        const { absolute } = await resolveParent(path)
        const stats = await lstat(absolute).catch((error: unknown) => {
          if (errorCode(error) === 'ENOENT') return undefined
          throw error
        })
        if (!stats) return undefined
        if (!stats.isDirectory()) throw new BackupError('target-missing')
        const entries = await readdir(absolute, { withFileTypes: true })
        const listed = await Promise.all(
          entries.map(async (entry): Promise<TargetEntry | undefined> => {
            if (!entry.isFile())
              return {
                name: entry.name,
                kind: entry.isDirectory() ? 'folder' : 'other',
              }
            // Gone since it was listed: left out. Any other error stops the
            // run: an object that cannot be measured must not count as
            // missing, or the clean-up could remove the last good copy.
            const stats = await lstat(join(absolute, entry.name)).catch(
              (error: unknown) => {
                if (errorCode(error) === 'ENOENT') return undefined
                throw error
              },
            )
            if (!stats) return undefined
            return stats.isFile()
              ? { name: entry.name, kind: 'file', size: stats.size }
              : { name: entry.name, kind: 'other' }
          }),
        )
        return listed.filter((entry) => entry !== undefined)
      } catch (error) {
        translate(error)
      }
    },

    async makeFolder(path) {
      try {
        const { absolute } = await resolveParent(path)
        try {
          await mkdir(absolute, { mode: 0o700 })
        } catch (error) {
          if (errorCode(error) !== 'EEXIST') throw error
          if (!(await lstat(absolute)).isDirectory())
            throw new BackupError('target-missing')
        }
      } catch (error) {
        translate(error)
      }
    },

    writeFile,
    async replaceFile(path, temporaryName, content, signal) {
      await writeFile(path, temporaryName, content, true, signal)
      return true
    },

    async fileSize(path) {
      try {
        const { absolute } = await resolveParent(path)
        const stats = await lstat(absolute).catch((error: unknown) => {
          if (errorCode(error) === 'ENOENT') return undefined
          throw error
        })
        return stats?.isFile() ? stats.size : undefined
      } catch (error) {
        translate(error)
      }
    },

    async checksum(path, expectedSize, signal) {
      try {
        checkAborted(signal)
        const { absolute } = await resolveParent(path)
        const handle = await open(
          absolute,
          constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        )
        const hash = createHash('sha256')
        try {
          const stats = await handle.stat()
          if (!stats.isFile() || stats.size !== expectedSize)
            throw new BackupError('failed')
          let bytes = 0
          for await (const chunk of handle.createReadStream({
            autoClose: false,
            signal,
          })) {
            const buffer = chunk as Buffer
            bytes += buffer.length
            if (bytes > expectedSize) throw new BackupError('failed')
            hash.update(buffer)
          }
          if (bytes !== expectedSize) throw new BackupError('failed')
        } finally {
          await handle.close()
        }
        checkAborted(signal)
        return hash.digest('hex')
      } catch (error) {
        checkAborted(signal)
        translate(error)
      }
    },

    async readFile(path, maxBytes) {
      try {
        const { absolute } = await resolveParent(path)
        const handle = await open(
          absolute,
          constants.O_RDONLY | constants.O_NOFOLLOW,
        )
        try {
          const stats = await handle.stat()
          if (!stats.isFile() || stats.size > maxBytes)
            throw new BackupError('failed')
          return await handle.readFile()
        } finally {
          await handle.close()
        }
      } catch (error) {
        translate(error)
      }
    },

    async rename(from, to) {
      try {
        const source = await resolveParent(from)
        const target = await resolveParent(to)
        const existing = await lstat(target.absolute).catch(
          (error: unknown) => {
            if (errorCode(error) === 'ENOENT') return undefined
            throw error
          },
        )
        if (existing) throw new BackupError('failed')
        await rename(source.absolute, target.absolute)
        await syncFolder(target.folder)
      } catch (error) {
        translate(error)
      }
    },

    async removeFile(path) {
      try {
        const { absolute } = await resolveParent(path)
        // A link is removed itself, never what it points to.
        if ((await lstat(absolute)).isDirectory())
          throw new BackupError('failed')
        await unlink(absolute)
      } catch (error) {
        if (errorCode(error) === 'ENOENT') return
        translate(error)
      }
    },

    async removeFolder(path) {
      try {
        const { absolute } = await resolveParent(path)
        await rmdir(absolute)
      } catch (error) {
        if (errorCode(error) === 'ENOENT') return
        translate(error)
      }
    },

    async close() {},
  }
}
