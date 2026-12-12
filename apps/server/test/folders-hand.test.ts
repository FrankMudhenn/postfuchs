import { join } from 'node:path'
import Database from 'better-sqlite3'
import { expect, it, onTestFinished } from 'vitest'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { apiClient } from './api-client.js'
import { tempEnvironment } from './fixtures.js'

async function start() {
  const config = loadConfig(tempEnvironment())
  const app = buildApp(
    config,
    { enabled: false },
    {
      now: () => new Date('2026-11-28T10:00:00.000Z'),
    },
  )
  onTestFinished(() => app.close())
  await app.ready()
  const sqlite = new Database(join(config.dataDir, 'postfuchs.sqlite'))
  onTestFinished(() => {
    sqlite.close()
  })
  const client = apiClient(app)
  await client.signUp('ablage.test', 'synthetic-hand-filing-test-password')

  sqlite.exec(`
    INSERT INTO sender (id, name, normalized_name)
    VALUES (31, 'Wombat Wasser AG', 'wombat wasser'),
           (32, 'Dachs Tarife', 'dachs tarife');
    INSERT INTO tag (id, name, color, shelf_position, origin)
    VALUES (11, 'Haus', 'blau', 30, 'user'),
           (12, 'Wasser', 'tuerkis', 10, 'user'),
           (13, 'Zähler', 'gelb', 20, 'user'),
           (14, 'Papier', 'lila', 40, 'user'),
           (15, 'Abgelesen', NULL, NULL, 'user'),
           (16, 'Briefe', NULL, 50, 'user'),
           (17, 'Tarife', 'rot', 60, 'user'),
           (18, 'Kabellauf', 'gruen', 70, 'user'),
           (19, 'Anschlüsse', 'orange', 80, 'user');
  `)
  const insert = sqlite.prepare(`
    INSERT INTO document (id, sha256, original_file_name, original_path, source,
      received_at, ocr_status, analysis_status, sender_id, doc_type, deleted_at)
    VALUES (?, ?, 'erfunden.pdf', ?, 'scan', '2026-11-25T10:00:00Z',
      'complete', 'complete', ?, ?, ?)
  `)
  for (const [id, sender, type, deleted] of [
    [1, 31, 'rechnung', null],
    [2, 31, 'info', null],
    [3, null, 'info', null],
    [4, 31, 'rechnung', '2026-11-27T10:00:00Z'],
    [5, 32, 'info', null],
  ] as const) {
    const hash = String(id).padStart(64, '0')
    insert.run(id, hash, `2026/11/${hash}/original.pdf`, sender, type, deleted)
  }

  async function detail(id: number) {
    const response = await client.send('GET', `/api/documents/${id}`)
    expect(response.statusCode).toBe(200)
    return response.json<{
      folders: unknown[]
      removedFolders: unknown[]
      tags: unknown[]
    }>()
  }

  async function file(id: number, folderIds: number[]) {
    return client.send('POST', `/api/documents/${id}/folders`, { folderIds })
  }

  return { ...client, sqlite, detail, file }
}

