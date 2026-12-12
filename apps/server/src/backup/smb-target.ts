import { execFile, spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { mkdtemp, open, rm, unlink, type FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import type { BackupErrorKind } from '@postfuchs/shared'
import type { Secret } from '../config.js'
import { errorCode } from '../ingestion/errors.js'
import { homeAddress } from './home-network.js'
import { remoteSession, type RemoteSession } from './remote-session.js'
import {
  BackupError,
  checkAborted,
  type BackupTarget,
  type TargetEntry,
} from './target.js'

export const smbTimeouts = {
  requestSeconds: 60,
  operationMs: 120_000,
}

export type SmbTargetOptions = {
  host: string
  port?: number
  share: string
  path: string
  username: string
  password: Secret
  encryption: 'required' | 'allow-unencrypted'
  operationMs?: number
  smbclientPath?: string
}

const missingStatuses = [
  'NO_SUCH_FILE',
  'OBJECT_NAME_NOT_FOUND',
  'OBJECT_PATH_NOT_FOUND',
]
const encryptionRequired =
  "Encryption required and server doesn't support SMB3 encryption"

const statusKinds: Record<string, BackupErrorKind> = {
  LOGON_FAILURE: 'login-failed',
  WRONG_PASSWORD: 'login-failed',
  ACCOUNT_DISABLED: 'login-failed',
  ACCOUNT_LOCKED_OUT: 'login-failed',
  PASSWORD_EXPIRED: 'login-failed',
  ACCOUNT_RESTRICTION: 'login-failed',
  BAD_NETWORK_NAME: 'share-missing',
  IO_TIMEOUT: 'unreachable',
  CONNECTION_REFUSED: 'unreachable',
  HOST_UNREACHABLE: 'unreachable',
  NETWORK_UNREACHABLE: 'unreachable',
  CONNECTION_RESET: 'unreachable',
  CONNECTION_DISCONNECTED: 'unreachable',
  ACCESS_DENIED: 'target-not-writable',
  DISK_FULL: 'target-full',
  QUOTA_EXCEEDED: 'target-full',
}

type CommandOptions = {
  signal?: AbortSignal
  input?: Readable
  onWritten?: (bytes: number) => void
  download?: (chunk: Buffer) => void
  listing?: boolean
  ignore?: readonly string[]
  opening?: boolean
  probeSmb2?: boolean
}

class Smb2ProbeNeeded extends BackupError {
  constructor(readonly protocol: 'SMB2_10') {
    super('failed')
  }
}

class DownloadConsumerError extends Error {
  constructor(cause: unknown) {
    super('Download consumer failed', { cause })
  }
}

export function smb2ProbeProtocol(code: number | null, diagnostics: string) {
  if (
    code === 1 &&
    diagnostics.includes(encryptionRequired) &&
    /^tree connect failed: NT_STATUS_ENCRYPTION_FAILED$/mu.test(diagnostics) &&
    diagnostics.match(/NT_STATUS_[A-Z0-9_]+/gu)?.length === 1
  )
    return 'SMB2_10'
  return undefined
}

function commandResult(
  code: number | null,
  diagnostics: string,
  { ignore, opening, probeSmb2 }: CommandOptions,
  allowUnencrypted: boolean,
) {
  const encryptionWarning = diagnostics.includes(encryptionRequired)
  if (encryptionWarning && !allowUnencrypted)
    throw new BackupError('encryption-unavailable')
  if (probeSmb2 && allowUnencrypted) {
    const protocol = smb2ProbeProtocol(code, diagnostics)
    if (protocol) throw new Smb2ProbeNeeded(protocol)
  }
  const statuses = Array.from(
    diagnostics.matchAll(/NT_STATUS_([A-Z0-9_]+)/gu),
    (match) => match[1]!,
  )
  if (statuses.length === 0 && !diagnostics.includes('NT_STATUS_')) {
    if (code === 0) return true
    throw new BackupError(
      encryptionWarning ? 'encryption-unavailable' : 'failed',
    )
  }

  if (
    (opening || /^cd .+NT_STATUS_/mu.test(diagnostics)) &&
    statuses.some((status) => missingStatuses.includes(status))
  )
    throw new BackupError('target-missing')

  if (
    code !== null &&
    statuses.length &&
    statuses.every((status) => ignore?.includes(status))
  )
    return false

  const status = statuses[0]
  if (status === 'NOT_A_DIRECTORY') throw new BackupError('target-missing')
  if (/^session setup failed: NT_STATUS_ACCESS_DENIED\s*$/mu.test(diagnostics))
    throw new BackupError('login-failed')
  const negotiationFailed =
    /^(?:protocol negotiation failed|Protocol negotiation to server [^\r\n]+ failed):/mu.test(
      diagnostics,
    )
  if (status === 'CONNECTION_DISCONNECTED' && negotiationFailed)
    throw new BackupError('negotiation-failed')
  if (
    (status === 'INVALID_NETWORK_RESPONSE' || status === 'NOT_SUPPORTED') &&
    (opening ||
      negotiationFailed ||
      /^(?:session setup|tree connect) failed/mu.test(diagnostics))
  )
    throw new BackupError('negotiation-failed')
  throw new BackupError((status && statusKinds[status]) || 'failed')
}

const clientEnvironment = () => ({
  PATH: process.env.PATH ?? '/usr/bin:/bin',
  LC_ALL: 'C',
})

type InputPipe = {
  reader: FileHandle
  writer: FileHandle
  pathHandle: FileHandle
}

const execFileAsync = promisify(execFile)
const linuxOPath = 0x200000

async function inputPipes(
  count: number,
  signal: AbortSignal,
  operationMs: number,
) {
  const handles: FileHandle[] = []
  const pipes: InputPipe[] = []
  try {
    const directory = await mkdtemp(join(tmpdir(), 'postfuchs-smb-'))
    try {
      for (let index = 0; index < count; index += 1) {
        checkAborted(signal)
        const path = join(directory, String(index))
        await execFileAsync('mkfifo', ['-m', '600', '--', path], {
          env: clientEnvironment(),
          signal,
          timeout: operationMs,
          killSignal: 'SIGKILL',
        })
        // Open the reader without waiting for a writer. smbclient reopens
        // /dev/fd/N in blocking mode, which requires a FIFO, not a socket pair.
        const reader = await open(
          path,
          constants.O_RDONLY | constants.O_NONBLOCK,
        )
        handles.push(reader)
        const writer = await open(path, constants.O_WRONLY)
        handles.push(writer)
        // Keep the unlinked FIFO reachable in the child without adding a reader.
        const pathHandle = await open(path, linuxOPath)
        handles.push(pathHandle)
        await unlink(path)
        pipes.push({ reader, writer, pathHandle })
      }
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
    return pipes
  } catch {
    await Promise.allSettled(handles.map((handle) => handle.close()))
    checkAborted(signal)
    throw new BackupError('failed')
  }
}

async function waitForPipeReader(writer: FileHandle, signal: AbortSignal) {
  // Reopening a FIFO for writing succeeds only while it has a reader.
  // Keep the original writer open so the client's blocking open can complete.
  const path = `/dev/fd/${writer.fd}`
  for (;;) {
    checkAborted(signal)
    let probe: FileHandle
    try {
      probe = await open(path, constants.O_WRONLY | constants.O_NONBLOCK)
    } catch (error) {
      if (errorCode(error) !== 'ENXIO') throw error
      await delay(10, undefined, { signal })
      continue
    }
    await probe.close()
    return
  }
}

async function writePipe(
  writer: FileHandle,
  chunk: Buffer,
  onWritten?: (bytes: number) => void,
) {
  let offset = 0
  while (offset < chunk.length) {
    const { bytesWritten } = await writer.write(
      chunk,
      offset,
      Math.min(chunk.length - offset, 64 * 1024),
    )
    if (!bytesWritten) throw new BackupError('failed')
    offset += bytesWritten
    onWritten?.(bytesWritten)
  }
}

async function runClient(
  options: SmbTargetOptions,
  args: string[],
  command: CommandOptions,
  signal: AbortSignal,
) {
  checkAborted(signal)
  const operationMs = options.operationMs ?? smbTimeouts.operationMs
  const pipes = await inputPipes(command.input ? 2 : 1, signal, operationMs)
  const [credentials, upload] = pipes as [InputPipe, InputPipe?]
  try {
    checkAborted(signal)
    const child = spawn(options.smbclientPath ?? 'smbclient', args, {
      env: clientEnvironment(),
      stdio: [
        'ignore',
        'pipe',
        'pipe',
        ...pipes.map(({ pathHandle }) => pathHandle.fd),
      ],
    })
    const transfer = new AbortController()
    let failure: BackupError | DownloadConsumerError | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const stop = (
      error: BackupError | BackupErrorKind | DownloadConsumerError,
    ) => {
      failure ??= typeof error === 'string' ? new BackupError(error) : error
      clearTimeout(timer)
      child.kill('SIGKILL')
      transfer.abort()
    }
    const resetTimer = () => {
      clearTimeout(timer)
      timer = setTimeout(() => stop('timeout'), operationMs)
    }
    const onAbort = () => stop('interrupted')
    const exited = new Promise<number | null>((resolve) => {
      child.once('error', () => stop('failed'))
      child.once('close', resolve)
    })
    resetTimer()
    signal.addEventListener('abort', onAbort, { once: true })
    if (signal.aborted) onAbort()

    const errors: Buffer[] = []
    const listing: Buffer[] = []
    let errorBytes = 0
    let outputBytes = 0
    child.stderr!.on('data', (chunk: Buffer) => {
      errorBytes += chunk.length
      if (errorBytes > 64 * 1024) stop('failed')
      else errors.push(chunk)
    })
    child.stdout!.on('data', (chunk: Buffer) => {
      if (failure) return
      if (command.download) {
        try {
          command.download(chunk)
          resetTimer()
        } catch (error) {
          stop(
            error instanceof BackupError
              ? error
              : new DownloadConsumerError(error),
          )
        }
      } else {
        outputBytes += chunk.length
        if (outputBytes > 16 * 1024 * 1024) stop('failed')
        else if (command.listing) listing.push(chunk)
      }
    })
    child.stderr!.on('error', () => stop('failed'))
    child.stdout!.on('error', () => stop('failed'))

    const closeReaders = Promise.all(
      pipes.flatMap(({ reader, pathHandle }) => [
        reader.close(),
        pathHandle.close(),
      ]),
    )
    // A client that fails before reading a pipe may leave EPIPE. Its own
    // diagnostic takes precedence over that secondary error.
    const sent = async (writer: FileHandle, send: () => Promise<void>) => {
      try {
        await closeReaders
        await waitForPipeReader(writer, transfer.signal)
        await send()
        return true
      } catch (error) {
        if (errorCode(error) !== 'EPIPE' && !transfer.signal.aborted)
          stop(error instanceof BackupError ? error : 'failed')
        return false
      } finally {
        await writer.close()
      }
    }
    const auth = sent(credentials.writer, () =>
      writePipe(
        credentials.writer,
        Buffer.from(
          `username=${options.username}\npassword=${options.password.reveal()}\n`,
        ),
      ),
    )
    const data =
      upload &&
      command.input &&
      sent(upload.writer, () =>
        pipeline(
          command.input!,
          async (source) => {
            for await (const chunk of source) {
              checkAborted(transfer.signal)
              const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
              await writePipe(upload.writer, buffer, (bytes) => {
                command.onWritten?.(bytes)
                if (!failure) resetTimer()
              })
            }
          },
          { signal: transfer.signal },
        ),
      )
    const sentAll = Promise.allSettled([auth, data])
    const code = await exited
    clearTimeout(timer)
    signal.removeEventListener('abort', onAbort)
    transfer.abort()
    const results = await sentAll
    if (failure) throw failure
    const lines: string[] = []
    const diagnostics = [Buffer.concat(errors).toString('utf8')]
    if (command.listing) {
      // -E would move the entire listing to stderr. Handle diagnostics from
      // either stream while keeping status-like strings in filenames intact.
      for (const line of Buffer.concat(listing)
        .toString('utf8')
        .split(/\r?\n/u)) {
        if (
          !listingEntry.test(line) &&
          (line.includes('NT_STATUS_') || line.includes(encryptionRequired))
        )
          diagnostics.push(line)
        else lines.push(line)
      }
    }
    // Samba also prints this warning in desired mode, where it can continue
    // with signing. In required mode the same message always fails the command.
    const succeeded = commandResult(
      code,
      diagnostics.join('\n'),
      command,
      options.encryption === 'allow-unencrypted',
    )
    if (
      succeeded &&
      results.some(
        (result) => result.status === 'rejected' || result.value === false,
      )
    )
      throw new BackupError('failed')
    if (!succeeded) return undefined
    return { entries: command.listing ? parseListing(lines) : undefined }
  } finally {
    await Promise.allSettled(
      pipes.flatMap(({ reader, writer, pathHandle }) => [
        reader.close(),
        writer.close(),
        pathHandle.close(),
      ]),
    )
  }
}

const listingEntry =
  /^ {2}(.+?) +([A-Za-z]*) +(\d+) +[A-Za-z]{3} [A-Za-z]{3} +\d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/u

/** Parses listing columns from the right, where spaces are unambiguous. */
export function parseListing(lines: string[]) {
  const entries: TargetEntry[] = []
  for (const line of lines) {
    if (
      /^\s*$/u.test(line) ||
      /^\s*\d+ blocks of size \d+\. \d+ blocks available\s*$/u.test(line)
    )
      continue
    const entry = listingEntry.exec(line)
    if (!entry) throw new BackupError('failed')
    const [, name, attributes, bytes] = entry
    const size = Number(bytes)
    if (!Number.isSafeInteger(size)) throw new BackupError('failed')
    if (name === '.' || name === '..') continue
    // The NAS resolves its own links. PostFuchs cannot see them reliably,
    // and restore verifies every file by size and checksum.
    if (attributes!.includes('D')) entries.push({ name: name!, kind: 'folder' })
    else entries.push({ name: name!, kind: 'file', size })
  }
  return entries
}

export type SmbSession = RemoteSession

interface SmbTarget extends BackupTarget {
  open(signal?: AbortSignal): Promise<SmbSession>
}

export function smbTarget(options: SmbTargetOptions): SmbTarget {
  return {
    async open(signal) {
      checkAborted(signal)
      const address = await homeAddress(options.host)
      checkAborted(signal)
      if (
        !/^[A-Za-z0-9 ._$-]+$/u.test(options.share) ||
        (options.path !== '' &&
          !/^\/?[A-Za-z0-9_-][A-Za-z0-9 ._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9 ._-]*)*$/u.test(
            options.path,
          )) ||
        !options.username ||
        [options.username, options.password.reveal()].some(
          (line) => /[\r\n]/u.test(line) || line.includes('\0'),
        )
      )
        throw new BackupError('failed')

      let maxProtocol = 'SMB3'
      const args = () => [
        `//${address}/${options.share}`,
        '-p',
        String(options.port ?? 445),
        '-I',
        address,
        '-t',
        String(smbTimeouts.requestSeconds),
        '-s',
        '/dev/null',
        '-A',
        '/dev/fd/3',
        '--use-kerberos=disabled',
        '--option=client min protocol=SMB2_02',
        `--option=client max protocol=${maxProtocol}`,
        ...(options.encryption === 'allow-unencrypted'
          ? [
              '--option=client smb encrypt=desired',
              '--option=client signing=required',
            ]
          : ['--option=client smb encrypt=required']),
        ...(options.path ? ['-D', options.path.replace(/^\//u, '')] : []),
      ]
      const closed = new AbortController()
      const active = new Set<ReturnType<typeof runClient>>()
      const sessionSignal = signal
        ? AbortSignal.any([signal, closed.signal])
        : closed.signal

      async function run(command: string, operation: CommandOptions = {}) {
        const signal = operation.signal
          ? AbortSignal.any([operation.signal, sessionSignal])
          : sessionSignal
        const work = runClient(
          options,
          [...args(), ...(operation.listing ? [] : ['-E']), '-c', command],
          operation,
          signal,
        )
        active.add(work)
        try {
          return await work
        } catch (error) {
          checkAborted(signal)
          if (error instanceof DownloadConsumerError) throw error.cause
          if (error instanceof BackupError) throw error
          throw new BackupError('failed')
        } finally {
          active.delete(work)
        }
      }

      try {
        await run('pwd', { opening: true, probeSmb2: true })
      } catch (error) {
        if (!(error instanceof Smb2ProbeNeeded)) throw error
        // Some Samba builds fail the tree connection after negotiating SMB2
        // with an SMB3 maximum. Retry only the non-writing probe, with signing
        // still required, before sending any backup data.
        maxProtocol = error.protocol
        await run('pwd', { opening: true })
      }

      async function listing(
        pattern: string,
        ignore: readonly string[],
        signal?: AbortSignal,
      ) {
        const found = await run(`ls ${pattern}`, {
          signal,
          ignore,
          listing: true,
        })
        return found?.entries
      }

      async function entry(path: string, signal?: AbortSignal) {
        const entries = await listing(path, missingStatuses, signal)
        if (!entries) return undefined
        if (entries.length !== 1) throw new BackupError('failed')
        return entries[0]!
      }

      async function remove(command: 'del' | 'rmdir', path: string) {
        await run(`${command} ${path}`, { ignore: missingStatuses })
      }

      return remoteSession(
        {
          list: (path, signal) => listing(`${path}/*`, missingStatuses, signal),
          entry,
          async createFolder(path) {
            return Boolean(
              await run(`mkdir ${path}`, { ignore: ['OBJECT_NAME_COLLISION'] }),
            )
          },
          async upload(path, input, signal) {
            let bytes = 0
            await run(`put /dev/fd/4 ${path}`, {
              input,
              signal,
              onWritten: (written) => {
                bytes += written
              },
            })
            return bytes
          },
          async move(from, to, overwrite, signal) {
            await run(`rename ${from} ${to}${overwrite ? ' -f' : ''}`, {
              signal,
            })
          },
          async download(path, onChunk, signal) {
            await run(`get ${path} -`, { signal, download: onChunk })
          },
          removeFile: (path) => remove('del', path),
          removeFolder: (path) => remove('rmdir', path),
          async close() {
            closed.abort()
            await Promise.allSettled(active)
          },
        },
        { canReplace: true },
      )
    },
  }
}
