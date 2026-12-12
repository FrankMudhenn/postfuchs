import { expect, it } from 'vitest'
import { letters } from './letters/letters.js'
import { analysisTasksApp, taskReading } from './tasks-fixture.js'

const day = '2026-12-15'
const objection = taskReading('frist', 'Bescheid prüfen', day)
const evidence = taskReading('frist', 'Belege einreichen', day)
const supplement = taskReading('frist', 'Beiblatt abgeben', day)
const reworded = taskReading('frist', 'Nachweise abgeben', day)
const unconfirmedVisit = taskReading('termin', 'Rücksprache', day)
const scheduledVisit = taskReading('termin', 'Sprechstunde', day, {
  due_time: '09:00',
})
const letter = letters.info.expected
const edits = {
  edit: {
    kind: 'entscheiden',
    title: 'Beratung abwarten',
    dueOn: '2026-12-20',
  },
  editDeadline: {
    kind: 'frist',
    title: 'Bescheid mit Beratung prüfen',
    dueOn: '2026-12-18',
  },
  rename: {
    kind: 'frist',
    title: 'Belege zur Beratung mitnehmen',
    dueOn: '2026-12-15',
  },
}

type Reading = ReturnType<typeof taskReading>
type ExpectedTask = readonly [
  id: number,
  title: string,
  state: 'offen' | 'erledigt' | 'nicht_noetig',
  dueOn: string | null,
  kind?: Reading['kind'],
  dueTime?: string,
]
type StoredTask = readonly [
  id: number,
  key: string | null,
  status: ExpectedTask[2],
  deletedAt: string | null,
]
type Stage = {
  readings: Reading[]
  expected: ExpectedTask[]
  reverseExpected?: ExpectedTask[]
  reverseReadings?: Reading[]
  stored?: StoredTask[]
  reverseStored?: StoredTask[]
}
type Scenario = {
  name: string
  initial: Reading[]
  actions?: Array<{
    id: number
    action: 'erledigt' | 'nicht_noetig' | 'delete' | keyof typeof edits
  }>
  oldKeys?: string[]
  manual?: { kind: Reading['kind']; title: string; dueOn: string }
  stages: Stage[]
}

function checkCases(scenarios: Scenario[]) {
  for (const scenario of scenarios) {
    const orders = scenario.stages.some(({ readings }) => readings.length > 1)
      ? [false, true]
      : [false]
    for (const reversed of orders) {
      it(`${scenario.name} (${reversed ? 'reverse' : 'forward'})`, async () => {
        const t = await analysisTasksApp()
        const { id } = t.seed({ lines: ['Erfundener Brief mit Aufgaben.'] })
        const initial = await t.runAnalysis(id, letter, scenario.initial)

        if (scenario.manual)
          expect(
            await t.createTask({ documentId: id, ...scenario.manual }),
          ).toBe(2)

        scenario.oldKeys?.forEach((key, index) => {
          const updated = t.sqlite
            .prepare('UPDATE task SET read_key = ? WHERE id = ?')
            .run(key, index + 1)
          expect(updated.changes).toBe(1)
        })

        for (const { id: taskId, action } of scenario.actions ?? []) {
          const task = initial.find((item) => item.id === taskId)!
          const route = `/api/tasks/${taskId}`
          const { send } = t.client
          const response =
            action === 'delete'
              ? await send('DELETE', route)
              : action === 'edit' ||
                  action === 'editDeadline' ||
                  action === 'rename'
                ? await send('PUT', route, edits[action])
                : await send('PUT', `${route}/status`, {
                    status: action,
                    seen: { version: task.version },
                  })
          expect(response.statusCode, response.body).toBe(200)
        }

        for (const {
          readings,
          expected,
          reverseExpected,
          reverseReadings,
          stored,
          reverseStored,
        } of scenario.stages) {
          const tasks = await t.runAnalysis(
            id,
            letter,
            reversed ? (reverseReadings ?? [...readings].reverse()) : readings,
            true,
          )
          const result = reversed ? (reverseExpected ?? expected) : expected
          expect(
            tasks
              .map(({ id, title, state, dueOn, kind, dueTime }) => ({
                id,
                title,
                state,
                dueOn,
                kind,
                dueTime,
              }))
              .sort((a, b) => a.id - b.id),
          ).toEqual(
            result.map(
              ([id, title, state, dueOn, kind = 'frist', dueTime = null]) => ({
                id,
                title,
                state,
                dueOn,
                kind,
                dueTime,
              }),
            ),
          )
          if (scenario.manual)
            expect(tasks.find((task) => task.id === 2)?.source).toBe('nutzer')
          const storedResult = reversed ? (reverseStored ?? stored) : stored
          if (storedResult)
            expect(
              t.sqlite
                .prepare(
                  'SELECT id, read_key, status, deleted_at FROM task WHERE document_id = ? ORDER BY id',
                )
                .raw()
                .all(id),
            ).toEqual(storedResult)
        }
      })
    }
  }
}

