import { addAbortListener } from 'node:events'
import type { Socket } from 'node:net'
import { posix } from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { TLSSocket } from 'node:tls'
import type { BackupErrorKind } from '@postfuchs/shared'
import { Client, FTPError, type FileInfo, type FTPContext } from 'basic-ftp'
import {
  connectForPassiveTransfer,
  parseEpsvResponse,
  parsePasvResponse,
} from 'basic-ftp/dist/transfer.js'
import type { Secret } from '../config.js'
import { errorCode } from '../ingestion/errors.js'
import {
  certificateProbeError,
  certificateProbeSignal,
  probeCertificate,
  type CertificateProbeOptions,
} from './certificate-probe.js'
import { homeAddress } from './home-network.js'
import {
  remoteSession,
  type RemotePrimitives,
  type RemoteSession,
} from './remote-session.js'
import { BackupError, checkAborted, type TargetEntry } from './target.js'
import {
  checkPeer,
  guardSocket,
  tlsOptions,
  type CertificateTrust,
} from './tls-trust.js'

export type FtpTargetOptions = {
  host: string
  port: number
  encryption: 'tls' | 'none'
  path: string
  username: string
  password: Secret
  trust?: Omit<CertificateTrust, 'host'>
  operationMs?: number
}

const networkErrors = new Set([
  'ECONNABORTED',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTDOWN',
  'EHOSTUNREACH',
  'ENETDOWN',
  'ENETRESET',
  'ENETUNREACH',
  'EPIPE',
])

function isReply(error: unknown, code: number) {
  return error instanceof FTPError && error.code === code
}

function safeError(error: unknown) {
  if (error instanceof BackupError) return new BackupError(error.kind)
  if (error instanceof FTPError)
    return new BackupError(
      error.code === 452 || error.code === 552 ? 'target-full' : 'failed',
    )
  const code = errorCode(error)
  if (
    code === 'ETIMEDOUT' ||
    (error instanceof Error &&
      /^(?:Timeout \((?:control|data) socket\)|Timeout when trying to open data connection to )/u.test(
        error.message,
      ))
  )
    return new BackupError('timeout')
  if (
    networkErrors.has(code) ||
    (error instanceof Error &&
      /^(?:Server sent FIN packet unexpectedly|Server closed connection unexpectedly|Socket closed due to transmission error)/u.test(
        error.message,
      ))
  )
    return new BackupError('unreachable')
  return new BackupError('failed')
}

async function mapReply<T>(
  command: Promise<T>,
  code: number,
  kind: BackupErrorKind,
) {
  try {
    return await command
  } catch (error) {
    if (isReply(error, code)) throw new BackupError(kind)
    throw error
  }
}

async function requireEncryption(command: ReturnType<Client['send']>) {
  try {
    const reply = await command
    if (reply.code < 200 || reply.code >= 300)
      throw new BackupError('encryption-unavailable')
  } catch (error) {
    if (error instanceof FTPError)
      throw new BackupError('encryption-unavailable')
    throw error
  }
}

export async function fetchFtpCertificate(options: CertificateProbeOptions) {
  try {
    const address = await homeAddress(options.host)
    const signal = certificateProbeSignal(options)
    if (signal.aborted) throw certificateProbeError(options)
    const client = new Client(0)
    const abort = addAbortListener(signal, () => {
      client.ftp.socket.destroy()
      client.close()
    })
    try {
      await client.connect(address, options.port)
      await requireEncryption(client.send('AUTH TLS'))
      return await probeCertificate(options, address, signal, client.ftp.socket)
    } catch (error) {
      if (signal.aborted) throw certificateProbeError(options)
      throw error
    } finally {
      abort[Symbol.dispose]()
      client.ftp.socket.destroy()
      client.close()
    }
  } catch (error) {
    throw safeError(error)
  }
}

async function upgrade(
  client: Client,
  trust: CertificateTrust,
  address: string,
  port: number,
  timeout: number,
  signal?: AbortSignal,
) {
  // basic-ftp stops the control command timer before starting the handshake.
  let timer: ReturnType<typeof setTimeout> | undefined
  let abort: Disposable | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new BackupError('timeout')), timeout)
    abort =
      signal &&
      addAbortListener(signal, () => reject(new BackupError('interrupted')))
  })
  try {
    await Promise.race([
      requireEncryption(client.useTLS(tlsOptions(trust, address, port))),
      deadline,
    ])
    checkPeer(client.ftp.socket as TLSSocket, trust)
  } finally {
    clearTimeout(timer)
    abort?.[Symbol.dispose]()
  }
}

