import { expect, it, vi } from 'vitest'
import { requestReanalysis } from '../src/analysis/queue.js'
import { addTag, assignCase, removeTag } from '../src/documents/queries.js'
import {
  addToFolderByHand,
  allowFolderAgain,
  refile,
  removeFromFolderByHand,
} from '../src/folders/filing.js'
import {
  deleteRule,
  dissolveFolder,
  makeFolder,
  updateRule,
} from '../src/folders/manage.js'
import { mergeSenders } from '../src/senders/queries.js'
import { moveToTrash, restoreFromTrash } from '../src/trash/trash.js'
import { analysisFixture } from './analysis-fixture.js'
import { message } from './fake-anthropic.js'
import {
  documentFolders,
  previewCounts,
  readShelf,
} from '../src/folders/queries.js'
import { folderData, foldersFixture } from './folders-fixture.js'
import { letters } from './letters/letters.js'

// Each full filing pass reads all rules, even if it writes no links.
function filingPasses(queries: [string][]) {
  return queries.filter(([sql]) => /\bFROM\s+filing_rule\b/iu.test(sql)).length
}

function expectNoFilingWrites(
  sqlite: ReturnType<typeof foldersFixture>['sqlite'],
  now: Date,
) {
  const changes = sqlite.prepare<[], number>('SELECT total_changes()').pluck()
  const before = changes.get()!
  refile(sqlite, now)
  expect(changes.get()! - before).toBe(0)
}

it('leaves ordinary tag links untouched and skips reading the letters without folders', () => {
  const f = foldersFixture()
  const { sqlite, now } = f
  f.letter(1)
  f.letter(2)
  sqlite.exec(`
    INSERT INTO tag (id, name, origin) VALUES (1, 'Haus', 'ai'), (2, 'Auto', 'ai');
    INSERT INTO document_tag (document_id, tag_id, origin, filed_by)
    VALUES (1, 1, 'ai', 'ai'), (2, 2, 'ai', 'case');
  `)

  const prepare = vi.spyOn(sqlite, 'prepare')
  try {
    expectNoFilingWrites(sqlite, now)
    expect(prepare).not.toHaveBeenCalledWith(
      expect.stringMatching(/\bFROM\s+document\b/iu),
    )
  } finally {
    prepare.mockRestore()
  }
  expect(f.links()).toEqual([
    [1, 1, 'ai', 'ai', null],
    [2, 2, 'ai', 'case', null],
  ])
})

it('matches sender, contract and letter type and uses the oldest rule per folder', () => {
  const f = foldersFixture()
  const { sqlite, now } = f
  const house = f.folder('Haus')
  const car = f.folder('Auto')
  const travel = f.folder('Reisen')
  f.sender(10, 'Wombat Wasser AG', 'wombat wasser')
  f.sender(20, 'Quokka Versicherung', 'quokka versicherung')
  f.letter(1, { senderId: 10, docType: 'bescheid' })
  f.letter(2, { senderId: 10, docType: 'info' })
  f.letter(3, { senderId: 20, docType: 'bescheid' })
  f.letter(4, { senderId: 20, docType: 'info' })
  sqlite.exec(`
    INSERT INTO contract (id, kind, provider_id, title)
    VALUES (20, 'versicherung', 20, 'Quokka Schutzbrief');
    INSERT INTO contract_document (document_id, contract_id) VALUES (1, 20);
  `)
  f.suggest(1, travel)
  refile(sqlite, now)
  expect(f.links()).toEqual([[1, 3, 'ai', 'ai', null]])

  f.rule(1, house, { senderId: 10 })
  f.rule(2, car, { contractId: 20 })
  f.rule(3, house, { docType: 'bescheid' })

  expect(f.links()).toEqual([
    [1, 1, 'ai', 'rule', 1],
    [1, 2, 'ai', 'rule', 2],
    [2, 1, 'ai', 'rule', 1],
    [3, 1, 'ai', 'rule', 3],
  ])
  expect(
    sqlite
      .prepare('SELECT id, last_filed_at FROM filing_rule ORDER BY id')
      .raw()
      .all(),
  ).toEqual([
    [1, '2026-11-28T10:00:00.000Z'],
    [2, '2026-11-28T10:00:00.000Z'],
    [3, '2026-11-28T10:00:00.000Z'],
  ])
})

it('inherits both hand-filed folders of another letter in its case', () => {
  const f = foldersFixture()
  const house = f.folder('Haus')
  const car = f.folder('Auto')
  const travel = f.folder('Reisen')
  f.caseFile(10)
  f.letter(1, { caseId: 10 })
  f.letter(2)
  f.hand(1, car)
  f.hand(1, house)
  f.suggest(2, travel)

  expect(assignCase(f, 2, { caseId: 10 })).toBe('ok')
  expect(f.links()).toEqual([
    [1, 1, 'user', null, null],
    [1, 2, 'user', null, null],
    [2, 1, 'ai', 'case', null],
    [2, 2, 'ai', 'case', null],
  ])
})

it('inherits a rule filing from a different letter in the same case', () => {
  const f = foldersFixture()
  const house = f.folder('Haus')
  f.caseFile(10)
  f.letter(1, { caseId: 10, docType: 'info' })
  f.letter(2, { caseId: 10 })

  f.rule(1, house, { docType: 'info' })
  expect(f.links()).toEqual([
    [1, 1, 'ai', 'rule', 1],
    [2, 1, 'ai', 'case', null],
  ])
})

