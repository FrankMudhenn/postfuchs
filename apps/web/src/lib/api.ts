import {
  accountHeader,
  csrfInvalidCode,
  sessionGenerationHeader,
  sessionResponseSchema,
  type Account,
  type SessionResponse,
} from '@postfuchs/shared'
import {
  queryOptions,
  useMutation,
  type QueryClient,
  type UseMutationOptions,
} from '@tanstack/react-query'
import i18n from 'i18next'
import { useCallback, useState } from 'react'
import type { z } from 'zod'
import { setServerTimeZone } from '@/lib/calendar'
import { clearFilingBasket } from './basket'
import { clearSharedFiles } from './shared-files'
import { buildHeader, updateWatch } from './app-update'
import { offlineWriteMessage, sendWhenOnline } from './offline-write'
import { serverErrorText } from './server-texts'
import { sessionKey } from './query-client'

export { sessionKey } from './query-client'

const sessionPath = '/api/auth/session'
const loginPath = '/api/auth/login'
const logoutPath = '/api/auth/logout'
const setupPath = '/api/auth/setup'
const statusPath = '/api/status'
type BrowserSession = SessionResponse & { generation?: string }
// Requests that do not belong to the account of an open page.
const unboundPaths = [sessionPath, loginPath, setupPath, statusPath]
/**
 * Pages whose account has ended or changed (#209). Such a page is reloaded;
 * until the browser does so, it sends nothing and takes no answer.
 */
const endedPages = new WeakSet<QueryClient>()
const notifySignOut = new WeakMap<QueryClient, () => void>()
// A sign-out under way; the reload waits for it, so other tabs hear of it.
const pendingSignOuts = new WeakMap<QueryClient, Promise<unknown>>()
const responseGenerations = new WeakMap<object, string>()
const sessionChannel = 'postfuchs:session'
const signOutSignal = 'signed-out'

/** The browser page itself; tests replace the reload. */
export const browserPage = {
  reload: () => window.location.reload(),
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    options?: ErrorOptions,
    /** A code the server names the error with, e.g. 'in-trash' (#81). */
    public readonly code?: string,
  ) {
    super(message, options)
  }
}

export function isSeenConflict(error: unknown): error is ApiError {
  return (
    error instanceof ApiError &&
    error.status === 409 &&
    error.code === 'seen-changed'
  )
}

export function isGoneOrChanged(error: unknown): error is ApiError {
  return (
    isSeenConflict(error) || (error instanceof ApiError && error.status === 404)
  )
}

export function errorMessage(error: unknown): string {
  return error instanceof ApiError || error instanceof OutdatedResponseError
    ? error.message
    : i18n.t('api.requestFailed')
}

type ApiOptions = {
  method?: 'GET' | 'POST' | 'DELETE' | 'PUT' | 'PATCH'
  body?: unknown
  signal?: AbortSignal
  includeErrorBody?: boolean
}

/**
 * Whether this page still belongs to the account it was showing. Once that
 * account has ended or changed, the page is reloaded and sends nothing more.
 */
export function pageIsCurrent(client: QueryClient) {
  return !endedPages.has(client)
}

/**
 * Ends this page's account (#209): nothing it loaded stays, nothing more goes
 * out, and the browser reloads the page, which then asks the server who is
 * signed in. Called on every sign-out and account change, whatever the cause.
 */
/** How long ending a page waits for shared files to be discarded. */
export const sharedFilesWaitLimit = 1000

export function endPage(client: QueryClient) {
  if (endedPages.has(client)) return
  endedPages.add(client)
  // The basket of the filing belongs to this account only (#291).
  clearFilingBasket()
  // Files shared with the app wait for whoever is signed in; a sign-out or
  // another account discards them. The reload waits for that, but never
  // longer than sharedFilesWaitLimit: the page ends in any case.
  const cleared = Promise.race([
    clearSharedFiles().catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, sharedFilesWaitLimit)),
  ])
  client.getMutationCache().clear()
  void client.cancelQueries()
  client.removeQueries({
    predicate: (query) => query.queryKey[0] !== sessionKey[0],
  })
  // Leave the protected pages at once; the reload may take a moment.
  client.setQueryData<BrowserSession>(
    sessionKey,
    (current) =>
      current && { ...current, account: null, generation: undefined },
  )
  // A 401 can arrive while the sign-out is under way (the server has revoked
  // the session already). Reload only after its answer told the other tabs,
  // but wait no longer than the usual limit if that answer never comes.
  const signingOut = pendingSignOuts.get(client)
  if (!signingOut) {
    void cleared.then(() => browserPage.reload())
    return
  }
  let reloaded = false
  const reload = () => {
    if (reloaded) return
    reloaded = true
    clearTimeout(timer)
    void cleared.then(() => browserPage.reload())
  }
  const timer = setTimeout(reload, sessionWaitLimit)
  void signingOut.then(reload, reload)
}

