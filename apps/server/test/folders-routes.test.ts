import { join } from 'node:path'
import Database from 'better-sqlite3'
import { expect, it, onTestFinished } from 'vitest'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { apiClient } from './api-client.js'
import { tempEnvironment } from './fixtures.js'

const bogen = {
  id: 11,
  name: 'Bogen',
  color: 'blau',
  aiFiling: true,
  position: 4,
  letterCount: 2,
  years: [
    { year: '2026', letterCount: 1 },
    { year: '2025', letterCount: 1 },
  ],
}
const brise = {
  id: 12,
  name: 'Brise',
  color: 'gelb',
  aiFiling: false,
  position: 2,
  letterCount: 2,
  years: [{ year: '2026', letterCount: 2 }],
}
const originalShelf = {
  setUp: false,
  folders: [brise, bogen],
  unfiled: {
    letterCount: 2,
    years: [
      { year: '2026', letterCount: 1 },
      { year: '2024', letterCount: 1 },
    ],
  },
  all: {
    letterCount: 5,
    years: [
      { year: '2026', letterCount: 3 },
      { year: '2025', letterCount: 1 },
      { year: '2024', letterCount: 1 },
    ],
  },
}

async function start() {
  const config = loadConfig({
    ...tempEnvironment(),
    POSTFUCHS_TIME_ZONE: 'Europe/Berlin',
  })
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
  await client.signUp('regal.test', 'synthetic-shelf-test-password')

  function seed() {
    sqlite.exec(`
      INSERT INTO tag (id, name, shelf_position, color, ai_filing, origin)
      VALUES (11, 'Bogen', 4, 'blau', 1, 'user'),
             (12, 'Brise', 2, 'gelb', 0, 'user'),
             (13, 'Haus', NULL, NULL, 0, 'user')
    `)
    const insert = sqlite.prepare(`
      INSERT INTO document (id, sha256, original_file_name, original_path, source,
        received_at, letter_date, deleted_at, ocr_status, analysis_status)
      VALUES (?, ?, 'erfunden.pdf', ?, 'scan', '2025-12-31T23:45:00Z',
        ?, ?, 'complete', 'complete')
    `)
    for (const [id, date, trashed] of [
      [1, '2025-07-02', false],
      [2, '2026-04-07', false],
      [3, '2027-11-22', true],
      [4, null, false],
      [5, '2024-09-12', false],
      [6, '2028-02-16', true],
      [7, '2026-03-07', false],
    ] as const) {
      const hash = String(id).padStart(64, '0')
      insert.run(
        id,
        hash,
        `2025/12/${hash}/original.pdf`,
        date,
        trashed ? '2026-11-28T10:00:00Z' : null,
      )
    }
    sqlite.exec(`
      INSERT INTO document_tag (document_id, tag_id, origin)
      VALUES (1, 11, 'user'), (2, 11, 'user'), (2, 12, 'user'),
             (3, 11, 'user'), (4, 13, 'user'), (7, 12, 'user'), (7, 13, 'user')
    `)
  }

  return {
    ...client,
    app,
    sqlite,
    seed,
    async shelf() {
      const response = await client.send('GET', '/api/folders')
      expect(response.statusCode).toBe(200)
      return response.json<unknown>()
    },
    async letters(query: string) {
      const response = await client.send('GET', `/api/documents?${query}`)
      expect(response.statusCode).toBe(200)
      const { items, total } = response.json<{
        items: { id: number }[]
        total: number
      }>()
      return { ids: items.map(({ id }) => id), total }
    },
  }
}

it('requires a session for all shelf routes and CSRF protection for writes', async () => {
  const t = await start()
  for (const [method, url] of [
    ['GET', '/api/folders'],
    ['GET', '/api/shelf/starter'],
    ['POST', '/api/folders'],
    ['POST', '/api/folders/preview'],
    ['PATCH', '/api/folders/11'],
    ['POST', '/api/folders/11/dissolve/preview'],
    ['POST', '/api/folders/11/dissolve'],
    ['POST', '/api/folders/11/restore'],
    ['POST', '/api/shelf/set-up'],
  ] as const) {
    expect((await t.app.inject({ method, url })).statusCode).toBe(401)
    if (method !== 'GET')
      expect((await t.send(method, url, undefined, null)).statusCode).toBe(403)
  }
})

it('counts active letters by folder and year and filters the list by the same dates', async () => {
  const t = await start()
  t.seed()
  expect(await t.shelf()).toEqual(originalShelf)
  expect(await t.letters('ordner=11')).toEqual({ ids: [2, 1], total: 2 })
  expect(await t.letters('ordner=12')).toEqual({ ids: [2, 7], total: 2 })
  expect(await t.letters('ordner=13')).toEqual({ ids: [], total: 0 })
  expect(await t.letters('ordner=ohne')).toEqual({ ids: [4, 5], total: 2 })
  expect(await t.letters('ordner=ohne&jahr=2026')).toEqual({
    ids: [4],
    total: 1,
  })
  expect(await t.letters('ordner=11&jahr=2025')).toEqual({ ids: [1], total: 1 })
  expect(await t.letters('jahr=2026')).toEqual({ ids: [2, 7, 4], total: 3 })
  expect((await t.send('GET', '/api/documents?ordner=privat')).statusCode).toBe(
    400,
  )
  expect((await t.send('GET', '/api/documents?jahr=26')).statusCode).toBe(400)
})