it('ignores folders that another letter only received by case or analysis', () => {
  const f = foldersFixture()
  const { sqlite, now } = f
  const house = f.folder('Haus')
  const travel = f.folder('Reisen')
  f.caseFile(10)
  f.letter(1, { caseId: 10 })
  f.letter(2, { caseId: 10 })
  sqlite
    .prepare(
      `
    INSERT INTO document_tag (document_id, tag_id, origin, filed_by)
    VALUES (1, ?, 'ai', 'case'), (1, ?, 'ai', 'ai')
  `,
    )
    .run(house, travel)
  f.suggest(1, travel)

  expect(f.links()).toEqual([
    [1, 1, 'ai', 'case', null],
    [1, 2, 'ai', 'ai', null],
  ])
  refile(sqlite, now)
  expect(f.links()).toEqual([[1, 2, 'ai', 'ai', null]])
})

it('keeps the letters of a case together in every folder named by hand or by rule', () => {
  const f = foldersFixture()
  const { sqlite, now } = f
  const house = f.folder('Haus')
  const car = f.folder('Auto')
  f.caseFile(10)
  f.letter(1, { caseId: 10 })
  f.letter(2, { caseId: 10, docType: 'info' })
  f.letter(3, { caseId: 10 })
  f.hand(1, house)
  refile(sqlite, now)

  f.rule(1, car, { docType: 'info' })
  // Letter 1 lies in Haus by hand, the rule puts letter 2 into Auto: all
  // letters of the case lie in both.
  expect(f.links()).toEqual([
    [1, 1, 'user', null, null],
    [1, 2, 'ai', 'case', null],
    [2, 1, 'ai', 'case', null],
    [2, 2, 'ai', 'rule', 1],
    [3, 1, 'ai', 'case', null],
    [3, 2, 'ai', 'case', null],
  ])
})

it.each([
  {
    stage: 'case',
    initialRule: false,
    beforeRemoval: [
      [1, 1, 'ai', 'case', null],
      [2, 1, 'user', null, null],
    ],
    afterRemoval: [
      [1, 2, 'ai', 'ai', null],
      [2, 1, 'user', null, null],
    ],
    replacementRuleId: 1,
  },
  {
    stage: 'rule',
    initialRule: true,
    beforeRemoval: [[1, 1, 'ai', 'rule', 1]],
    afterRemoval: [[1, 2, 'ai', 'ai', null]],
    replacementRuleId: 2,
  },
  {
    stage: 'ai',
    initialRule: false,
    beforeRemoval: [
      [1, 1, 'ai', 'ai', null],
      [1, 2, 'ai', 'ai', null],
    ],
    afterRemoval: [[1, 2, 'ai', 'ai', null]],
    replacementRuleId: 1,
  },
])(
  'keeps a hand removal from $stage through a new rule and refiling',
  ({ stage, initialRule, beforeRemoval, afterRemoval, replacementRuleId }) => {
    const f = foldersFixture()
    const { sqlite, now } = f
    const house = f.folder('Haus')
    const car = f.folder('Auto')
    f.sender(10, 'Wombat Wasser AG', 'wombat wasser')
    f.caseFile(10)
    f.letter(1, {
      senderId: 10,
      docType: 'info',
      caseId: stage === 'case' ? 10 : null,
    })
    if (stage === 'case') {
      f.letter(2, { caseId: 10 })
      f.hand(2, house)
    }
    if (stage === 'ai') f.suggest(1, house)
    f.suggest(1, car)
    if (initialRule) f.rule(1, house, { senderId: 10 })
    refile(sqlite, now)
    expect(f.links()).toEqual(beforeRemoval)

    expect(removeFromFolderByHand(sqlite, 1, house, now)).toBe('ok')
    expect(f.links()).toEqual(afterRemoval)
    expect(f.removals()).toEqual([[1, 1]])

    f.rule(replacementRuleId, house, { docType: 'info' })
    expect(f.links()).toEqual(afterRemoval)
    expect(f.removals()).toEqual([[1, 1]])
    expectNoFilingWrites(sqlite, now)
    expect(f.links()).toEqual(afterRemoval)
    expect(f.removals()).toEqual([[1, 1]])

    expect(
      updateRule(sqlite, replacementRuleId, { enabled: false }, now),
    ).toEqual({ status: 'ok', id: replacementRuleId })
    expect(f.links()).toEqual(afterRemoval)
    expect(f.removals()).toEqual([[1, 1]])
    expect(allowFolderAgain(sqlite, 1, house, now)).toBe('ok')
    expect(f.links()).toEqual(beforeRemoval)
    expect(f.removals()).toEqual([])
  },
)

it('uses the next rule when the only folder from the case was removed', () => {
  const f = foldersFixture()
  const { sqlite } = f
  const house = f.folder('Haus')
  const car = f.folder('Auto')
  f.caseFile(10)
  f.letter(1, { caseId: 10 })
  f.letter(2, { caseId: 10, docType: 'info' })
  f.hand(1, house)
  sqlite
    .prepare(
      `
    INSERT INTO folder_removal (document_id, tag_id) VALUES (1, ?), (2, ?)
  `,
    )
    .run(car, house)

  f.rule(1, car, { docType: 'info' })
  expect(f.links()).toEqual([
    [1, 1, 'user', null, null],
    [2, 2, 'ai', 'rule', 1],
  ])
  expect(f.removals()).toEqual([
    [1, 2],
    [2, 1],
  ])
})

