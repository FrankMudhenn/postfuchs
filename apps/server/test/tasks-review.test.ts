// Re-analysis of tasks (#104): re-analysis after a ticked-off task,
// a kind read differently, a kind the user changed, chains of reminders,
// and the clock of the letter view.
import { expect, it } from 'vitest'
import { letters } from './letters/letters.js'
import { notesApp } from './notes-fixture.js'
import { analysisTasksApp, taskApi, taskReading } from './tasks-fixture.js'

type App = Awaited<ReturnType<typeof analysisTasksApp>>

async function analysedLetter(
  t: App,
  readings: ReturnType<typeof taskReading>[],
) {
  const { id } = t.seed({ lines: ['Erfundener Bescheid mit Fristen.'] })
  const tasks = await t.runAnalysis(id, letters.rechnung.expected, readings)
  return { id, tasks }
}

async function send(
  t: { client: App['client'] },
  method: 'PUT' | 'DELETE',
  path: string,
  body?: Record<string, unknown>,
) {
  const response = await t.client.send(method, path, body)
  expect(response.statusCode, response.body).toBe(200)
}

it.each([
  {
    changed: 'date',
    reading: taskReading('termin', 'Ablesung', '2026-12-02', {
      due_time: '10:00',
    }),
    expected: { dueOn: '2026-12-02', dueTime: '10:00' },
  },
  {
    changed: 'time',
    reading: taskReading('termin', 'Ablesung', '2026-12-01', {
      due_time: '11:00',
    }),
    expected: { dueOn: '2026-12-01', dueTime: '11:00' },
  },
])(
  'rejects ticking off an appointment after re-analysis changes its $changed',
  async ({ reading, expected }) => {
    const t = await analysisTasksApp()
    const { id } = await analysedLetter(t, [
      taskReading('termin', 'Ablesung', '2026-12-01', { due_time: '10:00' }),
    ])
    const [before] = (await t.payments()).tasks
    expect(before).toMatchObject({
      id: 1,
      dueOn: '2026-12-01',
      dueTime: '10:00',
      state: 'offen',
    })

    await t.runAnalysis(id, letters.rechnung.expected, [reading], true)
    const stale = await t.client.send('PUT', '/api/tasks/1/status', {
      status: 'erledigt',
      seen: { version: before!.version },
    })
    expect(stale.statusCode, stale.body).toBe(409)
    expect((await t.detail(id)).tasks).toMatchObject([
      { id: 1, ...expected, state: 'offen', doneAt: null },
    ])
  },
)

it('keeps a new deadline far from a ticked-off one', async () => {
  const t = await analysisTasksApp()
  const { id, tasks } = await analysedLetter(t, [
    taskReading('frist', 'Widerspruch einlegen', '2026-12-01'),
  ])
  await send(t, 'PUT', `/api/tasks/${tasks[0]!.id}/status`, {
    status: 'erledigt',
  })
  const after = await t.runAnalysis(
    id,
    letters.rechnung.expected,
    [taskReading('frist', 'Stellungnahme abgeben', '2027-01-20')],
    true,
  )
  expect(
    after.map(({ title, dueOn, state }) => ({ title, dueOn, state })),
  ).toEqual([
    { title: 'Widerspruch einlegen', dueOn: '2026-12-01', state: 'erledigt' },
    { title: 'Stellungnahme abgeben', dueOn: '2027-01-20', state: 'offen' },
  ])
})

it('keeps a deleted deadline away when the analysis reads it as a decision', async () => {
  const t = await analysisTasksApp()
  const { id, tasks } = await analysedLetter(t, [
    taskReading('frist', 'Änderung widersprechen', '2026-12-22'),
  ])
  await send(t, 'DELETE', `/api/tasks/${tasks[0]!.id}`)
  const after = await t.runAnalysis(
    id,
    letters.rechnung.expected,
    [
      taskReading(
        'entscheiden',
        'Änderung annehmen oder ablehnen',
        '2026-12-22',
      ),
    ],
    true,
  )
  expect(after).toEqual([])
})

it('compares with the kind read before, not the kind the user chose', async () => {
  const t = await analysisTasksApp()
  const { id, tasks } = await analysedLetter(t, [
    taskReading('sonstiges', 'Beratung', '2026-12-01'),
  ])
  await send(t, 'PUT', `/api/tasks/${tasks[0]!.id}`, {
    kind: 'termin',
    title: 'Beratung',
    dueOn: '2026-12-01',
    dueTime: '10:00',
  })
  const after = await t.runAnalysis(
    id,
    letters.rechnung.expected,
    [taskReading('sonstiges', 'Beratung', '2026-12-02')],
    true,
  )
  expect(
    after.map(({ kind, dueOn, dueTime }) => ({ kind, dueOn, dueTime })),
  ).toEqual([{ kind: 'termin', dueOn: '2026-12-01', dueTime: '10:00' }])
})

