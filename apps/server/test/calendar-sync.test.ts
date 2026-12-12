import { join } from 'node:path'
import { Writable } from 'node:stream'
import type {
  CalendarSettingsPatch,
  CalendarSettingsUpdate,
  CalendarStatus,
} from '@postfuchs/shared'
import Database from 'better-sqlite3'
import { expect, it, onTestFinished } from 'vitest'
import { buildApp } from '../src/app.js'
import type { NetworkOptions } from '../src/caldav/http.js'
import { loadConfig } from '../src/config.js'
import { apiClient } from './api-client.js'
import {
  startCalDavServer,
  type CalDavServerOptions,
} from './caldav-fixture.js'
import { tempEnvironment } from './fixtures.js'
import { taskApi } from './tasks-fixture.js'

const calendarPath = '/dav/calendars/anna/privat-kalender/'
const senderName = 'Quokka Versand GmbH'
const appointment = {
  kind: 'termin',
  title: 'Zahnarzt Kontrolle',
  dueOn: '2026-12-03',
  dueTime: '09:30',
}
const deadline = {
  kind: 'frist',
  title: 'Widerspruch Stadtwerke',
  dueOn: '2026-12-15',
}

async function setup(
  options?: CalDavServerOptions,
  network?: Pick<NetworkOptions, 'lookup' | 'classify'>,
) {
  const server = await startCalDavServer(options)
  const config = loadConfig({
    ...tempEnvironment(),
    POSTFUCHS_TIME_ZONE: 'Europe/Berlin',
    LOG_LEVEL: 'info',
  })
  let clock = Date.parse('2026-11-28T11:00:00.000Z')
  let logs = ''

  function openApp() {
    const app = buildApp(
      config,
      { enabled: false },
      {
        analysis: { start: false },
        now: () => new Date(clock),
        calendar: {
          network: {
            lookup: async () => [{ address: '127.0.0.1', family: 4 }],
            ca: server.ca,
            classify: () => 'public',
            ...network,
          },
          // Rounds in these tests are driven explicitly, including by the sync route.
          nudgeDelayMs: 60_000,
        },
        logStream: new Writable({
          write(chunk, _encoding, callback) {
            logs += String(chunk)
            callback()
          },
        }),
      },
    )
    let closing: Promise<void> | undefined
    const close = () => (closing ??= app.close())
    onTestFinished(close)
    return { app, close, sync: () => app.calendarService.syncNow() }
  }

  const running = openApp()
  await running.app.ready()
  const sqlite = new Database(join(config.dataDir, 'postfuchs.sqlite'))
  onTestFinished(() => {
    sqlite.close()
  })
  const api = apiClient(running.app)
  await api.signUp('kalender.test', 'synthetic-calendar-account-127')

  const senderId = sqlite
    .prepare(
      'INSERT INTO sender (name, normalized_name) VALUES (?, ?) RETURNING id',
    )
    .pluck()
    .get(senderName, senderName.toLowerCase())
  function createLetter(sha256: string) {
    return Number(
      sqlite
        .prepare(
          `INSERT INTO document (sha256, source, original_file_name, original_path,
           letter_date, doc_type, sender_id, summary, ocr_text, ocr_status, analysis_status)
         VALUES (?, 'scan', 'Erfundener Brief.pdf', ?,
           '2026-11-22', 'info', ?, 'Erfundener Brief', 'Erfundener Text', 'complete', 'complete')
         RETURNING id`,
        )
        .pluck()
        .get(sha256, `2026/11/${sha256}/original.pdf`, senderId),
    )
  }
  const documentId = createLetter('a'.repeat(64))

  function saveSettings(overrides: Partial<CalendarSettingsUpdate> = {}) {
    return api.send('PUT', '/api/calendar/settings', {
      serverUrl: `${server.origin}/`,
      username: 'anna',
      calendarUrl: `${server.origin}${calendarPath}`,
      calendarName: 'Familie',
      ...overrides,
    })
  }

  function patchSettings(patch: CalendarSettingsPatch) {
    return api.send('PATCH', '/api/calendar/settings', patch)
  }

  async function enable() {
    expect((await saveSettings({ password: 'geheim-1' })).statusCode).toBe(200)
    expect((await patchSettings({ enabled: true })).statusCode).toBe(200)
  }

  async function status() {
    const response = await api.send('GET', '/api/calendar')
    expect(response.statusCode).toBe(200)
    return response.json<CalendarStatus>()
  }

  function installationKey() {
    const key = sqlite
      .prepare<[], string>('SELECT installation_key FROM calendar_settings')
      .pluck()
      .get()
    expect(key).toMatch(/^[0-9a-f]{16}$/u)
    return key!
  }

  function entryPath(id: number) {
    return `/dav/calendars/anna/privat-kalender/postfuchs-${installationKey()}-task-${id}.ics`
  }

  function entryRow(id: number) {
    return sqlite
      .prepare(
        'SELECT last_error_code, failures, etag FROM calendar_entry WHERE task_id = ?',
      )
      .get(id)
  }

  return {
    ...running,
    openApp,
    server,
    sqlite,
    api,
    documentId,
    createLetter,
    enable,
    saveSettings,
    patchSettings,
    status,
    installationKey,
    entryPath,
    entryRow,
    logs: () => logs,
    advance: (seconds: number) => {
      clock += seconds * 1_000
    },
    createTask: (body: Record<string, unknown> = appointment) =>
      taskApi(api).createTask({ documentId, ...body }),
    renameTask: (id: number, title: string) =>
      api.send('PUT', `/api/tasks/${id}`, { ...appointment, title }),
    makePrivate: (id = documentId) => {
      expect(
        sqlite
          .prepare(
            "UPDATE document SET source = 'privat', analysis_status = 'skipped' WHERE id = ?",
          )
          .run(id).changes,
      ).toBe(1)
    },
  }
}

async function syncedAppointment(options?: CalDavServerOptions) {
  const t = await setup(options)
  const id = await t.createTask()
  await t.enable()
  await t.sync()
  const path = t.entryPath(id)
  expect(t.server.resources.get(path)).toMatchObject({ etag: '"1"' })
  return { ...t, id, path }
}

function expectSafeErrorLog(logs: string, error: string) {
  const records = logs
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as unknown)
  expect(records).toContainEqual(
    expect.objectContaining({ code: 'CALENDAR_SYNC_ERROR', error }),
  )
  expect(logs).not.toContain('geheim-1')
  expect(logs).not.toContain('YW5uYTpnZWhlaW0tMQ==')
  expect(logs).not.toContain('Zahnarzt')
  expect(logs).not.toContain('caldav.example')
}

function calendarFile(uid: string, summary: string) {
  return `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:${uid}\r\nDTSTAMP:20261128T110000Z\r\nDTSTART;VALUE=DATE:20261203\r\nSUMMARY:${summary}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`
}

it('creates a timed appointment with the installation UID, location, reminder and generic description', async () => {
  const t = await setup()
  const id = await t.createTask({ ...appointment, place: 'Praxis Am Markt 3' })
  const before = t.server.requests.length
  await t.enable()
  await t.sync()

  const puts = t.server.requests
    .slice(before)
    .filter(({ method }) => method === 'PUT')
  expect(puts).toMatchObject([
    {
      path: t.entryPath(id),
      ifNoneMatch: '*',
      authorization: 'Basic YW5uYTpnZWhlaW0tMQ==',
    },
  ])
  const lines = puts[0]!.body.split('\r\n')
  expect(lines).toEqual(
    expect.arrayContaining([
      'SUMMARY:Termin: Zahnarzt Kontrolle',
      `UID:task-${id}-${t.installationKey()}@postfuchs`,
      'DESCRIPTION:siehe PostFuchs',
      'LOCATION:Praxis Am Markt 3',
      'TRIGGER:-P1D',
      'DTSTART:20261203T083000Z',
    ]),
  )
  expect(puts[0]!.body).not.toContain(senderName)
})

it('sends no further requests on a second sync or after reopening the same data directory', async () => {
  const t = await syncedAppointment()

  const beforeSecondSync = t.server.requests.length
  await t.sync()
  expect(t.server.requests.length - beforeSecondSync).toBe(0)

  const beforeRestart = t.server.requests.length
  await t.close()
  const reopened = t.openApp()
  await reopened.app.ready()
  await reopened.sync()
  expect(t.server.requests.length - beforeRestart).toBe(0)
})

