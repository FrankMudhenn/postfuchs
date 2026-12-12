import { BroadcastChannel } from 'node:worker_threads'
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
  useMutation,
} from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import {
  apiFetch,
  browserPage,
  sessionKey,
  sessionOptions,
  useCredentialMutation,
  watchAccountChanges,
} from '@/lib/api'
import { setServerTimeZone } from '@/lib/calendar'
import { formatReceived } from '@/lib/documents'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('keeps a queued password out of the mutation cache before and after sending it', async () => {
  const client = new QueryClient({
    defaultOptions: { mutations: { gcTime: Infinity } },
  })
  const reply = Promise.withResolvers<void>()
  const fetchApi = vi.fn<typeof fetch>(
    async () => new Response(null, { status: 204 }),
  )
  vi.stubGlobal('fetch', fetchApi)
  const scope = { id: 'account-settings' }
  const { result, unmount } = renderHook(
    () => ({
      first: useMutation({ scope, mutationFn: () => reply.promise }),
      second: useCredentialMutation(
        (body: { password: string }) =>
          apiFetch(client, '/api/accounts', { method: 'POST', body }),
        { scope },
      ),
    }),
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  )
  onTestFinished(unmount)
  const mutations = () => client.getMutationCache().getAll()
  function expectPasswordOutsideCache() {
    expect(mutations()).toHaveLength(2)
    for (const { state } of mutations()) {
      expect(JSON.stringify(state.variables) ?? '').not.toContain(
        'Erfundenes-Passwort-42',
      )
    }
  }

  let settled: Promise<unknown>
  act(() => {
    settled = Promise.all([
      result.current.first.mutateAsync(),
      result.current.second.submit({ password: 'Erfundenes-Passwort-42' }),
    ])
  })
  try {
    await waitFor(() => {
      expect(
        mutations().map(({ state }) => [state.status, state.isPaused]),
      ).toEqual([
        ['pending', false],
        ['pending', true],
      ])
    })
    expect(fetchApi).not.toHaveBeenCalled()
    expectPasswordOutsideCache()
  } finally {
    await act(async () => {
      reply.resolve()
      await settled
    })
  }

  expect(mutations().map(({ state }) => state.status)).toEqual([
    'success',
    'success',
  ])
  expectPasswordOutsideCache()
  expect(fetchApi).toHaveBeenCalledTimes(1)
  expect(fetchApi).toHaveBeenCalledWith(
    '/api/accounts',
    expect.objectContaining({
      method: 'POST',
      body: '{"password":"Erfundenes-Passwort-42"}',
    }),
  )
})

/** The server has invalidated the cached token, and session requests hang. */
function setupHangingSession() {
  vi.useFakeTimers()
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  client.setQueryData(sessionKey, {
    setupRequired: false,
    account: { id: 1, username: 'inhaber', displayName: 'Inhaber' },
    csrfToken: 'old-token',
    timeZone: 'Europe/Berlin',
    sourceUrl: 'https://github.com/FrankMudhenn/postfuchs',
  })
  const fetchApi = vi.fn<typeof fetch>(async (path) =>
    path === '/api/auth/session'
      ? new Promise<Response>(() => {})
      : Response.json(
          { message: 'Synthetische CSRF-Ablehnung.', code: 'csrf-invalid' },
          { status: 403 },
        ),
  )
  vi.stubGlobal('fetch', fetchApi)
  const writes = () =>
    fetchApi.mock.calls
      .filter(([path]) => path === '/api/accounts')
      .map(([, options]) => new Headers(options?.headers).get('x-csrf-token'))
  const write = () => {
    const sent = apiFetch(client, '/api/accounts', {
      method: 'POST',
      body: { username: 'neu', password: 'synthetic-password' },
    })
    const settled = vi.fn()
    sent.then(settled, settled)
    return { sent, settled }
  }
  return { client, writes, write }
}

it('gives up the retry after a rejection when the session does not load within five seconds', async () => {
  const { writes, write } = setupHangingSession()

  const { sent, settled } = write()
  await vi.advanceTimersByTimeAsync(0)
  expect(writes()).toEqual(['old-token'])
  await vi.advanceTimersByTimeAsync(4999)
  expect(settled).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  await expect(sent).rejects.toMatchObject({
    status: 403,
    message: 'Synthetische CSRF-Ablehnung.',
  })
  expect(writes()).toEqual(['old-token'])
})

