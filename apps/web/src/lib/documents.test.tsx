import {
  onlineManager,
  QueryClient,
  QueryObserver,
} from '@tanstack/react-query'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { documentDetailSchema } from '@postfuchs/shared'
import {
  browserPage,
  endPage,
  parseResponse,
  sessionKey,
  sessionOptions,
} from '@/lib/api'
import {
  documentActions,
  documentQuery,
  listRefreshInterval,
  uploadPdf,
  uploadPhotos,
} from '@/lib/documents'
import { historyQuery } from '@/lib/notes'

it.each([
  ['soon', 5000],
  ['later', 60_000],
  [null, false],
] as const)('uses the filing refresh interval for %s', (refresh, interval) => {
  expect(listRefreshInterval(refresh)).toBe(interval)
})

const owner = { id: 1, username: 'inhaber', displayName: 'Inhaber' }
const other = { id: 2, username: 'gast', displayName: 'Gast' }

function setup(account: typeof owner) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  client.setQueryData(sessionKey, {
    setupRequired: false,
    account: owner,
    csrfToken: 'old-token',
    timeZone: 'Europe/Berlin',
    sourceUrl: 'https://github.com/FrankMudhenn/postfuchs',
  })
  const fetchApi = vi.fn<typeof fetch>(async (path, options) => {
    if (path === '/api/auth/session')
      return Response.json({
        setupRequired: false,
        account,
        csrfToken: 'new-token',
        timeZone: 'Europe/Berlin',
        sourceUrl: 'https://github.com/FrankMudhenn/postfuchs',
      })
    const token = new Headers(options?.headers).get('x-csrf-token')
    return token === 'new-token'
      ? Response.json(
          { fileName: 'brief-0123abcd.pdf', source: 'scan', legacy: false },
          { status: 202 },
        )
      : Response.json(
          { message: 'Ungültiges Token', code: 'csrf-invalid' },
          { status: 403 },
        )
  })
  vi.stubGlobal('fetch', fetchApi)
  const uploads = () =>
    fetchApi.mock.calls.filter(([path]) => path === '/api/uploads')
  return { client, uploads }
}

const file = () =>
  new File(['%PDF-1.4'], 'brief.pdf', { type: 'application/pdf' })

afterEach(() => {
  vi.unstubAllGlobals()
})

const sentTokens = (calls: Parameters<typeof fetch>[]) =>
  calls.map(([, options]) => new Headers(options?.headers).get('x-csrf-token'))

it('retries an upload once with the token of the current sign-in', async () => {
  const { client, uploads } = setup(owner)
  await expect(uploadPdf(client, file(), 'scan', 1)).resolves.toEqual({
    fileName: 'brief-0123abcd.pdf',
    source: 'scan',
    legacy: false,
  })
  expect(sentTokens(uploads())).toEqual(['old-token', 'new-token'])
})

it('never repeats an upload as another account', async () => {
  const { client, uploads } = setup(other)
  await expect(uploadPdf(client, file(), 'scan', 1)).rejects.toMatchObject({
    status: 409,
  })
  expect(sentTokens(uploads())).toEqual(['old-token'])
})

it('sends nothing once another account is signed in than chose the files', async () => {
  const { client, uploads } = setup(owner)
  await expect(uploadPdf(client, file(), 'scan', 2)).rejects.toMatchObject({
    status: 409,
  })
  expect(uploads()).toEqual([])
})

it('names the account that chose the files on every attempt (#209)', async () => {
  const { client, uploads } = setup(owner)
  await uploadPdf(client, file(), 'scan', 1)
  expect(
    uploads().map(([, options]) =>
      new Headers(options?.headers).get('x-postfuchs-account'),
    ),
  ).toEqual(['1', '1'])
})

it('drops an upload answer that arrives after the page ended (#209)', async () => {
  const { client, uploads } = setup(owner)
  const answer = Promise.withResolvers<Response>()
  vi.mocked(fetch).mockImplementation(async () => answer.promise)
  const reload = vi.spyOn(browserPage, 'reload').mockImplementation(() => {})
  try {
    const sent = uploadPdf(client, file(), 'scan', 1)
    await vi.waitFor(() => expect(uploads()).toHaveLength(1))
    endPage(client)
    answer.resolve(
      Response.json(
        { fileName: 'brief-0123abcd.pdf', source: 'scan', legacy: false },
        { status: 202 },
      ),
    )
    await expect(sent).rejects.toMatchObject({ status: 409 })
  } finally {
    reload.mockRestore()
  }
})

