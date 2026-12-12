import type { CalendarErrorCode } from '@postfuchs/shared'
import { expect, it } from 'vitest'
import { createCalDavClient, eventUid } from '../src/caldav/client.js'
import { CalDavError } from '../src/caldav/errors.js'
import { createCalDavHttp, type NetworkOptions } from '../src/caldav/http.js'
import { Secret } from '../src/config.js'
import {
  startCalDavServer,
  type CalDavServerOptions,
} from './caldav-fixture.js'

const calendarPath = '/dav/calendars/anna/privat-kalender/'
const entryPath = '/dav/calendars/anna/privat-kalender/kontrolle.ics'
const entry =
  'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:kontrolle@example\r\nDTSTAMP:20261128T110000Z\r\nDTSTART:20261203T083000Z\r\nSUMMARY:Kontrolle\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n'
const access = {
  username: 'anna',
  password: new Secret('geheim-1'),
  allowHomeNetwork: false,
}
const loopback = {
  lookup: async () => [{ address: '127.0.0.1', family: 4 }],
  classify: () => 'public',
} satisfies NetworkOptions

async function setup(options: CalDavServerOptions = {}) {
  const server = await startCalDavServer({
    calendars: [
      { path: calendarPath, name: 'Familie' },
      {
        path: '/dav/calendars/anna/aufgaben/',
        name: 'Aufgaben',
        components: ['VTODO'],
      },
    ],
    ...options,
  })
  const network = { ...loopback, ca: server.ca }
  const client = createCalDavClient(createCalDavHttp(network))
  return { server, client, network }
}

async function expectFailure(
  result: Promise<unknown>,
  code: CalendarErrorCode,
) {
  await expect(result).rejects.toBeInstanceOf(CalDavError)
  await expect(result).rejects.toMatchObject({ code })
}

it('discovers event calendars from the server root, excluding collections and VTODO calendars', async () => {
  const { server, client } = await setup()
  await expect(client.discover(`${server.origin}/`, access)).resolves.toEqual([
    {
      url: `${server.origin}/dav/calendars/anna/privat-kalender/`,
      name: 'Familie',
    },
  ])
})

it('discovers a calendar from its collection URL', async () => {
  const { server, client } = await setup()
  await expect(
    client.discover(`${server.origin}${calendarPath}`, access),
  ).resolves.toEqual([
    {
      url: `${server.origin}/dav/calendars/anna/privat-kalender/`,
      name: 'Familie',
    },
  ])
})

it('skips a shared calendar from another service during discovery', async () => {
  const { server, client } = await setup({
    extraHomeEntries: (port) => [
      { href: `https://p1.example:${port}/cal/`, name: 'Geteilt' },
    ],
  })

  await expect(client.discover(`${server.origin}/`, access)).resolves.toEqual([
    {
      url: `${server.origin}/dav/calendars/anna/privat-kalender/`,
      name: 'Familie',
    },
  ])
})

it('reports a wrong password as rejected', async () => {
  const { server, client } = await setup()
  await expectFailure(
    client.discover(`${server.origin}/`, {
      ...access,
      password: new Secret('falsch'),
    }),
    'auth-rejected',
  )
})

it('refuses a redirect to another host before sending credentials there', async () => {
  const { server, client } = await setup()
  server.failNext(
    { method: 'PROPFIND' },
    {
      status: 301,
      headers: { location: `https://other.caldav.example:${server.port}/dav/` },
    },
  )

  await expectFailure(
    client.discover(`${server.origin}/`, access),
    'redirect-elsewhere',
  )
  expect(server.requests).toHaveLength(1)
})

it('follows a well-known redirect on the same host', async () => {
  const { server, client } = await setup()
  await expect(
    client.discover(`${server.origin}/.well-known/caldav`, access),
  ).resolves.toEqual([
    {
      url: `${server.origin}/dav/calendars/anna/privat-kalender/`,
      name: 'Familie',
    },
  ])
  expect(server.requests.slice(0, 2)).toMatchObject([
    { method: 'PROPFIND', path: '/.well-known/caldav' },
    { method: 'PROPFIND', path: '/dav/' },
  ])
})

it('times out a request that the server receives and leaves unanswered', async () => {
  const { server, network } = await setup()
  const client = createCalDavClient(
    createCalDavHttp({ ...network, timeoutMs: 300 }),
  )
  server.failNext({ method: 'PROPFIND' }, 'hang')

  const started = performance.now()
  await expectFailure(
    client.discover(`${server.origin}/`, access),
    'unreachable',
  )
  expect(performance.now() - started).toBeLessThan(5_000)
  expect(server.requests).toMatchObject([{ method: 'PROPFIND', path: '/' }])
}, 5_000)

it('times out a request while DNS lookup is still pending', async () => {
  const http = createCalDavHttp({
    lookup: () => new Promise(() => {}),
    timeoutMs: 300,
  })

  const started = performance.now()
  await expectFailure(
    http.request(
      {
        method: 'PROPFIND',
        url: new URL('https://caldav.example/'),
        maxBytes: 0,
      },
      access,
    ),
    'unreachable',
  )
  expect(performance.now() - started).toBeLessThan(5_000)
}, 5_000)

