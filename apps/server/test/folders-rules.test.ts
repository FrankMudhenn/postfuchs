import { expect, it, onTestFinished } from 'vitest'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import { apiClient } from './api-client.js'
import { tempEnvironment } from './fixtures.js'
import { folderData } from './folders-fixture.js'

const url = '/api/filing-rules'
const previewUrl = '/api/filing-rules/preview'
const timestamp = '2026-11-28T10:00:00.000Z'

async function start() {
  const config = loadConfig(tempEnvironment())
  const app = buildApp(
    config,
    { enabled: false },
    { now: () => new Date(timestamp) },
  )
  onTestFinished(() => app.close())
  await app.ready()
  const database = openDatabase(config.dataDir)
  const { sqlite } = database
  onTestFinished(() => {
    sqlite.close()
  })
  const data = folderData(database)
  const client = apiClient(app)
  await client.signUp('regeln.test', 'synthetic-rules-test-password')

  sqlite.exec(`
    INSERT INTO tag (id, name, shelf_position, color, origin)
    VALUES (11, 'Pegelhaus', 4, 'blau', 'user'),
           (12, 'Karten', 2, 'gelb', 'user'),
           (13, 'Rundbriefe', 3, 'grau', 'user')
  `)
  data.sender(20, 'Wombat Pegelwerk', 'wombat pegelwerk')
  data.sender(21, 'Otter Kartenwerk', 'otter kartenwerk')
  data.letter(1, { senderId: 20, docType: 'info' })
  data.letter(2, { senderId: 20, docType: 'info' })
  data.letter(3, { senderId: 21, docType: 'bescheid' })
  data.letter(4, { senderId: 20, docType: 'werbung' })
  sqlite.exec(`
    INSERT INTO contract (id, kind, provider_id, title)
    VALUES (30, 'versicherung', 21, 'Otter Pegelschutz');
    INSERT INTO contract_document (document_id, contract_id) VALUES (3, 30);
  `)

  async function list() {
    const result = await client.send('GET', url)
    expect(result.statusCode).toBe(200)
    return result.json<unknown>()
  }

  return { app, ...client, ...data, sqlite, list }
}

it('lists only shelf rules in shelf and label order, counting active rule links', async () => {
  const t = await start()
  t.rule(1, 11, { contractId: 30 })
  t.rule(2, 11, { docType: 'info' }, false)
  t.rule(3, 11, { senderId: 20 })
  t.rule(4, 12, { docType: 'bescheid' })
  t.rule(5, 13, { docType: 'werbung' })
  expect((await t.send('POST', '/api/folders/13/dissolve')).statusCode).toBe(
    204,
  )
  t.sqlite.exec(`
    UPDATE document SET deleted_at = '2026-11-28T10:00:00Z' WHERE id = 2;
    UPDATE filing_rule SET created_at = '2026-11-03 13:00:00';
  `)
  expect(t.links()).toContainEqual([2, 11, 'ai', 'rule', 3])
  expect(await t.list()).toEqual([
    {
      id: 4,
      condition: { docType: 'bescheid' },
      label: 'Briefart: Bescheid',
      kind: 'documentType',
      value: 'bescheid',
      folder: { id: 12, name: 'Karten', color: 'gelb' },
      enabled: true,
      letterCount: 1,
      lastFiledAt: timestamp,
      createdAt: '2026-11-03 13:00:00',
    },
    {
      id: 3,
      condition: { senderId: 20 },
      label: 'Absender: Wombat Pegelwerk',
      kind: 'sender',
      value: 'Wombat Pegelwerk',
      folder: { id: 11, name: 'Pegelhaus', color: 'blau' },
      enabled: true,
      letterCount: 2,
      lastFiledAt: timestamp,
      createdAt: '2026-11-03 13:00:00',
    },
    {
      id: 2,
      condition: { docType: 'info' },
      label: 'Briefart: Info',
      kind: 'documentType',
      value: 'info',
      folder: { id: 11, name: 'Pegelhaus', color: 'blau' },
      enabled: false,
      letterCount: 0,
      lastFiledAt: null,
      createdAt: '2026-11-03 13:00:00',
    },
    {
      id: 1,
      condition: { contractId: 30 },
      label: 'Vertrag: Otter Pegelschutz',
      kind: 'contract',
      value: 'Otter Pegelschutz',
      folder: { id: 11, name: 'Pegelhaus', color: 'blau' },
      enabled: true,
      letterCount: 1,
      lastFiledAt: timestamp,
      createdAt: '2026-11-03 13:00:00',
    },
  ])
})