it('asks the server again after a rejection instead of relying on a reload that hung', async () => {
  vi.useFakeTimers()
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  client.setQueryData(sessionKey, {
    setupRequired: false,
    account: { id: 1, username: 'inhaber', displayName: 'Inhaber' },
    csrfToken: 'old-token',
    timeZone: 'Europe/Berlin',
    sourceUrl: 'https://github.com/FrankMudhenn/postfuchs',
  })
  // Right after a sign-in: the first reload never answers, a second one does.
  let sessionRequests = 0
  const fetchApi = vi.fn<typeof fetch>(async (path, options) => {
    if (path === '/api/auth/session')
      return ++sessionRequests === 1
        ? new Promise<Response>(() => {})
        : Response.json({
            setupRequired: false,
            account: { id: 1, username: 'inhaber', displayName: 'Inhaber' },
            csrfToken: 'new-token',
            timeZone: 'Europe/Berlin',
            sourceUrl: 'https://github.com/FrankMudhenn/postfuchs',
          })
    return new Headers(options?.headers).get('x-csrf-token') === 'new-token'
      ? Response.json({ id: 1, username: 'inhaber', displayName: 'Muster' })
      : Response.json(
          { message: 'Synthetische CSRF-Ablehnung.', code: 'csrf-invalid' },
          { status: 403 },
        )
  })
  vi.stubGlobal('fetch', fetchApi)
  void client.fetchQuery(sessionOptions(client)).catch(() => undefined)

  const sent = apiFetch(client, '/api/account/display-name', {
    method: 'PUT',
    body: { displayName: 'Muster' },
  })
  await vi.advanceTimersByTimeAsync(5000)
  await expect(sent).resolves.toEqual({
    id: 1,
    username: 'inhaber',
    displayName: 'Muster',
  })
  expect(
    fetchApi.mock.calls
      .filter(([path]) => path === '/api/account/display-name')
      .map(([, options]) => [
        options?.method,
        new Headers(options?.headers).get('x-csrf-token'),
        options?.body,
      ]),
  ).toEqual([
    ['PUT', 'old-token', '{"displayName":"Muster"}'],
    ['PUT', 'new-token', '{"displayName":"Muster"}'],
  ])
  expect(sessionRequests).toBe(2)
})

/**
 * Like the real server, every session reload hands out a new CSRF token, also
 * within the same sign-in. Every write is rejected with 403 by `reject`.
 */
function setupRejectedWrites(reject: () => Response) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  client.setQueryData(sessionKey, {
    setupRequired: false,
    account: { id: 1, username: 'inhaber', displayName: 'Inhaber' },
    csrfToken: 'token-0',
    timeZone: 'Europe/Berlin',
    sourceUrl: 'https://github.com/FrankMudhenn/postfuchs',
  })
  let reloads = 0
  const fetchApi = vi.fn<typeof fetch>(async (path) =>
    path === '/api/auth/session'
      ? Response.json({
          setupRequired: false,
          account: { id: 1, username: 'inhaber', displayName: 'Inhaber' },
          csrfToken: `token-${++reloads}`,
          timeZone: 'Europe/Berlin',
          sourceUrl: 'https://github.com/FrankMudhenn/postfuchs',
        })
      : reject(),
  )
  vi.stubGlobal('fetch', fetchApi)
  const writes = () =>
    fetchApi.mock.calls
      .filter(([path]) => path === '/api/accounts')
      .map(([, options]) => new Headers(options?.headers).get('x-csrf-token'))
  const write = () =>
    apiFetch(client, '/api/accounts', {
      method: 'POST',
      body: { username: 'neu', password: 'synthetic-password' },
    })
  return { writes, write, reloads: () => reloads }
}