it('rewrites exactly its own events when the household language changes', async () => {
  const t = await setup()
  t.sqlite.exec(
    "INSERT INTO calendar_settings (id, installation_key, updated_at) VALUES (1, '0123456789abcdef', '2026-11-28T11:00:00.000Z')",
  )
  await t.createTask({ ...appointment, place: 'Praxis Am Markt 3' })
  await t.createTask(deadline)
  const privateLetter = t.createLetter('b'.repeat(64))
  t.makePrivate(privateLetter)
  await t.createTask({
    documentId: privateLetter,
    kind: 'termin',
    title: 'Private Rückfrage',
    dueOn: '2026-12-10',
    place: 'Musterraum',
  })

  const ownPaths = [
    '/dav/calendars/anna/privat-kalender/postfuchs-0123456789abcdef-task-1.ics',
    '/dav/calendars/anna/privat-kalender/postfuchs-0123456789abcdef-task-2.ics',
    '/dav/calendars/anna/privat-kalender/postfuchs-0123456789abcdef-task-3.ics',
  ]
  const foreignPath = '/dav/calendars/anna/privat-kalender/besuch.ics'
  const foreign = {
    body: 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:besuch@example.org\r\nDTSTAMP:20261128T110000Z\r\nDTSTART;VALUE=DATE:20261203\r\nSUMMARY:Besuch\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n',
    etag: '"extern-7"',
  }
  t.server.resources.set(foreignPath, { ...foreign })

  const germanFiles = [
    `BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
PRODID:-//PostFuchs//Aufgaben//DE\r\n\
CALSCALE:GREGORIAN\r\n\
BEGIN:VEVENT\r\n\
UID:task-1-0123456789abcdef@postfuchs\r\n\
DTSTAMP:20261128T110000Z\r\n\
DTSTART:20261203T083000Z\r\n\
DTEND:20261203T093000Z\r\n\
SUMMARY:Termin: Zahnarzt Kontrolle\r\n\
LOCATION:Praxis Am Markt 3\r\n\
DESCRIPTION:siehe PostFuchs\r\n\
BEGIN:VALARM\r\n\
ACTION:DISPLAY\r\n\
DESCRIPTION:Termin: Zahnarzt Kontrolle\r\n\
TRIGGER:-P1D\r\n\
END:VALARM\r\n\
END:VEVENT\r\n\
END:VCALENDAR\r\n`,
    `BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
PRODID:-//PostFuchs//Aufgaben//DE\r\n\
CALSCALE:GREGORIAN\r\n\
BEGIN:VEVENT\r\n\
UID:task-2-0123456789abcdef@postfuchs\r\n\
DTSTAMP:20261128T110000Z\r\n\
DTSTART;VALUE=DATE:20261215\r\n\
DTEND;VALUE=DATE:20261216\r\n\
SUMMARY:Frist: Widerspruch Stadtwerke\r\n\
DESCRIPTION:siehe PostFuchs\r\n\
BEGIN:VALARM\r\n\
ACTION:DISPLAY\r\n\
DESCRIPTION:Frist: Widerspruch Stadtwerke\r\n\
TRIGGER:-P2DT15H\r\n\
END:VALARM\r\n\
END:VEVENT\r\n\
END:VCALENDAR\r\n`,
    `BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
PRODID:-//PostFuchs//Aufgaben//DE\r\n\
CALSCALE:GREGORIAN\r\n\
BEGIN:VEVENT\r\n\
UID:task-3-0123456789abcdef@postfuchs\r\n\
DTSTAMP:20261128T110000Z\r\n\
DTSTART;VALUE=DATE:20261210\r\n\
DTEND;VALUE=DATE:20261211\r\n\
SUMMARY:Termin: Private Rückfrage\r\n\
DESCRIPTION:siehe PostFuchs\r\n\
BEGIN:VALARM\r\n\
ACTION:DISPLAY\r\n\
DESCRIPTION:Termin: Private Rückfrage\r\n\
TRIGGER:-PT15H\r\n\
END:VALARM\r\n\
END:VEVENT\r\n\
END:VCALENDAR\r\n`,
  ]
  const englishLines = [
    [
      'UID:task-1-0123456789abcdef@postfuchs',
      'SUMMARY:Appointment: Zahnarzt Kontrolle',
      'DESCRIPTION:Appointment: Zahnarzt Kontrolle',
    ],
    [
      'UID:task-2-0123456789abcdef@postfuchs',
      'SUMMARY:Deadline: Widerspruch Stadtwerke',
      'DESCRIPTION:Deadline: Widerspruch Stadtwerke',
    ],
    [
      'UID:task-3-0123456789abcdef@postfuchs',
      'SUMMARY:Appointment: Private Rückfrage',
      'DESCRIPTION:Appointment: Private Rückfrage',
    ],
  ]
  const getOwnFiles = () =>
    ownPaths.map((path) => t.server.resources.get(path)?.body)
  const expectFourFiles = () => {
    expect([...t.server.resources.keys()].sort()).toEqual([
      foreignPath,
      ...ownPaths,
    ])
    expect(t.server.resources.get(foreignPath)).toEqual(foreign)
  }
  async function syncWithLanguage(language: 'de' | 'en') {
    const before = t.server.requests.length
    expect(
      (await t.api.send('PUT', '/api/settings/household', { language }))
        .statusCode,
    ).toBe(200)
    await t.sync()
    const writes = t.server.requests
      .slice(before)
      .filter(({ method }) => method === 'PUT' || method === 'DELETE')
      .map(({ method, path }) => ({ method, path }))
    expect(writes).toEqual(ownPaths.map((path) => ({ method: 'PUT', path })))
    expectFourFiles()
  }

  await t.enable()
  expect((await t.patchSettings({ includePrivate: true })).statusCode).toBe(200)
  await t.sync()
  expectFourFiles()
  expect(getOwnFiles()).toEqual(germanFiles)
  const germanRequestCount = t.server.requests.length
  await t.sync()
  expect(t.server.requests.slice(germanRequestCount)).toEqual([])

  await syncWithLanguage('en')
  const englishFiles = getOwnFiles()
  // The whole first entry, so no line gets lost on the English path.
  expect(englishFiles[0]).toBe(
    `BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
PRODID:-//PostFuchs//Aufgaben//DE\r\n\
CALSCALE:GREGORIAN\r\n\
BEGIN:VEVENT\r\n\
UID:task-1-0123456789abcdef@postfuchs\r\n\
DTSTAMP:20261128T110000Z\r\n\
DTSTART:20261203T083000Z\r\n\
DTEND:20261203T093000Z\r\n\
SUMMARY:Appointment: Zahnarzt Kontrolle\r\n\
LOCATION:Praxis Am Markt 3\r\n\
DESCRIPTION:see PostFuchs\r\n\
BEGIN:VALARM\r\n\
ACTION:DISPLAY\r\n\
DESCRIPTION:Appointment: Zahnarzt Kontrolle\r\n\
TRIGGER:-P1D\r\n\
END:VALARM\r\n\
END:VEVENT\r\n\
END:VCALENDAR\r\n`,
  )
  for (const [index, file] of englishFiles.entries()) {
    expect(file).not.toBe(germanFiles[index])
    expect(file?.split('\r\n')).toEqual(
      expect.arrayContaining([
        ...englishLines[index]!,
        'DESCRIPTION:see PostFuchs',
      ]),
    )
  }
  const privateFile = englishFiles[2]
  expect(privateFile).not.toContain('LOCATION:')
  expect(privateFile).not.toContain('Musterraum')
  expect(privateFile).not.toContain('Quokka Versand GmbH')
  const englishRequestCount = t.server.requests.length
  await t.sync()
  expect(t.server.requests.slice(englishRequestCount)).toEqual([])

  await syncWithLanguage('de')
  expect(getOwnFiles()).toEqual(germanFiles)
})

it('updates an appointment in place using its last ETag', async () => {
  const t = await syncedAppointment()
  const before = t.server.requests.length
  expect((await t.renameTask(t.id, 'Zahnarzt Nachkontrolle')).statusCode).toBe(
    200,
  )
  await t.sync()

  expect(t.server.requests.slice(before)).toMatchObject([
    { method: 'PROPFIND', path: calendarPath, depth: '0' },
    { method: 'PUT', path: t.path, ifMatch: '"1"' },
  ])
  expect(t.server.requests[before + 1]?.body.split('\r\n')).toContain(
    'SUMMARY:Termin: Zahnarzt Nachkontrolle',
  )
  expect([...t.server.resources.keys()]).toEqual([t.path])
})

it('uses the calculated address for PUT, GET and DELETE after the stored href is changed', async () => {
  const t = await syncedAppointment()
  t.sqlite
    .prepare('UPDATE calendar_entry SET href = ? WHERE task_id = ?')
    .run(`https://p1.example:${t.server.port}/fremd.ics`, t.id)
  const before = t.server.requests.length

  expect((await t.renameTask(t.id, 'Zahnarzt Nachkontrolle')).statusCode).toBe(
    200,
  )
  await t.sync()
  expect(t.server.resources.get(t.path)?.body.split('\r\n')).toContain(
    'SUMMARY:Termin: Zahnarzt Nachkontrolle',
  )

  t.sqlite
    .prepare('UPDATE calendar_entry SET etag = NULL WHERE task_id = ?')
    .run(t.id)
  expect(
    (
      await t.api.send('PUT', `/api/tasks/${t.id}/status`, {
        status: 'erledigt',
      })
    ).statusCode,
  ).toBe(200)
  await t.sync()

  expect(t.server.requests.slice(before)).toMatchObject([
    { method: 'PROPFIND', path: calendarPath, depth: '0' },
    { method: 'PUT', path: t.path, ifMatch: '"1"' },
    { method: 'PROPFIND', path: calendarPath, depth: '0' },
    { method: 'GET', path: t.path },
    { method: 'DELETE', path: t.path, ifMatch: '"2"' },
  ])
  expect(t.server.resources.has(t.path)).toBe(false)
})

type RemovalCase = {
  label: string
  act: (
    t: Awaited<ReturnType<typeof syncedAppointment>>,
  ) => ReturnType<ReturnType<typeof apiClient>['send']>
}

