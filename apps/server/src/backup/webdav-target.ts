import { addAbortListener } from 'node:events'
import {
  Agent as HttpAgent,
  request as httpRequest,
  type OutgoingHttpHeaders,
  type RequestOptions,
} from 'node:http'
import { Agent as HttpsAgent, request as httpsRequest } from 'node:https'
import { connect, isIP } from 'node:net'
import { Transform, type Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { BackupErrorKind } from '@postfuchs/shared'
import {
  child,
  DAV,
  parseMultistatus,
  prop,
  type DavResponse,
} from '../caldav/xml.js'
import type { Secret } from '../config.js'
import { errorCode } from '../ingestion/errors.js'
import {
  certificateProbeSignal,
  probeCertificate,
  type CertificateProbeOptions,
} from './certificate-probe.js'
import { homeAddress } from './home-network.js'
import { remoteSession, type RemoteSession } from './remote-session.js'
import { BackupError, checkAborted, type TargetEntry } from './target.js'
import { connectChecked, type CertificateTrust } from './tls-trust.js'

export type WebDavTargetOptions = {
  host: string
  port: number
  encryption: 'tls' | 'none'
  path: string
  username: string
  password: Secret
  /** Only for 'tls'. */
  trust?: Omit<CertificateTrust, 'host'>
  operationMs?: number
}

const properties =
  '<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/></d:prop></d:propfind>'
const maxResponseBytes = 16 * 1024 * 1024
const maxSockets = 2
const networkErrors = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTDOWN',
  'EHOSTUNREACH',
  'ENETDOWN',
  'ENETUNREACH',
  'EPIPE',
  'ETIMEDOUT',
])
const statusErrors: Record<number, BackupErrorKind> = {
  401: 'login-failed',
  403: 'target-not-writable',
  507: 'target-full',
}

function safeError(error: unknown) {
  if (error instanceof BackupError) return new BackupError(error.kind)
  return new BackupError(
    networkErrors.has(errorCode(error)) ? 'unreachable' : 'failed',
  )
}

export async function fetchWebdavCertificate(options: CertificateProbeOptions) {
  try {
    const address = await homeAddress(options.host)
    return await probeCertificate(
      options,
      address,
      certificateProbeSignal(options),
    )
  } catch (error) {
    throw safeError(error)
  }
}

/** A redirect; only its target is kept, to tell an added slash apart. */
class Redirected extends BackupError {
  constructor(readonly location: string | undefined) {
    super('redirected')
  }
}

function badResponse() {
  return new BackupError('failed')
}

function authority(host: string, port: number, tls: boolean) {
  const family = isIP(host)
  if (!family && !/^[A-Za-z0-9._-]+$/u.test(host))
    throw new BackupError('failed')
  const server = family === 6 ? `[${host}]` : host
  return port === (tls ? 443 : 80) ? server : `${server}:${port}`
}

function encodePath(path: string) {
  return path
    .split('/')
    .map((part) => {
      if (!part || part === '.' || part === '..' || /[\\\0]/u.test(part))
        throw new BackupError('failed')
      return encodeURIComponent(part)
    })
    .join('/')
}

function decodePath(path: string) {
  if (path === '/') return path
  const parts = path.slice(1).replace(/\/$/u, '').split('/')
  const decoded = parts.map((part) => {
    const name = decodeURIComponent(part)
    if (!name || name === '.' || name === '..' || /[/\\\0]/u.test(name))
      throw badResponse()
    return name
  })
  return '/' + decoded.join('/')
}

