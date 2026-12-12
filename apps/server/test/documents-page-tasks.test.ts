import { expect, it, onTestFinished } from 'vitest'
import { loadConfig } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import { listDocuments } from '../src/documents/queries.js'
import { tempEnvironment } from './fixtures.js'

function filingWithTasks() {
  const { sqlite } = openDatabase(loadConfig(tempEnvironment()).dataDir)
  onTestFinished(() => {
    sqlite.close()
  })
  sqlite.exec(`
    INSERT INTO "case" (id, title) VALUES (1, 'Paper lanterns'),
      (2, 'Cardboard clock'), (3, 'Wooden gears');
    WITH letters(id, case_id, letter_date, deleted_at) AS (VALUES
      (1, 1, '2026-11-11', NULL), (2, 1, '2026-11-12', NULL),
      (3, 2, '2026-11-13', NULL), (4, 3, '2026-11-14', NULL),
      (5, 1, '2026-11-18', NULL), (6, 2, '2026-11-19', NULL),
      (7, 3, '2026-11-20', NULL), (8, 3, '2026-11-21', '2026-11-22T10:00:00Z')
    )
    INSERT INTO document (id, sha256, source, original_file_name, original_path,
      case_id, letter_date, received_at, deleted_at)
    SELECT id, printf('%064x', id), 'scan', 'letter.pdf', 'letter.pdf',
      case_id, letter_date, letter_date || ' 08:00:00', deleted_at FROM letters;

    -- The filing uses a fixed 50-letter page. Fill the space between the two groups.
    WITH RECURSIVE filler(id) AS (VALUES (101) UNION ALL SELECT id+1 FROM filler WHERE id<147)
    INSERT INTO document (id, sha256, source, original_file_name, original_path,
      case_id, letter_date, received_at)
    SELECT id, printf('%064x', id), 'scan', 'filler.pdf', 'filler.pdf',
      3, '2026-11-15', '2026-11-15 08:00:00' FROM filler;

    INSERT INTO task (id, document_id, source, kind, title, created_at, due_on,
      status, done_at, deferred_until, deferred_at)
    VALUES
      (5, 8, 'ki', 'frist', 'Check the gears', '2026-11-21', '2026-12-10',
        'offen', NULL, NULL, NULL),
      (11, 1, 'nutzer', 'frist', 'Check the lanterns', '2026-11-11', '2026-11-20',
        'offen', NULL, NULL, NULL),
      (12, 1, 'nutzer', 'sonstiges', 'Count the lanterns', '2026-11-11', NULL,
        'offen', NULL, NULL, NULL),
      (31, 3, 'nutzer', 'sonstiges', 'Check the clock', '2026-11-13', NULL,
        'offen', NULL, '2026-12-05', '2026-11-21 08:00:00.000'),
      (41, 4, 'ki', 'frist', 'Check the gears', '2026-11-14', '2026-12-10',
        'offen', NULL, NULL, NULL),
      (51, 5, 'ki', 'frist', 'Check the lanterns', '2026-11-18', '2026-11-20',
        'offen', NULL, NULL, NULL),
      (61, 6, 'nutzer', 'sonstiges', 'Fold the box', '2026-11-19', '2026-11-25',
        'erledigt', '2026-11-21 09:00:00', NULL, NULL),
      (71, 7, 'nutzer', 'sonstiges', 'Count the gears', '2026-11-20', NULL,
        'offen', NULL, NULL, NULL),
      (72, 7, 'nutzer', 'wiedervorlage', 'Recheck the gears', '2026-11-20', '2026-11-23',
        'offen', NULL, NULL, NULL);
  `)
  return sqlite
}

const options = { analysisConfigured: false, today: '2026-11-22' }

type FilingItem = ReturnType<typeof listDocuments>['items'][number]

function taskLinks(items: FilingItem[]) {
  return items.map(({ id, openTaskId, openTaskDocumentId }) => [
    id,
    openTaskId,
    openTaskDocumentId,
  ])
}

it('shows task links for each letter across filing pages', () => {
  const sqlite = filingWithTasks()
  const first = listDocuments(sqlite, { seite: 1, groesse: 50 }, options)

  expect(first.total).toBe(54)
  expect(first.items).toHaveLength(50)
  expect(first.items.at(-1)?.id).toBe(101)
  expect(taskLinks(first.items.slice(0, 3))).toEqual([
    [7, 71, 7], // The listed task wins over tomorrow's follow-up.
    [6, null, null], // The only task is done.
    [5, 11, 1], // The detected copy links to the open task on page two.
  ])
  for (const { openTaskId, openTaskDocumentId } of first.items.slice(3))
    expect([openTaskId, openTaskDocumentId]).toEqual([null, null])

  const second = listDocuments(sqlite, { seite: 2, groesse: 50 }, options)

  expect(second.total).toBe(54)
  expect(second.page).toBe(2)
  expect(second.pageCount).toBe(2)
  expect(taskLinks(second.items)).toEqual([
    [4, 41, 4], // The task in the trash does not hold this one back.
    [3, 31, 3], // Deferral leaves the task open in the filing.
    [2, null, null], // Tasks belong to a letter, even within the same case.
    [1, 11, 1], // The overdue task comes before the undated one.
  ])
})

it('filters the filing to letters with open task links', () => {
  const sqlite = filingWithTasks()
  const result = listDocuments(sqlite, { aufgabe: 'offen' }, options)

  expect(result.total).toBe(5)
  expect(result.pageCount).toBe(1)
  expect(taskLinks(result.items)).toEqual([
    [7, 71, 7],
    [5, 11, 1],
    [4, 41, 4],
    [3, 31, 3],
    [1, 11, 1],
  ])
})
