import { join } from 'node:path'
import Database from 'better-sqlite3'
import { expect, it, onTestFinished } from 'vitest'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { apiClient } from './api-client.js'
import { tempEnvironment } from './fixtures.js'

async function start() {
  const config = loadConfig(tempEnvironment())
  let time = '2026-11-28T10:00:00.000Z'
  const app = buildApp(
    config,
    { enabled: false },
    { now: () => new Date(time) },
  )
  onTestFinished(() => app.close())
  await app.ready()
  const sqlite = new Database(join(config.dataDir, 'postfuchs.sqlite'))
  onTestFinished(() => {
    sqlite.close()
  })
  const client = apiClient(app)
  await client.signUp('regalstart.test', 'synthetic-shelf-start-test-password')

  async function get(path: string) {
    const response = await client.send('GET', path)
    expect(response.statusCode).toBe(200)
    return response.json<unknown>()
  }

  function letter(id: number, deletedAt: string | null = null) {
    const hash = String(id).padStart(64, '0')
    sqlite
      .prepare(
        `
      INSERT INTO document (id, sha256, original_file_name, original_path, source,
        received_at, deleted_at, ocr_status, analysis_status)
      VALUES (?, ?, 'erfunden.pdf', ?, 'scan', '2026-11-28T09:00:00.000Z',
        ?, 'complete', 'complete')
    `,
      )
      .run(id, hash, `2026/11/${hash}/original.pdf`, deletedAt)
  }

  function tag(
    name: string,
    ids: readonly number[],
    position: number | null = null,
  ) {
    const id = sqlite
      .prepare(
        "INSERT INTO tag (name, shelf_position, origin) VALUES (?, ?, 'user') RETURNING id",
      )
      .pluck()
      .get(name, position)
    const link = sqlite.prepare(
      "INSERT INTO document_tag (document_id, tag_id, origin) VALUES (?, ?, 'user')",
    )
    for (const letterId of ids) link.run(letterId, id)
  }

  const savedFolders = () =>
    sqlite
      .prepare(
        'SELECT id, name, color, ai_filing, shelf_position FROM tag WHERE shelf_position IS NOT NULL ORDER BY shelf_position',
      )
      .raw()
      .all()

  return {
    ...client,
    sqlite,
    get,
    letter,
    tag,
    savedFolders,
    setTime: (value: string) => {
      time = value
    },
  }
}

it('lists the fixed starter folders and the 12 most-used eligible tags', async () => {
  const t = await start()
  for (const id of [1, 2, 3, 4, 5]) t.letter(id)
  t.letter(6, '2026-11-27T09:00:00.000Z')
  t.tag('Wolkenpost', [1, 2])
  t.tag('Mondfalter', [1, 2, 3, 4])
  t.tag('Fuchspfade', [1, 2, 3, 6])
  t.tag('Sternbilder', [1, 2, 3, 4, 5], 1)
  t.tag('Bücherkiste', [1, 6])
  t.tag('Papierboote', [6])
  t.tag('Lose Zettel', [])
  t.tag('HAUS UND WOHNEN', [1, 2, 3, 4, 5])
  t.tag('BEHÖRDEN', [1, 2, 3, 4, 5])
  expect(await t.get('/api/shelf/starter')).toMatchObject({
    fromTags: [
      { name: 'Mondfalter', letterCount: 4 },
      { name: 'Fuchspfade', letterCount: 3 },
      { name: 'Wolkenpost', letterCount: 2 },
    ],
  })
  for (const name of [
    'Astern',
    'Birken',
    'Disteln',
    'Erlen',
    'Farn',
    'Gänseblümchen',
    'Hasel',
    'Iris',
    'Jasmin',
    'Klee',
    'Lupinen',
  ])
    t.tag(name, [1, 2])

  expect(await t.get('/api/shelf/starter')).toEqual({
    starter: [
      { name: 'Haus und Wohnen', color: 'gruen' },
      { name: 'Auto und Verkehr', color: 'blau' },
      { name: 'Versicherungen', color: 'lila' },
      { name: 'Bank und Finanzen', color: 'tuerkis' },
      { name: 'Steuer', color: 'gelb' },
      { name: 'Gesundheit', color: 'rot' },
      { name: 'Haustiere', color: 'orange' },
      { name: 'Arbeit und Rente', color: 'blau' },
      { name: 'Behörden', color: 'grau' },
      { name: 'Verträge und Abos', color: 'lila' },
      { name: 'Sonstiges', color: 'grau' },
    ],
    fromTags: [
      { name: 'Mondfalter', letterCount: 4 },
      { name: 'Fuchspfade', letterCount: 3 },
      { name: 'Wolkenpost', letterCount: 2 },
      { name: 'Astern', letterCount: 2 },
      { name: 'Birken', letterCount: 2 },
      { name: 'Disteln', letterCount: 2 },
      { name: 'Erlen', letterCount: 2 },
      { name: 'Farn', letterCount: 2 },
      { name: 'Gänseblümchen', letterCount: 2 },
      { name: 'Hasel', letterCount: 2 },
      { name: 'Iris', letterCount: 2 },
      { name: 'Jasmin', letterCount: 2 },
    ],
  })
})

