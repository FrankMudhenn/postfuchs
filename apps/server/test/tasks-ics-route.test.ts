import { createCalendarStore, entryUid } from '../src/caldav/store.js'
import { expect, it } from 'vitest'
import { openDatabase } from '../src/database.js'
import { loadConfig } from '../src/config.js'
import { tempEnvironment } from './fixtures.js'
import { notesApp } from './notes-fixture.js'
import { taskApi } from './tasks-fixture.js'

async function setup() {
  const t = await notesApp()
  t.setClock('2026-11-28T10:20:30.456Z')
  t.sqlite
    .prepare(
      `INSERT INTO calendar_settings (id, installation_key, updated_at)
       VALUES (1, '0123456789abcdef', '2026-11-28T10:20:30.456Z')`,
    )
    .run()
  return { ...t, ...taskApi(t.client) }
}

it('requires a session to download the calendar file of an existing task', async () => {
  const t = await setup()
  const id = await t.createTask({
    documentId: t.letter(),
    kind: 'frist',
    title: 'Unterlagen prüfen',
    dueOn: '2026-12-03',
  })
  const response = await t.app.inject(`/api/tasks/${id}/calendar.ics`)
  expect(response.statusCode).toBe(401)
  expect(response.json()).toEqual({
    code: 'sign-in-required',
    message: 'Bitte melde dich an.',
  })
})

it('rejects an unknown task', async () => {
  const t = await setup()
  const response = await t.client.send('GET', '/api/tasks/999/calendar.ics')
  expect(response.statusCode).toBe(404)
  expect(response.json()).toEqual({
    code: 'task-not-found',
    message: 'Die Aufgabe wurde nicht gefunden.',
  })
})

it.each([
  [
    'task',
    409,
    'Diese Aufgabe ist nicht offen. Bitte lade die Seite neu.',
    'task-not-open',
  ],
  ['letter', 404, 'Die Aufgabe wurde nicht gefunden.', 'task-not-found'],
] as const)(
  'rejects the deleted %s with %i',
  async (deleted, status, message, code) => {
    const t = await setup()
    const documentId = t.letter()
    const id = await t.createTask({
      documentId,
      kind: 'frist',
      title: 'Unterlagen prüfen',
      dueOn: '2026-12-03',
    })
    const { send } = t.client
    const removal =
      deleted === 'task'
        ? await send('DELETE', `/api/tasks/${id}`)
        : await send('POST', '/api/trash', { ids: [documentId] })
    expect(removal.statusCode).toBe(200)

    const response = await send('GET', `/api/tasks/${id}/calendar.ics`)
    expect(response.statusCode).toBe(status)
    expect(response.json()).toEqual({ message, code })
  },
)

it('returns 409 for a task without a date', async () => {
  const t = await setup()
  const id = await t.createTask({
    documentId: t.letter(),
    kind: 'frist',
    title: 'Unterlagen prüfen',
  })
  const response = await t.client.send('GET', `/api/tasks/${id}/calendar.ics`)
  expect(response.statusCode).toBe(409)
  expect(response.json()).toEqual({
    code: 'task-date-missing',
    message: 'Diese Aufgabe hat kein Datum.',
  })
})

it('downloads a calendar attachment using the task, letter and server clock', async () => {
  const t = await setup()
  const documentId = t.letter({
    senderName: 'Beispielstelle Fuchsbau',
    letterDate: '2026-11-27',
  })
  const id = await t.createTask({
    documentId,
    kind: 'termin',
    title: 'Unterlagen prüfen',
    dueOn: '2026-12-03',
    dueTime: '14:30',
    place: 'Übungsraum',
  })
  const response = await t.client.send('GET', `/api/tasks/${id}/calendar.ics`)
  expect(response.statusCode).toBe(200)
  expect(response.headers).toMatchObject({
    'content-type': 'text/calendar; charset=utf-8',
    'content-disposition': 'attachment; filename="postfuchs-aufgabe-1.ics"',
    'cache-control': 'no-store',
  })
  expect(response.body).toBe(`BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
PRODID:-//PostFuchs//Aufgaben//DE\r\n\
CALSCALE:GREGORIAN\r\n\
BEGIN:VEVENT\r\n\
UID:task-1-0123456789abcdef@postfuchs\r\n\
DTSTAMP:20261128T102030Z\r\n\
DTSTART:20261203T133000Z\r\n\
DTEND:20261203T143000Z\r\n\
SUMMARY:Termin: Unterlagen prüfen\r\n\
LOCATION:Übungsraum\r\n\
DESCRIPTION:Brief von Beispielstelle Fuchsbau vom 27.11.2026\r\n\
BEGIN:VALARM\r\n\
ACTION:DISPLAY\r\n\
DESCRIPTION:Termin: Unterlagen prüfen\r\n\
TRIGGER:-P1D\r\n\
END:VALARM\r\n\
END:VEVENT\r\n\
END:VCALENDAR\r\n`)
})

