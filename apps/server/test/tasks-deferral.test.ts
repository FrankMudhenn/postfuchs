import type { DeferResponse, TaskDefer, TaskUndefer } from '@postfuchs/shared'
import { describe, expect, it } from 'vitest'
import { notesApp } from './notes-fixture.js'
import { taskApi } from './tasks-fixture.js'

process.env.TZ = 'Europe/Berlin'

async function setup() {
  const app = await notesApp()
  app.setClock('2026-12-01T11:00:00.000Z')
  const api = taskApi(app.client)
  const { send } = app.client

  function letter(seed: Parameters<typeof app.letter>[0] = {}) {
    return app.letter({ receivedAt: '2026-11-30 08:00:00', ...seed })
  }

  async function task({
    documentId = letter(),
    dueOn = '2027-03-01',
    title = 'Widerspruch einlegen',
  }: { documentId?: number; dueOn?: string | null; title?: string } = {}) {
    const id = await api.createTask({
      documentId,
      kind: dueOn === null ? 'sonstiges' : 'frist',
      title,
      dueOn,
    })
    return { id, documentId }
  }

  function defer(
    body: Omit<TaskDefer, 'deadlineCleared' | 'reason'> &
      Partial<Pick<TaskDefer, 'deadlineCleared' | 'reason'>>,
  ) {
    return send('POST', '/api/tasks/defer', {
      deadlineCleared: false,
      reason: null,
      ...body,
    })
  }

  async function deferOk(body: Parameters<typeof defer>[0]) {
    const response = await defer(body)
    expect(response.statusCode, response.body).toBe(200)
    return response.json<DeferResponse>()
  }

  function undefer(body: TaskUndefer) {
    return send('POST', '/api/tasks/undefer', body)
  }

  async function undeferOk(body: TaskUndefer) {
    const response = await undefer(body)
    expect(response.statusCode, response.body).toBe(200)
  }

  async function notes(documentId: number) {
    return (await api.history(documentId)).entries.filter(
      ({ kind }) => kind === 'notiz',
    )
  }

  async function trash(documentId: number) {
    const response = await send('POST', '/api/trash', { ids: [documentId] })
    expect(response.statusCode, response.body).toBe(200)
  }

  function recordAnalysis(
    documentId: number,
    startedAt: string,
    finishedAt: string,
  ) {
    app.sqlite
      .prepare(
        `INSERT INTO analysis_run (document_id, started_at, finished_at, outcome)
         VALUES (?, ?, ?, 'complete')`,
      )
      .run(documentId, startedAt, finishedAt)
    app.sqlite
      .prepare(`UPDATE document SET analysis_status = 'complete' WHERE id = ?`)
      .run(documentId)
  }

  return {
    ...app,
    ...api,
    letter,
    send,
    task,
    defer,
    deferOk,
    undefer,
    undeferOk,
    notes,
    trash,
    recordAnalysis,
  }
}

const ids = (items: { id: number }[]) => items.map(({ id }) => id)