checkCases([
  {
    name: 'F04 exact reading belongs to the completed deadline',
    initial: [evidence, objection],
    actions: [{ id: 2, action: 'erledigt' }],
    stages: [
      {
        readings: [objection],
        expected: [[2, 'Bescheid prüfen', 'erledigt', '2026-12-15']],
      },
    ],
  },
  {
    name: 'F05 deleted deadline still matches fourteen days later',
    initial: [evidence],
    actions: [{ id: 1, action: 'delete' }],
    stages: [
      {
        readings: [taskReading('frist', 'Nachweise abgeben', '2026-12-29')],
        expected: [],
      },
    ],
  },
  {
    name: 'F06 keeps a directly deleted deadline hidden',
    initial: [supplement, evidence],
    actions: [{ id: 1, action: 'delete' }],
    stages: [{ readings: [reworded], expected: [] }],
  },
  {
    name: 'F07 keeps a completed and then deleted deadline hidden',
    initial: [supplement, evidence],
    actions: [
      { id: 1, action: 'erledigt' },
      { id: 1, action: 'delete' },
    ],
    stages: [{ readings: [reworded], expected: [] }],
  },
  {
    name: 'F10 respects a deletion in the middle of three candidates',
    initial: [objection, supplement, evidence],
    actions: [
      { id: 1, action: 'erledigt' },
      { id: 2, action: 'delete' },
    ],
    stages: [
      {
        readings: [reworded],
        expected: [[1, 'Bescheid prüfen', 'erledigt', '2026-12-15']],
        stored: [
          [1, 'frist|2026-12-15 |bescheid prüfen', 'erledigt', null],
          [
            2,
            'frist|2026-12-15 |nachweise abgeben',
            'offen',
            '2026-11-23T11:00:00.000Z',
          ],
        ],
      },
    ],
  },
  {
    name: 'F11 respects a deletion at the end of three candidates',
    initial: [objection, evidence, supplement],
    actions: [
      { id: 1, action: 'erledigt' },
      { id: 3, action: 'delete' },
    ],
    stages: [
      {
        readings: [reworded],
        expected: [[1, 'Bescheid prüfen', 'erledigt', '2026-12-15']],
        stored: [
          [1, 'frist|2026-12-15 |bescheid prüfen', 'erledigt', null],
          [
            3,
            'frist|2026-12-15 |nachweise abgeben',
            'offen',
            '2026-11-23T11:00:00.000Z',
          ],
        ],
      },
    ],
  },
  {
    name: 'F12 respects a deletion with old and current reading keys',
    initial: [objection, supplement, evidence],
    actions: [
      { id: 1, action: 'erledigt' },
      { id: 2, action: 'delete' },
    ],
    oldKeys: [
      'frist|2026-12-15|bescheid prüfen',
      'frist|2026-12-15|beiblatt abgeben',
      'frist|2026-12-15|belege einreichen',
    ],
    stages: [
      {
        readings: [objection, evidence],
        expected: [
          [1, 'Bescheid prüfen', 'erledigt', '2026-12-15'],
          [3, 'Belege einreichen', 'offen', '2026-12-15'],
        ],
        stored: [
          [1, 'frist|2026-12-15 |bescheid prüfen', 'erledigt', null],
          [
            2,
            'frist|2026-12-15|beiblatt abgeben',
            'offen',
            '2026-11-23T11:00:00.000Z',
          ],
          [3, 'frist|2026-12-15 |belege einreichen', 'offen', null],
        ],
      },
      {
        readings: [reworded],
        expected: [[1, 'Bescheid prüfen', 'erledigt', '2026-12-15']],
        stored: [
          [1, 'frist|2026-12-15 |bescheid prüfen', 'erledigt', null],
          [
            2,
            'frist|2026-12-15 |nachweise abgeben',
            'offen',
            '2026-11-23T11:00:00.000Z',
          ],
        ],
      },
    ],
  },
  {
    name: 'K01 keeps the open submission with legacy reading keys',
    initial: [
      taskReading('einreichen', 'Antrag einreichen', day),
      taskReading('einreichen', 'Belege einreichen', day),
    ],
    actions: [{ id: 1, action: 'erledigt' }],
    oldKeys: [
      'einreichen|2026-12-15|antrag einreichen',
      'einreichen|2026-12-15|belege einreichen',
    ],
    stages: [
      {
        readings: [taskReading('einreichen', 'Nachweise abgeben', day)],
        expected: [
          [1, 'Antrag einreichen', 'erledigt', '2026-12-15', 'einreichen'],
          [2, 'Nachweise abgeben', 'offen', '2026-12-15', 'einreichen'],
        ],
      },
    ],
  },
])

