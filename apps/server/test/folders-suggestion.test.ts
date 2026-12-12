import { expect, it } from 'vitest'
import type { AiProvider } from '@postfuchs/shared'
import { requestReanalysis } from '../src/analysis/queue.js'
import { readDocumentPdf } from '../src/analysis/read-pdf.js'
import { refile, removeFromFolderByHand } from '../src/folders/filing.js'
import {
  deleteRule,
  dissolveFolder,
  updateFolder,
} from '../src/folders/manage.js'
import { offeredFolders } from '../src/folders/suggestion.js'
import { analysisFixture } from './analysis-fixture.js'
import { message } from './fake-anthropic.js'
import { openAiResponse } from './fake-openai.js'
import { folderData, foldersFixture } from './folders-fixture.js'
import { letters } from './letters/letters.js'

function suggestionFixture(
  options: Parameters<typeof analysisFixture>[0] = {},
) {
  const f = analysisFixture(options)
  const data = folderData(f)
  const { id } = f.seed({ lines: ['Wombat Wasser', 'Erfundene Mitteilung'] })
  const reply = options.provider === 'openai' ? openAiResponse : message

  async function analyse(folder: string) {
    f.fake.replies.push(
      reply({ ...letters.info.expected, keywords: [], folder }),
    )
    expect(await f.worker.runOnce()).toBe(1)
    expect(f.getDocument(id)?.analysisStatus).toBe('complete')
  }

  const suggestions = () =>
    f.sqlite
      .prepare(
        'SELECT document_id, tag_id FROM folder_suggestion ORDER BY document_id',
      )
      .raw()
      .all()

  return { ...f, ...data, id, analyse, suggestions }
}

function expectAnthropicPrompt(body: unknown, prompt: string) {
  expect(body).toMatchObject({
    messages: [
      {
        role: 'user',
        content: expect.arrayContaining([{ type: 'text', text: prompt }]),
      },
    ],
  })
}

it('keeps ordinary tags and folders switched off before sending out of every request', async () => {
  const f = suggestionFixture({
    readPdf: async (config, document) => {
      const pdf = await readDocumentPdf(config, document)
      expect(updateFolder(f.sqlite, 2, { aiFiling: false })).toBe('ok')
      return pdf
    },
  })
  f.folder('Mondgarten')
  f.folder('Sternwarte')
  f.sqlite
    .prepare(
      "INSERT INTO tag (name, origin, ai_filing) VALUES ('Wolkenpost', 'user', 1)",
    )
    .run()

  await f.analyse('')

  expect(f.fake.calls).toHaveLength(1)
  for (const { body } of f.fake.calls) {
    const request = JSON.stringify(body)
    expect(request).not.toContain('Sternwarte')
    expect(request).not.toContain('Wolkenpost')
    expectAnthropicPrompt(
      body,
      'Extract the data from this letter.\nFolders: ["Mondgarten"]',
    )
  }
})

it('offers empty and mixed folders, protecting private letters even in the trash', async () => {
  const f = suggestionFixture()
  f.folder('Drachenwiese')
  const privateOnly = f.folder('Fuchsbau')
  const privateInTrash = f.folder('Nachtigallnest')
  const mixed = f.folder('Igelgarten')
  const publicInTrash = f.folder('Wolkenbrücke')
  f.letter(2, { source: 'privat' })
  f.letter(3, { source: 'privat' })
  f.letter(4)
  f.letter(5)
  f.hand(2, privateOnly)
  f.hand(3, privateInTrash)
  f.hand(2, mixed)
  f.hand(4, mixed)
  f.hand(2, publicInTrash)
  f.hand(5, publicInTrash)
  f.sqlite.exec(`
    UPDATE document SET analysis_status = 'complete' WHERE id = 4;
    UPDATE document SET deleted_at = '2026-11-20T10:00:00.000Z' WHERE id IN (3, 5);
  `)

  await f.analyse('')

  expect(f.fake.calls).toHaveLength(1)
  for (const { body } of f.fake.calls) {
    const request = JSON.stringify(body)
    expect(request).not.toContain('Fuchsbau')
    expect(request).not.toContain('Nachtigallnest')
    expect(request).not.toContain('Wolkenbrücke')
    expectAnthropicPrompt(
      body,
      'Extract the data from this letter.\nFolders: ["Drachenwiese","Igelgarten"]',
    )
  }
})