describe('task deferral dates', () => {
  it('moves a task out of the main list and counts it there again on the chosen day', async () => {
    const t = await setup()
    const { id } = await t.task()
    const overdue = await t.task({
      dueOn: '2026-11-30',
      title: 'Formular abgeben',
    })
    let list = await t.payments()
    expect(ids(list.tasks)).toEqual([overdue.id, id])
    expect(list.deferredTasks).toEqual([])
    expect(list.summary).toMatchObject({
      taskCount: 2,
      taskDeferredCount: 0,
      taskOverdueCount: 1,
    })

    expect(await t.deferOk({ ids: [id], until: '2026-12-15' })).toEqual({
      ids: [id],
      deferredAt: '2026-12-01 11:00:00.000',
      backBeforeDeadline: [],
    })
    list = await t.payments()
    expect(ids(list.tasks)).toEqual([overdue.id])
    expect(list.agenda).toEqual([{ type: 'task', id: overdue.id }])
    expect(list.deferredTasks).toMatchObject([
      {
        id,
        title: 'Widerspruch einlegen',
        kind: 'frist',
        dueOn: '2027-03-01',
        state: 'offen',
        deferral: {
          until: '2026-12-15',
          returnsOn: '2026-12-15',
          deferredAt: '2026-12-01 11:00:00.000',
          deadlineCleared: false,
          state: 'zurueckgestellt',
          newLetter: null,
        },
      },
    ])
    expect(list.summary).toMatchObject({
      taskCount: 1,
      taskDeferredCount: 1,
      taskOverdueCount: 1,
    })

    t.setClock('2026-12-14T11:00:00.000Z')
    list = await t.payments()
    expect(ids(list.tasks)).toEqual([overdue.id])
    expect(list.deferredTasks).toMatchObject([
      { id, deferral: { state: 'zurueckgestellt' } },
    ])

    t.setClock('2026-12-15T11:00:00.000Z')
    list = await t.payments()
    expect(list.tasks).toMatchObject([
      { id: overdue.id },
      { id, deferral: { state: 'abgelaufen', newLetter: null } },
    ])
    expect(list.deferredTasks).toEqual([])
    expect(list.summary).toMatchObject({
      taskCount: 2,
      taskDeferredCount: 0,
      taskOverdueCount: 1,
    })
  })

  it('comes back three days before the deadline and can no longer be lifted', async () => {
    const t = await setup()
    const { id } = await t.task({ dueOn: '2026-12-10' })
    const result = await t.deferOk({ ids: [id], until: '2026-12-20' })
    expect(result.backBeforeDeadline).toEqual([id])

    t.setClock('2026-12-06T11:00:00.000Z')
    let list = await t.payments()
    expect(list.tasks).toEqual([])
    expect(list.deferredTasks).toMatchObject([
      { id, deferral: { state: 'zurueckgestellt', returnsOn: '2026-12-07' } },
    ])

    t.setClock('2026-12-07T11:00:00.000Z')
    list = await t.payments()
    expect(list.tasks).toMatchObject([
      {
        id,
        deferral: {
          until: '2026-12-20',
          returnsOn: '2026-12-07',
          state: 'frist',
          newLetter: null,
        },
      },
    ])
    expect(list.deferredTasks).toEqual([])

    const lift = await t.undefer({
      ids: [id],
      deferredAt: result.deferredAt,
      undo: false,
    })
    expect(lift.statusCode, lift.body).toBe(409)
    expect((await t.payments()).tasks).toMatchObject([
      { id, deferral: { state: 'frist' } },
    ])
  })

  it('keeps a task deferred after a cleared deadline and records the reason', async () => {
    const t = await setup()
    const { id, documentId } = await t.task({ dueOn: '2026-12-10' })
    const result = await t.deferOk({
      ids: [id],
      until: '2026-12-20',
      deadlineCleared: true,
      reason: 'Verlängerung vereinbart',
    })
    expect(result.backBeforeDeadline).toEqual([])
    expect(await t.notes(documentId)).toMatchObject([
      {
        kind: 'notiz',
        text: 'Aufgabe zurückgestellt bis 20.12.2026 (Frist ist geklärt). Grund: Verlängerung vereinbart',
        event: {
          event: 'task-deferred',
          params: {
            until: '2026-12-20',
            deadlineCleared: true,
            reason: 'Verlängerung vereinbart',
          },
        },
      },
    ])

    for (const now of [
      '2026-12-07T11:00:00.000Z',
      '2026-12-19T11:00:00.000Z',
    ]) {
      t.setClock(now)
      const list = await t.payments()
      expect(list.tasks).toEqual([])
      expect(list.deferredTasks).toMatchObject([
        {
          id,
          deferral: {
            state: 'zurueckgestellt',
            returnsOn: '2026-12-20',
            deadlineCleared: true,
          },
        },
      ])
      expect(list.summary.taskOverdueCount).toBe(0)
    }

    t.setClock('2026-12-20T11:00:00.000Z')
    const list = await t.payments()
    expect(list.deferredTasks).toEqual([])
    expect(list.tasks).toMatchObject([
      { id, deferral: { state: 'abgelaufen' } },
    ])
    expect(list.summary.taskOverdueCount).toBe(1)
  })

  it.each([null, '', '   '])(
    'rejects a cleared deadline with reason %j',
    async (reason) => {
      const t = await setup()
      const { id, documentId } = await t.task({ dueOn: '2026-12-10' })
      const response = await t.defer({
        ids: [id],
        until: '2026-12-20',
        deadlineCleared: true,
        reason,
      })
      expect(response.statusCode, response.body).toBe(400)
      expect(response.json()).toEqual({
        code: 'deferral-reason-required',
        message: 'Wenn die Frist geklärt ist, gib bitte einen Grund an.',
      })
      const list = await t.payments()
      expect(list.tasks).toMatchObject([{ id, deferral: null }])
      expect(list.deferredTasks).toEqual([])
      expect(await t.notes(documentId)).toEqual([])
    },
  )

  it('uses the chosen day for an undated task and writes no note without a reason', async () => {
    const t = await setup()
    const { id, documentId } = await t.task({
      dueOn: null,
      title: 'Unterlagen sichten',
    })
    const result = await t.deferOk({ ids: [id], until: '2026-12-15' })
    expect(result.backBeforeDeadline).toEqual([])
    expect((await t.history(documentId)).entries).toMatchObject([
      { kind: 'aufgabe', relatedTaskId: id },
    ])

    t.setClock('2026-12-14T11:00:00.000Z')
    const before = await t.payments()
    expect(before.tasks).toEqual([])
    expect(before.deferredTasks).toMatchObject([
      {
        id,
        kind: 'sonstiges',
        dueOn: null,
        deferral: { returnsOn: '2026-12-15', state: 'zurueckgestellt' },
      },
    ])

    t.setClock('2026-12-15T11:00:00.000Z')
    const after = await t.payments()
    expect(after.deferredTasks).toEqual([])
    expect(after.tasks).toMatchObject([
      { id, deferral: { state: 'abgelaufen' } },
    ])
  })

  it('returns the task at midnight in Berlin', async () => {
    const t = await setup()
    const { id } = await t.task()
    await t.deferOk({ ids: [id], until: '2026-12-15' })

    t.setClock('2026-12-14T22:59:00.000Z')
    const before = await t.payments()
    expect(before.tasks).toEqual([])
    expect(before.deferredTasks).toMatchObject([
      { id, deferral: { returnsOn: '2026-12-15', state: 'zurueckgestellt' } },
    ])

    t.setClock('2026-12-14T23:00:00.000Z')
    const after = await t.payments()
    expect(after.deferredTasks).toEqual([])
    expect(after.tasks).toMatchObject([
      { id, deferral: { state: 'abgelaufen' } },
    ])
  })

  it('offers the shared date choices from the server', async () => {
    const t = await setup()
    const response = await t.send('GET', '/api/payments/defer-choices')
    expect(response.statusCode, response.body).toBe(200)
    expect(response.json()).toEqual({
      today: '2026-12-01',
      tomorrow: '2026-12-02',
      inAWeek: '2026-12-08',
      inAMonth: '2027-01-01',
      latest: '2029-12-03',
      daysBeforeDeadline: 3,
    })
  })
})

