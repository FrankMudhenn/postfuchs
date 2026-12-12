import type { TaskItem } from '@postfuchs/shared'
import { expect, it } from 'vitest'
import { letters } from './letters/letters.js'
import { analysisTasksApp, taskReading } from './tasks-fixture.js'

const objection = taskReading('frist', 'Widerspruch einlegen', '2026-12-22')
const documents = taskReading('einreichen', 'Unterlagen schicken', '2026-12-15')
const appointment = taskReading('termin', 'Beratungstermin', '2026-12-03', {
  due_time: '09:30',
})
const customerNumber = taskReading('sonstiges', 'Kundennummer notieren')
const offer = taskReading('entscheiden', 'Angebot prüfen', '2027-01-31')
const firstReadings = [objection, documents, appointment, customerNumber, offer]

it.each([
  {
    label: 'with detected tasks',
    manual: false,
    beforeRemoval: 5,
    afterRemoval: 4,
  },
  {
    label: 'with a manual task on the same letter',
    manual: true,
    beforeRemoval: 6,
    afterRemoval: 5,
  },
])(
  'preserves user changes across five analyses $label',
  async ({ manual, beforeRemoval, afterRemoval }) => {
    const t = await analysisTasksApp()
    const { id } = t.seed({
      lines: [
        'Erfundener Bescheid: Widerspruch bis 22.12.2026, Unterlagen bis 15.12.2026.',
        'Beratungstermin am 03.12.2026 um 09:30 Uhr. Bitte Kundennummer notieren.',
        'Das Angebot ist bis 31.01.2027 gültig.',
      ],
    })
    const manualId = manual
      ? await t.createTask({
          documentId: id,
          kind: 'frist',
          title: 'Musterakte ablegen',
          dueOn: '2026-12-28',
        })
      : null
    const manualExpected = manual
      ? [
          {
            id: manualId,
            documentId: id,
            source: 'nutzer',
            kind: 'frist',
            title: 'Musterakte ablegen',
            dueOn: '2026-12-28',
            dueTime: null,
            place: null,
            dueUncertain: false,
            state: 'offen',
            listed: true,
            overdue: false,
            doneAt: null,
          },
        ]
      : []
    const count = () =>
      t.sqlite
        .prepare('SELECT count(*) FROM task WHERE document_id = ?')
        .pluck()
        .get(id)
    const check = (tasks: TaskItem[], expected: Array<Partial<TaskItem>>) => {
      expect(tasks).toHaveLength(expected.length + (manual ? 1 : 0))
      expect(tasks).toEqual(
        expect.arrayContaining(
          [...expected, ...manualExpected].map((task) =>
            expect.objectContaining(task),
          ),
        ),
      )
    }

    const first = await t.runAnalysis(id, letters.info.expected, firstReadings)
    const a = first.find(
      (task) => task.source === 'ki' && task.kind === 'frist',
    )!.id
    const b = first.find((task) => task.kind === 'einreichen')!.id
    const c = first.find((task) => task.kind === 'termin')!.id
    const d = first.find((task) => task.kind === 'sonstiges')!.id
    const e = first.find((task) => task.kind === 'entscheiden')!.id
    check(first, [
      {
        id: a,
        state: 'offen',
        title: 'Widerspruch einlegen',
        dueOn: '2026-12-22',
      },
      {
        id: b,
        state: 'offen',
        title: 'Unterlagen schicken',
        dueOn: '2026-12-15',
      },
      {
        id: c,
        state: 'offen',
        title: 'Beratungstermin',
        dueOn: '2026-12-03',
        dueTime: '09:30',
      },
      { id: d, state: 'offen', title: 'Kundennummer notieren', dueOn: null },
      { id: e, state: 'offen', title: 'Angebot prüfen', dueOn: '2027-01-31' },
    ])

    const { send } = t.client
    expect(
      (await send('PUT', `/api/tasks/${a}/status`, { status: 'erledigt' }))
        .statusCode,
    ).toBe(200)
    expect(
      (await send('PUT', `/api/tasks/${b}/status`, { status: 'nicht_noetig' }))
        .statusCode,
    ).toBe(200)
    expect((await send('DELETE', `/api/tasks/${c}`)).statusCode).toBe(200)
    expect(
      (
        await send('PUT', `/api/tasks/${d}`, {
          kind: 'sonstiges',
          title: 'Kundennummer im Ordner notieren',
          dueOn: '2026-12-20',
        })
      ).statusCode,
    ).toBe(200)

    const preserved = [
      {
        id: a,
        kind: 'frist',
        state: 'erledigt',
        title: 'Widerspruch einlegen',
        dueOn: '2026-12-22',
        changedByUser: true,
      },
      {
        id: b,
        kind: 'einreichen',
        state: 'nicht_noetig',
        title: 'Unterlagen schicken',
        dueOn: '2026-12-15',
        changedByUser: true,
      },
      {
        id: d,
        kind: 'sonstiges',
        state: 'offen',
        title: 'Kundennummer im Ordner notieren',
        dueOn: '2026-12-20',
        changedByUser: true,
      },
    ] as const
    const deletedAppointment = () =>
      t.sqlite.prepare('SELECT id, deleted_at FROM task WHERE id = ?').get(c)

    const second = await t.runAnalysis(
      id,
      letters.info.expected,
      firstReadings,
      true,
    )
    check(second, [
      ...preserved,
      {
        id: e,
        kind: 'entscheiden',
        state: 'offen',
        title: 'Angebot prüfen',
        dueOn: '2027-01-31',
        changedByUser: false,
      },
    ])
    expect(count()).toBe(beforeRemoval)
    expect(deletedAppointment()).toEqual({
      id: c,
      deleted_at: '2026-11-23T11:00:00.000Z',
    })

    const third = await t.runAnalysis(
      id,
      letters.info.expected,
      [
        taskReading('frist', 'Widerspruch einlegen', '2026-12-29'),
        taskReading('termin', 'Beratungstermin', '2026-12-04', {
          due_time: '10:00',
        }),
        taskReading('entscheiden', 'Neues Angebot prüfen', '2027-02-28'),
        documents,
        customerNumber,
      ],
      true,
    )
    check(third, [
      ...preserved,
      {
        id: e,
        kind: 'entscheiden',
        state: 'offen',
        title: 'Neues Angebot prüfen',
        dueOn: '2027-02-28',
        changedByUser: false,
      },
    ])
    expect(count()).toBe(beforeRemoval)
    expect(deletedAppointment()).toEqual({
      id: c,
      deleted_at: '2026-11-23T11:00:00.000Z',
    })

    const fourth = await t.runAnalysis(id, letters.info.expected, [], true)
    check(fourth, [...preserved])
    expect(count()).toBe(afterRemoval)
    expect(
      t.sqlite.prepare('SELECT id FROM task WHERE id = ?').get(e),
    ).toBeUndefined()
    expect(deletedAppointment()).toEqual({
      id: c,
      deleted_at: '2026-11-23T11:00:00.000Z',
    })

    const fifth = await t.runAnalysis(
      id,
      letters.info.expected,
      [objection, taskReading('frist', 'Stellungnahme abgeben', '2027-03-01')],
      true,
    )
    check(fifth, [
      ...preserved,
      {
        source: 'ki',
        kind: 'frist',
        state: 'offen',
        title: 'Stellungnahme abgeben',
        dueOn: '2027-03-01',
        changedByUser: false,
      },
    ])
    expect(
      fifth.find((task) => task.title === 'Stellungnahme abgeben')?.id,
    ).toBeGreaterThan(e)
    expect(count()).toBe(beforeRemoval)
    expect(t.fake.calls).toHaveLength(5)
  },
)

it('keeps a detected task the user put off through a new analysis', async () => {
  const t = await analysisTasksApp()
  const { id } = t.seed({
    lines: ['Erfundener Bescheid: Widerspruch bis 22.12.2026.'],
  })
  const [first] = await t.runAnalysis(id, letters.info.expected, [objection])
  const deferred = await t.client.send('POST', '/api/tasks/defer', {
    ids: [first!.id],
    until: '2026-12-10',
    deadlineCleared: false,
    reason: null,
  })
  expect(deferred.statusCode, deferred.body).toBe(200)

  // Read with another date, then not at all: the task put off stays.
  const moved = taskReading('frist', 'Widerspruch einlegen', '2026-12-27')
  for (const readings of [[moved], []]) {
    const tasks = await t.runAnalysis(id, letters.info.expected, readings, true)
    expect(tasks).toEqual([
      expect.objectContaining({
        id: first!.id,
        dueOn: '2026-12-22',
        state: 'offen',
        listed: false,
        deferral: expect.objectContaining({
          until: '2026-12-10',
          returnsOn: '2026-12-10',
          state: 'zurueckgestellt',
        }),
      }),
    ])
  }
})