it('offers at most 50 folders in shelf order', () => {
  const { sqlite } = foldersFixture()
  const insert = sqlite.prepare(
    "INSERT INTO tag (name, origin, shelf_position, ai_filing) VALUES (?, 'user', ?, 1)",
  )
  for (let position = 52; position >= 1; position -= 1) {
    insert.run(`Fach ${position}`, position)
  }

  expect(offeredFolders(sqlite).map(({ name }) => name)).toEqual([
    'Fach 1',
    'Fach 2',
    'Fach 3',
    'Fach 4',
    'Fach 5',
    'Fach 6',
    'Fach 7',
    'Fach 8',
    'Fach 9',
    'Fach 10',
    'Fach 11',
    'Fach 12',
    'Fach 13',
    'Fach 14',
    'Fach 15',
    'Fach 16',
    'Fach 17',
    'Fach 18',
    'Fach 19',
    'Fach 20',
    'Fach 21',
    'Fach 22',
    'Fach 23',
    'Fach 24',
    'Fach 25',
    'Fach 26',
    'Fach 27',
    'Fach 28',
    'Fach 29',
    'Fach 30',
    'Fach 31',
    'Fach 32',
    'Fach 33',
    'Fach 34',
    'Fach 35',
    'Fach 36',
    'Fach 37',
    'Fach 38',
    'Fach 39',
    'Fach 40',
    'Fach 41',
    'Fach 42',
    'Fach 43',
    'Fach 44',
    'Fach 45',
    'Fach 46',
    'Fach 47',
    'Fach 48',
    'Fach 49',
    'Fach 50',
  ])
})

it('does not send a private folder name when a public letter inherited it from the case', async () => {
  const f = suggestionFixture()
  const privateFolder = f.folder('Fuchsbau')
  f.folder('Mondgarten')
  f.caseFile(10)
  f.letter(2, { caseId: 10, source: 'privat' })
  f.letter(3, { caseId: 10 })
  f.hand(2, privateFolder)
  f.sqlite.exec("UPDATE document SET analysis_status = 'complete' WHERE id = 3")
  refile(f.sqlite, f.now)
  expect(f.links()).toEqual([
    [2, 1, 'user', null, null],
    [3, 1, 'ai', 'case', null],
  ])

  await f.analyse('')

  expect(f.fake.calls).toHaveLength(1)
  const { body } = f.fake.calls[0]!
  expect(JSON.stringify(body)).not.toContain('Fuchsbau')
  expectAnthropicPrompt(
    body,
    'Extract the data from this letter.\nFolders: ["Mondgarten"]',
  )
})

it.each<AiProvider>(['anthropic', 'openai'])(
  'sends the JSON folder list as user text and files an exact match with %s',
  async (provider) => {
    const f = suggestionFixture({ provider })
    f.folder('Haus')
    f.folder('Auto')
    const off = f.folder('Sternwarte')
    expect(updateFolder(f.sqlite, off, { aiFiling: false })).toBe('ok')

    await f.analyse('Auto')

    expect(f.fake.calls).toHaveLength(1)
    const { body } = f.fake.calls[0]!
    expect(JSON.stringify(body)).not.toContain('Sternwarte')
    const prompt =
      'Extract the data from this letter.\nFolders: ["Haus","Auto"]'
    if (provider === 'anthropic') {
      expectAnthropicPrompt(body, prompt)
    } else {
      expect(body).toMatchObject({
        input: [
          {
            role: 'user',
            content: expect.arrayContaining([
              { type: 'input_text', text: prompt },
            ]),
          },
        ],
      })
    }
    expect(f.suggestions()).toEqual([[1, 2]])
    expect(f.links()).toEqual([[1, 2, 'ai', 'ai', null]])
  },
)