it('ends the page when the server rejects an upload with 401 (#209)', async () => {
  const { client, uploads } = setup(owner)
  vi.mocked(fetch).mockImplementation(async () =>
    Response.json({ message: 'Bitte melde dich an.' }, { status: 401 }),
  )
  const reload = vi.spyOn(browserPage, 'reload').mockImplementation(() => {})
  try {
    await expect(uploadPdf(client, file(), 'scan', 1)).rejects.toMatchObject({
      status: 401,
    })
    expect(uploads()).toHaveLength(1)
    expect(reload).toHaveBeenCalledTimes(1)
  } finally {
    reload.mockRestore()
  }
})

it('sends nothing once the page has ended with its sign-in (#209)', async () => {
  const { client, uploads } = setup(owner)
  const reload = vi.spyOn(browserPage, 'reload').mockImplementation(() => {})
  try {
    endPage(client)
    await expect(uploadPdf(client, file(), 'scan', 1)).rejects.toMatchObject({
      status: 409,
    })
    expect(uploads()).toEqual([])
  } finally {
    reload.mockRestore()
  }
})

/**
 * The session was just renewed (e.g. a sign-in): its reload with the new token
 * is in flight, but the server has not answered yet.
 */
function setupWhileSessionReloads(account: typeof owner) {
  const { client, uploads } = setup(account)
  let answer = () => {}
  const answered = new Promise<void>((resolve) => (answer = resolve))
  const respond = vi.mocked(fetch).getMockImplementation()!
  vi.mocked(fetch).mockImplementation(async (path, options) => {
    if (path === '/api/auth/session') await answered
    return respond(path, options)
  })
  void client.fetchQuery(sessionOptions(client))
  return { client, uploads, answer }
}

it('sends an upload during a session reload once, with the new token', async () => {
  const { client, uploads, answer } = setupWhileSessionReloads(owner)
  const upload = uploadPdf(client, file(), 'scan', 1)
  answer()
  await expect(upload).resolves.toEqual({
    fileName: 'brief-0123abcd.pdf',
    source: 'scan',
    legacy: false,
  })
  expect(sentTokens(uploads())).toEqual(['new-token'])
})

it('sends photos during a session reload once, with the new token', async () => {
  const { client, answer } = setupWhileSessionReloads(owner)
  const upload = uploadPhotos(
    client,
    new Uint8Array(512),
    'brief.tar',
    'scan',
    1,
  )
  answer()
  await expect(upload).resolves.toEqual({
    fileName: 'brief-0123abcd.pdf',
    source: 'scan',
    legacy: false,
  })
  expect(
    sentTokens(
      vi
        .mocked(fetch)
        .mock.calls.filter(([path]) => path === '/api/uploads/fotos'),
    ),
  ).toEqual(['new-token'])
})

it('sends no upload that waited for a session reload when the connection is down by then', async () => {
  const { client, uploads, answer } = setupWhileSessionReloads(owner)
  onTestFinished(() => onlineManager.setOnline(true))
  const upload = uploadPdf(client, file(), 'scan', 1)
  onlineManager.setOnline(false)
  answer()
  await expect(upload).rejects.toMatchObject({
    status: 0,
    message:
      'Keine Verbindung. Es wurde nichts gespeichert. Versuch es noch einmal, wenn du wieder online bist.',
  })
  onlineManager.setOnline(true)
  expect(uploads()).toEqual([])
})

it('sends no photos that waited for a session reload when the connection is down by then', async () => {
  const { client, answer } = setupWhileSessionReloads(owner)
  onTestFinished(() => onlineManager.setOnline(true))
  const upload = uploadPhotos(
    client,
    new Uint8Array(512),
    'brief.tar',
    'scan',
    1,
  )
  onlineManager.setOnline(false)
  answer()
  await expect(upload).rejects.toMatchObject({ status: 0 })
  onlineManager.setOnline(true)
  expect(
    vi
      .mocked(fetch)
      .mock.calls.filter(([path]) => path === '/api/uploads/fotos'),
  ).toEqual([])
})