const removals: RemovalCase[] = [
  {
    label: 'the task is completed',
    act: (t) =>
      t.api.send('PUT', `/api/tasks/${t.id}/status`, { status: 'erledigt' }),
  },
  {
    label: 'the task is marked unnecessary',
    act: (t) =>
      t.api.send('PUT', `/api/tasks/${t.id}/status`, {
        status: 'nicht_noetig',
      }),
  },
  {
    label: 'the task is deleted',
    act: (t) => t.api.send('DELETE', `/api/tasks/${t.id}`),
  },
  {
    label: 'the letter is moved to the trash',
    act: (t) => t.api.send('POST', '/api/trash', { ids: [t.documentId] }),
  },
]

it.each(removals)('removes an event when $label', async ({ act }) => {
  const t = await syncedAppointment()
  const before = t.server.requests.length
  expect((await act(t)).statusCode).toBe(200)
  await t.sync()

  expect(t.server.requests.slice(before)).toMatchObject([
    { method: 'PROPFIND', path: calendarPath, depth: '0' },
    { method: 'DELETE', path: t.path, ifMatch: '"1"' },
  ])
  expect(t.server.resources.has(t.path)).toBe(false)
  expect(t.sqlite.prepare('SELECT task_id FROM calendar_entry').all()).toEqual(
    [],
  )
})

it('keeps a completed event for retry when neither the database nor GET supplies an ETag', async () => {
  const t = await syncedAppointment({ omitEtagOnGet: true })
  t.sqlite
    .prepare('UPDATE calendar_entry SET etag = NULL WHERE task_id = ?')
    .run(t.id)
  const before = t.server.requests.length

  expect(
    (
      await t.api.send('PUT', `/api/tasks/${t.id}/status`, {
        status: 'erledigt',
      })
    ).statusCode,
  ).toBe(200)
  await t.sync()

  expect(t.server.requests.slice(before)).toMatchObject([
    { method: 'PROPFIND', path: calendarPath, depth: '0' },
    { method: 'GET', path: t.path },
  ])
  expect(t.server.resources.get(t.path)).toMatchObject({ etag: '"1"' })
  expect(
    t.sqlite
      .prepare(
        'SELECT etag, last_error_code, retry_at FROM calendar_entry WHERE task_id = ?',
      )
      .get(t.id),
  ).toEqual({
    etag: null,
    last_error_code: 'bad-response',
    retry_at: '2026-11-28T11:01:00.000Z',
  })
})

it('writes an all-day deadline with a reminder and removes the alarm when set to zero', async () => {
  const t = await setup()
  const id = await t.createTask(deadline)
  await t.enable()
  await t.sync()
  const path = t.entryPath(id)
  const lines = t.server.resources.get(path)?.body.split('\r\n')
  expect(lines).toContain('TRIGGER:-P2DT15H')
  expect(lines).toContain('DTSTART;VALUE=DATE:20261215')

  const before = t.server.requests.length
  expect((await t.patchSettings({ reminderFristDays: 0 })).statusCode).toBe(200)
  await t.sync()
  expect(t.server.requests.slice(before)).toMatchObject([
    { method: 'PROPFIND', path: calendarPath, depth: '0' },
    { method: 'PUT', path, ifMatch: '"1"' },
  ])
  expect(t.server.requests[before + 1]?.body).not.toContain('BEGIN:VALARM')
})

it('does not export dated decision tasks', async () => {
  const t = await setup()
  await t.enable()
  await t.sync()

  const before = t.server.requests.length
  await t.createTask({
    kind: 'entscheiden',
    title: 'Angebot prüfen',
    dueOn: '2026-12-15',
  })
  await t.sync()
  expect(t.server.requests.length - before).toBe(0)
})

it('removes an appointment when its task kind is deselected', async () => {
  const t = await syncedAppointment()
  const before = t.server.requests.length
  expect((await t.patchSettings({ kinds: { termin: false } })).statusCode).toBe(
    200,
  )
  await t.sync()

  expect(t.server.requests.slice(before)).toMatchObject([
    { method: 'PROPFIND', path: calendarPath, depth: '0' },
    { method: 'DELETE', path: t.path },
  ])
  expect(t.server.resources.has(t.path)).toBe(false)
})

it('only exports a task on a private letter once private entries are enabled', async () => {
  const t = await setup()
  t.makePrivate()
  const id = await t.createTask({ ...appointment, place: 'Praxis Am Markt 3' })
  const before = t.server.requests.length
  await t.enable()
  await t.sync()
  expect(
    t.server.requests.slice(before).filter(({ method }) => method === 'PUT'),
  ).toEqual([])

  const beforeOptIn = t.server.requests.length
  expect((await t.patchSettings({ includePrivate: true })).statusCode).toBe(200)
  await t.sync()
  const path = t.entryPath(id)
  expect(t.server.requests.slice(beforeOptIn)).toMatchObject([
    { method: 'PROPFIND', path: calendarPath, depth: '0' },
    { method: 'PUT', path, ifNoneMatch: '*' },
  ])
  // Only kind, title and when it is due (#151), never the place.
  const lines = t.server.resources.get(path)?.body.split('\r\n') ?? []
  expect(lines).toContain('SUMMARY:Termin: Zahnarzt Kontrolle')
  expect(lines.some((line) => line.startsWith('LOCATION'))).toBe(false)
  expect(lines.join('\n')).not.toContain('Praxis')
})

it('removes the existing calendar event when its letter becomes private', async () => {
  const t = await syncedAppointment()
  const before = t.server.requests.length
  t.makePrivate()
  await t.sync()

  expect(t.server.requests.slice(before)).toMatchObject([
    { method: 'PROPFIND', path: calendarPath, depth: '0' },
    { method: 'DELETE', path: t.path, ifMatch: '"1"' },
  ])
  expect(t.server.resources.has(t.path)).toBe(false)
  expect(t.entryRow(t.id)).toBeUndefined()
})

it('keeps track of a private event until its deletion can be retried', async () => {
  const t = await syncedAppointment()
  t.server.failNext({ method: 'DELETE', path: t.path }, 'reset')
  const before = t.server.requests.length
  t.makePrivate()
  await t.sync()

  expect(t.server.requests.slice(before)).toMatchObject([
    { method: 'PROPFIND', path: calendarPath, depth: '0' },
    { method: 'DELETE', path: t.path, ifMatch: '"1"' },
  ])
  expect(t.entryRow(t.id)).toMatchObject({ etag: '"1"' })
  expect(t.server.resources.has(t.path)).toBe(true)

  const beforeRetry = t.server.requests.length
  t.advance(61)
  await t.sync()

  expect(t.server.requests.slice(beforeRetry)).toMatchObject([
    { method: 'PROPFIND', path: calendarPath, depth: '0' },
    { method: 'DELETE', path: t.path, ifMatch: '"1"' },
  ])
  expect(t.server.resources.has(t.path)).toBe(false)
  expect(t.entryRow(t.id)).toBeUndefined()
})

it('rechecks a letter for privacy when it prepares the next entry', async () => {
  const t = await setup({
    onRequest({ method, path }) {
      if (method === 'PUT' && path === firstPath) t.makePrivate(secondLetter)
    },
  })
  const secondLetter = t.createLetter('b'.repeat(64))
  const first = await t.createTask()
  const second = await t.createTask({ ...deadline, documentId: secondLetter })
  expect(first).toBeLessThan(second)
  await t.enable()
  const firstPath = t.entryPath(first)
  const secondPath = t.entryPath(second)

  await t.sync()
  await t.sync()

  expect(
    t.server.requests.filter(({ method }) => method === 'PUT'),
  ).toMatchObject([{ path: firstPath }])
  expect(t.server.resources.has(firstPath)).toBe(true)
  expect(t.server.resources.has(secondPath)).toBe(false)
})

it.each([false, true])(
  'cancels the PUT when DNS lookup makes the letter private (includePrivate: %s)',
  async (includePrivate) => {
    let lookupsUntilPrivate: number | undefined
    const t = await setup(undefined, {
      lookup: async () => {
        if (lookupsUntilPrivate !== undefined && --lookupsUntilPrivate === 0) {
          lookupsUntilPrivate = undefined
          t.makePrivate()
        }
        return [{ address: '127.0.0.1', family: 4 }]
      },
    })
    expect((await t.patchSettings({ includePrivate })).statusCode).toBe(200)
    await t.enable()
    await t.sync()
    const id = await t.createTask({
      ...appointment,
      place: 'Praxis Am Markt 3',
    })
    const path = t.entryPath(id)
    const before = t.server.requests.length
    lookupsUntilPrivate = 2 // After the probe, in the lookup for the PUT.

    await t.sync()

    expect(lookupsUntilPrivate).toBeUndefined()
    expect(t.server.requests.slice(before)).toMatchObject([
      { method: 'PROPFIND', path: calendarPath, depth: '0' },
    ])
    expect(t.server.resources.has(path)).toBe(false)
    const beforeNextRound = t.server.requests.length

    await t.sync()

    const puts = t.server.requests
      .slice(beforeNextRound)
      .filter(({ method }) => method === 'PUT')
    if (includePrivate) {
      expect(puts).toMatchObject([{ path, ifNoneMatch: '*' }])
      const lines = puts[0]!.body.split('\r\n')
      expect(lines).toContain('SUMMARY:Termin: Zahnarzt Kontrolle')
      expect(lines.some((line) => line.startsWith('LOCATION'))).toBe(false)
      expect(t.server.resources.get(path)).toMatchObject({ etag: '"1"' })
    } else {
      expect(puts).toEqual([])
      expect(t.server.resources.has(path)).toBe(false)
    }
  },
)