describe('letters in a deferred task’s case', () => {
  it('brings a task back when another letter arrives later that day', async () => {
    const t = await setup()
    const caseId = t.newCase('Widerspruch')
    const { id } = await t.task({ documentId: t.letter({ caseId }) })
    const result = await t.deferOk({ ids: [id], until: '2026-12-20' })
    expect((await t.payments()).deferredTasks).toMatchObject([
      { id, deferral: { state: 'zurueckgestellt' } },
    ])

    t.setClock('2026-12-01T11:01:00.000Z')
    const answer = t.letter({
      caseId,
      docType: 'info',
      receivedAt: '2026-12-01 11:00:01',
    })
    let list = await t.payments()
    expect(list.deferredTasks).toEqual([])
    expect(list.tasks).toMatchObject([
      {
        id,
        deferral: {
          state: 'neuer-brief',
          newLetter: { documentId: answer, arrivedAt: '2026-12-01 11:00:01' },
        },
      },
    ])

    const lift = await t.undefer({
      ids: [id],
      deferredAt: result.deferredAt,
      undo: false,
    })
    expect(lift.statusCode, lift.body).toBe(409)
    list = await t.payments()
    expect(list.tasks).toMatchObject([
      {
        id,
        deferral: { state: 'neuer-brief', newLetter: { documentId: answer } },
      },
    ])
  })

  it.each([
    { label: 'a legacy letter', legacy: true },
    { label: 'a trashed letter', trashed: true },
    { label: 'a letter of another case', differentCase: true },
    { label: 'a letter that arrived before deferral', alreadyArrived: true },
  ])(
    'ignores $label',
    async ({ legacy, trashed, differentCase, alreadyArrived }) => {
      const t = await setup()
      const caseId = t.newCase('Widerspruch')
      const { id } = await t.task({ documentId: t.letter({ caseId }) })
      if (alreadyArrived) {
        const earlier = t.letter({ caseId, receivedAt: '2026-12-01 10:59:57' })
        t.recordAnalysis(
          earlier,
          '2026-12-01T10:59:58.000Z',
          '2026-12-01T10:59:59.000Z',
        )
      }
      await t.deferOk({ ids: [id], until: '2026-12-20' })

      t.setClock('2026-12-01T11:01:00.000Z')
      if (!alreadyArrived) {
        const documentId = t.letter({
          caseId: differentCase ? t.newCase('Auskunft') : caseId,
          receivedAt: '2026-12-01 11:00:01',
          legacy,
        })
        if (trashed) await t.trash(documentId)
      }
      const list = await t.payments()
      expect(list.tasks).toEqual([])
      expect(list.deferredTasks).toMatchObject([
        { id, deferral: { state: 'zurueckgestellt', newLetter: null } },
      ])
    },
  )

  it('ignores the task’s own letter when its first analysis finishes after deferral', async () => {
    const t = await setup()
    const caseId = t.newCase('Widerspruch')
    const documentId = t.letter({ caseId })
    t.sqlite
      .prepare(`UPDATE document SET analysis_status = 'pending' WHERE id = ?`)
      .run(documentId)
    const { id } = await t.task({ documentId })
    await t.deferOk({ ids: [id], until: '2026-12-20' })

    t.setClock('2026-12-01T11:02:00.000Z')
    t.recordAnalysis(
      documentId,
      '2026-12-01T11:00:10.000Z',
      '2026-12-01T11:01:00.000Z',
    )
    const list = await t.payments()
    expect(list.tasks).toEqual([])
    expect(list.deferredTasks).toMatchObject([
      { id, deferral: { state: 'zurueckgestellt', newLetter: null } },
    ])
  })

  it('ignores re-analysis of both the task’s letter and an already known letter in its case', async () => {
    const t = await setup()
    const caseId = t.newCase('Widerspruch')
    const { id, documentId } = await t.task({
      documentId: t.letter({ caseId }),
    })
    const other = t.letter({ caseId, receivedAt: '2026-11-30 09:00:00' })
    t.recordAnalysis(
      documentId,
      '2026-11-30T08:01:00.000Z',
      '2026-11-30T08:02:00.000Z',
    )
    t.recordAnalysis(
      other,
      '2026-11-30T09:01:00.000Z',
      '2026-11-30T09:02:00.000Z',
    )
    await t.deferOk({ ids: [id], until: '2026-12-20' })

    t.setClock('2026-12-02T11:00:00.000Z')
    t.recordAnalysis(
      documentId,
      '2026-12-02T10:01:00.000Z',
      '2026-12-02T10:02:00.000Z',
    )
    t.recordAnalysis(
      other,
      '2026-12-02T10:03:00.000Z',
      '2026-12-02T10:04:00.000Z',
    )
    const list = await t.payments()
    expect(list.tasks).toEqual([])
    expect(list.deferredTasks).toMatchObject([
      { id, deferral: { state: 'zurueckgestellt', newLetter: null } },
    ])
  })

  it.each([
    { receivedAt: '2026-12-19 23:00:00', now: '2026-12-19T23:01:00.000Z' },
    { receivedAt: '2026-12-21 08:00:00', now: '2026-12-21T11:00:00.000Z' },
  ])(
    'does not flag a letter arriving at $receivedAt on or after the return day',
    async ({ receivedAt, now }) => {
      const t = await setup()
      const caseId = t.newCase('Widerspruch')
      const { id } = await t.task({ documentId: t.letter({ caseId }) })
      await t.deferOk({ ids: [id], until: '2026-12-20' })

      t.setClock(now)
      t.letter({ caseId, receivedAt })
      const list = await t.payments()
      expect(list.deferredTasks).toEqual([])
      expect(list.tasks).toMatchObject([
        { id, deferral: { state: 'abgelaufen', newLetter: null } },
      ])
    },
  )

  it('keeps the deadline hint when a letter arrives on the earlier return day', async () => {
    const t = await setup()
    const caseId = t.newCase('Widerspruch')
    const { id } = await t.task({
      documentId: t.letter({ caseId }),
      dueOn: '2026-12-10',
    })
    await t.deferOk({ ids: [id], until: '2026-12-20' })

    t.setClock('2026-12-07T11:00:00.000Z')
    t.letter({ caseId, receivedAt: '2026-12-06 23:00:00' })
    const list = await t.payments()
    expect(list.deferredTasks).toEqual([])
    expect(list.tasks).toMatchObject([
      {
        id,
        deferral: { state: 'frist', returnsOn: '2026-12-07', newLetter: null },
      },
    ])
  })
})