it('adds no detected task the user already noted by hand', async () => {
  const t = await analysisTasksApp()
  const { id } = t.seed({ lines: ['Erfundener Bescheid mit Frist.'] })
  await t.createTask({
    documentId: id,
    kind: 'frist',
    title: 'Selbst notiert',
    dueOn: '2026-12-15',
  })
  const after = await t.runAnalysis(id, letters.rechnung.expected, [
    taskReading('frist', 'Widerspruch einlegen', '2026-12-15'),
  ])
  expect(after.map(({ source, title }) => ({ source, title }))).toEqual([
    { source: 'nutzer', title: 'Selbst notiert' },
  ])
})

it('drops "Datum unsicher" once the user sets the date', async () => {
  const t = await analysisTasksApp()
  const { id, tasks } = await analysedLetter(t, [
    taskReading('frist', 'Widerspruch einlegen', '2026-12-22', {
      due_date_uncertain: true,
    }),
  ])
  await send(t, 'PUT', `/api/tasks/${tasks[0]!.id}`, {
    kind: 'frist',
    title: 'Widerspruch einlegen',
    dueOn: '2026-12-29',
  })
  expect((await t.detail(id)).tasks[0]).toMatchObject({
    dueOn: '2026-12-29',
    dueUncertain: false,
  })
})

function insertTask(
  t: Awaited<ReturnType<typeof notesApp>>,
  task: {
    documentId: number
    kind?: string
    dueOn?: string | null
    status?: string
    doneAt?: string | null
  },
) {
  return Number(
    t.sqlite
      .prepare(
        `INSERT INTO task (document_id, source, kind, title, due_on, status,
           done_at, read_key, created_at)
         VALUES (?, 'ki', ?, 'Antrag stellen', ?, ?, ?, ?, '2026-11-22T10:00:00.000Z')
         RETURNING id`,
      )
      .pluck()
      .get(
        task.documentId,
        task.kind ?? 'frist',
        task.dueOn === undefined ? '2026-12-15' : task.dueOn,
        task.status ?? 'offen',
        task.doneAt ?? null,
        `${task.kind ?? 'frist'}|${task.dueOn ?? '2026-12-15'}`,
      ),
  )
}

it('lists a reminder after a ticked-off task even when a late copy stands between', async () => {
  const t = await notesApp()
  const api = taskApi(t.client)
  t.setClock('2026-12-06T11:00:00.000Z')
  const caseId = t.newCase('Musterantrag')
  const first = t.letter({ caseId, letterDate: '2026-11-01' })
  const copy = t.letter({ caseId, letterDate: '2026-11-20' })
  const reminder = t.letter({ caseId, letterDate: '2026-12-05' })
  const done = insertTask(t, {
    documentId: first,
    status: 'erledigt',
    doneAt: '2026-12-01T09:00:00.000Z',
  })
  const late = insertTask(t, { documentId: copy })
  const again = insertTask(t, { documentId: reminder })
  const list = await api.payments()
  expect(list.tasks.map(({ id }) => id)).toEqual([again])
  expect(list.tasks[0]!.doneBefore).toMatchObject({
    task: { taskId: done },
    doneOn: '2026-12-01',
  })
  expect((await api.detail(copy)).tasks[0]).toMatchObject({
    id: late,
    listed: false,
    standsBehind: { taskId: done },
  })
})

it('gives no "already done?" hint to a copy that stands back', async () => {
  const t = await notesApp()
  const api = taskApi(t.client)
  t.setClock('2026-11-26T11:00:00.000Z')
  const caseId = t.newCase('Musterantrag')
  const early = t.letter({ caseId, letterDate: '2026-11-01' })
  const later = t.letter({ caseId, letterDate: '2026-11-02' })
  const copy = t.letter({ caseId, letterDate: '2026-11-20' })
  insertTask(t, {
    documentId: early,
    status: 'erledigt',
    doneAt: '2026-11-10T09:00:00.000Z',
  })
  const second = insertTask(t, {
    documentId: later,
    status: 'erledigt',
    doneAt: '2026-11-25T09:00:00.000Z',
  })
  insertTask(t, { documentId: copy })
  expect((await api.detail(copy)).tasks[0]).toMatchObject({
    listed: false,
    doneBefore: null,
    standsBehind: { taskId: second },
  })
})

it('judges overdue on the letter view by the same clock as the to-do list', async () => {
  const t = await notesApp()
  const api = taskApi(t.client)
  t.setClock('2026-12-20T11:00:00.000Z')
  const letter = t.letter({ letterDate: '2026-11-01' })
  insertTask(t, { documentId: letter })
  expect((await api.detail(letter)).tasks[0]).toMatchObject({
    overdue: true,
    listed: true,
  })
})

