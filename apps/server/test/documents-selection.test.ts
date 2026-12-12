import { expect, it, onTestFinished } from 'vitest'
import { buildApp } from '../src/app.js'
import { analysisFixture } from './analysis-fixture.js'
import { apiClient } from './api-client.js'
import { letters } from './letters/letters.js'

// The basket of the filing (#291) keeps only letter numbers and reads the
// letters through GET /api/documents/selection.

async function start() {
  const f = analysisFixture()
  f.setTime('2026-11-28T10:05:00.000Z')
  const app = buildApp(
    f.config,
    { enabled: false },
    { now: f.now, analysis: { fetch: f.fake.fetch, start: false } },
  )
  onTestFinished(() => app.close())
  const client = apiClient(app)
  await client.signUp('testkonto', 'synthetic-selection-password-1')
  return { ...f, app, send: client.send }
}

const receivedAt = '2026-11-28 10:00:00'

it('returns the letters the filing shows, in the order asked for, private ones included', async () => {
  const f = await start()
  const first = f.seed(letters.info, {
    receivedAt,
    originalFileName: 'Erfundene Ablesung.pdf',
  })
  const privateDoc = f.seed(letters.info, {
    receivedAt,
    source: 'privat',
    originalFileName: 'Erfundener Privatbrief.pdf',
  })
  const trashed = f.seed(letters.info, {
    receivedAt,
    deletedAt: '2026-11-28T09:00:00.000Z',
    originalFileName: 'Erfundener Papierkorbbrief.pdf',
  })
  const unknown = trashed.id + 1000

  const response = await f.send(
    'GET',
    `/api/documents/selection?ids=${privateDoc.id},${unknown},${trashed.id},${first.id}`,
  )

  expect(response.statusCode).toBe(200)
  const { items } = response.json<{
    items: { id: number; originalFileName: string; source: string }[]
  }>()
  expect(
    items.map(({ id, originalFileName, source }) => ({
      id,
      originalFileName,
      source,
    })),
  ).toEqual([
    {
      id: privateDoc.id,
      originalFileName: 'Erfundener Privatbrief.pdf',
      source: 'privat',
    },
    {
      id: first.id,
      originalFileName: 'Erfundene Ablesung.pdf',
      source: 'scan',
    },
  ])
})

it('returns an empty list when no asked letter is left', async () => {
  const f = await start()
  const trashed = f.seed(letters.info, {
    receivedAt,
    deletedAt: '2026-11-28T09:00:00.000Z',
  })

  const response = await f.send(
    'GET',
    `/api/documents/selection?ids=${trashed.id}`,
  )

  expect(response.statusCode).toBe(200)
  expect(response.json<unknown>()).toEqual({ items: [] })
})

it.each([
  ['no numbers', ''],
  ['zero', 'ids=0'],
  ['a negative number', 'ids=-1'],
  ['a leading zero', 'ids=01'],
  ['a number with 16 digits', 'ids=1000000000000000'],
  ['a word', 'ids=eins'],
  ['an empty entry', 'ids=1,,2'],
  ['a trailing comma', 'ids=1,'],
  ['a repeated number', 'ids=3,4,3'],
  [
    '501 numbers',
    `ids=${Array.from({ length: 501 }, (_, i) => i + 1).join(',')}`,
  ],
  ['an unknown parameter', 'ids=1&seite=2'],
])('rejects %s', async (_label, query) => {
  const f = await start()
  const response = await f.send('GET', `/api/documents/selection?${query}`)
  expect(response.statusCode).toBe(400)
})

it('accepts 500 numbers', async () => {
  const f = await start()
  const letter = f.seed(letters.info, { receivedAt })
  const ids = [
    letter.id,
    ...Array.from({ length: 499 }, (_, i) => letter.id + 1 + i),
  ]
  const response = await f.send(
    'GET',
    `/api/documents/selection?ids=${ids.join(',')}`,
  )
  expect(response.statusCode).toBe(200)
  expect(
    response.json<{ items: { id: number }[] }>().items.map(({ id }) => id),
  ).toEqual([letter.id])
})

it('answers only a signed-in account', async () => {
  const f = await start()
  const letter = f.seed(letters.info, { receivedAt })
  const response = await f.app.inject({
    method: 'GET',
    url: `/api/documents/selection?ids=${letter.id}`,
  })
  expect(response.statusCode).toBe(401)
  expect(response.body).not.toContain('test.pdf')
})