describe('history and changes to a task deferral', () => {
  it('records the reason on the letter and removes the untouched note on undo', async () => {
    const t = await setup()
    const { id, documentId } = await t.task()
    const result = await t.deferOk({
      ids: [id],
      until: '2026-12-15',
      reason: 'Warte auf Antwort der Hausverwaltung',
    })
    expect(await t.notes(documentId)).toMatchObject([
      {
        kind: 'notiz',
        text: 'Aufgabe zurückgestellt bis 15.12.2026. Grund: Warte auf Antwort der Hausverwaltung',
      },
    ])

    await t.undeferOk({ ids: [id], deferredAt: result.deferredAt, undo: true })
    const list = await t.payments()
    expect(list.tasks).toMatchObject([{ id, deferral: null }])
    expect(list.deferredTasks).toEqual([])
    expect(await t.notes(documentId)).toEqual([])
  })

  it('keeps the shared note while another task still names it', async () => {
    const t = await setup()
    const documentId = t.letter()
    const first = await t.task({ documentId })
    const second = await t.task({ documentId, title: 'Formular abgeben' })
    const result = await t.deferOk({
      ids: [first.id, second.id],
      until: '2026-12-15',
      reason: 'Urlaub',
    })
    expect(await t.notes(documentId)).toHaveLength(1)

    await t.undeferOk({
      ids: [first.id],
      deferredAt: result.deferredAt,
      undo: true,
    })
    expect(await t.notes(documentId)).toMatchObject([
      { text: 'Aufgabe zurückgestellt bis 15.12.2026. Grund: Urlaub' },
    ])

    await t.undeferOk({
      ids: [second.id],
      deferredAt: result.deferredAt,
      undo: true,
    })
    expect(await t.notes(documentId)).toEqual([])
  })

  it('keeps the edited note on undo', async () => {
    const t = await setup()
    const { id, documentId } = await t.task()
    const result = await t.deferOk({
      ids: [id],
      until: '2026-12-15',
      reason: 'Warte auf Antwort der Hausverwaltung',
    })
    const entries = await t.notes(documentId)
    expect(entries).toHaveLength(1)
    const noteId = entries[0]!.id
    t.setClock('2026-12-02T11:00:00.000Z')
    const edit = await t.send('PUT', `/api/notes/${noteId}`, {
      kind: 'notiz',
      text: 'Die Hausverwaltung antwortet nächste Woche.',
      occurredAt: '2026-12-01T11:00:00.000Z',
    })
    expect(edit.statusCode, edit.body).toBe(200)

    await t.undeferOk({ ids: [id], deferredAt: result.deferredAt, undo: true })
    const list = await t.payments()
    expect(list.tasks).toMatchObject([{ id, deferral: null }])
    expect(list.deferredTasks).toEqual([])
    expect(await t.notes(documentId)).toMatchObject([
      {
        id: noteId,
        kind: 'notiz',
        text: 'Die Hausverwaltung antwortet nächste Woche.',
      },
    ])
  })

  it('keeps the original note when lifting the deferral', async () => {
    const t = await setup()
    const { id, documentId } = await t.task()
    const result = await t.deferOk({
      ids: [id],
      until: '2026-12-15',
      reason: 'Warte auf Antwort der Hausverwaltung',
    })

    await t.undeferOk({ ids: [id], deferredAt: result.deferredAt, undo: false })
    const list = await t.payments()
    expect(list.tasks).toMatchObject([{ id, deferral: null }])
    expect(list.deferredTasks).toEqual([])
    expect(await t.notes(documentId)).toMatchObject([
      {
        kind: 'notiz',
        text: 'Aufgabe zurückgestellt bis 15.12.2026. Grund: Warte auf Antwort der Hausverwaltung',
      },
    ])
  })

  it('rejects stale changes, accepts the matching timestamp and restores the first deferral on undo', async () => {
    const t = await setup()
    const { id, documentId } = await t.task({ dueOn: '2026-12-10' })
    const first = await t.deferOk({
      ids: [id],
      until: '2026-12-15',
      deadlineCleared: true,
      reason: 'Verlängerung vereinbart',
    })
    t.setClock('2026-12-02T11:00:00.000Z')

    for (const expectedDeferredAt of ['2026-12-01 10:59:59.000', null]) {
      const response = await t.defer({
        ids: [id],
        until: '2026-12-20',
        reason: 'Weitere Antwort erwartet',
        expectedDeferredAt,
      })
      expect(response.statusCode, response.body).toBe(409)
      expect(response.json()).toEqual({
        code: 'seen-changed',
        messageCode: 'deferral-changed',
        message:
          'Die Zurückstellung wurde inzwischen geändert. Bitte prüfe die Angaben und versuche es noch einmal.',
      })
      expect((await t.payments()).deferredTasks).toMatchObject([
        {
          id,
          deferral: {
            until: '2026-12-15',
            deadlineCleared: true,
            deferredAt: '2026-12-01 11:00:00.000',
          },
        },
      ])
      expect(await t.notes(documentId)).toMatchObject([
        {
          text: 'Aufgabe zurückgestellt bis 15.12.2026 (Frist ist geklärt). Grund: Verlängerung vereinbart',
        },
      ])
    }

    const second = await t.deferOk({
      ids: [id],
      until: '2026-12-20',
      reason: 'Weitere Antwort erwartet',
      expectedDeferredAt: first.deferredAt,
    })
    expect(second).toEqual({
      ids: [id],
      deferredAt: '2026-12-02 11:00:00.000',
      backBeforeDeadline: [id],
    })
    expect((await t.payments()).deferredTasks).toMatchObject([
      {
        id,
        deferral: {
          until: '2026-12-20',
          returnsOn: '2026-12-07',
          deadlineCleared: false,
          deferredAt: '2026-12-02 11:00:00.000',
        },
      },
    ])

    await t.undeferOk({ ids: [id], deferredAt: second.deferredAt, undo: true })
    const list = await t.payments()
    expect(list.tasks).toEqual([])
    expect(list.deferredTasks).toMatchObject([
      {
        id,
        deferral: {
          until: '2026-12-15',
          returnsOn: '2026-12-15',
          deadlineCleared: true,
          deferredAt: '2026-12-01 11:00:00.000',
          state: 'zurueckgestellt',
        },
      },
    ])
    expect(await t.notes(documentId)).toMatchObject([
      {
        text: 'Aufgabe zurückgestellt bis 15.12.2026 (Frist ist geklärt). Grund: Verlängerung vereinbart',
      },
    ])
  })
})