it('previews making an ordinary tag a folder, then keeps its ID and letters', async () => {
  const t = await start()
  t.seed()
  const preview = await t.send('POST', '/api/folders/preview', {
    name: ' haus ',
  })
  expect(preview.statusCode).toBe(200)
  expect(preview.json()).toEqual({ letters: 2, nowUnfiled: 0, newlyFiled: 1 })
  expect(await t.shelf()).toEqual(originalShelf)

  const created = await t.send('POST', '/api/folders', {
    name: ' haus ',
    color: 'gruen',
    aiFiling: false,
  })
  expect(created.statusCode).toBe(201)
  expect(created.json()).toEqual({ id: 13 })
  expect(await t.shelf()).toEqual({
    setUp: false,
    folders: [
      brise,
      bogen,
      {
        id: 13,
        name: 'Haus',
        color: 'gruen',
        aiFiling: false,
        position: 5,
        letterCount: 2,
        years: [{ year: '2026', letterCount: 2 }],
      },
    ],
    unfiled: { letterCount: 1, years: [{ year: '2024', letterCount: 1 }] },
    all: originalShelf.all,
  })
  expect(await t.letters('ordner=13')).toEqual({ ids: [7, 4], total: 2 })
})

it('previews dissolution and restores the same folder and filings on repeated undo', async () => {
  const t = await start()
  t.seed()
  t.sqlite.exec(`
    UPDATE document SET doc_type = 'bescheid' WHERE id = 1;
    INSERT INTO filing_rule (id, tag_id, doc_type) VALUES (21, 11, 'bescheid');
    INSERT INTO folder_suggestion (document_id, tag_id) VALUES (1, 11);
    UPDATE document_tag SET origin = 'ai', filed_by = 'rule', rule_id = 21
    WHERE document_id = 1 AND tag_id = 11;
  `)
  const links = () =>
    t.sqlite
      .prepare(
        `SELECT document_id, tag_id, origin, filed_by, rule_id FROM document_tag
         WHERE tag_id = 11 ORDER BY document_id`,
      )
      .raw()
      .all()
  const originalLinks = [
    [1, 11, 'ai', 'rule', 21],
    [2, 11, 'user', null, null],
    [3, 11, 'user', null, null],
  ]
  const preview = await t.send('POST', '/api/folders/11/dissolve/preview')
  expect(preview.statusCode).toBe(200)
  expect(preview.json()).toEqual({ letters: 2, nowUnfiled: 1, newlyFiled: 0 })
  expect(await t.shelf()).toEqual(originalShelf)
  expect(links()).toEqual(originalLinks)

  expect((await t.send('POST', '/api/folders/11/dissolve')).statusCode).toBe(
    204,
  )
  expect(await t.shelf()).toEqual({
    setUp: false,
    folders: [brise],
    unfiled: {
      letterCount: 3,
      years: [
        { year: '2026', letterCount: 1 },
        { year: '2025', letterCount: 1 },
        { year: '2024', letterCount: 1 },
      ],
    },
    all: originalShelf.all,
  })
  expect(await t.letters('schlagwort=Bogen')).toEqual({ ids: [2, 1], total: 2 })
  expect(links()).toEqual([
    [1, 11, 'ai', null, null],
    [2, 11, 'user', null, null],
    [3, 11, 'user', null, null],
  ])

  const restore = () =>
    t.send('POST', '/api/folders/11/restore', {
      name: 'Brise',
      color: 'blau',
      aiFiling: true,
      position: 4,
    })
  expect((await restore()).statusCode).toBe(204)
  expect(await t.shelf()).toEqual(originalShelf)
  expect(links()).toEqual(originalLinks)
  expect((await restore()).statusCode).toBe(204)
  expect(await t.shelf()).toEqual(originalShelf)
  expect(links()).toEqual(originalLinks)

  expect(
    (
      await t.send('PATCH', '/api/folders/11', {
        color: 'rot',
        aiFiling: false,
        position: 9,
      })
    ).statusCode,
  ).toBe(204)
  expect((await restore()).statusCode).toBe(204)
  expect(await t.shelf()).toEqual(originalShelf)
  expect(links()).toEqual(originalLinks)
})