function hrefPath(href: string, origin: string) {
  try {
    const absolute = /^(https?:\/\/[^/?#@\\\s]+)(?=\/|\?|#|$)/iu.exec(href)
    if (absolute && new URL(absolute[0]).origin !== origin) throw badResponse()
    // Keep the raw path until it has been checked for dot segments.
    const path = href.slice(absolute?.[0].length ?? 0).split(/[?#]/u, 1)[0]!
    if (!path && absolute) return '/'
    if (!path.startsWith('/')) throw badResponse()
    return decodePath(path)
  } catch {
    throw badResponse()
  }
}

function targetEntry(response: DavResponse, name: string): TargetEntry {
  const folder = child(prop(response, DAV, 'resourcetype'), DAV, 'collection')
  const allowed = /^[A-Za-z0-9._-]{1,128}$/u.test(name) && !/^\.+$/u.test(name)
  if (folder) return { name, kind: allowed ? 'folder' : 'other' }
  const length = prop(response, DAV, 'getcontentlength')?.text.trim()
  const size = Number(length)
  if (!length || !/^\d+$/u.test(length) || !Number.isSafeInteger(size))
    throw badResponse()
  return allowed ? { name, kind: 'file', size } : { name, kind: 'other' }
}

type Operation = {
  headers?: OutgoingHttpHeaders
  body?: string
  input?: Readable
  onChunk?: (chunk: Buffer) => void
  signal?: AbortSignal
}

type Response = { status: number; xml?: string }
type Reply = Response & { uploadedBytes: number }
type ConnectionOptions = RequestOptions & { connectionSignal?: AbortSignal }

function makeAgent(
  trust: CertificateTrust | undefined,
  address: string,
  port: number,
  timeoutMs: number,
) {
  const options = { keepAlive: true, maxSockets }
  if (!trust) {
    const agent = new HttpAgent(options)
    agent.createConnection = () => connect({ host: address, port })
    return agent
  }
  const agent = new HttpsAgent(options)
  agent.createConnection = (
    { connectionSignal }: ConnectionOptions,
    callback,
  ) => {
    // The agent must wait for the checked socket before handing it to HTTP.
    void connectChecked(trust, address, port, {
      timeoutMs,
      signal: connectionSignal,
    }).then(
      (socket) => callback!(null, socket),
      (error: unknown) =>
        (callback as (error: Error) => void)(safeError(error)),
    )
    return undefined
  }
  return agent
}

function send(
  request: ReturnType<typeof httpRequest>,
  method: string,
  accepted: readonly number[],
  { body, input, onChunk }: Operation,
  signal: AbortSignal,
) {
  return new Promise<Reply>((resolve, reject) => {
    let settled = false
    let reply: Response | undefined
    let statusError: BackupError | undefined
    let uploadDone = !input
    let uploadedBytes = 0
    function fail(error: unknown) {
      if (settled) return
      settled = true
      abort[Symbol.dispose]()
      request.destroy()
      reject(error)
    }
    function complete() {
      if (settled || !reply || !uploadDone) return
      settled = true
      abort[Symbol.dispose]()
      resolve({ ...reply, uploadedBytes })
    }
    const abort = addAbortListener(signal, () =>
      fail(new BackupError('interrupted')),
    )
    request.on('error', (error) => fail(statusError ?? safeError(error)))
    request.once('timeout', () =>
      fail(statusError ?? new BackupError('timeout')),
    )
    request.once('upgrade', (_response, socket) => {
      socket.destroy()
      fail(badResponse())
    })
    request.once('response', (response) => {
      const status = response.statusCode ?? 0
      if (!accepted.includes(status))
        statusError =
          status >= 300 && status < 400
            ? new Redirected(response.headers.location)
            : new BackupError(statusErrors[status] ?? 'failed')
      const readXml = method === 'PROPFIND' && status === 207
      const consume = status === 200 ? onChunk : undefined
      const encoding = response.headers['content-encoding']
      if (
        (readXml || consume) &&
        encoding &&
        encoding.toLowerCase() !== 'identity'
      )
        statusError = badResponse()
      let bytes = 0
      const chunks: Buffer[] = []
      response.on('error', (error) => fail(statusError ?? safeError(error)))
      if (
        (!consume || statusError) &&
        Number(response.headers['content-length']) > maxResponseBytes
      ) {
        fail(statusError ?? badResponse())
        return
      }
      response.on('data', (chunk: Buffer) => {
        if (settled) return
        if (!statusError && consume) {
          try {
            consume(chunk)
          } catch (error) {
            fail(error)
          }
          return
        }
        bytes += chunk.length
        if (bytes > maxResponseBytes) fail(statusError ?? badResponse())
        else if (!statusError && readXml) chunks.push(chunk)
      })
      response.once('end', () => {
        if (statusError) fail(statusError)
        else {
          reply = {
            status,
            ...(readXml && { xml: Buffer.concat(chunks).toString('utf8') }),
          }
          complete()
        }
      })
      response.resume()
    })
    if (input) {
      const count = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          uploadedBytes += chunk.length
          callback(null, chunk)
        },
      })
      void pipeline(input, count, request).then(
        () => {
          uploadDone = true
          complete()
        },
        (error: unknown) =>
          fail(
            statusError ??
              // A file that changed while it was read is skipped by the run.
              (error instanceof BackupError &&
              error.kind === 'source-unreadable'
                ? error
                : badResponse()),
          ),
      )
    } else request.end(body)
  })
}

export function webdavTarget(options: WebDavTargetOptions): {
  open(signal?: AbortSignal): Promise<RemoteSession>
} {
  return {
    async open(signal) {
      checkAborted(signal)
      const address = await homeAddress(options.host).catch(
        (error: unknown) => {
          checkAborted(signal)
          throw safeError(error)
        },
      )
      checkAborted(signal)
      const password = options.password.reveal()
      const lineBreakOrNul = /[\r\n\u0085\u2028\u2029\0]/u
      if (
        options.username.includes(':') ||
        lineBreakOrNul.test(options.username) ||
        lineBreakOrNul.test(password)
      )
        throw new BackupError('failed')
      const tls = options.encryption === 'tls'
      if (tls && !options.trust) throw new BackupError('failed')
      const timeout = options.operationMs ?? 60_000
      if (
        !Number.isInteger(options.port) ||
        options.port < 1 ||
        options.port > 65535 ||
        !Number.isInteger(timeout) ||
        timeout < 1 ||
        timeout > 2 ** 31 - 1
      )
        throw new BackupError('failed')
      const host = authority(options.host, options.port, tls)
      const base = options.path.replace(/^\//u, '').replace(/\/$/u, '')
      let prefix: string
      let origin: string
      try {
        origin = new URL(`${tls ? 'https' : 'http'}://${host}`).origin
        prefix = base ? `/${encodePath(base)}/` : '/'
      } catch {
        throw new BackupError('failed')
      }
      const authorization = `Basic ${Buffer.from(`${options.username}:${password}`, 'utf8').toString('base64')}`
      const agent = makeAgent(
        tls && options.trust
          ? { host: options.host, ...options.trust }
          : undefined,
        address,
        options.port,
        timeout,
      )
      const closed = new AbortController()
      const sessionSignal = signal
        ? AbortSignal.any([signal, closed.signal])
        : closed.signal
      const urlPath = (path: string, folder = false) =>
        path ? prefix + encodePath(path) + (folder ? '/' : '') : prefix

      // The agent counts a TLS socket only after its handshake completes.
      // Bound the number of requests even while those sockets are connecting.
      let running = 0
      const waiting = new Set<() => void>()
      async function acquire(signal: AbortSignal) {
        checkAborted(signal)
        if (running < maxSockets) {
          running++
          return
        }
        await new Promise<void>((resolve, reject) => {
          const ready = () => {
            waiting.delete(ready)
            abort[Symbol.dispose]()
            resolve()
          }
          const abort = addAbortListener(signal, () => {
            waiting.delete(ready)
            reject(new BackupError('interrupted'))
          })
          waiting.add(ready)
        })
      }

      async function run(
        method: string,
        path: string,
        accepted: readonly number[],
        operation: Operation = {},
      ) {
        const signal = operation.signal
          ? AbortSignal.any([operation.signal, sessionSignal])
          : sessionSignal
        await acquire(signal)
        try {
          checkAborted(signal)
          let request
          try {
            const requestOptions: ConnectionOptions = {
              host: address,
              port: options.port,
              method,
              path,
              agent,
              timeout,
              connectionSignal: signal,
              headers: {
                Host: host,
                Authorization: authorization,
                'Accept-Encoding': 'identity',
                ...operation.headers,
              },
            }
            request = (tls ? httpsRequest : httpRequest)(requestOptions)
          } catch (error) {
            throw safeError(error)
          }
          return await send(request, method, accepted, operation, signal)
        } finally {
          const next = waiting.values().next().value
          if (next) next()
          else running--
        }
      }

      /**
       * Some servers (Apache) redirect a folder asked for without the final
       * slash to the same address with it. Only that is asked again, once;
       * every other redirect fails.
       */
      function slashAdded(error: unknown, path: string) {
        if (!(error instanceof Redirected) || path.endsWith('/')) return false
        try {
          const location = new URL(error.location ?? '', origin + path)
          return (
            location.origin === origin &&
            !location.search &&
            !location.hash &&
            decodePath(location.pathname.replace(/\/$/u, '')) ===
              decodePath(path) &&
            location.pathname.endsWith('/')
          )
        } catch {
          return false
        }
      }

      async function find(
        path: string,
        depth: 0 | 1,
        missing: readonly number[],
        signal?: AbortSignal,
      ): Promise<{ parent: DavResponse; entries: TargetEntry[] } | undefined> {
        const propfind = (url: string) =>
          run('PROPFIND', url, [207, ...missing], {
            signal,
            body: properties,
            headers: {
              Depth: depth,
              'Content-Type': 'application/xml; charset=utf-8',
              'Content-Length': Buffer.byteLength(properties),
            },
          })
        let reply: Awaited<ReturnType<typeof propfind>>
        try {
          reply = await propfind(path)
        } catch (error) {
          if (!slashAdded(error, path)) throw error
          return find(`${path}/`, depth, missing, signal)
        }
        const { xml } = reply
        if (xml === undefined) return undefined
        const requested = decodePath(path)
        const prefix = requested === '/' ? requested : requested + '/'
        const entries: TargetEntry[] = []
        const seen = new Set<string>()
        let parent: DavResponse | undefined
        for (const response of parseMultistatus(xml, {
          responseError: badResponse,
          requireHref: true,
        })) {
          const found = hrefPath(response.href, origin)
          if (seen.has(found)) throw badResponse()
          seen.add(found)
          if (found === requested) parent = response
          else {
            if (!depth || !found.startsWith(prefix)) throw badResponse()
            const name = found.slice(prefix.length)
            if (name.includes('/')) throw badResponse()
            entries.push(targetEntry(response, name))
          }
        }
        if (!parent) throw badResponse()
        return { parent, entries }
      }

      async function entry(path: string, signal?: AbortSignal) {
        const found = await find(urlPath(path), 0, [404], signal)
        return found && targetEntry(found.parent, path.split('/').at(-1)!)
      }

      async function folder(path: string, depth: 0 | 1, signal?: AbortSignal) {
        const found = await find(
          urlPath(path, true),
          depth,
          depth ? [404] : [404, 409],
          signal,
        )
        if (!found) return undefined
        if (!child(prop(found.parent, DAV, 'resourcetype'), DAV, 'collection'))
          throw new BackupError('target-missing')
        return found.entries
      }

      async function close() {
        closed.abort()
        agent.destroy()
      }

      try {
        if (!(await folder('', 0))) throw new BackupError('target-missing')
      } catch (error) {
        await close()
        throw error
      }

      return remoteSession(
        {
          entry,
          list: (path, signal) => folder(path, 1, signal),
          async createFolder(path) {
            const { status } = await run(
              'MKCOL',
              urlPath(path, true),
              [201, 405, 409],
            )
            if (status === 409) throw new BackupError('target-missing')
            return status === 201
          },
          async upload(path, input, signal) {
            const { uploadedBytes } = await run(
              'PUT',
              urlPath(path),
              [200, 201, 204],
              {
                input,
                signal,
                headers: { 'Transfer-Encoding': 'chunked' },
              },
            )
            return uploadedBytes
          },
          async move(from, to, overwrite, signal) {
            const source = overwrite ? undefined : await entry(from, signal)
            if (!overwrite && !source) throw new BackupError('failed')
            const folder = source?.kind === 'folder'
            await run('MOVE', urlPath(from, folder), [201, 204], {
              signal,
              headers: {
                Destination: `${tls ? 'https' : 'http'}://${host}${urlPath(to, folder)}`,
                Overwrite: overwrite ? 'T' : 'F',
              },
            })
          },
          async download(path, onChunk, signal) {
            const { status } = await run('GET', urlPath(path), [200, 404], {
              onChunk,
              signal,
            })
            if (status === 404) throw new BackupError('target-missing')
          },
          async removeFile(path) {
            const found = await entry(path)
            if (found?.kind === 'folder') throw new BackupError('failed')
            if (found) await run('DELETE', urlPath(path), [200, 204, 404])
          },
          async removeFolder(path) {
            const entries = await folder(path, 1)
            if (!entries) return
            if (entries.length) throw new BackupError('failed')
            await run('DELETE', urlPath(path, true), [200, 204, 404])
          },
          close,
        },
        { canReplace: false },
      )
    },
  }
}