it('sends no upload when the session reload shows another account', async () => {
  const { client, uploads, answer } = setupWhileSessionReloads(other)
  const upload = uploadPdf(client, file(), 'scan', 1)
  answer()
  await expect(upload).rejects.toMatchObject({ status: 409 })
  expect(uploads()).toEqual([])
})

it('stops waiting for a hanging session reload after five seconds', async () => {
  vi.useFakeTimers()
  try {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    client.setQueryData(sessionKey, {
      setupRequired: false,
      account: owner,
      csrfToken: 'old-token',
      timeZone: 'Europe/Berlin',
      sourceUrl: 'https://github.com/FrankMudhenn/postfuchs',
    })
    // A reload on returning to the tab, with the token still valid, that never
    // gets an answer.
    const fetchApi = vi.fn<typeof fetch>(async (path) =>
      path === '/api/auth/session'
        ? new Promise<Response>(() => {})
        : Response.json(
            { fileName: 'brief-0123abcd.pdf', source: 'scan', legacy: false },
            { status: 202 },
          ),
    )
    vi.stubGlobal('fetch', fetchApi)
    const uploads = () =>
      fetchApi.mock.calls.filter(([path]) => path === '/api/uploads')
    void client.fetchQuery(sessionOptions(client))

    const upload = uploadPdf(client, file(), 'scan', 1)
    await vi.advanceTimersByTimeAsync(4999)
    expect(uploads()).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    await expect(upload).resolves.toEqual({
      fileName: 'brief-0123abcd.pdf',
      source: 'scan',
      legacy: false,
    })
    expect(sentTokens(uploads())).toEqual(['old-token'])
  } finally {
    vi.useRealTimers()
  }
})

it('gives up an upload after a rejection when the session does not load within five seconds', async () => {
  vi.useFakeTimers()
  try {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    client.setQueryData(sessionKey, {
      setupRequired: false,
      account: owner,
      csrfToken: 'old-token',
      timeZone: 'Europe/Berlin',
      sourceUrl: 'https://github.com/FrankMudhenn/postfuchs',
    })
    // The old token is invalid, and the session request never answers.
    const fetchApi = vi.fn<typeof fetch>(async (path) =>
      path === '/api/auth/session'
        ? new Promise<Response>(() => {})
        : Response.json(
            { message: 'Ungültiges Token', code: 'csrf-invalid' },
            { status: 403 },
          ),
    )
    vi.stubGlobal('fetch', fetchApi)
    const uploads = () =>
      fetchApi.mock.calls.filter(([path]) => path === '/api/uploads')

    const upload = uploadPdf(client, file(), 'scan', 1)
    const settled = vi.fn()
    upload.then(settled, settled)
    await vi.advanceTimersByTimeAsync(0)
    expect(sentTokens(uploads())).toEqual(['old-token'])
    await vi.advanceTimersByTimeAsync(4999)
    expect(settled).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await expect(upload).rejects.toMatchObject({
      status: 403,
      message: 'Ungültiges Token',
    })
    expect(sentTokens(uploads())).toEqual(['old-token'])
  } finally {
    vi.useRealTimers()
  }
})

it('lets a series of uploads wait for a hanging session reload only once', async () => {
  vi.useFakeTimers()
  try {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    client.setQueryData(sessionKey, {
      setupRequired: false,
      account: owner,
      csrfToken: 'old-token',
      timeZone: 'Europe/Berlin',
      sourceUrl: 'https://github.com/FrankMudhenn/postfuchs',
    })
    // A reload on returning to the tab, with the token still valid, that never
    // gets an answer.
    const fetchApi = vi.fn<typeof fetch>(async (path) =>
      path === '/api/auth/session'
        ? new Promise<Response>(() => {})
        : Response.json(
            { fileName: 'brief-0123abcd.pdf', source: 'scan', legacy: false },
            { status: 202 },
          ),
    )
    vi.stubGlobal('fetch', fetchApi)
    const uploads = () =>
      fetchApi.mock.calls.filter(([path]) => path === '/api/uploads')
    void client.fetchQuery(sessionOptions(client))

    const first = uploadPdf(client, file(), 'scan', 1)
    await vi.advanceTimersByTimeAsync(5000)
    await expect(first).resolves.toEqual({
      fileName: 'brief-0123abcd.pdf',
      source: 'scan',
      legacy: false,
    })
    const second = uploadPdf(client, file(), 'scan', 1)
    await vi.advanceTimersByTimeAsync(0)
    expect(sentTokens(uploads())).toEqual(['old-token', 'old-token'])
    await expect(second).resolves.toEqual({
      fileName: 'brief-0123abcd.pdf',
      source: 'scan',
      legacy: false,
    })
  } finally {
    vi.useRealTimers()
  }
})