it('links the filing to a listed task before a follow-up not yet due', async () => {
  const t = await notesApp()
  const api = taskApi(t.client)
  t.setClock('2026-11-23T11:00:00.000Z')
  const letter = t.letter({ letterDate: '2026-11-01' })
  await t.addNote({
    documentId: letter,
    text: 'Nachhaken',
    followUp: { on: '2026-11-30' },
  })
  const undated = insertTask(t, { documentId: letter, dueOn: null })
  const item = (await api.documents()).items.find(({ id }) => id === letter)
  expect(item).toMatchObject({
    openTaskId: undated,
    openTaskDocumentId: letter,
  })
})

it('lets the user correct the title of an overdue follow-up', async () => {
  const t = await notesApp()
  const api = taskApi(t.client)
  t.setClock('2026-11-23T11:00:00.000Z')
  const letter = t.letter()
  const id = await api.createTask({
    documentId: letter,
    kind: 'wiedervorlage',
    title: 'Nachfragen',
    dueOn: '2026-11-25',
  })
  t.setClock('2026-11-30T11:00:00.000Z')
  await send(t, 'PUT', `/api/tasks/${id}`, {
    kind: 'wiedervorlage',
    title: 'Beim Amt nachfragen',
    dueOn: '2026-11-25',
  })
  expect((await api.detail(letter)).tasks[0]).toMatchObject({
    title: 'Beim Amt nachfragen',
    overdue: true,
  })
})

it('says in the history that a change opens a task from "Altbestand"', async () => {
  const t = await notesApp()
  const api = taskApi(t.client)
  t.setClock('2026-11-23T11:00:00.000Z')
  const letter = t.letter({ letterDate: '2024-03-01', legacy: true })
  const id = insertTask(t, { documentId: letter, dueOn: '2024-04-01' })
  await send(t, 'PUT', `/api/tasks/${id}`, {
    kind: 'frist',
    title: 'Antrag stellen',
    dueOn: '2024-04-02',
  })
  expect((await api.history(letter)).entries[0]).toMatchObject({
    kind: 'aufgabe',
    text: 'Frist „Antrag stellen“ (02.04.2024) geändert. Datum: 01.04.2024 → 02.04.2024. Aus dem Altbestand geöffnet.',
  })
  expect((await api.detail(letter)).tasks[0]).toMatchObject({ state: 'offen' })
})

it('shows a follow-up marked as not needed as such at its note', async () => {
  const t = await notesApp()
  const api = taskApi(t.client)
  t.setClock('2026-11-23T11:00:00.000Z')
  const letter = t.letter()
  const noteId = await t.addNote({
    documentId: letter,
    text: 'Rückruf abwarten',
    followUp: { on: '2026-11-25' },
  })
  const taskId = Number(
    t.sqlite
      .prepare('SELECT id FROM task WHERE note_id = ?')
      .pluck()
      .get(noteId),
  )
  await send(t, 'PUT', `/api/tasks/${taskId}/status`, {
    status: 'nicht_noetig',
  })
  const note = (await api.history(letter)).entries.find(
    ({ id }) => id === noteId,
  )
  expect(note?.followUp).toEqual({
    on: '2026-11-25',
    version: '1:2026-11-23T11:00:00.000Z:2026-11-25:',
    due: false,
    overdue: false,
    doneAt: '2026-11-23T11:00:00.000Z',
    doneBy: 'notiz.test',
    notNeeded: true,
  })
})

it('makes a deadline overdue at midnight in Berlin, not in UTC', async () => {
  const t = await notesApp()
  const api = taskApi(t.client)
  const letter = t.letter({ letterDate: '2026-11-01' })
  insertTask(t, { documentId: letter, dueOn: '2026-12-15' })
  // 23:30 in Berlin on the due day (winter time, UTC+1).
  t.setClock('2026-12-15T22:30:00.000Z')
  expect((await api.payments()).tasks[0]).toMatchObject({ overdue: false })
  // 00:30 in Berlin on the next day, still the due day in UTC.
  t.setClock('2026-12-15T23:30:00.000Z')
  expect((await api.payments()).tasks[0]).toMatchObject({ overdue: true })
  expect((await api.detail(letter)).tasks[0]).toMatchObject({ overdue: true })
})

it('gives a reading to the closer untouched deadline, not to a deleted one', async () => {
  const t = await analysisTasksApp()
  const { id, tasks } = await analysedLetter(t, [
    taskReading('frist', 'Widerspruch einlegen', '2026-12-01'),
    taskReading('frist', 'Falsch gelesen', '2026-12-10'),
  ])
  const wrong = tasks.find(({ title }) => title === 'Falsch gelesen')!
  await send(t, 'DELETE', `/api/tasks/${wrong.id}`)
  const after = await t.runAnalysis(
    id,
    letters.rechnung.expected,
    [taskReading('frist', 'Widerspruch einlegen', '2026-12-02')],
    true,
  )
  expect(
    after.map(({ title, dueOn, state }) => ({ title, dueOn, state })),
  ).toEqual([
    { title: 'Widerspruch einlegen', dueOn: '2026-12-02', state: 'offen' },
  ])
})

