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
    return true
  }),
}))

afterEach(() => {
  events.length = 0
  vi.useRealTimers()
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
  await vi.waitFor(() => expect(events).toEqual(['cleared', 'reloaded']))
  expect(clearSharedFiles).toHaveBeenCalledTimes(1)
})

it('discards shared files when the page ends for another reason', async () => {
  const client = signedInPage()
  endPage(client)
  expect(events).toEqual([])
  await vi.waitFor(() => expect(events).toEqual(['cleared', 'reloaded']))
})

it('reloads after one second if discarding hangs', async () => {
  vi.useFakeTimers()
  vi.mocked(clearSharedFiles).mockImplementationOnce(
    () => new Promise<boolean>(() => {}),
  )
  const client = signedInPage()
  endPage(client)
  await vi.advanceTimersByTimeAsync(999)
  expect(events).toEqual([])
  await vi.advanceTimersByTimeAsync(1)
  expect(events).toEqual(['reloaded'])
})

it('reloads at once if discarding fails', async () => {
  vi.mocked(clearSharedFiles).mockImplementationOnce(async () => {
    throw new Error('Speicher gesperrt')
  })
  const client = signedInPage()
  endPage(client)
  await vi.waitFor(() => expect(events).toEqual(['reloaded']))
})
