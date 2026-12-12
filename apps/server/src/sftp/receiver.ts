import { createServer, type Server as NetServer, type Socket } from 'node:net'
import {
  checkPhoto,
  maxUploadBytes,
  scannerFolders,
  scannerUsernameSchema,
  type Intake,
  type ScannerAttemptResult,
  type ScannerFolder,
  type ScannerHandshake,
  type ScannerRefusedOperation,
} from '@postfuchs/shared'
import { normalizeIP } from '@fastify/rate-limit'
import type { FastifyBaseLogger } from 'fastify'
// ssh2 is a CommonJS package: Node offers only its default export to ESM.
import ssh2, {
  type AuthContext,
  type Connection,
  type NegotiatedAlgorithms,
  type SFTPWrapper,
} from 'ssh2'
import { verifyPassword } from '../auth/passwords.js'
import { ReceiveError, type ReceivingFile } from '../ingestion/scanner.js'
import { detectOriginal } from '../ingestion/kind.js'
import { displayFileName } from '../ingestion/status.js'
import type { ScannerStore } from './accounts.js'
import type { ScannerActivity, ScannerProblemKind } from './activity.js'
import { isLegacyMethod, offeredAlgorithms } from './algorithms.js'
import { LoginBrake } from './brake.js'
import type { HostKey } from './host-keys.js'
import {
  folderOf,
  isAcceptableFileName,
  resolveVirtualPath,
  virtualPathText,
  type VirtualPath,
} from './paths.js'

const { Server, utils } = ssh2
type Server = InstanceType<typeof Server>
const { OPEN_MODE, STATUS_CODE } = utils.sftp

/** Limits of the SFTP receiver; tests may lower them. */
export const receiverLimits = {
  maxConnections: 4,
  maxConnectionsPerAddress: 2,
  /** From connecting until signed in. */
  loginTimeoutMs: 30_000,
  /** A whole connection, however busy. */
  maxConnectionMs: 10 * 60_000,
  /** The same limit as an upload in the web interface (#5). */
  maxFileBytes: maxUploadBytes,
  /** Data received but not yet written; more ends the connection. */
  maxPendingWriteBytes: 8 * 1024 * 1024,
  /** Password attempts per connection. */
  maxLoginAttempts: 3,
  /** Attempts with other login methods (e.g. keys) per connection. */
  maxOtherLoginAttempts: 10,
  maxFilesPerConnection: 100,
  maxOpenDirectories: 4,
  /** Answers waiting for the client to take them; more ends the connection. */
  maxQueuedAnswers: 256,
} as const
export type ReceiverLimits = {
  -readonly [K in keyof typeof receiverLimits]: number
}

/**
 * Which way into ingestion each folder of the receiver leads: the only place
 * that decides it. "privat" stays private; "altbestand" (#15) marks old
 * letters, recorded with the scan like any other way in.
 */
export const scannerFolderIntakes: Record<ScannerFolder, Intake> = {
  post: 'scan',
  privat: 'privat',
  altbestand: 'altbestand',
}
const sources = scannerFolderIntakes

export type ReceiverOptions = {
  host: string
  port: number
  hostKeys: readonly HostKey[]
  store: ScannerStore
  activity: ScannerActivity
  /** Begins a file in the handover folder of the scan folder behind `folder`. */
  receive: (folder: ScannerFolder) => Promise<ReceivingFile>
  /**
   * Whether a new letter fits (#69): the scan folder behind `folder`, the
   * archive and the data folder keep their reserve. Rejects if the scan
   * folder cannot even be examined.
   */
  hasRoom: (folder: ScannerFolder) => Promise<boolean>
  /** The scan folder behind each offered folder; others are not offered. */
  scanDirectories: Partial<Record<ScannerFolder, string>>
  logger: FastifyBaseLogger
  /** Monotonic milliseconds for the login brake. */
  clock?: () => number
  limits?: Partial<ReceiverLimits>
  /** Checks a password against its hash (tests may slow it down). */
  verifyPassword?: (password: string, hash?: string) => Promise<boolean>
}

type Upload = {
  folder: ScannerFolder
  name: string
  receiving: ReceivingFile
  /** Bytes accepted so far: the offset the next write must have. */
  size: number
  pending: number
  queue: Promise<void>
  /** Set once the file cannot be taken anymore. */
  failed?: ScannerProblemKind | 'error'
  /** CLOSE is being handled; the connection ending must not abort it. */
  closing: boolean
}
type DirectoryListing = { entries: VirtualPath[]; sent: boolean }
type Handle =
  | { kind: 'file'; upload: Upload }
  | { kind: 'directory'; listing: DirectoryListing; path: VirtualPath }

