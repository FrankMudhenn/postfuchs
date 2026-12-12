import type { HistoryEvent } from '@postfuchs/shared'
import { expect, it } from 'vitest'
import { letters } from './letters/letters.js'
import { notesApp } from './notes-fixture.js'
import { analysisTasksApp, taskApi } from './tasks-fixture.js'

async function setup() {
  const t = await notesApp()
  t.setClock('2026-11-23T11:00:00.000Z')
  return { ...t, ...taskApi(t.client), documentId: t.letter() }
}

it('requires a signed-in account for task creation', async () => {
  const t = await setup()
  const response = await t.app.inject({
    method: 'POST',
    url: '/api/tasks',
    payload: {
      documentId: t.documentId,
      kind: 'frist',
      title: 'Antwort schicken',
    },
  })
  expect(response.statusCode).toBe(401)
})

it.each([
  { label: 'an empty title', input: { title: '' } },
  { label: 'an invalid time', input: { dueTime: '25:00' } },
  { label: 'a follow-up without a date', input: { kind: 'wiedervorlage' } },
  { label: 'an unknown kind', input: { kind: 'unbekannt' } },
])('rejects $label', async ({ input }) => {
  const t = await setup()
  const response = await t.client.send('POST', '/api/tasks', {
    documentId: t.documentId,
    kind: 'frist',
    title: 'Antwort schicken',
    ...input,
  })
  expect(response.statusCode, response.body).toBe(400)
})

it('accepts a past deadline, rejects a past follow-up and dates over ten years ahead', async () => {
  const t = await setup()
  const body = { documentId: t.documentId, title: 'Antwort schicken' }
  const pastFollowUp = await t.client.send('POST', '/api/tasks', {
    ...body,
    kind: 'wiedervorlage',
    dueOn: '2026-11-01',
  })
  expect(pastFollowUp.statusCode, pastFollowUp.body).toBe(400)
  expect(pastFollowUp.json()).toEqual({
    code: 'follow-up-past',
    message: 'Die Wiedervorlage darf nicht in der Vergangenheit liegen.',
  })
  const id = await t.createTask({ ...body, kind: 'frist', dueOn: '2026-11-01' })
  expect((await t.detail(t.documentId)).tasks).toMatchObject([
    { id, kind: 'frist', dueOn: '2026-11-01' },
  ])
  const far = await t.client.send('POST', '/api/tasks', {
    ...body,
    kind: 'frist',
    dueOn: '2037-06-01',
  })
  expect(far.statusCode, far.body).toBe(400)
  expect(far.json()).toEqual({
    code: 'task-date-far',
    message: 'Das Datum darf höchstens zehn Jahre in der Zukunft liegen.',
  })
})

it.each([
  { tab: 'stale', status: 409, title: 'Unterlagen prüfen' },
  { tab: 'current', status: 200, title: 'Unterlagen einreichen' },
])(
  'preserves the corrected deadline when the $tab tab saves a title change',
  async ({ tab, status, title }) => {
    const t = await notesApp()
    const api = taskApi(t.client)
    const documentId = t.letter()
    const task = {
      kind: 'frist',
      title: 'Unterlagen prüfen',
      dueOn: '2026-12-10',
      dueTime: null,
      place: null,
    }
    const taskId = await api.createTask({ documentId, ...task })
    const path = `/api/tasks/${taskId}`

    t.setClock('2026-11-22T11:01:00.000Z')
    const corrected = { ...task, dueOn: '2026-12-05' }
    const correctedDeadline = await t.client.send('PUT', path, corrected)
    expect(correctedDeadline.statusCode, correctedDeadline.body).toBe(200)
    expect((await api.detail(documentId)).tasks).toMatchObject([
      { id: taskId, dueOn: '2026-12-05' },
    ])

    t.setClock('2026-11-22T11:02:00.000Z')
    const seen = tab === 'stale' ? task : corrected
    const saved = await t.client.send('PUT', path, {
      ...seen,
      title: 'Unterlagen einreichen',
      seen,
    })
    expect(saved.statusCode, saved.body).toBe(status)
    if (tab === 'stale')
      expect(saved.json()).toEqual({
        code: 'seen-changed',
        messageCode: 'task-changed',
        message:
          'Die Aufgabe wurde inzwischen geändert. Bitte prüfe die Angaben und versuche es noch einmal.',
      })
    expect((await api.detail(documentId)).tasks).toMatchObject([
      { id: taskId, dueOn: '2026-12-05', title },
    ])
  },
)