it.each([
  {
    source: 'scan',
    description: 'with the sender, date and location',
    file: `BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
PRODID:-//PostFuchs//Aufgaben//DE\r\n\
CALSCALE:GREGORIAN\r\n\
BEGIN:VEVENT\r\n\
UID:task-1-0123456789abcdef@postfuchs\r\n\
DTSTAMP:20261128T102030Z\r\n\
DTSTART:20261203T133000Z\r\n\
DTEND:20261203T143000Z\r\n\
SUMMARY:Appointment: Unterlagen prüfen\r\n\
LOCATION:Musterraum\r\n\
DESCRIPTION:Letter from Otter Pegelwerk dated 27 Nov 2026\r\n\
BEGIN:VALARM\r\n\
ACTION:DISPLAY\r\n\
DESCRIPTION:Appointment: Unterlagen prüfen\r\n\
TRIGGER:-P1D\r\n\
END:VALARM\r\n\
END:VEVENT\r\n\
END:VCALENDAR\r\n`,
  },
  {
    source: 'privat',
    description: 'without the sender, date and location',
    file: `BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
PRODID:-//PostFuchs//Aufgaben//DE\r\n\
CALSCALE:GREGORIAN\r\n\
BEGIN:VEVENT\r\n\
UID:task-1-0123456789abcdef@postfuchs\r\n\
DTSTAMP:20261128T102030Z\r\n\
DTSTART:20261203T133000Z\r\n\
DTEND:20261203T143000Z\r\n\
SUMMARY:Appointment: Unterlagen prüfen\r\n\
BEGIN:VALARM\r\n\
ACTION:DISPLAY\r\n\
DESCRIPTION:Appointment: Unterlagen prüfen\r\n\
TRIGGER:-P1D\r\n\
END:VALARM\r\n\
END:VEVENT\r\n\
END:VCALENDAR\r\n`,
  },
] as const)(
  'downloads an English calendar file $description',
  async ({ source, file }) => {
    const t = await setup()
    const documentId = t.letter({
      source,
      senderName: 'Otter Pegelwerk',
      letterDate: '2026-11-27',
    })
    const id = await t.createTask({
      documentId,
      kind: 'termin',
      title: 'Unterlagen prüfen',
      dueOn: '2026-12-03',
      dueTime: '14:30',
      place: 'Musterraum',
    })
    const url = `/api/tasks/${id}/calendar.ics`
    expect((await t.client.send('GET', url)).body).toContain(
      'SUMMARY:Termin: Unterlagen prüfen\r\n',
    )
    expect(
      (
        await t.client.send('PUT', '/api/settings/household', {
          language: 'en',
        })
      ).statusCode,
    ).toBe(200)
    const response = await t.client.send('GET', url)
    expect(response.statusCode).toBe(200)
    expect(response.body).toBe(file)
  },
)

