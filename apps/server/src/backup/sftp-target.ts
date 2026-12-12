import { createHash, timingSafeEqual } from 'node:crypto'
import { posix } from 'node:path'
import { addAbortSignal, type Readable } from 'node:stream'
import type { BackupHostKey } from '@postfuchs/shared'
// ssh2 is a CommonJS package: Node offers only its default export to ESM.
import ssh2, { type Algorithms, type SFTPWrapper } from 'ssh2'
import type { Secret } from '../config.js'
import { errorCode } from '../ingestion/errors.js'
import { homeAddress } from './home-network.js'
import {
  BackupError,
  checkAborted,
  checkRelativePath,
  checkTemporaryName,
  type BackupTarget,
  type TargetEntry,
  type TargetSession,
} from './target.js'

const { Client } = ssh2

/**
 * Methods PostFuchs accepts from the NAS: only current ones, never the
 * library defaults (they still include SHA-1). ECDSA host keys are common
 * on NAS devices, so they are accepted besides Ed25519 and RSA with SHA-2.
 */
export const clientAlgorithms = {
  kex: [
    'curve25519-sha256',
    'curve25519-sha256@libssh.org',
    'ecdh-sha2-nistp256',
    'ecdh-sha2-nistp384',
    'ecdh-sha2-nistp521',
    'diffie-hellman-group-exchange-sha256',
    'diffie-hellman-group16-sha512',
    'diffie-hellman-group14-sha256',
  ],
  serverHostKey: [
    'ssh-ed25519',
    'ecdsa-sha2-nistp256',
    'ecdsa-sha2-nistp384',
    'ecdsa-sha2-nistp521',
    'rsa-sha2-512',
    'rsa-sha2-256',
  ],
  cipher: [
    'chacha20-poly1305@openssh.com',
    'aes256-gcm@openssh.com',
    'aes128-gcm@openssh.com',
    'aes256-ctr',
    'aes192-ctr',
    'aes128-ctr',
  ],
  hmac: [
    'hmac-sha2-256-etm@openssh.com',
    'hmac-sha2-512-etm@openssh.com',
    'hmac-sha2-256',
    'hmac-sha2-512',
  ],
  compress: ['none'],
} satisfies Algorithms

/** Timeouts: the NAS may need a moment to wake up. */
export const sftpTimeouts = {
  readyMs: 30_000,
  /**
   * Longest wait for one SFTP answer. A NAS whose SSH service still answers
   * keepalives while its file system hangs would otherwise hold the run
   * (and every later one) for good.
   */
  operationMs: 120_000,
  keepaliveIntervalMs: 15_000,
  keepaliveCountMax: 4,
}

/** Type and fingerprint of a public key blob, as OpenSSH shows them. */
export function describeHostKey(blob: Buffer): BackupHostKey {
  const length = blob.length >= 4 ? blob.readUInt32BE(0) : 0
  const algorithm = blob.subarray(4, 4 + length).toString('latin1')
  const fingerprint = `SHA256:${createHash('sha256')
    .update(blob)
    .digest('base64')
    .replace(/=+$/u, '')}`
  return {
    algorithm: /^[a-z0-9@.-]{3,64}$/u.test(algorithm) ? algorithm : 'unbekannt',
    fingerprint,
  }
}

export type SftpEndpoint = { host: string; port: number }

export type SftpTargetOptions = SftpEndpoint & {
  username: string
  password: Secret
  /** Folder on the NAS, as the household entered it. */
  path: string
  /** The confirmed key of the NAS (raw public key blob). */
  hostKey: Buffer
  /** Called with a key the NAS showed that is not the confirmed one. */
  onHostKeyChanged: (key: Buffer) => void
  /** Longest wait for one SFTP answer (tests shorten it). */
  operationMs?: number
}

function connectionError(error: unknown, hostKeyRejected: boolean) {
  if (hostKeyRejected) return new BackupError('host-key-changed')
  const level =
    error instanceof Error && 'level' in error ? String(error.level) : ''
  const code = errorCode(error)
  if (level === 'client-authentication')
    return new BackupError('login-failed', { cause: error })
  if (level === 'client-timeout' || code === 'ETIMEDOUT')
    return new BackupError('timeout', { cause: error })
  if (level === 'handshake' || level === 'protocol')
    return new BackupError('negotiation-failed', { cause: error })
  return new BackupError('unreachable', { cause: error })
}