for (const [id, interimKind] of [
  ['K02', 'entscheiden'],
  ['K03', 'frist'],
] as const) {
  checkCases([
    {
      name: `${id} preserves appointment time priority across a kind change`,
      initial: [scheduledVisit, unconfirmedVisit],
      actions: [
        { id: 1, action: 'delete' },
        { id: 2, action: 'delete' },
      ],
      stages: [
        {
          readings: [taskReading(interimKind, 'Antwort wählen', day)],
          expected: [],
        },
        {
          readings: [
            taskReading('termin', 'Sprechstunde', '2026-12-16', {
              due_time: '09:00',
            }),
            taskReading('termin', 'Rücksprache', '2026-12-16'),
          ],
          expected: [[3, 'Rücksprache', 'offen', '2026-12-16', 'termin']],
        },
      ],
    },
  ])
}

checkCases([
  {
    name: 'E01 keeps both deadlines when the completed one is read exactly',
    initial: [objection, evidence],
    actions: [{ id: 1, action: 'erledigt' }],
    stages: [
      {
        readings: [objection, reworded],
        expected: [
          [1, 'Bescheid prüfen', 'erledigt', '2026-12-15'],
          [2, 'Nachweise abgeben', 'offen', '2026-12-15'],
        ],
      },
    ],
  },
  {
    name: 'E02 retains the priority for a reading on a different date',
    initial: [objection, evidence],
    actions: [{ id: 1, action: 'erledigt' }],
    stages: [
      {
        readings: [taskReading('frist', 'Nachweise abgeben', '2026-12-16')],
        expected: [[1, 'Bescheid prüfen', 'erledigt', '2026-12-15']],
      },
    ],
  },
  {
    name: 'E03 keeps a reworded undated deadline open',
    initial: [
      taskReading('frist', 'Bescheid prüfen'),
      taskReading('frist', 'Belege einreichen'),
    ],
    actions: [{ id: 1, action: 'erledigt' }],
    stages: [
      {
        readings: [taskReading('frist', 'Nachweise abgeben')],
        expected: [
          [1, 'Bescheid prüfen', 'erledigt', null],
          [2, 'Nachweise abgeben', 'offen', null],
        ],
      },
    ],
  },
  {
    name: 'E04 keeps the kind, title and date changed by the user',
    initial: [objection, evidence],
    actions: [{ id: 1, action: 'edit' }],
    stages: [
      {
        readings: [objection, reworded],
        expected: [
          [1, 'Beratung abwarten', 'offen', '2026-12-20', 'entscheiden'],
          [2, 'Nachweise abgeben', 'offen', '2026-12-15'],
        ],
      },
    ],
  },
  {
    name: 'E05 keeps the exactly recognized deletion hidden',
    initial: [objection, evidence],
    actions: [{ id: 1, action: 'delete' }],
    stages: [
      {
        readings: [objection, reworded],
        expected: [[2, 'Nachweise abgeben', 'offen', '2026-12-15']],
      },
    ],
  },
  {
    name: 'E06 removes the untouched deadline when nothing is read again',
    initial: [objection, evidence],
    actions: [{ id: 1, action: 'erledigt' }],
    stages: [
      {
        readings: [],
        expected: [[1, 'Bescheid prüfen', 'erledigt', '2026-12-15']],
      },
    ],
  },
  {
    name: 'N22 preserves the deletion when the answer is empty',
    initial: [objection, evidence, supplement],
    actions: [
      { id: 1, action: 'erledigt' },
      { id: 3, action: 'delete' },
    ],
    stages: [
      {
        readings: [],
        expected: [[1, 'Bescheid prüfen', 'erledigt', '2026-12-15']],
        stored: [
          [1, 'frist|2026-12-15 |bescheid prüfen', 'erledigt', null],
          [
            3,
            'frist|2026-12-15 |beiblatt abgeben',
            'offen',
            '2026-11-23T11:00:00.000Z',
          ],
        ],
      },
    ],
  },
  {
    name: 'E07 inserts the reading outside the fourteen-day gap',
    initial: [objection],
    actions: [{ id: 1, action: 'erledigt' }],
    stages: [
      {
        readings: [taskReading('frist', 'Nachweise abgeben', '2026-12-30')],
        expected: [
          [1, 'Bescheid prüfen', 'erledigt', '2026-12-15'],
          [2, 'Nachweise abgeben', 'offen', '2026-12-30'],
        ],
      },
    ],
  },
  {
    name: 'E08 retains an open deadline with legacy reading keys',
    initial: [objection, evidence],
    actions: [{ id: 1, action: 'erledigt' }],
    oldKeys: [
      'frist|2026-12-15|bescheid prüfen',
      'frist|2026-12-15|belege einreichen',
    ],
    stages: [
      {
        readings: [reworded],
        expected: [
          [1, 'Bescheid prüfen', 'erledigt', '2026-12-15'],
          [2, 'Nachweise abgeben', 'offen', '2026-12-15'],
        ],
      },
    ],
  },
  {
    name: 'E09 keeps the reworded open deadline next to one marked not needed',
    initial: [objection, evidence],
    actions: [{ id: 1, action: 'nicht_noetig' }],
    stages: [
      {
        readings: [reworded],
        expected: [
          [1, 'Bescheid prüfen', 'nicht_noetig', '2026-12-15'],
          [2, 'Nachweise abgeben', 'offen', '2026-12-15'],
        ],
      },
    ],
  },
  {
    name: 'E11 retains submission pairing in each input order',
    initial: [
      taskReading('einreichen', 'Bescheid prüfen', day),
      taskReading('einreichen', 'Belege einreichen', day),
    ],
    actions: [{ id: 1, action: 'erledigt' }],
    stages: [
      {
        readings: [
          taskReading('einreichen', 'Nachweise abgeben', day),
          taskReading('einreichen', 'Unterlagen ergänzen', day),
        ],
        expected: [
          [1, 'Bescheid prüfen', 'erledigt', '2026-12-15', 'einreichen'],
          [2, 'Unterlagen ergänzen', 'offen', '2026-12-15', 'einreichen'],
        ],
        reverseExpected: [
          [1, 'Bescheid prüfen', 'erledigt', '2026-12-15', 'einreichen'],
          [2, 'Nachweise abgeben', 'offen', '2026-12-15', 'einreichen'],
        ],
      },
    ],
  },
  {
    name: 'E14 removes the two missing deadlines after an exact match',
    initial: [objection, evidence, supplement],
    actions: [{ id: 1, action: 'erledigt' }],
    stages: [
      {
        readings: [objection, evidence, supplement, reworded],
        expected: [
          [1, 'Bescheid prüfen', 'erledigt', '2026-12-15'],
          [2, 'Belege einreichen', 'offen', '2026-12-15'],
          [3, 'Beiblatt abgeben', 'offen', '2026-12-15'],
          [4, 'Nachweise abgeben', 'offen', '2026-12-15'],
        ],
      },
      {
        readings: [reworded],
        expected: [
          [1, 'Bescheid prüfen', 'erledigt', '2026-12-15'],
          [4, 'Nachweise abgeben', 'offen', '2026-12-15'],
        ],
      },
    ],
  },
])