/** A session reload that answers only when the test says so (#286). */
function setupDelayedSession() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  client.setQueryData(sessionKey, {
    setupRequired: false,
    account: { id: 1, username: 'inhaber', displayName: 'Inhaber' },
    csrfToken: 'old-token',
    timeZone: 'Europe/Berlin',
    sourceUrl: 'https://github.com/FrankMudhenn/postfuchs',
  })
  const session = Promise.withResolvers<Response>()
  const fetchApi = vi.fn<typeof fetch>(async (path) =>
    path === '/api/auth/session'
      ? session.promise
      : Response.json(
          { message: 'Synthetische CSRF-Ablehnung.', code: 'csrf-invalid' },
          { status: 403 },
        ),
  )
  vi.stubGlobal('fetch', fetchApi)
  onTestFinished(() => onlineManager.setOnline(true))
  const sessionRequests = () =>
    fetchApi.mock.calls.filter(([path]) => path === '/api/auth/session')
  const writes = () =>
    fetchApi.mock.calls
      .filter(([path]) => path === '/api/accounts')
      .map(([, options]) => new Headers(options?.headers).get('x-csrf-token'))
  const answerSession = () =>
    session.resolve(
      Response.json({
        setupRequired: false,
        account: { id: 1, username: 'inhaber', displayName: 'Inhaber' },
        csrfToken: 'new-token',
        timeZone: 'Europe/Berlin',
        sourceUrl: 'https://github.com/FrankMudhenn/postfuchs',
      }),
    )
  const write = () =>
    apiFetch(client, '/api/accounts', {
      method: 'POST',
      body: { username: 'neu', password: 'synthetic-password' },
    })
  return { client, sessionRequests, writes, answerSession, write }
}

it('does not repeat a rejected write when the connection is down once the session has reloaded', async () => {
  const { sessionRequests, writes, answerSession, write } =
    setupDelayedSession()

  const sent = write()
  await vi.waitFor(() => expect(sessionRequests()).toHaveLength(1))
  expect(writes()).toEqual(['old-token'])
  onlineManager.setOnline(false)
  answerSession()

  await expect(sent).rejects.toMatchObject({
    status: 0,
    message:
      'Keine Verbindung. Es wurde nichts gespeichert. Versuch es noch einmal, wenn du wieder online bist.',
  })
  onlineManager.setOnline(true)
  expect(writes()).toEqual(['old-token'])
})

it('does not send a write that waited for a session reload when the connection is down by then', async () => {
  const { client, sessionRequests, writes, answerSession, write } =
    setupDelayedSession()
  void client.fetchQuery(sessionOptions(client)).catch(() => undefined)
  await vi.waitFor(() => expect(sessionRequests()).toHaveLength(1))

  const sent = write()
  onlineManager.setOnline(false)
  answerSession()

  await expect(sent).rejects.toMatchObject({
    status: 0,
    message:
      'Keine Verbindung. Es wurde nichts gespeichert. Versuch es noch einmal, wenn du wieder online bist.',
  })
  onlineManager.setOnline(true)
  expect(writes()).toEqual([])
})

it('does not sign out after waiting for a session reload when the connection is down by then', async () => {
  const { client, sessionRequests, answerSession } = setupDelayedSession()
  const fetchApi = vi.mocked(fetch)
  void client.fetchQuery(sessionOptions(client)).catch(() => undefined)
  await vi.waitFor(() => expect(sessionRequests()).toHaveLength(1))

  const sent = apiFetch(client, '/api/auth/logout', { method: 'POST' })
  onlineManager.setOnline(false)
  answerSession()

  await expect(sent).rejects.toMatchObject({
    status: 0,
    message: 'Keine Verbindung. Die Abmeldung wurde nicht gesendet.',
  })
  onlineManager.setOnline(true)
  expect(
    fetchApi.mock.calls.filter(([path]) => path === '/api/auth/logout'),
  ).toEqual([])
})

it('does not repeat a write that a proxy rejected with 403', async () => {
  const { writes, write, reloads } = setupRejectedWrites(
    () =>
      new Response('<h1>Forbidden</h1>', {
        status: 403,
        headers: { 'Content-Type': 'text/html' },
      }),
  )
  await expect(write()).rejects.toMatchObject({
    status: 403,
    message: 'Die Anfrage konnte nicht verarbeitet werden.',
  })
  expect(writes()).toEqual(['token-0'])
  expect(reloads()).toBe(0)
})

it('passes on a 403 without the CSRF code unchanged and sends the write only once', async () => {
  const { writes, write } = setupRejectedWrites(() =>
    Response.json(
      { message: 'Synthetische Ablehnung ohne CSRF-Grund.' },
      { status: 403 },
    ),
  )
  await expect(write()).rejects.toMatchObject({
    status: 403,
    message: 'Synthetische Ablehnung ohne CSRF-Grund.',
  })
  expect(writes()).toEqual(['token-0'])
})