it('keeps time and place of appointments only, and reads "9.30" as 09:30', async () => {
  const t = await analysisTasksApp()
  const { tasks } = await analysedLetter(t, [
    taskReading('termin', 'Ablesung', '2026-12-03', {
      due_time: '9.30',
      place: 'Keller',
    }),
    taskReading('frist', 'Antrag abgeben', '2026-12-04', {
      due_time: '12:00',
      place: 'Bürgeramt',
    }),
  ])
  expect(
    tasks.map(({ title, dueTime, place }) => ({ title, dueTime, place })),
  ).toEqual([
    { title: 'Ablesung', dueTime: '09:30', place: 'Keller' },
    { title: 'Antrag abgeben', dueTime: null, place: null },
  ])
})

it('lists a new undated task next to an undated one the user ticked off', async () => {
  const t = await analysisTasksApp()
  const { id, tasks } = await analysedLetter(t, [
    taskReading('einreichen', 'Kontoauszüge senden'),
  ])
  await send(t, 'PUT', `/api/tasks/${tasks[0]!.id}/status`, {
    status: 'erledigt',
  })
  const after = await t.runAnalysis(
    id,
    letters.rechnung.expected,
    [taskReading('einreichen', 'Formular unterschreiben')],
    true,
  )
  expect(after.map(({ title, state }) => ({ title, state }))).toEqual([
    { title: 'Kontoauszüge senden', state: 'erledigt' },
    { title: 'Formular unterschreiben', state: 'offen' },
  ])
})

it('drops an untouched detected task once its new reading is the user’s own task', async () => {
  const t = await analysisTasksApp()
  const { id } = await analysedLetter(t, [
    taskReading('frist', 'Widerspruch einlegen', '2026-12-01'),
  ])
  await t.createTask({
    documentId: id,
    kind: 'frist',
    title: 'Widerspruch, selbst notiert',
    dueOn: '2026-12-15',
  })
  const after = await t.runAnalysis(
    id,
    letters.rechnung.expected,
    [taskReading('frist', 'Widerspruch einlegen', '2026-12-15')],
    true,
  )
  expect(after.map(({ source, title }) => ({ source, title }))).toEqual([
    { source: 'nutzer', title: 'Widerspruch, selbst notiert' },
  ])
})

it('keeps time and place only for appointments the user enters', async () => {
  const t = await analysisTasksApp()
  const { id } = t.seed({ lines: ['Erfundener Brief.'] })
  await t.createTask({
    documentId: id,
    kind: 'frist',
    title: 'Antrag abgeben',
    dueOn: '2026-12-04',
    dueTime: '12:00',
    place: 'Bürgeramt',
  })
  expect((await t.detail(id)).tasks[0]).toMatchObject({
    dueTime: null,
    place: null,
  })
})

// Deadlines and appointments of the same day.

it('tells two deadlines on one day apart by their title', async () => {
  const t = await analysisTasksApp()
  const { id, tasks } = await analysedLetter(t, [
    taskReading('frist', 'Widerspruch einlegen', '2026-12-15'),
    taskReading('frist', 'Unterlagen nachreichen', '2026-12-15'),
  ])
  const objection = tasks.find(({ title }) => title === 'Widerspruch einlegen')!
  await send(t, 'PUT', `/api/tasks/${objection.id}/status`, {
    status: 'nicht_noetig',
  })
  const after = await t.runAnalysis(
    id,
    letters.rechnung.expected,
    [
      taskReading('frist', 'Unterlagen nachreichen', '2026-12-15'),
      taskReading('frist', 'Widerspruch einlegen', '2026-12-15'),
    ],
    true,
  )
  expect(
    after
      .map(({ title, state }) => ({ title, state }))
      .sort((a, b) => a.title.localeCompare(b.title)),
  ).toEqual([
    { title: 'Unterlagen nachreichen', state: 'offen' },
    { title: 'Widerspruch einlegen', state: 'nicht_noetig' },
  ])
})