it('keeps a rescheduled follow-up open until the current task version is confirmed', async () => {
  const t = await setup()
  const { documentId } = t
  const { send } = t.client
  t.setClock('2026-12-01T11:00:00.000Z')
  const noteId = await t.addNote({
    documentId,
    text: 'Antwort abwarten.',
    followUp: { on: '2026-12-01' },
  })
  const [before] = (await t.payments()).tasks
  expect(before).toMatchObject({
    id: 1,
    version: '1:2026-12-01T11:00:00.000Z:2026-12-01:',
    dueOn: '2026-12-01',
    state: 'offen',
  })
  const statusPath = `/api/tasks/${before!.id}/status`
  const followUpPath = `/api/notes/${noteId}/follow-up`

  t.setClock('2026-12-01T11:01:00.000Z')
  const completed = await send('POST', `${followUpPath}/done`, {
    seen: { on: '2026-12-01', version: before!.version },
  })
  expect(completed.statusCode, completed.body).toBe(200)
  t.setClock('2026-12-01T11:02:00.000Z')
  const rescheduled = await send('PUT', followUpPath, { on: '2026-12-15' })
  expect(rescheduled.statusCode, rescheduled.body).toBe(200)

  t.setClock('2026-12-01T11:03:00.000Z')
  const stale = await send('PUT', statusPath, {
    status: 'erledigt',
    seen: { version: before!.version },
  })
  expect(stale.statusCode, stale.body).toBe(409)
  expect(stale.json()).toEqual({
    code: 'seen-changed',
    messageCode: 'task-changed',
    message:
      'Die Aufgabe wurde inzwischen geändert. Bitte prüfe die Angaben und versuche es noch einmal.',
  })
  const [after] = (await t.detail(documentId)).tasks
  expect(after).toMatchObject({
    id: 1,
    version: '1:2026-12-01T11:02:00.000Z:2026-12-15:',
    dueOn: '2026-12-15',
    state: 'offen',
    doneAt: null,
  })
  expect(
    (await t.history(documentId)).entries.map(({ text }) => text),
  ).not.toContain('Wiedervorlage vom 15.12.2026 erledigt.')

  const current = await send('PUT', statusPath, {
    status: 'erledigt',
    seen: { version: after!.version },
  })
  expect(current.statusCode, current.body).toBe(200)
  expect((await t.detail(documentId)).tasks).toMatchObject([
    {
      id: 1,
      dueOn: '2026-12-15',
      state: 'erledigt',
      doneAt: '2026-12-01T11:03:00.000Z',
    },
  ])
  expect(
    (await t.history(documentId)).entries.map(({ text }) => text),
  ).toContain('Wiedervorlage vom 15.12.2026 erledigt.')
})