const letter = {
  id: 7,
  analysisRevision: 0,
  letterDate: '2026-11-03',
  letterDateState: 'gelesen',
  receivedAt: '2026-11-22 08:00:00',
  docType: 'rechnung',
  sender: { id: 3, name: 'Erfundene Energie AG' },
  summary: 'Jahresabrechnung Strom',
  originalFileName: 'scan-0001.pdf',
  source: 'scan',
  legacy: false,
  status: 'fertig',
  ocrStatus: 'complete',
  analysisStatus: 'complete',
  analysisCost: null,
  analysisWaitsUntil: null,
  letterState: null,
  sentToProvider: false,
  processingError: null,
  processingErrorCode: null,
  qualityWarning: null,
  analysisError: null,
  analysisErrorDetails: null,
  canRetry: false,
  canFileWithoutAnalysis: false,
  filedWithoutAnalysis: false,
  hasPdf: true,
  pageCount: 1,
  heldPageCount: null,
  userFields: [],
  paymentDismissed: false,
  crossedHint: null,
  crossedOpened: false,
  tags: [],
  folders: [],
  removedFolders: [],
  case: null,
  contracts: [],
  onBehalf: null,
  payments: [],
  tasks: [],
}

it('reloads the history once when polling finds a release made elsewhere', async () => {
  vi.useFakeTimers()
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  })
  const waiting = {
    ...letter,
    status: 'zu-viele-seiten',
    ocrStatus: 'pending',
    analysisStatus: 'pending',
    heldPageCount: 51,
    pageCount: null,
  }
  const historyLetter = {
    id: 7,
    docType: null,
    letterDate: null,
    receivedAt: '2026-11-22 08:00:00',
    fileName: 'scan-0001.pdf',
    phone: null,
  }
  let released = false
  const fetchApi = vi.fn<typeof fetch>(async (path) => {
    if (path === '/api/documents/7')
      return Response.json(
        released
          ? { ...waiting, status: 'in-arbeit', heldPageCount: null }
          : waiting,
      )
    if (path === '/api/documents/7/history')
      return Response.json({
        entries: released
          ? [
              {
                id: 1,
                letter: historyLetter,
                kind: 'verarbeitung',
                text: 'Trotz 51 Seiten zur Verarbeitung freigegeben.',
                contactName: null,
                contactPhone: null,
                occurredAt: '2026-11-22T08:10:00.000Z',
                createdBy: 'Gast',
                updatedAt: null,
                updatedBy: null,
                followUp: null,
                relatedNoteId: null,
                relatedTaskId: null,
                event: null,
              },
            ]
          : [],
        letters: [historyLetter],
        defaultDocumentId: 7,
      })
    throw new Error(`Unexpected URL: ${String(path)}`)
  })
  vi.stubGlobal('fetch', fetchApi)
  const callsTo = (url: string) =>
    fetchApi.mock.calls.filter(([path]) => path === url)
  const observer = new QueryObserver(client, documentQuery(client, 7))
  const history = new QueryObserver(
    client,
    historyQuery(client, { documentId: 7 }),
  )
  const unsubscribe = observer.subscribe(() => {})
  const unsubscribeHistory = history.subscribe(() => {})
  try {
    const [initialLetter, initialHistory] = await Promise.all([
      observer.refetch(),
      history.refetch(),
    ])
    expect(initialLetter).toMatchObject({
      data: { status: 'zu-viele-seiten', heldPageCount: 51 },
    })
    expect(initialHistory).toMatchObject({ data: { entries: [] } })
    await vi.advanceTimersByTimeAsync(14_999)
    expect(callsTo('/api/documents/7')).toHaveLength(1)
    expect(callsTo('/api/documents/7/history')).toHaveLength(1)
    released = true
    await vi.advanceTimersByTimeAsync(1)
    expect(callsTo('/api/documents/7')).toHaveLength(2)
    expect(callsTo('/api/documents/7/history')).toHaveLength(2)
    expect(observer.getCurrentResult().data).toMatchObject({
      status: 'in-arbeit',
      heldPageCount: null,
    })
    expect(history.getCurrentResult().data).toMatchObject({
      entries: [
        {
          kind: 'verarbeitung',
          text: 'Trotz 51 Seiten zur Verarbeitung freigegeben.',
          createdBy: 'Gast',
        },
      ],
    })
    await vi.advanceTimersByTimeAsync(5000)
    expect(callsTo('/api/documents/7')).toHaveLength(3)
    expect(callsTo('/api/documents/7/history')).toHaveLength(2)
  } finally {
    unsubscribeHistory()
    unsubscribe()
    client.clear()
    vi.useRealTimers()
  }
})