it('compares the next reading with the last one, also for a deleted task', async () => {
  const t = await analysisTasksApp()
  const { id, tasks } = await analysedLetter(t, [
    taskReading('frist', 'Widerspruch einlegen', '2026-12-01'),
  ])
  await send(t, 'DELETE', `/api/tasks/${tasks[0]!.id}`)
  // Other titles each time, so only the date ties the readings together.
  for (const [title, day] of [
    ['Widerspruch gegen den Bescheid', '2026-12-12'],
    ['Widerspruch fristgerecht erheben', '2026-12-20'],
  ] as const)
    expect(
      await t.runAnalysis(
        id,
        letters.rechnung.expected,
        [taskReading('frist', title, day)],
        true,
      ),
    ).toEqual([])
})

it('keeps a task marked not needed away when its date is no longer read', async () => {
  const t = await analysisTasksApp()
  const { id, tasks } = await analysedLetter(t, [
    taskReading('frist', 'Widerspruch einlegen', '2026-12-15'),
  ])
  await send(t, 'PUT', `/api/tasks/${tasks[0]!.id}/status`, {
    status: 'nicht_noetig',
  })
  const after = await t.runAnalysis(
    id,
    letters.rechnung.expected,
    [taskReading('frist', 'Widerspruch einlegen')],
    true,
  )
  expect(after.map(({ state, dueOn }) => ({ state, dueOn }))).toEqual([
    { state: 'nicht_noetig', dueOn: '2026-12-15' },
  ])
})

it('lets a reading of the user’s own task take no other task’s partner', async () => {
  const t = await analysisTasksApp()
  const { id, tasks } = await analysedLetter(t, [
    taskReading('frist', 'Widerspruch einlegen', '2026-12-01'),
  ])
  await send(t, 'PUT', `/api/tasks/${tasks[0]!.id}/status`, {
    status: 'nicht_noetig',
  })
  await t.createTask({
    documentId: id,
    kind: 'frist',
    title: 'Stellungnahme, selbst notiert',
    dueOn: '2026-12-10',
  })
  const after = await t.runAnalysis(
    id,
    letters.rechnung.expected,
    [
      taskReading('frist', 'Stellungnahme abgeben', '2026-12-10'),
      taskReading('frist', 'Widerspruch einlegen', '2026-12-11'),
    ],
    true,
  )
  expect(after.map(({ source, state }) => ({ source, state }))).toEqual([
    { source: 'ki', state: 'nicht_noetig' },
    { source: 'nutzer', state: 'offen' },
  ])
})

it('keeps two appointments of the same name on one day at different times', async () => {
  const t = await analysisTasksApp()
  const { tasks } = await analysedLetter(t, [
    taskReading('termin', 'Beratung', '2026-12-03', { due_time: '09:00' }),
    taskReading('termin', 'Beratung', '2026-12-03', { due_time: '13:00' }),
  ])
  expect(tasks.map(({ dueTime }) => dueTime)).toEqual(['09:00', '13:00'])
})

// Deadlines of the same title and undated readings.

it('creates a new deadline of the same title far from a ticked-off one', async () => {
  const t = await analysisTasksApp()
  const { id, tasks } = await analysedLetter(t, [
    taskReading('frist', 'Antrag stellen', '2026-12-01'),
  ])
  await send(t, 'PUT', `/api/tasks/${tasks[0]!.id}/status`, {
    status: 'erledigt',
  })
  const after = await t.runAnalysis(
    id,
    letters.rechnung.expected,
    [taskReading('frist', 'Antrag stellen', '2027-03-01')],
    true,
  )
  expect(after.map(({ dueOn, state }) => ({ dueOn, state }))).toEqual([
    { dueOn: '2026-12-01', state: 'erledigt' },
    { dueOn: '2027-03-01', state: 'offen' },
  ])
})

it('takes an undated reading as the user’s own undated task only by its title', async () => {
  const t = await analysisTasksApp()
  const { id } = t.seed({ lines: ['Erfundener Brief.'] })
  await t.createTask({
    documentId: id,
    kind: 'einreichen',
    title: 'Kontoauszüge senden',
  })
  const after = await t.runAnalysis(id, letters.rechnung.expected, [
    taskReading('einreichen', 'Kontoauszüge senden'),
    taskReading('einreichen', 'Formular unterschreiben'),
  ])
  expect(after.map(({ source, title }) => ({ source, title }))).toEqual([
    { source: 'nutzer', title: 'Kontoauszüge senden' },
    { source: 'ki', title: 'Formular unterschreiben' },
  ])
})

it.each([
  {
    today: '2026-11-23T11:00:00.000Z',
    last: '2036-11-23',
    tooFar: '2036-11-24',
  },
  {
    today: '2028-02-29T11:00:00.000Z',
    last: '2038-02-28',
    tooFar: '2038-03-01',
  },
])(
  'accepts a date up to ten calendar years ahead from $today',
  async ({ today, last, tooFar }) => {
    const t = await notesApp()
    t.setClock(today)
    const letter = t.letter()
    const create = (dueOn: string) =>
      t.client.send('POST', '/api/tasks', {
        documentId: letter,
        kind: 'frist',
        title: 'Weit voraus',
        dueOn,
      })
    expect((await create(last)).statusCode).toBe(201)
    expect((await create(tooFar)).statusCode).toBe(400)
  },
)