it('previews creation, changes and removal without keeping any of them', async () => {
  const t = await start()
  t.rule(1, 11, { senderId: 20 })
  t.hand(3, 12)
  t.sqlite.exec(`
    UPDATE filing_rule
    SET last_filed_at = '2026-11-03T13:00:00Z', created_at = '2026-11-01 10:00:00';
  `)
  for (const [body, counts] of [
    [
      { create: { condition: { contractId: 30 }, folderId: 11 } },
      { letters: 1, nowUnfiled: 0, newlyFiled: 0 },
    ],
    [
      { update: { id: 1, condition: { docType: 'bescheid' }, folderId: 12 } },
      { letters: 3, nowUnfiled: 3, newlyFiled: 0 },
    ],
    [
      { update: { id: 1, folderId: 12 } },
      { letters: 3, nowUnfiled: 0, newlyFiled: 0 },
    ],
    [
      { update: { id: 1, enabled: false } },
      { letters: 3, nowUnfiled: 3, newlyFiled: 0 },
    ],
    [{ delete: { id: 1 } }, { letters: 3, nowUnfiled: 3, newlyFiled: 0 }],
    [
      { create: { condition: { docType: 'info' }, folderId: 12 } },
      { letters: 2, nowUnfiled: 0, newlyFiled: 0 },
    ],
  ] as const) {
    const result = await t.send('POST', previewUrl, body)
    expect(result.statusCode).toBe(200)
    expect(result.json<unknown>()).toEqual(counts)
    expect(t.links()).toEqual([
      [1, 11, 'ai', 'rule', 1],
      [2, 11, 'ai', 'rule', 1],
      [3, 12, 'user', null, null],
      [4, 11, 'ai', 'rule', 1],
    ])
    expect(await t.list()).toEqual([
      {
        id: 1,
        condition: { senderId: 20 },
        label: 'Absender: Wombat Pegelwerk',
        kind: 'sender',
        value: 'Wombat Pegelwerk',
        folder: { id: 11, name: 'Pegelhaus', color: 'blau' },
        enabled: true,
        letterCount: 3,
        lastFiledAt: '2026-11-03T13:00:00Z',
        createdAt: '2026-11-01 10:00:00',
      },
    ])
  }
  t.sqlite.exec('DELETE FROM document_tag WHERE document_id = 3')
  const unfiled = await t.send('POST', previewUrl, {
    create: { condition: { docType: 'bescheid' }, folderId: 11 },
  })
  expect(unfiled.statusCode).toBe(200)
  expect(unfiled.json<unknown>()).toEqual({
    letters: 1,
    nowUnfiled: 0,
    newlyFiled: 1,
  })
  expect(t.links()).toEqual([
    [1, 11, 'ai', 'rule', 1],
    [2, 11, 'ai', 'rule', 1],
    [4, 11, 'ai', 'rule', 1],
  ])
  expect(await t.list()).toHaveLength(1)
})

it('updates, disables, deletes and restores rules while preserving hand choices', async () => {
  const t = await start()
  t.hand(1, 11)
  t.sqlite.exec(
    'INSERT INTO folder_removal (document_id, tag_id) VALUES (2, 12)',
  )
  const original = { condition: { senderId: 20 }, folderId: 11 }
  const created = await t.send('POST', url, original)
  expect(created.statusCode).toBe(201)
  expect(created.json<unknown>()).toEqual({ id: 1 })
  expect(t.links()).toEqual([
    [1, 11, 'user', null, null],
    [2, 11, 'ai', 'rule', 1],
    [4, 11, 'ai', 'rule', 1],
  ])

  expect(
    (
      await t.send('PATCH', `${url}/1`, {
        condition: { docType: 'info' },
        folderId: 12,
      })
    ).statusCode,
  ).toBe(204)
  expect(t.links()).toEqual([
    [1, 11, 'user', null, null],
    [1, 12, 'ai', 'rule', 1],
  ])
  expect(
    (await t.send('PATCH', `${url}/1`, { enabled: false })).statusCode,
  ).toBe(204)
  expect(t.links()).toEqual([[1, 11, 'user', null, null]])
  expect(
    (await t.send('PATCH', `${url}/1`, { enabled: true })).statusCode,
  ).toBe(204)
  expect(t.links()).toEqual([
    [1, 11, 'user', null, null],
    [1, 12, 'ai', 'rule', 1],
  ])
  expect((await t.send('PATCH', `${url}/1`, original)).statusCode).toBe(204)
  expect(t.links()).toEqual([
    [1, 11, 'user', null, null],
    [2, 11, 'ai', 'rule', 1],
    [4, 11, 'ai', 'rule', 1],
  ])
  expect((await t.send('DELETE', `${url}/1`)).statusCode).toBe(204)
  expect(t.links()).toEqual([[1, 11, 'user', null, null]])
  const restored = await t.send('POST', url, { ...original, enabled: true })
  expect(restored.statusCode).toBe(201)
  expect(restored.json<unknown>()).toEqual({ id: 2 })
  expect(t.links()).toEqual([
    [1, 11, 'user', null, null],
    [2, 11, 'ai', 'rule', 2],
    [4, 11, 'ai', 'rule', 2],
  ])
  expect(t.removals()).toEqual([[2, 12]])

  expect(
    (await t.send('PATCH', `${url}/2`, { enabled: false })).statusCode,
  ).toBe(204)
  expect((await t.send('DELETE', `${url}/2`)).statusCode).toBe(204)
  const restoredOff = await t.send('POST', url, { ...original, enabled: false })
  expect(restoredOff.statusCode).toBe(201)
  expect(await t.list()).toEqual([
    expect.objectContaining({
      id: 3,
      enabled: false,
      letterCount: 0,
      lastFiledAt: null,
    }),
  ])
  expect(t.links()).toEqual([[1, 11, 'user', null, null]])
})