type Offer = ScannerHandshake['offered']
const handshakeStages: Record<string, ScannerHandshake['failedStage']> = {
  'no matching key exchange algorithm': 'kex',
  'no matching host key format': 'host-key',
  'no matching C->S cipher': 'cipher',
  'no matching S->C cipher': 'cipher',
  'no matching C->S MAC': 'mac',
  'no matching S->C MAC': 'mac',
  'no matching C->S compression': 'compression',
  'no matching S->C compression': 'compression',
}
const offerLines: Record<string, keyof Offer> = {
  'KEX method': 'kex',
  'Host key format': 'hostKey',
  'C->S cipher': 'cipher',
  'C->S MAC': 'mac',
}
const offerLine =
  /^\[[\d.]+\] Handshake: \(remote\) (KEX method|Host key format|C->S cipher|C->S MAC): (.*)$/u

/** Algorithm names as the client sent them, cleaned up and bounded. */
function cleanList(text: string) {
  return text
    .split(',')
    .filter((name) => /^[\x21-\x7e]{1,64}$/u.test(name))
    .slice(0, 40)
}

/** The client's software name: printable ASCII only, bounded. */
function cleanClientName(raw: string | undefined) {
  if (!raw) return null
  const text = raw.replace(/[^\x20-\x7e]/gu, '?').slice(0, 120)
  return text || null
}

const otherMethods: Record<string, string> = {
  publickey: 'PUBLICKEY',
  'keyboard-interactive': 'KBD_INTERACTIVE',
  hostbased: 'HOSTBASED',
}

function findCode(error: unknown) {
  return error instanceof Error &&
    'code' in error &&
    typeof error.code === 'string'
    ? error.code
    : undefined
}

function directoryAttrs() {
  const now = Math.floor(Date.now() / 1000)
  return { mode: 0o040700, uid: 0, gid: 0, size: 0, atime: now, mtime: now }
}

function fileAttrs(size: number) {
  const now = Math.floor(Date.now() / 1000)
  return { mode: 0o100600, uid: 0, gid: 0, size, atime: now, mtime: now }
}

function entryName(path: VirtualPath) {
  return path.kind === 'folder' ? path.folder : virtualPathText(path)
}

/**
 * Whether a complete file is something PostFuchs can file: a PDF, or a single
 * photo it can read (#26), checked by its content, never by its name.
 */
async function checkContent(
  receiving: ReceivingFile,
  size: number,
): Promise<ScannerProblemKind | undefined> {
  if (size === 0) return 'scanner-file-unsupported'
  const { kind } = await detectOriginal(receiving.file, size)
  if (kind === 'pdf') return undefined
  if (kind !== 'jpeg' && kind !== 'png' && kind !== 'webp')
    return 'scanner-file-unsupported'
  const result = await checkPhoto(async (offset, length) => {
    const buffer = Buffer.alloc(Math.max(0, Math.min(length, size - offset)))
    const { bytesRead } = await receiving.file.read(
      buffer,
      0,
      buffer.length,
      offset,
    )
    return buffer.subarray(0, bytesRead)
  }, size)
  if ('problem' in result)
    return result.problem === 'too-large'
      ? 'scanner-file-too-large'
      : 'scanner-file-unsupported'
  return result.format === kind ? undefined : 'scanner-file-unsupported'
}

/**
 * The built-in SFTP receiver (#68). It runs in the PostFuchs process and
 * offers nothing but SFTP into a small simulated directory: "/" with the
 * folders "post" and "privat", and "altbestand" when that scan folder is set
 * up (#15). A scanner can put files there and nothing
 * else; every operation not explicitly allowed is refused. A finished file
 * goes into the handover folder of the matching scan folder and from there
 * the same way as a scan (archive, text recognition, analysis; never the
 * analysis for "privat").
 */
