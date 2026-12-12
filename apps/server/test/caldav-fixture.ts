import { readFile } from 'node:fs/promises'
import {
  createServer as createHttpServer,
  type RequestListener,
  type ServerResponse,
} from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import type { Socket } from 'node:net'
import { SaxesParser } from 'saxes'
import { onTestFinished } from 'vitest'

interface CalendarProperties {
  name: string
  components?: string[] // Defaults to ['VEVENT'].
}

export interface CalDavCalendarSpec extends CalendarProperties {
  path: string
}

export interface RecordedRequest {
  method: string
  path: string
  depth?: string
  ifMatch?: string
  ifNoneMatch?: string
  authorization?: string
  contentType?: string
  body: string
}

export interface CalDavServerOptions {
  protocol?: 'http' | 'https' // Defaults to HTTPS.
  username?: string // Defaults to 'anna'.
  password?: string // Defaults to 'geheim-1'.
  calendars?: CalDavCalendarSpec[]
  extraHomeEntries?: (port: number) => (CalendarProperties & { href: string })[]
  omitEtagOnPut?: boolean // Omit the ETag header from successful PUT responses.
  omitEtagOnGet?: boolean // Omit the ETag header from successful GET responses.
  onRequest?: (request: RecordedRequest) => void | Promise<void>
}

export interface CalDavServer {
  port: number
  /** The origin at caldav.example, which tests resolve to 127.0.0.1. */
  origin: string
  ca: string // PEM of the test certificate.
  requests: RecordedRequest[]
  /** Path → stored resource; tests may seed or inspect it. */
  resources: Map<string, { body: string; etag: string }>
  /** Answer the next matching request once. Several answers queue up in order. */
  failNext(
    match: { method?: string; path?: string },
    answer:
      | number
      | 'hang'
      | 'reset'
      | { status: number; headers?: Record<string, string>; body?: string },
  ): void
  close(): Promise<void>
}

const dav = 'DAV:'
const caldav = 'urn:ietf:params:xml:ns:caldav'
const collection = '<d:collection/>'