checkCases([
  {
    name: 'E17 preserves deletion priority in each input order',
    initial: [objection, evidence],
    actions: [{ id: 1, action: 'delete' }],
    stages: [
      {
        readings: [reworded, taskReading('frist', 'Unterlagen ergänzen', day)],
        expected: [[2, 'Unterlagen ergänzen', 'offen', '2026-12-15']],
        reverseExpected: [[2, 'Nachweise abgeben', 'offen', '2026-12-15']],
      },
    ],
  },
])

checkCases([
  {
    name: 'E22 preserves the legacy deletion already paired with a submission',
    initial: [supplement, evidence],
    actions: [{ id: 1, action: 'delete' }],
    oldKeys: [
      'frist|2026-12-15|beiblatt abgeben',
      'frist|2026-12-15|belege einreichen',
    ],
    stages: [
      {
        readings: [
          reworded,
          taskReading('einreichen', 'Vorlage versenden', day),
        ],
        expected: [[2, 'Nachweise abgeben', 'offen', '2026-12-15']],
        stored: [
          [
            1,
            'einreichen|2026-12-15 |vorlage versenden',
            'offen',
            '2026-11-23T11:00:00.000Z',
          ],
          [2, 'frist|2026-12-15 |nachweise abgeben', 'offen', null],
        ],
      },
    ],
  },
])

checkCases([
  {
    name: 'E15 keeps both an older user edit and the reworded open deadline',
    initial: [objection, evidence],
    actions: [{ id: 1, action: 'edit' }],
    oldKeys: [
      'frist|2026-12-15|bescheid prüfen',
      'frist|2026-12-15|belege einreichen',
    ],
    stages: [
      {
        readings: [reworded],
        expected: [
          [1, 'Beratung abwarten', 'offen', '2026-12-20', 'entscheiden'],
          [2, 'Nachweise abgeben', 'offen', '2026-12-15'],
        ],
      },
    ],
  },
  {
    name: 'E23 preserves a manually renamed competing deadline on repeated analysis',
    initial: [objection, evidence, supplement],
    actions: [
      { id: 1, action: 'erledigt' },
      { id: 2, action: 'rename' },
    ],
    stages: [
      {
        readings: [reworded],
        expected: [
          [1, 'Bescheid prüfen', 'erledigt', '2026-12-15'],
          [2, 'Belege zur Beratung mitnehmen', 'offen', '2026-12-15'],
        ],
      },
      {
        readings: [reworded],
        expected: [
          [1, 'Bescheid prüfen', 'erledigt', '2026-12-15'],
          [2, 'Belege zur Beratung mitnehmen', 'offen', '2026-12-15'],
        ],
      },
    ],
  },
  {
    name: 'E24 keeps an unrecognized user edit next to an exactly read deadline',
    initial: [objection, evidence, supplement],
    actions: [
      { id: 1, action: 'erledigt' },
      { id: 2, action: 'rename' },
    ],
    stages: [
      {
        readings: [objection, evidence, supplement, reworded],
        expected: [
          [1, 'Bescheid prüfen', 'erledigt', '2026-12-15'],
          [2, 'Belege zur Beratung mitnehmen', 'offen', '2026-12-15'],
          [3, 'Beiblatt abgeben', 'offen', '2026-12-15'],
          [4, 'Nachweise abgeben', 'offen', '2026-12-15'],
        ],
      },
      {
        readings: [reworded],
        expected: [
          [1, 'Bescheid prüfen', 'erledigt', '2026-12-15'],
          [2, 'Belege zur Beratung mitnehmen', 'offen', '2026-12-15'],
          [4, 'Nachweise abgeben', 'offen', '2026-12-15'],
        ],
      },
      {
        readings: [reworded],
        expected: [
          [1, 'Bescheid prüfen', 'erledigt', '2026-12-15'],
          [2, 'Belege zur Beratung mitnehmen', 'offen', '2026-12-15'],
          [4, 'Nachweise abgeben', 'offen', '2026-12-15'],
        ],
      },
    ],
  },
])

