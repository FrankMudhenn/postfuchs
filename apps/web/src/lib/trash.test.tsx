import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { sessionKey } from '@/lib/api'
import { historyKey } from '@/lib/documents'
import { historyQuery } from '@/lib/notes'
import { changeTrash } from '@/lib/trash'

afterEach(() => {
  vi.unstubAllGlobals()
})

it('drops the history of a letter moved to the trash instead of asking for it again', async () => {
  const fetchApi = vi.fn<typeof fetch>()
  fetchApi
    .mockResolvedValueOnce(
      Response.json({ letters: [], entries: [], defaultDocumentId: 5 }),
    )
    .mockResolvedValueOnce(Response.json({ count: 1 }))
    .mockImplementation(async () =>
      Response.json({ message: 'Brief nicht gefunden.' }, { status: 404 }),
    )
  vi.stubGlobal('fetch', fetchApi)
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  client.setQueryData(sessionKey, {
    setupRequired: false,
    account: { id: 1, username: 'inhaber', displayName: 'Inhaber' },
    csrfToken: 'token',
    timeZone: 'Europe/Berlin',
    sourceUrl: 'https://github.com/FrankMudhenn/postfuchs',
  })
  const letter = historyQuery(client, { documentId: 5 })
  const otherLetter = [...historyKey, { documentId: 6 }]
  const relatedCase = [...historyKey, { caseId: 5 }]
  client.setQueryData(otherLetter, {
    letters: [],
    entries: [],
    defaultDocumentId: 6,
  })
  client.setQueryData(relatedCase, {
    letters: [],
    entries: [],
    defaultDocumentId: null,
  })
  await client.fetchQuery(letter)
  const observer = new QueryObserver(client, { ...letter, staleTime: Infinity })
  const unsubscribe = observer.subscribe(() => {})

  try {
    await changeTrash(client, 'move', [5])

    expect(client.getQueryData(letter.queryKey)).toBeUndefined()
    expect(client.getQueryState(otherLetter)).toMatchObject({
      data: { letters: [], entries: [], defaultDocumentId: 6 },
      isInvalidated: true,
    })
    expect(client.getQueryState(relatedCase)).toMatchObject({
      data: { letters: [], entries: [], defaultDocumentId: null },
      isInvalidated: true,
    })
    expect(fetchApi.mock.calls.map(([path]) => path)).toEqual([
      '/api/documents/5/history',
      '/api/trash',
    ])
  } finally {
    unsubscribe()
    client.clear()
  }
})