it('records creation, changes, status transitions and deletion in the letter history', async () => {
  const t = await setup()
  const { documentId } = t
  const { send } = t.client
  const body = {
    kind: 'frist',
    title: 'Kündigung schicken',
    dueOn: '2026-12-10',
  }
  const id = await t.createTask({ documentId, ...body })
  const path = `/api/tasks/${id}`
  const checkHistory = async (text: string, event: HistoryEvent) => {
    expect((await t.history(documentId)).entries).toContainEqual(
      expect.objectContaining({
        kind: 'aufgabe',
        text,
        event,
        relatedTaskId: id,
        relatedNoteId: null,
      }),
    )
  }
  await checkHistory('Frist „Kündigung schicken“ (10.12.2026) angelegt.', {
    event: 'task-created',
    params: {
      taskKind: 'frist',
      title: 'Kündigung schicken',
      dueOn: '2026-12-10',
    },
  })

  expect(
    (await send('PUT', path, { ...body, dueOn: '2026-12-15' })).statusCode,
  ).toBe(200)
  expect((await t.detail(documentId)).tasks).toMatchObject([
    { id, dueOn: '2026-12-15', changedByUser: true },
  ])
  await checkHistory(
    'Frist „Kündigung schicken“ (15.12.2026) geändert. Datum: 10.12.2026 → 15.12.2026.',
    {
      event: 'task-changed',
      params: {
        taskKind: 'frist',
        title: 'Kündigung schicken',
        dueOn: '2026-12-15',
        dateChange: { from: '2026-12-10', to: '2026-12-15' },
        fromBacklog: false,
      },
    },
  )

  const done = { status: 'erledigt' }
  expect((await send('PUT', `${path}/status`, done)).statusCode).toBe(200)
  await checkHistory('Frist „Kündigung schicken“ (15.12.2026) erledigt.', {
    event: 'task-status',
    params: {
      taskKind: 'frist',
      title: 'Kündigung schicken',
      dueOn: '2026-12-15',
      status: 'done',
    },
  })
  expect((await t.detail(documentId)).tasks).toMatchObject([
    { id, state: 'erledigt', doneAt: '2026-11-23T11:00:00.000Z' },
  ])
  expect((await t.documents('?q=Erkannter')).items).toMatchObject([
    { id: documentId },
  ])
  expect(await t.documents('?q=Kündigung')).toMatchObject({
    items: [],
    total: 0,
  })
  expect((await send('PUT', `${path}/status`, done)).statusCode).toBe(409)

  expect(
    (await send('PUT', `${path}/status`, { status: 'nicht_noetig' }))
      .statusCode,
  ).toBe(200)
  await checkHistory(
    'Frist „Kündigung schicken“ (15.12.2026) als „nicht nötig“ markiert.',
    {
      event: 'task-status',
      params: {
        taskKind: 'frist',
        title: 'Kündigung schicken',
        dueOn: '2026-12-15',
        status: 'not-needed',
      },
    },
  )
  expect((await t.detail(documentId)).tasks).toMatchObject([
    { id, state: 'nicht_noetig' },
  ])

  expect(
    (await send('PUT', `${path}/status`, { status: 'offen' })).statusCode,
  ).toBe(200)
  await checkHistory(
    'Frist „Kündigung schicken“ (15.12.2026) wieder geöffnet.',
    {
      event: 'task-status',
      params: {
        taskKind: 'frist',
        title: 'Kündigung schicken',
        dueOn: '2026-12-15',
        status: 'reopened',
      },
    },
  )
  expect((await t.detail(documentId)).tasks).toMatchObject([
    { id, state: 'offen', doneAt: null },
  ])

  expect((await send('DELETE', path)).statusCode).toBe(200)
  await checkHistory('Frist „Kündigung schicken“ (15.12.2026) gelöscht.', {
    event: 'task-deleted',
    params: {
      taskKind: 'frist',
      title: 'Kündigung schicken',
      dueOn: '2026-12-15',
    },
  })
  expect((await t.detail(documentId)).tasks).toEqual([])
  expect((await send('DELETE', path)).statusCode).toBe(404)
})