it('rolls back positioning and keyword adoption if restoring a folder fails during filing', async () => {
  const t = await start()
  t.seed()
  t.sqlite.exec(`
    UPDATE document_tag SET origin = 'ai' WHERE document_id = 4 AND tag_id = 13;
    INSERT INTO filing_rule (id, tag_id, doc_type) VALUES (21, 13, 'bescheid');
    UPDATE document SET doc_type = 'bescheid' WHERE id = 5;
    CREATE TRIGGER block_filing BEFORE INSERT ON document_tag
    WHEN NEW.tag_id = 13 AND NEW.filed_by = 'rule'
    BEGIN SELECT RAISE(ABORT, 'Cannot file'); END;
  `)
  const restore = () =>
    t.send('POST', '/api/folders/13/restore', {
      name: 'Haus',
      color: 'gruen',
      aiFiling: true,
      position: 5,
    })
  const suggestions = () =>
    t.sqlite
      .prepare('SELECT document_id, tag_id FROM folder_suggestion')
      .raw()
      .all()
  const links = () =>
    t.sqlite
      .prepare(
        `SELECT document_id, origin, filed_by, rule_id FROM document_tag
         WHERE tag_id = 13 ORDER BY document_id`,
      )
      .raw()
      .all()
  expect((await restore()).statusCode).toBe(500)
  expect(await t.shelf()).toEqual(originalShelf)
  expect(
    t.sqlite
      .prepare('SELECT color, ai_filing, shelf_position FROM tag WHERE id = 13')
      .raw()
      .get(),
  ).toEqual([null, 0, null])
  expect(suggestions()).toEqual([])
  expect(links()).toEqual([
    [4, 'ai', null, null],
    [7, 'user', null, null],
  ])

  t.sqlite.exec('DROP TRIGGER block_filing')
  expect((await restore()).statusCode).toBe(204)
  expect(suggestions()).toEqual([[4, 13]])
  expect(links()).toEqual([
    [4, 'ai', 'ai', null],
    [5, 'ai', 'rule', 21],
    [7, 'user', null, null],
  ])
})

it('rejects folders with a taken name, unknown IDs and invalid changes', async () => {
  const t = await start()
  t.seed()
  expect(
    (
      await t.send('POST', '/api/folders', {
        name: 'BOGEN',
        color: 'grau',
        aiFiling: false,
      })
    ).statusCode,
  ).toBe(409)
  expect(
    (await t.send('POST', '/api/folders/preview', { name: 'brise' }))
      .statusCode,
  ).toBe(409)
  expect(
    (await t.send('PATCH', '/api/folders/12', { name: 'bogen' })).statusCode,
  ).toBe(409)
  expect(
    (await t.send('PATCH', '/api/folders/12', { name: 'HAUS' })).statusCode,
  ).toBe(409)
  expect(
    (await t.send('PATCH', '/api/folders/12', { color: 'weiß' })).statusCode,
  ).toBe(400)
  expect(
    (await t.send('POST', '/api/folders', { name: 'Düne', color: 'blau' }))
      .statusCode,
  ).toBe(400)
  expect(
    (await t.send('PATCH', '/api/folders/13', { name: 'Düne' })).statusCode,
  ).toBe(404)
  expect(
    (await t.send('POST', '/api/folders/15/dissolve/preview')).statusCode,
  ).toBe(404)
  expect((await t.send('POST', '/api/folders/15/dissolve')).statusCode).toBe(
    404,
  )
  expect(
    (
      await t.send('POST', '/api/folders/15/restore', {
        name: 'Bogen',
        color: 'blau',
        aiFiling: true,
        position: 4,
      })
    ).statusCode,
  ).toBe(404)
  expect(
    (
      await t.send('POST', '/api/folders/11/restore', {
        name: 'Bogen',
        color: 'blau',
        aiFiling: true,
      })
    ).statusCode,
  ).toBe(400)
  expect(await t.shelf()).toEqual(originalShelf)

  expect(
    (
      await t.send('PATCH', '/api/folders/12', {
        name: 'Düne',
        color: 'tuerkis',
        aiFiling: true,
      })
    ).statusCode,
  ).toBe(204)
  expect(await t.shelf()).toEqual({
    ...originalShelf,
    folders: [
      { ...brise, name: 'Düne', color: 'tuerkis', aiFiling: true },
      bogen,
    ],
  })
})

it('marks the shelf as set up without creating folders and rejects repeated calls', async () => {
  const t = await start()
  expect(await t.shelf()).toEqual({
    setUp: false,
    folders: [],
    unfiled: { letterCount: 0, years: [] },
    all: { letterCount: 0, years: [] },
  })
  expect((await t.send('POST', '/api/shelf/set-up')).statusCode).toBe(204)
  expect((await t.send('POST', '/api/shelf/set-up')).statusCode).toBe(409)
  expect(await t.shelf()).toEqual({
    setUp: true,
    folders: [],
    unfiled: { letterCount: 0, years: [] },
    all: { letterCount: 0, years: [] },
  })
  expect(t.sqlite.prepare('SELECT id, set_up_at FROM shelf').all()).toEqual([
    { id: 1, set_up_at: '2026-11-28T10:00:00.000Z' },
  ])
})