/**
 * Handles a 401 to a request this page sent as `sentWith`: the session has
 * ended or the cookie belongs to another account, so the page ends. Only a
 * request sent before the page's session changed (its own password change,
 * a reload that brought a new generation) proves nothing; then the reloaded
 * session tells.
 */
export function noteUnauthorized(
  client: QueryClient,
  sentWith: SessionResponse | undefined,
) {
  const current = client.getQueryData<BrowserSession>(sessionKey)
  if (current?.account && sentWith?.account && sameSession(current, sentWith))
    endPage(client)
  else void client.invalidateQueries({ queryKey: sessionKey, exact: true })
}

function signedOut() {
  return new ApiError(401, i18n.t('api.signInRequired'))
}

async function errorFrom(response: Response, includeErrorBody?: boolean) {
  const errorBody: unknown = await response.json().catch(() => undefined)
  const code =
    errorBody &&
    typeof errorBody === 'object' &&
    'code' in errorBody &&
    typeof errorBody.code === 'string'
      ? errorBody.code
      : undefined
  return new ApiError(
    response.status,
    serverErrorText(errorBody) ?? i18n.t('api.requestFailed'),
    includeErrorBody ? { cause: errorBody } : undefined,
    code,
  )
}

/**
 * Signs out exactly the session the page showed when the user clicked (#209).
 * The request carries that session's CSRF token, which the server accepts
 * only for that session. A renewed session (a password change in another
 * tab) is therefore never signed out in its place: the server rejects the old
 * token, and the page reloads and shows the renewed session.
 */
export function signOutOfflineMessage() {
  return i18n.t('api.signOutOffline')
}

async function signOut(client: QueryClient) {
  const clicked = client.getQueryData<BrowserSession>(sessionKey)
  if (!clicked?.account || endedPages.has(client)) {
    endPage(client)
    return
  }
  let session = clicked
  if (client.isFetching({ queryKey: sessionKey, exact: true }) > 0) {
    // E.g. right after signing in, the token of the new session is on its way.
    // Its token is taken only if it is still the clicked session.
    const loaded = await loadSessionWithinLimit(client)
    if (loaded?.account && sameSession(loaded, clicked)) session = loaded
  }
  if (endedPages.has(client)) throw signedOut()
  const accountId = String(clicked.account.id)
  // Checked again after waiting for the session: a sign-out is never sent
  // after the connection dropped and came back.
  const sent = sendWhenOnline(
    () =>
      fetch(logoutPath, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          [accountHeader]: accountId,
          'x-csrf-token': session.csrfToken,
        },
        cache: 'no-store',
      }),
    signOutOfflineMessage(),
  )
  const done = sent.then((response) => finishSignOut(client, response))
  pendingSignOuts.set(client, done)
  try {
    return await done
  } finally {
    if (pendingSignOuts.get(client) === done) pendingSignOuts.delete(client)
  }
}

async function finishSignOut(client: QueryClient, response: Response) {
  updateWatch.noteServerBuild(response.headers.get(buildHeader))
  if (response.status === 204) {
    notifySignOut.get(client)?.()
    endPage(client)
    return
  }
  // The session has ended or is no longer the one shown: the reload tells.
  if (response.status === 401 || (await isCsrfRejection(response))) {
    endPage(client)
    return
  }
  throw await errorFrom(response)
}

