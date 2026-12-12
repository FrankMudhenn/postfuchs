import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import type { Readable } from 'node:stream'
import {
  BackupError,
  checkAborted,
  checkRelativePath,
  checkTemporaryName,
  type TargetEntry,
  type TargetSession,
} from './target.js'

export interface RemotePrimitives {
  /** Entries of a folder, or undefined if it does not exist. */
  list(path: string, signal?: AbortSignal): Promise<TargetEntry[] | undefined>
  /** The entry of exactly this path, or undefined if there is none. */
  entry(path: string, signal?: AbortSignal): Promise<TargetEntry | undefined>
  /** Creates a folder. Resolves false if the name already existed. */
  createFolder(path: string): Promise<boolean>
  /** Uploads `input` to `path` (always a temporary name); resolves with the bytes sent. */
  upload(path: string, input: Readable, signal?: AbortSignal): Promise<number>
  /**
   * Renames. With overwrite false the destination does not exist (checked
   * before); with overwrite true it is an existing file that is replaced.
   */
  move(
    from: string,
    to: string,
    overwrite: boolean,
    signal?: AbortSignal,
  ): Promise<void>
  /** Delivers the bytes of a file as they arrive; `onChunk` may throw. */
  download(
    path: string,
    onChunk: (chunk: Buffer) => void,
    signal?: AbortSignal,
  ): Promise<void>
  /** Remove; a missing file or folder is no error. */
  removeFile(path: string): Promise<void>
  removeFolder(path: string): Promise<void>
  close(): Promise<void>
}

export type RemoteSession = TargetSession & {
  /** Delivers chunks as they arrive, with the size checked during transfer. */
  downloadFile(
    path: string,
    expectedSize: number,
    consume: (chunk: Buffer) => void,
  ): Promise<void>
}

function checkPath(path: string) {
  return checkRelativePath(path).join('/')
}

export function remoteSession(
  primitives: RemotePrimitives,
  { canReplace }: { canReplace: boolean },
): RemoteSession {
  const writing = new Set<string>()

  async function write(
    path: string,
    temporaryName: string,
    input: Readable,
    replacing: boolean,
    signal?: AbortSignal,
  ) {
    checkAborted(signal)
    const final = checkPath(path)
    const temporary = checkPath(
      posix.join(posix.dirname(final), checkTemporaryName(temporaryName)),
    )
    const key = temporary.toLowerCase()
    if (key === final.toLowerCase() || writing.has(key))
      throw new BackupError('failed')
    writing.add(key)
    try {
      const bytes = await primitives.upload(temporary, input, signal)
      const uploaded = await primitives.entry(temporary, signal)
      if (uploaded?.kind !== 'file' || uploaded.size !== bytes)
        throw new BackupError('failed')
      const existing = await primitives.entry(final, signal)
      if (existing ? existing.kind !== 'file' : replacing)
        throw new BackupError('target-missing')
      checkAborted(signal)
      await primitives.move(temporary, final, existing !== undefined, signal)
      return bytes
    } catch (error) {
      try {
        await primitives.removeFile(temporary)
      } catch {
        // Keep the original write error.
      }
      throw error
    } finally {
      writing.delete(key)
    }
  }

  async function download(
    path: string,
    maxBytes: number,
    consume: (chunk: Buffer) => void,
    expectedSize?: number,
    signal?: AbortSignal,
  ) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 0)
      throw new BackupError('failed')
    const checkedPath = checkPath(path)
    const file = await primitives.entry(checkedPath, signal)
    if (!file) throw new BackupError('target-missing')
    if (
      file.kind !== 'file' ||
      (file.size !== undefined && file.size > maxBytes) ||
      (expectedSize !== undefined && file.size !== expectedSize)
    )
      throw new BackupError('failed')
    let bytes = 0
    await primitives.download(
      checkedPath,
      (chunk) => {
        bytes += chunk.length
        if (bytes > maxBytes) throw new BackupError('failed')
        consume(chunk)
      },
      signal,
    )
    if (expectedSize !== undefined && bytes !== expectedSize)
      throw new BackupError('failed')
  }

  return {
    canReplace,
    async list(path) {
      return primitives.list(checkPath(path))
    },
    async makeFolder(path) {
      const folder = checkPath(path)
      const existing = await primitives.entry(folder)
      if (existing) {
        if (existing.kind !== 'folder') throw new BackupError('target-missing')
        return
      }
      const created = await primitives.createFolder(folder)
      if (!created && (await primitives.entry(folder))?.kind !== 'folder')
        throw new BackupError('target-missing')
    },
    writeFile: (path, temporaryName, content) =>
      write(path, temporaryName, content, false),
    async replaceFile(path, temporaryName, content, signal) {
      if (!canReplace) return false
      await write(path, temporaryName, content, true, signal)
      return true
    },
    async fileSize(path) {
      const file = await primitives.entry(checkPath(path))
      return file?.kind === 'file' ? file.size : undefined
    },
    async checksum(path, expectedSize, signal) {
      checkAborted(signal)
      if (!Number.isSafeInteger(expectedSize) || expectedSize < 0)
        throw new BackupError('failed')
      const hash = createHash('sha256')
      await download(
        path,
        expectedSize,
        (chunk) => hash.update(chunk),
        expectedSize,
        signal,
      )
      checkAborted(signal)
      return hash.digest('hex')
    },
    async readFile(path, maxBytes) {
      const chunks: Buffer[] = []
      await download(path, maxBytes, (chunk) => chunks.push(chunk))
      return Buffer.concat(chunks)
    },
    downloadFile: (path, expectedSize, consume) =>
      download(path, expectedSize, consume, expectedSize),
    async rename(from, to) {
      const source = checkPath(from)
      const destination = checkPath(to)
      if (
        source.toLowerCase() === destination.toLowerCase() ||
        (await primitives.entry(destination))
      )
        throw new BackupError('failed')
      await primitives.move(source, destination, false)
    },
    async removeFile(path) {
      await primitives.removeFile(checkPath(path))
    },
    async removeFolder(path) {
      await primitives.removeFolder(checkPath(path))
    },
    close: () => primitives.close(),
  }
}