function guardDataSocket(ftp: FTPContext, trust: CertificateTrust) {
  const control = ftp.socket as TLSSocket
  const socket = ftp.dataSocket as TLSSocket
  const getPeerCertificate = socket.getPeerCertificate.bind(socket)
  // Node does not expose a peer certificate on a resumed TLS session.
  // Only resume the verified control session or tickets renewed from it.
  socket.getPeerCertificate = ((detailed?: boolean) => {
    const peer = getPeerCertificate(detailed)
    if (!peer?.raw && socket.isSessionReused())
      return control.getPeerCertificate(detailed)
    return peer
  }) as TLSSocket['getPeerCertificate']
  // Node can report the cached cipher before confirming session resumption.
  // Both guardSocket and basic-ftp use getCipher to detect a completed handshake.
  Object.defineProperty(socket, 'getCipher', {
    configurable: true,
    value: () => undefined,
  })
  guardSocket(socket, trust)
  socket.once('secureConnect', () => {
    if (!socket.destroyed) Reflect.deleteProperty(socket, 'getCipher')
  })
  socket.removeAllListeners('session')
  socket.on('session', (ticket: Buffer) => {
    if (!socket.destroyed && socket.isSessionReused())
      ftp.tlsSessionStore = ticket
  })
}

function targetEntry(file: FileInfo): TargetEntry {
  const { name } = file
  if (/^[A-Za-z0-9._-]{1,128}$/u.test(name)) {
    if (file.isFile) return { name, kind: 'file', size: file.size }
    if (file.isDirectory) return { name, kind: 'folder' }
  }
  return { name, kind: 'other' }
}

class ChunkFailure {
  constructor(readonly error: unknown) {}
}

function ftpPrimitives(
  connection: () => Promise<Client>,
  close: () => Promise<void>,
): RemotePrimitives {
  /**
   * Runs one exchange with the server. After a failure without a clean reply
   * the control connection may be out of step: the library closes it when a
   * stream fails, and a late reply to an aborted transfer would answer the
   * next command. The next exchange then starts on a fresh connection,
   * unless the server showed a certificate that is not the trusted one.
   */
  let refused: BackupError | undefined
  async function use<T>(work: (client: Client) => Promise<T>) {
    if (refused) throw new BackupError(refused.kind)
    const client = await connection()
    try {
      return await work(client)
    } catch (error) {
      if (
        error instanceof BackupError &&
        (error.kind === 'certificate-changed' ||
          error.kind === 'certificate-unconfirmed')
      )
        refused = error
      if (!(error instanceof FTPError)) client.close()
      throw error
    }
  }

  async function listing(path: string) {
    return (await use((client) => client.list(path)))
      .filter(({ name }) => name !== '.' && name !== '..')
      .map(targetEntry)
  }

  /**
   * Looks the name up in the listing of its folder. A missing folder lists
   * as empty on some servers, so the name is then missing as well.
   */
  async function entry(path: string): Promise<TargetEntry | undefined> {
    const parent = posix.dirname(path)
    const name = posix.basename(path)
    return (await listing(parent)).find((candidate) => candidate.name === name)
  }

  async function write<T>(
    path: string,
    command: (client: Client) => Promise<T>,
  ) {
    try {
      return await use(command)
    } catch (error) {
      if (!isReply(error, 550)) throw error
      const parent = posix.dirname(path)
      throw new BackupError(
        parent === '.' || (await entry(parent))?.kind === 'folder'
          ? 'target-not-writable'
          : 'target-missing',
      )
    }
  }

  async function remove(command: 'DELE' | 'RMD', path: string) {
    try {
      await use((client) => client.send(`${command} ${path}`))
    } catch (error) {
      if (!isReply(error, 550)) throw error
      if (await entry(path)) throw new BackupError('target-not-writable')
    }
  }

  return {
    async list(path) {
      const folder = await entry(path)
      if (!folder) return undefined
      if (folder.kind !== 'folder') throw new BackupError('target-missing')
      return listing(path)
    },
    entry,
    async createFolder(path) {
      try {
        await use((client) => client.send(`MKD ${path}`))
        return true
      } catch (error) {
        if (!isReply(error, 550)) throw error
        if ((await entry(path))?.kind === 'folder') return false
        const parent = posix.dirname(path)
        throw new BackupError(
          parent === '.' || (await entry(parent))?.kind === 'folder'
            ? 'target-not-writable'
            : 'target-missing',
        )
      }
    },
    async upload(path, input) {
      let bytes = 0
      const count = new PassThrough({
        transform(chunk: Buffer, _encoding, callback) {
          bytes += chunk.length
          callback(null, chunk)
        },
      })
      let reading: Promise<void> | undefined
      try {
        await write(path, (client) => {
          const transfer = client.uploadFrom(count, path)
          reading = pipeline(input, count)
          void reading.catch(() => undefined)
          return transfer
        })
        await reading
        return bytes
      } finally {
        count.destroy()
        await reading?.catch(() => undefined)
      }
    },
    async move(from, to, overwrite) {
      if (overwrite) await write(to, (client) => client.send(`DELE ${to}`))
      await write(to, (client) => client.rename(from, to))
    },
    async download(path, onChunk) {
      let failure: ChunkFailure | undefined
      const output = new Writable({
        write(chunk: Buffer, _encoding, callback) {
          try {
            onChunk(chunk)
            callback()
          } catch (error) {
            failure = new ChunkFailure(error)
            callback(new BackupError('failed'))
          }
        },
      })
      try {
        await use((client) => client.downloadTo(output, path))
      } catch (error) {
        throw failure ?? error
      }
    },
    removeFile: (path) => remove('DELE', path),
    removeFolder: (path) => remove('RMD', path),
    close,
  }
}

