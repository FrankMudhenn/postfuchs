import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  rename,
  rm,
  rmdir,
  unlink,
  writeFile,
} from 'node:fs/promises'
import {
  createServer,
  type AddressInfo,
  type Server,
  type Socket,
} from 'node:net'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { finished } from 'node:stream/promises'
import { StringDecoder } from 'node:string_decoder'
import { createSecureContext, TLSSocket } from 'node:tls'
import { onTestFinished } from 'vitest'

export const ftpUser = 'postfuchs'
export const ftpPassword = 'FTP-Test-1'

export function ftpTlsFixture(name: string) {
  return readFile(
    new URL(`./fixtures/backup-tls/${name}`, import.meta.url),
    'utf8',
  )
}

type Certificate = 'selbst' | 'anderes' | 'gueltig'
type Options = {
  certificate?: Certificate
  dataCertificate?: 'anderes'
  requireTls?: boolean
  refuseAuthTls?: boolean
  refuseProt?: boolean
  disableEpsv?: boolean
  pasvAddress?: string
  beforeUpload?: () => Promise<void>
  /** Folder the session starts in after login, as on servers without chroot. */
  loginFolder?: string
  /** Reply code for a full disk; servers use 452 or 552. */
  fullReply?: 452 | 552
}

type DataConnection = { bytes: number; reused: boolean }
type AcceptedData = { raw: Socket; observation: DataConnection }

async function certificateOptions(name: Certificate) {
  const [cert, key] = await Promise.all([
    ftpTlsFixture(`${name}.pem`),
    ftpTlsFixture(`${name}-key.pem`),
  ])
  return { cert, key }
}

async function facts(path: string, machineReadable: boolean) {
  const names = await readdir(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return []
    throw error
  })
  const lines = await Promise.all(
    names.sort().map(async (name) => {
      const file = join(path, name)
      const info = await lstat(file)
      if (machineReadable) {
        const type = info.isDirectory()
          ? 'dir'
          : info.isFile()
            ? 'file'
            : info.isSymbolicLink()
              ? 'OS.unix=symlink'
              : 'unknown'
        return `type=${type};size=${info.size}; ${name}\r\n`
      }
      const type = info.isDirectory() ? 'd' : info.isSymbolicLink() ? 'l' : '-'
      const suffix = info.isSymbolicLink() ? ` -> ${await readlink(file)}` : ''
      return `${type}rw-r--r-- 1 ftp ftp ${info.size} Jan 01 2026 ${name}${suffix}\r\n`
    }),
  )
  return Buffer.from(lines.join(''))
}