it('rejects an untrusted certificate', async () => {
  const { server } = await setup()
  const client = createCalDavClient(createCalDavHttp(loopback))
  await expectFailure(
    client.discover(`${server.origin}/`, access),
    'certificate',
  )
})

it('accepts a DAV discovery response just below 2 MiB and rejects it just above', async () => {
  const { server, client } = await setup()
  const url = `${server.origin}${calendarPath}`
  const start =
    '<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><!--'
  const end = `--><d:response><d:href>${calendarPath}</d:href><d:propstat><d:prop><d:resourcetype><c:calendar/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`
  function sizedResponse(bytes: number) {
    server.failNext(
      { method: 'PROPFIND', path: calendarPath },
      {
        status: 207,
        body: start + 'a'.repeat(bytes - start.length - end.length) + end,
      },
    )
    return client.discover(url, access)
  }

  await expect(sizedResponse(2_097_151)).resolves.toEqual([
    { url, name: 'Familie' },
  ])
  await expectFailure(sizedResponse(2_097_153), 'bad-response')
})

it.each([
  {
    label: 'ignores a calendar-level UID',
    lines: ['UID:calendar@example', 'BEGIN:VEVENT', 'END:VEVENT'],
    expected: undefined,
  },
  {
    label: 'recognizes a lower-case UID property',
    lines: ['BEGIN:VEVENT', 'uid:termin@example', 'END:VEVENT'],
    expected: 'termin@example',
  },
  {
    label: 'rejects events with different UIDs',
    lines: [
      'BEGIN:VEVENT',
      'UID:first@example',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:second@example',
      'END:VEVENT',
    ],
    expected: undefined,
  },
  {
    label: 'accepts events with the same UID',
    lines: [
      'BEGIN:VEVENT',
      'UID:termin@example',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:termin@example',
      'END:VEVENT',
    ],
    expected: 'termin@example',
  },
  {
    label: 'unfolds the UID property',
    lines: [
      'BEGIN:VEVENT',
      'UID:task-123',
      ' -abcdef',
      '\t@postfuchs',
      'END:VEVENT',
    ],
    expected: 'task-123-abcdef@postfuchs',
  },
])('eventUid $label', ({ lines, expected }) => {
  expect(
    eventUid(['BEGIN:VCALENDAR', ...lines, 'END:VCALENDAR', ''].join('\r\n')),
  ).toBe(expected)
})

it.each([
  {
    label: 'with a referenced entity',
    body: '<!DOCTYPE d [<!ENTITY x "y">]><d:multistatus xmlns:d="DAV:">&x;</d:multistatus>',
  },
  {
    label: 'with an unused entity declaration',
    body: '<!DOCTYPE d:multistatus [<!ENTITY x "y">]><d:multistatus xmlns:d="DAV:"/>',
  },
])(
  'rejects a discovery response containing a DOCTYPE $label',
  async ({ body }) => {
    const { server, client } = await setup()
    server.failNext({ method: 'PROPFIND' }, { status: 207, body })

    await expectFailure(
      client.discover(`${server.origin}/`, access),
      'bad-response',
    )
  },
)

it('reports a conditional create on an occupied path as taken', async () => {
  const { server, client } = await setup()
  const occupied = { body: 'Existing entry', etag: '"42"' }
  server.resources.set(entryPath, occupied)

  await expect(
    client.put(
      new URL(entryPath, server.origin),
      entry,
      { create: true },
      access,
    ),
  ).resolves.toBe('taken')
  expect(server.resources.get(entryPath)).toEqual(occupied)
})

it('does not follow a PUT redirect even on the same origin', async () => {
  const { server, client } = await setup({
    calendars: [{ path: '/', name: 'Familie' }],
  })
  server.failNext(
    { method: 'PUT' },
    { status: 307, headers: { location: `${server.origin}/anderswo.ics` } },
  )

  await expectFailure(
    client.put(
      new URL('/kontrolle.ics', server.origin),
      entry,
      { create: true },
      access,
    ),
    'bad-response',
  )
  expect(server.requests).toMatchObject([
    { method: 'PUT', path: '/kontrolle.ics' },
  ])
  expect(server.resources.has('/anderswo.ics')).toBe(false)
})

const putFailures = [
  {
    status: 403,
    body: '<d:error xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><c:no-uid-conflict/></d:error>',
    code: 'entry-rejected',
  },
  { status: 403, code: 'auth-rejected' },
  { status: 409, code: 'calendar-missing' },
  { status: 503, code: 'unreachable' },
] satisfies { status: number; body?: string; code: CalendarErrorCode }[]

it.each(putFailures)(
  'reports PUT $status as $code',
  async ({ status, body, code }) => {
    const { server, client } = await setup()
    server.failNext({ method: 'PUT', path: entryPath }, { status, body })

    await expectFailure(
      client.put(
        new URL(entryPath, server.origin),
        entry,
        { create: true },
        access,
      ),
      code,
    )
  },
)