checkCases([
  {
    name: 'E20 leaves a previously unused completed row available for a submission',
    initial: [objection, evidence],
    actions: [{ id: 1, action: 'erledigt' }],
    oldKeys: [
      'frist|2026-12-15|bescheid prüfen',
      'frist|2026-12-15|belege einreichen',
    ],
    stages: [
      {
        readings: [
          reworded,
          taskReading('einreichen', 'Vorlage versenden', day),
        ],
        expected: [
          [1, 'Bescheid prüfen', 'erledigt', '2026-12-15'],
          [2, 'Nachweise abgeben', 'offen', '2026-12-15'],
        ],
        stored: [
          [1, 'einreichen|2026-12-15 |vorlage versenden', 'erledigt', null],
          [2, 'frist|2026-12-15 |nachweise abgeben', 'offen', null],
        ],
      },
    ],
  },
])

const additional = taskReading('frist', 'Unterlagen ergänzen', day)

checkCases([
  {
    name: 'F01 assigns a reworded deadline to the open row',
    initial: [objection, evidence],
    actions: [{ id: 1, action: 'erledigt' }],
    stages: [
      {
        readings: [reworded],
        expected: [
          [1, 'Bescheid prüfen', 'erledigt', '2026-12-15'],
          [2, 'Nachweise abgeben', 'offen', '2026-12-15'],
        ],
      },
    ],
  },
  {
    name: 'F02 assigns the open row even when it was inserted first',
    initial: [evidence, objection],
    actions: [{ id: 2, action: 'erledigt' }],
    stages: [
      {
        readings: [reworded],
        expected: [
          [1, 'Nachweise abgeben', 'offen', '2026-12-15'],
          [2, 'Bescheid prüfen', 'erledigt', '2026-12-15'],
        ],
      },
    ],
  },
  {
    name: 'F03 keeps both open deadlines on different days',
    initial: [
      taskReading('frist', 'Antrag vorbereiten', '2026-12-01'),
      evidence,
      objection,
    ],
    actions: [{ id: 3, action: 'erledigt' }],
    stages: [
      {
        readings: [
          taskReading('frist', 'Antrag ausfüllen', '2026-12-01'),
          reworded,
        ],
        expected: [
          [1, 'Antrag ausfüllen', 'offen', '2026-12-01'],
          [2, 'Nachweise abgeben', 'offen', '2026-12-15'],
          [3, 'Bescheid prüfen', 'erledigt', '2026-12-15'],
        ],
      },
    ],
  },
])

for (const [id, completed, status] of [
  ['F08', false, 'offen'],
  ['F09', true, 'erledigt'],
] as const) {
  const actions: NonNullable<Scenario['actions']> = []
  if (completed) actions.push({ id: 1, action: 'erledigt' })
  actions.push({ id: 1, action: 'delete' })
  checkCases([
    {
      name: `${id} respects the deletion with older reading keys`,
      initial: [supplement, evidence],
      actions,
      oldKeys: [
        'frist|2026-12-15|beiblatt abgeben',
        'frist|2026-12-15|belege einreichen',
      ],
      stages: [
        {
          readings: [reworded],
          expected: [],
          stored: [
            [
              1,
              'frist|2026-12-15 |nachweise abgeben',
              status,
              '2026-11-23T11:00:00.000Z',
            ],
          ],
        },
      ],
    },
  ])
}