it('files a private letter by rule when its analysis suggestion was ignored', () => {
  const f = foldersFixture()
  const { sqlite, now } = f
  const house = f.folder('Haus')
  const car = f.folder('Auto')
  f.letter(1, { source: 'privat', docType: 'info' })
  f.letter(2)
  f.suggest(1, car)
  f.suggest(2, car)

  expect(f.links()).toEqual([])
  refile(sqlite, now)
  expect(f.links()).toEqual([[2, 2, 'ai', 'ai', null]])

  f.rule(1, house, { docType: 'info' })
  expect(f.links()).toEqual([
    [1, 1, 'ai', 'rule', 1],
    [2, 2, 'ai', 'ai', null],
  ])
})

it('keeps trashed links and only uses the rule filing again after restore', () => {
  const f = foldersFixture()
  const { sqlite, now } = f
  const house = f.folder('Haus')
  f.caseFile(10)
  f.letter(1, { caseId: 10, docType: 'info' })
  f.letter(2, { caseId: 10 })
  sqlite.exec(`
    INSERT INTO user_account (id, username, display_name, password_hash)
    VALUES (1, 'testkonto', 'Testkonto', 'unused-test-value');
  `)
  f.rule(1, house, { docType: 'info' })
  expect(f.links()).toEqual([
    [1, 1, 'ai', 'rule', 1],
    [2, 1, 'ai', 'case', null],
  ])

  expect(moveToTrash(f, [1], 1, now)).toEqual({ count: 1, analysing: [] })
  expect(f.links()).toEqual([[1, 1, 'ai', 'rule', 1]])
  expect(updateRule(sqlite, 1, { enabled: false }, now)).toEqual({
    status: 'ok',
    id: 1,
  })
  expectNoFilingWrites(sqlite, now)
  expect(f.links()).toEqual([[1, 1, 'ai', 'rule', 1]])
  expect(updateRule(sqlite, 1, { enabled: true }, now)).toEqual({
    status: 'ok',
    id: 1,
  })
  expect(f.links()).toEqual([[1, 1, 'ai', 'rule', 1]])

  expect(restoreFromTrash(f, [1])).toEqual({ count: 1 })
  expect(f.links()).toEqual([
    [1, 1, 'ai', 'rule', 1],
    [2, 1, 'ai', 'case', null],
  ])
})

it('previews a hand tag as a folder for both letters of a case with one filing pass', () => {
  const f = foldersFixture()
  const { sqlite } = f
  f.caseFile(10)
  f.letter(1, { caseId: 10 })
  f.letter(2, { caseId: 10 })
  sqlite.exec("INSERT INTO tag (id, name, origin) VALUES (1, 'Reise', 'user')")
  f.hand(1, 1)
  const makeTravelFolder = () => f.folder('Reise')

  const prepare = vi.spyOn(sqlite, 'prepare')
  try {
    expect(previewCounts(sqlite, makeTravelFolder)).toEqual({
      letters: 2,
      newlyFiled: 2,
      nowUnfiled: 0,
    })
    expect(filingPasses(prepare.mock.calls)).toBe(1)
  } finally {
    prepare.mockRestore()
  }
  expect(readShelf(sqlite).folders).toEqual([])
  expect(f.links()).toEqual([[1, 1, 'user', null, null]])

  expect(makeTravelFolder()).toBe(1)
  expect(f.links()).toEqual([
    [1, 1, 'user', null, null],
    [2, 1, 'ai', 'case', null],
  ])
})

it('previews rule changes by folder membership and rolls back links, reasons and timestamps', () => {
  const f = foldersFixture()
  const { sqlite, now } = f
  const house = f.folder('Haus')
  const car = f.folder('Auto')
  const travel = f.folder('Reisen')
  const water = f.folder('Wasser')
  f.letter(1, { docType: 'info' })
  f.letter(2, { docType: 'info' })
  f.letter(3)
  f.hand(3, house)
  f.suggest(1, car)
  f.suggest(1, house)
  f.suggest(2, water)
  f.rule(1, water, { docType: 'info' }, false)
  f.rule(2, travel, { docType: 'info' }, false)
  const enable = (id: number) => updateRule(sqlite, id, { enabled: true }, now)
  const ruleRows = () =>
    sqlite
      .prepare('SELECT id, enabled, last_filed_at FROM filing_rule ORDER BY id')
      .raw()
      .all()
  const originalLinks = [
    [1, 1, 'ai', 'ai', null],
    [1, 2, 'ai', 'ai', null],
    [2, 4, 'ai', 'ai', null],
    [3, 1, 'user', null, null],
  ]
  const originalRules = [
    [1, 0, null],
    [2, 0, null],
  ]
  expect(f.links()).toEqual(originalLinks)
  expect(ruleRows()).toEqual(originalRules)

  // Letter 2 stays in Wasser. Only its filing reason changes.
  expect(previewCounts(sqlite, () => enable(1))).toEqual({
    letters: 1,
    nowUnfiled: 0,
    newlyFiled: 0,
  })
  expect(f.links()).toEqual(originalLinks)
  expect(ruleRows()).toEqual(originalRules)
  expect(f.removals()).toEqual([])

  expect(enable(1)).toEqual({ status: 'ok', id: 1 })
  const waterLinks = [
    [1, 4, 'ai', 'rule', 1],
    [2, 4, 'ai', 'rule', 1],
    [3, 1, 'user', null, null],
  ]
  expect(f.links()).toEqual(waterLinks)
  expect(previewCounts(sqlite, () => enable(2))).toEqual({
    letters: 2,
    nowUnfiled: 0,
    newlyFiled: 0,
  })
  expect(f.links()).toEqual(waterLinks)
  expect(ruleRows()).toEqual([
    [1, 1, '2026-11-28T10:00:00.000Z'],
    [2, 0, null],
  ])

  expect(enable(2)).toEqual({ status: 'ok', id: 2 })
  expect(f.links()).toEqual([
    [1, 3, 'ai', 'rule', 2],
    [1, 4, 'ai', 'rule', 1],
    [2, 3, 'ai', 'rule', 2],
    [2, 4, 'ai', 'rule', 1],
    [3, 1, 'user', null, null],
  ])
  const later = new Date('2026-11-29T10:00:00.000Z')
  expectNoFilingWrites(sqlite, later)
  expect(ruleRows()).toEqual([
    [1, 1, '2026-11-28T10:00:00.000Z'],
    [2, 1, '2026-11-28T10:00:00.000Z'],
  ])
})