export async function apiFetch(
  client: QueryClient,
  path: string,
  { method = 'GET', body, signal, includeErrorBody }: ApiOptions = {},
): Promise<unknown> {
  if (path === logoutPath && method === 'POST') return signOut(client)

  const headers = new Headers({ Accept: 'application/json' })
  if (body !== undefined) headers.set('Content-Type', 'application/json')
  const payload = body === undefined ? undefined : JSON.stringify(body)

  const before = client.getQueryData<BrowserSession>(sessionKey)
  const sentAs = before?.account?.id ?? null
  // The server answers 401 if the cookie now belongs to another account.
  const boundTo = unboundPaths.includes(path) ? null : sentAs
  if (boundTo !== null) headers.set(accountHeader, String(boundTo))

  function send(csrfToken?: string) {
    if (endedPages.has(client)) throw signedOut()
    if (method !== 'GET' && csrfToken) headers.set('x-csrf-token', csrfToken)
    const request = () =>
      fetch(path, {
        method,
        headers: new Headers(headers),
        body: payload,
        signal,
        cache: 'no-store',
      })
    // A write may have waited for the session first. Checked again right
    // before it goes out, so it is not sent after the connection dropped.
    return method === 'GET' ? request() : sendWhenOnline(request)
  }

  // The session (account and token) the request was last sent with.
  let sentWith = before
  if (method !== 'GET') {
    const current = await sessionForWrite(client)
    // Only take a renewed token for the same account.
    if ((current?.account?.id ?? null) === sentAs) sentWith = current
  }
  let response = await send(sentWith?.csrfToken)
  if (method !== 'GET') {
    const session = await sessionForRetry(client, response)
    // Never repeat an action the user confirmed as someone else (another tab
    // may have switched the account meanwhile). Without a session in time, the
    // rejection stands.
    if (session && (session.account?.id ?? null) === sentAs) {
      sentWith = session
      response = await send(session.csrfToken)
    }
  }
  const build = response.headers.get(buildHeader)
  updateWatch.noteServerBuild(build)
  if (response.status === 401 && path !== sessionPath) {
    // A failed sign-in proves nothing about the session; the reload tells.
    if (boundTo !== null) noteUnauthorized(client, sentWith)
    else void client.invalidateQueries({ queryKey: sessionKey, exact: true })
  }
  if (!response.ok) throw await errorFrom(response, includeErrorBody)
  // A late answer for a page whose account has ended.
  if (boundTo !== null && endedPages.has(client)) throw signedOut()
  const generation = response.headers.get(sessionGenerationHeader)
  if (response.status === 204) {
    if (path === '/api/account/password' && method === 'PUT')
      client.setQueryData<BrowserSession>(sessionKey, (current) =>
        current?.account && sameSession(current, sentWith)
          ? { ...current, generation: generation ?? undefined }
          : current,
      )
    return
  }
  const answer: unknown = await response.json()
  if (boundTo !== null && endedPages.has(client)) throw signedOut()
  if (generation && typeof answer === 'object' && answer !== null)
    responseGenerations.set(answer, generation)
  return withBuild(answer, build)
}

function sameSession(
  current: BrowserSession,
  sent: BrowserSession | undefined,
) {
  return sent?.generation
    ? current.generation === sent.generation
    : current === sent
}

export function sessionGenerationOf(answer: unknown) {
  return typeof answer === 'object' && answer !== null
    ? responseGenerations.get(answer)
    : undefined
}

/** The build each answer named, for its schema check (#102). */
const answerBuilds = new WeakMap<object, string>()

/**
 * Remembers which build the server named with this answer. Answers that run
 * in parallel may name different builds (during an update), so the build
 * travels with the answer itself.
 */
export function withBuild(answer: unknown, build: string | null) {
  if (build && typeof answer === 'object' && answer !== null)
    answerBuilds.set(answer, build)
  return answer
}

/** An answer from the server that does not fit what this page expects (#102). */
export class OutdatedResponseError extends Error {
  constructor(
    message: string,
    cause: unknown,
    /** Whether the answer came from a newer build than this page's. */
    public readonly updated: boolean,
  ) {
    super(message, { cause })
  }
}

/** Removes the keys at `path` that the schema does not know. */
function removeKeys(value: unknown, path: PropertyKey[], keys: string[]) {
  let target = value
  for (const step of path) {
    if (typeof target !== 'object' || target === null) return
    target = (target as Record<PropertyKey, unknown>)[step]
  }
  if (typeof target !== 'object' || target === null) return
  for (const key of keys) delete (target as Record<string, unknown>)[key]
}

/**
 * Reads an answer from the server with a schema from @postfuchs/shared. The
 * schemas are strict, which the server needs for what it sends and accepts.
 * When reading, this page tolerates fields it does not know (#102): a newer
 * server may add one before this page is reloaded, and ignoring it is safe.
 * Anything else that does not fit (a missing field, another type) throws; if
 * the server named a newer build, the page is outdated and asks to reload.
 */
export function parseResponse<Schema extends z.ZodType>(
  schema: Schema,
  value: unknown,
): z.output<Schema> {
  const result = schema.safeParse(value)
  if (result.success) return result.data
  // Zod reports every unknown key in one pass, nested ones included, while it
  // still checks the known fields; so one round of removing them suffices.
  const { issues } = result.error
  if (issues.every((issue) => issue.code === 'unrecognized_keys')) {
    const copy: unknown = structuredClone(value)
    for (const issue of issues) removeKeys(copy, issue.path, issue.keys)
    const tolerant = schema.safeParse(copy)
    if (tolerant.success) return tolerant.data
  }
  // Also said where the error shows, e.g. in a dialog that covers the notice.
  const updated = updateWatch.reportOutdatedResponse(
    typeof value === 'object' && value !== null
      ? answerBuilds.get(value)
      : undefined,
  )
  throw new OutdatedResponseError(
    i18n.t(updated ? 'api.updated' : 'api.requestFailed'),
    result.error,
    updated,
  )
}