it.each(['mondgarten', ' Mondgarten ', 'Ozeanstern', 'Sternwarte'])(
  'discards the unoffered answer %j without creating tags or folders',
  async (answer) => {
    const f = suggestionFixture()
    f.folder('Mondgarten')
    const off = f.folder('Sternwarte')
    expect(updateFolder(f.sqlite, off, { aiFiling: false })).toBe('ok')

    await f.analyse(answer)

    expect(f.fake.calls).toHaveLength(1)
    for (const { body } of f.fake.calls) {
      expect(JSON.stringify(body)).not.toContain('Sternwarte')
      expectAnthropicPrompt(
        body,
        'Extract the data from this letter.\nFolders: ["Mondgarten"]',
      )
    }
    expect(f.suggestions()).toEqual([])
    expect(f.links()).toEqual([])
    expect(
      f.sqlite
        .prepare('SELECT name, shelf_position, ai_filing FROM tag ORDER BY id')
        .raw()
        .all(),
    ).toEqual([
      ['Mondgarten', 1, 1],
      ['Sternwarte', 2, 0],
    ])
  },
)

it('stores the suggestion while a rule wins and files it when the rule is deleted', async () => {
  const f = suggestionFixture()
  f.folder('Mohnwiese')
  const ruleFolder = f.folder('Elsterhain')
  f.rule(1, ruleFolder, { docType: 'info' })

  await f.analyse('Mohnwiese')

  expect(f.suggestions()).toEqual([[1, 1]])
  expect(f.links()).toEqual([[1, 2, 'ai', 'rule', 1]])

  expect(deleteRule(f.sqlite, 1, f.now)).toBe('ok')

  expect(f.suggestions()).toEqual([[1, 1]])
  expect(f.links()).toEqual([[1, 1, 'ai', 'ai', null]])
})

it('replaces and clears a suggestion on reanalysis', async () => {
  const f = suggestionFixture()
  f.folder('Mohnwiese')
  f.folder('Elsterhain')
  await f.analyse('Mohnwiese')
  expect(f.suggestions()).toEqual([[1, 1]])
  expect(f.links()).toEqual([[1, 1, 'ai', 'ai', null]])

  expect(requestReanalysis(f.db, f.id)).toBe(true)
  await f.analyse('Elsterhain')
  expect(f.suggestions()).toEqual([[1, 2]])
  expect(f.links()).toEqual([[1, 2, 'ai', 'ai', null]])

  expect(requestReanalysis(f.db, f.id)).toBe(true)
  await f.analyse('')
  expect(f.fake.calls).toHaveLength(3)
  expect(f.suggestions()).toEqual([])
  expect(f.links()).toEqual([])
})

it('keeps a suggestion for a folder switched off before reanalysis', async () => {
  const f = suggestionFixture()
  const garden = f.folder('Garten')
  f.folder('Haus')
  await f.analyse('Garten')
  expect(updateFolder(f.sqlite, garden, { aiFiling: false })).toBe('ok')

  expect(requestReanalysis(f.db, f.id)).toBe(true)
  await f.analyse('')

  expect(f.fake.calls).toHaveLength(2)
  expectAnthropicPrompt(
    f.fake.calls[1]!.body,
    'Extract the data from this letter.\nFolders: ["Haus"]',
  )
  expect(f.suggestions()).toEqual([[1, 1]])
  expect(f.links()).toEqual([[1, 1, 'ai', 'ai', null]])
})