it('propagates a filing error and rolls back the rule preview', () => {
  const f = foldersFixture()
  const { sqlite, now } = f
  const house = f.folder('Haus')
  f.letter(1, { docType: 'info' })
  f.rule(1, house, { docType: 'info' }, false)
  sqlite.exec(`
    CREATE TEMP TRIGGER reject_stamp BEFORE UPDATE OF last_filed_at ON filing_rule
    BEGIN SELECT RAISE(ABORT, 'Cannot stamp rule'); END;
  `)

  expect(() =>
    previewCounts(sqlite, () => updateRule(sqlite, 1, { enabled: true }, now)),
  ).toThrow('Cannot stamp rule')
  expect(f.links()).toEqual([])
  expect(
    sqlite
      .prepare('SELECT enabled, last_filed_at FROM filing_rule')
      .raw()
      .all(),
  ).toEqual([[0, null]])
})

it('converts existing tags to hand filings and analysis suggestions when making a folder', () => {
  const f = foldersFixture()
  const { sqlite } = f
  const car = f.folder('Auto')
  f.letter(1)
  f.letter(2)
  f.letter(3, { docType: 'info' })
  sqlite.exec(`
    INSERT INTO tag (id, name, origin) VALUES (2, 'Haus', 'ai');
    INSERT INTO document_tag (document_id, tag_id, origin)
    VALUES (1, 2, 'user'), (2, 2, 'ai'), (3, 2, 'ai');
  `)
  f.rule(1, car, { docType: 'info' })

  expect(f.folder('Haus')).toBe(2)
  expect(
    sqlite
      .prepare('SELECT id, name, origin, shelf_position FROM tag ORDER BY id')
      .raw()
      .all(),
  ).toEqual([
    [1, 'Auto', 'user', 1],
    [2, 'Haus', 'user', 2],
  ])
  expect(f.links()).toEqual([
    [1, 2, 'user', null, null],
    [2, 2, 'ai', 'ai', null],
    [3, 1, 'ai', 'rule', 1],
  ])
  expect(
    sqlite
      .prepare(
        'SELECT document_id, tag_id FROM folder_suggestion ORDER BY document_id, tag_id',
      )
      .raw()
      .all(),
  ).toEqual([
    [2, 2],
    [3, 2],
  ])
})

it('adopts analysis keywords as suggestions only for non-private letters', () => {
  const f = foldersFixture()
  const { sqlite, now } = f
  f.letter(1)
  f.letter(2, { source: 'privat' })
  f.letter(3, { source: 'privat' })
  sqlite.exec(`
    UPDATE document SET deleted_at = '2026-11-28T09:00:00Z' WHERE id = 3;
    INSERT INTO tag (id, name, origin) VALUES (1, 'Waldpost', 'ai');
    INSERT INTO document_tag (document_id, tag_id, origin)
    VALUES (1, 1, 'ai'), (2, 1, 'ai'), (3, 1, 'ai');
  `)

  expect(
    makeFolder(
      sqlite,
      { name: 'Waldpost', color: 'gruen', aiFiling: true },
      now,
    ),
  ).toBe(1)
  expect(
    sqlite
      .prepare(
        'SELECT document_id, tag_id FROM folder_suggestion ORDER BY document_id, tag_id',
      )
      .raw()
      .all(),
  ).toEqual([[1, 1]])
})