/**
 * A hanging session reload must not keep a write busy for longer than this,
 * neither before it is sent nor when it is retried after a rejection.
 */
const sessionWaitLimit = 5000

/**
 * Per client, the state of the session query while a reload hung past the wait
 * limit. Every dispatch gives the query a new state object, so the same object
 * means the same reload is still hanging.
 */
const overdueReloads = new WeakMap<QueryClient, object>()

/**
 * Joins the session reload in flight or starts one. Resolves with the session,
 * or with undefined if it fails or takes too long. A reload that already kept a
 * write waiting for the full limit makes no further write wait, so a series of
 * uploads does not wait five seconds each.
 */
function reloadIsOverdue(client: QueryClient) {
  const state = client.getQueryState(sessionKey)
  return state !== undefined && overdueReloads.get(client) === state
}

async function loadSessionWithinLimit(client: QueryClient) {
  if (reloadIsOverdue(client)) return undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      client.fetchQuery(sessionOptions(client)).catch(() => undefined),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => {
          const hanging = client.getQueryState(sessionKey)
          if (hanging) overdueReloads.set(client, hanging)
          resolve(undefined)
        }, sessionWaitLimit)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * The latest known session, for the CSRF token of a write. A sign-in, sign-out
 * or password change starts a new session and reloads it for the token that
 * belongs to it; a write sent before that reload arrives would carry the
 * outdated token and be rejected first, so this waits for a reload in flight.
 * If the reload fails or takes longer than a few seconds, the cached session is
 * all there is, and a rejected write fetches the token afterwards. Callers
 * must still check that the session belongs to the account the page was
 * showing.
 */
export async function sessionForWrite(client: QueryClient) {
  if (client.isFetching({ queryKey: sessionKey, exact: true }) > 0)
    await loadSessionWithinLimit(client)
  return client.getQueryData<SessionResponse>(sessionKey)
}

/**
 * Whether the server rejected a write for its CSRF token. Only its own
 * rejection carries the code; a 403 from anywhere else (a proxy, a route that
 * refuses the action) does not, and the token is new on every session reload,
 * so comparing tokens cannot tell the two apart (#58). Leaves the body unread.
 */
async function isCsrfRejection(response: Response) {
  if (response.status !== 403) return false
  const body: unknown = await response
    .clone()
    .json()
    .catch(() => undefined)
  // Checked apart from the error message, which other 403s keep regardless of
  // what else their body holds.
  return (
    typeof body === 'object' &&
    body !== null &&
    'code' in body &&
    body.code === csrfInvalidCode
  )
}

/**
 * The session to repeat a write with, once, after `response` rejected it, or
 * undefined if the write must not be repeated: only the server's own CSRF
 * rejection is retried, anything else could carry out an action or an upload
 * twice. Also undefined if the session cannot be loaded in time. This safety
 * net always asks the server: a reload that already hung past the limit is
 * replaced by a fresh one. Callers must still check that the session belongs to
 * the account the write was meant for.
 */
export async function sessionForRetry(client: QueryClient, response: Response) {
  if (!(await isCsrfRejection(response))) return undefined
  if (reloadIsOverdue(client))
    await client.cancelQueries({ queryKey: sessionKey, exact: true })
  return loadSessionWithinLimit(client)
}

/**
 * Only the session query renews the sign-in on the server (#227). It runs on
 * every load and return to the page, and every six hours while the page stays
 * visible, so a window that is never hidden keeps its sign-in too.
 */
export const sessionRenewInterval = 6 * 60 * 60 * 1000

export function sessionOptions(client: QueryClient) {
  return queryOptions({
    queryKey: sessionKey,
    queryFn: async ({ signal }) => {
      const answer = await apiFetch(client, sessionPath, { signal })
      const session = parseResponse(sessionResponseSchema, answer)
      // Days on screen are the server's days (#84).
      setServerTimeZone(session.timeZone)
      // E.g. the session ran out while the tab was closed or asleep: a later
      // sign-in starts with an empty basket, even for the same account (#291).
      if (!session.account) clearFilingBasket()
      return { ...session, generation: sessionGenerationOf(answer) }
    },
    staleTime: 0,
    refetchInterval: sessionRenewInterval,
    retry: false,
  })
}

