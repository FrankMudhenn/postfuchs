import { createHash } from 'node:crypto'
import {
  closeSync,
  existsSync,
  fsyncSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  rmdirSync,
  unlinkSync,
  writeSync,
  type Stats,
} from 'node:fs'
import type { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import ssh2, { type Connection, type SFTPWrapper } from 'ssh2'
import { onTestFinished } from 'vitest'

const { Server, utils } = ssh2
const { OPEN_MODE, STATUS_CODE } = utils.sftp

/** A new Ed25519 key that ssh2 can read back (it sometimes cannot). */
export function newSftpTestKey() {
  for (let attempt = 0; attempt < 10; attempt++) {
    const key = utils.generateKeyPairSync('ed25519').private
    const parsed = utils.parseKey(key)
    if (!(parsed instanceof Error) && !Array.isArray(parsed)) return key
  }
  throw new Error('no usable test key')
}

/**
 * The fingerprint as OpenSSH shows it, computed here in the test from the
 * public key (RFC 4253 blob, SHA-256, base64 without padding).
 */
export function fingerprintOf(privateKey: string) {
  const parsed = utils.parseKey(privateKey)
  if (parsed instanceof Error || Array.isArray(parsed)) throw new Error('key')
  const digest = createHash('sha256').update(parsed.getPublicSSH()).digest()
  return `SHA256:${digest.toString('base64').replace(/=+$/u, '')}`
}

function attrsOf(stats: Stats) {
  return {
    mode: stats.mode,
    uid: 0,
    gid: 0,
    size: stats.size,
    atime: Math.floor(stats.atimeMs / 1000),
    mtime: Math.floor(stats.mtimeMs / 1000),
  }
}

export type FakeNasOptions = {
  username?: string
  password?: string
  hostKey?: string
  port?: number
  /** Folder the NAS serves; a new temporary one if missing. */
  root?: string
  posixRename?: boolean
  fsync?: boolean
}

function sftpString(text: string) {
  const bytes = Buffer.from(text)
  const result = Buffer.alloc(4 + bytes.length)
  result.writeUInt32BE(bytes.length)
  bytes.copy(result, 4)
  return result
}

function advertiseExtensions(
  sftp: SFTPWrapper,
  posixRename: boolean,
  fsync: boolean,
) {
  // ssh2's server has no public API to announce extensions in VERSION.
  const { outgoing, _protocol: protocol } = sftp as unknown as {
    outgoing: { id: number }
    _protocol: { channelData(id: number, data: Buffer): void }
  }
  const send = protocol.channelData
  protocol.channelData = (id, data) => {
    if (id === outgoing.id && data.length === 9 && data[4] === 2) {
      protocol.channelData = send
      const extensions = []
      if (fsync) extensions.push('fsync@openssh.com', '1')
      if (posixRename) extensions.push('posix-rename@openssh.com', '1')
      data = Buffer.concat([data, ...extensions.map(sftpString)])
      data.writeUInt32BE(data.length - 4)
    }
    send.call(protocol, id, data)
  }
}

/**
 * A stand-in for the NAS: an SFTP server of the ssh2 library on 127.0.0.1,
 * serving a temporary folder (#69). Never the real NAS.
 */
export async function fakeNas(options: FakeNasOptions = {}) {
  const username = options.username ?? 'sicherung'
  const password = options.password ?? 'Erfundenes-NAS-Passwort-7'
  const hostKey = options.hostKey ?? newSftpTestKey()
  const { posixRename = false, fsync = false } = options
  const root = options.root ?? mkdtempSync(join(tmpdir(), 'postfuchs-nas-'))
  if (!options.root)
    onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const state = {
    logins: 0,
    writes: 0,
    /** Fail every WRITE once this many have succeeded (a broken line). */
    failWritesAfter: Number.POSITIVE_INFINITY,
    /** Report an error when a file is closed (e.g. a full disk on flush). */
    failClose: false,
    /** Never answer a WRITE (a file system that hangs). */
    stallWrites: false,
    /** Refuse to flush a particular file while still advertising fsync. */
    failFsync: undefined as ((path: string) => boolean) | undefined,
    /** Drop the TCP connection before answering an OPEN for this path. */
    dropConnectionOnOpen: undefined as ((path: string) => boolean) | undefined,
    reportedSizes: new Map<string, number>(),
    removedFiles: [] as string[],
    atomicReplacements: 0,
  }
  const clients = new Set<Connection>()

  function local(path: string) {
    const normalized = posix.normalize(`/${path}`)
    return join(root, normalized)
  }

  const server = new Server({ hostKeys: [hostKey] }, (client) => {
    // A NAS answers every request at once. Without this, Nagle's algorithm
    // and delayed acknowledgements hold each small answer back by about
    // 40 ms on some systems (#190).
    ;(client as unknown as { setNoDelay(on: boolean): void }).setNoDelay(true)
    clients.add(client)
    client.on('close', () => clients.delete(client))
    client.on('error', () => undefined)
    client.on('authentication', (context) => {
      if (
        context.method === 'password' &&
        context.username === username &&
        context.password === password
      ) {
        state.logins += 1
        return context.accept()
      }
      context.reject(['password'])
    })
    client.on('ready', () => {
      client.on('session', (accept) => {
        const session = accept()
        session.on('sftp', (acceptSftp) => {
          const sftp = acceptSftp()
          if (posixRename || fsync)
            advertiseExtensions(sftp, posixRename, fsync)
          const handles = new Map<
            number,
            { fd?: number; entries?: string[]; path: string }
          >()
          let nextHandle = 1
          const handleOf = (raw: Buffer) => handles.get(raw.readUInt32BE(0))
          const newHandle = (value: {
            fd?: number
            entries?: string[]
            path: string
          }) => {
            const id = nextHandle++
            handles.set(id, value)
            const buffer = Buffer.alloc(4)
            buffer.writeUInt32BE(id)
            return buffer
          }
          const fail = (reqId: number, error: unknown) => {
            const code =
              error instanceof Error && 'code' in error ? error.code : undefined
            sftp.status(
              reqId,
              code === 'ENOENT'
                ? STATUS_CODE.NO_SUCH_FILE
                : code === 'EACCES'
                  ? STATUS_CODE.PERMISSION_DENIED
                  : STATUS_CODE.FAILURE,
            )
          }
          const run = (reqId: number, work: () => void) => {
            try {
              work()
            } catch (error) {
              fail(reqId, error)
            }
          }
          const attrsFor = (path: string) => {
            const attrs = attrsOf(lstatSync(local(path)))
            return {
              ...attrs,
              size: state.reportedSizes.get(path) ?? attrs.size,
            }
          }
          sftp.on('OPEN', (reqId, filename, flags) =>
            run(reqId, () => {
              if (state.dropConnectionOnOpen?.(filename)) {
                const { _sock } = client as unknown as { _sock: Socket }
                _sock.destroy()
                return
              }
              const mode = utils.sftp.flagsToString(flags)
              if (mode === null) throw new Error('flags')
              if (flags & OPEN_MODE.EXCL && existsSync(local(filename)))
                throw new Error('exists')
              const fd = openSync(local(filename), mode, 0o600)
              sftp.handle(reqId, newHandle({ fd, path: filename }))
            }),
          )
          sftp.on('WRITE', (reqId, raw, offset, data) =>
            run(reqId, () => {
              if (state.stallWrites) return
              if (state.writes >= state.failWritesAfter)
                throw new Error('broken')
              state.writes += 1
              writeSync(handleOf(raw)!.fd!, data, 0, data.length, offset)
              sftp.status(reqId, STATUS_CODE.OK)
            }),
          )
          sftp.on('READ', (reqId, raw, offset, length) =>
            run(reqId, () => {
              const buffer = Buffer.alloc(length)
              const read = readSync(
                handleOf(raw)!.fd!,
                buffer,
                0,
                length,
                offset,
              )
              if (read === 0) return sftp.status(reqId, STATUS_CODE.EOF)
              sftp.data(reqId, buffer.subarray(0, read))
            }),
          )
          sftp.on('CLOSE', (reqId, raw) =>
            run(reqId, () => {
              const handle = handleOf(raw)
              if (handle?.fd !== undefined) closeSync(handle.fd)
              handles.delete(raw.readUInt32BE(0))
              if (state.failClose && handle?.fd !== undefined)
                return sftp.status(reqId, STATUS_CODE.FAILURE)
              sftp.status(reqId, STATUS_CODE.OK)
            }),
          )
          const stat = (reqId: number, path: string) =>
            run(reqId, () => sftp.attrs(reqId, attrsFor(path)))
          sftp.on('LSTAT', stat)
          sftp.on('STAT', stat)
          sftp.on('FSTAT', (reqId, raw) =>
            run(reqId, () =>
              sftp.attrs(reqId, attrsOf(fstatSync(handleOf(raw)!.fd!))),
            ),
          )
          sftp.on('MKDIR', (reqId, path) =>
            run(reqId, () => {
              mkdirSync(local(path), { mode: 0o700 })
              sftp.status(reqId, STATUS_CODE.OK)
            }),
          )
          sftp.on('RMDIR', (reqId, path) =>
            run(reqId, () => {
              rmdirSync(local(path))
              sftp.status(reqId, STATUS_CODE.OK)
            }),
          )
          sftp.on('REMOVE', (reqId, path) =>
            run(reqId, () => {
              unlinkSync(local(path))
              state.removedFiles.push(path)
              sftp.status(reqId, STATUS_CODE.OK)
            }),
          )
          sftp.on('RENAME', (reqId, from, to) =>
            run(reqId, () => {
              // SFTP version 3: the new name must not exist.
              if (existsSync(local(to))) throw new Error('exists')
              renameSync(local(from), local(to))
              sftp.status(reqId, STATUS_CODE.OK)
            }),
          )
          sftp.on('OPENDIR', (reqId, path) =>
            run(reqId, () => {
              const entries = readdirSync(local(path))
              sftp.handle(reqId, newHandle({ entries, path }))
            }),
          )
          sftp.on('READDIR', (reqId, raw) =>
            run(reqId, () => {
              const handle = handleOf(raw)!
              if (!handle.entries || handle.entries.length === 0)
                return sftp.status(reqId, STATUS_CODE.EOF)
              const names = handle.entries.splice(0, handle.entries.length)
              sftp.name(
                reqId,
                names.map((name) => ({
                  filename: name,
                  longname: name,
                  attrs: attrsFor(posix.join(handle.path, name)),
                })),
              )
            }),
          )
          sftp.on('REALPATH', (reqId, path) =>
            sftp.name(reqId, [
              {
                filename: posix.normalize(`/${path}`),
                longname: '',
                attrs: {} as never,
              },
            ]),
          )
          sftp.on('EXTENDED', (reqId, name, data) =>
            run(reqId, () => {
              if (name === 'fsync@openssh.com' && fsync) {
                const handle = handleOf(data.subarray(4))!
                if (state.failFsync?.(handle.path))
                  return sftp.status(reqId, STATUS_CODE.FAILURE)
                fsyncSync(handle.fd!)
              } else if (name === 'posix-rename@openssh.com' && posixRename) {
                const toOffset = 4 + data.readUInt32BE()
                const from = data.toString('utf8', 4, toOffset)
                const to = data.toString('utf8', toOffset + 4)
                renameSync(local(from), local(to))
                state.atomicReplacements += 1
              } else {
                return sftp.status(reqId, STATUS_CODE.OP_UNSUPPORTED)
              }
              sftp.status(reqId, STATUS_CODE.OK)
            }),
          )
        })
      })
    })
  })
  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject)
    server.listen(options.port ?? 0, '127.0.0.1', () => {
      const address = server.address()
      resolve(typeof address === 'object' && address ? address.port : 0)
    })
  })
  let closed = false
  async function close() {
    if (closed) return
    closed = true
    for (const client of clients) client.end()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  onTestFinished(close)
  return {
    port,
    root,
    username,
    password,
    hostKey,
    fingerprint: fingerprintOf(hostKey),
    state,
    /** The served folder with a path below it. */
    local,
    close,
  }
}
