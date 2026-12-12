import { expect, it } from 'vitest'
import { letters } from './letters/letters.js'
import { analysisTasksApp, taskReading } from './tasks-fixture.js'

it.each([
  {
    label: 'an appointment with time and place',
    lines: [
      'Zählerablesung am 03.12.2026 um 09:30 Uhr.',
      'Musterweg 5, 12345 Musterstadt',
    ],
    reading: taskReading('termin', 'Termin zur Zählerablesung', '2026-12-03', {
      due_time: '09:30',
      place: 'Musterweg 5, 12345 Musterstadt',
    }),
    expected: {
      source: 'ki',
      kind: 'termin',
      title: 'Termin zur Zählerablesung',
      dueOn: '2026-12-03',
      dueTime: '09:30',
      place: 'Musterweg 5, 12345 Musterstadt',
      dueUncertain: false,
      state: 'offen',
      listed: true,
      overdue: false,
      changedByUser: false,
    },
  },
  {
    label: 'an uncertain objection deadline',
    lines: [
      'Widerspruch gegen den Bescheid binnen eines Monats ab Bekanntgabe.',
    ],
    reading: taskReading(
      'frist',
      'Widerspruch gegen den Bescheid einlegen',
      '2026-12-22',
      {
        due_date_uncertain: true,
      },
    ),
    expected: {
      kind: 'frist',
      dueOn: '2026-12-22',
      dueTime: null,
      place: null,
      dueUncertain: true,
    },
  },
  {
    label: 'a form to submit',
    lines: ['Bitte melden Sie den Zählerstand bis zum 15.12.2026.'],
    reading: taskReading('einreichen', 'Zählerstand melden', '2026-12-15'),
    expected: { kind: 'einreichen', dueOn: '2026-12-15' },
  },
  {
    label: 'a decision to make',
    lines: [
      'Bitte nehmen Sie den Tarifwechsel bis zum 31.01.2027 an oder widersprechen Sie.',
    ],
    reading: taskReading(
      'entscheiden',
      'Tarifwechsel annehmen oder widersprechen',
      '2027-01-31',
    ),
    expected: { kind: 'entscheiden', dueOn: '2027-01-31' },
  },
])(
  'stores the supplied reading for $label and lists the task under payments',
  async ({ lines, reading, expected }) => {
    const t = await analysisTasksApp()
    const { id } = t.seed({ lines })
    const tasks = await t.runAnalysis(id, letters.info.expected, [reading])
    expect(tasks).toMatchObject([{ documentId: id, ...expected }])
    expect(await t.payments()).toMatchObject({
      tasks: [{ id: tasks[0]!.id, documentId: id, ...expected }],
      summary: { taskCount: 1 },
    })
  },
)

it('stores and lists no tasks when the provider supplies an empty task list', async () => {
  const t = await analysisTasksApp()
  const { id } = t.seed(letters.info)
  expect(await t.runAnalysis(id, letters.info.expected, [])).toEqual([])
  expect(await t.detail(id)).toMatchObject({ docType: 'info', tasks: [] })
  expect(await t.payments()).toMatchObject({
    tasks: [],
    summary: { taskCount: 0 },
  })
})

it('instructs the provider to look for tasks apart from paying', async () => {
  const t = await analysisTasksApp()
  const { id } = t.seed(letters.info)
  await t.runAnalysis(id, letters.info.expected, [])

  expect(t.fake.calls).toHaveLength(1)
  expect(t.fake.calls[0]?.body).toMatchObject({
    system: expect.stringContaining(
      'List in tasks what the letter asks the household to do apart from paying',
    ),
  })
})