it('preserves hand filings and removals when the analysis replaces keywords', async () => {
  const analysis = analysisFixture()
  const { sqlite, db, fake, worker, config } = analysis
  const f = folderData(analysis)
  const { now } = f
  const house = f.folder('Haus')
  const workshop = f.folder('Werkstatt')
  const personal = f.folder('Persönlich')
  const water = f.folder('Wasser')
  f.sender(10, 'Wombat Wasser AG', 'wombat wasser')
  f.letter(1, { archiveDir: config.archiveDir })
  f.rule(1, house, { docType: 'info' })
  f.rule(2, workshop, { senderId: 10 })
  f.rule(3, water, { docType: 'bescheid' })
  const reading = { ...letters.info.expected, sender_name: 'Wombat Wasser AG' }
  fake.replies.push(message({ ...reading, keywords: ['Zählerwechsel'] }))
  expect(await worker.runOnce()).toBe(1)
  expect(f.links()).toEqual([
    [1, 1, 'ai', 'rule', 1],
    [1, 2, 'ai', 'rule', 2],
    [1, 5, 'ai', null, null],
  ])
  expect(addToFolderByHand(sqlite, 1, personal, now)).toBe('ok')
  expect(removeFromFolderByHand(sqlite, 1, house, now)).toBe('ok')
  expect(f.links()).toEqual([
    [1, 2, 'ai', 'rule', 2],
    [1, 3, 'user', null, null],
    [1, 5, 'ai', null, null],
  ])
  expect(f.removals()).toEqual([[1, 1]])

  // Refiling could recreate a deleted filing or remove a keyword link to Haus
  // within the same transaction. Record those writes before checking the result.
  sqlite.exec(`
    CREATE TEMP TABLE filing_writes (operation TEXT, document_id INTEGER, tag_id INTEGER);
    CREATE TEMP TRIGGER record_filing_deletion AFTER DELETE ON document_tag
    WHEN OLD.filed_by IS NOT NULL
    BEGIN
      INSERT INTO filing_writes VALUES ('delete', OLD.document_id, OLD.tag_id);
    END;
    CREATE TEMP TRIGGER record_house_insertion AFTER INSERT ON document_tag
    WHEN NEW.document_id = 1 AND NEW.tag_id = 1
    BEGIN
      INSERT INTO filing_writes VALUES ('insert', NEW.document_id, NEW.tag_id);
    END;
  `)
  fake.replies.push(
    message({
      ...reading,
      document_type: 'bescheid',
      keywords: ['haus', 'Ablesung'],
    }),
  )
  expect(requestReanalysis(db, 1)).toBe(true)
  expect(await worker.runOnce()).toBe(1)
  expect(fake.calls).toHaveLength(2)
  expect(
    sqlite
      .prepare('SELECT analysis_status, doc_type FROM document WHERE id = 1')
      .raw()
      .get(),
  ).toEqual(['complete', 'bescheid'])
  expect(
    sqlite
      .prepare('SELECT operation, document_id, tag_id FROM filing_writes')
      .raw()
      .all(),
  ).toEqual([])
  expect(f.links()).toEqual([
    [1, 2, 'ai', 'rule', 2],
    [1, 3, 'user', null, null],
    [1, 4, 'ai', 'rule', 3],
    [1, 6, 'ai', null, null],
  ])
  expect(
    sqlite.prepare('SELECT name FROM tag WHERE id = 6').pluck().get(),
  ).toBe('Ablesung')
  expect(f.removals()).toEqual([[1, 1]])
})

it('keeps an analysis-created contract named in a filing rule after reanalysis', async () => {
  const analysis = analysisFixture()
  const { db, sqlite, fake, worker } = analysis
  const f = folderData(analysis)
  const house = f.folder('Haus')
  const letter = analysis.seed(letters.versicherung)
  const contracts = () =>
    sqlite.prepare('SELECT id, title, origin FROM contract').raw().all()
  const contractLinks = () =>
    sqlite
      .prepare('SELECT document_id, contract_id FROM contract_document')
      .raw()
      .all()

  fake.replies.push(message(letters.versicherung.expected))
  expect(await worker.runOnce()).toBe(1)
  expect(contracts()).toEqual([[1, 'Hausratversicherung', 'ai']])
  expect(contractLinks()).toEqual([[1, 1]])
  f.rule(1, house, { contractId: 1 })

  expect(requestReanalysis(db, letter.id)).toBe(true)
  fake.replies.push(message(letters.info.expected))
  expect(await worker.runOnce()).toBe(1)
  expect(analysis.getDocument(letter.id)?.analysisStatus).toBe('complete')
  expect(contractLinks()).toEqual([])
  expect(contracts()).toEqual([[1, 'Hausratversicherung', 'ai']])
  expect(
    sqlite
      .prepare('SELECT id, contract_id, tag_id, enabled FROM filing_rule')
      .raw()
      .all(),
  ).toEqual([[1, 1, 1, 1]])
})

it('adds and removes two ordinary tags on 50 letters without refiling the archive', () => {
  const f = foldersFixture()
  const { sqlite } = f
  // The chosen tag has the same name as an older folder.
  f.folder('HAUS')
  sqlite.exec("INSERT INTO tag (id, name) VALUES (2, 'Haus'), (3, 'Auto')")
  for (let id = 1; id <= 50; id++) f.letter(id)

  const prepare = vi.spyOn(sqlite, 'prepare')
  try {
    for (let id = 1; id <= 50; id++) {
      expect(addTag(sqlite, id, { tagId: 2 })).toBe('ok')
      expect(addTag(sqlite, id, { newName: 'Auto' })).toBe('ok')
    }
    expect(filingPasses(prepare.mock.calls)).toBe(0)
    expect(f.links()).toHaveLength(100)
    expect(f.links()).toContainEqual([1, 2, 'user', null, null])
    expect(f.links()).toContainEqual([50, 3, 'user', null, null])
    expect(
      sqlite
        .prepare(`SELECT count(*) FROM document WHERE user_fields = '["tags"]'`)
        .pluck()
        .get(),
    ).toBe(50)
    for (let id = 1; id <= 50; id++) {
      expect(removeTag(sqlite, id, 2)).toBe(true)
      expect(removeTag(sqlite, id, 3)).toBe(true)
    }
    expect(f.links()).toEqual([])
    expect(f.removals()).toEqual([])
    expect(filingPasses(prepare.mock.calls)).toBe(0)
  } finally {
    prepare.mockRestore()
  }
})

