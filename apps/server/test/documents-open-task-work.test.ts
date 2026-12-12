import { expect, it, onTestFinished, vi } from 'vitest'
import { createCalendarStore } from '../src/caldav/store.js'
import { loadConfig } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import { listDocuments } from '../src/documents/queries.js'
import { taskBoard, taskStatusForLetters } from '../src/tasks/board.js'
import { deferTasks, undeferTasks } from '../src/tasks/defer-actions.js'
import { tempEnvironment } from './fixtures.js'

type Sqlite = ReturnType<typeof openDatabase>['sqlite']

function measureTaskWork(sqlite: Sqlite) {
  let taskRows = 0
  let caseReads = 0
  let documentReads = 0
  const prepare = sqlite.prepare.bind(sqlite)
  const spy = vi.spyOn(sqlite, 'prepare').mockImplementation((sql) => {
    const statement = prepare(sql)
    if (
      statement.reader &&
      statement
        .columns()
        .some(({ table, name }) => table === 'task' && name === 'documentId')
    ) {
      const all = statement.all.bind(statement)
      vi.spyOn(statement, 'all').mockImplementation((...args) => {
        const rows = all(...args) as {
          caseId: number | null
          documentId: number
        }[]
        taskRows += rows.length
        return rows.map((row) => {
          const { caseId, documentId } = row
          return Object.defineProperties(row, {
            caseId: {
              get() {
                caseReads++
                return caseId
              },
            },
            documentId: {
              get() {
                documentReads++
                return documentId
              },
            },
          })
        })
      })
    }
    return statement
  })
  onTestFinished(() => spy.mockRestore())
  return {
    get taskRows() {
      return taskRows
    },
    get caseReads() {
      return caseReads
    },
    get documentReads() {
      return documentReads
    },
  }
}

it.each([
  { filter: {}, rowLimit: 51, caseReadLimit: 400 },
  {
    filter: { aufgabe: 'offen' } as const,
    rowLimit: 160,
    caseReadLimit: 1_200,
  },
])(
  'bounds the task work for a filing page ($rowLimit rows)',
  ({ filter, rowLimit, caseReadLimit }) => {
    const { sqlite } = openDatabase(loadConfig(tempEnvironment()).dataDir)
    onTestFinished(() => {
      sqlite.close()
    })
    sqlite.exec(`
    INSERT INTO sender (id, name, normalized_name) VALUES (1, 'Muster', 'muster');
    WITH RECURSIVE ids(id) AS (VALUES (1) UNION ALL SELECT id+1 FROM ids WHERE id<160)
    INSERT INTO "case" (id, title, sender_id) SELECT id, 'Vorgang', 1 FROM ids;
    INSERT INTO document (id, sha256, source, original_file_name, original_path,
      letter_date, case_id, sender_id)
    SELECT id, printf('%064x', id), 'scan', 'brief.pdf', 'brief.pdf',
      '2026-11-20', CASE WHEN id=1 THEN 160 ELSE id END, 1 FROM "case";
    INSERT INTO task (id, document_id, source, kind, title, due_on, created_at)
    SELECT id, id, 'ki', 'frist', 'Antworten', '2026-12-01', '2026-11-20'
    FROM document;
  `)
    const work = measureTaskWork(sqlite)

    const { total, items } = listDocuments(
      sqlite,
      { ...filter, seite: 1, groesse: 50 },
      {
        analysisConfigured: false,
        today: '2026-11-22',
      },
    )

    expect(total).toBe(160)
    expect(items).toHaveLength(50)
    expect(
      items
        .slice(0, 2)
        .map(({ id, openTaskId, openTaskDocumentId }) => [
          id,
          openTaskId,
          openTaskDocumentId,
        ]),
    ).toEqual([
      [160, 1, 1],
      [159, 159, 159],
    ])
    expect(items.at(-1)?.id).toBe(111)
    expect.soft(work.taskRows).toBeGreaterThan(0)
    expect.soft(work.caseReads).toBeGreaterThan(0)
    expect.soft(work.taskRows).toBeLessThanOrEqual(rowLimit)
    expect(work.caseReads).toBeLessThanOrEqual(caseReadLimit)
  },
)