/**
 * Asks the NAS for its host key without logging in, so the household can
 * compare and confirm it (#69). Nothing else is exchanged.
 */
export async function fetchHostKey(
  endpoint: SftpEndpoint,
  timeoutMs = sftpTimeouts.readyMs,
): Promise<Buffer> {
  const host = await homeAddress(endpoint.host)
  return new Promise((resolve, reject) => {
    const client = new Client()
    let seen: Buffer | undefined
    const finish = () => {
      client.end()
      if (seen) resolve(seen)
    }
    client.on('error', (error) => {
      if (seen) return finish()
      reject(connectionError(error, false))
    })
    client.on('ready', finish)
    client.on('close', () => {
      if (seen) resolve(seen)
      else reject(new BackupError('unreachable'))
    })
    client.connect({
      host,
      port: endpoint.port,
      username: 'postfuchs',
      readyTimeout: timeoutMs,
      algorithms: structuredClone(clientAlgorithms),
      tryKeyboard: false,
      // Taking the key ends the connection before any login.
      hostVerifier: (key: Buffer) => {
        seen = Buffer.from(key)
        return false
      },
    })
    sendRightAway(client)
  })
}

/**
 * Sends each SSH packet at once (#190). With Nagle's algorithm, a small SFTP
 * request waits for the acknowledgement of the previous one, which the NAS
 * delays: about 80 ms per request, minutes for a backup of many files.
 * connect() creates the socket synchronously, so this applies to it.
 */
function sendRightAway(client: InstanceType<typeof Client>) {
  client.setNoDelay(true)
}

function sftpCall<T>(
  run: (callback: (error: Error | null | undefined, value?: T) => void) => void,
) {
  return new Promise<T>((resolve, reject) => {
    run((error, value) => (error ? reject(error) : resolve(value as T)))
  })
}

/** SFTP status codes (draft-ietf-secsh-filexfer-02). */
const endOfFile = 1
const noSuchFile = 2
const permissionDenied = 3
const operationUnsupported = 8

function translate(error: unknown): never {
  if (error instanceof BackupError) throw error
  const code =
    error instanceof Error && 'code' in error ? error.code : undefined
  const message = error instanceof Error ? error.message : ''
  throw new BackupError(
    code === noSuchFile
      ? 'target-missing'
      : code === permissionDenied
        ? 'target-not-writable'
        : /no space|quota|disk full/iu.test(message)
          ? 'target-full'
          : // The connection broke (e.g. the NAS went to sleep).
            typeof code === 'string'
            ? 'unreachable'
            : 'failed',
    { cause: error },
  )
}

const directoryBit = 0o040000
const regularBit = 0o100000
const typeMask = 0o170000

/** Backups to the NAS over SFTP (#69), always checking its host key. */
export function sftpTarget(options: SftpTargetOptions): BackupTarget {
  const root = options.path.replace(/\/+$/u, '') || '.'
  const remote = (path: string) => posix.join(root, ...checkRelativePath(path))

  return {
    async open(signal) {
      const host = await homeAddress(options.host)
      return new Promise<TargetSession>((resolve, reject) => {
        const client = new Client()
        let hostKeyRejected = false
        let settled = false
        const fail = (error: unknown) => {
          if (settled) return
          settled = true
          signal?.removeEventListener('abort', onAbort)
          client.end()
          reject(connectionError(error, hostKeyRejected))
        }
        const onAbort = () => fail(new BackupError('interrupted'))
        signal?.addEventListener('abort', onAbort, { once: true })
        client.on('error', fail)
        client.on('close', () => fail(new Error('closed')))
        client.on('ready', () => {
          client.sftp((error, sftp) => {
            if (error) return fail(error)
            if (settled) return
            settled = true
            signal?.removeEventListener('abort', onAbort)
            resolve(
              sftpSession(
                client,
                sftp,
                remote,
                options.operationMs ?? sftpTimeouts.operationMs,
              ),
            )
          })
        })
        client.connect({
          host,
          port: options.port,
          username: options.username,
          password: options.password.reveal(),
          readyTimeout: sftpTimeouts.readyMs,
          keepaliveInterval: sftpTimeouts.keepaliveIntervalMs,
          keepaliveCountMax: sftpTimeouts.keepaliveCountMax,
          algorithms: structuredClone(clientAlgorithms),
          tryKeyboard: false,
          hostVerifier: (key: Buffer) => {
            const same =
              key.length === options.hostKey.length &&
              timingSafeEqual(key, options.hostKey)
            if (!same) {
              hostKeyRejected = true
              options.onHostKeyChanged(Buffer.from(key))
            }
            return same
          },
        })
        sendRightAway(client)
      })
    },
  }
}