function escapeXml(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

function escapeXmlAttribute(value: string) {
  return escapeXml(value).replaceAll('"', '&quot;')
}

function href(path: string) {
  return `<d:href>${escapeXml(path)}</d:href>`
}

function requestedProperties(body: string) {
  if (!body.trim()) return undefined

  const parser = new SaxesParser({ xmlns: true })
  let depth = 0
  let inProp = false
  let properties: { name: string; empty: string }[] | undefined
  parser.on('opentag', ({ uri, local }) => {
    depth++
    if (depth === 2 && uri === dav && local === 'prop') {
      inProp = true
      properties ??= []
    }
    if (depth !== 3 || !inProp) return

    const prefix = uri === dav ? 'd:' : uri === caldav ? 'c:' : ''
    const name = prefix + local
    const empty =
      prefix || !uri
        ? `<${name}/>`
        : `<${local} xmlns="${escapeXmlAttribute(uri)}"/>`
    properties?.push({ name, empty })
  })
  parser.on('closetag', () => {
    if (depth === 2) inProp = false
    depth--
  })
  parser.write(body).close()
  return properties
}

function propstat(properties: string, status: string) {
  return `<d:propstat><d:prop>${properties}</d:prop><d:status>HTTP/1.1 ${status}</d:status></d:propstat>`
}

function propertyResponse(
  path: string,
  properties: Record<string, string>,
  requested: ReturnType<typeof requestedProperties>,
) {
  const found: string[] = []
  const missing: string[] = []
  for (const { name, empty } of requested ??
    Object.keys(properties).map((name) => ({ name, empty: '' }))) {
    if (Object.hasOwn(properties, name)) {
      found.push(`<${name}>${properties[name]}</${name}>`)
    } else {
      missing.push(empty)
    }
  }
  return (
    `<d:response>${href(path)}` +
    propstat(found.join(''), '200 OK') +
    (missing.length ? propstat(missing.join(''), '404 Not Found') : '') +
    '</d:response>'
  )
}

function calendarProperties(calendar: CalendarProperties) {
  const components = (calendar.components ?? ['VEVENT']).map(
    (name) => `<c:comp name="${escapeXmlAttribute(name)}"/>`,
  )
  return {
    'd:resourcetype': `${collection}<c:calendar/>`,
    'd:displayname': escapeXml(calendar.name),
    'c:supported-calendar-component-set': components.join(''),
  }
}

function isDirectChild(path: string, parent: string) {
  const prefix = parent.endsWith('/') ? parent : `${parent}/`
  const name = path.slice(prefix.length)
  return path.startsWith(prefix) && name.length > 0 && !name.includes('/')
}

function send(
  response: ServerResponse,
  status: number,
  headers?: Record<string, string>,
  body?: string,
) {
  response.writeHead(status, headers).end(body)
}

export async function startCalDavServer(
  options: CalDavServerOptions = {},
): Promise<CalDavServer> {
  const protocol = options.protocol ?? 'https'
  const username = options.username ?? 'anna'
  const password = options.password ?? 'geheim-1'
  const authorization = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`
  const userSegment = encodeURIComponent(username)
  const principalPath = `/dav/principals/${userSegment}/`
  const homePath = `/dav/calendars/${userSegment}/`
  const calendars = options.calendars ?? [
    { path: '/dav/calendars/anna/privat-kalender/', name: 'Familie' },
  ]
  let inboxPath = `${homePath}inbox/`
  for (
    let suffix = 1;
    calendars.some(({ path }) => path === inboxPath);
    suffix++
  ) {
    inboxPath = `${homePath}inbox-${suffix}/`
  }
  const requests: RecordedRequest[] = []
  const resources: CalDavServer['resources'] = new Map()
  const failures: Parameters<CalDavServer['failNext']>[] = []
  let etagNumber = 0

  function propfind(request: RecordedRequest, response: ServerResponse) {
    const { path, depth, body } = request
    if (path === '/.well-known/caldav') {
      return send(response, 301, { Location: '/dav/' })
    }

    const propertiesByPath = new Map<string, Record<string, string>>()
    const calendar = calendars.find((calendar) => calendar.path === path)
    const resource = resources.get(path)
    if (path === '/' || path === '/dav/') {
      propertiesByPath.set(path, {
        'd:current-user-principal': href(principalPath),
      })
    } else if (path === principalPath) {
      propertiesByPath.set(path, { 'c:calendar-home-set': href(homePath) })
    } else if (path === homePath) {
      propertiesByPath.set(path, { 'd:resourcetype': collection })
      if (depth === '1') {
        for (const calendar of calendars) {
          propertiesByPath.set(calendar.path, calendarProperties(calendar))
        }
        for (const entry of options.extraHomeEntries?.(port) ?? []) {
          propertiesByPath.set(entry.href, calendarProperties(entry))
        }
        propertiesByPath.set(inboxPath, { 'd:resourcetype': collection })
      }
    } else if (calendar) {
      propertiesByPath.set(path, calendarProperties(calendar))
      if (depth === '1') {
        for (const [resourcePath, { etag }] of resources) {
          if (isDirectChild(resourcePath, path)) {
            propertiesByPath.set(resourcePath, { 'd:getetag': escapeXml(etag) })
          }
        }
      }
    } else if (path === inboxPath) {
      propertiesByPath.set(path, { 'd:resourcetype': collection })
    } else if (resource) {
      propertiesByPath.set(path, { 'd:getetag': escapeXml(resource.etag) })
    } else {
      return send(response, 404)
    }

    let requested: ReturnType<typeof requestedProperties>
    try {
      requested = requestedProperties(body)
    } catch {
      return send(response, 400)
    }
    const responses = Array.from(propertiesByPath, ([path, properties]) =>
      propertyResponse(path, properties, requested),
    )
    send(
      response,
      207,
      { 'Content-Type': 'application/xml; charset=utf-8' },
      `<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="${dav}" xmlns:c="${caldav}">${responses.join('')}</d:multistatus>`,
    )
  }

  function answerRequest(request: RecordedRequest, response: ServerResponse) {
    const { method, path, ifMatch, ifNoneMatch, contentType, body } = request
    const failureIndex = failures.findIndex(
      ([match]) =>
        (match.method === undefined || match.method === method) &&
        (match.path === undefined || match.path === path),
    )
    const failure =
      failureIndex < 0 ? undefined : failures.splice(failureIndex, 1)[0]
    if (failure) {
      const [, answer] = failure
      if (answer === 'hang') return
      if (answer === 'reset') {
        response.destroy()
        return
      }
      if (typeof answer === 'number') return send(response, answer)
      return send(response, answer.status, answer.headers, answer.body)
    }

    if (request.authorization !== authorization) {
      return send(response, 401, { 'WWW-Authenticate': 'Basic realm="test"' })
    }
    const resource = resources.get(path)
    switch (method) {
      case 'PROPFIND':
        return propfind(request, response)
      case 'PUT': {
        if (
          !path.endsWith('.ics') ||
          !calendars.some((calendar) => isDirectChild(path, calendar.path))
        ) {
          return send(response, 409)
        }
        if (
          (ifNoneMatch === '*' && resource) ||
          (ifMatch !== undefined && (!resource || ifMatch !== resource.etag))
        ) {
          return send(response, 412)
        }
        if (!contentType?.toLowerCase().startsWith('text/calendar')) {
          return send(response, 415)
        }
        let etag = `"${++etagNumber}"`
        if (etag === resource?.etag) etag = `"${++etagNumber}"`
        resources.set(path, { body, etag })
        return send(
          response,
          resource ? 204 : 201,
          options.omitEtagOnPut ? undefined : { ETag: etag },
        )
      }
      case 'GET':
        if (!resource) return send(response, 404)
        return send(
          response,
          200,
          {
            'Content-Type': 'text/calendar; charset=utf-8',
            ...(options.omitEtagOnGet ? {} : { ETag: resource.etag }),
          },
          resource.body,
        )
      case 'DELETE':
        if (!resource) return send(response, 404)
        if (ifMatch !== undefined && ifMatch !== resource.etag)
          return send(response, 412)
        resources.delete(path)
        return send(response, 204)
      default:
        return send(response, 405)
    }
  }

  const sockets = new Set<Socket>()
  const listener: RequestListener = (request, response) => {
    let body = ''
    request.setEncoding('utf8')
    request.on('data', (chunk: string) => {
      body += chunk
    })
    request.on('end', async () => {
      const recorded: RecordedRequest = {
        method: request.method ?? '',
        path: request.url?.split('?')[0] ?? '/',
        depth: request.headersDistinct.depth?.join(', '),
        ifMatch: request.headers['if-match'],
        ifNoneMatch: request.headers['if-none-match'],
        authorization: request.headers.authorization,
        contentType: request.headers['content-type'],
        body,
      }
      requests.push(recorded)
      try {
        await options.onRequest?.(recorded)
        answerRequest(recorded, response)
      } catch (error) {
        response.destroy(error instanceof Error ? error : undefined)
      }
    })
  }
  const [ca, key] =
    protocol === 'https'
      ? await Promise.all([
          readFile(
            new URL('./fixtures/caldav/cert.pem', import.meta.url),
            'utf8',
          ),
          readFile(
            new URL('./fixtures/caldav/key.pem', import.meta.url),
            'utf8',
          ),
        ])
      : ['', '']
  const server =
    protocol === 'https'
      ? createHttpsServer({ cert: ca, key }, listener)
      : createHttpServer(listener)
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      const address = server.address()
      if (!address || typeof address === 'string') {
        reject(new Error('Expected a TCP address for the CalDAV fixture'))
        return
      }
      resolve(address.port)
    })
  })

  let closing: Promise<void> | undefined
  function close() {
    closing ??= new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()))
      for (const socket of sockets) socket.destroy()
    })
    return closing
  }
  onTestFinished(close)
  return {
    port,
    origin: `${protocol}://caldav.example:${port}`,
    ca,
    requests,
    resources,
    failNext(match, answer) {
      failures.push([match, answer])
    },
    close,
  }
}