it('exports a private letter follow-up without sender, letter date and note (#151)', async () => {
  const t = await setup()
  const caseId = t.newCase('Unterlagen', 'Beispielstelle Fuchsbau')
  const documentId = t.letter({
    source: 'privat',
    caseId,
    letterDate: '2026-11-22',
  })
  t.sqlite
    .prepare(
      `UPDATE document SET sender_id = NULL,
    uncertain_fields = '["letter_date"]', letter_date_from_arrival = 1 WHERE id = ?`,
    )
    .run(documentId)
  const noteId = await t.addNote({
    documentId,
    text: 'Vertrauliche Notiz',
    followUp: { on: '2026-12-03' },
  })
  const id = t.sqlite
    .prepare<[number], number>('SELECT id FROM task WHERE note_id = ?')
    .pluck()
    .get(noteId)
  const response = await t.client.send('GET', `/api/tasks/${id}/calendar.ics`)
  expect(response.statusCode).toBe(200)
  expect(response.body).toBe(`BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
PRODID:-//PostFuchs//Aufgaben//DE\r\n\
CALSCALE:GREGORIAN\r\n\
BEGIN:VEVENT\r\n\
UID:task-1-0123456789abcdef@postfuchs\r\n\
DTSTAMP:20261128T102030Z\r\n\
DTSTART;VALUE=DATE:20261203\r\n\
DTEND;VALUE=DATE:20261204\r\n\
SUMMARY:Wiedervorlage\r\n\
BEGIN:VALARM\r\n\
ACTION:DISPLAY\r\n\
DESCRIPTION:Wiedervorlage\r\n\
TRIGGER:-PT15H\r\n\
END:VALARM\r\n\
END:VEVENT\r\n\
END:VCALENDAR\r\n`)
})

it('writes German for a stored language this version does not know, and English dates unmistakably', async () => {
  const t = await setup()
  const documentId = t.letter({
    senderName: 'Otter Pegelwerk',
    letterDate: '2027-01-05',
  })
  const id = await t.createTask({
    documentId,
    kind: 'frist',
    title: 'Antwort schicken',
    dueOn: '2027-01-20',
  })
  const url = `/api/tasks/${id}/calendar.ics`
  t.sqlite
    .prepare("INSERT INTO household_settings (id, language) VALUES (1, 'fr')")
    .run()
  const fallback = (await t.client.send('GET', url)).body.split('\r\n')
  expect(fallback).toEqual(
    expect.arrayContaining([
      'SUMMARY:Frist: Antwort schicken',
      'DESCRIPTION:Brief von Otter Pegelwerk vom 05.01.2027',
    ]),
  )

  t.sqlite.prepare("UPDATE household_settings SET language = 'en'").run()
  const english = (await t.client.send('GET', url)).body.split('\r\n')
  expect(english).toEqual(
    expect.arrayContaining([
      'SUMMARY:Deadline: Antwort schicken',
      'DESCRIPTION:Letter from Otter Pegelwerk dated 5 Jan 2027',
    ]),
  )
})

it('rejects the old calendar link after a dated appointment was completed', async () => {
  const t = await notesApp()
  const documentId = t.letter()
  const api = taskApi(t.client)
  const id = await api.createTask({
    documentId,
    kind: 'termin',
    title: 'Unterlagen prüfen',
    dueOn: '2026-12-05',
    dueTime: '13:00',
  })
  const url = `/api/tasks/${id}/calendar.ics`
  expect((await t.client.send('GET', url)).statusCode).toBe(200)
  const completed = await t.client.send('PUT', `/api/tasks/${id}/status`, {
    status: 'erledigt',
  })
  expect(completed.statusCode, completed.body).toBe(200)
  expect((await api.detail(documentId)).tasks).toMatchObject([
    { state: 'erledigt' },
  ])

  const stale = await t.client.send('GET', url)
  expect({
    status: stale.statusCode,
    hasReminder: stale.body.includes('BEGIN:VALARM'),
  }).toEqual({ status: 409, hasReminder: false })
})

it('returns 409 after marking a dated task as not needed', async () => {
  const t = await setup()
  const id = await t.createTask({
    documentId: t.letter(),
    kind: 'frist',
    title: 'Unterlagen prüfen',
    dueOn: '2026-12-03',
  })
  const updated = await t.client.send('PUT', `/api/tasks/${id}/status`, {
    status: 'nicht_noetig',
  })
  expect(updated.statusCode, updated.body).toBe(200)

  const response = await t.client.send('GET', `/api/tasks/${id}/calendar.ics`)
  expect(response.statusCode).toBe(409)
  expect(response.json()).toEqual({
    code: 'task-not-open',
    message: 'Diese Aufgabe ist nicht offen. Bitte lade die Seite neu.',
  })
})