it('returns validation, missing reference and conflict errors without changing rules', async () => {
  const t = await start()
  t.rule(1, 11, { senderId: 20 })
  t.rule(2, 12, { senderId: 21 })
  for (const [method, path, body, status, code] of [
    ['PATCH', `${url}/1`, { folderId: 999 }, 404, 'folder-not-found'],
    [
      'PATCH',
      `${url}/1`,
      { condition: { senderId: 999 } },
      404,
      'sender-not-found',
    ],
    [
      'PATCH',
      `${url}/1`,
      { condition: { contractId: 999 } },
      404,
      'contract-not-found',
    ],
    ['PATCH', `${url}/999`, { enabled: false }, 404, 'rule-not-found'],
    ['DELETE', `${url}/999`, undefined, 404, 'rule-not-found'],
    [
      'PATCH',
      `${url}/1`,
      { condition: { senderId: 21 }, folderId: 12 },
      409,
      'rule-exists',
    ],
    [
      'POST',
      url,
      { condition: { senderId: 20 }, folderId: 11 },
      409,
      'rule-exists',
    ],
    [
      'POST',
      previewUrl,
      { update: { id: 1, condition: { senderId: 21 }, folderId: 12 } },
      409,
      'rule-exists',
    ],
    ['POST', previewUrl, { delete: { id: 999 } }, 404, 'rule-not-found'],
    [
      'POST',
      previewUrl,
      { create: { condition: { contractId: 999 }, folderId: 11 } },
      404,
      'contract-not-found',
    ],
    [
      'POST',
      previewUrl,
      { delete: { id: 1 }, update: { id: 2 } },
      400,
      'invalid-input',
    ],
    [
      'PATCH',
      `${url}/1`,
      { condition: { senderId: 20, docType: 'info' } },
      400,
      'invalid-input',
    ],
  ] as const) {
    const response = await t.send(method, path, body)
    expect(response.statusCode).toBe(status)
    expect(response.json().code).toBe(code)
    expect(await t.list()).toEqual([
      expect.objectContaining({
        id: 2,
        condition: { senderId: 21 },
        letterCount: 1,
      }),
      expect.objectContaining({
        id: 1,
        condition: { senderId: 20 },
        letterCount: 3,
      }),
    ])
    expect(t.links()).toEqual([
      [1, 11, 'ai', 'rule', 1],
      [2, 11, 'ai', 'rule', 1],
      [3, 12, 'ai', 'rule', 2],
      [4, 11, 'ai', 'rule', 1],
    ])
  }
})

it('can change a condition and folder together when only the old folder has that condition', async () => {
  const t = await start()
  t.rule(1, 11, { senderId: 20 })
  t.rule(2, 11, { senderId: 21 })
  const change = { condition: { senderId: 21 }, folderId: 12 }
  const preview = await t.send('POST', previewUrl, {
    update: { id: 1, ...change },
  })
  expect(preview.statusCode).toBe(200)
  expect(preview.json<unknown>()).toEqual({
    letters: 4,
    nowUnfiled: 3,
    newlyFiled: 0,
  })
  expect((await t.send('PATCH', `${url}/1`, change)).statusCode).toBe(204)
  expect(t.links()).toEqual([
    [3, 11, 'ai', 'rule', 2],
    [3, 12, 'ai', 'rule', 1],
  ])
})