describe('rejected task deferrals', () => {
  it('rejects a follow-up attached to a note', async () => {
    const t = await setup()
    const documentId = t.letter()
    const noteId = await t.addNote({
      documentId,
      text: 'Auf Rückruf warten',
      followUp: { on: '2026-12-01' },
    })
    const [followUp] = (await t.payments()).tasks
    expect(followUp).toMatchObject({
      kind: 'wiedervorlage',
      note: { id: noteId },
    })
    const response = await t.defer({ ids: [followUp!.id], until: '2026-12-15' })
    expect(response.statusCode, response.body).toBe(409)
    const list = await t.payments()
    expect(list.tasks).toMatchObject([
      { id: followUp!.id, dueOn: '2026-12-01', deferral: null },
    ])
    expect(list.deferredTasks).toEqual([])
  })

  it('rejects a completed task', async () => {
    const t = await setup()
    const { id, documentId } = await t.task()
    const done = await t.send('PUT', `/api/tasks/${id}/status`, {
      status: 'erledigt',
    })
    expect(done.statusCode, done.body).toBe(200)
    const response = await t.defer({ ids: [id], until: '2026-12-15' })
    expect(response.statusCode, response.body).toBe(409)
    expect((await t.detail(documentId)).tasks).toMatchObject([
      { id, state: 'erledigt', deferral: null },
    ])
  })

  it('rejects an untouched detected task from a letter scanned as legacy', async () => {
    const t = await setup()
    const documentId = t.letter({ legacy: true, letterDate: '2025-10-20' })
    const id = t.sqlite
      .prepare<[number], number>(
        `INSERT INTO task (document_id, source, kind, title, due_on, created_at)
         VALUES (?, 'ki', 'frist', 'Unterlagen abgeben', '2025-11-15', '2026-11-30T08:01:00.000Z')
         RETURNING id`,
      )
      .pluck()
      .get(documentId)!
    const response = await t.defer({ ids: [id], until: '2026-12-15' })
    expect(response.statusCode, response.body).toBe(409)
    expect((await t.detail(documentId)).tasks).toMatchObject([
      { id, source: 'ki', state: 'altbestand', deferral: null },
    ])
  })

  it('rejects a task whose letter is in the trash', async () => {
    const t = await setup()
    const { id, documentId } = await t.task()
    await t.trash(documentId)
    const response = await t.defer({ ids: [id], until: '2026-12-15' })
    expect(response.statusCode, response.body).toBe(409)
  })

  it('rejects an unknown task number', async () => {
    const t = await setup()
    const response = await t.defer({ ids: [999], until: '2026-12-15' })
    expect(response.statusCode, response.body).toBe(409)
  })

  it('leaves every task and its history unchanged if one task in a batch is unknown', async () => {
    const t = await setup()
    const first = await t.task()
    const second = await t.task()
    const response = await t.defer({
      ids: [first.id, 999, second.id],
      until: '2026-12-15',
      reason: 'Warte auf Rückmeldung',
    })
    expect(response.statusCode, response.body).toBe(409)
    const list = await t.payments()
    expect(list.tasks).toMatchObject([
      { id: first.id, deferral: null },
      { id: second.id, deferral: null },
    ])
    expect(list.deferredTasks).toEqual([])
    expect(await t.notes(first.documentId)).toEqual([])
    expect(await t.notes(second.documentId)).toEqual([])
  })

  it('rolls back both tasks and their notes on a failed batch write or undo', async () => {
    const t = await setup()
    const first = await t.task()
    const second = await t.task()
    const ids = [first.id, second.id]
    const change = { ids, until: '2026-12-15', reason: 'Wait' }
    t.sqlite.exec(`
      CREATE TRIGGER reject_second BEFORE UPDATE OF deferred_until ON task
      WHEN EXISTS (SELECT 1 FROM task WHERE deferred_until IS NOT NULL)
      BEGIN SELECT RAISE(ABORT, 'Second update failed'); END;
    `)
    expect((await t.defer(change)).statusCode).toBe(500)
    expect((await t.payments()).tasks).toMatchObject([
      { id: first.id, deferral: null },
      { id: second.id, deferral: null },
    ])
    expect(await t.notes(first.documentId)).toEqual([])
    expect(await t.notes(second.documentId)).toEqual([])

    t.sqlite.exec('DROP TRIGGER reject_second')
    const { deferredAt } = await t.deferOk(change)
    t.sqlite.exec(`
      CREATE TRIGGER reject_delete BEFORE DELETE ON note
      BEGIN SELECT RAISE(ABORT, 'Cannot remove reason'); END;
    `)
    expect((await t.undefer({ ids, deferredAt, undo: true })).statusCode).toBe(
      500,
    )
    expect((await t.payments()).deferredTasks).toMatchObject([
      { id: first.id, deferral: { until: '2026-12-15' } },
      { id: second.id, deferral: { until: '2026-12-15' } },
    ])
    expect(await t.notes(first.documentId)).toHaveLength(1)
    expect(await t.notes(second.documentId)).toHaveLength(1)
  })

  it('rejects today and a day beyond the three-year limit', async () => {
    const t = await setup()
    const { id } = await t.task()
    const today = await t.defer({ ids: [id], until: '2026-12-01' })
    expect(today.statusCode, today.body).toBe(400)
    expect(today.json()).toEqual({
      code: 'deferral-date-past',
      message: 'Das Datum muss nach heute liegen.',
    })

    // 2029-12-03 is 1098 days after 2026-12-01.
    const tooFar = await t.defer({ ids: [id], until: '2029-12-04' })
    expect(tooFar.statusCode, tooFar.body).toBe(400)
    const list = await t.payments()
    expect(list.tasks).toMatchObject([{ id, deferral: null }])
    expect(list.deferredTasks).toEqual([])

    await t.deferOk({ ids: [id], until: '2029-12-03' })
    expect((await t.payments()).deferredTasks).toMatchObject([
      { id, deferral: { until: '2029-12-03', state: 'zurueckgestellt' } },
    ])
  })

  it('rejects an undefer request with a stale timestamp', async () => {
    const t = await setup()
    const { id } = await t.task()
    await t.deferOk({ ids: [id], until: '2026-12-15' })
    const response = await t.undefer({
      ids: [id],
      deferredAt: '2026-12-01 10:59:59.000',
      undo: true,
    })
    expect(response.statusCode, response.body).toBe(409)
    const list = await t.payments()
    expect(list.tasks).toEqual([])
    expect(list.deferredTasks).toMatchObject([
      {
        id,
        deferral: {
          until: '2026-12-15',
          state: 'zurueckgestellt',
          deferredAt: '2026-12-01 11:00:00.000',
        },
      },
    ])
  })
})

