import { QueryClient } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { apiFetch, browserPage, endPage, sessionKey } from './api'
import { clearSharedFiles } from './shared-files'

// The cache of shared files is a dependency here; it is tested on its own in
// shared-files.test.ts.
const events = vi.hoisted(() => [] as string[])
vi.mock('./shared-files', () => ({
  // Takes a moment, like the browser's Cache Storage.
  clearSharedFiles: vi.fn(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10))
    events.push('cleared')
  }),
}))

afterEach(() => {
  events.length = 0
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.mocked(clearSharedFiles).mockClear()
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

it('discards shared files on sign-out before the page reloads', async () => {
  const client = signedInPage()
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async () => new Response(null, { status: 204 })),
  )
  await apiFetch(client, '/api/auth/logout', { method: 'POST' })
  // The sign-out waits for the clearing; ending the page starts it again.
  expect(events).toEqual(['cleared', 'reloaded'])
})

it('discards shared files when the page ends for another reason', () => {
  const client = signedInPage()
  endPage(client)
  expect(clearSharedFiles).toHaveBeenCalledTimes(1)
  expect(events).toEqual(['reloaded'])
})