it('lists folders in shelf order with their sources and keeps ordinary tags separate', async () => {
  const { sqlite, detail, send } = await start()
  sqlite.exec(`
    INSERT INTO contract (id, kind, title, contract_number, provider_id)
    VALUES (41, 'vertrag', 'Tarif am Kanal', 'T-42', 32),
           (42, 'vertrag', NULL, 'K-73', 32),
           (43, 'vertrag', NULL, NULL, 32);
    INSERT INTO filing_rule (id, tag_id, sender_id, contract_id, doc_type)
    VALUES (21, 12, 31, NULL, NULL), (22, 16, NULL, NULL, 'rechnung'),
           (23, 17, NULL, 41, NULL), (24, 18, NULL, 42, NULL),
           (25, 19, NULL, 43, NULL);
    INSERT INTO document_tag (document_id, tag_id, origin, filed_by, rule_id)
    VALUES (1, 11, 'user', NULL, NULL), (1, 12, 'ai', 'rule', 21),
           (1, 13, 'ai', 'case', NULL), (1, 14, 'ai', 'ai', NULL),
           (1, 15, 'user', NULL, NULL), (1, 16, 'ai', 'rule', 22),
           (1, 17, 'ai', 'rule', 23), (1, 18, 'ai', 'rule', 24),
           (1, 19, 'ai', 'rule', 25);
    INSERT INTO folder_removal (document_id, tag_id)
    VALUES (2, 13), (2, 11), (2, 15);
  `)

  expect(await detail(1)).toMatchObject({
    folders: [
      {
        id: 12,
        name: 'Wasser',
        color: 'tuerkis',
        filedBy: 'rule',
        rule: {
          id: 21,
          label: 'Absender: Wombat Wasser AG',
          kind: 'sender',
          value: 'Wombat Wasser AG',
        },
      },
      { id: 13, name: 'Zähler', color: 'gelb', filedBy: 'case', rule: null },
      { id: 11, name: 'Haus', color: 'blau', filedBy: 'user', rule: null },
      { id: 14, name: 'Papier', color: 'lila', filedBy: 'ai', rule: null },
      {
        id: 16,
        name: 'Briefe',
        color: 'grau',
        filedBy: 'rule',
        rule: {
          id: 22,
          label: 'Briefart: Rechnung',
          kind: 'documentType',
          value: 'rechnung',
        },
      },
      {
        id: 17,
        name: 'Tarife',
        color: 'rot',
        filedBy: 'rule',
        rule: {
          id: 23,
          label: 'Vertrag: Tarif am Kanal',
          kind: 'contract',
          value: 'Tarif am Kanal',
        },
      },
      {
        id: 18,
        name: 'Kabellauf',
        color: 'gruen',
        filedBy: 'rule',
        rule: {
          id: 24,
          label: 'Vertrag: K-73',
          kind: 'contract',
          value: 'K-73',
        },
      },
      {
        id: 19,
        name: 'Anschlüsse',
        color: 'orange',
        filedBy: 'rule',
        rule: {
          id: 25,
          label: 'Vertrag: Dachs Tarife',
          kind: 'contract',
          value: 'Dachs Tarife',
        },
      },
    ],
    tags: [{ id: 15, name: 'Abgelesen', origin: 'user' }],
    removedFolders: [],
  })
  expect((await detail(2)).removedFolders).toEqual([
    { id: 13, name: 'Zähler' },
    { id: 11, name: 'Haus' },
  ])
  const list = await send('GET', '/api/documents?ordner=12')
  expect(list.statusCode).toBe(200)
  const { items } = list.json<{
    items: { id: number; folders: unknown[]; tags: unknown[] }[]
  }>()
  expect(items).toHaveLength(1)
  expect(items[0]?.id).toBe(1)
  expect(items[0]?.folders).toEqual([
    { id: 12, name: 'Wasser', color: 'tuerkis' },
    { id: 13, name: 'Zähler', color: 'gelb' },
    { id: 11, name: 'Haus', color: 'blau' },
    { id: 14, name: 'Papier', color: 'lila' },
    { id: 16, name: 'Briefe', color: 'grau' },
    { id: 17, name: 'Tarife', color: 'rot' },
    { id: 18, name: 'Kabellauf', color: 'gruen' },
    { id: 19, name: 'Anschlüsse', color: 'orange' },
  ])
  expect(items[0]?.tags).toEqual([{ id: 15, name: 'Abgelesen' }])
})

it('files several folders by hand and rolls back all changes if one is invalid', async () => {
  const { detail, file } = await start()
  expect((await file(1, [11, 15])).statusCode).toBe(400)
  expect((await detail(1)).folders).toEqual([])
  expect((await file(1, [])).statusCode).toBe(400)
  expect((await file(1, Array<number>(21).fill(11))).statusCode).toBe(400)
  const result = await file(1, [11, 12])
  expect(result.statusCode).toBe(200)
  expect(result.json()).toEqual({
    ruleOffer: {
      senderId: 31,
      senderName: 'Wombat Wasser AG',
      folderId: 11,
      folderName: 'Haus',
    },
  })
  expect((await detail(1)).folders).toEqual([
    { id: 12, name: 'Wasser', color: 'tuerkis', filedBy: 'user', rule: null },
    { id: 11, name: 'Haus', color: 'blau', filedBy: 'user', rule: null },
  ])
})