it('cancels the PUT when syncing is switched off during the DNS lookup', async () => {
  let lookupsUntilOff: number | undefined
  const t = await setup(undefined, {
    lookup: async () => {
      if (lookupsUntilOff !== undefined && --lookupsUntilOff === 0) {
        lookupsUntilOff = undefined
        expect((await t.patchSettings({ enabled: false })).statusCode).toBe(200)
      }
      return [{ address: '127.0.0.1', family: 4 }]
    },
  })
  await t.enable()
  await t.sync()
  const id = await t.createTask()
  const before = t.server.requests.length
  lookupsUntilOff = 2 // After the probe, in the lookup for the PUT.

  await t.sync()

  expect(lookupsUntilOff).toBeUndefined()
  expect(t.server.requests.slice(before)).toMatchObject([
    { method: 'PROPFIND', path: calendarPath, depth: '0' },
  ])
  expect(t.server.resources.has(t.entryPath(id))).toBe(false)
})

it('cancels a removal when the calendar is switched during the DNS lookup', async () => {
  const secondCalendarPath = '/dav/calendars/anna/zweiter-kalender/'
  let lookupsUntilSwitch: number | undefined
  const t = await setup(
    {
      calendars: [
        { path: calendarPath, name: 'Familie' },
        { path: secondCalendarPath, name: 'Zweiter Kalender' },
      ],
    },
    {
      lookup: async () => {
        if (lookupsUntilSwitch !== undefined && --lookupsUntilSwitch === 0) {
          lookupsUntilSwitch = undefined
          const switched = await t.saveSettings({
            calendarUrl: `${t.server.origin}${secondCalendarPath}`,
            calendarName: 'Zweiter Kalender',
            leaveOldEntries: true,
          })
          expect(switched.statusCode).toBe(200)
        }
        return [{ address: '127.0.0.1', family: 4 }]
      },
    },
  )
  const id = await t.createTask()
  await t.enable()
  await t.sync()
  const oldPath = t.entryPath(id)
  expect(t.server.resources.get(oldPath)).toMatchObject({ etag: '"1"' })
  expect(
    (await t.api.send('PUT', `/api/tasks/${id}/status`, { status: 'erledigt' }))
      .statusCode,
  ).toBe(200)
  const before = t.server.requests.length
  lookupsUntilSwitch = 2 // After the probe, in the lookup for the DELETE.

  await t.sync()

  expect(lookupsUntilSwitch).toBeUndefined()
  expect(
    t.server.requests.slice(before).filter(({ method }) => method === 'DELETE'),
  ).toEqual([])
  expect(t.server.resources.get(oldPath)).toMatchObject({ etag: '"1"' })
})

it('cancels the ownership check (GET) when the calendar is switched during the DNS lookup', async () => {
  const secondCalendarPath = '/dav/calendars/anna/zweiter-kalender/'
  let lookupsUntilSwitch: number | undefined
  const t = await setup(
    {
      calendars: [
        { path: calendarPath, name: 'Familie' },
        { path: secondCalendarPath, name: 'Zweiter Kalender' },
      ],
    },
    {
      lookup: async () => {
        if (lookupsUntilSwitch !== undefined && --lookupsUntilSwitch === 0) {
          lookupsUntilSwitch = undefined
          const switched = await t.saveSettings({
            calendarUrl: `${t.server.origin}${secondCalendarPath}`,
            calendarName: 'Zweiter Kalender',
            leaveOldEntries: true,
          })
          expect(switched.statusCode).toBe(200)
        }
        return [{ address: '127.0.0.1', family: 4 }]
      },
    },
  )
  const id = await t.createTask()
  await t.enable()
  await t.sync()
  const oldPath = t.entryPath(id)
  expect(t.server.resources.get(oldPath)).toMatchObject({ etag: '"1"' })
  expect(
    (await t.api.send('PUT', `/api/tasks/${id}/status`, { status: 'erledigt' }))
      .statusCode,
  ).toBe(200)
  // Without a known ETag the removal first reads the entry (GET).
  t.sqlite
    .prepare('UPDATE calendar_entry SET etag = NULL WHERE task_id = ?')
    .run(id)
  const before = t.server.requests.length
  lookupsUntilSwitch = 2 // After the probe, in the lookup for the GET.

  await t.sync()

  expect(lookupsUntilSwitch).toBeUndefined()
  expect(t.server.requests.slice(before)).toMatchObject([
    { method: 'PROPFIND', path: calendarPath, depth: '0' },
  ])
  expect(t.server.requests.length - before).toBe(1)
  expect(t.server.resources.get(oldPath)).toMatchObject({ etag: '"1"' })
})

it('cancels the reachability check when syncing is switched off during its DNS lookup', async () => {
  let lookupsUntilOff: number | undefined
  const t = await setup(undefined, {
    lookup: async () => {
      if (lookupsUntilOff !== undefined && --lookupsUntilOff === 0) {
        lookupsUntilOff = undefined
        expect((await t.patchSettings({ enabled: false })).statusCode).toBe(200)
      }
      return [{ address: '127.0.0.1', family: 4 }]
    },
  })
  await t.enable()
  await t.sync()
  await t.createTask()
  const before = t.server.requests.length
  lookupsUntilOff = 1 // The lookup for the reachability check.

  await t.sync()

  expect(lookupsUntilOff).toBeUndefined()
  expect(t.server.requests.length - before).toBe(0)
})

it('checks an entry again when the daily listing gives no ETag for it', async () => {
  const t = await syncedAppointment()
  t.sqlite.exec('UPDATE calendar_settings SET last_sweep_at = NULL')
  t.server.failNext(
    { method: 'PROPFIND' },
    {
      status: 207,
      body: `<d:multistatus xmlns:d="DAV:">
        <d:response><d:href>${t.path}</d:href><d:propstat>
          <d:prop/><d:status>HTTP/1.1 200 OK</d:status>
        </d:propstat></d:response>
      </d:multistatus>`,
    },
  )
  const before = t.server.requests.length

  await t.sync()

  expect(t.server.requests.slice(before)).toMatchObject([
    { method: 'PROPFIND', path: calendarPath, depth: '1' },
    { method: 'PUT', path: t.path, ifNoneMatch: '*' },
    { method: 'GET', path: t.path },
    { method: 'PUT', path: t.path, ifMatch: '"1"' },
  ])
  expect(t.server.resources.get(t.path)).toMatchObject({ etag: '"2"' })
})

it('stops without sending requests when the stored calendar URL is invalid', async () => {
  const t = await setup()
  await t.enable()
  await t.sync()
  const before = t.server.requests.length
  t.sqlite
    .prepare("UPDATE calendar_settings SET calendar_url = 'kein link'")
    .run()

  await t.sync()

  expect(t.server.requests.slice(before)).toEqual([])
  expect(await t.status()).toMatchObject({
    state: 'stopped',
    error: 'password-unreadable',
    hasPassword: false,
    errorAt: '2026-11-28T11:00:00.000Z',
  })
})

it('stops on a rejected password, logs only safe details and resumes after testing the stored password', async () => {
  const t = await setup()
  await t.enable()
  await t.sync()
  t.server.failNext({ method: 'PUT' }, 401)

  const before = t.server.requests.length
  const id = await t.createTask()
  await t.sync()
  const path = t.entryPath(id)
  expect(t.server.requests.slice(before)).toMatchObject([
    { method: 'PROPFIND', path: calendarPath, depth: '0' },
    { method: 'PUT', path },
  ])
  expect(await t.status()).toMatchObject({
    state: 'stopped',
    error: 'auth-rejected',
  })
  expectSafeErrorLog(t.logs(), 'auth-rejected')

  const beforeImmediateSync = t.server.requests.length
  await t.sync()
  expect(t.server.requests.length - beforeImmediateSync).toBe(0)

  const beforeLaterSync = t.server.requests.length
  t.advance(3_600)
  await t.sync()
  expect(t.server.requests.length - beforeLaterSync).toBe(0)

  const result = await t.api.send('POST', '/api/calendar/test', {
    serverUrl: `${t.server.origin}/`,
    username: 'anna',
  })
  expect(result.statusCode).toBe(200)
  expect(result.json()).toEqual({
    ok: true,
    calendars: [
      {
        url: `${t.server.origin}/dav/calendars/anna/privat-kalender/`,
        name: 'Familie',
      },
    ],
  })
  await t.sync()
  expect(t.server.resources.get(path)?.body.split('\r\n')).toContain(
    'SUMMARY:Termin: Zahnarzt Kontrolle',
  )
})