it('removes and hand-files a folder through the tag editor for the whole case', () => {
  const f = foldersFixture()
  const { sqlite, now } = f
  const house = f.folder('Haus')
  f.caseFile(10)
  f.letter(1, { caseId: 10, docType: 'info' })
  f.letter(2, { caseId: 10 })
  f.rule(1, house, { docType: 'info' })
  expect(f.links()).toEqual([
    [1, 1, 'ai', 'rule', 1],
    [2, 1, 'ai', 'case', null],
  ])

  expect(removeTag(sqlite, 1, house)).toBe(true)
  expect(f.links()).toEqual([])
  expect(f.removals()).toEqual([[1, 1]])
  expectNoFilingWrites(sqlite, now)
  expect(f.links()).toEqual([])

  expect(addTag(sqlite, 1, { name: 'haus' })).toBe('ok')
  expect(f.links()).toEqual([
    [1, 1, 'user', null, null],
    [2, 1, 'ai', 'case', null],
  ])
  expect(f.removals()).toEqual([])
  expectNoFilingWrites(sqlite, now)
  expect(f.links()).toEqual([
    [1, 1, 'user', null, null],
    [2, 1, 'ai', 'case', null],
  ])
})

it('lifts the old removal when assigning a dissolved folder as a tag', () => {
  const f = foldersFixture()
  const { sqlite, now } = f
  const house = f.folder('Haus')
  f.letter(1, { docType: 'info' })
  f.letter(2, { docType: 'info' })
  f.rule(1, house, { docType: 'info' })
  expect(removeFromFolderByHand(sqlite, 1, house, now)).toBe('ok')
  expect(removeFromFolderByHand(sqlite, 2, house, now)).toBe('ok')
  expect(dissolveFolder(sqlite, house, now)).toBe('ok')
  expect(f.removals()).toEqual([
    [1, 1],
    [2, 1],
  ])

  expect(addTag(sqlite, 1, { tagId: house })).toBe('ok')
  expect(f.removals()).toEqual([[2, 1]])
  expect(f.folder('Haus')).toBe(1)
  expect(f.links()).toEqual([[1, 1, 'user', null, null]])
  expect(f.removals()).toEqual([[2, 1]])
})

it('preserves every hand filing and removal across rule changes in a mixed archive', () => {
  const f = foldersFixture()
  const { sqlite, now } = f
  const house = f.folder('Haus')
  const car = f.folder('Auto')
  const travel = f.folder('Reisen')
  f.caseFile(10)
  f.sender(10, 'Wombat Wasser AG', 'wombat wasser')
  f.letter(1, { caseId: 10 })
  f.letter(2, { caseId: 10 })
  f.letter(3, { senderId: 10 })
  f.letter(4, { senderId: 10 })
  f.letter(5)
  f.hand(1, house)
  f.hand(3, car)
  f.suggest(3, travel)
  f.suggest(4, travel)
  f.suggest(5, car)
  sqlite
    .prepare(
      `
    INSERT INTO folder_removal (document_id, tag_id, created_at)
    VALUES (2, ?, '2026-11-20 10:00:00'), (4, ?, '2026-11-22 10:00:00')
  `,
    )
    .run(car, house)
  refile(sqlite, now)

  const expectHandsAndRemovals = () => {
    expect(
      sqlite
        .prepare(
          `
      SELECT document_id, tag_id, origin, filed_by, rule_id
      FROM document_tag WHERE origin = 'user' ORDER BY document_id, tag_id
    `,
        )
        .raw()
        .all(),
    ).toEqual([
      [1, 1, 'user', null, null],
      [3, 2, 'user', null, null],
    ])
    expect(
      sqlite
        .prepare(
          `
      SELECT document_id, tag_id, created_at FROM folder_removal ORDER BY document_id, tag_id
    `,
        )
        .raw()
        .all(),
    ).toEqual([
      [2, 2, '2026-11-20 10:00:00'],
      [4, 1, '2026-11-22 10:00:00'],
    ])
  }
  const fallbackLinks = [
    [1, 1, 'user', null, null],
    [2, 1, 'ai', 'case', null],
    [3, 2, 'user', null, null],
    [3, 3, 'ai', 'ai', null],
    [4, 3, 'ai', 'ai', null],
    [5, 2, 'ai', 'ai', null],
  ]
  expectHandsAndRemovals()
  expect(f.links()).toEqual(fallbackLinks)

  f.rule(1, house, { senderId: 10 })
  expectHandsAndRemovals()
  expect(f.links()).toEqual([
    [1, 1, 'user', null, null],
    [2, 1, 'ai', 'case', null],
    [3, 1, 'ai', 'rule', 1],
    [3, 2, 'user', null, null],
    [4, 3, 'ai', 'ai', null],
    [5, 2, 'ai', 'ai', null],
  ])

  expect(updateRule(sqlite, 1, { tagId: car }, now)).toEqual({
    status: 'ok',
    id: 1,
  })
  expectHandsAndRemovals()
  // The rule now names letter 3's own hand folder, which decides nothing:
  // its suggestion still applies.
  const changedLinks = [
    [1, 1, 'user', null, null],
    [2, 1, 'ai', 'case', null],
    [3, 2, 'user', null, null],
    [3, 3, 'ai', 'ai', null],
    [4, 2, 'ai', 'rule', 1],
    [5, 2, 'ai', 'ai', null],
  ]
  expect(f.links()).toEqual(changedLinks)

  expect(updateRule(sqlite, 1, { enabled: false }, now)).toEqual({
    status: 'ok',
    id: 1,
  })
  expectHandsAndRemovals()
  expect(f.links()).toEqual(fallbackLinks)

  expect(updateRule(sqlite, 1, { enabled: true }, now)).toEqual({
    status: 'ok',
    id: 1,
  })
  expectHandsAndRemovals()
  expect(f.links()).toEqual(changedLinks)

  expect(deleteRule(sqlite, 1, now)).toBe('ok')
  expectHandsAndRemovals()
  expect(f.links()).toEqual(fallbackLinks)
})

