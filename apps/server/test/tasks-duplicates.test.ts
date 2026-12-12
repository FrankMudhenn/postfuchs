import { expect, it } from 'vitest'
import { notesApp } from './notes-fixture.js'
import { taskApi } from './tasks-fixture.js'

async function pair(
  options: {
    firstDay?: string
    secondDay?: string
    secondReceivedAt?: string
    doneAt?: string
    firstStatus?: 'erledigt' | 'nicht_noetig'
    otherCase?: boolean
    noCase?: boolean
    firstDeleted?: boolean
    firstLegacy?: boolean
    secondKind?: 'termin'
    secondDue?: string
    secondSource?: 'nutzer'
    now?: string
  } = {},
) {
  const t = await notesApp()
  t.setClock(options.now ?? '2026-11-23T11:00:00.000Z')
  const caseId = t.newCase('Musterantrag')
  const firstDay = options.firstDay ?? '2026-11-01'
  const secondDay = options.secondDay ?? '2026-11-20'
  const firstLetter = t.letter({
    caseId: options.noCase ? null : caseId,
    letterDate: firstDay,
    receivedAt: '2026-11-02T09:00:00.000Z',
    legacy: options.firstLegacy,
  })
  const secondLetter = t.letter({
    caseId: options.noCase
      ? null
      : options.otherCase
        ? t.newCase('Weitere Sache')
        : caseId,
    letterDate: secondDay,
    receivedAt: options.secondReceivedAt ?? '2026-11-22T10:00:00.000Z',
  })

  const insert = t.sqlite
    .prepare(
      `
    INSERT INTO task (document_id, source, kind, title, due_on, status, done_at, deleted_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, '2026-11-22T10:00:00.000Z')
    RETURNING id
  `,
    )
    .pluck()
  const firstTask = Number(
    insert.get(
      firstLetter,
      'ki',
      'frist',
      'Antrag stellen',
      '2026-12-15',
      options.firstStatus ?? 'offen',
      options.doneAt ?? null,
      options.firstDeleted ? '2026-11-22T11:00:00.000Z' : null,
    ),
  )
  const secondTask = Number(
    insert.get(
      secondLetter,
      options.secondSource ?? 'ki',
      options.secondKind ?? 'frist',
      'An die Rückmeldung denken',
      options.secondDue ?? '2026-12-15',
      'offen',
      null,
      null,
    ),
  )
  return {
    ...t,
    ...taskApi(t.client),
    firstLetter,
    secondLetter,
    firstTask,
    secondTask,
  }
}

it('lists a shared deadline once and links the second letter to it', async () => {
  const t = await pair()
  expect(await t.payments()).toMatchObject({
    tasks: [
      {
        id: t.firstTask,
        alsoIn: [
          {
            taskId: t.secondTask,
            documentId: t.secondLetter,
            letterDate: '2026-11-20',
            receivedAt: '2026-11-22T10:00:00.000Z',
          },
        ],
      },
    ],
    summary: { taskCount: 1 },
  })
  expect((await t.detail(t.secondLetter)).tasks).toMatchObject([
    { id: t.secondTask, listed: false, standsBehind: { taskId: t.firstTask } },
  ])
  expect(
    (await t.documents()).items.find(({ id }) => id === t.secondLetter)
      ?.openTaskId,
  ).toBe(t.firstTask)
})

it.each([
  {
    label: 'done before the second letter',
    firstStatus: 'erledigt',
    doneAt: '2026-11-10T09:00:00.000Z',
    doneOn: '2026-11-10',
    secondDay: '2026-11-20',
    now: '2026-11-23T11:00:00.000Z',
  },
  {
    label: 'done on the date of the second letter',
    firstStatus: 'erledigt',
    doneAt: '2026-11-25T09:00:00.000Z',
    doneOn: '2026-11-25',
    secondDay: '2026-11-25',
    secondReceivedAt: '2026-11-26T09:00:00.000Z',
    now: '2026-11-26T11:00:00.000Z',
  },
  {
    label: 'marked not needed before the second letter',
    firstStatus: 'nicht_noetig',
    doneAt: '2026-11-10T09:00:00.000Z',
    doneOn: '2026-11-10',
    secondDay: '2026-11-20',
    now: '2026-11-23T11:00:00.000Z',
  },
] as const)(
  'lists the second task with a hint when the first was $label',
  async (input) => {
    const t = await pair(input)
    const expected = {
      id: t.secondTask,
      listed: true,
      standsBehind: null,
      doneBefore: {
        task: {
          taskId: t.firstTask,
          documentId: t.firstLetter,
          letterDate: '2026-11-01',
          receivedAt: '2026-11-02T09:00:00.000Z',
        },
        doneOn: input.doneOn,
      },
    }
    expect((await t.detail(t.secondLetter)).tasks).toMatchObject([expected])
    expect(await t.payments()).toMatchObject({
      tasks: [expected],
      summary: { taskCount: 1 },
    })
  },
)