export function createReceiver(options: ReceiverOptions) {
  const limits: ReceiverLimits = { ...receiverLimits, ...options.limits }
  const { store, activity, logger } = options
  const clock = options.clock ?? (() => performance.now())
  // Only folders with a scan folder behind them exist for the scanner.
  const folders = scannerFolders.filter(
    (folder) => options.scanDirectories[folder] !== undefined,
  )
  const brake = new LoginBrake(clock)
  const verify = options.verifyPassword ?? verifyPassword
  const hostKeys = options.hostKeys.map(({ privateKey }) => privateKey)
  const connections = new Set<Socket>()
  const perAddress = new Map<string, number>()
  /** Ends every connection of an account (disabled, deleted, new password). */
  const byAccount = new Map<number, Set<() => void>>()
  /** Work that must finish before the receiver has stopped. */
  const cleanups = new Set<Promise<void>>()
  /** Runs work that `stop()` waits for; it never rejects (that would end the process). */
  function track(work: () => Promise<void>) {
    const running = work().catch((error: unknown) => {
      logger.error({ code: findCode(error) ?? 'SFTP_CLEANUP_FAILED' })
    })
    cleanups.add(running)
    void running.finally(() => cleanups.delete(running))
    return running
  }
  let server: NetServer | undefined
  let stopping = false

  function legacyAllowed() {
    try {
      return store.legacyAlgorithms()
    } catch {
      return false
    }
  }

  function onSocket(socket: Socket) {
    socket.on('error', () => undefined)
    const address = normalizeIP(socket.remoteAddress ?? 'unknown', 64)
    const fromAddress = perAddress.get(address) ?? 0
    if (
      stopping ||
      connections.size >= limits.maxConnections ||
      fromAddress >= limits.maxConnectionsPerAddress
    ) {
      socket.destroy()
      return
    }
    connections.add(socket)
    perAddress.set(address, fromAddress + 1)
    handleConnection(socket, address)
  }

  function handleConnection(socket: Socket, address: string) {
    const legacy = legacyAllowed()
    const state: {
      authenticated: boolean
      accountId?: number
      result?: ScannerAttemptResult
      refused: Map<string, ScannerRefusedOperation>
      closed: boolean
      handshakeRecorded: boolean
      offered: Offer
      client: string | null
      loginAttempts: number
      otherLoginAttempts: number
      files: number
      upload?: Upload
      /** Files finished in this connection, by folder and name. */
      finished: Map<string, number>
    } = {
      authenticated: false,
      refused: new Map(),
      closed: false,
      handshakeRecorded: false,
      offered: { kex: [], hostKey: [], cipher: [], mac: [] },
      client: null,
      loginAttempts: 0,
      otherLoginAttempts: 0,
      files: 0,
      finished: new Map(),
    }
    const end = () => socket.destroy()

    const loginTimer = setTimeout(() => {
      if (!state.authenticated) {
        state.result ??= 'timeout'
        end()
      }
    }, limits.loginTimeoutMs)
    const lifeTimer = setTimeout(() => {
      state.result = 'timeout'
      end()
    }, limits.maxConnectionMs)

    function recordHandshake(
      failedStage: ScannerHandshake['failedStage'],
      agreed: NegotiatedAlgorithms | undefined,
    ) {
      if (state.handshakeRecorded) return
      state.handshakeRecorded = true
      activity.recordHandshake({
        at: new Date().toISOString(),
        failedStage,
        client: state.client,
        offered: state.offered,
        agreed: agreed
          ? {
              kex: agreed.kex,
              hostKey: agreed.serverHostKey,
              cipher: agreed.cs.cipher,
              mac: agreed.cs.mac,
            }
          : null,
        legacy: agreed
          ? isLegacyMethod(agreed.kex, agreed.serverHostKey)
          : false,
      })
      if (failedStage) {
        activity.report('scanner-negotiation-failed')
        logger.info({ code: 'SFTP_NEGOTIATION_FAILED' })
      }
    }

    function refuse(
      operation: string,
      folder: ScannerRefusedOperation['folder'],
    ) {
      const key = `${operation}|${folder}`
      if (!state.refused.has(key) && state.refused.size < 20)
        state.refused.set(key, { operation, folder })
    }

    socket.once('close', () => {
      state.closed = true
      clearTimeout(loginTimer)
      clearTimeout(lifeTimer)
      connections.delete(socket)
      const left = (perAddress.get(address) ?? 1) - 1
      if (left > 0) perAddress.set(address, left)
      else perAddress.delete(address)
      if (state.accountId !== undefined)
        byAccount.get(state.accountId)?.delete(end)
      track(async () => {
        const upload = state.upload
        // A placeholder (OPEN still checking) has nothing to remove yet; the
        // OPEN handler removes what it began once it sees the closed state.
        // The placeholder of an OPEN still checking lacks `receiving`.
        if (upload && (upload as Partial<Upload>).receiving === undefined) {
          // OPEN was still checking; it removes what it began.
          state.result = 'aborted'
          activity.report('scanner-upload-aborted', {
            folder: sources[upload.folder],
            name: Buffer.from(upload.name),
          })
          logger.info({ code: 'SFTP_UPLOAD_ABORTED' })
        } else if (upload && !upload.closing) {
          state.upload = undefined
          await upload.queue
          await upload.receiving.abort().catch(() => undefined)
          // A file refused before was reported with its reason already.
          if (!upload.failed) {
            state.result = 'aborted'
            activity.report('scanner-upload-aborted', {
              folder: sources[upload.folder],
              name: Buffer.from(upload.name),
            })
            logger.info({ code: 'SFTP_UPLOAD_ABORTED' })
          }
        }
        if (state.accountId !== undefined) {
          try {
            store.recordAttempt(state.accountId, state.result ?? 'ok', [
              ...state.refused.values(),
            ])
          } catch {
            // The account may have been deleted meanwhile.
          }
        }
      })
    })

    let ssh: Server
    try {
      ssh = new Server(
        {
          hostKeys,
          algorithms: offeredAlgorithms(legacy),
          ident: 'PostFuchs',
          // Only the lines naming what the client offered are kept.
          debug: (message: string) => {
            const match = offerLine.exec(message)
            if (!match) return
            const field = offerLines[match[1] ?? '']
            if (field) state.offered[field] = cleanList(match[2] ?? '')
          },
        },
        (client, info) => {
          state.client = cleanClientName(info.header.identRaw)
          handleClient(client)
        },
      )
    } catch {
      end()
      return
    }

    function handleClient(client: Connection) {
      client.on('error', (error: Error & { level?: string }) => {
        const reason = /^Handshake failed: (.*)$/u.exec(error.message)?.[1]
        if (reason)
          recordHandshake(
            handshakeStages[reason] ??
              (reason.startsWith('signature generation failed')
                ? 'host-key'
                : 'other'),
            undefined,
          )
        end()
      })
      client.on('close', end)
      client.on('handshake', (negotiated) => {
        // The library always adds ssh-rsa for an RSA host key; without the
        // setting for older scanners such a connection ends right here,
        // before any login.
        if (
          !legacy &&
          isLegacyMethod(negotiated.kex, negotiated.serverHostKey)
        ) {
          recordHandshake('host-key', undefined)
          end()
          return
        }
        recordHandshake(null, negotiated)
      })
      client.on('authentication', (context) => {
        authenticate(context).catch(() => {
          if (!state.closed) context.reject(['password'])
        })
      })
      client.on('ready', () => {
        client.on('session', (accept, reject) => {
          if (state.closed) return reject()
          // One session per connection is enough for a file upload.
          if (state.upload !== undefined || sessionOpened) {
            refuse('SESSION', null)
            return reject()
          }
          sessionOpened = true
          const session = accept()
          session.on('sftp', (acceptSftp) => {
            const sftp = acceptSftp()
            sftp.on('error', end)
            // The client is done (e.g. "bye"): close our side too, or a client
            // that waits for it (like OpenSSH's sftp) hangs.
            sftp.on('end', () => sftp.end())
            // One session per connection: once it is closed, so is the
            // connection (else an open upload would wait for the time limit).
            sftp.on('close', end)
            serveSftp(sftp)
          })
          session.on('subsystem', (_accept, rejectSubsystem) => {
            refuse('SUBSYSTEM', null)
            rejectSubsystem()
          })
          session.on('exec', (_accept, rejectExec) => {
            refuse('EXEC', null)
            rejectExec()
          })
          session.on('shell', (_accept, rejectShell) => {
            refuse('SHELL', null)
            rejectShell()
          })
          session.on('pty', (_accept, rejectPty) => {
            refuse('PTY', null)
            rejectPty?.()
          })
          session.on('x11', (_accept, rejectX11) => {
            refuse('X11', null)
            rejectX11?.()
          })
          session.on('auth-agent', (_accept, rejectAgent) => {
            refuse('AGENT', null)
            rejectAgent?.()
          })
          session.on('env', (_accept, rejectEnv) => rejectEnv?.())
          session.on('error', end)
        })
        client.on('tcpip', (_accept, reject) => {
          refuse('TCPIP', null)
          reject()
        })
        client.on('openssh.streamlocal', (_accept, reject) => {
          refuse('STREAMLOCAL', null)
          reject()
        })
        client.on('request', (_accept, reject) => {
          refuse('FORWARD', null)
          reject?.()
        })
      })
    }
    let sessionOpened = false

    async function authenticate(context: AuthContext) {
      if (context.method !== 'password') {
        state.otherLoginAttempts += 1
        if (state.otherLoginAttempts > limits.maxOtherLoginAttempts)
          return end()
        // Shown at the account, so a scanner that tries another way of
        // signing in is recognisable during setup.
        const method = otherMethods[context.method]
        const name = scannerUsernameSchema.safeParse(context.username)
        if (method && name.success) {
          const account = store.findForLogin(name.data)
          if (account) {
            state.accountId ??= account.id
            state.result ??= 'aborted'
            refuse(method, null)
          }
        }
        return context.reject(['password'])
      }
      state.loginAttempts += 1
      if (state.loginAttempts > limits.maxLoginAttempts) return end()
      const username = context.username
      const password = context.password
      // A name no account can have is never looked up.
      const name = scannerUsernameSchema.safeParse(username)
      const plausible = name.success && name.data === username.toLowerCase()
      const giveBack = brake.attempt(plausible ? name.data : '', address)
      const account = plausible ? store.findForLogin(name.data) : undefined
      if (!giveBack) {
        state.result = 'blocked'
        state.accountId ??= account?.id
        activity.report('scanner-login-blocked')
        logger.info({ code: 'SFTP_LOGIN_BLOCKED' })
        return context.reject(['password'])
      }
      const valid =
        password.length <= 128 &&
        (await verify(password, account?.passwordHash))
      if (state.closed) return
      // Locked, deleted or given a new password while the password was being
      // checked: the account as it is now decides, not as it was read before.
      const now = plausible ? store.findForLogin(name.data) : undefined
      const unchanged =
        account !== undefined &&
        now?.id === account.id &&
        now.passwordHash === account.passwordHash
      if (!account || !valid || !unchanged) {
        state.result = 'wrong-password'
        state.accountId ??= account?.id
        activity.report('scanner-login-failed')
        logger.info({ code: 'SFTP_LOGIN_FAILED' })
        return context.reject(['password'])
      }
      giveBack()
      state.accountId = account.id
      if (now.disabled) {
        state.result = 'disabled'
        activity.report('scanner-account-disabled')
        logger.info({ code: 'SFTP_ACCOUNT_DISABLED' })
        return context.reject(['password'])
      }
      state.authenticated = true
      state.result = 'ok'
      clearTimeout(loginTimer)
      activity.loginSucceeded()
      const ends = byAccount.get(account.id) ?? new Set()
      byAccount.set(account.id, ends)
      ends.add(end)
      context.accept()
    }

    function serveSftp(sftp: SFTPWrapper) {
      // Answers the client does not take pile up in memory; a client that
      // stops taking them is cut off.
      const backlog = () =>
        (sftp as unknown as { _buffer?: unknown[] })._buffer?.length ?? 0
      for (const method of ['status', 'handle', 'name', 'attrs'] as const) {
        const send = sftp[method].bind(sftp) as (...args: never[]) => boolean
        ;(sftp as unknown as Record<string, unknown>)[method] = (
          ...args: never[]
        ) => {
          const sent = send(...args)
          if (backlog() > limits.maxQueuedAnswers) end()
          return sent
        }
      }
      const handles = new Map<string, Handle>()
      let nextHandle = 0
      let openDirectories = 0

      function addHandle(handle: Handle) {
        const id = Buffer.alloc(4)
        id.writeUInt32BE(nextHandle++ % 0x1_0000_0000)
        handles.set(id.toString('hex'), handle)
        return id
      }

      function denied(
        reqId: number,
        operation: string,
        folder: ScannerRefusedOperation['folder'],
      ) {
        refuse(operation, folder)
        sftp.status(reqId, STATUS_CODE.PERMISSION_DENIED, 'Nicht erlaubt.')
      }

      const fail = (reqId: number, message: string) => {
        if (!state.closed) sftp.status(reqId, STATUS_CODE.FAILURE, message)
      }

      /**
       * Like `guard`, for handlers that create or hand over files: the
       * receiver does not count as stopped while one of them still runs.
       */
      function guardTracked(reqId: number, handler: () => Promise<void>) {
        void track(() =>
          handler().catch(() => fail(reqId, 'Fehler beim Empfang.')),
        )
      }

      /** Runs a handler; whatever goes wrong becomes a failure status. */
      function guard(reqId: number, handler: () => void | Promise<void>) {
        try {
          const result = handler()
          if (result) result.catch(() => fail(reqId, 'Fehler beim Empfang.'))
        } catch {
          fail(reqId, 'Fehler beim Empfang.')
        }
      }

      function ownFile(path: VirtualPath) {
        if (path.kind !== 'file') return undefined
        const upload = state.upload
        if (
          upload &&
          upload.folder === path.folder &&
          upload.name === path.name
        )
          return upload.size
        return state.finished.get(`${path.folder}/${path.name}`)
      }

      function failUpload(upload: Upload, kind: ScannerProblemKind | 'error') {
        if (upload.failed) return
        upload.failed = kind
        // Other failures (a write error, writing out of order, too much
        // unwritten data, a failed check) count as an aborted upload.
        activity.report(kind === 'error' ? 'scanner-upload-aborted' : kind, {
          folder: sources[upload.folder],
          name: Buffer.from(upload.name),
        })
        if (kind === 'error') state.result = 'aborted'
        logger.info({ code: 'SFTP_FILE_REFUSED', reason: kind })
        // The partial file goes at once; CLOSE only reports the failure.
        upload.queue = upload.queue
          .then(() => upload.receiving.abort())
          .catch(() => undefined)
      }

      sftp.on('OPEN', (reqId, filename, flags) =>
        guardTracked(reqId, async () => {
          const path = resolveVirtualPath(filename, folders)
          if (flags & OPEN_MODE.READ)
            return denied(reqId, 'READ', folderOf(filename, folders))
          if (!path || path.kind !== 'file')
            return denied(reqId, 'OPEN', folderOf(filename, folders))
          if (!(flags & OPEN_MODE.WRITE) || !(flags & OPEN_MODE.CREAT))
            return denied(reqId, 'OPEN', path.folder)
          if (state.upload)
            return fail(reqId, 'Bitte eine Datei nach der anderen senden.')
          if (state.files >= limits.maxFilesPerConnection)
            return fail(reqId, 'Zu viele Dateien in einer Verbindung.')
          state.files += 1
          const placeholder = { folder: path.folder, name: path.name }
          // Reserved while the checks below run: one file at a time.
          state.upload = placeholder as Upload
          let receiving: ReceivingFile | undefined
          try {
            const room = await options
              .hasRoom(path.folder)
              .catch(() => undefined)
            if (room === undefined) {
              // The folder cannot even be examined: not a matter of space.
              activity.report('scanner-folder-blocked', {
                folder: sources[path.folder],
                name: Buffer.from(path.name),
              })
              logger.warn({ code: 'SFTP_FOLDER_BLOCKED' })
              return fail(reqId, 'Ablage nicht möglich.')
            }
            if (!room) {
              activity.report('scanner-disk-full', {
                folder: sources[path.folder],
                name: Buffer.from(path.name),
              })
              logger.warn({ code: 'SFTP_DISK_FULL' })
              return fail(reqId, 'Kein Platz auf dem Server.')
            }
            receiving = await options
              .receive(path.folder)
              .catch((error: unknown) => {
                if (!(error instanceof ReceiveError)) throw error
                activity.report('scanner-folder-blocked', {
                  folder: sources[path.folder],
                  name: Buffer.from(path.name),
                })
                logger.warn({ code: 'SFTP_FOLDER_BLOCKED' })
                return undefined
              })
            if (!receiving) return fail(reqId, 'Ablage nicht möglich.')
          } finally {
            if (state.upload === placeholder && !receiving)
              state.upload = undefined
          }
          if (state.closed) {
            state.upload = undefined
            await receiving.abort()
            return
          }
          const upload: Upload = {
            folder: path.folder,
            name: path.name,
            receiving,
            size: 0,
            pending: 0,
            queue: Promise.resolve(),
            closing: false,
          }
          state.upload = upload
          sftp.handle(reqId, addHandle({ kind: 'file', upload }))
        }),
      )

      sftp.on('WRITE', (reqId, handleId, offset, data) =>
        guard(reqId, () => {
          const handle = handles.get(handleId.toString('hex'))
          if (handle?.kind !== 'file') return denied(reqId, 'WRITE', null)
          const { upload } = handle
          if (upload.failed) return fail(reqId, 'Datei abgelehnt.')
          // Only one piece after the other; never gaps or rewriting.
          if (offset !== upload.size) {
            refuse('WRITE_OFFSET', upload.folder)
            failUpload(upload, 'error')
            return fail(reqId, 'Nur fortlaufendes Schreiben ist erlaubt.')
          }
          if (upload.size + data.length > limits.maxFileBytes) {
            failUpload(upload, 'scanner-file-too-large')
            return fail(reqId, 'Die Datei ist zu groß.')
          }
          if (upload.pending + data.length > limits.maxPendingWriteBytes) {
            failUpload(upload, 'error')
            end()
            return
          }
          upload.size += data.length
          upload.pending += data.length
          // The queue itself never rejects (an unhandled rejection would end
          // the process); a failed write marks the upload as failed instead.
          const step = upload.queue.then(async () => {
            try {
              if (upload.failed) throw new Error('refused')
              let written = 0
              while (written < data.length) {
                const { bytesWritten } = await upload.receiving.file.write(
                  data,
                  written,
                  data.length - written,
                  offset + written,
                )
                written += bytesWritten
              }
            } catch (error) {
              const code =
                error instanceof Error && 'code' in error ? error.code : ''
              failUpload(
                upload,
                upload.failed ??
                  (code === 'ENOSPC' ? 'scanner-disk-full' : 'error'),
              )
              throw error
            } finally {
              upload.pending -= data.length
            }
          })
          upload.queue = step.catch(() => undefined)
          step.then(
            () => {
              if (!state.closed) sftp.status(reqId, STATUS_CODE.OK)
            },
            () => fail(reqId, 'Fehler beim Schreiben.'),
          )
        }),
      )

      sftp.on('CLOSE', (reqId, handleId) =>
        guardTracked(reqId, async () => {
          const key = handleId.toString('hex')
          const handle = handles.get(key)
          if (!handle) return fail(reqId, 'Unbekannter Verweis.')
          handles.delete(key)
          if (handle.kind === 'directory') {
            openDirectories -= 1
            return sftp.status(reqId, STATUS_CODE.OK)
          }
          const { upload } = handle
          upload.closing = true
          // The next file waits until this one is checked and handed over.
          try {
            await closeUpload(reqId, upload)
          } finally {
            if (state.upload === upload) state.upload = undefined
          }
        }),
      )

      async function closeUpload(reqId: number, upload: Upload) {
        await upload.queue
        if (upload.failed) {
          await upload.queue
          return fail(reqId, 'Datei abgelehnt.')
        }
        const problem = await checkContent(upload.receiving, upload.size).catch(
          () => 'error' as const,
        )
        if (problem === 'error') {
          failUpload(upload, 'error')
          await upload.queue
          return fail(reqId, 'Fehler beim Empfang.')
        }
        if (problem) {
          failUpload(upload, problem)
          await upload.queue
          return fail(
            reqId,
            problem === 'scanner-file-too-large'
              ? 'Die Datei ist zu groß.'
              : 'Nur PDF und Fotos (JPEG, PNG, WebP) werden angenommen.',
          )
        }
        try {
          await upload.receiving.finish(Buffer.from(upload.name))
        } catch {
          activity.report('scanner-folder-blocked', {
            folder: sources[upload.folder],
            name: Buffer.from(upload.name),
          })
          logger.warn({ code: 'SFTP_FOLDER_BLOCKED' })
          return fail(reqId, 'Ablage nicht möglich.')
        }
        state.finished.set(`${upload.folder}/${upload.name}`, upload.size)
        logger.info({ code: 'SFTP_FILE_RECEIVED' })
        if (state.accountId !== undefined) {
          try {
            store.recordFile(
              state.accountId,
              displayFileName(Buffer.from(upload.name)),
              upload.folder,
            )
          } catch {
            // Only bookkeeping; the letter is handed over.
          }
        }
        if (!state.closed) sftp.status(reqId, STATUS_CODE.OK)
      }

      sftp.on('REALPATH', (reqId, raw) =>
        guard(reqId, () => {
          const path = resolveVirtualPath(raw, folders)
          if (!path) return denied(reqId, 'REALPATH', folderOf(raw, folders))
          const text = virtualPathText(path)
          sftp.name(reqId, [
            { filename: text, longname: text, attrs: {} as never },
          ])
        }),
      )

      const stat = (operation: string) => (reqId: number, raw: string) =>
        guard(reqId, () => {
          const path = resolveVirtualPath(raw, folders)
          if (!path) return denied(reqId, operation, folderOf(raw, folders))
          if (path.kind !== 'file') return sftp.attrs(reqId, directoryAttrs())
          const size = ownFile(path)
          // A name the scanner did not just send itself is never revealed.
          if (size === undefined)
            return sftp.status(reqId, STATUS_CODE.NO_SUCH_FILE)
          sftp.attrs(reqId, fileAttrs(size))
        })
      sftp.on('STAT', stat('STAT'))
      sftp.on('LSTAT', stat('LSTAT'))

      sftp.on('FSTAT', (reqId, handleId) =>
        guard(reqId, () => {
          const handle = handles.get(handleId.toString('hex'))
          if (!handle) return fail(reqId, 'Unbekannter Verweis.')
          sftp.attrs(
            reqId,
            handle.kind === 'file'
              ? fileAttrs(handle.upload.size)
              : directoryAttrs(),
          )
        }),
      )

      // Setting times or permissions changes nothing here, but some clients
      // insist on it for their own files and folders.
      sftp.on('SETSTAT', (reqId, raw) =>
        guard(reqId, () => {
          const path = resolveVirtualPath(raw, folders)
          if (!path || (path.kind === 'file' && ownFile(path) === undefined))
            return denied(reqId, 'SETSTAT', folderOf(raw, folders))
          sftp.status(reqId, STATUS_CODE.OK)
        }),
      )
      sftp.on('FSETSTAT', (reqId, handleId) =>
        guard(reqId, () => {
          if (!handles.has(handleId.toString('hex')))
            return fail(reqId, 'Unbekannter Verweis.')
          sftp.status(reqId, STATUS_CODE.OK)
        }),
      )

      // Listing shows the offered folders and nothing in them.
      sftp.on('OPENDIR', (reqId, raw) =>
        guard(reqId, () => {
          const path = resolveVirtualPath(raw, folders)
          if (!path || path.kind === 'file')
            return denied(reqId, 'OPENDIR', folderOf(raw, folders))
          if (openDirectories >= limits.maxOpenDirectories)
            return fail(reqId, 'Zu viele offene Ordner.')
          openDirectories += 1
          const entries: VirtualPath[] =
            path.kind === 'root'
              ? folders.map((folder) => ({ kind: 'folder', folder }))
              : []
          sftp.handle(
            reqId,
            addHandle({
              kind: 'directory',
              path,
              listing: { entries, sent: false },
            }),
          )
        }),
      )
      sftp.on('READDIR', (reqId, handleId) =>
        guard(reqId, () => {
          const handle = handles.get(handleId.toString('hex'))
          if (handle?.kind !== 'directory')
            return fail(reqId, 'Unbekannter Verweis.')
          const { listing } = handle
          if (listing.sent || listing.entries.length === 0)
            return sftp.status(reqId, STATUS_CODE.EOF)
          listing.sent = true
          sftp.name(
            reqId,
            listing.entries.map((entry) => ({
              filename: entryName(entry),
              longname: `drwx------    1 0        0               0 Jan  1  1970 ${entryName(entry)}`,
              attrs: directoryAttrs() as never,
            })),
          )
        }),
      )

      // Renaming its own file it has just sent, within the same folder, is
      // accepted without effect (some devices upload under a temporary name
      // first); the letter is already handed over under the first name.
      sftp.on('RENAME', (reqId, from, to) =>
        guard(reqId, () => {
          const source = resolveVirtualPath(from, folders)
          const target = resolveVirtualPath(to, folders)
          if (
            source?.kind !== 'file' ||
            target?.kind !== 'file' ||
            source.folder !== target.folder ||
            !state.finished.has(`${source.folder}/${source.name}`) ||
            !isAcceptableFileName(target.name)
          )
            return denied(reqId, 'RENAME', folderOf(from, folders))
          // The name moves; the number of names never grows.
          const size =
            state.finished.get(`${source.folder}/${source.name}`) ?? 0
          state.finished.delete(`${source.folder}/${source.name}`)
          state.finished.set(`${target.folder}/${target.name}`, size)
          sftp.status(reqId, STATUS_CODE.OK)
        }),
      )

      // Everything else is refused: reading, deleting, folders, links.
      sftp.on('READ', (reqId) => denied(reqId, 'READ', null))
      for (const operation of [
        'REMOVE',
        'MKDIR',
        'RMDIR',
        'READLINK',
      ] as const) {
        sftp.on(operation, (reqId: number, raw: string) =>
          denied(reqId, operation, folderOf(raw, folders)),
        )
      }
      sftp.on('SYMLINK', (reqId, linkPath) =>
        denied(reqId, 'SYMLINK', folderOf(linkPath, folders)),
      )
      sftp.on('EXTENDED', (reqId) => denied(reqId, 'EXTENDED', null))
    }

    ssh.injectSocket(socket)
  }

  return {
    /** Starts listening; resolves with the port actually used. */
    listen() {
      return new Promise<number>((resolve, reject) => {
        const net = createServer({ noDelay: true }, onSocket)
        server = net
        net.once('error', reject)
        net.listen({ host: options.host, port: options.port }, () => {
          net.off('error', reject)
          net.on('error', (error: Error & { code?: string }) =>
            logger.error({ code: error.code }),
          )
          const address = net.address()
          resolve(typeof address === 'object' && address ? address.port : 0)
        })
      })
    },
    running() {
      return server?.listening ?? false
    },
    /** Ends all connections of an account at once. */
    disconnectAccount(id: number) {
      for (const end of byAccount.get(id) ?? []) end()
      byAccount.delete(id)
    },
    async stop() {
      stopping = true
      const closed = new Promise<void>((resolve) => {
        if (!server?.listening) return resolve()
        server.close(() => resolve())
      })
      // Each socket's own close handler starts its cleanup; wait for them.
      const sockets = [...connections].map(
        (socket) =>
          new Promise<void>((resolve) => {
            if (socket.destroyed && !connections.has(socket)) return resolve()
            socket.once('close', () => resolve())
            socket.destroy()
          }),
      )
      await Promise.all([closed, ...sockets])
      while (cleanups.size > 0) await Promise.all(cleanups)
    },
  }
}

export type Receiver = ReturnType<typeof createReceiver>