export function ftpTarget(options: FtpTargetOptions): {
  open(signal?: AbortSignal): Promise<RemoteSession>
} {
  return {
    async open(signal) {
      checkAborted(signal)
      const password = options.password.reveal()
      const forbidden = /[\r\n\0]/u
      if (
        forbidden.test(options.username) ||
        forbidden.test(password) ||
        forbidden.test(options.path)
      )
        throw new BackupError('failed')
      const timeout = options.operationMs ?? 60_000
      if (
        !Number.isInteger(timeout) ||
        timeout < 1 ||
        timeout > 2 ** 31 - 1 ||
        !Number.isInteger(options.port) ||
        options.port < 1 ||
        options.port > 65535
      )
        throw new BackupError('failed')
      const address = await homeAddress(options.host).catch(
        (error: unknown) => {
          checkAborted(signal)
          throw safeError(error)
        },
      )
      checkAborted(signal)
      const trust =
        options.encryption === 'tls'
          ? { ...(options.trust ?? { pinned: null }), host: options.host }
          : undefined
      let client = new Client(timeout)
      let pendingDataSocket: Socket | undefined
      let interrupted = false
      const interrupt = () => {
        interrupted = true
        pendingDataSocket?.destroy(new BackupError('interrupted'))
        client.ftp.socket.destroy()
        client.close()
      }

      /** Connects, checks the certificate and logs in, every time alike. */
      async function connect(signal?: AbortSignal) {
        const next = new Client(timeout)
        client = next
        next.ftp.verbose = false
        try {
          await next.connect(address, options.port)
          if (trust) {
            await upgrade(next, trust, address, options.port, timeout, signal)
            checkAborted(signal)
          }
          await mapReply(
            next.login(options.username, password),
            530,
            'login-failed',
          )
          if (trust) {
            await requireEncryption(next.send('PBSZ 0'))
            await requireEncryption(next.send('PROT P'))
          }
          await next.send('TYPE I')
          await next.sendIgnoringError('STRU F')
          await next.sendIgnoringError('OPTS UTF8 ON')
          const features = await next.features()
          // Without these facts a listing could report every size as 0.
          if (features.has('MLST'))
            await next.sendIgnoringError('OPTS MLST type;size;')
          next.availableListCommands = features.has('MLST')
            ? ['MLSD', 'LIST -a', 'LIST']
            : ['LIST -a', 'LIST']

          next.prepareTransfer = async (ftp) => {
            let reply = await next.sendIgnoringError('EPSV')
            let port: number
            if (reply.code === 552) throw new BackupError('target-full')
            if (reply.code >= 400) {
              reply = await next.send('PASV')
              if (reply.code !== 227) throw new BackupError('failed')
              port = parsePasvResponse(reply.message).port
            } else {
              if (reply.code !== 229) throw new BackupError('failed')
              port = parseEpsvResponse(reply.message)
            }
            if (port < 1 || port > 65535) throw new BackupError('failed')

            // The library publishes this socket only after TCP connect.
            const newSocket = ftp._newSocket
            ftp._newSocket = () => (pendingDataSocket = newSocket.call(ftp))
            try {
              await connectForPassiveTransfer(address, port, ftp)
              if (trust) guardDataSocket(ftp, trust)
            } finally {
              ftp._newSocket = newSocket
              pendingDataSocket = undefined
            }
            return reply
          }
          if (options.path)
            await mapReply(next.cd(options.path), 550, 'target-missing')
          checkAborted(signal)
        } catch (error) {
          next.ftp.socket.destroy()
          next.close()
          checkAborted(signal)
          throw safeError(error)
        }
      }

      const abort = signal && addAbortListener(signal, interrupt)
      try {
        await connect(signal)
      } catch (error) {
        abort?.[Symbol.dispose]()
        throw error
      }

      let tail = Promise.resolve()
      let closing: Promise<void> | undefined
      function enqueue<T>(operation: () => Promise<T>, signal?: AbortSignal) {
        if (closing || interrupted)
          return Promise.reject(
            new BackupError(interrupted ? 'interrupted' : 'failed'),
          )
        const result = tail.then(async () => {
          if (interrupted) throw new BackupError('interrupted')
          if (closing) throw new BackupError('failed')
          checkAborted(signal)
          const abort = signal && addAbortListener(signal, interrupt)
          try {
            const value = await operation()
            if (interrupted) throw new BackupError('interrupted')
            return value
          } catch (error) {
            if (error instanceof ChunkFailure) throw error.error
            if (interrupted) throw new BackupError('interrupted')
            throw safeError(error)
          } finally {
            abort?.[Symbol.dispose]()
          }
        })
        tail = result.then(
          () => undefined,
          () => undefined,
        )
        return result
      }

      const session = remoteSession(
        ftpPrimitives(
          async () => {
            if (client.closed) {
              // After an abort (such as revoked access) or while closing,
              // never log in again, not even to clean up.
              if (interrupted) throw new BackupError('interrupted')
              if (closing) throw new BackupError('failed')
              checkAborted(signal)
              await connect()
            }
            return client
          },
          () => {
            closing ??= tail.then(() => {
              abort?.[Symbol.dispose]()
              client.close()
            })
            return closing
          },
        ),
        { canReplace: false },
      )
      // Keep checks and the commands they protect in the same queue slot.
      return {
        canReplace: session.canReplace,
        list: (path) => enqueue(() => session.list(path)),
        makeFolder: (path) => enqueue(() => session.makeFolder(path)),
        writeFile(path, name, input) {
          // A source can fail while it is still waiting for its queue slot.
          const ignore = () => undefined
          input.on('error', ignore)
          return enqueue(() => session.writeFile(path, name, input)).finally(
            () => input.off('error', ignore),
          )
        },
        replaceFile: (path, name, input, signal) =>
          enqueue(() => session.replaceFile(path, name, input, signal), signal),
        fileSize: (path) => enqueue(() => session.fileSize(path)),
        checksum: (path, size, signal) =>
          enqueue(() => session.checksum(path, size, signal), signal),
        readFile: (path, size) => enqueue(() => session.readFile(path, size)),
        downloadFile: (path, size, consume) =>
          enqueue(() => session.downloadFile(path, size, consume)),
        rename: (from, to) => enqueue(() => session.rename(from, to)),
        removeFile: (path) => enqueue(() => session.removeFile(path)),
        removeFolder: (path) => enqueue(() => session.removeFolder(path)),
        close: session.close,
      }
    },
  }
}