it('sends a write only once when a 403 carries another code, keeping its message', async () => {
  for (const code of ['forbidden', 403]) {
    const { writes, write } = setupRejectedWrites(() =>
      Response.json(
        { message: 'Synthetische Ablehnung mit fremdem Code.', code },
        { status: 403 },
      ),
    )
    await expect(write()).rejects.toMatchObject({
      status: 403,
      message: 'Synthetische Ablehnung mit fremdem Code.',
    })
    expect(writes()).toEqual(['token-0'])
  }
})

it('repeats a write after a CSRF rejection at most once', async () => {
  const { writes, write } = setupRejectedWrites(() =>
    Response.json(
      { message: 'Synthetische CSRF-Ablehnung.', code: 'csrf-invalid' },
      { status: 403 },
    ),
  )
  await expect(write()).rejects.toMatchObject({
    status: 403,
    message: 'Synthetische CSRF-Ablehnung.',
  })
  expect(writes()).toEqual(['token-0', 'token-1'])
})

it('shows days in the time zone the session names (#84)', async () => {
  onTestFinished(() => setServerTimeZone('Europe/Berlin'))
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async () =>
      Response.json({
        setupRequired: false,
        account: { id: 1, username: 'inhaber', displayName: 'Inhaber' },
        csrfToken: 'token',
        timeZone: 'Asia/Tokyo',
        sourceUrl: 'https://github.com/FrankMudhenn/postfuchs',
      }),
    ),
  )
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  await client.fetchQuery(sessionOptions(client))
  // 15:30 UTC is already 00:30 the next day in Tokyo (UTC+9), still the
  // 14th in Europe and America.
  expect(formatReceived('2026-01-14 15:30:00')).toBe('15.01.2026')
})

const signedInAt = (generation: string, csrfToken: string) => ({
  setupRequired: false,
  account: { id: 1, username: 'inhaber', displayName: 'Inhaber' },
  csrfToken,
  timeZone: 'Europe/Berlin',
  sourceUrl: 'https://github.com/FrankMudhenn/postfuchs',
  generation,
})
const generationA = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
const generationB = 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBA'

/** A page of account 1 whose next session read waits for the test. */
function pageWithPendingSession() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  client.setQueryData(sessionKey, signedInAt(generationA, 'token-a'))
  const reloaded = Promise.withResolvers<Response>()
  const sessionAccounts: (string | null)[] = []
  // The cookie's session: 'token-a…' for generation A, 'token-b' for B.
  let currentToken = 'token-a'
  const renewSession = () => (currentToken = 'token-b')
  const requests: {
    path: string
    token: string | null
    account: string | null
  }[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (path, options) => {
      const headers = new Headers(options?.headers)
      if (path === '/api/auth/session') {
        sessionAccounts.push(headers.get('x-postfuchs-account'))
        return reloaded.promise
      }
      requests.push({
        path: String(path),
        token: headers.get('x-csrf-token'),
        account: headers.get('x-postfuchs-account'),
      })
      // A session the server has already revoked.
      if (path === '/api/revoked')
        return Response.json(
          { message: 'Bitte melde dich an.' },
          { status: 401 },
        )
      if (path !== '/api/auth/logout') return Response.json({ ready: true })
      // Like the server: a token is valid only for its own session.
      return headers.get('x-csrf-token')?.startsWith(currentToken)
        ? new Response(null, { status: 204 })
        : Response.json(
            { message: 'Synthetische CSRF-Ablehnung.', code: 'csrf-invalid' },
            { status: 403 },
          )
    }),
  )
  const reload = vi.spyOn(browserPage, 'reload').mockImplementation(() => {})
  onTestFinished(() => reload.mockRestore())
  const refresh = client
    .fetchQuery(sessionOptions(client))
    .catch(() => undefined)
  return {
    client,
    reloaded,
    requests,
    reload,
    refresh,
    renewSession,
    sessionAccounts,
  }
}

it('names the account of the page on its own requests, not on session, sign-in, setup or status (#209)', async () => {
  const { client, reloaded, requests, refresh, sessionAccounts } =
    pageWithPendingSession()
  reloaded.resolve(
    Response.json(signedInAt(generationA, 'token-a'), {
      headers: { 'x-postfuchs-session-generation': generationA },
    }),
  )
  await refresh
  await apiFetch(client, '/api/settings/ai')
  await apiFetch(client, '/api/accounts', { method: 'POST', body: {} })
  await apiFetch(client, '/api/auth/login', { method: 'POST', body: {} })
  await apiFetch(client, '/api/auth/setup', { method: 'POST', body: {} })
  await apiFetch(client, '/api/status')
  expect(requests.map(({ path, account }) => [path, account])).toEqual([
    ['/api/settings/ai', '1'],
    ['/api/accounts', '1'],
    ['/api/auth/login', null],
    ['/api/auth/setup', null],
    ['/api/status', null],
  ])
  // The session read went out while the page showed account 1.
  expect(sessionAccounts).toEqual([null])
})