// Appointments with and without a time (#160).

it('keeps a ticked-off appointment and the open one apart when a new analysis reads them in another order', async () => {
  const t = await analysisTasksApp()
  const { id, tasks } = await analysedLetter(t, [
    taskReading('termin', 'Beratung', '2026-12-03', { due_time: '09:00' }),
    taskReading('termin', 'Beratung', '2026-12-03', { due_time: '13:00' }),
  ])
  const morning = tasks.find(({ dueTime }) => dueTime === '09:00')!
  await send(t, 'PUT', `/api/tasks/${morning.id}/status`, {
    status: 'erledigt',
  })
  const after = await t.runAnalysis(
    id,
    letters.rechnung.expected,
    [
      taskReading('termin', 'Beratung', '2026-12-03', { due_time: '13:00' }),
      taskReading('termin', 'Beratung', '2026-12-03', { due_time: '09:00' }),
    ],
    true,
  )
  expect(
    after
      .map(({ dueTime, state }) => ({ dueTime, state }))
      .sort((a, b) => String(a.dueTime).localeCompare(String(b.dueTime))),
  ).toEqual([
    { dueTime: '09:00', state: 'erledigt' },
    { dueTime: '13:00', state: 'offen' },
  ])
})

it('keeps a second appointment on the day of one the user noted by hand', async () => {
  const t = await analysisTasksApp()
  const { id } = t.seed({ lines: ['Erfundene Einladung.'] })
  await t.createTask({
    documentId: id,
    kind: 'termin',
    title: 'Beratung',
    dueOn: '2026-12-03',
    dueTime: '09:00',
  })
  const after = await t.runAnalysis(id, letters.rechnung.expected, [
    taskReading('termin', 'Beratung', '2026-12-03', { due_time: '09:00' }),
    taskReading('termin', 'Untersuchung', '2026-12-03', { due_time: '15:00' }),
  ])
  expect(
    after
      .map(({ source, title, dueTime }) => ({ source, title, dueTime }))
      .sort((a, b) => String(a.dueTime).localeCompare(String(b.dueTime))),
  ).toEqual([
    { source: 'nutzer', title: 'Beratung', dueTime: '09:00' },
    { source: 'ki', title: 'Untersuchung', dueTime: '15:00' },
  ])
})

it('pairs appointments by their time also when they were read before times were kept', async () => {
  const t = await analysisTasksApp()
  const { id, tasks } = await analysedLetter(t, [
    taskReading('termin', 'Beratung', '2026-12-03', { due_time: '09:00' }),
    taskReading('termin', 'Beratung', '2026-12-03', { due_time: '13:00' }),
  ])
  t.sqlite
    .prepare(`UPDATE task SET read_key = 'termin|2026-12-03|beratung'`)
    .run()
  const morning = tasks.find(({ dueTime }) => dueTime === '09:00')!
  await send(t, 'PUT', `/api/tasks/${morning.id}/status`, {
    status: 'erledigt',
  })
  const after = await t.runAnalysis(
    id,
    letters.rechnung.expected,
    [
      taskReading('termin', 'Beratung', '2026-12-03', { due_time: '13:00' }),
      taskReading('termin', 'Beratung', '2026-12-03', { due_time: '09:00' }),
    ],
    true,
  )
  expect(
    after
      .map(({ dueTime, state }) => ({ dueTime, state }))
      .sort((a, b) => String(a.dueTime).localeCompare(String(b.dueTime))),
  ).toEqual([
    { dueTime: '09:00', state: 'erledigt' },
    { dueTime: '13:00', state: 'offen' },
  ])
})

it('lets an appointment the user noted without a time hide only the reading of the same name', async () => {
  const t = await analysisTasksApp()
  const { id } = t.seed({ lines: ['Erfundene Einladung.'] })
  await t.createTask({
    documentId: id,
    kind: 'termin',
    title: 'Beratung',
    dueOn: '2026-12-03',
  })
  const after = await t.runAnalysis(id, letters.rechnung.expected, [
    taskReading('termin', 'Untersuchung', '2026-12-03', { due_time: '15:00' }),
    taskReading('termin', 'Beratung', '2026-12-03', { due_time: '09:00' }),
  ])
  expect(
    after
      .map(({ source, title }) => ({ source, title }))
      .sort((a, b) => a.title.localeCompare(b.title)),
  ).toEqual([
    { source: 'nutzer', title: 'Beratung' },
    { source: 'ki', title: 'Untersuchung' },
  ])
})