it('applies the merged sender rule to letters of the kept sender', () => {
  const f = foldersFixture()
  const { sqlite } = f
  const house = f.folder('Haus')
  f.sender(10, 'Wombat Wasser AG', 'wombat wasser')
  f.sender(20, 'Wombat Wasser Service', 'wombat wasser service')
  f.letter(1, { senderId: 10 })
  f.letter(2, { senderId: 20 })
  f.rule(1, house, { senderId: 20 })
  expect(f.links()).toEqual([[2, 1, 'ai', 'rule', 1]])

  expect(mergeSenders(f, 10, 20)).toBe('ok')
  expect(f.links()).toEqual([
    [1, 1, 'ai', 'rule', 1],
    [2, 1, 'ai', 'rule', 1],
  ])
  expect(
    sqlite.prepare('SELECT id, sender_id, tag_id FROM filing_rule').raw().all(),
  ).toEqual([[1, 10, 1]])
})

it('keeps the target sender rule enabled when the duplicate source rule was enabled', () => {
  const f = foldersFixture()
  const house = f.folder('Haus')
  f.sender(10, 'Wombat Wasser AG', 'wombat wasser')
  f.sender(20, 'Wombat Wasser Service', 'wombat wasser service')
  f.rule(1, house, { senderId: 20 })
  f.rule(2, house, { senderId: 10 }, false)

  expect(mergeSenders(f, 10, 20)).toBe('ok')
  expect(
    f.sqlite
      .prepare('SELECT id, sender_id, tag_id, enabled FROM filing_rule')
      .raw()
      .all(),
  ).toEqual([[2, 10, 1, 1]])
})

it.each([
  { targetDeclinedAt: null, kept: '2026-11-25T09:00:00.000Z' },
  {
    targetDeclinedAt: '2026-11-26T10:00:00.000Z',
    kept: '2026-11-26T10:00:00.000Z',
  },
])(
  'keeps $kept as the rule decline when merging into a sender with $targetDeclinedAt',
  ({ targetDeclinedAt, kept }) => {
    const f = foldersFixture()
    f.sender(10, 'Wombat Pegelwerk', 'wombat pegelwerk')
    f.sender(20, 'Wombat Pegeldienst', 'wombat pegeldienst')
    const decline = f.sqlite.prepare(
      'UPDATE sender SET folder_rule_declined_at = ? WHERE id = ?',
    )
    decline.run(targetDeclinedAt, 10)
    decline.run('2026-11-25T09:00:00.000Z', 20)

    expect(mergeSenders(f, 10, 20)).toBe('ok')
    expect(
      f.sqlite
        .prepare('SELECT id, folder_rule_declined_at FROM sender ORDER BY id')
        .raw()
        .all(),
    ).toEqual([[10, kept]])
  },
)

it('keeps hand filings and analysis keywords as tags when dissolving a folder, and restores it', () => {
  const f = foldersFixture()
  const { sqlite, now } = f
  const house = f.folder('Haus')
  f.caseFile(10)
  f.letter(1, { caseId: 10 })
  f.letter(2, { caseId: 10 })
  f.letter(3, { docType: 'info' })
  f.letter(4)
  f.hand(1, house)
  f.suggest(4, house)
  f.rule(1, house, { docType: 'info' })
  expect(f.links()).toEqual([
    [1, 1, 'user', null, null],
    [2, 1, 'ai', 'case', null],
    [3, 1, 'ai', 'rule', 1],
    [4, 1, 'ai', 'ai', null],
  ])

  expect(dissolveFolder(sqlite, house, now)).toBe('ok')
  expect(
    sqlite
      .prepare('SELECT id, name, origin, shelf_position FROM tag')
      .raw()
      .all(),
  ).toEqual([[1, 'Haus', 'user', null]])
  expect(f.links()).toEqual([
    [1, 1, 'user', null, null],
    [4, 1, 'ai', null, null],
  ])

  // Making it a folder again brings back what its rule and case filed.
  expect(
    makeFolder(sqlite, { name: 'haus', color: 'gruen', aiFiling: true }, now),
  ).toBe(house)
  expect(f.links()).toEqual([
    [1, 1, 'user', null, null],
    [2, 1, 'ai', 'case', null],
    [3, 1, 'ai', 'rule', 1],
    [4, 1, 'ai', 'ai', null],
  ])
})

it('does not bring back an analysis keyword when dissolving a folder after hand removal', () => {
  const f = foldersFixture()
  const { sqlite, now } = f
  const folder = f.folder('Waldpost')
  f.letter(1)
  f.suggest(1, folder)
  refile(sqlite, now)
  expect(f.links()).toEqual([[1, 1, 'ai', 'ai', null]])

  expect(removeFromFolderByHand(sqlite, 1, folder, now)).toBe('ok')
  expect(f.removals()).toEqual([[1, 1]])
  expect(f.links()).toEqual([])
  expect(dissolveFolder(sqlite, folder, now)).toBe('ok')

  expect(f.links()).toEqual([])
})