it('ends the page on a 401 to a write sent with the token of a reloaded generation (#209)', async () => {
  const { client, reloaded, requests, reload, refresh } =
    pageWithPendingSession()
  // The write waits for the reload, which brings generation B.
  const write = apiFetch(client, '/api/revoked', { method: 'POST', body: {} })
  reloaded.resolve(
    Response.json(signedInAt(generationB, 'token-b'), {
      headers: { 'x-postfuchs-session-generation': generationB },
    }),
  )
  await refresh
  await expect(write).rejects.toMatchObject({ status: 401 })
  expect(requests).toEqual([
    { path: '/api/revoked', token: 'token-b', account: '1' },
  ])
  // Generation B itself was rejected: no later session read is needed.
  expect(reload).toHaveBeenCalledTimes(1)
})

it('tells the other tabs of a sign-out before a parallel 401 reloads the page (#209)', async () => {
  vi.stubGlobal('BroadcastChannel', BroadcastChannel)
  const client = new QueryClient()
  client.setQueryData(sessionKey, signedInAt(generationA, 'token-a'))
  const logout = Promise.withResolvers<Response>()
  const logoutSent = Promise.withResolvers<void>()
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (path) => {
      if (path === '/api/auth/logout') {
        logoutSent.resolve()
        return logout.promise
      }
      // The server has revoked the session before its answer to the logout.
      return Response.json({ message: 'Bitte melde dich an.' }, { status: 401 })
    }),
  )
  const reload = vi.spyOn(browserPage, 'reload').mockImplementation(() => {})
  onTestFinished(() => reload.mockRestore())
  const stop = watchAccountChanges(client)
  const messages: unknown[] = []
  const otherTab = new BroadcastChannel('postfuchs:session')
  otherTab.addEventListener('message', (event) => messages.push(event.data))
  try {
    const signOut = apiFetch(client, '/api/auth/logout', { method: 'POST' })
    await logoutSent.promise
    await expect(apiFetch(client, '/api/ingestion')).rejects.toMatchObject({
      status: 401,
    })
    expect(reload).not.toHaveBeenCalled()
    logout.resolve(new Response(null, { status: 204 }))
    await expect(signOut).resolves.toBeUndefined()
    await vi.waitFor(() => expect(messages).toEqual(['signed-out']))
    expect(reload).toHaveBeenCalledTimes(1)
  } finally {
    logout.resolve(new Response(null, { status: 204 }))
    otherTab.close()
    stop()
  }
})

it('does not sign out a renewed session that a pending reload brings after the click (#209)', async () => {
  const { client, reloaded, requests, reload, refresh, renewSession } =
    pageWithPendingSession()
  const signOut = apiFetch(client, '/api/auth/logout', { method: 'POST' })
  // Another tab changed the password: same account, new generation.
  renewSession()
  reloaded.resolve(
    Response.json(signedInAt(generationB, 'token-b'), {
      headers: { 'x-postfuchs-session-generation': generationB },
    }),
  )
  await refresh
  await expect(signOut).resolves.toBeUndefined()
  // Only the clicked session's token goes out; the server refuses it.
  expect(requests).toEqual([
    { path: '/api/auth/logout', token: 'token-a', account: '1' },
  ])
  // The page reloads and shows the renewed session instead.
  expect(reload).toHaveBeenCalledTimes(1)
  await expect(apiFetch(client, '/api/settings/ai')).rejects.toMatchObject({
    status: 401,
  })
  expect(requests).toHaveLength(1)
})

it('signs out with the token of the clicked session when the pending reload brings the same one (#209)', async () => {
  const { client, reloaded, requests, reload, refresh } =
    pageWithPendingSession()
  const signOut = apiFetch(client, '/api/auth/logout', { method: 'POST' })
  reloaded.resolve(
    Response.json(signedInAt(generationA, 'token-a2'), {
      headers: { 'x-postfuchs-session-generation': generationA },
    }),
  )
  await refresh
  await expect(signOut).resolves.toBeUndefined()
  expect(requests).toEqual([
    { path: '/api/auth/logout', token: 'token-a2', account: '1' },
  ])
  expect(reload).toHaveBeenCalledTimes(1)
  expect(client.getQueryData(sessionKey)).toMatchObject({ account: null })
})