it('compares an appointment read without a time with that reading, not with the time the user set', async () => {
  const t = await analysisTasksApp()
  const { id, tasks } = await analysedLetter(t, [
    taskReading('termin', 'Beratung', '2026-12-03'),
  ])
  await send(t, 'PUT', `/api/tasks/${tasks[0]!.id}`, {
    kind: 'termin',
    title: 'Beratung',
    dueOn: '2026-12-03',
    dueTime: '09:00',
  })
  await send(t, 'PUT', `/api/tasks/${tasks[0]!.id}/status`, {
    status: 'erledigt',
  })
  const after = await t.runAnalysis(
    id,
    letters.rechnung.expected,
    [
      taskReading('termin', 'Beratung', '2026-12-03', { due_time: '13:00' }),
      taskReading('termin', 'Beratung', '2026-12-03'),
    ],
    true,
  )
  expect(
    after
      .map(({ dueTime, state }) => ({ dueTime, state }))
      .sort((a, b) => String(a.dueTime).localeCompare(String(b.dueTime))),
  ).toEqual([
    { dueTime: '09:00', state: 'erledigt' },
    { dueTime: '13:00', state: 'offen' },
  ])
})

it('lets an appointment noted by hand without a time hide no reading of an earlier detected one', async () => {
  const t = await analysisTasksApp()
  const { id } = await analysedLetter(t, [
    taskReading('termin', 'Beratung', '2026-12-03', { due_time: '13:00' }),
  ])
  await t.createTask({
    documentId: id,
    kind: 'termin',
    title: 'Beratung',
    dueOn: '2026-12-03',
  })
  const after = await t.runAnalysis(
    id,
    letters.rechnung.expected,
    [
      taskReading('termin', 'Beratung', '2026-12-03', { due_time: '13:00' }),
      taskReading('termin', 'Beratung', '2026-12-03', { due_time: '09:00' }),
    ],
    true,
  )
  expect(
    after
      .map(({ source, dueTime }) => ({ source, dueTime }))
      .sort((a, b) => a.source.localeCompare(b.source)),
  ).toEqual([
    { source: 'ki', dueTime: '13:00' },
    { source: 'nutzer', dueTime: null },
  ])
})

it('lets an appointment noted by hand with a time choose before one without', async () => {
  const t = await analysisTasksApp()
  const { id } = t.seed({ lines: ['Erfundene Einladung.'] })
  await t.createTask({
    documentId: id,
    kind: 'termin',
    title: 'Gespräch',
    dueOn: '2026-12-03',
  })
  await t.createTask({
    documentId: id,
    kind: 'termin',
    title: 'Sprechstunde',
    dueOn: '2026-12-03',
    dueTime: '09:00',
  })
  const after = await t.runAnalysis(id, letters.rechnung.expected, [
    taskReading('termin', 'Beratung', '2026-12-03'),
    taskReading('termin', 'Untersuchung', '2026-12-03', { due_time: '15:00' }),
  ])
  expect(
    after
      .map(({ source, title }) => ({ source, title }))
      .sort((a, b) => a.title.localeCompare(b.title)),
  ).toEqual([
    { source: 'nutzer', title: 'Gespräch' },
    { source: 'nutzer', title: 'Sprechstunde' },
  ])
})

it('pairs two appointments of one day by their time when the title is read differently', async () => {
  const t = await analysisTasksApp()
  const { id, tasks } = await analysedLetter(t, [
    taskReading('termin', 'Beratung', '2026-12-03', { due_time: '09:00' }),
    taskReading('termin', 'Beratung', '2026-12-03', { due_time: '13:00' }),
  ])
  const morning = tasks.find(({ dueTime }) => dueTime === '09:00')!
  await send(t, 'PUT', `/api/tasks/${morning.id}/status`, {
    status: 'erledigt',
  })
  const after = await t.runAnalysis(
    id,
    letters.rechnung.expected,
    [
      taskReading('termin', 'Beratungstermin', '2026-12-03', {
        due_time: '13:00',
      }),
      taskReading('termin', 'Beratungstermin', '2026-12-03', {
        due_time: '09:00',
      }),
    ],
    true,
  )
  expect(
    after
      .map(({ dueTime, state }) => ({ dueTime, state }))
      .sort((a, b) => String(a.dueTime).localeCompare(String(b.dueTime))),
  ).toEqual([
    { dueTime: '09:00', state: 'erledigt' },
    { dueTime: '13:00', state: 'offen' },
  ])
})