checkCases([
  {
    name: 'E10 keeps both new wordings open across inputs and repeat analyses',
    initial: [objection, evidence],
    actions: [{ id: 1, action: 'erledigt' }],
    stages: [
      {
        readings: [reworded, additional],
        expected: [
          [1, 'Bescheid prüfen', 'erledigt', '2026-12-15'],
          [2, 'Nachweise abgeben', 'offen', '2026-12-15'],
          [3, 'Unterlagen ergänzen', 'offen', '2026-12-15'],
        ],
        stored: [
          [1, 'frist|2026-12-15 |bescheid prüfen', 'erledigt', null],
          [2, 'frist|2026-12-15 |nachweise abgeben', 'offen', null],
          [3, 'frist|2026-12-15 |unterlagen ergänzen', 'offen', null],
        ],
      },
      {
        readings: [additional, reworded],
        expected: [
          [1, 'Bescheid prüfen', 'erledigt', '2026-12-15'],
          [2, 'Nachweise abgeben', 'offen', '2026-12-15'],
          [3, 'Unterlagen ergänzen', 'offen', '2026-12-15'],
        ],
        stored: [
          [1, 'frist|2026-12-15 |bescheid prüfen', 'erledigt', null],
          [2, 'frist|2026-12-15 |nachweise abgeben', 'offen', null],
          [3, 'frist|2026-12-15 |unterlagen ergänzen', 'offen', null],
        ],
      },
    ],
  },
  {
    name: 'E12 assigns both open rows in a consistent title order',
    initial: [objection, evidence, supplement],
    actions: [{ id: 1, action: 'erledigt' }],
    stages: [
      {
        readings: [reworded, additional],
        expected: [
          [1, 'Bescheid prüfen', 'erledigt', '2026-12-15'],
          [2, 'Nachweise abgeben', 'offen', '2026-12-15'],
          [3, 'Unterlagen ergänzen', 'offen', '2026-12-15'],
        ],
      },
    ],
  },
  {
    name: 'E13 keeps the earlier open row and drops the surplus row on each analysis',
    initial: [objection, evidence, supplement],
    actions: [{ id: 1, action: 'erledigt' }],
    stages: [
      {
        readings: [reworded],
        expected: [
          [1, 'Bescheid prüfen', 'erledigt', '2026-12-15'],
          [2, 'Nachweise abgeben', 'offen', '2026-12-15'],
        ],
      },
      {
        readings: [reworded],
        expected: [
          [1, 'Bescheid prüfen', 'erledigt', '2026-12-15'],
          [2, 'Nachweise abgeben', 'offen', '2026-12-15'],
        ],
      },
    ],
  },
])

checkCases([
  {
    name: 'E16 uses an untouched neighboring deadline before inserting a row',
    initial: [
      objection,
      evidence,
      taskReading('frist', 'Beiblatt abgeben', '2026-12-16'),
    ],
    actions: [{ id: 1, action: 'erledigt' }],
    stages: [
      {
        readings: [reworded, additional],
        expected: [
          [1, 'Bescheid prüfen', 'erledigt', '2026-12-15'],
          [2, 'Nachweise abgeben', 'offen', '2026-12-15'],
          [3, 'Unterlagen ergänzen', 'offen', '2026-12-15'],
        ],
      },
    ],
  },
])

checkCases([
  {
    name: 'E18 keeps a submission from being absorbed by the displaced deadline',
    initial: [objection, evidence],
    actions: [{ id: 1, action: 'erledigt' }],
    stages: [
      {
        readings: [
          reworded,
          taskReading('einreichen', 'Vorlage versenden', day),
        ],
        expected: [
          [1, 'Bescheid prüfen', 'erledigt', '2026-12-15'],
          [2, 'Nachweise abgeben', 'offen', '2026-12-15'],
          [3, 'Vorlage versenden', 'offen', '2026-12-15', 'einreichen'],
        ],
        stored: [
          [1, 'frist|2026-12-15 |bescheid prüfen', 'erledigt', null],
          [2, 'frist|2026-12-15 |nachweise abgeben', 'offen', null],
          [3, 'einreichen|2026-12-15 |vorlage versenden', 'offen', null],
        ],
      },
    ],
  },
  {
    name: 'E19 keeps a neighboring reading from being absorbed by the displaced deadline',
    initial: [objection, evidence],
    actions: [{ id: 1, action: 'erledigt' }],
    stages: [
      {
        readings: [
          reworded,
          taskReading('frist', 'Unterlagen ergänzen', '2026-12-16'),
        ],
        expected: [
          [1, 'Bescheid prüfen', 'erledigt', '2026-12-15'],
          [2, 'Unterlagen ergänzen', 'offen', '2026-12-16'],
          [3, 'Nachweise abgeben', 'offen', '2026-12-15'],
        ],
        stored: [
          [1, 'frist|2026-12-15 |bescheid prüfen', 'erledigt', null],
          [2, 'frist|2026-12-16 |unterlagen ergänzen', 'offen', null],
          [3, 'frist|2026-12-15 |nachweise abgeben', 'offen', null],
        ],
      },
    ],
  },
])