export async function startFtpServer(options: Options = {}) {
  let tls =
    options.certificate && (await certificateOptions(options.certificate))
  const dataTls =
    options.dataCertificate &&
    (await certificateOptions(options.dataCertificate))
  const directory = await mkdtemp(join(tmpdir(), 'postfuchs-ftp-'))
  const commands: string[] = []
  const dataConnections: DataConnection[] = []
  const sockets = new Map<Socket, Promise<void>>()
  const servers = new Map<Server, Promise<void>>()
  const work = new Set<Promise<void>>()
  let closing = false
  let connections = 0

  function track(socket: Socket) {
    const closed = new Promise<void>((resolve) => {
      socket.once('close', () => {
        sockets.delete(socket)
        resolve()
      })
    })
    sockets.set(socket, closed)
    socket.on('error', () => undefined)
    if (closing) socket.destroy()
  }

  async function listen(server: Server) {
    let closed: Promise<void> | undefined
    try {
      const port = await new Promise<number>((resolve, reject) => {
        server.once('error', reject)
        server.listen(0, '127.0.0.1', () => {
          server.off('error', reject)
          resolve((server.address() as AddressInfo).port)
        })
      })
      closed = new Promise<void>((resolve) => {
        server.once('close', () => {
          servers.delete(server)
          resolve()
        })
      })
      servers.set(server, closed)
      return port
    } finally {
      if (closed && closing) server.close()
    }
  }

  async function passiveListener() {
    let accept: (data?: AcceptedData) => void = () => undefined
    const connection = new Promise<AcceptedData | undefined>((resolve) => {
      accept = resolve
    })
    let accepted: Socket | undefined
    const server = createServer((raw) => {
      track(raw)
      if (accepted || closing) {
        raw.destroy()
        return
      }
      accepted = raw
      const observation = { bytes: 0, reused: false }
      dataConnections.push(observation)
      accept({ raw, observation })
    })
    server.once('close', () => accept())
    const port = await listen(server)
    return {
      port,
      connection,
      close() {
        accept()
        accepted?.destroy()
        if (server.listening) server.close()
      },
    }
  }

  const control = createServer((raw) => {
    connections++
    track(raw)
    let socket: Socket = raw
    // Sharing this context shares the ticket keys within this control session.
    const context = tls && createSecureContext(tls)
    const otherContext = dataTls && createSecureContext(dataTls)
    let secure = false
    let protectedData = false
    let loggedIn = false
    let username = ''
    let cwd = options.loginFolder ?? '/'
    let renameFrom: string | undefined
    let passive: Awaited<ReturnType<typeof passiveListener>> | undefined
    let queue = Promise.resolve()
    let pending = ''
    let decoder = new StringDecoder('utf8')

    const reply = (line: string) => socket.write(`${line}\r\n`)
    const localPath = (path: string) =>
      join(directory, posix.resolve(cwd, path))

    async function transfer(command: string, path: string) {
      const listener = passive
      passive = undefined
      if (!listener) {
        reply('425 Use passive mode first')
        return
      }
      reply('150 Opening data connection')
      try {
        const data = await listener.connection
        if (!data || data.raw.destroyed) {
          reply('425 Data connection unavailable')
          return
        }
        let channel = data.raw
        if (protectedData && context) {
          const tlsChannel = new TLSSocket(channel, {
            isServer: true,
            secureContext: otherContext || context,
          })
          track(tlsChannel)
          channel = tlsChannel
          const handshake = await new Promise<boolean>((resolve) => {
            tlsChannel.once('secure', () => resolve(true))
            tlsChannel.once('close', () => resolve(false))
          })
          data.observation.reused = handshake && tlsChannel.isSessionReused()
          if (!data.observation.reused) {
            // Count any upload bytes received before rejecting the transfer.
            if (handshake && command === 'STOR') {
              try {
                for await (const chunk of tlsChannel) {
                  data.observation.bytes += (chunk as Buffer).length
                  break
                }
              } catch {
                // The client may close the socket as soon as it sees the certificate.
              }
            }
            reply('522 TLS session reuse required')
            return
          }
        }
        if (command === 'STOR') {
          const chunks: Buffer[] = []
          for await (const chunk of channel) {
            const bytes = chunk as Buffer
            data.observation.bytes += bytes.length
            chunks.push(bytes)
          }
          await writeFile(path, Buffer.concat(chunks))
        } else {
          const contents =
            command === 'RETR'
              ? await readFile(path)
              : await facts(path, command === 'MLSD')
          channel.on('data', (chunk: Buffer) => {
            data.observation.bytes += chunk.length
          })
          channel.end(contents)
          await finished(channel)
        }
        reply('226 Transfer complete')
      } finally {
        listener.close()
      }
    }

    async function execute(line: string) {
      const space = line.indexOf(' ')
      const command = (space === -1 ? line : line.slice(0, space)).toUpperCase()
      const argument = space === -1 ? '' : line.slice(space + 1)
      commands.push(command)
      if (command === 'AUTH') {
        if (!context || secure || options.refuseAuthTls || argument !== 'TLS') {
          reply('502 AUTH TLS unavailable')
          return
        }
        socket.off('data', receive)
        reply('234 Proceed with TLS')
        const upgraded = new TLSSocket(raw, {
          isServer: true,
          secureContext: context,
        })
        track(upgraded)
        secure = true
        socket = upgraded
        pending = ''
        decoder = new StringDecoder('utf8')
        upgraded.on('data', receive)
        upgraded.once('close', () => passive?.close())
        return
      }
      if (command === 'QUIT') {
        socket.end('221 Goodbye\r\n')
        return
      }
      if (command === 'USER') {
        username = argument
        loggedIn = false
        reply(
          options.requireTls && !secure
            ? '530 TLS required'
            : '331 Password required',
        )
        return
      }
      if (command === 'PASS') {
        loggedIn =
          (!options.requireTls || secure) &&
          username === ftpUser &&
          argument === ftpPassword
        reply(
          loggedIn
            ? '230 Logged in'
            : `530 Login incorrect for ${username}: ${argument}`,
        )
        return
      }
      if (!loggedIn) {
        reply('530 Login required')
        return
      }

      const name =
        command === 'LIST' ? argument.replace(/^-a(?: |$)/u, '') : argument
      const path = localPath(name)
      switch (command) {
        case 'PBSZ':
          reply(
            secure && argument === '0'
              ? '200 Buffer size set'
              : '503 TLS required',
          )
          break
        case 'PROT':
          protectedData = secure && argument === 'P' && !options.refuseProt
          reply(
            protectedData ? '200 Protection set' : '536 Protection unavailable',
          )
          break
        case 'TYPE':
        case 'STRU':
        case 'OPTS':
          reply('200 Setting accepted')
          break
        case 'FEAT':
          reply('211-Features\r\n MLST type*;size*;\r\n EPSV\r\n211 End')
          break
        case 'SYST':
          reply('215 UNIX Type: L8')
          break
        case 'PWD':
          reply(`257 "${cwd}"`)
          break
        case 'CWD':
          if (!(await lstat(path)).isDirectory()) {
            reply('550 Directory unavailable')
            break
          }
          cwd = posix.resolve(cwd, argument)
          reply('250 Directory changed')
          break
        case 'EPSV':
        case 'PASV': {
          if (command === 'EPSV' && options.disableEpsv) {
            reply('502 EPSV unavailable')
            break
          }
          passive?.close()
          passive = await passiveListener()
          const { port } = passive
          if (command === 'EPSV')
            reply(`229 Extended passive mode (|||${port}|)`)
          else {
            const host = (options.pasvAddress ?? '127.0.0.1').replaceAll(
              '.',
              ',',
            )
            reply(`227 Passive mode (${host},${port >> 8},${port & 255})`)
          }
          break
        }
        case 'MLSD':
        case 'LIST':
        case 'STOR':
        case 'RETR':
          if (command === 'STOR') await options.beforeUpload?.()
          if (socket.destroyed) break
          await transfer(command, path)
          break
        case 'SIZE':
          reply(`213 ${(await lstat(path)).size}`)
          break
        case 'MKD':
          await mkdir(path)
          reply('257 Directory created')
          break
        case 'RMD':
          await rmdir(path)
          reply('250 Directory removed')
          break
        case 'DELE':
          await unlink(path)
          reply('250 File removed')
          break
        case 'RNFR':
          await lstat(path)
          renameFrom = path
          reply('350 Send destination')
          break
        case 'RNTO': {
          const from = renameFrom
          renameFrom = undefined
          if (!from) {
            reply('503 RNFR required')
            break
          }
          await rename(from, path)
          reply('250 Renamed')
          break
        }
        default:
          reply('502 Command unavailable')
      }
    }

    function receive(chunk: Buffer) {
      pending += decoder.write(chunk)
      const lines = pending.split('\r\n')
      pending = lines.pop()!
      for (const line of lines) {
        const task = queue.then(async () => {
          if (closing || socket.destroyed) return
          try {
            await execute(line)
          } catch (error) {
            if (socket.destroyed) return
            const code = (error as NodeJS.ErrnoException).code
            reply(
              code === 'ENOSPC'
                ? `${options.fullReply ?? 552} Storage full`
                : '550 Path unavailable',
            )
          }
        })
        queue = task
        work.add(task)
        void task.then(() => work.delete(task))
      }
    }

    raw.on('data', receive)
    raw.once('close', () => passive?.close())
    reply('220 FTP ready')
  })

  async function close() {
    closing = true
    const shutdown = [...servers].map(([server, closed]) => {
      if (server.listening) server.close()
      return closed
    })
    for (const socket of sockets.keys()) socket.destroy()
    await Promise.all([...sockets.values(), ...shutdown, ...work])
    await Promise.all([...sockets.values(), ...servers.values()])
    await rm(directory, { recursive: true, force: true, maxRetries: 3 })
  }

  try {
    const port = await listen(control)
    onTestFinished(close)
    return {
      port,
      directory,
      commands,
      dataConnections,
      get connections() {
        return connections
      },
      async setCertificate(name: Certificate) {
        tls = await certificateOptions(name)
      },
    }
  } catch (error) {
    await close()
    throw error
  }
}