it('lets a time the user changed before times were kept take no other appointment’s reading', async () => {
  const t = await analysisTasksApp()
  const { id, tasks } = await analysedLetter(t, [
    taskReading('termin', 'Beratung', '2026-12-03', { due_time: '09:00' }),
    taskReading('termin', 'Beratung', '2026-12-03', { due_time: '13:00' }),
  ])
  t.sqlite
    .prepare(`UPDATE task SET read_key = 'termin|2026-12-03|beratung'`)
    .run()
  const morning = tasks.find(({ dueTime }) => dueTime === '09:00')!
  await send(t, 'PUT', `/api/tasks/${morning.id}`, {
    kind: 'termin',
    title: 'Beratung',
    dueOn: '2026-12-03',
    dueTime: '13:00',
  })
  await send(t, 'PUT', `/api/tasks/${morning.id}/status`, {
    status: 'erledigt',
  })
  const after = await t.runAnalysis(
    id,
    letters.rechnung.expected,
    [
      taskReading('termin', 'Beratung', '2026-12-03', { due_time: '09:00' }),
      taskReading('termin', 'Beratung', '2026-12-03', { due_time: '13:00' }),
    ],
    true,
  )
  expect(
    after
      .map(({ dueTime, state }) => ({ dueTime, state }))
      .sort((a, b) => a.state.localeCompare(b.state)),
  ).toEqual([
    { dueTime: '13:00', state: 'erledigt' },
    { dueTime: '13:00', state: 'offen' },
  ])
})

it('lets an appointment noted by hand like a detected one hide no other appointment of the day', async () => {
  const t = await analysisTasksApp()
  const { id } = await analysedLetter(t, [
    taskReading('termin', 'Beratung', '2026-12-03', { due_time: '09:00' }),
  ])
  await t.createTask({
    documentId: id,
    kind: 'termin',
    title: 'Beratung',
    dueOn: '2026-12-03',
  })
  const after = await t.runAnalysis(
    id,
    letters.rechnung.expected,
    [
      taskReading('termin', 'Beratung', '2026-12-03', { due_time: '09:00' }),
      taskReading('termin', 'Untersuchung', '2026-12-03', {
        due_time: '15:00',
      }),
    ],
    true,
  )
  expect(
    after
      .map(({ source, title, dueTime }) => ({ source, title, dueTime }))
      .sort((a, b) =>
        `${a.title}|${a.source}`.localeCompare(`${b.title}|${b.source}`),
      ),
  ).toEqual([
    { source: 'ki', title: 'Beratung', dueTime: '09:00' },
    { source: 'nutzer', title: 'Beratung', dueTime: null },
    { source: 'ki', title: 'Untersuchung', dueTime: '15:00' },
  ])
})

it('lets a deleted detected appointment the user noted again by hand take no new appointment', async () => {
  const t = await analysisTasksApp()
  const { id, tasks } = await analysedLetter(t, [
    taskReading('termin', 'Beratung', '2026-12-03', { due_time: '09:00' }),
  ])
  await send(t, 'DELETE', `/api/tasks/${tasks[0]!.id}`)
  await t.createTask({
    documentId: id,
    kind: 'termin',
    title: 'Beratung',
    dueOn: '2026-12-03',
    dueTime: '09:00',
  })
  const after = await t.runAnalysis(
    id,
    letters.rechnung.expected,
    [
      taskReading('termin', 'Beratung', '2026-12-03', { due_time: '09:00' }),
      taskReading('termin', 'Untersuchung', '2026-12-03', {
        due_time: '13:00',
      }),
    ],
    true,
  )
  expect(
    after
      .map(({ source, title, dueTime }) => ({ source, title, dueTime }))
      .sort((a, b) => a.title.localeCompare(b.title)),
  ).toEqual([
    { source: 'nutzer', title: 'Beratung', dueTime: '09:00' },
    { source: 'ki', title: 'Untersuchung', dueTime: '13:00' },
  ])
})

it.each([
  ['Beratung', 'Untersuchung'],
  ['Untersuchung', 'Beratung'],
])(
  'lets an appointment noted by hand under another name hide none of two appointments of its day (%s first)',
  async (first, second) => {
    const t = await analysisTasksApp()
    const { id } = t.seed({ lines: ['Erfundene Einladung.'] })
    await t.createTask({
      documentId: id,
      kind: 'termin',
      title: 'Arzttermin',
      dueOn: '2026-12-03',
    })
    const times: Record<string, string> = {
      Beratung: '09:00',
      Untersuchung: '15:00',
    }
    const after = await t.runAnalysis(id, letters.rechnung.expected, [
      taskReading('termin', first, '2026-12-03', { due_time: times[first]! }),
      taskReading('termin', second, '2026-12-03', {
        due_time: times[second]!,
      }),
    ])
    expect(
      after
        .map(({ source, title }) => ({ source, title }))
        .sort((a, b) => a.title.localeCompare(b.title)),
    ).toEqual([
      { source: 'nutzer', title: 'Arzttermin' },
      { source: 'ki', title: 'Beratung' },
      { source: 'ki', title: 'Untersuchung' },
    ])
  },
)
