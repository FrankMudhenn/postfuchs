import { expect, it, onTestFinished, vi } from 'vitest'
import { loadConfig } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import { listDocuments } from '../src/documents/queries.js'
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