describe('deferred tasks in the agenda', () => {
  it('hides a completed task, restores its deferral on reopening and removes it on deletion', async () => {
    const t = await setup()
    const { id, documentId } = await t.task({ dueOn: '2026-12-10' })
    await t.deferOk({
      ids: [id],
      until: '2026-12-15',
      deadlineCleared: true,
      reason: 'Verlängerung vereinbart',
    })
    expect(ids((await t.payments()).deferredTasks)).toEqual([id])

    const done = await t.send('PUT', `/api/tasks/${id}/status`, {
      status: 'erledigt',
    })
    expect(done.statusCode, done.body).toBe(200)
    let list = await t.payments()
    expect(list.tasks).toEqual([])
    expect(list.deferredTasks).toEqual([])
    expect(list.summary.taskDeferredCount).toBe(0)

    t.setClock('2026-12-12T11:00:00.000Z')
    const reopen = await t.send('PUT', `/api/tasks/${id}/status`, {
      status: 'offen',
    })
    expect(reopen.statusCode, reopen.body).toBe(200)
    list = await t.payments()
    expect(list.tasks).toEqual([])
    expect(list.deferredTasks).toMatchObject([
      {
        id,
        deferral: {
          until: '2026-12-15',
          deadlineCleared: true,
          returnsOn: '2026-12-15',
          deferredAt: '2026-12-01 11:00:00.000',
          state: 'zurueckgestellt',
        },
      },
    ])

    const remove = await t.send('DELETE', `/api/tasks/${id}`)
    expect(remove.statusCode, remove.body).toBe(200)
    list = await t.payments()
    expect(list.tasks).toEqual([])
    expect(list.deferredTasks).toEqual([])
    expect((await t.detail(documentId)).tasks).toEqual([])

    t.setClock('2026-12-15T11:00:00.000Z')
    list = await t.payments()
    expect(list.tasks).toEqual([])
    expect(list.deferredTasks).toEqual([])
  })

  it('offers a sender whose only task is deferred and filters deferred tasks by sender', async () => {
    const t = await setup()
    const senderId = t.sender('Muster-Amt')
    const otherSenderId = t.sender('Muster-Verlag')
    const first = await t.task({
      documentId: t.letter({ senderName: 'Muster-Amt' }),
    })
    const second = await t.task({
      documentId: t.letter({ senderName: 'Muster-Verlag' }),
    })
    await t.deferOk({ ids: [first.id, second.id], until: '2026-12-15' })

    const list = await t.payments()
    expect(list.tasks).toEqual([])
    expect(ids(list.deferredTasks)).toEqual([first.id, second.id])
    expect(list.senders).toEqual([
      { id: senderId, name: 'Muster-Amt' },
      { id: otherSenderId, name: 'Muster-Verlag' },
    ])
    expect(
      ids((await t.payments(`?absender=${senderId}`)).deferredTasks),
    ).toEqual([first.id])
    expect(
      ids((await t.payments(`?absender=${otherSenderId}`)).deferredTasks),
    ).toEqual([second.id])
  })

  it('orders by return day, then due day with undated tasks last, then task number', async () => {
    const t = await setup()
    const undated = await t.task({ title: 'Unterlagen sichten', dueOn: null })
    const laterDue = await t.task({
      title: 'Stellung nehmen',
      dueOn: '2026-12-21',
    })
    const earlierDue = await t.task({
      title: 'Widerspruch einlegen',
      dueOn: '2026-12-17',
    })
    await t.deferOk({ ids: [undated.id], until: '2026-12-20' })
    const first = await t.deferOk({ ids: [laterDue.id], until: '2026-12-25' })
    await t.deferOk({
      ids: [earlierDue.id],
      until: '2026-12-20',
      deadlineCleared: true,
      reason: 'Verlängerung vereinbart',
    })

    expect((await t.payments()).deferredTasks).toMatchObject([
      {
        id: laterDue.id,
        dueOn: '2026-12-21',
        deferral: { returnsOn: '2026-12-18' },
      },
      {
        id: earlierDue.id,
        dueOn: '2026-12-17',
        deferral: { returnsOn: '2026-12-20' },
      },
      { id: undated.id, dueOn: null, deferral: { returnsOn: '2026-12-20' } },
    ])

    t.setClock('2026-12-02T11:00:00.000Z')
    await t.deferOk({
      ids: [laterDue.id],
      until: '2026-12-20',
      deadlineCleared: true,
      reason: 'Verlängerung vereinbart',
      expectedDeferredAt: first.deferredAt,
    })
    expect(ids((await t.payments()).deferredTasks)).toEqual([
      earlierDue.id,
      laterDue.id,
      undated.id,
    ])

    const edit = await t.send('PUT', `/api/tasks/${earlierDue.id}`, {
      kind: 'frist',
      title: 'Widerspruch einlegen',
      dueOn: '2026-12-21',
    })
    expect(edit.statusCode, edit.body).toBe(200)
    expect((await t.payments()).deferredTasks).toMatchObject([
      {
        id: laterDue.id,
        dueOn: '2026-12-21',
        deferral: { returnsOn: '2026-12-20' },
      },
      {
        id: earlierDue.id,
        dueOn: '2026-12-21',
        deferral: { returnsOn: '2026-12-20' },
      },
      { id: undated.id, dueOn: null, deferral: { returnsOn: '2026-12-20' } },
    ])
  })

  it('tracks payment and task deferrals independently until a new letter ends both', async () => {
    const t = await setup()
    const caseId = t.newCase('Musterrechnung')
    const documentId = t.letter({ caseId })
    const paymentId = t.payment(caseId, documentId, { dueDate: '2027-01-20' })
    const { id } = await t.task({ documentId })
    await t.deferOk({ ids: [id], until: '2026-12-20' })
    let list = await t.payments()
    expect(list.items).toMatchObject([{ id: paymentId, deferral: null }])
    expect(list.deferred).toEqual([])
    expect(ids(list.deferredTasks)).toEqual([id])
    expect(list.summary).toMatchObject({
      deferredCount: 0,
      taskDeferredCount: 1,
    })

    const paymentDeferral = await t.send('POST', '/api/payments/defer', {
      ids: [paymentId],
      until: '2026-12-25',
      deadlineCleared: false,
      reason: null,
    })
    expect(paymentDeferral.statusCode, paymentDeferral.body).toBe(200)
    list = await t.payments()
    expect(list.items).toEqual([])
    expect(list.tasks).toEqual([])
    expect(list.deferred).toMatchObject([
      {
        id: paymentId,
        deferral: { state: 'zurueckgestellt', returnsOn: '2026-12-25' },
      },
    ])
    expect(list.deferredTasks).toMatchObject([
      { id, deferral: { state: 'zurueckgestellt', returnsOn: '2026-12-20' } },
    ])
    expect(list.summary).toMatchObject({
      deferredCount: 1,
      taskDeferredCount: 1,
    })

    t.setClock('2026-12-02T11:00:00.000Z')
    const answer = t.letter({
      caseId,
      docType: 'info',
      receivedAt: '2026-12-02 08:00:00',
    })
    list = await t.payments()
    expect(list.deferred).toEqual([])
    expect(list.deferredTasks).toEqual([])
    expect(list.items).toMatchObject([
      {
        id: paymentId,
        deferral: { state: 'neuer-brief', newLetter: { documentId: answer } },
      },
    ])
    expect(list.tasks).toMatchObject([
      {
        id,
        deferral: { state: 'neuer-brief', newLetter: { documentId: answer } },
      },
    ])
    expect(list.summary).toMatchObject({
      deferredCount: 0,
      taskDeferredCount: 0,
    })
  })
})