it('holds back a letter dated before the task was done even if scanned later', async () => {
  const t = await pair({
    firstStatus: 'erledigt',
    doneAt: '2026-11-25T09:00:00.000Z',
    secondDay: '2026-11-20',
    secondReceivedAt: '2026-11-26T09:00:00.000Z',
    now: '2026-11-26T11:00:00.000Z',
  })
  expect((await t.detail(t.secondLetter)).tasks).toMatchObject([
    { id: t.secondTask, listed: false, standsBehind: { taskId: t.firstTask } },
  ])
  expect(await t.payments()).toMatchObject({
    tasks: [],
    summary: { taskCount: 0 },
  })
  expect(
    (await t.documents()).items.find(({ id }) => id === t.secondLetter)
      ?.openTaskId,
  ).toBeNull()
})

it('does not let a deleted task block another letter', async () => {
  const t = await pair({ firstDeleted: true })
  const expected = {
    id: t.secondTask,
    listed: true,
    standsBehind: null,
    doneBefore: null,
  }
  expect((await t.detail(t.secondLetter)).tasks).toMatchObject([expected])
  expect((await t.payments()).tasks).toMatchObject([expected])
})

it('lists the remaining task when the first letter is sent to the trash', async () => {
  const t = await pair()
  const moved = await t.client.send('POST', '/api/trash', {
    ids: [t.firstLetter],
  })
  expect(moved.statusCode, moved.body).toBe(200)
  const expected = { id: t.secondTask, listed: true, standsBehind: null }
  expect((await t.detail(t.secondLetter)).tasks).toMatchObject([expected])
  expect((await t.payments()).tasks).toMatchObject([expected])
})

it('lists same-sender tasks in different cases with a hint on both', async () => {
  const t = await pair({ otherCase: true })
  expect((await t.payments()).tasks).toMatchObject([
    {
      id: t.firstTask,
      listed: true,
      maybeSame: [
        {
          taskId: t.secondTask,
          documentId: t.secondLetter,
          letterDate: '2026-11-20',
          receivedAt: '2026-11-22T10:00:00.000Z',
        },
      ],
    },
    {
      id: t.secondTask,
      listed: true,
      maybeSame: [
        {
          taskId: t.firstTask,
          documentId: t.firstLetter,
          letterDate: '2026-11-01',
          receivedAt: '2026-11-02T09:00:00.000Z',
        },
      ],
    },
  ])
})

it('lists same-sender tasks of letters without a case with a hint on both', async () => {
  const t = await pair({ noCase: true })
  expect((await t.payments()).tasks).toMatchObject([
    {
      id: t.firstTask,
      listed: true,
      alsoIn: [],
      standsBehind: null,
      maybeSame: [{ taskId: t.secondTask, documentId: t.secondLetter }],
    },
    {
      id: t.secondTask,
      listed: true,
      alsoIn: [],
      standsBehind: null,
      maybeSame: [{ taskId: t.firstTask, documentId: t.firstLetter }],
    },
  ])
})

it.each([
  { label: 'kind', options: { secondKind: 'termin' } },
  { label: 'date', options: { secondDue: '2026-12-16' } },
] as const)(
  'lists both tasks in the same case when their $label differs',
  async ({ options }) => {
    const t = await pair(options)
    expect((await t.payments()).tasks).toMatchObject([
      { id: t.firstTask, listed: true, alsoIn: [], maybeSame: [] },
      { id: t.secondTask, listed: true, alsoIn: [], maybeSame: [] },
    ])
  },
)

it('gives the later manual task precedence over a detected task', async () => {
  const t = await pair({ secondSource: 'nutzer' })
  expect((await t.payments()).tasks).toMatchObject([
    {
      id: t.secondTask,
      source: 'nutzer',
      listed: true,
      alsoIn: [
        {
          taskId: t.firstTask,
          documentId: t.firstLetter,
          letterDate: '2026-11-01',
          receivedAt: '2026-11-02T09:00:00.000Z',
        },
      ],
    },
  ])
})

it('uses the letter date for the hint about an untouched legacy task', async () => {
  const t = await pair({ firstLegacy: true, firstDay: '2025-11-01' })
  expect((await t.payments()).tasks).toMatchObject([
    {
      id: t.secondTask,
      listed: true,
      standsBehind: null,
      doneBefore: {
        task: {
          taskId: t.firstTask,
          documentId: t.firstLetter,
          letterDate: '2025-11-01',
          receivedAt: '2026-11-02T09:00:00.000Z',
        },
        doneOn: '2025-11-01',
      },
    },
  ])
})