it('exports a deferred task while it is open', async () => {
  const t = await setup()
  const id = await t.createTask({
    documentId: t.letter(),
    kind: 'frist',
    title: 'Unterlagen prüfen',
    dueOn: '2026-12-31',
  })
  const deferred = await t.client.send('POST', '/api/tasks/defer', {
    ids: [id],
    until: '2026-12-03',
    deadlineCleared: false,
    reason: null,
  })
  expect(deferred.statusCode, deferred.body).toBe(200)

  const response = await t.client.send('GET', `/api/tasks/${id}/calendar.ics`)
  expect(response.statusCode).toBe(200)
  expect(response.body).toContain('DTSTART;VALUE=DATE:20261231\r\n')
})

it('gives task 42 a different UID in each installation', async () => {
  const uids = []
  for (let installation = 0; installation < 2; installation++) {
    const t = await notesApp()
    // Start each independent database at the same task number.
    t.sqlite
      .prepare("UPDATE sqlite_sequence SET seq = 41 WHERE name = 'task'")
      .run()
    const id = await taskApi(t.client).createTask({
      documentId: t.letter(),
      kind: 'frist',
      title: 'Unterlagen einreichen',
      dueOn: '2026-12-05',
    })
    expect(id).toBe(42)

    const response = await t.client.send('GET', '/api/tasks/42/calendar.ics')
    expect(response.statusCode, response.body).toBe(200)
    const uid = /^UID:([^\r\n]+)/mu.exec(response.body)?.[1]
    expect(uid).toBeTruthy()
    expect.soft(uid).toMatch(/^task-42-[0-9a-f]{16}@postfuchs$/u)
    uids.push(uid)
  }

  expect(new Set(uids).size, uids.join(', ')).toBe(2)
})

it('keeps the UID of a task after reopening the database', async () => {
  const { dataDir } = loadConfig(tempEnvironment())
  const uidIn = (sqlite: ReturnType<typeof openDatabase>['sqlite']) =>
    entryUid(
      createCalendarStore(sqlite).ensureSettings(
        new Date('2026-11-28T10:20:30.456Z'),
      ).installationKey,
      42,
    )
  const first = openDatabase(dataDir).sqlite
  let uid: string
  try {
    uid = uidIn(first)
    expect(uid).toMatch(/^task-42-[0-9a-f]{16}@postfuchs$/u)
  } finally {
    first.close()
  }
  const reopened = openDatabase(dataDir).sqlite
  try {
    expect(uidIn(reopened)).toBe(uid)
  } finally {
    reopened.close()
  }
})

it('exports only the title and time of a private letter appointment, no sender, letter date or place (#151)', async () => {
  const t = await setup()
  const documentId = t.letter({
    source: 'privat',
    senderName: 'Praxis Musterau',
    letterDate: '2026-11-27',
  })
  const id = await t.createTask({
    documentId,
    kind: 'termin',
    title: 'Vorsorgetermin wahrnehmen',
    dueOn: '2026-12-03',
    dueTime: '14:30',
    place: 'Musterweg 1',
  })
  const response = await t.client.send('GET', `/api/tasks/${id}/calendar.ics`)
  expect(response.statusCode).toBe(200)
  expect(response.body).toBe(`BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
PRODID:-//PostFuchs//Aufgaben//DE\r\n\
CALSCALE:GREGORIAN\r\n\
BEGIN:VEVENT\r\n\
UID:task-1-0123456789abcdef@postfuchs\r\n\
DTSTAMP:20261128T102030Z\r\n\
DTSTART:20261203T133000Z\r\n\
DTEND:20261203T143000Z\r\n\
SUMMARY:Termin: Vorsorgetermin wahrnehmen\r\n\
BEGIN:VALARM\r\n\
ACTION:DISPLAY\r\n\
DESCRIPTION:Termin: Vorsorgetermin wahrnehmen\r\n\
TRIGGER:-P1D\r\n\
END:VALARM\r\n\
END:VEVENT\r\n\
END:VCALENDAR\r\n`)
  expect(response.body).not.toContain('Praxis Musterau')
  expect(response.body).not.toContain('Musterweg')
  expect(response.body).not.toContain('27.11.2026')
})