checkCases([
  {
    name: 'E21 leaves the second completed row available for a submission',
    initial: [objection, supplement, evidence],
    actions: [
      { id: 1, action: 'erledigt' },
      { id: 2, action: 'erledigt' },
    ],
    stages: [
      {
        readings: [
          reworded,
          taskReading('einreichen', 'Vorlage versenden', day),
        ],
        expected: [
          [1, 'Bescheid prüfen', 'erledigt', '2026-12-15'],
          [2, 'Beiblatt abgeben', 'erledigt', '2026-12-15'],
          [3, 'Nachweise abgeben', 'offen', '2026-12-15'],
        ],
        stored: [
          [1, 'frist|2026-12-15 |bescheid prüfen', 'erledigt', null],
          [2, 'einreichen|2026-12-15 |vorlage versenden', 'erledigt', null],
          [3, 'frist|2026-12-15 |nachweise abgeben', 'offen', null],
        ],
      },
    ],
  },
])

checkCases([
  {
    name: 'N10 keeps the edited title and date in a same-day tie',
    initial: [objection, evidence],
    actions: [{ id: 1, action: 'editDeadline' }],
    stages: [
      {
        readings: [reworded],
        expected: [[1, 'Bescheid mit Beratung prüfen', 'offen', '2026-12-18']],
        stored: [[1, 'frist|2026-12-15 |nachweise abgeben', 'offen', null]],
      },
    ],
  },
  {
    name: 'N12 pairs the exact open reading before the reworded one',
    initial: [objection, evidence],
    actions: [{ id: 1, action: 'erledigt' }],
    stages: [
      {
        readings: [evidence, taskReading('frist', 'Bescheid nachlesen', day)],
        expected: [
          [1, 'Bescheid prüfen', 'erledigt', '2026-12-15'],
          [2, 'Belege einreichen', 'offen', '2026-12-15'],
        ],
        stored: [
          [1, 'frist|2026-12-15 |bescheid nachlesen', 'erledigt', null],
          [2, 'frist|2026-12-15 |belege einreichen', 'offen', null],
        ],
      },
    ],
  },
  {
    name: 'N13 retains a deletion and adds a reading fifteen days later',
    initial: [evidence],
    actions: [{ id: 1, action: 'delete' }],
    stages: [
      {
        readings: [taskReading('frist', 'Nachweise abgeben', '2026-12-30')],
        expected: [[2, 'Nachweise abgeben', 'offen', '2026-12-30']],
        stored: [
          [
            1,
            'frist|2026-12-15 |belege einreichen',
            'offen',
            '2026-11-23T11:00:00.000Z',
          ],
          [2, 'frist|2026-12-30 |nachweise abgeben', 'offen', null],
        ],
      },
    ],
  },
  {
    name: 'N17 retains input order for a deletion without an untouched deadline',
    initial: [supplement],
    actions: [{ id: 1, action: 'delete' }],
    stages: [
      {
        readings: [reworded, taskReading('frist', 'Formular vorlegen', day)],
        expected: [[2, 'Formular vorlegen', 'offen', '2026-12-15']],
        reverseExpected: [[2, 'Nachweise abgeben', 'offen', '2026-12-15']],
        stored: [
          [
            1,
            'frist|2026-12-15 |nachweise abgeben',
            'offen',
            '2026-11-23T11:00:00.000Z',
          ],
          [2, 'frist|2026-12-15 |formular vorlegen', 'offen', null],
        ],
        reverseStored: [
          [
            1,
            'frist|2026-12-15 |formular vorlegen',
            'offen',
            '2026-11-23T11:00:00.000Z',
          ],
          [2, 'frist|2026-12-15 |nachweise abgeben', 'offen', null],
        ],
      },
    ],
  },
  {
    name: 'N18 recognizes both exact titles on the same day',
    initial: [
      taskReading('frist', 'Widerspruch einlegen', day),
      taskReading('frist', 'Unterlagen nachreichen', day),
    ],
    actions: [{ id: 1, action: 'nicht_noetig' }],
    stages: [
      {
        readings: [
          taskReading('frist', 'Unterlagen nachreichen', day),
          taskReading('frist', 'Widerspruch einlegen', day),
        ],
        expected: [
          [1, 'Widerspruch einlegen', 'nicht_noetig', '2026-12-15'],
          [2, 'Unterlagen nachreichen', 'offen', '2026-12-15'],
        ],
        stored: [
          [1, 'frist|2026-12-15 |widerspruch einlegen', 'nicht_noetig', null],
          [2, 'frist|2026-12-15 |unterlagen nachreichen', 'offen', null],
        ],
      },
    ],
  },
  {
    name: 'N19 gives the reading to the closer untouched deadline',
    initial: [
      taskReading('frist', 'Widerspruch einlegen', '2026-12-01'),
      taskReading('frist', 'Falsch gelesen', '2026-12-10'),
    ],
    actions: [{ id: 2, action: 'delete' }],
    stages: [
      {
        readings: [taskReading('frist', 'Widerspruch einlegen', '2026-12-02')],
        expected: [[1, 'Widerspruch einlegen', 'offen', '2026-12-02']],
        stored: [
          [1, 'frist|2026-12-02 |widerspruch einlegen', 'offen', null],
          [
            2,
            'frist|2026-12-10 |falsch gelesen',
            'offen',
            '2026-11-23T11:00:00.000Z',
          ],
        ],
      },
    ],
  },
  {
    name: 'N20 matches reworded appointments by time',
    initial: [
      taskReading('termin', 'Beratung', '2026-12-03', { due_time: '09:00' }),
      taskReading('termin', 'Beratung', '2026-12-03', { due_time: '13:00' }),
    ],
    actions: [{ id: 1, action: 'erledigt' }],
    stages: [
      {
        readings: [
          taskReading('termin', 'Beratungstermin', '2026-12-03', {
            due_time: '13:00',
          }),
          taskReading('termin', 'Beratungstermin', '2026-12-03', {
            due_time: '09:00',
          }),
        ],
        expected: [
          [1, 'Beratung', 'erledigt', '2026-12-03', 'termin', '09:00'],
          [2, 'Beratungstermin', 'offen', '2026-12-03', 'termin', '13:00'],
        ],
        stored: [
          [1, 'termin|2026-12-03 09:00|beratungstermin', 'erledigt', null],
          [2, 'termin|2026-12-03 13:00|beratungstermin', 'offen', null],
        ],
      },
    ],
  },
  {
    name: 'N21 keeps the deadline the user already noted',
    initial: [taskReading('frist', 'Widerspruch einlegen', '2026-12-01')],
    manual: {
      kind: 'frist',
      title: 'Widerspruch, selbst notiert',
      dueOn: '2026-12-15',
    },
    stages: [
      {
        readings: [taskReading('frist', 'Widerspruch einlegen', day)],
        expected: [[2, 'Widerspruch, selbst notiert', 'offen', '2026-12-15']],
        stored: [[2, null, 'offen', null]],
      },
    ],
  },
  {
    name: 'F23 keeps new IDs stable for three same-day rewordings',
    initial: [objection, evidence],
    actions: [{ id: 1, action: 'erledigt' }],
    stages: [
      {
        readings: [
          reworded,
          taskReading('frist', 'Unterlagen ergänzen', day),
          taskReading('frist', 'Formular vorlegen', day),
        ],
        expected: [
          [1, 'Bescheid prüfen', 'erledigt', '2026-12-15'],
          [2, 'Formular vorlegen', 'offen', '2026-12-15'],
          [3, 'Nachweise abgeben', 'offen', '2026-12-15'],
          [4, 'Unterlagen ergänzen', 'offen', '2026-12-15'],
        ],
        stored: [
          [1, 'frist|2026-12-15 |bescheid prüfen', 'erledigt', null],
          [2, 'frist|2026-12-15 |formular vorlegen', 'offen', null],
          [3, 'frist|2026-12-15 |nachweise abgeben', 'offen', null],
          [4, 'frist|2026-12-15 |unterlagen ergänzen', 'offen', null],
        ],
      },
    ],
  },
])