it('records a note follow-up against its note and removes it when the note is deleted', async () => {
  const t = await setup()
  const { documentId } = t
  const { send } = t.client
  const noteId = await t.addNote({
    documentId,
    text: 'Rückruf abwarten',
    followUp: { on: '2026-11-25' },
  })
  const id = t.sqlite
    .prepare<[number], number>('SELECT id FROM task WHERE note_id = ?')
    .pluck()
    .get(noteId)
  expect(id).toEqual(expect.any(Number))

  const change = await send('PUT', `/api/tasks/${id}`, {
    kind: 'wiedervorlage',
    title: 'Rückruf abwarten',
    dueOn: '2026-11-27',
  })
  expect(change.statusCode, change.body).toBe(409)
  expect(change.json()).toEqual({
    code: 'task-from-note',
    message: 'Diese Wiedervorlage änderst du an ihrer Notiz im Verlauf.',
  })
  const done = await send('PUT', `/api/tasks/${id}/status`, {
    status: 'erledigt',
  })
  expect(done.statusCode, done.body).toBe(200)
  expect((await t.history(documentId)).entries).toContainEqual(
    expect.objectContaining({
      kind: 'wiedervorlage',
      text: 'Wiedervorlage vom 25.11.2026 erledigt.',
      event: {
        event: 'follow-up-status',
        params: { day: '2026-11-25', status: 'done' },
      },
      relatedNoteId: noteId,
    }),
  )
  expect((await send('DELETE', `/api/notes/${noteId}`)).statusCode).toBe(200)
  expect(
    t.sqlite
      .prepare('SELECT count(*) FROM task WHERE note_id = ?')
      .pluck()
      .get(noteId),
  ).toBe(0)
})

it('records the removal of a note follow-up in the letter history', async () => {
  const t = await setup()
  const { documentId } = t
  const noteId = await t.addNote({
    documentId,
    text: 'Auf die Antwort warten.',
    followUp: { on: '2026-12-15' },
  })
  const taskId = t.sqlite
    .prepare<[number], number>('SELECT id FROM task WHERE note_id = ?')
    .pluck()
    .get(noteId)
  expect(taskId).toBeTypeOf('number')
  const response = await t.client.send('DELETE', `/api/tasks/${taskId}`)
  expect(response.statusCode).toBe(200)
  expect((await t.history(documentId)).entries).toMatchObject([
    {
      kind: 'wiedervorlage',
      text: 'Wiedervorlage vom 15.12.2026 entfernt.',
      event: { event: 'follow-up-deleted', params: { day: '2026-12-15' } },
      relatedNoteId: noteId,
    },
    { kind: 'notiz', text: 'Auf die Antwort warten.', event: null },
  ])
})

it('does not send a manual task title to the provider on re-analysis', async () => {
  const t = await analysisTasksApp()
  const { id } = t.seed(letters.info)
  await t.runAnalysis(id, letters.info.expected, [])
  await t.createTask({
    documentId: id,
    kind: 'frist',
    title: 'Geheimwort Zebra',
  })
  await t.runAnalysis(id, letters.info.expected, [], true)

  expect(t.fake.calls).toHaveLength(2)
  const sent = JSON.stringify(t.fake.calls[1]!.body)
  expect(sent).not.toContain('Zebra')
  const pdf = Buffer.from(
    sent.match(/"(JVBER[A-Za-z0-9+/=]+)"/u)?.[1] ?? '',
    'base64',
  ).toString('latin1')
  expect(pdf).toContain('%PDF')
  expect(pdf).not.toContain('Zebra')
})

it('marks tasks of a private letter as private, those of a scanned one not (#151)', async () => {
  const t = await setup()
  const privateLetter = t.letter({ source: 'privat' })
  for (const documentId of [t.documentId, privateLetter])
    await t.createTask({
      documentId,
      kind: 'frist',
      title: 'Antwort schicken',
      dueOn: '2026-12-03',
    })
  expect((await t.detail(t.documentId)).tasks).toMatchObject([
    { title: 'Antwort schicken', letterPrivate: false },
  ])
  expect((await t.detail(privateLetter)).tasks).toMatchObject([
    { title: 'Antwort schicken', letterPrivate: true },
  ])
})