/** ssh2 refuses an extension the server did not announce, with this text. */
function unsupportedExtension(error: unknown) {
  return (
    error instanceof Error &&
    /does not support this extended request/iu.test(error.message)
  )
}

function isUnsupported(error: unknown) {
  return (
    unsupportedExtension(error) ||
    (error instanceof Error &&
      'code' in error &&
      error.code === operationUnsupported)
  )
}

function sftpSession(
  client: InstanceType<typeof Client>,
  sftp: SFTPWrapper,
  remote: (path: string) => string,
  operationMs: number,
): TargetSession {
  // ssh2 has no public accessor for the extensions announced by the NAS.
  // Keep the write-time checks in case a server advertises but rejects one.
  const extensions = (
    sftp as SFTPWrapper & { _extensions?: Record<string, string> }
  )._extensions
  let activeRepair: Promise<number | undefined> | undefined
  // Rejects every waiting call once the connection is gone.
  let broken: Error | undefined
  client.on('close', () => {
    broken ??= new BackupError('unreachable')
  })
  // ssh2 reports protocol errors of the SFTP channel as events; without a
  // listener Node would end the whole PostFuchs process.
  sftp.on('error', (error: Error) => {
    broken ??= new BackupError('failed', { cause: error })
    client.end()
  })
  client.on('error', () => {
    broken ??= new BackupError('unreachable')
  })
  const call = async <T>(
    run: (
      callback: (error: Error | null | undefined, value?: T) => void,
    ) => void,
  ) => {
    if (broken) throw broken
    let timer: ReturnType<typeof setTimeout> | undefined
    const expired = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        broken ??= new BackupError('timeout')
        client.end()
        reject(broken)
      }, operationMs)
    })
    try {
      return await Promise.race([sftpCall(run), expired])
    } catch (error) {
      // ssh2 rejects waiting calls without a code when the line breaks.
      if (broken) throw broken
      throw error
    } finally {
      clearTimeout(timer)
    }
  }

  async function lstatOrUndefined(path: string) {
    try {
      return await call<{ mode: number }>((callback) =>
        sftp.lstat(path, callback),
      )
    } catch (error) {
      if (
        error instanceof Error &&
        'code' in error &&
        error.code === noSuchFile
      )
        return undefined
      throw error
    }
  }

  function writeFile(
    path: string,
    temporaryName: string,
    content: Readable,
    replacing: false,
  ): Promise<number>
  function writeFile(
    path: string,
    temporaryName: string,
    content: Readable,
    replacing: true,
    signal?: AbortSignal,
  ): Promise<number | undefined>
  async function writeFile(
    path: string,
    temporaryName: string,
    content: Readable,
    replacing: boolean,
    signal?: AbortSignal,
  ) {
    try {
      checkAborted(signal)
      const final = remote(path)
      const temporary = posix.join(
        posix.dirname(final),
        checkTemporaryName(temporaryName),
      )
      if (
        replacing &&
        extensions &&
        (extensions['fsync@openssh.com'] !== '1' ||
          extensions['posix-rename@openssh.com'] !== '1')
      )
        return undefined
      const handle = await call<Buffer>((callback) =>
        sftp.open(temporary, 'wx', { mode: 0o600 }, callback),
      )
      let written = 0
      try {
        let synced = true
        try {
          if (signal) addAbortSignal(signal, content)
          for await (const chunk of content) {
            checkAborted(signal)
            const buffer = chunk as Buffer
            await call((callback) =>
              sftp.write(handle, buffer, 0, buffer.length, written, callback),
            )
            written += buffer.length
          }
          checkAborted(signal)
          // Flushed to the disk of the NAS before it gets its name, where
          // the NAS supports it (OpenSSH extension). Only a missing
          // extension is passed over; a failed flush fails the file.
          await call((callback) =>
            sftp.ext_openssh_fsync(handle, callback),
          ).catch((error: unknown) => {
            if (replacing && isUnsupported(error)) synced = false
            else if (!unsupportedExtension(error)) throw error
          })
        } catch (error) {
          await call((callback) => sftp.close(handle, callback)).catch(
            () => undefined,
          )
          throw error
        }
        // The NAS may report a write error only when the file is closed.
        await call((callback) => sftp.close(handle, callback))
        checkAborted(signal)
        if (replacing && !synced) {
          await call((callback) => sftp.unlink(temporary, callback))
          return undefined
        }
        const size = await call<{ size: number }>((callback) =>
          sftp.lstat(temporary, callback),
        )
        if (size.size !== written) throw new BackupError('failed')
        const existing = await lstatOrUndefined(final)
        if (existing) {
          if ((existing.mode & typeMask) !== regularBit)
            throw new BackupError('target-missing')
          // Replacing in one step where the NAS supports it (OpenSSH).
          // Only a NAS without the extension takes the way below; any
          // other failure (the rename may even have happened) stops here.
          checkAborted(signal)
          const replaced = await call((callback) =>
            sftp.ext_openssh_rename(temporary, final, callback),
          ).then(
            () => true,
            (error: unknown) => {
              if (
                replacing ? isUnsupported(error) : unsupportedExtension(error)
              )
                return false
              throw error
            },
          )
          if (!replaced) {
            if (replacing) {
              await call((callback) => sftp.unlink(temporary, callback))
              return undefined
            }
            await call((callback) => sftp.unlink(final, callback))
            await call((callback) => sftp.rename(temporary, final, callback))
          }
        } else {
          if (replacing) throw new BackupError('target-missing')
          await call((callback) => sftp.rename(temporary, final, callback))
        }
      } catch (error) {
        await call((callback) => sftp.unlink(temporary, callback)).catch(
          () => undefined,
        )
        throw error
      }
      return written
    } catch (error) {
      checkAborted(signal)
      translate(error)
    }
  }

  async function* readChunks(
    path: string,
    maxBytes: number,
    expectedSize?: number,
    signal?: AbortSignal,
  ) {
    checkAborted(signal)
    const file = remote(path)
    const stats = await call<{ mode: number; size?: number }>((callback) =>
      sftp.lstat(file, callback),
    )
    if (
      (stats.mode & typeMask) !== regularBit ||
      (stats.size !== undefined &&
        (stats.size > maxBytes ||
          (expectedSize !== undefined && stats.size !== expectedSize)))
    )
      throw new BackupError('failed')
    checkAborted(signal)
    const handle = await call<Buffer>((callback) =>
      sftp.open(file, 'r', callback),
    )
    try {
      let position = 0
      for (;;) {
        checkAborted(signal)
        const buffer = Buffer.alloc(64 * 1024)
        const read = await call<number>((callback) =>
          sftp.read(
            handle,
            buffer,
            0,
            buffer.length,
            position,
            (error, bytesRead) => callback(error, bytesRead),
          ),
        ).catch((error: unknown) => {
          if (
            error instanceof Error &&
            'code' in error &&
            error.code === endOfFile
          )
            return 0
          throw error
        })
        checkAborted(signal)
        if (read === 0) break
        position += read
        if (position > maxBytes) throw new BackupError('failed')
        yield buffer.subarray(0, read)
      }
      if (expectedSize !== undefined && position !== expectedSize)
        throw new BackupError('failed')
    } finally {
      await call((callback) => sftp.close(handle, callback)).catch(
        (error: unknown) => {
          if (expectedSize !== undefined) throw error
        },
      )
    }
  }

  return {
    // Same condition as in writeFile: without the announcement (ssh2 keeps
    // it private) the server is trusted to support both.
    canReplace: !(
      extensions &&
      (extensions['fsync@openssh.com'] !== '1' ||
        extensions['posix-rename@openssh.com'] !== '1')
    ),
    async list(path) {
      try {
        const folder = remote(path)
        const stats = await lstatOrUndefined(folder)
        if (!stats) return undefined
        if ((stats.mode & typeMask) !== directoryBit)
          throw new BackupError('target-missing')
        const entries = await call<
          { filename: string; attrs: { mode: number; size?: number } }[]
        >((callback) => sftp.readdir(folder, callback))
        return entries
          .filter(({ filename }) => filename !== '.' && filename !== '..')
          .map(({ filename, attrs }): TargetEntry => {
            if ((attrs.mode & typeMask) === regularBit)
              return {
                name: filename,
                kind: 'file',
                size: typeof attrs.size === 'number' ? attrs.size : undefined,
              }
            return {
              name: filename,
              kind:
                (attrs.mode & typeMask) === directoryBit ? 'folder' : 'other',
            }
          })
      } catch (error) {
        translate(error)
      }
    },

    async makeFolder(path) {
      try {
        const folder = remote(path)
        const stats = await lstatOrUndefined(folder)
        if (stats) {
          if ((stats.mode & typeMask) !== directoryBit)
            throw new BackupError('target-missing')
          return
        }
        await call((callback) => sftp.mkdir(folder, { mode: 0o700 }, callback))
      } catch (error) {
        translate(error)
      }
    },

    async writeFile(path, temporaryName, content) {
      return writeFile(path, temporaryName, content, false)
    },

    async replaceFile(path, temporaryName, content, signal) {
      const repair = writeFile(path, temporaryName, content, true, signal)
      if (signal) activeRepair = repair
      try {
        return (await repair) !== undefined
      } finally {
        if (activeRepair === repair) activeRepair = undefined
      }
    },

    async fileSize(path) {
      try {
        const stats = await lstatOrUndefined(remote(path))
        if (!stats || (stats.mode & typeMask) !== regularBit) return undefined
        const { size } = stats as { size?: number }
        // A file that is there but cannot be measured stops the run: taken
        // as missing, the clean-up could remove the last good copy.
        if (typeof size !== 'number') throw new BackupError('failed')
        return size
      } catch (error) {
        translate(error)
      }
    },

    async readFile(path, maxBytes) {
      try {
        const chunks: Buffer[] = []
        for await (const chunk of readChunks(path, maxBytes)) chunks.push(chunk)
        return Buffer.concat(chunks)
      } catch (error) {
        translate(error)
      }
    },

    async checksum(path, expectedSize, signal) {
      try {
        if (!Number.isSafeInteger(expectedSize) || expectedSize < 0)
          throw new BackupError('failed')
        const hash = createHash('sha256')
        for await (const chunk of readChunks(
          path,
          expectedSize,
          expectedSize,
          signal,
        ))
          hash.update(chunk)
        checkAborted(signal)
        return hash.digest('hex')
      } catch (error) {
        checkAborted(signal)
        translate(error)
      }
    },

    async rename(from, to) {
      try {
        const target = remote(to)
        if (await lstatOrUndefined(target)) throw new BackupError('failed')
        await call((callback) => sftp.rename(remote(from), target, callback))
      } catch (error) {
        translate(error)
      }
    },

    async removeFile(path) {
      try {
        await call((callback) => sftp.unlink(remote(path), callback))
      } catch (error) {
        if (
          error instanceof Error &&
          'code' in error &&
          error.code === noSuchFile
        )
          return
        translate(error)
      }
    },

    async removeFolder(path) {
      try {
        await call((callback) => sftp.rmdir(remote(path), callback))
      } catch (error) {
        if (
          error instanceof Error &&
          'code' in error &&
          error.code === noSuchFile
        )
          return
        translate(error)
      }
    },

    async close() {
      // On stop, let the repair close and remove its temporary file first.
      if (activeRepair) await activeRepair.catch(() => undefined)
      sftp.end()
      client.end()
    },
  }
}