it('signs out with the clicked token when the server names no generation (#209)', async () => {
  const { client, reloaded, requests, reload, refresh } =
    pageWithPendingSession()
  // E.g. a proxy that drops the generation header.
  client.setQueryData(sessionKey, {
    ...signedInAt(generationA, 'token-a'),
    generation: undefined,
  })
  const signOut = apiFetch(client, '/api/auth/logout', { method: 'POST' })
  reloaded.resolve(Response.json(signedInAt(generationA, 'token-a3')))
  await refresh
  await expect(signOut).resolves.toBeUndefined()
  expect(requests).toEqual([
    { path: '/api/auth/logout', token: 'token-a', account: '1' },
  ])
  expect(reload).toHaveBeenCalledTimes(1)
})

/** A page of account 1 whose sign-out answer the test controls. */
function pageSigningOut(answerOther: () => Promise<Response>) {
  const client = new QueryClient()
  client.setQueryData(sessionKey, signedInAt(generationA, 'token-a'))
  const logout = Promise.withResolvers<Response>()
  let logoutRequests = 0
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (path) => {
      if (path !== '/api/auth/logout') return answerOther()
      logoutRequests++
      return logout.promise
    }),
  )
  const reload = vi.spyOn(browserPage, 'reload').mockImplementation(() => {})
  onTestFinished(() => reload.mockRestore())
  const signOut = apiFetch(client, '/api/auth/logout', {
    method: 'POST',
  }).catch((error: unknown) => error)
  return {
    client,
    logout,
    reload,
    signOut,
    logoutRequests: () => logoutRequests,
  }
}

it('reloads five seconds after the session ended when the sign-out answer never comes (#209)', async () => {
  vi.useFakeTimers()
  const { client, reload, logoutRequests } = pageSigningOut(async () =>
    Response.json({ message: 'Bitte melde dich an.' }, { status: 401 }),
  )
  expect(logoutRequests()).toBe(1)
  // The server revoked the session, but its answer to the sign-out hangs.
  await expect(apiFetch(client, '/api/ingestion')).rejects.toMatchObject({
    status: 401,
  })
  await vi.advanceTimersByTimeAsync(4999)
  expect(reload).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(reload).toHaveBeenCalledTimes(1)
})

it.each([
  [
    'a server error',
    () =>
      Response.json(
        { message: 'Synthetischer Serverfehler.' },
        { status: 500 },
      ),
    { status: 500, message: 'Synthetischer Serverfehler.' },
  ],
  [
    'a network error',
    () => {
      throw new TypeError('Synthetisch offline.')
    },
    { name: 'TypeError', message: 'Synthetisch offline.' },
  ],
] as const)(
  'keeps the page readable when the sign-out fails with %s (#209)',
  async (_case, answer, error) => {
    const { client, logout, reload, signOut } = pageSigningOut(async () =>
      Response.json({ ready: true }),
    )
    try {
      logout.resolve(answer())
    } catch (thrown) {
      logout.reject(thrown)
    }
    expect(await signOut).toMatchObject(error)
    await expect(apiFetch(client, '/api/settings/ai')).resolves.toEqual({
      ready: true,
    })
    expect(reload).not.toHaveBeenCalled()
    expect(client.getQueryData(sessionKey)).toMatchObject({
      account: { id: 1 },
    })
  },
)

it('ends a page on any sign-out message, even one sent from a later session (#209)', async () => {
  vi.stubGlobal('BroadcastChannel', BroadcastChannel)
  const client = new QueryClient()
  client.setQueryData(sessionKey, signedInAt(generationA, 'token-a'))
  client.setQueryData(['accounts'], [{ id: 1 }])
  const reload = vi.spyOn(browserPage, 'reload').mockImplementation(() => {})
  onTestFinished(() => reload.mockRestore())
  const stop = watchAccountChanges(client)
  const sender = new BroadcastChannel('postfuchs:session')
  try {
    // The sending tab had already moved on to generation B.
    sender.postMessage('signed-out')
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1))
    expect(client.getQueryData(['accounts'])).toBeUndefined()
    expect(client.getQueryData(sessionKey)).toMatchObject({ account: null })
  } finally {
    sender.close()
    stop()
  }
})