it('lists an invoice and a deadline from the same letter in the agenda', async () => {
  const t = await analysisTasksApp()
  const { id } = t.seed({
    lines: [
      'Rechnung R-104: Bitte überweisen Sie 80,00 EUR bis 05.12.2026.',
      'Einspruch ist bis 10.12.2026 möglich.',
    ],
  })
  const tasks = await t.runAnalysis(
    id,
    {
      ...letters.rechnung.expected,
      invoice_number: 'R-104',
      payment: {
        amount: '80.00',
        principal_amount: null,
        currency: 'EUR',
        recipient: 'Musterwerke GmbH',
        iban: null,
        reference: 'R-104',
        due_date: '2026-12-05',
        dunning_level: 0,
      },
    },
    [taskReading('frist', 'Einspruch einlegen', '2026-12-10')],
  )
  expect(tasks).toMatchObject([
    { kind: 'frist', title: 'Einspruch einlegen', dueOn: '2026-12-10' },
  ])
  const list = await t.payments()
  expect(list.items).toMatchObject([
    { documentId: id, amountCents: 8000, dueDate: '2026-12-05' },
  ])
  expect(list.tasks).toMatchObject([{ id: tasks[0]!.id, documentId: id }])
  expect(list.agenda).toEqual([
    { type: 'payment', id: list.items[0]!.id },
    { type: 'task', id: tasks[0]!.id },
  ])
})

it('keeps unreadable values out, supplies a fallback title and takes at most ten tasks', async () => {
  const t = await analysisTasksApp()
  const { id } = t.seed({
    lines: ['Erfundener Brief mit mehreren Rückfragen und Fristen.'],
  })
  const detail = await t.runAnalysis(id, letters.info.expected, [
    taskReading('frist', '', 'bald', { due_time: '9 Uhr' }),
    taskReading('sonstiges', 'a'.repeat(400)),
    ...Array.from({ length: 10 }, (_, index) =>
      taskReading('einreichen', `Formular ${index + 1} schicken`),
    ),
  ])
  expect(detail).toHaveLength(10)
  expect(detail).toContainEqual(
    expect.objectContaining({
      kind: 'frist',
      title: 'Frist',
      dueOn: null,
      dueTime: null,
      dueUncertain: true,
    }),
  )
  expect(detail.find(({ kind }) => kind === 'sonstiges')?.title).toHaveLength(
    300,
  )
  expect(
    t.sqlite
      .prepare('SELECT count(*) FROM task WHERE document_id = ?')
      .pluck()
      .get(id),
  ).toBe(10)
  expect(await t.payments()).toMatchObject({
    tasks: expect.arrayContaining([
      expect.objectContaining({
        documentId: id,
        title: 'Frist',
        dueOn: null,
        dueUncertain: true,
      }),
    ]),
    summary: { taskCount: 10 },
  })
})

it('never sends a private letter and lists a task entered by hand for it', async () => {
  const t = await analysisTasksApp()
  const { id } = t.seed(
    { lines: ['Vertraulicher Musterbrief: Antrag zum 01.12.2026.'] },
    { source: 'privat' },
  )
  expect(await t.worker.runOnce()).toBe(0)
  await t.worker.analyzeDocument(id)
  expect(t.fake.calls).toHaveLength(0)
  expect(await t.detail(id)).toMatchObject({
    analysisStatus: 'skipped',
    tasks: [],
  })

  const taskId = await t.createTask({
    documentId: id,
    kind: 'frist',
    title: 'Antrag stellen',
    dueOn: '2026-12-01',
  })
  expect(await t.payments()).toMatchObject({
    tasks: [
      { id: taskId, documentId: id, source: 'nutzer', title: 'Antrag stellen' },
    ],
  })
})