it('files every selected letter in every selected folder and lifts their removals', async () => {
  const { send, sqlite } = await start()
  sqlite.exec(`
    INSERT INTO folder_removal (document_id, tag_id) VALUES (2, 12), (3, 11);
  `)

  const response = await send('POST', '/api/folders/file', {
    documentIds: [1, 2],
    folderIds: [11, 12],
  })
  expect(response.statusCode).toBe(200)
  expect(response.json()).toEqual({ filed: 2 })
  expect(
    sqlite
      .prepare(
        `SELECT document_id, tag_id, origin, filed_by, rule_id
         FROM document_tag ORDER BY document_id, tag_id`,
      )
      .raw()
      .all(),
  ).toEqual([
    [1, 11, 'user', null, null],
    [1, 12, 'user', null, null],
    [2, 11, 'user', null, null],
    [2, 12, 'user', null, null],
  ])
  expect(
    sqlite
      .prepare('SELECT document_id, tag_id FROM folder_removal')
      .raw()
      .all(),
  ).toEqual([[3, 11]])
})

it.each([
  {
    documentIds: [1, 99],
    folderIds: [11, 12],
    status: 404,
    code: 'letter-not-found',
  },
  {
    documentIds: [1, 4],
    folderIds: [11, 12],
    status: 404,
    code: 'letter-not-found',
  },
  {
    documentIds: [1, 2],
    folderIds: [11, 15],
    status: 400,
    code: 'folder-not-found',
  },
  {
    documentIds: [1, 2],
    folderIds: [11, 99],
    status: 400,
    code: 'folder-not-found',
  },
  { documentIds: [], folderIds: [11], status: 400, code: 'invalid-input' },
  { documentIds: [1], folderIds: [], status: 400, code: 'invalid-input' },
  {
    documentIds: Array<number>(51).fill(1),
    folderIds: [11],
    status: 400,
    code: 'invalid-input',
  },
  {
    documentIds: [1],
    folderIds: Array<number>(21).fill(11),
    status: 400,
    code: 'invalid-input',
  },
])(
  'rolls back or rejects invalid batch filing (%j)',
  async ({ status, code, ...body }) => {
    const { send, sqlite } = await start()
    sqlite.exec(`
    INSERT INTO document_tag (document_id, tag_id, origin) VALUES (3, 14, 'user');
    INSERT INTO folder_removal (document_id, tag_id) VALUES (1, 11);
  `)

    const response = await send('POST', '/api/folders/file', body)
    expect(response.statusCode).toBe(status)
    expect(response.json().code).toBe(code)
    expect(
      sqlite
        .prepare('SELECT document_id, tag_id, origin FROM document_tag')
        .raw()
        .all(),
    ).toEqual([[3, 14, 'user']])
    expect(
      sqlite
        .prepare('SELECT document_id, tag_id FROM folder_removal')
        .raw()
        .all(),
    ).toEqual([[1, 11]])
  },
)

it('offers only the first eligible folder and skips existing rules even when disabled', async () => {
  const { sqlite, file } = await start()
  sqlite.exec(`
    INSERT INTO filing_rule (tag_id, sender_id, enabled)
    VALUES (11, 31, 1), (12, 31, 0);
  `)
  for (const folders of [[11], [12], [11, 12]]) {
    const result = await file(1, folders)
    expect(result.statusCode).toBe(200)
    expect(result.json()).toEqual({ ruleOffer: null })
  }
  const result = await file(1, [11, 12, 14, 13])
  expect(result.statusCode).toBe(200)
  expect(result.json()).toEqual({
    ruleOffer: {
      senderId: 31,
      senderName: 'Wombat Wasser AG',
      folderId: 14,
      folderName: 'Papier',
    },
  })
})