it('discards the answer for a folder dissolved while the analysis was running', async () => {
  const f = suggestionFixture()
  const garden = f.folder('Garten')
  const reply = message({
    ...letters.info.expected,
    keywords: [],
    folder: 'Garten',
  })
  f.fake.replies.push(() => {
    expect(dissolveFolder(f.sqlite, garden, f.now)).toBe('ok')
    return reply()
  })

  expect(await f.worker.runOnce()).toBe(1)

  expect(f.getDocument(f.id)?.analysisStatus).toBe('complete')
  expect(f.fake.calls).toHaveLength(1)
  expectAnthropicPrompt(
    f.fake.calls[0]!.body,
    'Extract the data from this letter.\nFolders: ["Garten"]',
  )
  expect(f.suggestions()).toEqual([])
  expect(f.links()).toEqual([])
  expect(
    f.sqlite.prepare('SELECT id, name, shelf_position FROM tag').raw().all(),
  ).toEqual([[1, 'Garten', null]])
})

it.each(['becomes private', 'is switched off'])(
  'discards the answer and stops offering the folder when it %s during analysis',
  async (change) => {
    const f = suggestionFixture()
    const folder = f.folder('Fuchsbau')
    const reply = message({
      ...letters.info.expected,
      keywords: [],
      folder: 'Fuchsbau',
    })
    const expectedLinks =
      change === 'becomes private' ? [[2, 1, 'user', null, null]] : []
    f.fake.replies.push(() => {
      if (change === 'becomes private') {
        f.seed({ lines: ['Erfundener privater Brief'] }, { source: 'privat' })
        f.hand(2, folder)
      } else {
        expect(updateFolder(f.sqlite, folder, { aiFiling: false })).toBe('ok')
      }
      return reply()
    })

    expect(await f.worker.runOnce()).toBe(1)
    expect(f.getDocument(f.id)?.analysisStatus).toBe('complete')
    expect(f.fake.calls).toHaveLength(1)
    expectAnthropicPrompt(
      f.fake.calls[0]!.body,
      'Extract the data from this letter.\nFolders: ["Fuchsbau"]',
    )
    expect(f.suggestions()).toEqual([])
    expect(f.links()).toEqual(expectedLinks)

    const next = f.seed({ lines: ['Zweite erfundene Mitteilung'] })
    f.fake.replies.push(reply)
    expect(await f.worker.runOnce()).toBe(1)
    expect(f.getDocument(next.id)?.analysisStatus).toBe('complete')
    expect(f.fake.calls).toHaveLength(2)
    expect(JSON.stringify(f.fake.calls[1]!.body)).not.toContain('Fuchsbau')
    expect(f.suggestions()).toEqual([])
    expect(f.links()).toEqual(expectedLinks)
  },
)

it('honours a hand removal even when reanalysis suggests the same folder', async () => {
  const f = suggestionFixture()
  const folder = f.folder('Elsterhain')
  await f.analyse('Elsterhain')
  expect(f.links()).toEqual([[1, 1, 'ai', 'ai', null]])

  expect(removeFromFolderByHand(f.sqlite, f.id, folder, f.now)).toBe('ok')
  expect(requestReanalysis(f.db, f.id)).toBe(true)
  await f.analyse('Elsterhain')

  expect(f.suggestions()).toEqual([[1, 1]])
  expect(f.removals()).toEqual([[1, 1]])
  expect(f.links()).toEqual([])
})

it('gives case filing precedence and never files a private letter from a suggestion', () => {
  const f = foldersFixture()
  const caseFolder = f.folder('Asternbeet')
  const suggested = f.folder('Fuchsweg')
  f.caseFile(10)
  f.letter(1, { caseId: 10 })
  f.letter(2, { caseId: 10 })
  f.letter(3, { source: 'privat' })
  f.hand(1, caseFolder)
  f.suggest(2, suggested)
  f.suggest(3, suggested)

  refile(f.sqlite, f.now)

  expect(f.links()).toEqual([
    [1, 1, 'user', null, null],
    [2, 1, 'ai', 'case', null],
  ])
})