it('restores the original analysis keyword when dissolving a folder overridden by a rule', () => {
  const f = foldersFixture()
  const { sqlite, now } = f
  const car = f.folder('Auto')
  f.letter(1, { docType: 'info' })
  sqlite.exec(`
    INSERT INTO tag (id, name, origin) VALUES (2, 'Haus', 'ai');
    INSERT INTO document_tag (document_id, tag_id, origin) VALUES (1, 2, 'ai');
  `)
  const house = f.folder('Haus')
  expect(f.links()).toEqual([[1, 2, 'ai', 'ai', null]])
  f.rule(1, car, { docType: 'info' })
  expect(f.links()).toEqual([[1, 1, 'ai', 'rule', 1]])

  expect(dissolveFolder(sqlite, house, now)).toBe('ok')
  expect(f.links()).toEqual([
    [1, 1, 'ai', 'rule', 1],
    [1, 2, 'ai', null, null],
  ])
  expect(
    sqlite
      .prepare('SELECT name, shelf_position FROM tag WHERE id = 2')
      .raw()
      .get(),
  ).toEqual(['Haus', null])
})

it('files both letters of a case by analysis alongside their shared hand folder', () => {
  const f = foldersFixture()
  const { sqlite, now } = f
  const house = f.folder('Haus')
  const car = f.folder('Auto')
  f.caseFile(10)
  f.letter(1, { caseId: 10 })
  f.letter(2, { caseId: 10 })
  f.hand(1, house)
  f.hand(2, house)
  f.suggest(1, car)
  f.suggest(2, car)

  refile(sqlite, now)
  expect(f.links()).toEqual([
    [1, 1, 'user', null, null],
    [1, 2, 'ai', 'ai', null],
    [2, 1, 'user', null, null],
    [2, 2, 'ai', 'ai', null],
  ])
})

it('counts active letters by year in each folder, without a folder and across all folders', () => {
  const f = foldersFixture()
  const { sqlite } = f
  const house = f.folder('Haus')
  const car = f.folder('Auto')
  for (const id of [1, 2, 3, 4, 5, 6, 7]) f.letter(id)
  f.hand(1, house)
  f.hand(1, car)
  f.hand(2, house)
  f.hand(3, house)
  f.hand(5, house)
  f.hand(7, car)
  sqlite.exec(`
    UPDATE document SET letter_date = '2025-06-02' WHERE id = 1;
    UPDATE document SET received_at = '2024-12-31T23:45:00Z' WHERE id = 2;
    UPDATE document SET letter_date = '2024-05-04' WHERE id IN (3, 4);
    UPDATE document SET deleted_at = '2026-11-28T10:00:00Z' WHERE id = 5;
    UPDATE document SET received_at = 'unknown' WHERE id = 6;
    UPDATE document SET letter_date = 'unknown' WHERE id = 7;
  `)

  const shelf = readShelf(sqlite)
  expect(
    shelf.folders.map(({ name, letterCount, years }) => ({
      name,
      letterCount,
      years,
    })),
  ).toEqual([
    {
      name: 'Haus',
      letterCount: 3,
      years: [
        { year: '2025', letterCount: 2 },
        { year: '2024', letterCount: 1 },
      ],
    },
    { name: 'Auto', letterCount: 2, years: [{ year: '2025', letterCount: 1 }] },
  ])
  expect(shelf.unfiled).toEqual({
    letterCount: 2,
    years: [{ year: '2024', letterCount: 1 }],
  })
  expect(shelf.all).toEqual({
    letterCount: 6,
    years: [
      { year: '2025', letterCount: 2 },
      { year: '2024', letterCount: 2 },
    ],
  })
})

it('keeps an old analysis keyword of a private letter when the tag becomes a folder', () => {
  const f = foldersFixture()
  const { sqlite, now } = f
  f.letter(1, { source: 'privat', docType: 'info' })
  sqlite
    .prepare(`INSERT INTO tag (id, name, origin) VALUES (7, 'Haus', 'ai')`)
    .run()
  sqlite
    .prepare(
      `INSERT INTO document_tag (document_id, tag_id, origin) VALUES (1, 7, 'ai')`,
    )
    .run()

  expect(f.folder('Haus')).toBe(7)
  expect(f.links()).toEqual([[1, 7, 'ai', null, null]])
  // A rule naming the same folder adds no second link and removes nothing.
  f.rule(1, 7, { docType: 'info' })
  expectNoFilingWrites(sqlite, now)
  expect(f.links()).toEqual([[1, 7, 'ai', null, null]])
  // It is a keyword, not a folder: the letter counts as not filed.
  expect(documentFolders(sqlite, 1)).toEqual([])
  const shelf = readShelf(sqlite)
  expect(
    shelf.folders.map(({ name, letterCount }) => [name, letterCount]),
  ).toEqual([['Haus', 0]])
  expect(shelf.unfiled.letterCount).toBe(1)

  // Removing the keyword frees the link for the rule, without opting out.
  expect(removeTag(sqlite, 1, 7, 'tag')).toBe(true)
  expect(f.removals()).toEqual([])
  expect(f.links()).toEqual([[1, 7, 'ai', 'rule', 1]])
})

it('adds no second link when the analysis suggests a folder the letter lies in by hand', () => {
  const f = foldersFixture()
  const { sqlite, now } = f
  const house = f.folder('Haus')
  f.letter(1)
  f.hand(1, house)
  f.suggest(1, house)

  expectNoFilingWrites(sqlite, now)
  expect(f.links()).toEqual([[1, 1, 'user', null, null]])
})
