import type { DocumentDetail } from '@postfuchs/shared'
import { expect, it } from 'vitest'
import { startTrashApp } from './trash-fixture.js'

const requestId = '0123456789abcdef0123456789abcdef'

async function setup() {
  const { letter, send, sqlite } = await startTrashApp()
  const { id } = letter({ files: false })
  return {
    assign: (body: { title: string; requestId?: string }) =>
      send('PUT', `/api/documents/${id}/case`, body),
    titles: () =>
      sqlite.prepare('SELECT title FROM "case" ORDER BY id').pluck().all(),
  }
}

it.each([
  ['the same title', 'Mietvertrag Musterweg'],
  ['a different title', 'Mietvertrag Beispielgasse'],
])(
  'reuses the case when the request ID is repeated with %s',
  async (_, title) => {
    const { assign, titles } = await setup()
    const first = await assign({ title: 'Mietvertrag Musterweg', requestId })
    const repeated = await assign({ title, requestId })

    expect(first.statusCode).toBe(200)
    expect(repeated.statusCode).toBe(200)
    const firstCase = first.json<DocumentDetail>().case
    const repeatedCase = repeated.json<DocumentDetail>().case
    expect(firstCase).toMatchObject({
      id: expect.any(Number),
      title: 'Mietvertrag Musterweg',
    })
    expect(repeatedCase).toMatchObject({
      id: firstCase?.id,
      title: 'Mietvertrag Musterweg',
    })
    expect(titles()).toEqual(['Mietvertrag Musterweg'])
  },
)

it('creates separate cases when the request IDs differ', async () => {
  const { assign, titles } = await setup()
  const first = await assign({ title: 'Mietvertrag Musterweg', requestId })
  const second = await assign({
    title: 'Mietvertrag Musterweg',
    requestId: 'fedcba9876543210fedcba9876543210',
  })
  expect(first.statusCode).toBe(200)
  expect(second.statusCode).toBe(200)
  expect(first.json<DocumentDetail>().case?.id).not.toBe(
    second.json<DocumentDetail>().case?.id,
  )
  expect(titles()).toEqual(['Mietvertrag Musterweg', 'Mietvertrag Musterweg'])
})

it('creates separate cases for legacy requests without an ID', async () => {
  const { assign, titles } = await setup()
  const first = await assign({ title: 'Mietvertrag Musterweg' })
  const second = await assign({ title: 'Mietvertrag Musterweg' })
  expect(first.statusCode).toBe(200)
  expect(second.statusCode).toBe(200)
  expect(first.json<DocumentDetail>().case?.id).not.toBe(
    second.json<DocumentDetail>().case?.id,
  )
  expect(titles()).toEqual(['Mietvertrag Musterweg', 'Mietvertrag Musterweg'])
})

it.each([
  '0123456789abcdef0123456789abcde',
  '0123456789ABCDEF0123456789ABCDEF',
])('rejects a malformed request ID (%s)', async (requestId) => {
  const { assign, titles } = await setup()
  const response = await assign({ title: 'Mietvertrag Musterweg', requestId })
  expect(response.statusCode).toBe(400)
  expect(titles()).toEqual([])
})