it('resumes a stopped sync after testing the same typed password', async () => {
  const t = await setup()
  await t.enable()
  await t.sync()
  const id = await t.createTask()
  const path = t.entryPath(id)
  t.server.failNext({ method: 'PUT', path }, 401)
  await t.sync()
  expect(await t.status()).toMatchObject({
    state: 'stopped',
    error: 'auth-rejected',
  })

  const testConnection = (password: string) =>
    t.api.send('POST', '/api/calendar/test', {
      serverUrl: `${t.server.origin}/`,
      username: 'anna',
      password,
    })
  const rejected = await testConnection('falsch-2')
  expect(rejected.statusCode).toBe(200)
  expect(rejected.json()).toMatchObject({ ok: false, error: 'auth-rejected' })
  const before = t.server.requests.length
  await t.sync()
  expect(t.server.requests.slice(before)).toEqual([])
  expect(await t.status()).toMatchObject({
    state: 'stopped',
    error: 'auth-rejected',
  })

  const accepted = await testConnection('geheim-1')
  expect(accepted.statusCode).toBe(200)
  expect(accepted.json()).toMatchObject({ ok: true })
  await t.sync()
  expect(t.server.resources.has(path)).toBe(true)
  expect(await t.status()).toMatchObject({ state: 'ok', error: null })
})

it.each([
  { label: 'without retyping it', password: undefined },
  { label: 'by typing the same password', password: 'geheim-1' },
])(
  'clears the retry wait after testing the stored password $label',
  async ({ password }) => {
    const t = await setup()
    await t.enable()
    await t.sync()
    const id = await t.createTask()
    const path = t.entryPath(id)
    t.server.failNext({ method: 'PROPFIND' }, 'reset')
    await t.sync()
    expect(await t.status()).toMatchObject({
      state: 'pending',
      error: 'unreachable',
    })

    const response = await t.api.send('POST', '/api/calendar/test', {
      serverUrl: `${t.server.origin}/`,
      username: 'anna',
      password,
    })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({ ok: true })
    await t.sync()
    expect(t.server.resources.has(path)).toBe(true)
    expect(await t.status()).toMatchObject({ state: 'ok', error: null })
  },
)

it('backs off when the calendar is unreachable, logs only safe details and retries after a minute', async () => {
  const t = await setup()
  await t.enable()
  await t.sync()
  t.server.failNext({ method: 'PROPFIND' }, 'reset')

  const before = t.server.requests.length
  const id = await t.createTask()
  await t.sync()
  const path = t.entryPath(id)
  expect(t.server.requests.slice(before)).toMatchObject([
    { method: 'PROPFIND', path: calendarPath, depth: '0' },
  ])
  expect(await t.status()).toMatchObject({
    error: 'unreachable',
    state: 'pending',
  })
  expectSafeErrorLog(t.logs(), 'unreachable')

  const beforeImmediateSync = t.server.requests.length
  await t.sync()
  expect(t.server.requests.length - beforeImmediateSync).toBe(0)

  const beforeRetry = t.server.requests.length
  t.advance(61)
  await t.sync()
  expect(t.server.requests.slice(beforeRetry)).toMatchObject([
    { method: 'PROPFIND', path: calendarPath, depth: '0' },
    { method: 'PUT', path },
  ])
  expect(t.server.resources.has(path)).toBe(true)
  expect(await t.status()).toMatchObject({
    error: null,
    lastSuccessAt: '2026-11-28T11:01:01.000Z',
  })
})

it('keeps syncing past an unavailable entry after a successful write', async () => {
  const t = await setup()
  await t.enable()
  await t.sync() // Complete the sweep so the following round needs a probe.

  const first = await t.createTask()
  const second = await t.createTask(deadline)
  const third = await t.createTask({ ...appointment, title: 'Hörtest' })
  expect(first).toBeLessThan(second)
  expect(second).toBeLessThan(third)
  const firstPath = t.entryPath(first)
  const secondPath = t.entryPath(second)
  const thirdPath = t.entryPath(third)
  const before = t.server.requests.length
  t.server.failNext({ method: 'PUT', path: secondPath }, 503)

  await t.sync()

  expect(t.server.requests.slice(before)).toMatchObject([
    { method: 'PROPFIND', path: calendarPath, depth: '0' },
    { method: 'PUT', path: firstPath },
    { method: 'PUT', path: secondPath },
    { method: 'PUT', path: thirdPath },
  ])
  expect([...t.server.resources.keys()]).toEqual([firstPath, thirdPath])
  expect(t.entryRow(second)).toMatchObject({
    last_error_code: 'unreachable',
    failures: 1,
  })
  expect(await t.status()).toMatchObject({ state: 'pending', error: null })

  const beforeRetry = t.server.requests.length
  t.advance(59)
  await t.sync()
  expect(t.server.requests.slice(beforeRetry)).toEqual([])

  t.advance(2)
  await t.sync()
  expect(t.server.requests.slice(beforeRetry)).toMatchObject([
    { method: 'PROPFIND', path: calendarPath, depth: '0' },
    { method: 'PUT', path: secondPath },
  ])
  expect(t.server.resources.has(secondPath)).toBe(true)
  expect(t.entryRow(second)).toMatchObject({ last_error_code: null })
})

it('writes the second entry when the first PUT fails before any entry succeeds', async () => {
  const t = await setup()
  await t.enable()
  await t.sync()
  expect(t.server.requests).toMatchObject([
    { method: 'PROPFIND', path: calendarPath, depth: '1' },
  ])

  const first = await t.createTask()
  const second = await t.createTask(deadline)
  expect(first).toBeLessThan(second)
  const firstPath = t.entryPath(first)
  const secondPath = t.entryPath(second)
  const before = t.server.requests.length
  t.server.failNext({ method: 'PUT', path: firstPath }, 500)

  await t.sync()

  expect([...t.server.resources.keys()]).toEqual([secondPath])
  expect(await t.status()).toMatchObject({ state: 'pending', error: null })
  expect(t.entryRow(first)).toMatchObject({ last_error_code: 'unreachable' })
  expect(t.server.requests.slice(before)).toMatchObject([
    {
      method: 'PROPFIND',
      path: calendarPath,
      depth: '0',
      body: expect.stringContaining('<d:getetag/>'),
    },
    { method: 'PUT', path: firstPath },
    { method: 'PUT', path: secondPath },
  ])
})

it('ends the round after three failing entries in a row and shows the error', async () => {
  const t = await setup()
  await t.enable()
  await t.sync()
  const ids = [
    await t.createTask({ ...appointment, title: 'Erster' }),
    await t.createTask({ ...appointment, title: 'Zweiter' }),
    await t.createTask({ ...appointment, title: 'Dritter' }),
    await t.createTask({ ...appointment, title: 'Vierter' }),
  ]
  const before = t.server.requests.length
  for (const id of ids.slice(0, 3))
    t.server.failNext({ method: 'PUT', path: t.entryPath(id) }, 'reset')

  await t.sync()

  expect(t.server.requests.slice(before)).toMatchObject([
    { method: 'PROPFIND', path: calendarPath, depth: '0' },
    { method: 'PUT', path: t.entryPath(ids[0]!) },
    { method: 'PUT', path: t.entryPath(ids[1]!) },
    { method: 'PUT', path: t.entryPath(ids[2]!) },
  ])
  expect(t.server.resources.size).toBe(0)
  expect(
    t.sqlite
      .prepare(
        'SELECT task_id, last_error_code, retry_at FROM calendar_entry ORDER BY task_id',
      )
      .all(),
  ).toEqual(
    ids.slice(0, 3).map((id) => ({
      task_id: id,
      last_error_code: 'unreachable',
      retry_at: '2026-11-28T11:01:00.000Z',
    })),
  )
  expect(await t.status()).toMatchObject({
    state: 'pending',
    error: 'unreachable',
  })
})

it('writes a new entry before three entries whose previous errors can be retried', async () => {
  const t = await setup()
  const first = await t.createTask({ ...appointment, title: 'Erster' })
  const second = await t.createTask({ ...appointment, title: 'Zweiter' })
  const third = await t.createTask({ ...appointment, title: 'Dritter' })
  await t.enable()
  await t.sync()
  const markFailed = t.sqlite.prepare(`
    UPDATE calendar_entry SET failed_hash = content_hash, content_hash = NULL,
      last_error_code = 'unreachable', failures = 1, retry_at = '2026-11-28T10:59:00.000Z'
    WHERE task_id = ?
  `)
  for (const id of [first, second, third])
    expect(markFailed.run(id).changes).toBe(1)
  const fresh = await t.createTask({ ...appointment, title: 'Neuer Termin' })
  const before = t.server.requests.length

  await t.sync()

  expect(
    t.server.requests.slice(before).filter(({ method }) => method === 'PUT'),
  ).toMatchObject([
    { path: t.entryPath(fresh), ifNoneMatch: '*' },
    { path: t.entryPath(first), ifMatch: '"1"' },
    { path: t.entryPath(second), ifMatch: '"2"' },
    { path: t.entryPath(third), ifMatch: '"3"' },
  ])
})