/**
 * Tells the other open tabs of this address that a session has ended. The
 * message names nothing: each tab that shows an account reloads and then sees
 * what the server says (#209).
 */
function subscribeToSignOuts(client: QueryClient, receive: () => void) {
  if (typeof window.BroadcastChannel === 'function') {
    const channel = new window.BroadcastChannel(sessionChannel)
    notifySignOut.set(client, () => channel.postMessage(signOutSignal))
    channel.addEventListener('message', receive)
    return () => channel.close()
  }

  function onStorage(event: StorageEvent) {
    if (event.key === sessionChannel && event.newValue) receive()
  }

  window.addEventListener('storage', onStorage)
  notifySignOut.set(client, () => {
    try {
      window.localStorage.setItem(sessionChannel, signOutSignal)
      window.localStorage.removeItem(sessionChannel)
    } catch {
      // Some browser privacy settings block storage. A later session reload
      // still discovers the server-side revocation.
    }
  })
  return () => window.removeEventListener('storage', onStorage)
}

/**
 * Ends the page (see endPage) the moment the session shows another account or
 * none, or another tab reports a sign-out. Returns the function that stops
 * watching.
 */
export function watchAccountChanges(client: QueryClient) {
  const stopSignOuts = subscribeToSignOuts(client, () => {
    if (client.getQueryData<SessionResponse>(sessionKey)?.account)
      endPage(client)
  })
  const accountOf = (data: unknown) =>
    (data as SessionResponse | undefined)?.account?.id ?? null
  let accountId = accountOf(client.getQueryData(sessionKey))
  const unsubscribe = client.getQueryCache().subscribe(({ query }) => {
    if (query.queryKey[0] !== sessionKey[0]) return
    const previous = accountId
    accountId = accountOf(query.state.data)
    if (previous !== null && previous !== accountId) endPage(client)
  })
  return () => {
    unsubscribe()
    notifySignOut.delete(client)
    stopSignOuts()
  }
}

/** Ends this page's account after it was removed here, also in other tabs. */
export function endSignedOutPage(client: QueryClient) {
  notifySignOut.get(client)?.()
  endPage(client)
}

/** Shows the account this page has just signed in or set up. */
export async function setSessionAccount(
  client: QueryClient,
  account: Account,
  generation?: string,
) {
  const cancelled = client.cancelQueries({ queryKey: sessionKey, exact: true })
  client.setQueryData<BrowserSession>(
    sessionKey,
    (current) =>
      current && {
        ...current,
        account,
        generation,
        setupRequired: false,
      },
  )
  await cancelled
  // CSRF tokens belong to one sign-in, so fetch the token of the new session.
  void client.invalidateQueries({ queryKey: sessionKey, exact: true })
}

/**
 * useMutation for requests with passwords. TanStack Query keeps the variables
 * of a mutation after it settles. A request token keeps the input outside
 * the cache even when a mutation scope queues the request. Offline requests
 * fail instead of waiting for a connection.
 */
export function useCredentialMutation<TInput, TData>(
  send: (input: TInput) => Promise<TData>,
  options: Omit<UseMutationOptions<TData, Error, object>, 'mutationFn'> = {},
) {
  const [inputs] = useState(() => new WeakMap<object, TInput>())
  const mutation = useMutation({
    ...options,
    networkMode: 'always',
    retry: false,
    // Runs before a scope queue: an offline click fails at once, and as a
    // failed attempt of this mutation, so an older result (e.g. the calendars
    // of an earlier connection test) is no longer shown.
    onMutate: (...args) =>
      sendWhenOnline(
        async () => options.onMutate?.(...args),
        i18n.t('api.credentialsOffline'),
      ),
    mutationFn: (request: object) => {
      const input = inputs.get(request)
      inputs.delete(request)
      return sendWhenOnline(async () => {
        if (input === undefined)
          throw new ApiError(0, i18n.t('api.credentialsOffline'))
        try {
          return await send(input)
        } catch (error) {
          // apiFetch may refuse the write later, after waiting for a session.
          if (
            error instanceof ApiError &&
            error.status === 0 &&
            error.message === offlineWriteMessage()
          )
            throw new ApiError(0, i18n.t('api.credentialsOffline'))
          throw error
        }
      }, i18n.t('api.credentialsOffline'))
    },
  })
  const { mutateAsync } = mutation
  const submit = useCallback(
    async (input: TInput) => {
      const request = {}
      inputs.set(request, input)
      try {
        return await mutateAsync(request)
      } finally {
        inputs.delete(request)
      }
    },
    [inputs, mutateAsync],
  )
  return { ...mutation, submit }
}