it('bounds the task comparisons when one case has many copies of an open deadline', () => {
  const { sqlite } = openDatabase(loadConfig(tempEnvironment()).dataDir)
  onTestFinished(() => {
    sqlite.close()
  })
  sqlite.exec(`
    INSERT INTO "case" (id, title) VALUES (1, 'Vorgang');
    WITH RECURSIVE ids(id) AS (VALUES (1) UNION ALL SELECT id+1 FROM ids WHERE id<1000)
    INSERT INTO document (id, sha256, source, original_file_name, original_path,
      letter_date, case_id)
    SELECT id, printf('%064x', id), 'scan', 'brief.pdf', 'brief.pdf',
      '2026-11-20', 1 FROM ids;
    INSERT INTO task (id, document_id, source, kind, title, due_on, created_at)
    SELECT id, id, 'ki', 'frist', 'Antworten', '2026-12-01', '2026-11-20'
    FROM document;
  `)
  const work = measureTaskWork(sqlite)

  const { total, items } = listDocuments(
    sqlite,
    { seite: 1, groesse: 50 },
    {
      analysisConfigured: false,
      today: '2026-11-22',
    },
  )

  expect(total).toBe(1000)
  expect(items).toHaveLength(50)
  expect(items[0]?.id).toBe(1000)
  expect(items.at(-1)?.id).toBe(951)
  expect([
    ...new Set(
      items.map(
        ({ openTaskId, openTaskDocumentId }) =>
          `${openTaskId}/${openTaskDocumentId}`,
      ),
    ),
  ]).toEqual(['1/1'])
  expect(work.taskRows).toBe(1000)
  expect(work.documentReads).toBeGreaterThan(0)
  expect(work.documentReads).toBeLessThanOrEqual(12_000)
})

const now = new Date('2026-11-22T11:00:00Z')
const today = '2026-11-22'
const deferredAt = '2026-11-22 11:00:00.000'

function taskCalendar() {
  const database = openDatabase(loadConfig(tempEnvironment()).dataDir)
  const { sqlite, db } = database
  onTestFinished(() => {
    sqlite.close()
  })
  sqlite.exec(`
    INSERT INTO user_account (id, username, password_hash, display_name)
    VALUES (1, 'test', 'unused', 'Test');
    INSERT INTO sender (id, name, normalized_name) VALUES (1, 'Muster', 'muster');
  `)
  const calendar = createCalendarStore(sqlite)
  const settings = {
    ...calendar.ensureSettings(now),
    calendarUrl: 'https://calendar.example/test/',
  }
  return {
    sqlite,
    wanted: () => calendar.wanted(settings, db),
    defer: (ids: number[], reason: string | null = null) =>
      deferTasks(
        database,
        { ids, until: '2026-12-01', deadlineCleared: false, reason },
        1,
        now,
      ),
    undefer: (ids: number[], undo: boolean) =>
      undeferTasks(
        database,
        { ids, deferredAt, undo },
        new Date('2026-11-22T11:01:00Z'),
      ),
  }
}

it('builds the 9,900 same-sender links for the board only', () => {
  const { sqlite, wanted, defer, undefer } = taskCalendar()
  sqlite.exec(`
    WITH RECURSIVE ids(id) AS (VALUES (1) UNION ALL SELECT id+1 FROM ids WHERE id<100)
    INSERT INTO "case" (id, title, sender_id) SELECT id, 'Case', 1 FROM ids;
    INSERT INTO document (id, sha256, source, original_file_name, original_path,
      letter_date, case_id, received_at)
    SELECT id, printf('%064x', id), 'scan', 'letter.pdf', 'letter.pdf',
      '2026-11-20', id, '2026-11-20 09:00:00' FROM "case";
    INSERT INTO task (id, document_id, source, kind, title, due_on, created_at)
    SELECT id+100, id, 'ki', 'frist', 'Reply', '2026-12-15', '2026-11-20'
    FROM document;
  `)
  const work = measureTaskWork(sqlite)
  expect(wanted().size).toBe(100)
  // Each cross-reference needs a letter ID. Allow linear work, well below
  // the 9,900 references a board would build for this fixture.
  expect(work.taskRows).toBeGreaterThan(0)
  expect.soft(work.documentReads).toBeLessThan(1_000)
  const before = work.taskRows
  expect(defer([101])).toEqual({ deferredAt, backBeforeDeadline: [] })
  expect(undefer([101], false)).toBe('ok')
  expect.soft(work.taskRows - before).toBeLessThanOrEqual(2)
  expect.soft(work.documentReads).toBeLessThan(1_000)

  const tasks = taskBoard(sqlite, today)
  expect(tasks).toHaveLength(100)
  expect(tasks.flatMap(({ maybeSame }) => maybeSame)).toHaveLength(9_900)
})