it.each([
  { answer: 'reset', state: 'pending', error: 'unreachable' },
  { answer: 404, state: 'stopped', error: 'calendar-missing' },
  { answer: 401, state: 'stopped', error: 'auth-rejected' },
] as const)(
  'skips all writes when the reachability check returns $answer ($error)',
  async ({ answer, state, error }) => {
    const t = await setup()
    await t.enable()
    await t.sync()
    const id = await t.createTask()
    const before = t.server.requests.length
    t.server.failNext({ method: 'PROPFIND' }, answer)

    await t.sync()

    expect(t.server.requests.slice(before)).toMatchObject([
      { method: 'PROPFIND', path: calendarPath, depth: '0' },
    ])
    expect(t.server.resources.size).toBe(0)
    expect(t.entryRow(id)).toBeUndefined()
    expect(await t.status()).toMatchObject({ state, error })
  },
)

it('writes entries and records the sweep time even when the sweep fails', async () => {
  const t = await setup()
  await t.enable()
  await t.sync()
  t.sqlite.exec('UPDATE calendar_settings SET last_sweep_at = NULL')
  t.server.failNext({ method: 'PROPFIND', path: calendarPath }, 503)
  const id = await t.createTask()
  const path = t.entryPath(id)
  const before = t.server.requests.length

  await t.sync()

  expect(t.server.requests.slice(before)).toMatchObject([
    { method: 'PROPFIND', path: calendarPath, depth: '1' },
    { method: 'PROPFIND', path: calendarPath, depth: '0' },
    { method: 'PUT', path },
  ])
  expect(t.server.resources.has(path)).toBe(true)
  expect(
    t.sqlite
      .prepare('SELECT last_sweep_at FROM calendar_settings')
      .pluck()
      .get(),
  ).toBe('2026-11-28T11:00:00.000Z')
})

it('skips an unreadable href and processes the remaining sweep results', async () => {
  const t = await setup()
  await t.enable()
  await t.sync()
  t.sqlite.exec('UPDATE calendar_settings SET last_sweep_at = NULL')
  const key = t.installationKey()
  const orphanPath = `/dav/calendars/anna/privat-kalender/postfuchs-${key}-task-999999.ics`
  t.server.resources.set(orphanPath, {
    body: calendarFile(`task-999999-${key}@postfuchs`, 'Verwaister Termin'),
    etag: '"7"',
  })
  t.server.failNext(
    { method: 'PROPFIND' },
    {
      status: 207,
      body: `<d:multistatus xmlns:d="DAV:">
        <d:response><d:href>//a b/</d:href><d:status>HTTP/1.1 200 OK</d:status></d:response>
        <d:response><d:href>${orphanPath}</d:href><d:propstat>
          <d:prop><d:getetag>"7"</d:getetag></d:prop><d:status>HTTP/1.1 200 OK</d:status>
        </d:propstat></d:response>
      </d:multistatus>`,
    },
  )
  const path = t.entryPath(await t.createTask())
  const before = t.server.requests.length

  await t.sync()

  expect(t.server.requests.slice(before)).toMatchObject([
    { method: 'PROPFIND', path: calendarPath, depth: '1' },
    { method: 'GET', path: orphanPath },
    { method: 'DELETE', path: orphanPath, ifMatch: '"7"' },
    { method: 'PUT', path, ifNoneMatch: '*' },
  ])
  expect([...t.server.resources.keys()]).toEqual([path])
  expect(await t.status()).toMatchObject({ state: 'ok', error: null })
})

it('runs a manual sync during the wait when the calendar is unreachable', async () => {
  const t = await setup()
  await t.enable()
  await t.sync()
  const id = await t.createTask()
  const path = t.entryPath(id)
  t.server.failNext({ method: 'PROPFIND' }, 'reset')
  await t.sync()
  expect(await t.status()).toMatchObject({
    state: 'pending',
    error: 'unreachable',
  })
  expect(t.server.resources.has(path)).toBe(false)

  const before = t.server.requests.length
  const response = await t.api.send('POST', '/api/calendar/sync')
  expect(response.statusCode).toBe(202)
  await expect.poll(t.status, { interval: 20, timeout: 2_000 }).toMatchObject({
    state: 'ok',
    error: null,
    lastSuccessAt: '2026-11-28T11:00:00.000Z',
  })
  expect(t.server.requests.slice(before)).toMatchObject([
    { method: 'PROPFIND', path: calendarPath, depth: '0' },
    { method: 'PUT', path },
  ])
  expect(t.server.resources.has(path)).toBe(true)
})

it('keeps a manual sync stopped after the server rejects the password', async () => {
  const t = await setup()
  await t.enable()
  await t.sync()
  const id = await t.createTask()
  const path = t.entryPath(id)
  t.server.failNext({ method: 'PUT', path }, 401)
  await t.sync()
  expect(await t.status()).toMatchObject({
    state: 'stopped',
    error: 'auth-rejected',
  })

  const before = t.server.requests.length
  const response = await t.api.send('POST', '/api/calendar/sync')
  expect(response.statusCode).toBe(202)
  await t.sync()
  expect(t.server.requests.slice(before)).toEqual([])
  expect(t.server.resources.has(path)).toBe(false)
  expect(await t.status()).toMatchObject({
    state: 'stopped',
    error: 'auth-rejected',
  })
})

it('continues with other entries and stops retrying a refused entry after five attempts until it changes', async () => {
  const t = await setup()
  const first = await t.createTask()
  const second = await t.createTask(deadline)
  t.server.failNext({ method: 'PUT' }, 413)

  const beforeFirstAttempt = t.server.requests.length
  await t.enable()
  await t.sync()
  const firstPath = t.entryPath(first)
  const secondPath = t.entryPath(second)
  expect(t.server.requests.slice(beforeFirstAttempt)).toMatchObject([
    { method: 'PROPFIND', path: calendarPath, depth: '1' },
    { method: 'PUT', path: firstPath },
    { method: 'PUT', path: secondPath },
  ])
  expect([...t.server.resources.keys()]).toEqual([secondPath])
  expect(t.entryRow(first)).toMatchObject({
    last_error_code: 'entry-rejected',
    failures: 1,
  })
  expect(t.entryRow(second)).toMatchObject({ last_error_code: null })

  for (const [seconds, failures] of [
    [61, 2],
    [121, 3],
    [301, 4],
    [901, 5],
  ] as const) {
    const beforeDelay = t.server.requests.length
    t.advance(seconds - 2)
    await t.sync()
    expect(t.server.requests.length - beforeDelay).toBe(0)

    t.server.failNext({ method: 'PUT', path: firstPath }, 413)
    const beforeRetry = t.server.requests.length
    t.advance(2)
    await t.sync()
    expect(t.server.requests.slice(beforeRetry)).toMatchObject([
      { method: 'PROPFIND', path: calendarPath, depth: '0' },
      { method: 'PUT', path: firstPath },
    ])
    expect(t.entryRow(first)).toMatchObject({
      last_error_code: 'entry-rejected',
      failures,
    })
  }
  expect(await t.status()).toMatchObject({ failedCount: 1 })

  const beforeNextSync = t.server.requests.length
  await t.sync()
  expect(t.server.requests.length - beforeNextSync).toBe(0)

  const beforeNextDay = t.server.requests.length
  t.advance(86_400)
  await t.sync()
  expect(t.server.requests.slice(beforeNextDay)).toMatchObject([
    { method: 'PROPFIND', path: calendarPath, depth: '1' },
  ])

  const beforeRename = t.server.requests.length
  expect((await t.renameTask(first, 'Zahnarzt Nachkontrolle')).statusCode).toBe(
    200,
  )
  await t.sync()
  expect(t.server.requests.slice(beforeRename)).toMatchObject([
    { method: 'PROPFIND', path: calendarPath, depth: '0' },
    { method: 'PUT', path: firstPath },
  ])
  expect(t.server.resources.get(firstPath)?.body.split('\r\n')).toContain(
    'SUMMARY:Termin: Zahnarzt Nachkontrolle',
  )
  expect(await t.status()).toMatchObject({ failedCount: 0 })
})

it('recovers an existing event after losing its database record without duplicating it', async () => {
  const t = await syncedAppointment()
  t.sqlite.exec(
    'DELETE FROM calendar_entry; UPDATE calendar_settings SET last_sweep_at = NULL',
  )

  const before = t.server.requests.length
  expect((await t.renameTask(t.id, 'Zahnarzt Nachkontrolle')).statusCode).toBe(
    200,
  )
  await t.sync()

  expect(t.server.requests.slice(before)).toMatchObject([
    { method: 'PROPFIND', path: calendarPath, depth: '1' },
    { method: 'PUT', path: t.path, ifNoneMatch: '*' },
    { method: 'GET', path: t.path },
    { method: 'PUT', path: t.path, ifMatch: '"1"' },
  ])
  expect([...t.server.resources.keys()]).toEqual([t.path])
  expect(t.server.resources.get(t.path)?.body.split('\r\n')).toContain(
    'SUMMARY:Termin: Zahnarzt Nachkontrolle',
  )
  expect(t.entryRow(t.id)).toMatchObject({ etag: '"2"', last_error_code: null })
})

it('rewrites a previously synced event that the daily sweep finds missing', async () => {
  const t = await syncedAppointment()
  expect(t.server.resources.delete(t.path)).toBe(true)
  t.sqlite.prepare('UPDATE calendar_settings SET last_sweep_at = NULL').run()
  const before = t.server.requests.length

  await t.sync()

  expect(t.server.requests.slice(before)).toMatchObject([
    { method: 'PROPFIND', path: calendarPath, depth: '1' },
    { method: 'PUT', path: t.path, ifNoneMatch: '*' },
  ])
  const entry = t.server.resources.get(t.path)
  expect(entry).toMatchObject({ etag: '"2"' })
  expect(entry?.body.split('\r\n')).toContain(
    'SUMMARY:Termin: Zahnarzt Kontrolle',
  )
})