it('keeps the new state when an older reload of the letter answers late', async () => {
  let answerReload: () => void = () => undefined
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>((path, options) => {
      if (path === '/api/documents/7/reanalyze' && options?.method === 'POST')
        return Promise.resolve(
          Response.json({
            ...letter,
            status: 'in-arbeit',
            analysisStatus: 'pending',
          }),
        )
      if (path === '/api/documents/7')
        // The reload started before the click and answers after it.
        return new Promise((resolve) => {
          answerReload = () => resolve(Response.json(letter))
        })
      return new Promise<Response>(() => undefined)
    }),
  )
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  client.setQueryData(sessionKey, {
    setupRequired: false,
    account: owner,
    csrfToken: 'token',
    timeZone: 'Europe/Berlin',
    sourceUrl: 'https://github.com/FrankMudhenn/postfuchs',
  })
  const reload = client
    .fetchQuery(documentQuery(client, 7))
    .catch(() => undefined)
  await documentActions.reanalyze(client, 7, 0)
  answerReload()
  await reload

  expect(
    client.getQueryData<{ status: string }>(['documents', 'detail', 7])?.status,
  ).toBe('in-arbeit')
})

/**
 * Like the real server, every session reload hands out a new CSRF token, also
 * within the same sign-in. Every upload is rejected with 403 by `reject`.
 */
function setupRejectedUploads(reject: () => Response) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  client.setQueryData(sessionKey, {
    setupRequired: false,
    account: owner,
    csrfToken: 'token-0',
    timeZone: 'Europe/Berlin',
    sourceUrl: 'https://github.com/FrankMudhenn/postfuchs',
  })
  let reloads = 0
  const fetchApi = vi.fn<typeof fetch>(async (path) =>
    path === '/api/auth/session'
      ? Response.json({
          setupRequired: false,
          account: owner,
          csrfToken: `token-${++reloads}`,
          timeZone: 'Europe/Berlin',
          sourceUrl: 'https://github.com/FrankMudhenn/postfuchs',
        })
      : reject(),
  )
  vi.stubGlobal('fetch', fetchApi)
  const sentTo = (path: string) =>
    sentTokens(fetchApi.mock.calls.filter(([called]) => called === path))
  return { client, sentTo }
}

const proxyRejection = () =>
  new Response('<h1>Forbidden</h1>', {
    status: 403,
    headers: { 'Content-Type': 'text/html' },
  })

it('sends a PDF only once when a proxy rejects it with 403', async () => {
  const { client, sentTo } = setupRejectedUploads(proxyRejection)
  await expect(uploadPdf(client, file(), 'scan', 1)).rejects.toMatchObject({
    status: 403,
    message: 'Das Hochladen hat nicht geklappt.',
  })
  expect(sentTo('/api/uploads')).toEqual(['token-0'])
})

it('sends photos only once when a proxy rejects them with 403', async () => {
  const { client, sentTo } = setupRejectedUploads(proxyRejection)
  await expect(
    uploadPhotos(client, new Uint8Array(512), 'brief.tar', 'scan', 1),
  ).rejects.toMatchObject({
    status: 403,
    message: 'Das Hochladen hat nicht geklappt.',
  })
  expect(sentTo('/api/uploads/fotos')).toEqual(['token-0'])
})