it('offers no rule without a sender or after declining for the sender', async () => {
  const { sqlite, send, file } = await start()
  const missingSender = await file(3, [11])
  expect(missingSender.statusCode).toBe(200)
  expect(missingSender.json()).toEqual({ ruleOffer: null })
  expect(
    (await send('POST', '/api/senders/31/folder-rule-declined')).statusCode,
  ).toBe(204)
  expect(
    sqlite
      .prepare('SELECT folder_rule_declined_at FROM sender WHERE id = 31')
      .pluck()
      .get(),
  ).toBe('2026-11-28T10:00:00.000Z')
  const declined = await file(2, [12, 13])
  expect(declined.statusCode).toBe(200)
  expect(declined.json()).toEqual({ ruleOffer: null })
  expect(
    (await send('POST', '/api/senders/99/folder-rule-declined')).statusCode,
  ).toBe(404)
})

it('creates a rule, updates matching letters and preserves manual filing and removals', async () => {
  const { send, detail, file } = await start()
  expect((await file(1, [11])).statusCode).toBe(200)
  const rule = { condition: { senderId: 31 }, folderId: 11 }
  const created = await send('POST', '/api/filing-rules', rule)
  expect(created.statusCode).toBe(201)
  expect(created.json()).toEqual({ id: 1 })
  expect((await detail(1)).folders).toEqual([
    { id: 11, name: 'Haus', color: 'blau', filedBy: 'user', rule: null },
  ])
  const ruleFiled = [
    {
      id: 11,
      name: 'Haus',
      color: 'blau',
      filedBy: 'rule',
      rule: {
        id: 1,
        label: 'Absender: Wombat Wasser AG',
        kind: 'sender',
        value: 'Wombat Wasser AG',
      },
    },
  ]
  expect((await detail(2)).folders).toEqual(ruleFiled)
  expect((await detail(5)).folders).toEqual([])
  expect((await send('DELETE', '/api/documents/2/folders/11')).statusCode).toBe(
    204,
  )
  expect(await detail(2)).toMatchObject({
    folders: [],
    removedFolders: [{ id: 11, name: 'Haus' }],
  })
  expect((await file(2, [12])).statusCode).toBe(200)
  expect((await detail(2)).folders).toEqual([
    { id: 12, name: 'Wasser', color: 'tuerkis', filedBy: 'user', rule: null },
  ])
  expect(
    (await send('POST', '/api/documents/2/folders/11/allow')).statusCode,
  ).toBe(204)
  expect(await detail(2)).toMatchObject({
    folders: [
      { id: 12, name: 'Wasser', color: 'tuerkis', filedBy: 'user', rule: null },
      ...ruleFiled,
    ],
    removedFolders: [],
  })
  expect((await send('POST', '/api/filing-rules', rule)).statusCode).toBe(409)
  for (const invalid of [
    { condition: { senderId: 31 }, folderId: 15 },
    { condition: { senderId: 99 }, folderId: 11 },
    { condition: { contractId: 99 }, folderId: 11 },
  ]) {
    expect((await send('POST', '/api/filing-rules', invalid)).statusCode).toBe(
      404,
    )
  }
  const typeRule = await send('POST', '/api/filing-rules', {
    condition: { docType: 'info' },
    folderId: 14,
  })
  expect(typeRule.statusCode).toBe(201)
  expect((await detail(5)).folders).toEqual([
    {
      id: 14,
      name: 'Papier',
      color: 'lila',
      filedBy: 'rule',
      rule: {
        id: 3,
        label: 'Briefart: Info',
        kind: 'documentType',
        value: 'info',
      },
    },
  ])
})

it('rejects filing changes for unknown letters and letters in the trash', async () => {
  const { send, file } = await start()
  for (const id of [4, 99]) {
    expect((await send('GET', `/api/documents/${id}`)).statusCode).toBe(404)
    expect((await file(id, [11])).statusCode).toBe(404)
    expect(
      (await send('DELETE', `/api/documents/${id}/folders/11`)).statusCode,
    ).toBe(404)
    expect(
      (await send('POST', `/api/documents/${id}/folders/11/allow`)).statusCode,
    ).toBe(404)
  }
})