it('checks the UID and rewrites a previously synced event with a changed ETag', async () => {
  const t = await syncedAppointment()
  t.server.resources.set(t.path, {
    body: calendarFile(
      `task-${t.id}-${t.installationKey()}@postfuchs`,
      'Vom Kalender geändert',
    ),
    etag: '"42"',
  })
  t.sqlite.prepare('UPDATE calendar_settings SET last_sweep_at = NULL').run()
  const before = t.server.requests.length

  await t.sync()

  expect(t.server.requests.slice(before)).toMatchObject([
    { method: 'PROPFIND', path: calendarPath, depth: '1' },
    { method: 'PUT', path: t.path, ifNoneMatch: '*' },
    { method: 'GET', path: t.path },
    { method: 'PUT', path: t.path, ifMatch: '"42"' },
  ])
  const entry = t.server.resources.get(t.path)
  expect(entry).toMatchObject({ etag: '"2"' })
  expect(entry?.body.split('\r\n')).toContain(
    'SUMMARY:Termin: Zahnarzt Kontrolle',
  )
  expect(entry?.body).not.toContain('Vom Kalender geändert')
})

it('only writes the listed deadline when two letters of the same case share a detected task', async () => {
  const t = await setup()
  const secondLetter = t.createLetter('b'.repeat(64))
  const caseId = t.sqlite
    .prepare(`INSERT INTO "case" (title) VALUES ('Musterantrag') RETURNING id`)
    .pluck()
    .get()
  const setCase = t.sqlite.prepare(
    'UPDATE document SET case_id = ?, letter_date = ? WHERE id = ?',
  )
  setCase.run(caseId, '2026-11-01', t.documentId)
  setCase.run(caseId, '2026-11-20', secondLetter)
  const insert = t.sqlite
    .prepare<[number, string], number>(
      `
    INSERT INTO task (document_id, source, kind, title, due_on, status, created_at)
    VALUES (?, 'ki', 'frist', ?, '2026-12-15', 'offen', '2026-11-22T10:00:00.000Z')
    RETURNING id
  `,
    )
    .pluck()
  const first = insert.get(t.documentId, 'Antrag stellen')!
  const second = insert.get(secondLetter, 'An die Rückmeldung denken')!
  expect((await taskApi(t.api).detail(secondLetter)).tasks).toMatchObject([
    { id: second, listed: false, standsBehind: { taskId: first } },
  ])

  await t.enable()
  await t.sync()

  expect(
    t.server.requests.filter(({ method }) => method === 'PUT'),
  ).toMatchObject([
    {
      path: t.entryPath(first),
      body: expect.stringContaining('SUMMARY:Frist: Antrag stellen\r\n'),
    },
  ])
  expect(t.server.resources.has(t.entryPath(second))).toBe(false)
})

it('sweeps orphaned events and preserves unrelated files, other installations and foreign UIDs', async () => {
  const t = await setup()
  const id = await t.createTask()
  // Save while disabled so the fixture can be populated before the first sweep.
  expect((await t.saveSettings({ password: 'geheim-1' })).statusCode).toBe(200)
  const key = t.installationKey()
  const ownPath = t.entryPath(id)
  const orphanPath = `/dav/calendars/anna/privat-kalender/postfuchs-${key}-task-999999.ics`
  const holidayPath = '/dav/calendars/anna/privat-kalender/urlaub.ics'
  const otherPath = `/dav/calendars/anna/privat-kalender/postfuchs-0123456789abcdef-task-${id}.ics`
  const holiday = {
    body: calendarFile('urlaub@example', 'Urlaub'),
    etag: '"8"',
  }
  const other = {
    body: calendarFile(
      `task-${id}-0123456789abcdef@postfuchs`,
      'Andere Installation',
    ),
    etag: '"9"',
  }
  const foreign = {
    body: calendarFile('fremd@example', 'Fremder Termin'),
    etag: '"10"',
  }
  t.server.resources.set(orphanPath, {
    body: calendarFile(`task-999999-${key}@postfuchs`, 'Verwaister Termin'),
    etag: '"7"',
  })
  t.server.resources.set(holidayPath, holiday)
  t.server.resources.set(otherPath, other)
  t.server.resources.set(ownPath, foreign)

  expect((await t.patchSettings({ enabled: true })).statusCode).toBe(200)
  await t.sync()

  expect(
    t.server.requests.filter(({ method }) => method === 'DELETE'),
  ).toMatchObject([{ path: orphanPath, ifMatch: '"7"' }])
  expect(t.server.resources.has(orphanPath)).toBe(false)
  expect(t.server.resources.get(holidayPath)).toEqual(holiday)
  expect(t.server.resources.get(otherPath)).toEqual(other)
  expect(t.server.resources.get(ownPath)).toEqual(foreign)
  expect(t.entryRow(id)).toMatchObject({ last_error_code: 'foreign-entry' })
})

it('requires confirmation to switch calendars and leaves the old event in place', async () => {
  const secondCalendarPath = '/dav/calendars/anna/zweiter-kalender/'
  const t = await setup({
    calendars: [
      { path: calendarPath, name: 'Familie' },
      { path: secondCalendarPath, name: 'Zweiter Kalender' },
    ],
  })
  const id = await t.createTask()
  await t.enable()
  await t.sync()
  const oldPath = t.entryPath(id)
  expect(t.server.resources.get(oldPath)).toMatchObject({ etag: '"1"' })

  const update = {
    calendarUrl: `${t.server.origin}${secondCalendarPath}`,
    calendarName: 'Zweiter Kalender',
  }
  const refused = await t.saveSettings(update)
  expect(refused.statusCode).toBe(409)
  expect(refused.json()).toMatchObject({
    reason: 'old-entries',
    code: 'calendar-old-entries',
  })
  const beforeSwitch = t.server.requests.length
  expect(
    (await t.saveSettings({ ...update, leaveOldEntries: true })).statusCode,
  ).toBe(200)
  await t.sync()

  const newPath = `/dav/calendars/anna/zweiter-kalender/postfuchs-${t.installationKey()}-task-${id}.ics`
  expect([...t.server.resources.keys()]).toEqual([oldPath, newPath])
  const oldEntry = t.server.resources.get(oldPath)
  expect(oldEntry).toMatchObject({ etag: '"1"' })
  expect(oldEntry?.body.split('\r\n')).toContain(
    'SUMMARY:Termin: Zahnarzt Kontrolle',
  )
  expect(
    t.server.requests
      .slice(beforeSwitch)
      .filter(({ method }) => method === 'PUT' || method === 'DELETE'),
  ).toMatchObject([{ method: 'PUT', path: newPath }])
  expect(t.server.resources.get(newPath)?.body.split('\r\n')).toContain(
    'SUMMARY:Termin: Zahnarzt Kontrolle',
  )
})

it('uses the saved home network permission when testing a calendar connection', async () => {
  const t = await setup({ protocol: 'http' }, { classify: () => 'home' })
  expect((await t.patchSettings({ allowHomeNetwork: false })).statusCode).toBe(
    200,
  )
  const body = {
    serverUrl: `${t.server.origin}/`,
    username: 'anna',
    password: 'geheim-1',
  }

  const rejected = await t.api.send('POST', '/api/calendar/test', body)
  expect(rejected.statusCode).toBe(200)
  expect(rejected.json()).toEqual({ ok: false, error: 'address-not-allowed' })
  expect(
    t.server.requests.filter(
      ({ authorization }) => authorization !== undefined,
    ),
  ).toEqual([])

  expect((await t.patchSettings({ allowHomeNetwork: true })).statusCode).toBe(
    200,
  )
  const accepted = await t.api.send('POST', '/api/calendar/test', body)
  expect(accepted.statusCode).toBe(200)
  expect(accepted.json()).toMatchObject({ ok: true })
})

it('rejects a connection test carrying the old home network field before contacting the calendar', async () => {
  const t = await setup({ protocol: 'http' }, { classify: () => 'home' })
  expect((await t.patchSettings({ allowHomeNetwork: true })).statusCode).toBe(
    200,
  )

  const response = await t.api.send('POST', '/api/calendar/test', {
    serverUrl: `${t.server.origin}/`,
    username: 'anna',
    password: 'geheim-1',
    allowHomeNetwork: true,
  })
  expect(response.statusCode).toBe(409)
  expect(response.json()).toEqual({
    code: 'outdated-page',
    message: 'PostFuchs wurde aktualisiert. Bitte lade die Seite neu.',
  })
  expect(t.server.requests).toEqual([])
})