const form = taskReading('frist', 'Formular vorlegen', day)
const submission = taskReading(
  'einreichen',
  'Aktenkopie schicken',
  '2026-12-17',
)
const decision = taskReading(
  'entscheiden',
  'Vorschlag beantworten',
  '2026-12-19',
)

checkCases([
  {
    name: 'N24 sorts only the free same-day deadline slots',
    initial: [objection, evidence],
    actions: [{ id: 1, action: 'erledigt' }],
    stages: [
      {
        readings: [additional, submission, form, decision, reworded],
        reverseReadings: [reworded, submission, form, decision, additional],
        expected: [
          [1, 'Bescheid prüfen', 'erledigt', '2026-12-15'],
          [2, 'Formular vorlegen', 'offen', '2026-12-15'],
          [3, 'Nachweise abgeben', 'offen', '2026-12-15'],
          [4, 'Aktenkopie schicken', 'offen', '2026-12-17', 'einreichen'],
          [5, 'Vorschlag beantworten', 'offen', '2026-12-19', 'entscheiden'],
          [6, 'Unterlagen ergänzen', 'offen', '2026-12-15'],
        ],
        stored: [
          [1, 'frist|2026-12-15 |bescheid prüfen', 'erledigt', null],
          [2, 'frist|2026-12-15 |formular vorlegen', 'offen', null],
          [3, 'frist|2026-12-15 |nachweise abgeben', 'offen', null],
          [4, 'einreichen|2026-12-17 |aktenkopie schicken', 'offen', null],
          [5, 'entscheiden|2026-12-19 |vorschlag beantworten', 'offen', null],
          [6, 'frist|2026-12-15 |unterlagen ergänzen', 'offen', null],
        ],
      },
    ],
  },
])