it('keeps detected legacy tasks unlisted until opened and lists manual tasks immediately', async () => {
  const t = await analysisTasksApp()
  const { id } = t.seed(
    { lines: ['Bescheid vom 01.03.2024. Widerspruch bis 01.04.2024.'] },
    { legacy: true },
  )
  const tasks = await t.runAnalysis(
    id,
    {
      ...letters.info.expected,
      letter_date: '2024-03-01',
      document_type: 'bescheid',
    },
    [taskReading('frist', 'Widerspruch einlegen', '2024-04-01')],
  )
  expect(tasks).toMatchObject([{ state: 'altbestand', listed: false }])
  expect(await t.payments()).toMatchObject({
    tasks: [],
    summary: { taskCount: 0 },
  })

  const taskId = tasks[0]!.id
  const opened = await t.client.send('PUT', `/api/tasks/${taskId}/status`, {
    status: 'offen',
  })
  expect(opened.statusCode, opened.body).toBe(200)
  const expected = {
    id: taskId,
    state: 'offen',
    listed: true,
    overdue: true,
    changedByUser: true,
  }
  expect((await t.detail(id)).tasks).toMatchObject([expected])
  expect(await t.payments()).toMatchObject({
    tasks: [expected],
    summary: { taskCount: 1 },
  })
  expect((await t.history(id)).entries).toMatchObject([
    {
      kind: 'aufgabe',
      text: 'Frist „Widerspruch einlegen“ (01.04.2024) aus dem Altbestand geöffnet.',
      event: {
        event: 'task-status',
        params: {
          taskKind: 'frist',
          title: 'Widerspruch einlegen',
          dueOn: '2024-04-01',
          status: 'from-backlog',
        },
      },
      relatedTaskId: taskId,
    },
  ])
  const manualId = await t.createTask({
    documentId: id,
    kind: 'frist',
    title: 'Bescheid ablegen',
  })
  expect((await t.detail(id)).tasks).toContainEqual(
    expect.objectContaining({
      id: manualId,
      state: 'offen',
      source: 'nutzer',
      listed: true,
    }),
  )
})

it('hides tasks in the trash, preserves their state on restoration and removes them on purge', async () => {
  const t = await analysisTasksApp()
  const { id } = t.seed({
    lines: ['Bitte reichen Sie Ihre Unterlagen bis 15.12.2026 ein.'],
  })
  const tasks = await t.runAnalysis(id, letters.info.expected, [
    taskReading('einreichen', 'Unterlagen schicken', '2026-12-15'),
  ])
  expect(tasks).toMatchObject([{ state: 'offen', listed: true }])
  const taskId = tasks[0]!.id
  const list = await t.payments()
  expect(list.tasks).toMatchObject([{ id: taskId }])

  const { send } = t.client
  const statusPath = `/api/tasks/${taskId}/status`
  const move = await send('POST', '/api/trash', { ids: [id] })
  expect(move.statusCode, move.body).toBe(200)
  expect((await t.payments()).tasks).toEqual([])
  expect(
    (await send('PUT', statusPath, { status: 'erledigt' })).statusCode,
  ).toBe(404)
  expect(
    (
      await send('POST', '/api/tasks', {
        documentId: id,
        kind: 'frist',
        title: 'Antrag stellen',
        dueOn: '2026-12-01',
      })
    ).statusCode,
  ).toBe(404)
  expect(
    (await send('POST', '/api/trash/restore', { ids: [id] })).statusCode,
  ).toBe(200)
  expect((await t.payments()).tasks).toMatchObject([
    { id: taskId, state: 'offen' },
  ])

  expect(
    (await send('PUT', statusPath, { status: 'erledigt' })).statusCode,
  ).toBe(200)
  expect((await send('POST', '/api/trash', { ids: [id] })).statusCode).toBe(200)
  expect(
    (await send('POST', '/api/trash/restore', { ids: [id] })).statusCode,
  ).toBe(200)
  expect((await t.detail(id)).tasks).toMatchObject([
    { id: taskId, state: 'erledigt', doneAt: '2026-11-23T11:00:00.000Z' },
  ])
  expect((await t.history(id)).entries).toMatchObject([
    {
      kind: 'aufgabe',
      relatedTaskId: taskId,
      text: 'Einreichen „Unterlagen schicken“ (15.12.2026) erledigt.',
    },
  ])

  expect((await send('POST', '/api/trash', { ids: [id] })).statusCode).toBe(200)
  const purge = await send('POST', '/api/trash/purge', {
    ids: [id],
    seenAt: '2026-11-23T11:00:00.000Z',
  })
  expect(purge.statusCode, purge.body).toBe(200)
  expect(purge.json()).toEqual({ count: 1 })
  expect(
    t.sqlite
      .prepare('SELECT count(*) FROM task WHERE document_id = ?')
      .pluck()
      .get(id),
  ).toBe(0)
  expect(
    t.sqlite
      .prepare('SELECT count(*) FROM note WHERE document_id = ?')
      .pluck()
      .get(id),
  ).toBe(0)
})