it('omits an untrusted sibling host from discovery and rejects it when saving', async () => {
  const siblingPath = '/dav/calendars/anna/anderer-host/'
  const t = await setup({
    extraHomeEntries: (port) => [
      {
        href: `https://other.caldav.example:${port}${siblingPath}`,
        name: 'Zweiter Kalender',
      },
    ],
  })
  const result = await t.api.send('POST', '/api/calendar/test', {
    serverUrl: `${t.server.origin}/`,
    username: 'anna',
    password: 'geheim-1',
  })
  expect(result.statusCode).toBe(200)
  expect(result.json()).toEqual({
    ok: true,
    calendars: [
      {
        url: `${t.server.origin}/dav/calendars/anna/privat-kalender/`,
        name: 'Familie',
      },
    ],
  })

  const refused = await t.saveSettings({
    calendarUrl: `https://other.caldav.example:${t.server.port}${siblingPath}`,
    calendarName: 'Zweiter Kalender',
    password: 'geheim-1',
  })
  expect(refused.statusCode).toBe(400)
  expect(refused.json()).toMatchObject({
    reason: 'address-invalid',
    code: 'calendar-address-invalid',
  })
  await t.sync()
  expect(
    t.server.requests.filter(
      ({ path, authorization }) =>
        path === siblingPath && authorization !== undefined,
    ),
  ).toEqual([])
})

it('only accepts a discovered iCloud calendar for the tested server and username', async () => {
  const siblingPath = '/dav/calendars/anna/anderer-host/'
  // Plain HTTP keeps the iCloud names on the local fixture, independent of its TLS certificate.
  const t = await setup(
    {
      protocol: 'http',
      extraHomeEntries: (port) => [
        {
          href: `http://p12-caldav.icloud.com:${port}${siblingPath}`,
          name: 'Zweiter Kalender',
        },
      ],
    },
    { classify: () => 'home' },
  )
  const serverUrl = `http://caldav.icloud.com:${t.server.port}/`
  const calendarUrl = `http://p12-caldav.icloud.com:${t.server.port}${siblingPath}`
  const credentials = {
    serverUrl,
    username: 'anna',
    password: 'geheim-1',
  }
  expect((await t.patchSettings({ allowHomeNetwork: true })).statusCode).toBe(
    200,
  )
  const result = await t.api.send('POST', '/api/calendar/test', credentials)
  expect(result.statusCode).toBe(200)
  expect(result.json()).toEqual({
    ok: true,
    calendars: [
      {
        url: `http://caldav.icloud.com:${t.server.port}/dav/calendars/anna/privat-kalender/`,
        name: 'Familie',
      },
      { url: calendarUrl, name: 'Zweiter Kalender' },
    ],
  })

  const update = {
    serverUrl,
    username: credentials.username,
    password: credentials.password,
    calendarUrl,
    calendarName: 'Zweiter Kalender',
  }
  const otherServer = await t.saveSettings({
    ...update,
    serverUrl: `http://p34-caldav.icloud.com:${t.server.port}/`,
  })
  expect(otherServer.statusCode).toBe(400)
  expect(otherServer.json()).toMatchObject({
    reason: 'address-invalid',
    code: 'calendar-address-invalid',
  })
  const otherUser = await t.saveSettings({
    ...update,
    username: 'anderes-testkonto',
  })
  expect(otherUser.statusCode).toBe(400)
  expect(otherUser.json()).toMatchObject({
    reason: 'address-invalid',
    code: 'calendar-address-invalid',
  })
  const saved = await t.saveSettings(update)
  expect(saved.statusCode).toBe(200)
  expect(saved.json()).toMatchObject({ calendarUrl, hasPassword: true })

  // The calendar stays, but the way to it changes: checked again.
  const keptForOtherUser = await t.saveSettings({
    ...update,
    username: 'anderes-testkonto',
    password: 'neu-3',
  })
  expect(keptForOtherUser.statusCode).toBe(400)
  expect(keptForOtherUser.json()).toMatchObject({
    reason: 'address-invalid',
    code: 'calendar-address-invalid',
  })
  const keptForOtherServer = await t.saveSettings({
    ...update,
    serverUrl: `http://p34-caldav.icloud.com:${t.server.port}/`,
    password: 'neu-3',
  })
  expect(keptForOtherServer.statusCode).toBe(400)
  expect(keptForOtherServer.json().code).toBe('calendar-address-invalid')
  const reminderOnly = await t.patchSettings({ reminderTerminDays: 2 })
  expect(reminderOnly.statusCode).toBe(200)
})

it('removes all owned events, keeps a foreign event and disables further syncing', async () => {
  const t = await setup()
  const first = await t.createTask()
  const second = await t.createTask(deadline)
  await t.enable()
  await t.sync()
  const holidayPath = '/dav/calendars/anna/privat-kalender/urlaub.ics'
  const holiday = {
    body: calendarFile('urlaub@example', 'Urlaub'),
    etag: '"8"',
  }
  t.server.resources.set(holidayPath, holiday)
  expect([...t.server.resources.keys()]).toEqual([
    t.entryPath(first),
    t.entryPath(second),
    holidayPath,
  ])

  const removed = await t.api.send('POST', '/api/calendar/remove-all')
  expect(removed.statusCode).toBe(202)
  expect(removed.json()).toMatchObject({ state: 'removing' })
  await expect
    .poll(async () => (await t.status()).state, {
      interval: 20,
      timeout: 1_000,
    })
    .not.toBe('removing')

  expect([...t.server.resources.entries()]).toEqual([[holidayPath, holiday]])
  expect(await t.status()).toMatchObject({ enabled: false })

  const before = t.server.requests.length
  await t.sync()
  expect(t.server.requests.length - before).toBe(0)
})

it('reports a failed sweep during removal and leaves the entries in place', async () => {
  const t = await syncedAppointment()
  const before = t.server.requests.length
  t.server.failNext({ method: 'PROPFIND' }, 503)

  const response = await t.api.send('POST', '/api/calendar/remove-all')
  expect(response.statusCode).toBe(202)
  await expect.poll(t.status, { interval: 20, timeout: 1_000 }).toMatchObject({
    state: 'off',
    enabled: false,
    error: 'unreachable',
  })
  expect(t.server.requests.slice(before)).toMatchObject([
    { method: 'PROPFIND', path: calendarPath, depth: '1' },
  ])
  expect([...t.server.resources.keys()]).toEqual([t.path])
  expect(t.sqlite.prepare('SELECT task_id FROM calendar_entry').all()).toEqual([
    { task_id: t.id },
  ])
})

it('reports a failed DELETE during removal and keeps exactly the failed entry', async () => {
  const t = await setup()
  const first = await t.createTask()
  const second = await t.createTask(deadline)
  await t.enable()
  const firstPath = t.entryPath(first)
  const secondPath = t.entryPath(second)
  await t.sync()
  expect([...t.server.resources.keys()]).toEqual([firstPath, secondPath])
  const before = t.server.requests.length
  t.server.failNext({ method: 'DELETE', path: firstPath }, 503)

  const response = await t.api.send('POST', '/api/calendar/remove-all')
  expect(response.statusCode).toBe(202)
  await expect.poll(t.status, { interval: 20, timeout: 1_000 }).toMatchObject({
    state: 'off',
    enabled: false,
    error: 'unreachable',
  })
  expect(t.server.requests.slice(before)).toMatchObject([
    { method: 'PROPFIND', path: calendarPath, depth: '1' },
    { method: 'DELETE', path: firstPath, ifMatch: '"1"' },
    { method: 'DELETE', path: secondPath, ifMatch: '"2"' },
  ])
  expect([...t.server.resources.keys()]).toEqual([firstPath])
  expect(
    t.sqlite
      .prepare('SELECT task_id, last_error_code FROM calendar_entry')
      .all(),
  ).toEqual([{ task_id: first, last_error_code: 'unreachable' }])
})

it('allows a task edit to finish promptly while an outbound calendar request hangs', async () => {
  const t = await setup()
  const id = await t.createTask()
  t.server.failNext({ method: 'PUT' }, 'hang')
  const before = t.server.requests.length
  await t.enable()
  let finished = false
  const syncing = t.sync().then(() => {
    finished = true
  })

  try {
    await expect
      .poll(
        () =>
          t.server.requests
            .slice(before)
            .some(
              ({ method, path }) =>
                method === 'PUT' && path === t.entryPath(id),
            ),
        { interval: 20, timeout: 2_000 },
      )
      .toBe(true)

    expect(finished).toBe(false)
    const started = performance.now()
    const response = await t.renameTask(id, 'Zahnarzt Nachkontrolle')
    expect(response.statusCode).toBe(200)
    expect(performance.now() - started).toBeLessThan(2_000)
    expect(finished).toBe(false)
  } finally {
    await t.close()
    await syncing
  }
})

it('does not record a sync error when shutdown aborts a pending write', async () => {
  const t = await setup()
  await t.enable()
  await t.sync()
  const id = await t.createTask()
  const path = t.entryPath(id)
  t.server.failNext({ method: 'PUT', path }, 'hang')
  const syncing = t.sync()
  try {
    await expect
      .poll(
        () =>
          t.server.requests.some(
            (request) => request.method === 'PUT' && request.path === path,
          ),
        { interval: 20, timeout: 2_000 },
      )
      .toBe(true)
  } finally {
    await t.close()
    await syncing
  }

  const reopened = t.openApp()
  await reopened.app.ready()
  expect(
    t.sqlite
      .prepare('SELECT last_error_code, retry_at FROM calendar_settings')
      .get(),
  ).toEqual({ last_error_code: null, retry_at: null })
})