it('keeps hidden open tasks in the calendar and checks the whole case before changing a deferral', () => {
  const { sqlite, wanted, defer, undefer } = taskCalendar()
  sqlite.exec(`
    INSERT INTO "case" (id, title, sender_id) VALUES (1, 'Case', 1);
    WITH letters(id, case_id, legacy, deleted_at) AS (VALUES
      (11, 1, 0, NULL), (12, 1, 0, NULL), (13, NULL, 1, NULL),
      (14, NULL, 0, '2026-11-21'), (15, NULL, 0, NULL))
    INSERT INTO document (id, sha256, source, original_file_name, original_path,
      letter_date, case_id, legacy, deleted_at, sender_id, received_at)
    SELECT id, printf('%064x', id), 'scan', 'letter.pdf', 'letter.pdf',
      '2026-11-20', case_id, legacy, deleted_at, 1, '2026-11-20 09:00:00' FROM letters;
    INSERT INTO task (id, document_id, source, kind, title, due_on, created_at)
    SELECT id+10, id, 'ki', 'frist', 'Reply', '2026-12-15', '2026-11-20'
    FROM document;
    INSERT INTO note (id, document_id, kind, text, occurred_at, created_at)
    VALUES (1, 15, 'notiz', 'Internal note', '2026-11-20', '2026-11-20');
    INSERT INTO task (id, document_id, source, kind, title, due_on, created_at, note_id)
    VALUES (26, 15, 'nutzer', 'wiedervorlage', '', '2026-11-30', '2026-11-20', 1);
  `)
  expect(defer([25, 22], 'Copy')).toBe('conflict')
  expect(defer([23])).toBe('conflict')
  expect(defer([24])).toBe('letter-deleted')
  expect(defer([26])).toBe('follow-up')
  expect(defer([21, 25], 'Wait')).toEqual({
    deferredAt,
    backBeforeDeadline: [],
  })
  const board = () => taskBoard(sqlite, today)
  const status = () =>
    taskStatusForLetters(sqlite, today, [
      { id: 12, caseId: 1 },
      { id: 15, caseId: null },
    ])
  const initial = status()
  expect([...initial.openIds]).toEqual([21, 25, 26])
  expect([...initial.deferrals.values()]).toMatchObject([
    { taskId: 21, state: 'zurueckgestellt', returnsOn: '2026-12-01' },
    { taskId: 25, state: 'zurueckgestellt', returnsOn: '2026-12-01' },
  ])
  expect(
    board().map(({ id, open, listed, deferral }) => [
      id,
      open,
      listed,
      deferral?.state,
    ]),
  ).toEqual([
    [21, true, false, 'zurueckgestellt'],
    [22, false, false, undefined],
    [23, false, false, undefined],
    [25, true, false, 'zurueckgestellt'],
    [26, true, false, undefined],
  ])
  const entries = wanted()
  expect([...entries.keys()]).toEqual([21, 25, 26])
  expect(entries.get(26)!.file(now)).toContain('SUMMARY:Wiedervorlage: Muster')
  expect(entries.get(26)!.file(now)).not.toContain('Internal note')

  // A new letter with no task ends only the deferral in its case.
  sqlite.exec(`
    INSERT INTO document (id, sha256, source, original_file_name, original_path, case_id, received_at)
    VALUES (16, printf('%064x', 16), 'scan', 'reply.pdf', 'reply.pdf', 1, '2026-11-22 11:00:01');
  `)
  expect([...status().deferrals.values()]).toMatchObject([
    { taskId: 21, state: 'neuer-brief', newLetter: { documentId: 16 } },
    { taskId: 25, state: 'zurueckgestellt', newLetter: null },
  ])
  expect(undefer([25, 21], false)).toBe('conflict')
  expect(board().filter(({ open }) => open)).toMatchObject([
    {
      id: 21,
      listed: true,
      deferral: { state: 'neuer-brief', newLetter: { documentId: 16 } },
    },
    { id: 25, listed: false, deferral: { state: 'zurueckgestellt' } },
    { id: 26, listed: false, deferral: null },
  ])
  expect(undefer([25, 21], true)).toBe('ok')
  expect(board().filter(({ listed }) => listed)).toMatchObject([
    { id: 21, deferral: null },
    { id: 25, deferral: null },
  ])
  expect(sqlite.prepare('SELECT id FROM note').pluck().all()).toEqual([1])
})
