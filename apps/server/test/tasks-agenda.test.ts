import { expect, it } from 'vitest'
import { notesApp } from './notes-fixture.js'
import { taskApi } from './tasks-fixture.js'

it('orders payments, tasks and due follow-ups together and keeps the letter filters', async () => {
  const t = await notesApp()
  t.setClock('2026-12-01T11:00:00.000Z')
  const api = taskApi(t.client)

  function payment(letterDate: string, dueDate: string, senderName: string) {
    const caseId = t.newCase('Musterrechnung', senderName)
    return t.payment(caseId, t.letter({ caseId, letterDate, senderName }), {
      dueDate,
      dunningLevel: 0,
    })
  }

  const p1 = payment('2026-11-01', '2026-12-01', 'Musterverlag')
  const p2 = payment('2026-11-05', '2026-12-10', 'Kieselwerk Beispiel')
  const p3 = payment('2026-11-10', '2026-12-20', 'Muster-Kabeldienst')
  const t1Letter = t.letter({
    letterDate: '2026-11-02',
    senderName: 'Muster-Amt',
  })
  const t23Letter = t.letter({
    letterDate: '2026-11-06',
    senderName: 'Muster-Beratung',
  })
  const t4Letter = t.letter({
    letterDate: '2026-11-03',
    senderName: 'Muster-Lesedienst',
  })
  const wLetter = t.letter({
    letterDate: '2026-11-04',
    senderName: 'Baumuster Büro',
  })

  const t1 = await api.createTask({
    documentId: t1Letter,
    kind: 'frist',
    title: 'Widerspruch einlegen',
    dueOn: '2026-12-05',
  })
  const t2 = await api.createTask({
    documentId: t23Letter,
    kind: 'termin',
    title: 'Beratungstermin',
    dueOn: '2026-12-10',
    dueTime: '08:00',
  })
  const t3 = await api.createTask({
    documentId: t23Letter,
    kind: 'frist',
    title: 'Rückmeldung geben',
    dueOn: '2026-12-10',
  })
  const t4 = await api.createTask({
    documentId: t4Letter,
    kind: 'einreichen',
    title: 'Formular abgeben',
  })
  const noteId = await t.addNote({
    documentId: wLetter,
    text: 'Auf Rückruf warten',
    followUp: { on: '2026-12-10' },
  })
  const w = t.sqlite
    .prepare<[number], number>('SELECT id FROM task WHERE note_id = ?')
    .pluck()
    .get(noteId)
  expect(w).toEqual(expect.any(Number))

  t.setClock('2026-12-10T11:00:00.000Z')
  const labels = new Map([
    [`payment:${p1}`, 'P1'],
    [`payment:${p2}`, 'P2'],
    [`payment:${p3}`, 'P3'],
    [`task:${t1}`, 'T1'],
    [`task:${t2}`, 'T2'],
    [`task:${t3}`, 'T3'],
    [`task:${t4}`, 'T4'],
    [`task:${w}`, 'W'],
  ])
  const cases = [
    { query: '', order: ['P1', 'T1', 'P2', 'T2', 'T3', 'W', 'P3', 'T4'] },
    {
      query: '?sortierung=frist-ab',
      order: ['P3', 'P2', 'W', 'T3', 'T2', 'T1', 'P1', 'T4'],
    },
    {
      query: '?sortierung=briefdatum-auf',
      order: ['W', 'P1', 'T1', 'T4', 'P2', 'T2', 'T3', 'P3'],
    },
    {
      query: '?sortierung=briefdatum-ab',
      order: ['W', 'P3', 'T3', 'T2', 'P2', 'T4', 'T1', 'P1'],
    },
  ]
  for (const { query, order } of cases) {
    const { agenda } = await api.payments(query)
    expect(
      agenda.map(({ type, id }) => labels.get(`${type}:${id}`)),
      query || 'default frist-auf',
    ).toEqual(order)
  }
  const due = await api.payments()
  expect(due.summary).toMatchObject({ taskCount: 5, taskOverdueCount: 1 })
  expect(due.tasks.map(({ id, overdue }) => ({ id, overdue }))).toEqual([
    { id: t1, overdue: true },
    { id: t2, overdue: false },
    { id: t3, overdue: false },
    { id: w, overdue: false },
    { id: t4, overdue: false },
  ])
  expect(
    (await api.payments('?von=2026-11-06')).tasks.map(({ id }) => id),
  ).toEqual([t2, t3])
  expect(
    (await api.payments(`?absender=${t.sender('Muster-Amt')}`)).tasks.map(
      ({ id }) => id,
    ),
  ).toEqual([t1])
  const { items } = await api.documents('?aufgabe=offen')
  expect(
    items
      .map(({ id, openTaskId }) => [id, openTaskId])
      .sort(([a], [b]) => a! - b!),
  ).toEqual([
    [t1Letter, t1],
    [t23Letter, t2],
    [t4Letter, t4],
    [wLetter, w],
  ])

  t.setClock('2026-12-09T11:00:00.000Z')
  const before = await api.payments()
  expect(before.tasks.map(({ id }) => id)).toEqual([t1, t2, t3, t4])
  expect(before.summary.taskCount).toBe(4)
})
