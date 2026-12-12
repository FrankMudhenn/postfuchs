import { Agent, request } from 'node:https'
import { expect, it, onTestFinished } from 'vitest'
import { startCalDavServer } from './caldav-fixture.js'

it('serves a CalDAV calendar over HTTPS and enforces conditional writes', async () => {
  const server = await startCalDavServer()
  const agent = new Agent({
    ca: server.ca,
    family: 4,
    lookup: (_hostname, _options, callback) => callback(null, '127.0.0.1', 4),
    servername: 'caldav.example',
  })
  onTestFinished(() => agent.destroy())

  function send(
    method: string,
    path: string,
    headers: Record<string, string> = {},
    body = '',
  ) {
    return new Promise<{
      status: number | undefined
      headers: Record<string, string | string[] | undefined>
      body: string
    }>((resolve, reject) => {
      const req = request(
        new URL(path, server.origin),
        {
          agent,
          method,
          headers: {
            'Content-Length': String(Buffer.byteLength(body)),
            ...headers,
          },
        },
        (res) => {
          let body = ''
          res.setEncoding('utf8')
          res.on('data', (chunk: string) => {
            body += chunk
          })
          res.on('error', reject)
          res.on('end', () =>
            resolve({ status: res.statusCode, headers: res.headers, body }),
          )
        },
      )
      req.on('error', reject)
      req.end(body)
    })
  }

  const unauthorized = await send('PROPFIND', '/dav/')
  expect(unauthorized.status).toBe(401)
  expect(unauthorized.headers['www-authenticate']).toBe('Basic realm="test"')

  const auth = {
    Authorization: `Basic ${Buffer.from('anna:geheim-1').toString('base64')}`,
  }
  const path = '/dav/calendars/anna/privat-kalender/pickup.ics'
  const calendar =
    'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:pickup@example\r\nDTSTAMP:20260609T100000Z\r\nDTSTART:20260610T100000Z\r\nSUMMARY:Bücher abholen\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n'
  const putHeaders = {
    ...auth,
    'Content-Type': 'text/calendar',
    'If-None-Match': '*',
  }
  const created = await send('PUT', path, putHeaders, calendar)
  expect(created.status).toBe(201)
  expect(created.headers.etag).toBe('"1"')
  expect((await send('PUT', path, putHeaders, calendar)).status).toBe(412)

  const stored = await send('GET', path, auth)
  expect(stored.status).toBe(200)
  expect(stored.body).toBe(calendar)
  expect(
    (await send('DELETE', path, { ...auth, 'If-Match': '"wrong"' })).status,
  ).toBe(412)

  const listed = await send(
    'PROPFIND',
    '/dav/calendars/anna/',
    { ...auth, Depth: '1', 'Content-Type': 'application/xml' },
    '<propfind xmlns="DAV:"><prop><displayname/><resourcetype/></prop></propfind>',
  )
  expect(listed.status).toBe(207)
  expect(listed.body).toContain('<d:displayname>Familie</d:displayname>')
  expect(listed.body).toContain('<d:status>HTTP/1.1 404 Not Found</d:status>')
})