describe('notes a later undo still brings back', () => {
  it('keeps the shared reason while a changed deferral still names it', async () => {
    const t = await setup()
    const documentId = t.letter()
    const first = await t.task({ documentId })
    const second = await t.task({ documentId, title: 'Formular abgeben' })
    const shared = await t.deferOk({
      ids: [first.id, second.id],
      until: '2026-12-15',
      reason: 'Urlaub',
    })
    t.setClock('2026-12-01T12:00:00.000Z')
    const changed = await t.deferOk({
      ids: [second.id],
      until: '2026-12-20',
      reason: 'Noch länger im Urlaub',
      expectedDeferredAt: shared.deferredAt,
    })
    const texts = async () =>
      (await t.notes(documentId)).map(({ text }) => text).sort()
    expect(await texts()).toEqual([
      'Aufgabe zurückgestellt bis 15.12.2026. Grund: Urlaub',
      'Aufgabe zurückgestellt bis 20.12.2026. Grund: Noch länger im Urlaub',
    ])

    // Undoing the first task's part: the change of the second still
    // brings the shared reason back, so it stays.
    await t.undeferOk({
      ids: [first.id],
      deferredAt: shared.deferredAt,
      undo: true,
    })
    expect(await texts()).toEqual([
      'Aufgabe zurückgestellt bis 15.12.2026. Grund: Urlaub',
      'Aufgabe zurückgestellt bis 20.12.2026. Grund: Noch länger im Urlaub',
    ])

    await t.undeferOk({
      ids: [second.id],
      deferredAt: changed.deferredAt,
      undo: true,
    })
    expect(await texts()).toEqual([
      'Aufgabe zurückgestellt bis 15.12.2026. Grund: Urlaub',
    ])

    await t.undeferOk({
      ids: [second.id],
      deferredAt: shared.deferredAt,
      undo: true,
    })
    expect(await texts()).toEqual([])
  })
})
