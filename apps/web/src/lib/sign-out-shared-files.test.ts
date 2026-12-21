import { QueryClient } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { apiFetch, browserPage, endPage, sessionKey } from './api'

// The cache of shared files is a dependency here; it is tested on its own in
// shared-files.test.ts.
const events = vi.hoisted(() => [] as string[])
vi.mock('./shared-files', () => ({
  discardSharedFilesOnEnd: vi.fn(() => {
    events.push('discarding')
  }),
}))

afterEach(() => {
  events.length = 0
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function signedInPage() {
  const client = new QueryClient()
  client.setQueryData(sessionKey, {
    setupRequired: false,
    account: { id: 3, username: 'inhaber', displayName: 'Inhaber' },
    csrfToken: 'token-a',
    generation: 'sitzung-a',
  })
  vi.spyOn(browserPage, 'reload').mockImplementation(() => {
    events.push('reloaded')
  })
  return client
}

it('discards shared files on sign-out and reloads at once', async () => {
  const client = signedInPage()
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async () => new Response(null, { status: 204 })),
  )
  await apiFetch(client, '/api/auth/logout', { method: 'POST' })
  expect(events).toEqual(['discarding', 'reloaded'])
})

it('discards shared files when the page ends for another reason, without waiting', () => {
  const client = signedInPage()
  endPage(client)
  // Synchronous, as before shared files existed: the session ends at once.
  expect(events).toEqual(['discarding', 'reloaded'])
})