it("passes on an upload's 403 without the CSRF code unchanged and sends it only once", async () => {
  const { client, sentTo } = setupRejectedUploads(() =>
    Response.json(
      { message: 'Synthetische Ablehnung ohne CSRF-Grund.' },
      { status: 403 },
    ),
  )
  await expect(uploadPdf(client, file(), 'scan', 1)).rejects.toMatchObject({
    status: 403,
    message: 'Synthetische Ablehnung ohne CSRF-Grund.',
  })
  expect(sentTo('/api/uploads')).toEqual(['token-0'])
})

it('sends an upload only once when a 403 carries another code', async () => {
  const { client, sentTo } = setupRejectedUploads(() =>
    Response.json(
      {
        message: 'Synthetische Ablehnung mit fremdem Code.',
        code: 'forbidden',
      },
      { status: 403 },
    ),
  )
  await expect(uploadPdf(client, file(), 'scan', 1)).rejects.toMatchObject({
    status: 403,
    message: 'Synthetische Ablehnung mit fremdem Code.',
  })
  expect(sentTo('/api/uploads')).toEqual(['token-0'])
})

it('repeats an upload after a CSRF rejection at most once', async () => {
  const { client, sentTo } = setupRejectedUploads(() =>
    Response.json(
      { message: 'Ungültiges Token', code: 'csrf-invalid' },
      { status: 403 },
    ),
  )
  await expect(uploadPdf(client, file(), 'scan', 1)).rejects.toMatchObject({
    status: 403,
    message: 'Ungültiges Token',
  })
  expect(sentTo('/api/uploads')).toEqual(['token-0', 'token-1'])
})

it('meldet ein Hochladen nicht als gescheitert, wenn der Server es angenommen hat, die Antwort aber nicht mehr passt (#102)', async () => {
  const client = new QueryClient()
  client.setQueryData(sessionKey, {
    setupRequired: false,
    account: owner,
    csrfToken: 'token',
    timeZone: 'Europe/Berlin',
    sourceUrl: 'https://github.com/FrankMudhenn/postfuchs',
  })
  const fetchApi = vi.fn<typeof fetch>(async () =>
    // A newer server that renamed "fileName".
    Response.json(
      { name: 'brief-0123abcd.pdf', source: 'scan', legacy: false },
      { status: 202 },
    ),
  )
  vi.stubGlobal('fetch', fetchApi)
  await expect(uploadPdf(client, file(), 'scan', 1)).resolves.toBeUndefined()
  expect(fetchApi).toHaveBeenCalledTimes(1)
})

it('meldet eine unlesbare Antwort ohne Annahmebestätigung (202) weiter als Fehler (#102)', async () => {
  const client = new QueryClient()
  client.setQueryData(sessionKey, {
    setupRequired: false,
    account: owner,
    csrfToken: 'token',
    timeZone: 'Europe/Berlin',
    sourceUrl: 'https://github.com/FrankMudhenn/postfuchs',
  })
  // E.g. a proxy's sign-in page after a redirect: 200, but not PostFuchs.
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(
      async () =>
        new Response('{"seite":"Anmeldung beim Proxy"}', {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    ),
  )
  await expect(uploadPdf(client, file(), 'scan', 1)).rejects.toThrow(
    'Die Anfrage konnte nicht verarbeitet werden.',
  )
})

it('reads a letter from an older server without error codes and rule kinds', () => {
  const older: Record<string, unknown> = { ...letter }
  delete older.processingErrorCode
  delete older.analysisErrorDetails
  const parsed = parseResponse(documentDetailSchema, {
    ...older,
    processingError: 'Das Original fehlt im Archiv.',
    analysisError: 'Die Auswertung ist fehlgeschlagen.',
    folders: [
      {
        id: 4,
        name: 'Strom',
        color: 'blau',
        filedBy: 'rule',
        rule: { id: 9, label: 'Absender: Erfundene Energie AG' },
      },
    ],
  })
  expect(parsed).toMatchObject({
    processingError: 'Das Original fehlt im Archiv.',
    processingErrorCode: null,
    analysisError: 'Die Auswertung ist fehlgeschlagen.',
    analysisErrorDetails: null,
    folders: [
      {
        id: 4,
        rule: {
          id: 9,
          label: 'Absender: Erfundene Energie AG',
          kind: null,
          value: null,
        },
      },
    ],
  })
})