it('appends new folders in selection order and retains the letters of an adopted tag', async () => {
  const t = await start()
  t.letter(1)
  t.letter(2)
  t.tag('Haus und Wohnen', [], 4)
  t.tag('Wolkenpost', [1, 2])
  t.sqlite.exec(`
    UPDATE tag SET color = 'orange' WHERE id = 1;
    UPDATE tag SET origin = 'ai' WHERE id = 2;
    UPDATE document_tag SET origin = 'ai' WHERE document_id = 2 AND tag_id = 2;
  `)

  const response = await t.send('POST', '/api/shelf/set-up', {
    folders: [
      { name: 'HAUS UND WOHNEN', color: 'gruen', aiFiling: true },
      { name: 'Auto und Verkehr', color: 'blau', aiFiling: true },
      { name: 'Wolkenpost', color: 'grau', aiFiling: false },
      { name: 'Versicherungen', color: 'lila', aiFiling: true },
    ],
  })
  expect(response.statusCode).toBe(204)
  expect(t.savedFolders()).toEqual([
    [1, 'Haus und Wohnen', 'orange', 0, 4],
    [3, 'Auto und Verkehr', 'blau', 1, 5],
    [2, 'Wolkenpost', 'grau', 0, 6],
    [4, 'Versicherungen', 'lila', 1, 7],
  ])
  expect(await t.get('/api/folders')).toMatchObject({
    setUp: true,
    folders: [
      { id: 1, letterCount: 0 },
      { id: 3, letterCount: 0 },
      { id: 2, letterCount: 2 },
      { id: 4, letterCount: 0 },
    ],
  })
  expect(await t.get('/api/documents?ordner=2')).toMatchObject({
    items: [{ id: 2 }, { id: 1 }],
    total: 2,
  })

  t.setTime('2026-11-28T11:00:00.000Z')
  expect(
    (
      await t.send('POST', '/api/shelf/set-up', {
        folders: [{ name: 'Federarchiv', color: 'gelb', aiFiling: false }],
      })
    ).statusCode,
  ).toBe(409)
  expect(
    t.sqlite.prepare('SELECT name FROM tag ORDER BY id').pluck().all(),
  ).toEqual([
    'Haus und Wohnen',
    'Wolkenpost',
    'Auto und Verkehr',
    'Versicherungen',
  ])
  expect(t.sqlite.prepare('SELECT set_up_at FROM shelf').pluck().get()).toBe(
    '2026-11-28T10:00:00.000Z',
  )
})

it('marks the shelf with an empty selection and leaves existing folders alone', async () => {
  const t = await start()
  t.tag('Mondgarten', [], 4)

  expect(
    (await t.send('POST', '/api/shelf/set-up', { folders: [] })).statusCode,
  ).toBe(204)
  expect(await t.get('/api/folders')).toMatchObject({ setUp: true })
  expect(t.savedFolders()).toEqual([[1, 'Mondgarten', null, 0, 4]])
})

it('rejects more than 30 folders before making any changes', async () => {
  const t = await start()
  const folders = Array.from({ length: 31 }, (_, index) => ({
    name: `Mondfach ${index + 1}`,
    color: 'grau',
    aiFiling: false,
  }))
  expect(
    (await t.send('POST', '/api/shelf/set-up', { folders })).statusCode,
  ).toBe(400)
  expect(await t.get('/api/folders')).toEqual({
    setUp: false,
    folders: [],
    unfiled: { letterCount: 0, years: [] },
    all: { letterCount: 0, years: [] },
  })
  expect(
    (
      await t.send('POST', '/api/shelf/set-up', {
        folders: folders.slice(0, 30),
      })
    ).statusCode,
  ).toBe(204)
  expect(t.savedFolders()).toHaveLength(30)
})

it('rolls back created and adopted folders if the setup marker cannot be saved', async () => {
  const t = await start()
  t.tag('Sternenkarte', [])
  t.sqlite.exec(`
    CREATE TRIGGER fail_shelf_setup BEFORE INSERT ON shelf
    BEGIN
      SELECT RAISE(ABORT, 'Setup marker unavailable');
    END;
  `)

  expect(
    (
      await t.send('POST', '/api/shelf/set-up', {
        folders: [
          { name: 'Mondgarten', color: 'gruen', aiFiling: true },
          { name: 'Sternenkarte', color: 'grau', aiFiling: false },
        ],
      })
    ).statusCode,
  ).toBe(500)
  expect(
    t.sqlite.prepare('SELECT name, shelf_position FROM tag').raw().all(),
  ).toEqual([['Sternenkarte', null]])
  expect(await t.get('/api/folders')).toMatchObject({
    setUp: false,
    folders: [],
  })
})

it('adopts an existing long analysis tag without allowing a new folder with a long name', async () => {
  const t = await start()
  const name = 'Wolkenbilder'.repeat(10)
  t.letter(1)
  t.letter(2)
  t.tag(name, [1, 2])
  t.sqlite.exec("UPDATE tag SET origin = 'ai' WHERE id = 1;")

  expect(await t.get('/api/shelf/starter')).toMatchObject({
    fromTags: [{ name, letterCount: 2 }],
  })
  expect(
    (
      await t.send('POST', '/api/shelf/set-up', {
        folders: [{ name: `${name} und mehr`, color: 'grau', aiFiling: false }],
      })
    ).statusCode,
  ).toBe(400)
  expect(
    (
      await t.send('POST', '/api/shelf/set-up', {
        folders: [{ name, color: 'grau', aiFiling: false }],
      })
    ).statusCode,
  ).toBe(204)
  expect(t.savedFolders()).toEqual([[1, name, 'grau', 0, 1]])
  expect(await t.get('/api/folders')).toEqual({
    setUp: true,
    folders: [
      {
        id: 1,
        name,
        color: 'grau',
        aiFiling: false,
        position: 1,
        letterCount: 2,
        years: [{ year: '2026', letterCount: 2 }],
      },
    ],
    unfiled: { letterCount: 0, years: [] },
    all: { letterCount: 2, years: [{ year: '2026', letterCount: 2 }] },
  })
})
