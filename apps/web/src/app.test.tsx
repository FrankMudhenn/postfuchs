import '@testing-library/jest-dom/vitest'
import { BroadcastChannel } from 'node:worker_threads'
import type {
  Account,
  AiSettings,
  BackupStatus,
  CalendarStatus,
  IngestionStatus,
  PaymentDetail,
  PaymentListItem,
  ScannerSettings,
  SessionResponse,
  StatusResponse,
} from '@postfuchs/shared'
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query'
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
  type MockInstance,
} from 'vitest'
import { UnencryptedConnectionNotice } from '@/components/protected-layout'
import { browserPage, pageIsCurrent } from '@/lib/api'
import { updateWatch } from '@/lib/app-update'
import { createQueryClient } from '@/lib/query-client'
import { App } from './app'
import { scan } from './test-support/girocode-scan'
import { servedInOrder } from '@/test-support/served-in-order'

const status: StatusResponse = {
  status: 'ok',
  version: '0.1.0',
  sourceUrl: 'https://github.com/FrankMudhenn/postfuchs',
  database: { ok: true, migrationsApplied: 4, fts5: true },
  analysisConfigured: false,
  ingestionWorking: true,
  untrustedForwarding: 0,
}

const healthyIngestion: IngestionStatus = {
  working: true,
  lastIngestedAt: null,
  problems: [],
  moreProblems: 0,
  rescannedInTrash: 0,
  legacyFolder: false,
}

const owner: Account = {
  id: 1,
  username: 'zora.test',
  displayName: 'Zora.Test',
}
const second: Account = {
  id: 2,
  username: 'anton.test',
  displayName: 'Anton.Test',
}
const savedAccounts = (accounts: Account[]) =>
  accounts.map((account) => ({ ...account, createdAt: '2026-11-21 12:00:00' }))

const loggedOut: SessionResponse = {
  account: null,
  setupRequired: false,
  csrfToken: 'test-token',
  timeZone: 'Europe/Berlin',
  sourceUrl: 'https://github.com/FrankMudhenn/postfuchs',
}
const loggedIn: SessionResponse = { ...loggedOut, account: owner }
const credentials = {
  username: owner.displayName,
  password: 'synthetic-password',
}

const readySettings: AiSettings = {
  revision: 4,
  served: { boot: 'b1', seq: 1 },
  activeProvider: 'anthropic',
  analysis: { automatic: true, delayMinutes: 0 },
  analysisReady: true,
  waitingDocuments: 0,
  keyProblem: null,
  analysisHold: null,
  changed: null,
  providers: {
    anthropic: {
      model: 'claude-opus-5-5',
      defaultModel: 'claude-opus-5-5',
      keySource: 'settings',
      environmentFallback: false,
      keyHint: 'WXYZ',
      keyRevision: 2,
      keyChanged: { at: '2026-11-22T04:00:00.000Z', by: 'Zora.Test' },
    },
    openai: {
      model: 'gpt-6.2-astra',
      defaultModel: 'gpt-6.2-astra',
      keySource: null,
      environmentFallback: false,
      keyHint: null,
      keyRevision: 0,
      keyChanged: null,
    },
  },
}

// Plenty of room and no backup set up: no notices from these two.
const quietStorage = {
  level: 'ok',
  volumes: [
    {
      roles: ['archiv', 'daten', 'eingang', 'eingang-privat'],
      freeBytes: 50_000_000_000,
      totalBytes: 100_000_000_000,
      level: 'ok',
    },
  ],
  archiveBytes: 0,
  archiveMeasureFailed: false,
  databaseBytes: 0,
  months: [],
  averageMonthlyBytes: null,
  measuredAt: '2026-11-23T03:00:00.000Z',
  warnBytes: 5_000_000_000,
  reserveBytes: 1_000_000_000,
}
const quietBackup = {
  enabled: false,
  target: null,
  folderAvailable: false,
  sftp: null,
  smb: null,
  webdav: null,
  ftp: null,
  scheduleHour: 3,
  keepDays: 14,
  warnAfterDays: 3,
  running: null,
  lastSuccess: null,
  lastRun: null,
  nextAttemptAt: null,
  damagedCopies: null,
  notice: null,
}
const healthyCalendar: CalendarStatus = {
  configured: true,
  enabled: true,
  serverUrl: 'https://kalender.example.org/dav',
  username: 'testkonto',
  hasPassword: true,
  calendarUrl: 'https://kalender.example.org/dav/fristen/',
  calendarName: 'Fristen',
  allowHomeNetwork: false,
  includePrivate: false,
  kinds: ['frist'],
  reminderTerminDays: 1,
  reminderFristDays: 3,
  state: 'ok',
  error: null,
  errorAt: null,
  lastSuccessAt: null,
  entryCount: 0,
  pendingCount: 0,
  failedCount: 0,
}

function renderApp(
  path: string,
  fetchApi: typeof fetch,
  gcTime = 0,
  aiSettings: AiSettings | typeof fetch = readySettings,
  ingestion: IngestionStatus | (() => Promise<Response>) = healthyIngestion,
  {
    backup = quietBackup,
    calendar = healthyCalendar,
    storage = quietStorage,
  }: {
    backup?: BackupStatus | (() => BackupStatus)
    calendar?: CalendarStatus
    storage?: unknown
  } = {},
) {
  // Every signed-in page asks for the AI settings (the missing-key banner),
  // ingestion, free space, the backup and the calendar. Answer these apart
  // from each test's own requests.
  vi.stubGlobal(
    'fetch',
    servedInOrder(((input, init) =>
      input === '/api/calendar'
        ? Promise.resolve(Response.json(calendar))
        : input === '/api/storage'
          ? Promise.resolve(Response.json(storage))
          : input === '/api/backup'
            ? Promise.resolve(
                Response.json(typeof backup === 'function' ? backup() : backup),
              )
            : input === '/api/ingestion'
              ? typeof ingestion === 'function'
                ? ingestion()
                : Promise.resolve(Response.json(ingestion))
              : // The settings page also asks for the model lists; an answer that
                // does not fit would show the update notice (#102).
                String(input).startsWith('/api/settings/ai/models/')
                ? Promise.resolve(Response.json({ models: [], problem: null }))
                : input === '/api/settings/ai' ||
                    String(input).startsWith('/api/settings/')
                  ? typeof aiSettings === 'function'
                    ? aiSettings(input, init)
                    : Promise.resolve(Response.json(aiSettings))
                  : fetchApi(input, init)) satisfies typeof fetch),
  )
  const client = new QueryClient({
    defaultOptions: { queries: { gcTime, retry: false } },
  })
  const router = createMemoryRouter([{ path: '*', element: <App /> }], {
    initialEntries: [path],
  })
  const { container } = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return Object.assign(userEvent.setup(), {
    queryClient: client,
    router,
    container,
  })
}

const tokenAfterSignIn = 'token-after-sign-in'
const noPayments = {
  items: [],
  crossedHints: [],
  deferredTasks: [],
  deferred: [],
  summary: {
    openCount: 0,
    overdueCount: 0,
    totals: [],
    deferredCount: 0,
    deferredTotals: [],
    unreadLetters: 0,
    pageLimitHeldLetters: 0,
    waitingForKey: false,
    taskCount: 0,
    taskOverdueCount: 0,
    taskDeferredCount: 0,
  },
  senders: [],
  tasks: [],
  agenda: [],
}

function respondWithSession(
  initial: SessionResponse,
  respond: typeof fetch = async () => Response.json(status),
) {
  let session = initial
  return vi.fn<typeof fetch>(async (path, options) => {
    if (path === '/api/auth/session') return Response.json(session)
    // The start page lists the payments to make; none in these tests.
    if (path === '/api/payments') return Response.json(noPayments)
    const response = await respond(path, options)
    // Like the server: a sign-in starts a new session with its own CSRF token.
    if (
      (path === '/api/auth/login' || path === '/api/auth/setup') &&
      response.ok
    )
      session = {
        account: (await response.clone().json()) as Account,
        setupRequired: false,
        csrfToken: tokenAfterSignIn,
        timeZone: 'Europe/Berlin',
        sourceUrl: 'https://github.com/FrankMudhenn/postfuchs',
      }
    return response
  })
}

/**
 * Stands in for the server where the CSRF token matters: like the real one, it
 * accepts a write only with the token of the current session, and a write may
 * start a new session. Session reloads can be held back, like on a busy server.
 */
function slowSessionServer(
  initial: SessionResponse,
  sessionAfter: (path: string) => SessionResponse | undefined,
) {
  let session = initial
  let generation = 1
  const headers = (): HeadersInit =>
    session.account
      ? {
          'x-postfuchs-session-generation': `synthetic-generation-${generation}`,
        }
      : {}
  let held:
    | { promise: Promise<void>; resolve: () => void; reject: () => void }
    | undefined
  const writes: { path: string; token: string | null }[] = []
  const fetchApi = vi.fn<typeof fetch>(async (input, options) => {
    const path = String(input)
    if (path === '/api/auth/session') {
      if (held) await held.promise
      return Response.json(session, { headers: headers() })
    }
    if ((options?.method ?? 'GET') === 'GET')
      return Response.json(
        path === '/api/accounts'
          ? savedAccounts([owner, second])
          : path === '/api/payments'
            ? noPayments
            : status,
      )
    const token = new Headers(options?.headers).get('x-csrf-token')
    writes.push({ path, token })
    if (token !== session.csrfToken)
      return Response.json(
        { message: 'Synthetische CSRF-Ablehnung.', code: 'csrf-invalid' },
        { status: 403 },
      )
    const next = sessionAfter(path)
    if (next) {
      session = next
      generation++
    }
    return path === '/api/auth/login' || path === '/api/auth/setup'
      ? Response.json(owner, { headers: headers() })
      : new Response(null, {
          status: 204,
          headers: path === '/api/account/password' ? headers() : {},
        })
  })
  return {
    fetchApi,
    writes,
    sessionReloads: () =>
      fetchApi.mock.calls.filter(([path]) => path === '/api/auth/session')
        .length,
    /** From now on, session reloads wait until released or failed. */
    holdSessionReloads() {
      let resolve = () => {}
      let reject = () => {}
      const promise = new Promise<void>((done, fail) => {
        resolve = done
        reject = () => fail(new TypeError('Network error'))
      })
      held = { promise, resolve, reject }
    },
    releaseSessionReloads() {
      held?.resolve()
      held = undefined
    },
    failSessionReloads() {
      held?.reject()
      held = undefined
    },
    /** Another tab signs in as someone else; this page's token becomes invalid. */
    switchSession(next: SessionResponse) {
      session = next
      generation++
    },
  }
}

// A page whose account ends reloads itself (#209); jsdom cannot navigate.
let reloads: MockInstance<() => void>
let browserLanguages: MockInstance<() => readonly string[]>
beforeEach(() => {
  reloads = vi.spyOn(browserPage, 'reload').mockImplementation(() => {})
  browserLanguages = vi
    .spyOn(navigator, 'languages', 'get')
    .mockReturnValue(['de-DE'])
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  reloads.mockRestore()
  browserLanguages.mockRestore()
})

async function submitLogin(user: ReturnType<typeof userEvent.setup>) {
  await user.type(
    await screen.findByLabelText('Benutzername'),
    credentials.username,
  )
  await user.type(
    screen.getByLabelText('Passwort', { exact: true }),
    credentials.password,
  )
  await user.click(screen.getByRole('button', { name: 'Anmelden' }))
}

it.each([
  ['/status', '/einstellungen/status', 'Systemstatus'],
  ['/scanner', '/einstellungen/scanner', 'Scanner'],
  ['/speicher', '/einstellungen/speicher', 'Speicher und Sicherung'],
  ['/konten', '/einstellungen/konten', 'Konten'],
])('redirects %s to %s and shows %s', async (oldPath, newPath, heading) => {
  const fetchApi = respondWithSession(loggedIn, async (path) => {
    if (path === '/api/accounts') return Response.json(savedAccounts([owner]))
    if (path === '/api/scanner')
      return Response.json({
        running: false,
        port: null,
        folders: ['post', 'privat'],
        hostKeys: [],
        legacyAlgorithms: false,
        legacyAvailable: false,
        accounts: [],
        lastHandshake: null,
      })
    return Response.json(status)
  })
  const { router } = renderApp(oldPath, fetchApi)

  expect(
    await screen.findByRole('heading', { name: heading }),
  ).toBeInTheDocument()
  expect(router.state.location.pathname).toBe(newPath)
  expect(router.state.historyAction).toBe('REPLACE')
})

it('preserves the query and fragment when redirecting the old accounts page', async () => {
  const { router } = renderApp(
    '/konten?filter=aktiv#liste',
    respondWithSession(loggedIn, async () =>
      Response.json(savedAccounts([owner])),
    ),
  )

  expect(
    await screen.findByRole('heading', { name: 'Konten', level: 1 }),
  ).toBeInTheDocument()
  expect(router.state.location).toMatchObject({
    pathname: '/einstellungen/konten',
    search: '?filter=aktiv',
    hash: '#liste',
  })
})

it('redirects the old shelf page to the filing and keeps the undo notice', async () => {
  const { router } = renderApp(
    '/zu-erledigen',
    respondWithSession(loggedIn, async (path) => {
      if (path === '/api/folders')
        return Response.json({
          setUp: true,
          folders: [],
          unfiled: { letterCount: 0, years: [] },
          all: { letterCount: 0, years: [] },
        })
      if (path === '/api/documents?ordner=ohne&seite=1&groesse=50')
        return Response.json({
          items: [],
          total: 0,
          page: 1,
          pageSize: 50,
          pageCount: 1,
          refresh: null,
        })
      if (path === '/api/documents/filters')
        return Response.json({ senders: [], tags: [], years: [], cases: [] })
      return Response.json(status)
    }),
  )
  await screen.findByRole('heading', { name: 'Zu erledigen', level: 1 })
  await act(() =>
    router.navigate('/ablage/regal', {
      state: {
        dissolved: {
          id: 8,
          name: 'Musterordner',
          color: 'grau',
          aiFiling: false,
          position: 1,
          letterCount: 0,
          years: [],
        },
      },
    }),
  )
  expect(
    await screen.findByText('Ordner „Musterordner“ aufgelöst.'),
  ).toBeVisible()
  expect(screen.getByRole('button', { name: 'Rückgängig' })).toBeVisible()
  expect(router.state.location.pathname).toBe('/ablage')
  expect(router.state.location.search).toBe('?ordner=ohne')
  expect(router.state.historyAction).toBe('REPLACE')
})

it('preserves the query and fragment when redirecting the old shelf page', async () => {
  const { router } = renderApp(
    '/ablage/regal?ordner=5#liste',
    respondWithSession(loggedIn, async (path) => {
      if (path === '/api/folders')
        return Response.json({
          setUp: true,
          folders: [
            {
              id: 5,
              name: 'Faltmappe',
              color: 'grau',
              aiFiling: false,
              position: 1,
              letterCount: 0,
              years: [],
            },
          ],
          unfiled: { letterCount: 0, years: [] },
          all: { letterCount: 0, years: [] },
        })
      if (path === '/api/documents?ordner=5&seite=1&groesse=50')
        return Response.json({
          items: [],
          total: 0,
          page: 1,
          pageSize: 50,
          pageCount: 1,
          refresh: null,
        })
      if (path === '/api/documents/filters')
        return Response.json({ senders: [], tags: [], years: [], cases: [] })
      return Response.json(status)
    }),
  )

  expect(
    await screen.findByRole('heading', { name: 'Faltmappe', level: 2 }),
  ).toBeVisible()
  expect(router.state.location).toMatchObject({
    pathname: '/ablage',
    search: '?ordner=5',
    hash: '#liste',
  })
  expect(router.state.historyAction).toBe('REPLACE')
})

it('lists all eight settings links in order and opens filing rules and about', async () => {
  const user = renderApp(
    '/einstellungen',
    respondWithSession(loggedIn, async (path) => {
      if (path === '/api/filing-rules') return Response.json([])
      if (path === '/api/folders')
        return Response.json({
          setUp: true,
          folders: [],
          unfiled: { letterCount: 0, years: [] },
          all: { letterCount: 0, years: [] },
        })
      return Response.json(status)
    }),
  )

  expect(
    await screen.findByRole('heading', { name: 'Einstellungen', level: 1 }),
  ).toBeInTheDocument()
  const list = within(screen.getByRole('main')).getByRole('list')
  const links = within(list).getAllByRole('link')
  expect(links.map((link) => link.getAttribute('href'))).toEqual([
    '/einstellungen/ki',
    '/einstellungen/scanner',
    '/einstellungen/speicher',
    '/einstellungen/ablage-regeln',
    '/einstellungen/kalender',
    '/einstellungen/konten',
    '/einstellungen/status',
    '/einstellungen/ueber',
  ])

  await user.click(within(list).getByRole('link', { name: /^Ablage-Regeln/u }))
  expect(
    await screen.findByRole('heading', { name: 'Ablage-Regeln', level: 1 }),
  ).toBeInTheDocument()
  await user.click(
    screen.getByRole('link', { name: 'Zurück zu Einstellungen' }),
  )

  const about = within(screen.getByRole('main')).getByRole('link', {
    name: /^Über PostFuchs/u,
  })
  expect(
    within(about).getByText('Version, Lizenz und Quelltext.'),
  ).toBeVisible()
  await user.click(about)
  expect(
    await screen.findByRole('heading', { name: 'Über PostFuchs', level: 1 }),
  ).toBeInTheDocument()
  expect(
    screen.getByRole('link', { name: 'Zurück zu Einstellungen' }),
  ).toHaveAttribute('href', '/einstellungen')
})

it('links back to the settings overview from the AI settings page', async () => {
  const user = renderApp('/einstellungen/ki', respondWithSession(loggedIn))

  const back = await screen.findByRole('link', {
    name: 'Zurück zu Einstellungen',
  })
  expect(back).toHaveAttribute('href', '/einstellungen')
  await user.click(back)
  expect(
    await screen.findByRole('heading', { name: 'Einstellungen', level: 1 }),
  ).toBeInTheDocument()
})

it('loads and displays the server status for a logged-in account', async () => {
  const response = Promise.withResolvers<Response>()
  const fetchApi = respondWithSession(loggedIn, () => response.promise)
  renderApp('/status', fetchApi)

  expect(
    await screen.findByText('Serverstatus wird geladen …'),
  ).toBeInTheDocument()
  response.resolve(Response.json(status))
  expect(await screen.findByText('Server erreichbar')).toBeInTheDocument()
  const card = within(screen.getByRole('region', { name: 'Überblick' }))
  for (const text of [
    'Version',
    '0.1.0',
    'Datenbank',
    'OK',
    'Volltextsuche',
    'Verfügbar',
    'Analyse eingerichtet',
    'Nein',
    'Eingang',
    'Arbeitet',
  ]) {
    expect(card.getByText(text)).toBeInTheDocument()
  }
  expect(await card.findByText('Letzter Brief eingegangen')).toBeInTheDocument()
  expect(card.getByText('Noch keiner')).toBeInTheDocument()
  expect(fetchApi).toHaveBeenCalledWith(
    '/api/status',
    expect.objectContaining({ cache: 'no-store' }),
  )
})

it('shows what keeps letters from coming in, with file name, time, cause and remedy', async () => {
  const hostileName = '<img src=x onerror=alert(1)>.pdf'
  renderApp('/status', respondWithSession(loggedIn), 0, readySettings, {
    working: false,
    lastIngestedAt: '2026-11-21T17:05:12Z',
    problems: [
      {
        kind: 'unreadable',
        folder: 'scan',
        fileName: hostileName,
        since: '2026-11-22T08:15:00.000Z',
        count: null,
      },
      {
        kind: 'handover-unusable',
        folder: 'privat',
        fileName: null,
        since: '2026-11-22T08:15:00.000Z',
        count: null,
      },
      {
        kind: 'ocr-failed',
        folder: null,
        fileName: null,
        since: null,
        count: 2,
      },
    ],
    moreProblems: 3,
    rescannedInTrash: 0,
    legacyFolder: false,
  })
  const region = await screen.findByRole('region', {
    name: 'Probleme im Eingang',
  })
  const banner = within(region)
  expect(banner.getByText('Datei nicht lesbar')).toBeInTheDocument()
  // The name from the scan folder is text, never markup.
  expect(
    banner.getByText(`„${hostileName}“ im Scan-Ordner`),
  ).toBeInTheDocument()
  expect(region.querySelector('img')).toBeNull()
  expect(
    banner.getByText(
      'PostFuchs darf diese Datei nicht lesen, zum Beispiel weil der Scanner sie mit falschen Rechten abgelegt hat.',
    ),
  ).toBeInTheDocument()
  expect(
    banner.getByText(
      'Gib dem Benutzerkonto von PostFuchs Leserechte für die Datei und für den Ordner auch das Recht, ihn zu öffnen (Ausführen-Recht). Danach übernimmt PostFuchs sie innerhalb von etwa einer Minute.',
    ),
  ).toBeInTheDocument()
  expect(
    banner.getAllByText(/^Seit \d{2}\.11\.2026, \d{2}:\d{2}$/u),
  ).toHaveLength(2)
  expect(
    banner.getByText('Ordner „privat“: Übergabe gestört'),
  ).toBeInTheDocument()
  expect(
    banner.getByText(
      'Bei 2 Briefen ist die Texterkennung endgültig fehlgeschlagen. Die Briefe liegen trotzdem in der Ablage.',
    ),
  ).toBeInTheDocument()
  expect(
    banner.getByRole('link', { name: 'Briefe mit Fehler zeigen' }),
  ).toHaveAttribute('href', '/ablage?status=fehler')
  expect(
    banner.getByText('Dazu kommen 3 weitere Einträge mit Problemen.'),
  ).toBeInTheDocument()
  const card = within(screen.getByRole('region', { name: 'Überblick' }))
  expect(
    await card.findByText(/^\d{2}\.11\.2026, \d{2}:\d{2}$/u),
  ).toBeInTheDocument()
})

it('shows a letter whose text recognition is tried again as waiting, not as failed (#42)', async () => {
  renderApp('/', respondWithSession(loggedIn), 0, readySettings, {
    ...healthyIngestion,
    problems: [
      {
        kind: 'ocr-retrying',
        folder: null,
        fileName: null,
        since: null,
        count: 1,
      },
    ],
  })
  const region = await screen.findByRole('region', {
    name: 'Probleme im Eingang',
  })
  const banner = within(region)
  expect(
    banner.getByText('Texterkennung wird erneut versucht'),
  ).toBeInTheDocument()
  expect(
    banner.getByText(
      'Bei einem Brief ist die Texterkennung an einem vorübergehenden Problem gescheitert, zum Beispiel weil die Platte voll oder der Arbeitsspeicher knapp war. Meist liegt das nicht am Brief.',
    ),
  ).toBeInTheDocument()
  expect(
    banner.getByText(
      'Du musst nichts tun: PostFuchs versucht es nach einer Minute von selbst erneut, höchstens drei Versuche insgesamt. Bleibt der Hinweis länger, prüfe, ob die Platte voll ist. Klappt es auch beim letzten Versuch nicht, steht der Brief unter „Texterkennung fehlgeschlagen“.',
    ),
  ).toBeInTheDocument()
  expect(banner.queryByText('Texterkennung fehlgeschlagen')).toBeNull()
  expect(banner.queryByText(/endgültig/u)).toBeNull()
})

it('shows a disturbed ingestion in the status card from the more recent ingestion status', async () => {
  renderApp('/status', respondWithSession(loggedIn), 0, readySettings, {
    ...healthyIngestion,
    working: false,
  })
  const card = within(await screen.findByRole('region', { name: 'Überblick' }))
  expect(await card.findByText('Gestört')).toBeInTheDocument()
  expect(card.queryByText('Arbeitet')).toBeNull()
})

it('explains when one letter needs more archive space', async () => {
  renderApp('/', respondWithSession(loggedIn), 0, readySettings, {
    ...healthyIngestion,
    problems: [
      {
        kind: 'archive-no-room',
        folder: 'scan',
        fileName: 'Erfundener grosser Brief.pdf',
        since: null,
        count: null,
      },
    ],
  })
  expect(await screen.findByText('Brief wartet auf freien Platz')).toBeVisible()
  expect(
    screen.getByText(
      'Für diesen Brief ist auf dem Server gerade nicht genug Platz frei. Er wartet, bis mehr Platz frei ist.',
    ),
  ).toBeVisible()
  expect(
    screen.getByText(
      'Unter „Speicher und Sicherung“ siehst du, wie viel Platz frei ist.',
    ),
  ).toBeVisible()
})

it('shows the unlisted proxy warning in the system status (#132)', async () => {
  renderApp(
    '/status',
    respondWithSession(loggedIn, async () =>
      Response.json({ ...status, untrustedForwarding: 3 }),
    ),
  )
  const card = within(await screen.findByRole('region', { name: 'Überblick' }))
  const label = await card.findByText('Vorschalt-Dienst')
  expect(label.nextElementSibling).toHaveTextContent(/^Angaben ignoriert$/u)
  expect(
    card.getByText(
      /^In den letzten 24 Stunden kamen Anfragen mit Angaben eines Vorschalt-Dienstes von einer Adresse, die nicht als vertrauenswürdig eingetragen ist\./u,
    ),
  ).toBeInTheDocument()
})

it('omits the proxy warning when no untrusted forwarding was counted (#132)', async () => {
  renderApp('/status', respondWithSession(loggedIn))
  const card = within(await screen.findByRole('region', { name: 'Überblick' }))
  expect(await card.findByText('Server erreichbar')).toBeInTheDocument()
  expect(card.queryByText('Vorschalt-Dienst')).not.toBeInTheDocument()
})

it('says so when the ingestion status cannot be loaded', async () => {
  renderApp('/', respondWithSession(loggedIn), 0, readySettings, async () =>
    Response.json({ message: 'Interner Serverfehler.' }, { status: 500 }),
  )
  const region = await screen.findByRole('region', {
    name: 'Probleme im Eingang',
  })
  expect(region).toHaveTextContent(
    'Der Zustand des Eingangs konnte nicht geladen werden. PostFuchs versucht es gleich erneut.',
  )
})

it('says so when the ingestion status could not be refreshed after an earlier answer', async () => {
  let calls = 0
  const user = renderApp(
    '/status',
    respondWithSession(loggedIn),
    0,
    readySettings,
    async () => {
      calls += 1
      return calls === 1
        ? Response.json(healthyIngestion)
        : Response.json({ message: 'Interner Serverfehler.' }, { status: 500 })
    },
  )
  const card = within(await screen.findByRole('region', { name: 'Überblick' }))
  expect(await card.findByText('Letzter Brief eingegangen')).toBeInTheDocument()
  expect(
    screen.queryByRole('region', { name: 'Probleme im Eingang' }),
  ).toBeNull()
  await user.queryClient.refetchQueries({ queryKey: ['ingestion'] })
  expect(
    await screen.findByRole('region', { name: 'Probleme im Eingang' }),
  ).toHaveTextContent(
    'Der Zustand des Eingangs konnte zuletzt nicht aktualisiert werden; die Angaben hier sind vielleicht veraltet. PostFuchs versucht es gleich erneut.',
  )
})

it('shows no ingestion banner while nothing is wrong', async () => {
  renderApp('/status', respondWithSession(loggedIn))
  const card = within(await screen.findByRole('region', { name: 'Überblick' }))
  expect(await card.findByText('Letzter Brief eingegangen')).toBeInTheDocument()
  expect(
    screen.queryByRole('region', { name: 'Probleme im Eingang' }),
  ).toBeNull()
})

it('shows a German error state when the server status cannot be reached', async () => {
  renderApp(
    '/status',
    respondWithSession(loggedIn, async () => {
      throw new Error('Network error')
    }),
  )
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Der Serverstatus konnte nicht geladen werden.',
  )
  const card = within(screen.getByRole('region', { name: 'Überblick' }))
  expect(card.getByRole('status')).toHaveTextContent('Server nicht erreichbar')
})

it('redirects visitors without a session to the login page', async () => {
  const fetchApi = respondWithSession(loggedOut)
  renderApp('/', fetchApi)
  expect(
    await screen.findByRole('heading', { name: 'Bei PostFuchs anmelden' }),
  ).toBeInTheDocument()
  expect(screen.getByLabelText('Benutzername')).toHaveAttribute(
    'autocomplete',
    'username',
  )
  expect(screen.getByLabelText('Passwort')).toHaveAttribute(
    'autocomplete',
    'current-password',
  )
  expect(fetchApi.mock.calls.some(([path]) => path === '/api/status')).toBe(
    false,
  )
})

it.each([
  { setupRequired: false, heading: 'Bei PostFuchs anmelden' },
  { setupRequired: true, heading: 'Erstes Konto anlegen' },
])(
  'shows the license notice and configured source link on "$heading" without loading status',
  async ({ setupRequired, heading }) => {
    const fetchApi = respondWithSession({
      ...loggedOut,
      setupRequired,
      sourceUrl: 'https://example.org/mein-fork',
    })
    renderApp('/', fetchApi)

    expect(await screen.findByRole('heading', { name: heading })).toBeVisible()
    // The mascot greets above the form, as decoration (#287).
    expect(document.querySelector('main img[src*="mascot"]')).toHaveAttribute(
      'alt',
      '',
    )
    expect(
      screen.getByText(
        'Copyright (C) 2026 FrankMudhenn. Freie Software unter der AGPL, ohne jede Gewährleistung.',
      ),
    ).toBeVisible()
    const license = screen.getByRole('link', {
      name: 'Lizenztext (öffnet in einem neuen Tab)',
    })
    expect(license).toHaveAttribute(
      'href',
      'https://www.gnu.org/licenses/agpl-3.0.html',
    )
    expect(license).toHaveAttribute('target', '_blank')
    expect(license).toHaveAttribute('rel', 'noopener noreferrer')
    const source = screen.getByRole('link', {
      name: 'Quelltext (öffnet in einem neuen Tab)',
    })
    expect(source).toHaveAttribute('href', 'https://example.org/mein-fork')
    expect(source).toHaveAttribute('target', '_blank')
    expect(source).toHaveAttribute('rel', 'noopener noreferrer')
    expect(fetchApi.mock.calls.some(([path]) => path === '/api/status')).toBe(
      false,
    )
  },
)

it.each([
  ['http://192.0.2.10:3000', true],
  ['http://127.example.org', true],
  ['https://postfuchs.example.org', false],
  ['http://localhost:3000', false],
  ['http://postfuchs.localhost', false],
  ['http://127.1.2.3:3000', false],
  ['http://[::1]:3000', false],
  ['http://[::ffff:7f00:1]:3000', false],
  ['http://[::ffff:127.1.2.3]:3000', false],
  ['http://[::ffff:192.0.2.10]:3000', true],
])(
  'shows the HTTP warning only for a network connection (%s)',
  (url, shows) => {
    render(<UnencryptedConnectionNotice location={new URL(url)} />)
    const warning = screen.queryByRole('alert')
    if (shows)
      expect(warning).toHaveTextContent('Deine Verbindung ist unverschlüsselt.')
    else expect(warning).not.toBeInTheDocument()
  },
)

it('explains which setup code to use', async () => {
  renderApp(
    '/anmelden',
    respondWithSession({ ...loggedOut, setupRequired: true }),
  )

  expect(
    await screen.findByText(
      'Den Einrichtungscode findest du im Protokoll des Servers. Bei jedem Start ohne Konto gibt er einen neuen aus; es gilt nur der zuletzt ausgegebene. Hast du ihn beim Start selbst gesetzt, gilt deiner.',
    ),
  ).toBeInTheDocument()
})

it('redirects first-time visitors to setup and signs them in after creation', async () => {
  const fetchApi = respondWithSession(
    { ...loggedOut, setupRequired: true },
    async (path) =>
      path === '/api/auth/setup' ? Response.json(owner) : Response.json(status),
  )
  const user = renderApp('/anmelden', fetchApi)
  expect(
    await screen.findByRole('heading', { name: 'Erstes Konto anlegen' }),
  ).toBeInTheDocument()
  expect(screen.getByLabelText('Passwort', { exact: true })).toHaveAttribute(
    'autocomplete',
    'new-password',
  )
  await user.type(screen.getByLabelText('Benutzername'), credentials.username)
  await user.type(
    screen.getByLabelText('Passwort', { exact: true }),
    credentials.password,
  )
  await user.type(
    screen.getByLabelText('Passwort wiederholen'),
    credentials.password,
  )
  await user.click(screen.getByRole('button', { name: 'Konto anlegen' }))
  expect(screen.getByRole('alert')).toHaveTextContent(/Einrichtungscode/u)
  expect(fetchApi.mock.calls.some(([path]) => path === '/api/auth/setup')).toBe(
    false,
  )
  await user.type(
    screen.getByLabelText('Einrichtungscode'),
    'synthetic-first-account-setup-code',
  )
  await user.click(screen.getByRole('button', { name: 'Konto anlegen' }))
  expect(
    await screen.findByRole('heading', { name: 'Zu erledigen' }),
  ).toBeInTheDocument()
  expect(
    fetchApi.mock.calls.find(([path]) => path === '/api/auth/setup')?.[1]?.body,
  ).toBe(
    '{"username":"Zora.Test","password":"synthetic-password","setupCode":"synthetic-first-account-setup-code"}',
  )
})

it('sends the CSRF token, logs in and shows the to-do list as start page', async () => {
  const fetchApi = respondWithSession(loggedOut, async (path) =>
    path === '/api/auth/login' ? Response.json(owner) : Response.json(status),
  )
  const user = renderApp('/anmelden', fetchApi)
  await submitLogin(user)
  expect(
    await screen.findByRole('heading', { name: 'Zu erledigen' }),
  ).toBeInTheDocument()
  const options = fetchApi.mock.calls.find(
    ([path]) => path === '/api/auth/login',
  )?.[1]
  expect(options?.method).toBe('POST')
  expect(options?.body).toBe(
    '{"username":"Zora.Test","password":"synthetic-password"}',
  )
  expect(new Headers(options?.headers).get('x-csrf-token')).toBe('test-token')
  // The token of the signed-out page is useless now; the new one is fetched.
  await waitFor(() =>
    expect(
      user.queryClient.getQueryData<SessionResponse>(['session'])?.csrfToken,
    ).toBe(tokenAfterSignIn),
  )
})

it('sends the user back to the protected page after login', async () => {
  const user = renderApp(
    '/konten?filter=aktiv#liste',
    respondWithSession(loggedOut, async (path) =>
      path === '/api/auth/login'
        ? Response.json(owner)
        : Response.json(savedAccounts([owner])),
    ),
  )
  await submitLogin(user)
  expect(
    await screen.findByRole('heading', { name: 'Konten' }),
  ).toBeInTheDocument()
  expect(await screen.findByText('du')).toBeInTheDocument()
})

it('shows the login error and invalidates the session on a 401', async () => {
  const fetchApi = respondWithSession(loggedOut, async () =>
    Response.json(
      { message: 'Synthetische Servermeldung zur Anmeldung.' },
      { status: 401 },
    ),
  )
  const user = renderApp('/', fetchApi)
  await submitLogin(user)
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Synthetische Servermeldung zur Anmeldung.',
  )
  expect(
    fetchApi.mock.calls.filter(([path]) => path === '/api/auth/session'),
  ).toHaveLength(2)
})

it('fetches a fresh CSRF token and retries once after a 403', async () => {
  let sessions = 0
  const postedTokens: (string | null)[] = []
  const fetchApi = vi.fn<typeof fetch>(async (path, options) => {
    if (path === '/api/auth/session') {
      sessions++
      return Response.json({
        ...loggedOut,
        account: postedTokens.length === 2 ? owner : null,
        csrfToken: `token-${sessions}`,
      })
    }
    if (path === '/api/payments') return Response.json(noPayments)
    if (path === '/api/auth/login') {
      postedTokens.push(new Headers(options?.headers).get('x-csrf-token'))
      return postedTokens.length === 1
        ? Response.json(
            { message: 'Abgelehnt.', code: 'csrf-invalid' },
            { status: 403 },
          )
        : Response.json(owner)
    }
    return Response.json(status)
  })
  const user = renderApp('/', fetchApi)
  await submitLogin(user)
  expect(
    await screen.findByRole('heading', { name: 'Zu erledigen' }),
  ).toBeInTheDocument()
  expect(postedTokens).toEqual(['token-1', 'token-2'])
  // One fetch for the retry, then one for the token of the new session.
  await waitFor(() => expect(sessions).toBe(3))
})

it('shows the error of a 403 from a proxy and sends the login only once', async () => {
  // Like the real server, every session reload hands out a new token.
  let reloads = 0
  const fetchApi = vi.fn<typeof fetch>(async (path) =>
    path === '/api/auth/session'
      ? Response.json({ ...loggedOut, csrfToken: `token-${++reloads}` })
      : path === '/api/auth/login'
        ? new Response('<h1>Forbidden</h1>', {
            status: 403,
            headers: { 'Content-Type': 'text/html' },
          })
        : Response.json(status),
  )
  const user = renderApp('/', fetchApi)
  await submitLogin(user)
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Die Anfrage konnte nicht verarbeitet werden.',
  )
  expect(
    fetchApi.mock.calls.filter(([path]) => path === '/api/auth/login'),
  ).toHaveLength(1)
})

it('sends the first action after login with the new token, even while the session is still reloading', async () => {
  const server = slowSessionServer(loggedOut, (path) =>
    path === '/api/auth/login'
      ? {
          account: owner,
          setupRequired: false,
          csrfToken: 'token-zora',
          timeZone: 'Europe/Berlin',
          sourceUrl: 'https://github.com/FrankMudhenn/postfuchs',
        }
      : path === '/api/auth/logout'
        ? { ...loggedOut, csrfToken: 'token-signed-out' }
        : undefined,
  )
  const user = renderApp('/anmelden', server.fetchApi)
  await screen.findByRole('heading', { name: 'Bei PostFuchs anmelden' })
  server.holdSessionReloads()
  await submitLogin(user)
  expect(
    await screen.findByRole('heading', { name: 'Zu erledigen' }),
  ).toBeInTheDocument()
  // The reload with the token of the new session has started, but not arrived.
  expect(server.sessionReloads()).toBe(2)

  await user.click(screen.getByRole('button', { name: 'Abmelden' }))
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Abmelden' })).toBeDisabled(),
  )
  server.releaseSessionReloads()
  expect(
    await screen.findByRole('heading', { name: 'Bei PostFuchs anmelden' }),
  ).toBeInTheDocument()
  expect(server.writes).toEqual([
    { path: '/api/auth/login', token: 'test-token' },
    { path: '/api/auth/logout', token: 'token-zora' },
  ])
})

it('sends the first action after the first account was set up with the new token', async () => {
  const server = slowSessionServer(
    { ...loggedOut, setupRequired: true },
    (path) =>
      path === '/api/auth/setup'
        ? {
            account: owner,
            setupRequired: false,
            csrfToken: 'token-zora',
            timeZone: 'Europe/Berlin',
            sourceUrl: 'https://github.com/FrankMudhenn/postfuchs',
          }
        : path === '/api/auth/logout'
          ? { ...loggedOut, csrfToken: 'token-signed-out' }
          : undefined,
  )
  const user = renderApp('/einrichten', server.fetchApi)
  await user.type(
    await screen.findByLabelText('Benutzername'),
    credentials.username,
  )
  await user.type(
    screen.getByLabelText('Passwort', { exact: true }),
    credentials.password,
  )
  await user.type(
    screen.getByLabelText('Passwort wiederholen'),
    credentials.password,
  )
  server.holdSessionReloads()
  await user.type(
    screen.getByLabelText('Einrichtungscode'),
    'synthetic-first-account-setup-code',
  )
  await user.click(screen.getByRole('button', { name: 'Konto anlegen' }))
  expect(
    await screen.findByRole('heading', { name: 'Zu erledigen' }),
  ).toBeInTheDocument()
  expect(server.sessionReloads()).toBe(2)

  await user.click(screen.getByRole('button', { name: 'Abmelden' }))
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Abmelden' })).toBeDisabled(),
  )
  server.releaseSessionReloads()
  expect(
    await screen.findByRole('heading', { name: 'Bei PostFuchs anmelden' }),
  ).toBeInTheDocument()
  expect(server.writes).toEqual([
    { path: '/api/auth/setup', token: 'test-token' },
    { path: '/api/auth/logout', token: 'token-zora' },
  ])
})

it('does not retry an old logout with the token of a newer sign-in of the same account', async () => {
  let session = loggedIn
  const tokens: (string | null)[] = []
  const fetchApi = vi.fn<typeof fetch>(async (path, options) => {
    if (path === '/api/auth/session') return Response.json(session)
    if (path === '/api/auth/logout') {
      const token = new Headers(options?.headers).get('x-csrf-token')
      tokens.push(token)
      if (session.csrfToken === 'token-new-sign-in') {
        session = loggedOut
        return new Response(null, { status: 204 })
      }
      session = { ...loggedIn, csrfToken: 'token-new-sign-in' }
      return Response.json(
        {
          message: 'Bitte lade die Seite neu.',
          code: 'csrf-invalid',
        },
        { status: 403 },
      )
    }
    return Response.json(savedAccounts([owner]))
  })
  const user = renderApp('/einstellungen/konten', fetchApi)
  await user.click(await screen.findByRole('button', { name: 'Abmelden' }))
  // The page reloads and shows the newer sign-in; it never signs it out.
  await waitFor(() => expect(reloads).toHaveBeenCalledTimes(1))
  expect(tokens).toEqual(['test-token'])
  expect(pageIsCurrent(user.queryClient)).toBe(false)
})

it('sends the next action after a password change with the token of the renewed session', async () => {
  const newPassword = 'synthetic-new-password'
  const server = slowSessionServer(loggedIn, (path) =>
    path === '/api/account/password'
      ? { ...loggedIn, csrfToken: 'token-after-password-change' }
      : path === '/api/auth/logout'
        ? { ...loggedOut, csrfToken: 'token-signed-out' }
        : undefined,
  )
  const user = renderApp('/konten', server.fetchApi)
  await user.type(
    await screen.findByLabelText('Aktuelles Passwort'),
    credentials.password,
  )
  await user.type(screen.getByLabelText('Neues Passwort'), newPassword)
  await user.type(
    within(
      screen.getByRole('button', { name: 'Passwort ändern' }).closest('form')!,
    ).getByLabelText('Passwort wiederholen'),
    newPassword,
  )
  server.holdSessionReloads()
  await user.click(screen.getByRole('button', { name: 'Passwort ändern' }))
  await waitFor(() => expect(server.sessionReloads()).toBe(2))

  await user.click(screen.getByRole('button', { name: 'Abmelden' }))
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Abmelden' })).toBeDisabled(),
  )
  server.releaseSessionReloads()
  expect(
    await screen.findByRole('heading', { name: 'Bei PostFuchs anmelden' }),
  ).toBeInTheDocument()
  expect(server.writes).toEqual([
    { path: '/api/account/password', token: 'test-token' },
    { path: '/api/auth/logout', token: 'token-after-password-change' },
  ])
})

it('stops an action when another account signed in while it waited', async () => {
  const server = slowSessionServer(loggedIn, () => undefined)
  const user = renderApp('/konten', server.fetchApi)
  await user.click(
    await screen.findByRole('button', {
      name: 'Entfernen: Anton.Test (Benutzername anton.test)',
    }),
  )
  server.holdSessionReloads()
  void user.queryClient.invalidateQueries({ queryKey: ['session'] })
  await user.type(
    within(
      screen.getByRole('button', { name: 'Ja, entfernen' }).closest('form')!,
    ).getByLabelText('Dein aktuelles Passwort'),
    'synthetic-current-password',
  )
  await user.click(screen.getByRole('button', { name: 'Ja, entfernen' }))
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: 'Ja, entfernen' }),
    ).toBeDisabled(),
  )
  // Meanwhile another tab signed in as Anton.
  server.switchSession({
    ...loggedIn,
    account: second,
    csrfToken: 'token-anton',
  })
  server.releaseSessionReloads()
  await waitFor(() => expect(user.queryClient.isMutating()).toBe(0))
  expect(server.writes).toEqual([])
})

it('still sends the action when the session reload it waited for fails', async () => {
  const server = slowSessionServer(loggedIn, (path) =>
    path === '/api/auth/logout'
      ? { ...loggedOut, csrfToken: 'token-signed-out' }
      : undefined,
  )
  const user = renderApp('/', server.fetchApi)
  await screen.findByRole('heading', { name: 'Zu erledigen' })
  server.holdSessionReloads()
  void user.queryClient
    .invalidateQueries({ queryKey: ['session'] })
    .catch(() => undefined)
  await user.click(screen.getByRole('button', { name: 'Abmelden' }))
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Abmelden' })).toBeDisabled(),
  )
  server.failSessionReloads()
  expect(
    await screen.findByRole('heading', { name: 'Bei PostFuchs anmelden' }),
  ).toBeInTheDocument()
  expect(server.writes).toEqual([
    { path: '/api/auth/logout', token: 'test-token' },
  ])
})

it('creates and removes an account only after inline confirmation', async () => {
  let accounts = [owner]
  const fetchApi = respondWithSession(loggedIn, async (path, options) => {
    if (path === '/api/accounts' && options?.method === 'POST') {
      // Only the exact form input counts as a valid request.
      if (
        options.body !==
        JSON.stringify({
          username: 'Anton.Test',
          password: 'synthetic-password',
          currentPassword: 'synthetic-current-password',
        })
      )
        return Response.json({ message: 'Falsche Anfrage' }, { status: 400 })
      accounts = [...accounts, second]
      return Response.json(second, { status: 201 })
    }
    if (path === '/api/accounts/2' && options?.method === 'DELETE') {
      accounts = accounts.filter(({ id }) => id !== second.id)
      return new Response(null, { status: 204 })
    }
    if (path === '/api/accounts' && (options?.method ?? 'GET') === 'GET')
      return Response.json(savedAccounts(accounts))
    return Response.json({ message: 'Unerwartet' }, { status: 500 })
  })
  const user = renderApp('/konten', fetchApi)
  expect(await screen.findByText('du')).toBeInTheDocument()
  const addForm = within(
    screen.getByRole('button', { name: 'Konto anlegen' }).closest('form')!,
  )
  await user.type(addForm.getByLabelText('Benutzername'), second.displayName)
  await user.type(
    addForm.getByLabelText('Passwort', { exact: true }),
    credentials.password,
  )
  await user.type(
    addForm.getByLabelText('Passwort wiederholen'),
    credentials.password,
  )
  await user.click(addForm.getByRole('button', { name: 'Konto anlegen' }))
  expect(addForm.getByRole('alert')).toBeVisible()
  expect(
    fetchApi.mock.calls.some(([, options]) => options?.method === 'POST'),
  ).toBe(false)
  await user.type(
    addForm.getByLabelText('Dein aktuelles Passwort'),
    'synthetic-current-password',
  )
  await user.click(addForm.getByRole('button', { name: 'Konto anlegen' }))
  expect(await screen.findByText(second.displayName)).toBeInTheDocument()

  await user.click(
    screen.getByRole('button', {
      name: 'Entfernen: Anton.Test (Benutzername anton.test)',
    }),
  )
  expect(
    screen.getByText('Konto „anton.test“ wirklich entfernen?'),
  ).toBeInTheDocument()
  expect(
    fetchApi.mock.calls.some(([, options]) => options?.method === 'DELETE'),
  ).toBe(false)
  await user.click(screen.getByRole('button', { name: 'Abbrechen' }))
  expect(
    screen.queryByText('Konto „anton.test“ wirklich entfernen?'),
  ).not.toBeInTheDocument()
  await user.click(
    screen.getByRole('button', {
      name: 'Entfernen: Anton.Test (Benutzername anton.test)',
    }),
  )
  await user.click(screen.getByRole('button', { name: 'Ja, entfernen' }))
  expect(screen.getByRole('alert')).toBeVisible()
  expect(
    fetchApi.mock.calls.some(([, options]) => options?.method === 'DELETE'),
  ).toBe(false)
  await user.type(
    within(
      screen.getByRole('button', { name: 'Ja, entfernen' }).closest('form')!,
    ).getByLabelText('Dein aktuelles Passwort'),
    'synthetic-current-password',
  )
  await user.click(screen.getByRole('button', { name: 'Ja, entfernen' }))
  await waitFor(() =>
    expect(screen.queryByText(second.displayName)).not.toBeInTheDocument(),
  )
  expect(fetchApi).toHaveBeenCalledWith(
    '/api/accounts/2',
    expect.objectContaining({
      method: 'DELETE',
      body: '{"currentPassword":"synthetic-current-password"}',
    }),
  )
})

it('shows password length and mismatch messages before sending a change', async () => {
  const fetchApi = respondWithSession(loggedIn, async () =>
    Response.json(savedAccounts([owner])),
  )
  const user = renderApp('/konten', fetchApi)
  await user.type(
    await screen.findByLabelText('Aktuelles Passwort'),
    credentials.password,
  )
  const newPassword = screen.getByLabelText('Neues Passwort')
  await user.type(newPassword, 'kurz')
  await user.click(screen.getByRole('button', { name: 'Passwort ändern' }))
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Das Passwort muss mindestens 10 Zeichen lang sein.',
  )
  await user.clear(newPassword)
  await user.type(newPassword, 'synthetic-new-password')
  await user.type(
    within(
      screen.getByRole('button', { name: 'Passwort ändern' }).closest('form')!,
    ).getByLabelText('Passwort wiederholen'),
    'synthetic-mismatched-password',
  )
  await user.click(screen.getByRole('button', { name: 'Passwort ändern' }))
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Die Passwörter stimmen nicht überein.',
  )
  expect(
    fetchApi.mock.calls.some(([, options]) => options?.method === 'PUT'),
  ).toBe(false)
})

it('returns to login when a protected request discovers the session has ended', async () => {
  const fetchApi = vi
    .fn<typeof fetch>()
    .mockImplementationOnce(async () => Response.json(loggedIn))
    .mockImplementationOnce(async () =>
      Response.json({ message: 'Bitte melde dich an.' }, { status: 401 }),
    )
    .mockImplementationOnce(async () => Response.json(loggedOut))
  renderApp('/konten', fetchApi)
  expect(
    await screen.findByRole('heading', { name: 'Bei PostFuchs anmelden' }),
  ).toBeInTheDocument()
})

it('blocks a late account read during logout and clears both caches', async () => {
  let session = loggedIn
  const fetchApi = vi.fn<typeof fetch>(async (path, options) => {
    if (path === '/api/auth/session') return Response.json(session)
    if (path === '/api/auth/logout' && options?.method === 'POST') {
      session = loggedOut
      return new Response(null, { status: 204 })
    }
    if (path === '/api/accounts' && (options?.method ?? 'GET') === 'GET')
      return Response.json(savedAccounts([owner]))
    return Response.json({ message: 'Unerwartet' }, { status: 500 })
  })
  const user = renderApp('/konten', fetchApi, Infinity)
  expect(await screen.findByText('du')).toBeInTheDocument()
  expect(user.queryClient.getQueryData(['accounts'])).toBeDefined()

  // A query observer can still be on the protected page while the old cache
  // is being removed. Trigger the read at that boundary, without timing it.
  const attempts: Promise<unknown>[] = []
  const unsubscribe = user.queryClient.getQueryCache().subscribe((event) => {
    if (event.type === 'removed' && event.query.queryKey[0] === 'accounts')
      attempts.push(event.query.fetch().catch(() => undefined))
  })

  await user.click(screen.getByRole('button', { name: 'Abmelden' }))
  expect(
    await screen.findByRole('heading', { name: 'Bei PostFuchs anmelden' }),
  ).toBeInTheDocument()
  unsubscribe()
  expect(attempts).toHaveLength(1)
  await Promise.all(attempts)
  expect(
    fetchApi.mock.calls.filter(([path]) => path === '/api/accounts'),
  ).toHaveLength(1)
  // Observers may recreate queries until the reload, but none holds data.
  expect(
    user.queryClient
      .getQueryCache()
      .getAll()
      .filter(({ state }) => state.data !== undefined)
      .map(({ queryKey }) => queryKey),
  ).toEqual([['session']])
  expect(user.queryClient.getMutationCache().getAll()).toEqual([])
  expect(fetchApi).toHaveBeenCalledWith(
    '/api/auth/logout',
    expect.objectContaining({ method: 'POST' }),
  )
  expect(reloads).toHaveBeenCalledTimes(1)
})

it('discards form input of the previous account when another account signs in elsewhere', async () => {
  let session = loggedIn
  const fetchApi = vi.fn<typeof fetch>(async (path) =>
    path === '/api/auth/session'
      ? Response.json(session)
      : Response.json(savedAccounts([owner, second])),
  )
  const user = renderApp('/konten', fetchApi)
  await user.type(
    await screen.findByLabelText('Aktuelles Passwort'),
    'synthetic-typed-by-zora',
  )
  session = { ...loggedIn, account: second }
  await user.queryClient.refetchQueries({ queryKey: ['session'] })
  // The page ends and reloads as Anton's (#209).
  await waitFor(() => expect(reloads).toHaveBeenCalledTimes(1))
  expect(screen.queryByLabelText('Aktuelles Passwort')).not.toBeInTheDocument()
})

it('drops cached data when the session ends on the server', async () => {
  let session = loggedIn
  const fetchApi = vi.fn<typeof fetch>(async (path) =>
    path === '/api/auth/session'
      ? Response.json(session)
      : Response.json(savedAccounts([owner])),
  )
  const user = renderApp('/konten', fetchApi, Infinity)
  expect(await screen.findByText('du')).toBeInTheDocument()
  expect(user.queryClient.getQueryData(['accounts'])).toBeDefined()

  // E.g. a password reset or a logout in another tab.
  session = loggedOut
  await user.queryClient.refetchQueries({ queryKey: ['session'] })
  expect(
    await screen.findByRole('heading', { name: 'Bei PostFuchs anmelden' }),
  ).toBeInTheDocument()
  expect(user.queryClient.getQueryData(['accounts'])).toBeUndefined()
})

it('illustrates an initial session error and clears it after retrying', async () => {
  let reachable = false
  const respond = respondWithSession(loggedIn)
  const user = renderApp('/', async (path, options) => {
    if (path === '/api/auth/session' && !reachable)
      throw new TypeError('Network error')
    return respond(path, options)
  })

  expect(
    await screen.findByText('Die Sitzung konnte nicht geladen werden.'),
  ).toBeVisible()
  expect(
    user.container.querySelector('img[src*="no-results"]'),
  ).toHaveAttribute('alt', '')

  reachable = true
  await user.click(screen.getByRole('button', { name: 'Erneut versuchen' }))
  expect(
    await screen.findByRole('heading', { name: 'Zu erledigen', level: 1 }),
  ).toBeVisible()
  expect(user.container.querySelector('img[src*="no-results"]')).toBeNull()
})

it('keeps the page when only a background session refetch fails', async () => {
  let reachable = true
  const fetchApi = vi.fn<typeof fetch>(async (path) => {
    if (!reachable) throw new TypeError('Network error')
    return path === '/api/auth/session'
      ? Response.json(loggedIn)
      : Response.json(savedAccounts([owner]))
  })
  const user = renderApp('/konten', fetchApi)
  expect(await screen.findByText('du')).toBeInTheDocument()
  reachable = false
  await user.queryClient
    .refetchQueries({ queryKey: ['session'] })
    .catch(() => undefined)
  await waitFor(() =>
    expect(user.queryClient.getQueryState(['session'])?.status).toBe('error'),
  )
  expect(screen.getByRole('heading', { name: 'Konten' })).toBeInTheDocument()
  expect(
    screen.queryByText('Die Sitzung konnte nicht geladen werden.'),
  ).not.toBeInTheDocument()
})

it('asks for the session again every 6 hours while the page stays visible, and keeps the page if that fails (#227)', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  let reachable = true
  const sessionQueries = () =>
    fetchApi.mock.calls.filter(([path]) => path === '/api/auth/session').length
  const fetchApi = vi.fn<typeof fetch>(async (path) => {
    if (path === '/api/auth/session' && !reachable)
      throw new TypeError('Network error')
    return path === '/api/auth/session'
      ? Response.json(loggedIn)
      : Response.json(savedAccounts([owner]))
  })
  renderApp('/konten', fetchApi)
  expect(await screen.findByText('du')).toBeInTheDocument()
  const before = sessionQueries()

  vi.advanceTimersByTime(6 * 60 * 60 * 1000 - 1000)
  expect(sessionQueries()).toBe(before)
  vi.advanceTimersByTime(1000)
  await waitFor(() => expect(sessionQueries()).toBe(before + 1))

  reachable = false
  vi.advanceTimersByTime(6 * 60 * 60 * 1000)
  await waitFor(() => expect(sessionQueries()).toBe(before + 2))
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(screen.getByRole('heading', { name: 'Konten' })).toBeInTheDocument()
  expect(screen.getByText('du')).toBeInTheDocument()
  expect(
    screen.queryByText('Die Sitzung konnte nicht geladen werden.'),
  ).not.toBeInTheDocument()
})

it('signs out locally on a 401 even if the session cannot be reloaded', async () => {
  let reachable = true
  const fetchApi = vi.fn<typeof fetch>(async (path) => {
    if (path === '/api/auth/session') {
      if (!reachable) throw new TypeError('Network error')
      return Response.json(loggedIn)
    }
    reachable = false
    return Response.json({ message: 'Bitte melde dich an.' }, { status: 401 })
  })
  renderApp('/konten', fetchApi)
  expect(
    await screen.findByRole('heading', { name: 'Bei PostFuchs anmelden' }),
  ).toBeInTheDocument()
})

it('does not repeat a rejected action when another account signed in meanwhile', async () => {
  let session: SessionResponse = loggedIn
  const fetchApi = vi.fn<typeof fetch>(async (path, options) => {
    if (path === '/api/auth/session') return Response.json(session)
    if (options?.method === 'DELETE') {
      // Another tab signed in as a different account; the old token is invalid.
      session = { ...loggedIn, account: second, csrfToken: 'token-anton' }
      return Response.json(
        { message: 'Synthetische CSRF-Ablehnung.', code: 'csrf-invalid' },
        { status: 403 },
      )
    }
    return Response.json(savedAccounts([owner, second]))
  })
  const user = renderApp('/konten', fetchApi)
  await user.click(
    await screen.findByRole('button', {
      name: 'Entfernen: Anton.Test (Benutzername anton.test)',
    }),
  )
  await user.type(
    within(
      screen.getByRole('button', { name: 'Ja, entfernen' }).closest('form')!,
    ).getByLabelText('Dein aktuelles Passwort'),
    'synthetic-current-password',
  )
  await user.click(screen.getByRole('button', { name: 'Ja, entfernen' }))
  await waitFor(() =>
    expect(
      fetchApi.mock.calls.filter(([path]) => path === '/api/auth/session'),
    ).toHaveLength(2),
  )
  expect(
    fetchApi.mock.calls.filter(([, options]) => options?.method === 'DELETE'),
  ).toHaveLength(1)
})

it('drops the previous account list after a direct switch to another account', async () => {
  let session = loggedIn
  const fetchApi = vi.fn<typeof fetch>(async (path) => {
    if (path === '/api/auth/session') return Response.json(session)
    // Zora's account was removed meanwhile; Anton sees only himself.
    return Response.json(
      savedAccounts(session.account === owner ? [owner, second] : [second]),
    )
  })
  const user = renderApp('/konten', fetchApi, Infinity)
  await screen.findByRole('heading', { name: 'Konten', level: 1 })
  expect(
    await within(screen.getByRole('main')).findByText('Zora.Test'),
  ).toBeInTheDocument()

  session = { ...loggedIn, account: second }
  await user.queryClient.refetchQueries({ queryKey: ['session'] })
  // The page ends; the reload shows Anton's fresh list (#209).
  await waitFor(() => expect(reloads).toHaveBeenCalledTimes(1))
  expect(screen.queryByText('Zora.Test')).not.toBeInTheDocument()
  expect(user.queryClient.getQueryData(['accounts'])).toBeUndefined()
})

it('keeps the same account signed in when a late 401 belongs to its previous session', async () => {
  let session = loggedIn
  const accountsResponse = Promise.withResolvers<Response>()
  let sessionResponse: Promise<void> = Promise.resolve()
  let accountRequests = 0
  const fetchApi = vi.fn<typeof fetch>(async (path) => {
    if (path === '/api/auth/session') {
      await sessionResponse
      return Response.json(session)
    }
    if (path === '/api/status') return Response.json(status)
    if (path === '/api/account/language')
      return Response.json({ language: null })
    accountRequests++
    // The second load is still under way with the cookie from before.
    return accountRequests === 1
      ? Response.json(savedAccounts([owner]))
      : accountsResponse.promise
  })
  const user = renderApp('/konten', fetchApi)
  expect(await screen.findByText('du')).toBeInTheDocument()
  void user.queryClient.refetchQueries({ queryKey: ['accounts'] })
  await waitFor(() => expect(accountRequests).toBe(2))

  // Meanwhile Zora changed her password: same account, new session and token.
  session = { ...loggedIn, csrfToken: 'token-after-password-change' }
  await user.queryClient.refetchQueries({ queryKey: ['session'] })
  await user.type(
    screen.getByLabelText('Aktuelles Passwort'),
    'synthetic-typed-by-zora',
  )
  const slowSession = Promise.withResolvers<void>()
  sessionResponse = slowSession.promise
  accountsResponse.resolve(
    Response.json({ message: 'Bitte melde dich an.' }, { status: 401 }),
  )
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(
    user.queryClient.getQueryData<SessionResponse>(['session'])?.account,
  ).toEqual(owner)
  slowSession.resolve()
  await waitFor(() =>
    expect(user.queryClient.getQueryState(['session'])?.fetchStatus).toBe(
      'idle',
    ),
  )
  expect(screen.getByRole('heading', { name: 'Konten' })).toBeInTheDocument()
  expect(screen.getByLabelText('Aktuelles Passwort')).toHaveValue(
    'synthetic-typed-by-zora',
  )
})

const scannerAccount = {
  id: 1,
  username: 'scanner-probe',
  disabled: false,
  createdAt: '2026-11-23T03:00:00.000Z',
  lastAttempt: null,
  lastFile: null,
}

const readyScanner: ScannerSettings = {
  running: true,
  port: 2222,
  folders: ['post', 'privat'],
  hostKeys: [],
  legacyAlgorithms: false,
  legacyAvailable: false,
  accounts: [],
  lastHandshake: null,
}

it('does not retain either scanner password in the mutation cache', async () => {
  const fetchApi = respondWithSession(loggedIn, async (path) =>
    Response.json(
      path === '/api/scanner'
        ? readyScanner
        : { ...readyScanner, accounts: [scannerAccount] },
    ),
  )
  const user = renderApp('/einstellungen/scanner', fetchApi, Infinity)
  await user.type(await screen.findByLabelText('Benutzername'), 'scanner-probe')
  await user.type(
    screen.getByLabelText('Passwort', { exact: true }),
    'Scanner-Testpasswort-1',
  )
  await user.click(
    screen.getByRole('button', { name: 'Scanner-Konto anlegen' }),
  )
  expect(
    await screen.findByText(
      'Gespeichert: Scanner-Konto „scanner-probe“ angelegt.',
    ),
  ).toBeVisible()
  expect(screen.getByLabelText('Passwort', { exact: true })).toHaveValue('')
  await user.click(screen.getByRole('button', { name: 'Passwort ändern' }))
  await user.type(
    screen.getByLabelText('Neues Passwort für scanner-probe'),
    'Scanner-Testpasswort-2',
  )
  await user.click(screen.getByRole('button', { name: 'Passwort speichern' }))
  await waitFor(() =>
    expect(
      screen.queryByRole('button', { name: 'Passwort speichern' }),
    ).not.toBeInTheDocument(),
  )

  const writes = fetchApi.mock.calls
    .filter(
      ([, options]) => options?.method === 'POST' || options?.method === 'PUT',
    )
    .map(([path, options]) => [path, options?.method, options?.body])
  expect(writes).toEqual([
    [
      '/api/scanner/accounts',
      'POST',
      '{"username":"scanner-probe","password":"Scanner-Testpasswort-1"}',
    ],
    [
      '/api/scanner/accounts/1/password',
      'PUT',
      '{"password":"Scanner-Testpasswort-2"}',
    ],
  ])
  const states = user.queryClient
    .getMutationCache()
    .getAll()
    .map(({ state }) => state)
  expect(states).toHaveLength(2)
  expect(JSON.stringify(states)).not.toContain('Scanner-Testpasswort-1')
  expect(JSON.stringify(states)).not.toContain('Scanner-Testpasswort-2')
})

it('clears an NAS password after saving and keeps it out of the mutation cache', async () => {
  const fetchApi = respondWithSession(loggedIn, async () =>
    Response.json({
      ...quietBackup,
      target: 'sftp',
      sftp: {
        host: 'nas.example.org',
        port: 22,
        username: 'sicherung',
        path: '/Sicherung',
        passwordSet: true,
        hostKey: null,
        changedHostKey: null,
      },
    }),
  )
  const user = renderApp('/einstellungen/speicher', fetchApi, Infinity)
  await user.click(
    await screen.findByRole('radio', { name: /Direkt zum NAS per SFTP/u }),
  )
  await user.type(screen.getByLabelText('Adresse des NAS'), 'nas.example.org')
  await user.type(screen.getByLabelText('Benutzername'), 'sicherung')
  await user.type(screen.getByLabelText('Ordner auf dem NAS'), '/Sicherung')
  const field = screen.getByLabelText('Passwort', { exact: true })
  await user.type(field, 'NAS-Testpasswort-1')
  await user.click(
    screen.getByRole('button', { name: 'Sicherungsweg speichern' }),
  )
  await waitFor(() => expect(field).toHaveValue(''))
  const options = fetchApi.mock.calls.find(
    ([path]) => path === '/api/backup/settings',
  )?.[1]
  expect(options?.method).toBe('PUT')
  expect(JSON.parse(String(options?.body))).toMatchObject({
    target: 'sftp',
    sftp: {
      host: 'nas.example.org',
      port: 22,
      username: 'sicherung',
      path: '/Sicherung',
      password: 'NAS-Testpasswort-1',
    },
  })
  const mutations = user.queryClient.getMutationCache().getAll()
  expect(mutations).toHaveLength(1)
  expect(JSON.stringify(mutations[0]?.state)).not.toContain(
    'NAS-Testpasswort-1',
  )
})

it('does not queue a NAS password when the browser is offline', async () => {
  const fetchApi = respondWithSession(loggedIn)
  const user = renderApp('/einstellungen/speicher', fetchApi, Infinity)
  await user.click(
    await screen.findByRole('radio', { name: /Direkt zum NAS per SFTP/u }),
  )
  await user.type(screen.getByLabelText('Adresse des NAS'), 'nas.example.org')
  await user.type(screen.getByLabelText('Benutzername'), 'sicherung')
  await user.type(screen.getByLabelText('Ordner auf dem NAS'), '/Sicherung')
  await user.type(
    screen.getByLabelText('Passwort', { exact: true }),
    'NAS-Offlinepasswort-1',
  )
  onlineManager.setOnline(false)
  try {
    await user.click(
      screen.getByRole('button', { name: 'Sicherungsweg speichern' }),
    )
    const states = user.queryClient
      .getMutationCache()
      .getAll()
      .map(({ state }) => state)
    expect(JSON.stringify(states)).not.toContain('NAS-Offlinepasswort-1')
    expect(
      await screen.findByText(
        'Keine Verbindung. Versuch es noch einmal, wenn du wieder online bist.',
      ),
    ).toBeVisible()
    expect(
      fetchApi.mock.calls.some(([path]) => path === '/api/backup/settings'),
    ).toBe(false)
  } finally {
    onlineManager.setOnline(true)
  }
  await user.queryClient.resumePausedMutations()
  expect(
    fetchApi.mock.calls.some(([path]) => path === '/api/backup/settings'),
  ).toBe(false)
})

describe('SMB backup settings', () => {
  const savedSmb = {
    host: '192.0.2.24',
    share: 'Sicherung',
    path: 'Briefe/Jahr',
    username: 'sicherung',
    passwordSet: true,
    allowUnencrypted: false,
  }
  const smbStatus = {
    ...quietBackup,
    target: 'smb',
    smb: savedSmb,
  } satisfies BackupStatus
  const failedSmbRun = {
    startedAt: '2026-11-23T03:00:00.000Z',
    finishedAt: '2026-11-23T03:00:01.000Z',
    trigger: 'zeitplan',
    status: 'failed',
    errorKind: 'encryption-unavailable',
    stand: null,
    files: 0,
    uploadedFiles: 0,
    uploadedBytes: 0,
    skippedFiles: 0,
    damagedCopies: 0,
    repairedCopies: 0,
  } satisfies NonNullable<BackupStatus['lastRun']>

  it('saves the entered Windows share with encryption required', async () => {
    const fetchApi = respondWithSession(loggedIn, async () =>
      Response.json(smbStatus),
    )
    const user = renderApp('/einstellungen/speicher', fetchApi)
    const choices = within(await screen.findByRole('group', { name: 'Wohin' }))
    const [smb, sftp, folder] = choices.getAllByRole('radio')
    expect(smb).toHaveAccessibleName('Windows-Freigabe des NAS (SMB)')
    expect(sftp).toHaveAccessibleName('Direkt zum NAS per SFTP (verschlüsselt)')
    expect(folder).toHaveAccessibleName(
      'Ordner auf dem Server (eingehängte Freigabe des NAS)',
    )
    expect(folder).toBeDisabled()
    await user.click(choices.getByRole('radio', { name: /^Windows-Freigabe/u }))
    await user.type(screen.getByLabelText('Adresse des NAS'), '192.0.2.24')
    await user.type(screen.getByLabelText('Name der Freigabe'), 'Sicherung')
    await user.type(
      screen.getByLabelText('Unterordner (freiwillig)'),
      'Briefe/Jahr',
    )
    await user.type(screen.getByLabelText('Benutzername'), 'sicherung')
    const password = screen.getByLabelText('Passwort', { exact: true })
    await user.type(password, 'NAS-Testpasswort-2')
    expect(
      screen.queryByRole('checkbox', { name: 'Unverschlüsselt übertragen' }),
    ).not.toBeInTheDocument()
    await user.click(
      screen.getByRole('button', { name: 'Sicherungsweg speichern' }),
    )

    expect(
      await screen.findByText(
        'Gespeichert: Die nächste Sicherung nimmt diesen Weg.',
      ),
    ).toBeVisible()
    expect(password).toHaveValue('')
    const options = fetchApi.mock.calls.find(
      ([path]) => path === '/api/backup/settings',
    )?.[1]
    expect(options?.method).toBe('PUT')
    expect(JSON.parse(String(options?.body))).toEqual({
      target: 'smb',
      sftp: null,
      smb: {
        host: '192.0.2.24',
        share: 'Sicherung',
        path: 'Briefe/Jahr',
        username: 'sicherung',
        password: 'NAS-Testpasswort-2',
        allowUnencrypted: false,
      },
    })
  })

  it('marks new retention edits as unsaved after a successful save', async () => {
    const fetchApi = respondWithSession(loggedIn, async () =>
      Response.json({ ...smbStatus, keepDays: 40 }),
    )
    const user = renderApp(
      '/einstellungen/speicher',
      fetchApi,
      0,
      readySettings,
      healthyIngestion,
      { backup: smbStatus },
    )
    const keep = await screen.findByRole('textbox', { name: 'Tage aufheben' })
    const save = screen.getByRole('button', { name: 'Speichern' })
    expect(keep).toHaveValue('14')
    expect(save).toBeDisabled()
    await user.clear(keep)
    await user.type(keep, '40')
    await user.click(save)
    expect(
      await screen.findByText('Gespeichert: Aufheben und warnen.'),
    ).toBeVisible()
    expect(keep).toHaveValue('40')
    expect(
      screen.queryByText('Nicht gespeichert', { exact: true }),
    ).not.toBeInTheDocument()

    await user.clear(keep)
    await user.type(keep, '41')
    expect(keep).toHaveValue('41')
    expect(screen.getByText('Nicht gespeichert', { exact: true })).toBeVisible()
    expect(save).toBeEnabled()
    expect(
      fetchApi.mock.calls.filter(([path]) => path === '/api/backup/settings'),
    ).toHaveLength(1)
  })

  it('counts the database copy among the files of a first stand', async () => {
    const firstRun = {
      startedAt: '2026-11-23T03:00:00.000Z',
      finishedAt: '2026-11-23T03:01:00.000Z',
      trigger: 'hand',
      status: 'success',
      errorKind: null,
      stand: '2026-11-23T03-00-00Z',
      files: 77,
      uploadedFiles: 78,
      uploadedBytes: 23_500_000,
      skippedFiles: 0,
      damagedCopies: 0,
      repairedCopies: 0,
    } satisfies NonNullable<BackupStatus['lastRun']>
    renderApp(
      '/einstellungen/speicher',
      respondWithSession(loggedIn),
      0,
      readySettings,
      healthyIngestion,
      { backup: { ...smbStatus, lastRun: firstRun, lastSuccess: firstRun } },
    )
    const label = await screen.findByText('Im letzten Stand')
    expect(label.nextElementSibling).toHaveTextContent(
      /^78 Dateien \(Archiv und Datenbank\), davon 78 neu übertragen \(23,5\sMB\)$/u,
    )
  })

  it('says "1 Datei" for a stand of an empty archive', async () => {
    const emptyRun = {
      startedAt: '2026-11-23T03:00:00.000Z',
      finishedAt: '2026-11-23T03:00:05.000Z',
      trigger: 'hand',
      status: 'success',
      errorKind: null,
      stand: '2026-11-23T03-00-00Z',
      files: 0,
      uploadedFiles: 1,
      uploadedBytes: 40_000,
      skippedFiles: 0,
      damagedCopies: 0,
      repairedCopies: 0,
    } satisfies NonNullable<BackupStatus['lastRun']>
    renderApp(
      '/einstellungen/speicher',
      respondWithSession(loggedIn),
      0,
      readySettings,
      healthyIngestion,
      { backup: { ...smbStatus, lastRun: emptyRun, lastSuccess: emptyRun } },
    )
    const label = await screen.findByText('Im letzten Stand')
    expect(label.nextElementSibling).toHaveTextContent(
      /^1 Datei \(Archiv und Datenbank\), davon 1 neu übertragen \(40\sKB\)$/u,
    )
  })

  it('keeps a password typed while saving and marks it as unsaved', async () => {
    let answer: (response: Response) => void = () => {}
    const fetchApi = respondWithSession(loggedIn, async (path) =>
      path === '/api/backup/settings'
        ? new Promise<Response>((resolve) => {
            answer = resolve
          })
        : Response.json(smbStatus),
    )
    const user = renderApp(
      '/einstellungen/speicher',
      fetchApi,
      0,
      readySettings,
      healthyIngestion,
      { backup: smbStatus },
    )
    const username = await screen.findByRole('textbox', {
      name: 'Benutzername',
    })
    await user.clear(username)
    await user.type(username, 'speicher-test')
    await user.click(
      screen.getByRole('button', { name: 'Sicherungsweg speichern' }),
    )
    await vi.waitFor(() =>
      expect(
        fetchApi.mock.calls.some(([path]) => path === '/api/backup/settings'),
      ).toBe(true),
    )
    const password = screen.getByLabelText('Passwort', { exact: true })
    await user.type(password, 'NAS-Testpasswort-3')
    // One request at a time: no second save while the first is on its way.
    expect(
      screen.getByRole('button', { name: 'Sicherungsweg speichern' }),
    ).toBeDisabled()
    await user.type(password, '{Enter}')
    answer(
      Response.json({
        ...smbStatus,
        smb: { ...savedSmb, username: 'speicher-test' },
        nextAttemptAt: '2026-11-24T03:00:00.000Z',
      } satisfies BackupStatus),
    )

    // The answer has arrived once the card shows the planned attempt.
    const next = await screen.findByText('Nächster Versuch')
    await waitFor(() =>
      expect(next.nextElementSibling).not.toHaveTextContent(
        'Sicherung ist ausgeschaltet',
      ),
    )
    expect(password).toHaveValue('NAS-Testpasswort-3')
    expect(
      await screen.findByText(
        'Gespeichert: Die nächste Sicherung nimmt diesen Weg.',
      ),
    ).toBeVisible()
    expect(screen.getByText('Nicht gespeichert', { exact: true })).toBeVisible()
    expect(username).toHaveValue('speicher-test')
    expect(
      fetchApi.mock.calls.filter(([path]) => path === '/api/backup/settings'),
    ).toHaveLength(1)
    expect(
      screen.getByRole('button', { name: 'Sicherungsweg speichern' }),
    ).toBeEnabled()
  })

  it('warns when the connection check fails and only allows unencrypted transfer on save', async () => {
    const fetchApi = respondWithSession(loggedIn, async (path) =>
      path === '/api/backup/check'
        ? Response.json({ ok: false, errorKind: 'encryption-unavailable' })
        : Response.json({
            ...smbStatus,
            smb: { ...savedSmb, allowUnencrypted: true },
          }),
    )
    const user = renderApp(
      '/einstellungen/speicher',
      fetchApi,
      0,
      readySettings,
      healthyIngestion,
      { backup: smbStatus },
    )
    const check = await screen.findByRole('button', {
      name: 'Verbindung prüfen',
    })
    expect(
      screen.queryByRole('checkbox', { name: 'Unverschlüsselt übertragen' }),
    ).not.toBeInTheDocument()
    await user.click(check)
    expect(
      await screen.findByText(
        'Dein NAS kann die Verbindung nicht verschlüsseln. Ohne Verschlüsselung kann jedes Gerät in deinem Heimnetz mitlesen, was PostFuchs zum NAS schickt: alle Briefe, auch die aus „privat“.',
      ),
    ).toBeVisible()
    expect(
      screen.getByText(
        'Dein Passwort geht nicht lesbar durchs Netz, ließe sich aber aus einem Mitschnitt mit Aufwand erraten. Nimm deshalb ein langes Passwort, das du nirgends sonst benutzt.',
      ),
    ).toBeVisible()
    expect(
      screen.getByText(
        'Besser: Schalte auf dem NAS SMB 3 mit Verschlüsselung ein.',
      ),
    ).toBeVisible()
    const allow = screen.getByRole('checkbox', {
      name: 'Unverschlüsselt übertragen',
    })
    expect(allow).not.toBeChecked()
    await user.click(allow)
    expect(
      fetchApi.mock.calls.some(([path]) => path === '/api/backup/settings'),
    ).toBe(false)
    expect(
      screen.queryByText(/^Unverschlüsselte Übertragung ist erlaubt\./u),
    ).not.toBeInTheDocument()

    await user.click(
      screen.getByRole('button', { name: 'Sicherungsweg speichern' }),
    )
    expect(
      await screen.findByText(
        'Unverschlüsselte Übertragung ist erlaubt. PostFuchs verschlüsselt trotzdem, wenn das NAS es kann; sonst gehen die Briefe lesbar durchs Heimnetz.',
      ),
    ).toBeVisible()
    const options = fetchApi.mock.calls.find(
      ([path]) => path === '/api/backup/settings',
    )?.[1]
    expect(options?.method).toBe('PUT')
    expect(JSON.parse(String(options?.body))).toMatchObject({
      target: 'smb',
      smb: { password: '', allowUnencrypted: true },
    })
  })

  it('shows saved permission until the user clears it and saves again', async () => {
    const fetchApi = respondWithSession(loggedIn, async () =>
      Response.json(smbStatus),
    )
    const user = renderApp(
      '/einstellungen/speicher',
      fetchApi,
      0,
      readySettings,
      healthyIngestion,
      {
        backup: { ...smbStatus, smb: { ...savedSmb, allowUnencrypted: true } },
      },
    )
    const notice = await screen.findByText(
      /^Unverschlüsselte Übertragung ist erlaubt\./u,
    )
    const allow = screen.getByRole('checkbox', {
      name: 'Unverschlüsselt übertragen',
    })
    expect(notice).toBeVisible()
    expect(allow).toBeChecked()
    await user.click(allow)
    expect(notice).toBeVisible()
    await user.click(
      screen.getByRole('button', { name: 'Sicherungsweg speichern' }),
    )
    expect(
      await screen.findByText(
        'Gespeichert: Die nächste Sicherung nimmt diesen Weg.',
      ),
    ).toBeVisible()
    expect(notice).not.toBeInTheDocument()
    const options = fetchApi.mock.calls.find(
      ([path]) => path === '/api/backup/settings',
    )?.[1]
    expect(JSON.parse(String(options?.body))).toMatchObject({
      target: 'smb',
      smb: { password: '', allowUnencrypted: false },
    })
  })

  it('shows the warning after a failed run and explains the pause on other pages', async () => {
    const user = renderApp(
      '/',
      respondWithSession(loggedIn),
      0,
      readySettings,
      healthyIngestion,
      {
        backup: {
          ...smbStatus,
          enabled: true,
          lastRun: failedSmbRun,
          notice: { kind: 'encryption-unavailable', lastSuccessAt: null },
        },
      },
    )
    expect(
      await screen.findByText(
        'Die Sicherung ist angehalten: Das NAS verschlüsselt die Verbindung nicht mehr. Sieh unter „Speicher und Sicherung“ nach.',
      ),
    ).toBeVisible()
    await user.click(
      screen.getByRole('link', { name: 'Zu „Speicher und Sicherung“' }),
    )
    expect(
      await screen.findByRole('checkbox', {
        name: 'Unverschlüsselt übertragen',
      }),
    ).not.toBeChecked()
  })

  it('does not offer unencrypted transfer for a failed run without a current notice', async () => {
    renderApp(
      '/einstellungen/speicher',
      respondWithSession(loggedIn),
      0,
      readySettings,
      healthyIngestion,
      { backup: { ...smbStatus, enabled: true, lastRun: failedSmbRun } },
    )
    expect(await screen.findByLabelText('Adresse des NAS')).toHaveValue(
      '192.0.2.24',
    )
    expect(
      screen.queryByRole('checkbox', { name: 'Unverschlüsselt übertragen' }),
    ).not.toBeInTheDocument()
  })

  it('requires a new password if the address changes', async () => {
    const fetchApi = respondWithSession(loggedIn)
    const user = renderApp(
      '/einstellungen/speicher',
      fetchApi,
      0,
      readySettings,
      healthyIngestion,
      { backup: smbStatus },
    )
    const host = await screen.findByLabelText('Adresse des NAS')
    await user.clear(host)
    await user.type(host, '192.0.2.25')
    const password = screen.getByLabelText('Passwort', { exact: true })
    expect(password).toHaveAccessibleDescription(
      'Für eine neue Adresse brauchst du das Passwort neu; das gespeicherte gilt nur für das bisherige NAS.',
    )
    await user.click(
      screen.getByRole('button', { name: 'Sicherungsweg speichern' }),
    )
    expect(
      screen.getByText('Bitte gib das Passwort für das NAS ein.'),
    ).toBeVisible()
    expect(
      fetchApi.mock.calls.some(([path]) => path === '/api/backup/settings'),
    ).toBe(false)
  })
})

describe('WebDAV and FTP backup settings', () => {
  const savedWebdav = {
    host: '192.0.2.27',
    port: 443,
    encryption: 'tls',
    username: 'sicherung',
    path: '',
    passwordSet: true,
    allowUnencrypted: false,
    certificate: null,
    changedCertificate: null,
  } as const
  const webdavStatus = {
    ...quietBackup,
    target: 'webdav',
    webdav: savedWebdav,
  } satisfies BackupStatus
  const selfSigned = {
    fingerprint:
      'AA:01:02:03:04:05:06:07:08:09:10:11:12:13:14:15:16:17:18:19:20:21:22:23:24:25:26:27:28:29:30:31',
    trusted: false,
    reason: 'self-signed',
    validTo: '2027-01-02T12:00:00.000Z',
  }
  const pinned = {
    fingerprint:
      'BB:01:02:03:04:05:06:07:08:09:10:11:12:13:14:15:16:17:18:19:20:21:22:23:24:25:26:27:28:29:30:31',
    confirmedAt: '2026-11-23T12:00:00.000Z',
  }

  it('saves the WebDAV fields with encryption and an optional folder', async () => {
    const fetchApi = respondWithSession(loggedIn, async () =>
      Response.json(webdavStatus),
    )
    const user = renderApp('/einstellungen/speicher', fetchApi)
    await user.click(await screen.findByRole('radio', { name: 'WebDAV' }))
    expect(
      screen.getByRole('radio', { name: 'Verschlüsselt (https)' }),
    ).toBeChecked()
    expect(screen.getByLabelText('Port')).toHaveAccessibleDescription(
      'Den Port findest du in den WebDAV-Einstellungen deines NAS.',
    )
    expect(
      screen.queryByRole('button', { name: 'Zertifikat vom NAS abrufen' }),
    ).not.toBeInTheDocument()
    await user.type(screen.getByLabelText('Adresse des NAS'), '192.0.2.27')
    await user.type(screen.getByLabelText('Benutzername'), 'sicherung')
    await user.type(
      screen.getByLabelText('Passwort', { exact: true }),
      'NAS-Testpasswort-4',
    )
    await user.click(
      screen.getByRole('button', { name: 'Sicherungsweg speichern' }),
    )
    expect(
      await screen.findByText(
        'Gespeichert: Die nächste Sicherung nimmt diesen Weg.',
      ),
    ).toBeVisible()
    const options = fetchApi.mock.calls.find(
      ([path]) => path === '/api/backup/settings',
    )?.[1]
    expect(options?.method).toBe('PUT')
    expect(JSON.parse(String(options?.body))).toEqual({
      target: 'webdav',
      sftp: null,
      smb: null,
      webdav: {
        host: '192.0.2.27',
        port: 443,
        encryption: 'tls',
        username: 'sicherung',
        path: '',
        password: 'NAS-Testpasswort-4',
        allowUnencrypted: false,
      },
    })
    expect(screen.getByLabelText('Passwort', { exact: true })).toHaveValue('')
    expect(
      screen.getByRole('button', { name: 'Zertifikat vom NAS abrufen' }),
    ).toBeVisible()
  })

  it('switches the standard WebDAV port and keeps a custom port', async () => {
    const user = renderApp(
      '/einstellungen/speicher',
      respondWithSession(loggedIn),
    )
    await user.click(await screen.findByRole('radio', { name: 'WebDAV' }))
    const port = screen.getByLabelText('Port')
    const http = screen.getByRole('radio', {
      name: 'Ohne Verschlüsselung (http)',
    })
    const https = screen.getByRole('radio', { name: 'Verschlüsselt (https)' })
    expect(port).toHaveValue('443')
    await user.click(http)
    expect(port).toHaveValue('80')
    await user.click(https)
    expect(port).toHaveValue('443')
    await user.clear(port)
    await user.type(port, '5006')
    await user.click(http)
    expect(port).toHaveValue('5006')
    await user.click(https)
    expect(port).toHaveValue('5006')
  })

  it('requires saved FTP connection details before showing the consent warning', async () => {
    const ftpStatus = {
      ...quietBackup,
      target: 'ftp',
      ftp: { ...savedWebdav, port: 21 },
    } satisfies BackupStatus
    const plainFtp = {
      ...ftpStatus.ftp,
      port: 2121,
      encryption: 'none',
    } as const
    const writes: unknown[] = []
    const server = respondWithSession(loggedIn, async (path, options) => {
      if (path !== '/api/backup/settings') return Response.json(status)
      writes.push(JSON.parse(String(options?.body)))
      return Response.json({
        ...ftpStatus,
        ftp: { ...plainFtp, allowUnencrypted: writes.length === 2 },
      })
    })
    const user = renderApp(
      '/einstellungen/speicher',
      server,
      0,
      readySettings,
      healthyIngestion,
      { backup: ftpStatus },
    )
    const save = await screen.findByRole('button', {
      name: 'Sicherungsweg speichern',
    })
    expect(screen.getByLabelText('Port')).toHaveValue('21')
    await user.click(
      screen.getByRole('radio', { name: 'Ohne Verschlüsselung (FTP)' }),
    )
    expect(screen.getByLabelText('Port')).toHaveValue('21')
    const port = screen.getByLabelText('Port')
    await user.clear(port)
    await user.type(port, '2121')
    const consent = {
      name: 'Ich habe das gelesen und erlaube PostFuchs, ohne Verschlüsselung an dieses NAS zu senden.',
    }
    const beforeSave =
      'Nach dem Speichern musst du die Übertragung ohne Verschlüsselung noch ausdrücklich erlauben.'
    const savedWarning =
      'Die Sicherung geht ohne Verschlüsselung: Briefe, Benutzername und Passwort gehen lesbar durchs Heimnetz.'
    expect(screen.getByText(beforeSave)).toBeVisible()
    expect(screen.queryByRole('checkbox', consent)).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Zertifikat vom NAS abrufen' }),
    ).not.toBeInTheDocument()
    await user.click(save)
    const allow = await screen.findByRole('checkbox', consent)
    expect(screen.queryByText(beforeSave)).not.toBeInTheDocument()
    expect(allow).not.toBeChecked()
    expect(allow).toHaveAccessibleDescription(
      'Ohne Verschlüsselung gehen alle Briefe, auch die aus „privat“, lesbar durch dein Heimnetz. Auch dein Benutzername und dein Passwort für das NAS gehen lesbar mit. Jedes Gerät im Heimnetz, das mithört, kann sie mitlesen und sich damit selbst an deinem NAS anmelden. Das ist unsicherer als die Windows-Freigabe ohne Verschlüsselung, bei der das Passwort nicht lesbar übertragen wird. Lege auf dem NAS einen eigenen Benutzer an, der nur den Sicherungsordner sehen darf, und verwende sein Passwort nirgends sonst. Nimm diesen Weg nur, wenn dein NAS keinen verschlüsselten anbietet.',
    )
    expect(
      screen.getByText(
        'Auch dein Benutzername und dein Passwort für das NAS gehen lesbar mit.',
        { selector: 'strong' },
      ),
    ).toBeVisible()
    expect(writes).toMatchObject([
      {
        target: 'ftp',
        ftp: {
          port: 2121,
          encryption: 'none',
          password: '',
          allowUnencrypted: false,
        },
      },
    ])
    await user.click(allow)
    expect(writes).toHaveLength(1)
    expect(screen.queryByText(savedWarning)).not.toBeInTheDocument()
    await user.click(save)
    expect(await screen.findByText(savedWarning)).toBeVisible()
    expect(writes[1]).toMatchObject({
      target: 'ftp',
      ftp: { allowUnencrypted: true },
    })
    await user.clear(port)
    await user.type(port, '2021')
    expect(screen.getByText(beforeSave)).toBeVisible()
    expect(screen.queryByRole('checkbox', consent)).not.toBeInTheDocument()
    expect(screen.getByText(savedWarning)).toBeVisible()
    const host = screen.getByLabelText('Adresse des NAS')
    await user.clear(host)
    await user.type(host, '192.0.2.29')
    await user.click(save)
    expect(
      screen.getByText('Bitte gib das Passwort für das NAS ein.'),
    ).toBeVisible()
    expect(writes).toHaveLength(2)
  })

  it('shows and confirms a self-signed WebDAV certificate', async () => {
    let backup: BackupStatus = webdavStatus
    const fetchApi = respondWithSession(loggedIn, async (path) => {
      if (path === '/api/backup/certificate/fetch')
        return Response.json(selfSigned)
      if (path === '/api/backup/certificate/confirm') {
        backup = {
          ...webdavStatus,
          webdav: {
            ...savedWebdav,
            certificate: {
              fingerprint: selfSigned.fingerprint,
              confirmedAt: '2026-11-23T12:00:00.000Z',
            },
          },
        }
      }
      return Response.json(backup)
    })
    const user = renderApp(
      '/einstellungen/speicher',
      fetchApi,
      0,
      readySettings,
      healthyIngestion,
      { backup: () => backup },
    )
    await user.click(
      await screen.findByRole('button', { name: 'Zertifikat vom NAS abrufen' }),
    )
    expect(
      await screen.findByText('Das Zertifikat ist selbst ausgestellt.'),
    ).toBeVisible()
    expect(
      screen.getByText(
        'AA:01:02:03:04:05:06:07:08:09:10:11:12:13:14:15:16:17:18:19:20:21:22:23:24:25:26:27:28:29:30:31',
      ),
    ).toBeVisible()
    expect(screen.getByText('Gültig bis').nextElementSibling).toHaveTextContent(
      /^02\.01\.2027,/u,
    )
    const fetched = fetchApi.mock.calls.find(
      ([path]) => path === '/api/backup/certificate/fetch',
    )?.[1]
    expect(fetched?.method).toBe('POST')
    expect(JSON.parse(String(fetched?.body))).toEqual({ target: 'webdav' })
    await user.click(
      screen.getByRole('button', { name: 'Zertifikat bestätigen' }),
    )
    expect(await screen.findByText('Bestätigtes Zertifikat')).toBeVisible()
    const confirmed = fetchApi.mock.calls.find(
      ([path]) => path === '/api/backup/certificate/confirm',
    )?.[1]
    expect(confirmed?.method).toBe('POST')
    expect(JSON.parse(String(confirmed?.body))).toEqual({
      target: 'webdav',
      fingerprint:
        'AA:01:02:03:04:05:06:07:08:09:10:11:12:13:14:15:16:17:18:19:20:21:22:23:24:25:26:27:28:29:30:31',
    })
    const port = screen.getByLabelText('Port')
    await user.clear(port)
    await user.type(port, '8443')
    expect(
      screen.queryByRole('button', { name: 'Zertifikat vom NAS abrufen' }),
    ).not.toBeInTheDocument()
  })

  it.each([false, true])(
    'offers to adopt a generally valid certificate only with a saved fingerprint (%s)',
    async (hasPin) => {
      let backup: BackupStatus = {
        ...webdavStatus,
        webdav: { ...savedWebdav, certificate: hasPin ? pinned : null },
      }
      const fetchApi = respondWithSession(loggedIn, async (path) => {
        if (path === '/api/backup/certificate/fetch')
          return Response.json({ ...selfSigned, trusted: true, reason: null })
        if (path === '/api/backup/certificate/confirm') backup = webdavStatus
        return Response.json(backup)
      })
      const user = renderApp(
        '/einstellungen/speicher',
        fetchApi,
        0,
        readySettings,
        healthyIngestion,
        { backup: () => backup },
      )
      await user.click(
        await screen.findByRole('button', {
          name: 'Zertifikat vom NAS abrufen',
        }),
      )
      expect(
        await screen.findByText(
          hasPin
            ? 'Das Zertifikat ist für diese Adresse allgemein gültig. Wenn du es übernimmst, gilt statt des bestätigten Fingerabdrucks die allgemeine Prüfung.'
            : 'Das Zertifikat ist für diese Adresse allgemein gültig. Du musst nichts bestätigen.',
        ),
      ).toBeVisible()
      expect(
        screen.queryByRole('button', { name: 'Zertifikat bestätigen' }),
      ).not.toBeInTheDocument()
      const adopt = screen.queryByRole('button', {
        name: 'Dieses Zertifikat übernehmen',
      })
      if (hasPin) {
        expect(adopt).toBeVisible()
        await user.click(
          screen.getByRole('button', { name: 'Dieses Zertifikat übernehmen' }),
        )
        await waitFor(() =>
          expect(
            screen.queryByText('Bestätigtes Zertifikat'),
          ).not.toBeInTheDocument(),
        )
        expect(
          screen.queryByRole('button', {
            name: 'Dieses Zertifikat übernehmen',
          }),
        ).not.toBeInTheDocument()
      } else {
        expect(adopt).not.toBeInTheDocument()
      }
    },
  )

  it('shows the changed certificate and the server message if confirmation conflicts', async () => {
    const fetchApi = respondWithSession(loggedIn, async (path) =>
      path === '/api/backup/certificate/fetch'
        ? Response.json(selfSigned)
        : Response.json(
            {
              message:
                'Dieses Zertifikat ist nicht das zuletzt abgerufene. Bitte rufe das Zertifikat des NAS noch einmal ab und vergleiche es.',
            },
            { status: 409 },
          ),
    )
    const user = renderApp(
      '/einstellungen/speicher',
      fetchApi,
      0,
      readySettings,
      healthyIngestion,
      {
        backup: {
          ...webdavStatus,
          webdav: {
            ...savedWebdav,
            certificate: pinned,
            changedCertificate: {
              fingerprint: selfSigned.fingerprint,
              seenAt: '2026-11-24T12:00:00.000Z',
            },
          },
        },
      },
    )
    const changed = (
      await screen.findByText(
        /Am 24\.11\.2026, .* hat das NAS ein anderes Zertifikat gezeigt\./u,
      )
    ).closest('[role="alert"]')
    expect(changed).toHaveTextContent(
      'BB:01:02:03:04:05:06:07:08:09:10:11:12:13:14:15:16:17:18:19:20:21:22:23:24:25:26:27:28:29:30:31',
    )
    expect(changed).toHaveTextContent(
      'AA:01:02:03:04:05:06:07:08:09:10:11:12:13:14:15:16:17:18:19:20:21:22:23:24:25:26:27:28:29:30:31',
    )
    await user.click(
      screen.getByRole('button', { name: 'Zertifikat vom NAS abrufen' }),
    )
    await user.click(
      await screen.findByRole('button', { name: 'Zertifikat bestätigen' }),
    )
    expect(
      await screen.findByText(
        'Dieses Zertifikat ist nicht das zuletzt abgerufene. Bitte rufe das Zertifikat des NAS noch einmal ab und vergleiche es.',
      ),
    ).toBeVisible()
  })

  it('shows a certificate change on a different page and links to the backup settings', async () => {
    renderApp(
      '/',
      respondWithSession(loggedIn),
      0,
      readySettings,
      healthyIngestion,
      {
        backup: {
          ...webdavStatus,
          notice: { kind: 'certificate-changed', lastSuccessAt: null },
        },
      },
    )
    const banner = await screen.findByRole('region', {
      name: 'Sicherung angehalten: Das NAS zeigt ein anderes Zertifikat',
    })
    expect(banner).toBeVisible()
    expect(
      within(banner).getByRole('link', { name: 'Zu „Speicher und Sicherung“' }),
    ).toHaveAttribute('href', '/einstellungen/speicher')
  })
})

it('shows example addresses and folders as help below the backup fields', async () => {
  const user = renderApp(
    '/einstellungen/speicher',
    respondWithSession(loggedIn),
  )
  const sftp = await screen.findByRole('radio', {
    name: /^Direkt zum NAS per SFTP/u,
  })
  const smb = screen.getByRole('radio', { name: /^Windows-Freigabe/u })
  await user.click(sftp)
  const address = screen.getByLabelText('Adresse des NAS')
  const folder = screen.getByLabelText('Ordner auf dem NAS')
  expect(address).not.toHaveAttribute('placeholder')
  expect(address).toHaveAccessibleDescription(
    'Zum Beispiel 192.168.x.y oder der Name des NAS im Heimnetz.',
  )
  expect(folder).not.toHaveAttribute('placeholder')
  expect(folder).toHaveAccessibleDescription(
    'Zum Beispiel /shares/Sicherung. Den Ordner gibt es auf dem NAS schon; PostFuchs legt darin „postfuchs-sicherung“ an.',
  )

  await user.click(smb)
  const smbAddress = screen.getByLabelText('Adresse des NAS')
  const share = screen.getByLabelText('Name der Freigabe')
  const subfolder = screen.getByLabelText('Unterordner (freiwillig)')
  expect(smbAddress).not.toHaveAttribute('placeholder')
  expect(smbAddress).toHaveAccessibleDescription(
    'Zum Beispiel 192.168.x.y oder der Name des NAS im Heimnetz.',
  )
  expect(share).not.toHaveAttribute('placeholder')
  expect(share).toHaveAccessibleDescription('Zum Beispiel Sicherung.')
  expect(subfolder).not.toHaveAttribute('placeholder')
  expect(subfolder).toHaveAccessibleDescription(
    'Leer lassen, um direkt in die Freigabe zu sichern. Den Ordner gibt es auf dem NAS schon; PostFuchs legt darin „postfuchs-sicherung“ an.',
  )
})

it('asks for a folder on the NAS when saving SFTP with an empty folder', async () => {
  const fetchApi = respondWithSession(loggedIn)
  const user = renderApp('/einstellungen/speicher', fetchApi)
  await user.click(
    await screen.findByRole('radio', { name: /^Direkt zum NAS per SFTP/u }),
  )
  await user.type(screen.getByLabelText('Adresse des NAS'), '192.0.2.26')
  await user.type(screen.getByLabelText('Benutzername'), 'sicherung')
  await user.type(
    screen.getByLabelText('Passwort', { exact: true }),
    'NAS-Testpasswort-3',
  )
  await user.click(
    screen.getByRole('button', { name: 'Sicherungsweg speichern' }),
  )
  expect(screen.getByText('Bitte gib den Ordner auf dem NAS an.')).toBeVisible()
  expect(
    fetchApi.mock.calls.some(([path]) => path === '/api/backup/settings'),
  ).toBe(false)
})

it('clears the second tab and discards its pending session and scanner reads on logout', async () => {
  vi.stubGlobal('BroadcastChannel', BroadcastChannel)
  const staleSession = Promise.withResolvers<Response>()
  const staleScanner = Promise.withResolvers<Response>()
  let session = loggedIn
  let holdSession = false
  let holdScanner = false
  let oldSessionRead = false
  let oldScannerRead = false
  const fetchApi = vi.fn<typeof fetch>(async (path) => {
    if (path === '/api/auth/session') {
      if (holdSession) {
        holdSession = false
        oldSessionRead = true
        return staleSession.promise
      }
      return Response.json(session, {
        headers: {
          'x-postfuchs-session-generation':
            'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        },
      })
    }
    if (path === '/api/auth/logout') {
      session = loggedOut
      return new Response(null, { status: 204 })
    }
    if (path === '/api/scanner') {
      if (holdScanner) {
        holdScanner = false
        oldScannerRead = true
        return staleScanner.promise
      }
      return Response.json({ ...readyScanner, accounts: [scannerAccount] })
    }
    return Response.json(savedAccounts([owner]))
  })
  const firstTab = renderApp('/einstellungen/konten', fetchApi, Infinity)
  const logout = await within(firstTab.container).findByRole('button', {
    name: 'Abmelden',
  })
  const otherTab = renderApp('/einstellungen/scanner', fetchApi, Infinity)
  expect(
    await within(otherTab.container).findByText('scanner-probe'),
  ).toBeVisible()

  holdSession = true
  holdScanner = true
  const sessionReload = otherTab.queryClient.refetchQueries({
    queryKey: ['session'],
  })
  const scannerReload = otherTab.queryClient.refetchQueries({
    queryKey: ['scanner'],
  })
  await waitFor(() => {
    expect(oldSessionRead).toBe(true)
    expect(oldScannerRead).toBe(true)
  })
  const scannerQuery = otherTab.queryClient
    .getQueryCache()
    .find({ queryKey: ['scanner'] })

  const messages: unknown[] = []
  const observer = new BroadcastChannel('postfuchs:session')
  observer.addEventListener('message', (event) => messages.push(event.data))
  try {
    await firstTab.click(logout)
    expect(
      await within(otherTab.container).findByRole('heading', {
        name: 'Bei PostFuchs anmelden',
      }),
    ).toBeVisible()

    const sentScannerReads = fetchApi.mock.calls.filter(
      ([path]) => path === '/api/scanner',
    ).length
    await scannerQuery?.fetch().catch(() => undefined)
    expect(
      fetchApi.mock.calls.filter(([path]) => path === '/api/scanner'),
    ).toHaveLength(sentScannerReads)
    staleSession.resolve(Response.json(loggedIn))
    staleScanner.resolve(
      Response.json({ ...readyScanner, accounts: [scannerAccount] }),
    )
    await Promise.all([sessionReload, scannerReload])
    expect(
      within(otherTab.container).queryByText('scanner-probe'),
    ).not.toBeInTheDocument()
    expect(otherTab.queryClient.getQueryData(['scanner'])).toBeUndefined()
    expect(otherTab.queryClient.getQueryData(['session'])).toMatchObject({
      account: null,
    })
    // Both tabs reload; the message names nothing (#209).
    expect(pageIsCurrent(firstTab.queryClient)).toBe(false)
    expect(pageIsCurrent(otherTab.queryClient)).toBe(false)
    expect(reloads).toHaveBeenCalledTimes(2)
    expect(messages).toEqual(['signed-out'])
  } finally {
    observer.close()
    staleSession.resolve(Response.json(loggedIn))
    staleScanner.resolve(Response.json(readyScanner))
  }
})

it('receives a logout through the storage event when BroadcastChannel is unavailable', async () => {
  vi.stubGlobal('BroadcastChannel', undefined)
  const refresh = Promise.withResolvers<Response>()
  let loaded = false
  const fetchApi = vi.fn<typeof fetch>(async (path) => {
    if (path !== '/api/auth/session')
      return Response.json(savedAccounts([owner]))
    if (loaded) return refresh.promise
    loaded = true
    return Response.json(loggedIn, {
      headers: {
        'x-postfuchs-session-generation':
          'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      },
    })
  })
  const user = renderApp('/einstellungen/konten', fetchApi, Infinity)
  expect(await screen.findByText('du', { exact: true })).toBeVisible()
  try {
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: 'postfuchs:session',
        newValue: 'signed-out',
      }),
    )
    expect(
      await screen.findByRole('heading', { name: 'Bei PostFuchs anmelden' }),
    ).toBeVisible()
    expect(user.queryClient.getQueryData(['accounts'])).toBeUndefined()
    expect(reloads).toHaveBeenCalledTimes(1)
  } finally {
    refresh.resolve(Response.json(loggedOut))
  }
})

it('does not cache a scanner save that returns after logout', async () => {
  const save = Promise.withResolvers<Response>()
  let session = loggedIn
  const fetchApi = vi.fn<typeof fetch>(async (path) => {
    if (path === '/api/auth/session') return Response.json(session)
    if (path === '/api/scanner') return Response.json(readyScanner)
    if (path === '/api/scanner/accounts') return save.promise
    if (path === '/api/auth/logout') {
      session = loggedOut
      return new Response(null, { status: 204 })
    }
    return new Response(null, { status: 500 })
  })
  const user = renderApp('/einstellungen/scanner', fetchApi, Infinity)
  await user.type(await screen.findByLabelText('Benutzername'), 'scanner-probe')
  await user.type(
    screen.getByLabelText('Passwort', { exact: true }),
    'Scanner-Testpasswort-1',
  )
  await user.click(
    screen.getByRole('button', { name: 'Scanner-Konto anlegen' }),
  )
  await waitFor(() =>
    expect(
      fetchApi.mock.calls.some(([path]) => path === '/api/scanner/accounts'),
    ).toBe(true),
  )
  const [mutation] = user.queryClient.getMutationCache().getAll()
  expect(mutation?.state.status).toBe('pending')

  await user.click(screen.getByRole('button', { name: 'Abmelden' }))
  expect(
    await screen.findByRole('heading', { name: 'Bei PostFuchs anmelden' }),
  ).toBeVisible()
  save.resolve(Response.json({ ...readyScanner, accounts: [scannerAccount] }))
  await waitFor(() =>
    expect(mutation?.state.status).toMatch(/^(error|success)$/u),
  )
  expect(user.queryClient.getQueryData(['scanner'])).toBeUndefined()
  expect(user.queryClient.getMutationCache().getAll()).toEqual([])
})

it('changes the password and keeps no password in the mutation cache', async () => {
  const newPassword = 'synthetic-new-password'
  const fetchApi = respondWithSession(loggedOut, async (path, options) => {
    if (path === '/api/auth/login') return Response.json(owner)
    if (path === '/api/account/password' && options?.method === 'PUT')
      return options.body ===
        JSON.stringify({ currentPassword: credentials.password, newPassword })
        ? new Response(null, { status: 204 })
        : Response.json({ message: 'Falsche Anfrage' }, { status: 400 })
    return Response.json(savedAccounts([owner]))
  })
  const user = renderApp('/konten', fetchApi)
  await submitLogin(user)
  await user.type(
    await screen.findByLabelText('Aktuelles Passwort'),
    credentials.password,
  )
  await user.type(screen.getByLabelText('Neues Passwort'), newPassword)
  await user.type(
    within(
      screen.getByRole('button', { name: 'Passwort ändern' }).closest('form')!,
    ).getByLabelText('Passwort wiederholen'),
    newPassword,
  )
  const sessionFetches = () =>
    fetchApi.mock.calls.filter(([path]) => path === '/api/auth/session').length
  await waitFor(() => expect(sessionFetches()).toBe(2))
  await user.click(screen.getByRole('button', { name: 'Passwort ändern' }))
  expect(
    await screen.findByText('Dein Passwort wurde geändert.'),
  ).toBeInTheDocument()
  // The new session generation needs a new CSRF token.
  await waitFor(() => expect(sessionFetches()).toBe(3))

  const mutations = user.queryClient.getMutationCache().getAll()
  expect(mutations).toHaveLength(2)
  const cached = JSON.stringify(mutations.map(({ state }) => state))
  expect(cached.includes(credentials.password)).toBe(false)
  expect(cached.includes(newPassword)).toBe(false)
})

it('sends a visitor who lost the setup race to the login page', async () => {
  let session: SessionResponse = { ...loggedOut, setupRequired: true }
  const fetchApi = vi.fn<typeof fetch>(async (path) => {
    if (path === '/api/auth/session') return Response.json(session)
    if (path === '/api/auth/setup') {
      session = loggedOut
      return Response.json(
        { message: 'Das erste Konto ist bereits eingerichtet.' },
        { status: 409 },
      )
    }
    return Response.json(status)
  })
  const user = renderApp('/einrichten', fetchApi)
  await user.type(
    await screen.findByLabelText('Benutzername'),
    credentials.username,
  )
  await user.type(
    screen.getByLabelText('Passwort', { exact: true }),
    credentials.password,
  )
  await user.type(
    screen.getByLabelText('Passwort wiederholen'),
    credentials.password,
  )
  await user.type(
    screen.getByLabelText('Einrichtungscode'),
    'synthetic-first-account-setup-code',
  )
  await user.click(screen.getByRole('button', { name: 'Konto anlegen' }))
  expect(
    await screen.findByRole('heading', { name: 'Bei PostFuchs anmelden' }),
  ).toBeInTheDocument()
})

const missingKey: AiSettings = {
  ...readySettings,
  revision: 0,
  analysisReady: false,
  waitingDocuments: 3,
  providers: {
    ...readySettings.providers,
    anthropic: {
      ...readySettings.providers.anthropic,
      keySource: null,
      environmentFallback: false,
      keyHint: null,
      keyChanged: null,
      keyRevision: 0,
    },
  },
}

it('shows a decorative illustration and a link back on an unknown route', async () => {
  const { container } = renderApp(
    '/unbekannte-seite',
    respondWithSession(loggedIn),
  )

  expect(
    await screen.findByRole('heading', {
      name: 'Diese Seite wurde nicht gefunden.',
      level: 1,
    }),
  ).toBeVisible()
  expect(
    screen.getByRole('link', { name: /^Zurück zu „Zu erledigen“$/u }),
  ).toHaveAttribute('href', '/zu-erledigen')
  expect(container.querySelector('img[src*="page-not-found"]')).toHaveAttribute(
    'alt',
    '',
  )
})

describe('signed-in header (#129)', () => {
  it('keeps the PostFuchs link name with a decorative fox', async () => {
    renderApp('/', respondWithSession(loggedIn))
    const header = within(await screen.findByRole('banner'))
    const link = header.getByRole('link', { name: /^PostFuchs$/u })

    expect(link.querySelector('img')).toHaveAttribute('alt', '')
  })

  it.each([
    ['Einstellungen, Neue Version verfügbar', readySettings],
    ['Einstellungen, 1 Hinweis, Neue Version verfügbar', missingKey],
  ] as const)('shows the settings link as %s', async (name, aiSettings) => {
    // Vitest runs without a build ID, so feed the real hook the watch snapshot.
    const current = vi
      .spyOn(updateWatch, 'current')
      .mockReturnValue('available')
    try {
      renderApp('/', respondWithSession(loggedIn), 0, aiSettings)
      const banner = within(await screen.findByRole('banner'))
      const settings = await banner.findByRole('link', { name })
      expect(
        within(settings).getByTestId('settings-warning-dot'),
      ).toBeInTheDocument()
    } finally {
      current.mockRestore()
    }
  })

  it('shows exactly the four section links and puts settings and logout outside the navigation', async () => {
    const { queryClient } = renderApp('/', respondWithSession(loggedIn))
    await screen.findByRole('heading', { name: 'Zu erledigen', level: 1 })
    const banner = within(screen.getByRole('banner'))
    const navigation = within(
      banner.getByRole('navigation', { name: 'Hauptnavigation' }),
    )
    expect(banner.getAllByRole('navigation')).toHaveLength(1)
    expect(screen.queryByRole('navigation', { name: 'Bereiche' })).toBeNull()
    expect(navigation.getAllByRole('link')).toHaveLength(4)
    for (const [name, href] of [
      ['Zu erledigen', '/zu-erledigen'],
      ['Ablage', '/ablage'],
      ['Verträge', '/vertraege'],
      ['Absender', '/absender'],
    ]) {
      expect(navigation.getByRole('link', { name })).toHaveAttribute(
        'href',
        href,
      )
    }
    expect(
      navigation.getByRole('link', { name: 'Zu erledigen' }),
    ).toHaveAttribute('aria-current', 'page')

    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
    expect(banner.getByRole('link', { name: 'Einstellungen' })).toHaveAttribute(
      'href',
      '/einstellungen',
    )
    expect(navigation.queryByRole('button', { name: 'Abmelden' })).toBeNull()
    expect(banner.getByRole('button', { name: 'Abmelden' })).toBeInTheDocument()
    for (const name of [
      'Status',
      'Konten',
      'Scanner',
      'Speicher',
      'Kalender',
    ]) {
      expect(banner.queryByRole('link', { name })).toBeNull()
    }
  })

  it('counts a missing key and an ingestion problem and marks the two affected tiles', async () => {
    const user = renderApp('/', respondWithSession(loggedIn), 0, missingKey, {
      ...healthyIngestion,
      problems: [
        {
          kind: 'ocr-failed',
          folder: null,
          fileName: null,
          since: null,
          count: 1,
        },
      ],
    })
    const banner = within(await screen.findByRole('banner'))
    const settings = await banner.findByRole('link', {
      name: 'Einstellungen, 2 Hinweise',
    })
    expect(banner.getByTestId('settings-warning-dot')).toBeInTheDocument()
    await user.click(settings)
    await screen.findByRole('heading', { name: 'Einstellungen', level: 1 })

    const main = within(screen.getByRole('main'))
    expect(main.getAllByText('Hier gibt es einen Hinweis.')).toHaveLength(2)
    for (const name of [/^KI-Anbieter/u, /^Scanner/u]) {
      const tile = within(main.getByRole('link', { name }))
      expect(tile.getByText('Hier gibt es einen Hinweis.')).toBeInTheDocument()
    }
  })

  it('uses the singular settings label for a backup notice alone', async () => {
    renderApp(
      '/',
      respondWithSession(loggedIn),
      0,
      readySettings,
      healthyIngestion,
      {
        backup: {
          ...quietBackup,
          enabled: true,
          notice: { kind: 'never', lastSuccessAt: null },
        },
      },
    )
    const banner = within(await screen.findByRole('banner'))
    expect(
      await banner.findByRole('link', {
        name: 'Einstellungen, 1 Hinweis',
      }),
    ).toHaveAttribute('href', '/einstellungen')
  })

  it.each([
    [2_500_000, /^2,5\sMB$/u],
    [null, /^noch kein ganzer Monat$/u],
  ])(
    'shows the average monthly growth for %s bytes',
    async (bytes, expected) => {
      renderApp(
        '/einstellungen/speicher',
        respondWithSession(loggedIn),
        0,
        readySettings,
        healthyIngestion,
        { storage: { ...quietStorage, averageMonthlyBytes: bytes } },
      )

      const label = await screen.findByText('Wachstum je Monat (Durchschnitt)')
      expect(label.nextElementSibling).toBeVisible()
      expect(label.nextElementSibling).toHaveTextContent(expected)
    },
  )

  it.each([
    {
      remaining: 1,
      repaired: 0,
      found:
        'Beim Prüfen der Kopien auf dem NAS hat PostFuchs 1 beschädigte Kopie gefunden (zuletzt am 23.11.2026, 03:04), die sich bisher nicht ersetzen ließ – etwa weil die Datei auf dem Server fehlt oder das NAS kein sicheres Ersetzen erlaubt.',
      repair: null,
    },
    {
      remaining: 0,
      repaired: 1,
      found: null,
      repair:
        'PostFuchs hat 1 beschädigte Kopie aus dem Archiv neu geschrieben.',
    },
    {
      remaining: 2,
      repaired: 3,
      found:
        'Beim Prüfen der Kopien auf dem NAS hat PostFuchs 2 beschädigte Kopien gefunden (zuletzt am 23.11.2026, 03:04), die sich bisher nicht ersetzen ließen – etwa weil die Datei auf dem Server fehlt oder das NAS kein sicheres Ersetzen erlaubt.',
      repair:
        'PostFuchs hat 3 beschädigte Kopien aus dem Archiv neu geschrieben.',
    },
  ])(
    'reports $remaining open and $repaired repaired NAS copies in storage',
    async ({ remaining, repaired, found, repair }) => {
      const user = renderApp(
        '/',
        respondWithSession(loggedIn),
        0,
        readySettings,
        healthyIngestion,
        {
          backup: {
            ...quietBackup,
            damagedCopies: {
              // 03:04 in Berlin (CET), the server's zone in this session.
              foundAt: '2026-11-23T02:04:00.000Z',
              remaining,
              repaired,
            },
          },
        },
      )
      const banner = within(await screen.findByRole('banner'))
      await user.click(
        await banner.findByRole('link', { name: 'Einstellungen, 1 Hinweis' }),
      )
      const storage = await screen.findByRole('link', {
        name: /^Speicher und Sicherung/u,
      })
      expect(
        within(storage).getByText('Hier gibt es einen Hinweis.'),
      ).toBeVisible()
      await user.click(storage)
      const advice = await screen.findByText(
        'Prüfe die Festplatten deines NAS und schalte dort die Datenbereinigung (Scrubbing) ein.',
      )
      expect(advice).toBeVisible()
      const alert = within(advice.closest('[role="alert"]') as HTMLElement)
      if (found) expect(alert.getByText(found)).toBeVisible()
      else expect(alert.queryByText(/^Beim Prüfen der Kopien/u)).toBeNull()
      if (repair) expect(alert.getByText(repair)).toBeVisible()
      else expect(alert.queryByText(/^PostFuchs hat/u)).toBeNull()
    },
    10_000,
  )

  it.each([false, true])(
    'explains a failed archive measurement with previous values available: %s',
    async (measured) => {
      renderApp(
        '/einstellungen/speicher',
        respondWithSession(loggedIn),
        0,
        readySettings,
        healthyIngestion,
        {
          storage: {
            ...quietStorage,
            archiveMeasureFailed: true,
            archiveBytes: measured ? 128 : null,
            measuredAt: measured
              ? '2026-11-23T02:00:00.000Z' // 03:00 in Berlin (CET)
              : null,
          },
        },
      )
      const main = within(await screen.findByRole('main'))
      const heading = await main.findByRole('heading', {
        name: 'Speicherplatz',
      })
      const section = within(heading.closest('section')!)
      expect(
        await section.findByText(
          'Das Archiv ließ sich zuletzt nicht vollständig messen, weil PostFuchs einen Ordner nicht lesen konnte (Grund im Protokoll, Code STORAGE_MEASURE_FAILED).',
        ),
      ).toBeVisible()
      expect(section.queryByText('wird gemessen …')).toBeNull()
      if (measured) {
        expect(section.getByText('128 Byte')).toBeVisible()
        expect(
          section.getByText(
            'Letzte vollständige Messung am 23.11.2026, 03:00.',
          ),
        ).toBeVisible()
      }
    },
  )

  it('shows a banner, settings dot and tile mark when calendar sync is stopped', async () => {
    const user = renderApp(
      '/',
      respondWithSession(loggedIn),
      0,
      readySettings,
      healthyIngestion,
      {
        calendar: {
          ...healthyCalendar,
          state: 'stopped',
          error: 'auth-rejected',
        },
      },
    )
    const header = within(await screen.findByRole('banner'))
    const settings = await header.findByRole('link', {
      name: 'Einstellungen, 1 Hinweis',
    })
    expect(within(settings).getByTestId('settings-warning-dot')).toBeVisible()
    const notice = within(
      await screen.findByRole('region', { name: 'Kalenderübertragung' }),
    )
    expect(
      notice.getByText('Die Übertragung in deinen Kalender ist angehalten.'),
    ).toBeVisible()
    expect(notice.getByRole('link', { name: 'Zum Kalender' })).toHaveAttribute(
      'href',
      '/einstellungen/kalender',
    )

    await user.click(settings)
    await screen.findByRole('heading', { name: 'Einstellungen', level: 1 })
    const main = within(screen.getByRole('main'))
    expect(main.getAllByText('Hier gibt es einen Hinweis.')).toHaveLength(1)
    const tile = main.getByRole('link', { name: /^Kalender/u })
    expect(within(tile).getByText('Hier gibt es einen Hinweis.')).toBeVisible()
  })

  it('opens the calendar tile without a notice when calendar sync is ok', async () => {
    const user = renderApp('/einstellungen', respondWithSession(loggedIn))
    await screen.findByRole('heading', { name: 'Einstellungen', level: 1 })
    await waitFor(() => expect(user.queryClient.isFetching()).toBe(0))
    const header = within(screen.getByRole('banner'))
    expect(header.getByRole('link', { name: 'Einstellungen' })).toBeVisible()
    expect(header.queryByTestId('settings-warning-dot')).toBeNull()
    expect(
      screen.queryByRole('region', { name: 'Kalenderübertragung' }),
    ).toBeNull()

    const main = within(screen.getByRole('main'))
    const tile = main.getByRole('link', { name: /^Kalender/u })
    expect(
      within(tile).getByText(
        'Aufgaben mit Datum in deinen Kalender übertragen.',
      ),
    ).toBeVisible()
    expect(main.queryByText('Hier gibt es einen Hinweis.')).toBeNull()
    await user.click(tile)
    expect(user.router.state.location.pathname).toBe('/einstellungen/kalender')
    expect(
      await screen.findByRole('heading', { name: 'Kalender', level: 1 }),
    ).toBeVisible()
    expect(await screen.findByLabelText('Adresse des Kalenders')).toBeVisible()
    await user.click(
      screen.getByRole('link', { name: 'Zurück zu Einstellungen' }),
    )
    expect(
      await screen.findByRole('heading', { name: 'Einstellungen', level: 1 }),
    ).toBeVisible()
  })

  it.each(['archive-no-room', 'scanner-disk-full'] as const)(
    'marks storage, not the scanner, for the ingestion problem %s',
    async (kind) => {
      const user = renderApp(
        '/',
        respondWithSession(loggedIn),
        0,
        readySettings,
        {
          ...healthyIngestion,
          problems: [
            {
              kind,
              folder: null,
              fileName: null,
              since: null,
              count: 1,
            },
          ],
        },
      )
      const banner = within(await screen.findByRole('banner'))
      await user.click(
        await banner.findByRole('link', { name: 'Einstellungen, 1 Hinweis' }),
      )
      await screen.findByRole('heading', { name: 'Einstellungen', level: 1 })
      const main = within(screen.getByRole('main'))
      expect(main.getAllByText('Hier gibt es einen Hinweis.')).toHaveLength(1)
      expect(
        within(
          main.getByRole('link', { name: /^Speicher und Sicherung/u }),
        ).getByText('Hier gibt es einen Hinweis.'),
      ).toBeInTheDocument()
    },
  )

  it('marks storage when the server runs short of room', async () => {
    renderApp(
      '/',
      respondWithSession(loggedIn),
      0,
      readySettings,
      healthyIngestion,
      {
        storage: {
          ...quietStorage,
          level: 'warning',
          volumes: [
            {
              ...quietStorage.volumes[0],
              freeBytes: 3_000_000_000,
              level: 'warning',
            },
          ],
        },
      },
    )
    const banner = within(await screen.findByRole('banner'))
    expect(
      await banner.findByRole('link', { name: 'Einstellungen, 1 Hinweis' }),
    ).toBeInTheDocument()
  })

  it('marks the system status for forwarded headers from an untrusted address', async () => {
    const user = renderApp(
      '/',
      respondWithSession(loggedIn, async () =>
        Response.json({ ...status, untrustedForwarding: 3 }),
      ),
    )
    const banner = within(await screen.findByRole('banner'))
    await user.click(
      await banner.findByRole('link', { name: 'Einstellungen, 1 Hinweis' }),
    )
    await screen.findByRole('heading', { name: 'Einstellungen', level: 1 })
    const main = within(screen.getByRole('main'))
    expect(main.getAllByText('Hier gibt es einen Hinweis.')).toHaveLength(1)
    expect(
      within(main.getByRole('link', { name: /^Systemstatus/u })).getByText(
        'Hier gibt es einen Hinweis.',
      ),
    ).toBeInTheDocument()
  })

  it('shows the display name in the header', async () => {
    renderApp('/', respondWithSession(loggedIn))
    const banner = within(await screen.findByRole('banner'))
    expect(banner.getByText('Zora.Test', { exact: true })).toBeInTheDocument()
    expect(
      banner.getByRole('link', { name: 'Einstellungen' }),
    ).toBeInTheDocument()
    expect(banner.queryByTestId('settings-warning-dot')).toBeNull()
  })
})

it('shows the key notice after a few seconds even while the ingestion status hangs', async () => {
  // The notices wait for each other (#55), but not for ever: a request that
  // never ends must not hide the other notice.
  renderApp(
    '/',
    respondWithSession(loggedIn),
    0,
    missingKey,
    () => new Promise<Response>(() => {}),
  )
  // Hidden elements have no role, so this finds only the displayed link.
  const link = await screen.findByRole(
    'link',
    { name: 'Zu den Einstellungen' },
    { timeout: 5000 },
  )
  expect(link.closest('[role="alert"]')).toHaveTextContent(
    'Für Anthropic (Claude) ist noch kein Schlüssel hinterlegt.',
  )
}, 10_000)

// Another tab may have stored a key meanwhile: after a failed read the
// notice claims nothing about the key until a read works again (#297).
it('drops the missing-key notice while the AI settings could not be read', async () => {
  let fail = false
  const { queryClient } = renderApp('/', respondWithSession(loggedIn), 0, () =>
    Promise.resolve(
      fail
        ? Response.json({ message: 'Fehler' }, { status: 500 })
        : Response.json(missingKey),
    ),
  )
  expect(await screen.findByText('Schlüssel fehlt')).toBeVisible()
  fail = true
  await act(() =>
    queryClient.refetchQueries({ queryKey: ['ai-settings'], exact: true }),
  )
  await waitFor(() =>
    expect(screen.queryByText('Schlüssel fehlt')).not.toBeInTheDocument(),
  )
  fail = false
  await act(() =>
    queryClient.refetchQueries({ queryKey: ['ai-settings'], exact: true }),
  )
  expect(await screen.findByText('Schlüssel fehlt')).toBeVisible()
})

it('shows on every page that the key is missing and leads to the settings', async () => {
  const user = renderApp('/', respondWithSession(loggedIn), 0, missingKey)
  const banner = await screen.findByText('Schlüssel fehlt')
  expect(banner.closest('[role="alert"]')).toHaveTextContent(
    'Für Anthropic (Claude) ist noch kein Schlüssel hinterlegt. Briefe werden erst ausgewertet, wenn du einen Schlüssel einträgst (3 Briefe warten).',
  )
  await user.click(screen.getByRole('link', { name: 'Zu den Einstellungen' }))
  expect(
    await screen.findByRole('heading', { name: 'KI-Anbieter', level: 1 }),
  ).toBeInTheDocument()
  expect(screen.queryByText('Schlüssel fehlt')).not.toBeInTheDocument()
  expect(
    screen.getByText(/Briefe warten, bis du unten einen Schlüssel einträgst/u),
  ).toHaveTextContent('(wartend: 3)')
  // Neither provider has a key in this state.
  expect(screen.getAllByText('Kein Schlüssel hinterlegt')).toHaveLength(2)
})

it('saves a key, shows the hint the server returns and keeps the key nowhere in the browser', async () => {
  const typedKey = 'sk-ant-erfunden-Kirsche4Pflaume7-QR5T'
  let settings = missingKey
  const requests: { path: string; method?: string; body?: unknown }[] = []
  const user = renderApp(
    '/einstellungen/ki',
    respondWithSession(loggedIn),
    0,
    async (input, init) => {
      requests.push({
        path: String(input),
        method: init?.method,
        body: init?.body,
      })
      if (init?.method === 'PUT') {
        settings = {
          ...readySettings,
          revision: 1,
          providers: {
            ...readySettings.providers,
            anthropic: {
              ...readySettings.providers.anthropic,
              keyHint: 'QR5T',
              keyRevision: 1,
            },
          },
        }
      }
      return Response.json(settings)
    },
  )
  const section = within(
    (
      await screen.findByRole('heading', {
        name: 'Schlüssel für Anthropic (Claude)',
      })
    ).closest('section')!,
  )
  await user.type(section.getByLabelText('Schlüssel'), typedKey)
  await user.click(section.getByRole('button', { name: 'Schlüssel speichern' }))

  expect(
    await section.findByText('Schlüssel hinterlegt (endet auf …QR5T)'),
  ).toBeInTheDocument()
  expect(
    await screen.findByText('Gespeichert: Schlüssel für Anthropic (Claude).'),
  ).toBeVisible()
  expect(section.getByLabelText('Neuer Schlüssel')).toHaveValue('')
  expect(section.getByLabelText('Neuer Schlüssel')).toHaveAttribute(
    'type',
    'password',
  )
  expect(requests.filter(({ method }) => method === 'PUT')).toEqual([
    {
      path: '/api/settings/ai/keys/anthropic',
      method: 'PUT',
      body: JSON.stringify({ apiKey: typedKey }),
    },
  ])
  // On a page that shows the notice, it is gone after saving (the system
  // status has its own page since issue #6).
  await user.click(
    screen.getByRole('link', { name: 'Zurück zu Einstellungen' }),
  )
  await user.click(await screen.findByRole('link', { name: /^Systemstatus/u }))
  expect(
    await screen.findByRole('region', { name: 'Überblick' }),
  ).toBeInTheDocument()
  expect(screen.queryByText('Schlüssel fehlt')).not.toBeInTheDocument()

  const cached = JSON.stringify([
    user.queryClient
      .getMutationCache()
      .getAll()
      .map(({ state }) => state),
    user.queryClient
      .getQueryCache()
      .getAll()
      .map(({ state }) => state),
  ])
  expect(cached).not.toContain(typedKey)
  expect(cached).not.toContain('Kirsche4Pflaume7')
  expect(JSON.stringify({ ...localStorage })).not.toContain(typedKey)
  expect(JSON.stringify({ ...sessionStorage })).not.toContain(typedKey)
})

it('shows the result of the key check and asks before deleting a key', async () => {
  let settings = readySettings
  const deletes: string[] = []
  const user = renderApp(
    '/einstellungen/ki',
    respondWithSession(loggedIn),
    0,
    async (input, init) => {
      if (String(input).endsWith('/check'))
        return Response.json({
          result: 'auth',
          message:
            'Der Anbieter hat den Schlüssel abgelehnt. Bitte prüfe, ob er vollständig kopiert wurde und noch gültig ist.',
        })
      if (init?.method === 'DELETE') {
        deletes.push(String(input))
        settings = {
          ...missingKey,
          revision: 5,
          providers: {
            ...missingKey.providers,
            anthropic: { ...missingKey.providers.anthropic, keyRevision: 5 },
          },
        }
      }
      return Response.json(settings)
    },
  )
  const section = within(
    (
      await screen.findByRole('heading', {
        name: 'Schlüssel für Anthropic (Claude)',
      })
    ).closest('section')!,
  )
  await user.click(section.getByRole('button', { name: 'Verbindung prüfen' }))
  expect(await section.findByRole('alert')).toHaveTextContent(
    'Der Anbieter hat den Schlüssel abgelehnt.',
  )

  await user.click(section.getByRole('button', { name: 'Schlüssel löschen' }))
  expect(
    section.getByText(
      'Wirklich löschen? Ohne Schlüssel wertet Anthropic (Claude) keine Briefe aus.',
    ),
  ).toBeInTheDocument()
  await user.click(section.getByRole('button', { name: 'Abbrechen' }))
  expect(
    section.getByText('Schlüssel hinterlegt (endet auf …WXYZ)'),
  ).toBeInTheDocument()
  await user.click(section.getByRole('button', { name: 'Schlüssel löschen' }))
  await user.click(section.getByRole('button', { name: 'Ja, löschen' }))
  expect(
    await section.findByText('Kein Schlüssel hinterlegt'),
  ).toBeInTheDocument()
  expect(deletes).toEqual(['/api/settings/ai/keys/anthropic?ifKey=2'])
  expect(
    section.getByRole('button', { name: 'Verbindung prüfen' }),
  ).toBeDisabled()
  // The earlier check result belonged to the deleted key.
  expect(section.queryByRole('alert')).not.toBeInTheDocument()
})

it('says that a stored key can no longer be read instead of calling it missing', async () => {
  renderApp('/', respondWithSession(loggedIn), 0, {
    ...missingKey,
    providers: {
      ...missingKey.providers,
      anthropic: {
        ...missingKey.providers.anthropic,
        keySource: 'unreadable',
        keyHint: 'WXYZ',
      },
    },
  })
  const banner = await screen.findByText('Schlüssel fehlt')
  expect(banner.closest('[role="alert"]')).toHaveTextContent(
    'Der gespeicherte Schlüssel für Anthropic (Claude) kann nicht mehr gelesen werden. Briefe werden erst ausgewertet, wenn du einen Schlüssel einträgst (3 Briefe warten).',
  )
})

it('tells on every page when letters failed on the key, even with a key stored', async () => {
  renderApp('/', respondWithSession(loggedIn), 0, {
    ...readySettings,
    keyProblem: { code: 'billing', documents: 2 },
  })
  const banner = await screen.findByText('Problem mit dem KI-Schlüssel')
  expect(banner.closest('[role="alert"]')).toHaveTextContent(
    '2 Briefe konnten nicht ausgewertet werden: Beim Anbieter fehlt Guthaben oder ein Zahlungsmittel. Nach einer Änderung hier versucht PostFuchs es sofort erneut.',
  )
  expect(
    within(banner.closest('[role="alert"]') as HTMLElement).getByRole('link', {
      name: 'Zu den Einstellungen',
    }),
  ).toHaveAttribute('href', '/einstellungen/ki')
})

it('warns before deleting that the key from the server environment takes over', async () => {
  const user = renderApp('/einstellungen/ki', respondWithSession(loggedIn), 0, {
    ...readySettings,
    providers: {
      ...readySettings.providers,
      anthropic: {
        ...readySettings.providers.anthropic,
        environmentFallback: true,
      },
    },
  })
  const section = within(
    (
      await screen.findByRole('heading', {
        name: 'Schlüssel für Anthropic (Claude)',
      })
    ).closest('section')!,
  )
  await user.click(section.getByRole('button', { name: 'Schlüssel löschen' }))
  expect(
    section.getByText(
      'Wirklich löschen? Danach nutzt PostFuchs wieder den Schlüssel aus der Server-Umgebung (ANTHROPIC_API_KEY), und Briefe gehen weiter an Anthropic (Claude).',
    ),
  ).toBeInTheDocument()
})

it('drops a check result once another account replaced the key', async () => {
  let settings = readySettings
  const user = renderApp(
    '/einstellungen/ki',
    respondWithSession(loggedIn),
    0,
    async (input) =>
      String(input).endsWith('/check')
        ? Response.json({
            result: 'ok',
            message: 'Erfundene Erfolgsmeldung der Prüfung.',
          })
        : Response.json(settings),
  )
  const section = within(
    (
      await screen.findByRole('heading', {
        name: 'Schlüssel für Anthropic (Claude)',
      })
    ).closest('section')!,
  )
  await user.click(section.getByRole('button', { name: 'Verbindung prüfen' }))
  expect(
    await section.findByText('Erfundene Erfolgsmeldung der Prüfung.'),
  ).toBeInTheDocument()

  settings = {
    ...readySettings,
    revision: 5,
    providers: {
      ...readySettings.providers,
      anthropic: {
        ...readySettings.providers.anthropic,
        keyHint: 'NEU1',
        keyRevision: 5,
        keyChanged: { at: '2026-11-22T06:00:00.000Z', by: 'Anton.Test' },
      },
    },
  }
  await user.queryClient.refetchQueries({ queryKey: ['ai-settings'] })
  expect(
    await section.findByText('Schlüssel hinterlegt (endet auf …NEU1)'),
  ).toBeInTheDocument()
  expect(
    section.queryByText('Erfundene Erfolgsmeldung der Prüfung.'),
  ).not.toBeInTheDocument()
})

it('asks again before the GiroCode when a new analysis changed an uncertain amount', async () => {
  // Invented payment; the amount was read uncertainly.
  let detail = {
    id: 5,
    stamp: 'stempel-1',
    status: 'offen',
    amountCents: 6150,
    payableCents: 6150,
    currency: 'EUR',
    recipient: 'Muster Wasser GmbH',
    dueDate: '2026-12-01',
    dunningLevel: 0,
    overdue: false,
    occasion: null,
    documentId: 9,
    letterDate: '2026-11-01',
    letterDateState: 'gelesen',
    receivedAt: '2026-11-02 08:00:00',
    sender: { id: 1, name: 'Muster Wasser GmbH' },
    caseId: 3,
    paidAt: null,
    settledAt: null,
    settledBy: null,
    note: null,
    letterDeletedAt: null,
    letterInTrash: false,
    reopenedAfter: null,
    duplicates: [],
    ibanWarning: null,
    transfer: null,
    possibleTransfers: [],
    claimOwnerId: null,
    letterSenderId: null,
    paidInCase: null,
    remainder: null,
    relatedPaid: [],
    caseUncertain: false,
    sameFileOpen: [],
    deferral: null,
    origin: 'ai',
    userFields: [],
    letterInvoiceNumber: null,
    crossedHint: null,
    crossedOpened: false,
    principalCents: null,
    iban: 'DE89370400440532013000',
    invalidIban: null,
    referenceText: 'RE-77',
    uncertain: ['amount'],
    creditor: null,
  }
  const user = renderApp(
    '/zu-erledigen/5',
    respondWithSession(loggedIn, async (path) =>
      path === '/api/payments/5'
        ? Response.json(detail)
        : Response.json({ message: 'Nicht gefunden.' }, { status: 404 }),
    ),
  )
  const region = await screen.findByRole('region', { name: 'GiroCode' })
  const giroCode = () =>
    within(region).queryByRole('img', { name: 'GiroCode für die Banking-App' })
  expect(giroCode()).toBeNull()
  await user.click(
    within(region).getByRole('button', { name: 'Geprüft, GiroCode zeigen' }),
  )
  expect(giroCode()).not.toBeNull()

  // The same payment, read again with another amount: check once more.
  detail = {
    ...detail,
    stamp: 'stempel-2',
    amountCents: 6510,
    payableCents: 6510,
  }
  await user.queryClient.invalidateQueries({ queryKey: ['payments'] })
  expect(
    await within(region).findByRole('button', {
      name: 'Geprüft, GiroCode zeigen',
    }),
  ).toBeInTheDocument()
  expect(giroCode()).toBeNull()
})

it('asks again before the GiroCode when the principal becomes uncertain', async () => {
  let detail: PaymentDetail = {
    ...listItem(5),
    amountCents: 12000,
    payableCents: 2000,
    dunningLevel: 1,
    remainder: {
      remainderCents: 2000,
      basisCents: 12000,
      confirmedAt: '2026-11-22 09:30:00.000',
      confirmedBy: null,
      current: true,
    },
    origin: 'ai',
    userFields: [],
    letterInvoiceNumber: null,
    crossedHint: null,
    crossedOpened: false,
    principalCents: 10000,
    iban: 'DE89370400440532013000',
    invalidIban: null,
    referenceText: 'RE-77',
    uncertain: ['iban'],
    creditor: null,
  }
  const user = renderApp(
    '/zu-erledigen/5',
    respondWithSession(loggedIn, async (path) =>
      path === '/api/payments/5'
        ? Response.json(detail)
        : Response.json({ message: 'Nicht gefunden.' }, { status: 404 }),
    ),
  )
  const region = within(await screen.findByRole('region', { name: 'GiroCode' }))
  expect(
    region.queryByRole('img', { name: 'GiroCode für die Banking-App' }),
  ).not.toBeInTheDocument()
  await user.click(
    region.getByRole('button', { name: 'Geprüft, GiroCode zeigen' }),
  )
  expect(
    region.getByRole('img', { name: 'GiroCode für die Banking-App' }),
  ).toBeInTheDocument()

  detail = { ...detail, uncertain: ['iban', 'principal_amount'] }
  await user.queryClient.invalidateQueries({ queryKey: ['payments'] })
  expect(
    await region.findByRole('button', { name: 'Geprüft, GiroCode zeigen' }),
  ).toBeInTheDocument()
  expect(
    region.queryByRole('img', { name: 'GiroCode für die Banking-App' }),
  ).not.toBeInTheDocument()
})

it('puts the remainder into the GiroCode only after it was confirmed', async () => {
  // Invented reminder of 120,00 € with principal 100,00 €; 100,00 € paid.
  const paidInvoice = {
    paymentId: 4,
    documentId: 8,
    status: 'bezahlt' as const,
    amountCents: 10000,
    paidCents: 10000,
    currency: 'EUR',
    paidAt: '2026-10-10',
    settledAt: '2026-10-10 18:00:00.000',
  }
  let detail = {
    id: 5,
    stamp: 'stempel-1',
    status: 'offen',
    amountCents: 12000,
    payableCents: 12000,
    currency: 'EUR',
    recipient: 'Muster Wasser GmbH',
    dueDate: '2026-12-01',
    dunningLevel: 1,
    overdue: false,
    occasion: null,
    documentId: 9,
    letterDate: '2026-10-20',
    letterDateState: 'gelesen',
    receivedAt: '2026-10-21 08:00:00',
    sender: { id: 1, name: 'Muster Wasser GmbH' },
    caseId: 3,
    paidAt: null,
    settledAt: null,
    settledBy: null,
    note: null,
    letterDeletedAt: null,
    letterInTrash: false,
    reopenedAfter: paidInvoice,
    duplicates: [],
    ibanWarning: null,
    transfer: null,
    possibleTransfers: [],
    claimOwnerId: null,
    letterSenderId: null,
    paidInCase: {
      paidCents: 10000,
      payments: [paidInvoice],
      suggestedRemainderCents: 2000,
      invoiceNumberMatches: true,
    },
    remainder: null as null | Record<string, unknown>,
    relatedPaid: [],
    caseUncertain: false,
    sameFileOpen: [],
    deferral: null,
    origin: 'ai',
    userFields: [],
    letterInvoiceNumber: null,
    crossedHint: null,
    crossedOpened: false,
    principalCents: 10000,
    iban: 'DE89370400440532013000',
    invalidIban: null,
    referenceText: 'RE-77',
    uncertain: [],
    creditor: null,
  }
  const confirmed: unknown[] = []
  const user = renderApp(
    '/zu-erledigen/5',
    respondWithSession(loggedIn, async (path, options) => {
      if (path === '/api/payments/5') return Response.json(detail)
      if (path === '/api/payments/5/remainder' && options?.method === 'POST') {
        confirmed.push(JSON.parse(String(options.body)))
        // The server's answer after the confirmation.
        detail = {
          ...detail,
          stamp: 'stempel-2',
          payableCents: 2000,
          remainder: {
            remainderCents: 2000,
            basisCents: 12000,
            confirmedAt: '2026-11-22 09:30:00.000',
            confirmedBy: 'Erika',
            current: true,
          },
        }
        return Response.json({ id: 5 })
      }
      return Response.json({ message: 'Nicht gefunden.' }, { status: 404 })
    }),
  )
  const region = await screen.findByRole('region', { name: 'GiroCode' })
  const code = () =>
    within(region).getByRole('img', { name: 'GiroCode für die Banking-App' })
  expect(
    await screen.findByText(
      /^Mahnung über 120,00\s€, davon schon bezahlt: 100,00\s€ bezahlt am 10\.10\.2026\./u,
    ),
  ).toBeInTheDocument()
  expect(scan(code())).toBe(
    'BCD\n002\n1\nSCT\n\nMuster Wasser GmbH\nDE89370400440532013000\nEUR120.00\n\n\nRE-77',
  )

  await user.click(
    screen.getByRole('button', { name: 'Noch offen: 20,00\u00a0€ bestätigen' }),
  )
  expect(
    await screen.findByRole('button', { name: 'Bestätigung zurücknehmen' }),
  ).toBeInTheDocument()
  expect(confirmed).toEqual([{ remainderCents: 2000, basisCents: 12000 }])
  expect(scan(code())).toBe(
    'BCD\n002\n1\nSCT\n\nMuster Wasser GmbH\nDE89370400440532013000\nEUR20.00\n\n\nRE-77',
  )
})

it('withdraws a confirmation that no longer fits, also without a new suggestion', async () => {
  // Invented reminder: the paid invoice was reopened, nothing counts as paid.
  const detail = {
    id: 5,
    stamp: 'stempel-1',
    status: 'offen',
    amountCents: 12000,
    payableCents: 12000,
    currency: 'EUR',
    recipient: 'Muster Wasser GmbH',
    dueDate: '2026-12-01',
    dunningLevel: 1,
    overdue: false,
    occasion: null,
    documentId: 9,
    letterDate: '2026-10-20',
    letterDateState: 'gelesen',
    receivedAt: '2026-10-21 08:00:00',
    sender: { id: 1, name: 'Muster Wasser GmbH' },
    caseId: 3,
    paidAt: null,
    settledAt: null,
    settledBy: null,
    note: null,
    letterDeletedAt: null,
    letterInTrash: false,
    reopenedAfter: null,
    duplicates: [],
    ibanWarning: null,
    transfer: null,
    possibleTransfers: [],
    claimOwnerId: null,
    letterSenderId: null,
    paidInCase: null,
    remainder: {
      remainderCents: 2000,
      basisCents: 12000,
      confirmedAt: '2026-11-22 09:30:00.000',
      confirmedBy: 'Erika',
      current: false,
    },
    relatedPaid: [],
    caseUncertain: false,
    sameFileOpen: [],
    deferral: null,
    origin: 'ai',
    userFields: [],
    letterInvoiceNumber: null,
    crossedHint: null,
    crossedOpened: false,
    principalCents: 10000,
    iban: 'DE89370400440532013000',
    invalidIban: null,
    referenceText: 'RE-77',
    uncertain: [],
    creditor: null,
  }
  const withdrawn: string[] = []
  const user = renderApp(
    '/zu-erledigen/5',
    respondWithSession(loggedIn, async (path, options) => {
      if (path === '/api/payments/5') return Response.json(detail)
      if (
        path === '/api/payments/5/remainder' &&
        options?.method === 'DELETE'
      ) {
        withdrawn.push(String(path))
        return Response.json({ id: 5 })
      }
      return Response.json({ message: 'Nicht gefunden.' }, { status: 404 })
    }),
  )
  expect(
    await screen.findByText('Bestätigung passt nicht mehr'),
  ).toBeInTheDocument()
  expect(
    screen.queryByRole('button', { name: /bestätigen$/u }),
  ).not.toBeInTheDocument()
  await user.click(
    screen.getByRole('button', { name: 'Bestätigung zurücknehmen' }),
  )
  const dialog = screen.getByRole('dialog', {
    name: 'Bestätigung zurücknehmen?',
  })
  await user.click(
    within(dialog).getByRole('button', { name: 'Bestätigung zurücknehmen' }),
  )
  await waitFor(() => expect(withdrawn).toEqual(['/api/payments/5/remainder']))
})

/** An invented open payment of the list. */
function listItem(id: number): PaymentListItem {
  return {
    stamp: 'stempel-1',
    id,
    status: 'offen',
    claimOwnerId: null,
    letterSenderId: null,
    amountCents: 100,
    payableCents: 100,
    currency: 'EUR',
    recipient: `Empfänger ${id}`,
    iban: null,
    dueDate: '2099-12-01',
    dunningLevel: 0,
    overdue: false,
    occasion: null,
    documentId: id + 1000,
    letterDate: '2026-11-01',
    letterDateState: 'gelesen',
    receivedAt: '2026-11-02 08:00:00',
    sender: { id: 1, name: 'Muster AG' },
    caseId: id,
    paidAt: null,
    settledAt: null,
    settledBy: null,
    note: null,
    letterDeletedAt: null,
    letterInTrash: false,
    reopenedAfter: null,
    duplicates: [],
    ibanWarning: null,
    transfer: null,
    possibleTransfers: [],
    paidInCase: null,
    remainder: null,
    relatedPaid: [],
    caseUncertain: false,
    sameFileOpen: [],
    deferral: null,
  }
}

function paymentList(items: PaymentListItem[]) {
  return {
    ...noPayments,
    items,
    agenda: items.map(({ id }) => ({ type: 'payment' as const, id })),
    summary: {
      ...noPayments.summary,
      openCount: items.length,
      totals: [{ currency: 'EUR', amountCents: items.length * 100 }],
    },
  }
}

it('gives no all-clear when the payments cannot be loaded', async () => {
  renderApp(
    '/zu-erledigen',
    vi.fn<typeof fetch>(async (path) =>
      path === '/api/auth/session'
        ? Response.json(loggedIn)
        : path === '/api/payments'
          ? Response.json(
              { message: 'Interner Serverfehler.' },
              { status: 500 },
            )
          : Response.json(status),
    ),
  )
  expect(await screen.findByText('Interner Serverfehler.')).toBeInTheDocument()
  expect(screen.queryByText('Nichts zu bezahlen. Schön!')).toBeNull()
})

it('allows at most 500 payments in one action and says so', async () => {
  const items = Array.from({ length: 501 }, (_, index) => listItem(index + 1))
  const user = renderApp(
    '/zu-erledigen',
    vi.fn<typeof fetch>(async (path) =>
      path === '/api/auth/session'
        ? Response.json(loggedIn)
        : path === '/api/payments'
          ? Response.json(paymentList(items))
          : Response.json(status),
    ),
  )
  const selection = await screen.findByRole('group', { name: 'Auswahl' })
  await user.click(
    within(selection).getByLabelText('Alle sichtbaren auswählen'),
  )
  expect(
    within(selection).getByText(
      'Höchstens 500 auf einmal. Grenze die Auswahl mit den Filtern ein.',
    ),
  ).toBeInTheDocument()
  expect(
    within(selection).getByRole('button', { name: 'Bezahlt …' }),
  ).toBeDisabled()
  expect(
    within(selection).getByRole('button', { name: 'Nicht zu bezahlen …' }),
  ).toBeDisabled()

  await user.click(screen.getByRole('checkbox', { name: /Empfänger 501/u }))
  expect(within(selection).queryByText(/Höchstens 500/u)).toBeNull()
  expect(
    within(selection).getByRole('button', { name: 'Bezahlt …' }),
  ).toBeEnabled()
})

it('links the earlier payment and its letter when a payment may be paid twice', async () => {
  const item = {
    ...listItem(7),
    duplicates: [
      {
        paymentId: 3,
        documentId: 33,
        status: 'bezahlt' as const,
        amountCents: 100,
        currency: 'EUR',
        paidAt: '2026-10-10',
        settledAt: '2026-10-10 18:00:00',
        paidCents: 100,
      },
    ],
  }
  renderApp(
    '/zu-erledigen',
    vi.fn<typeof fetch>(async (path) =>
      path === '/api/auth/session'
        ? Response.json(loggedIn)
        : path === '/api/payments'
          ? Response.json(paymentList([item]))
          : Response.json(status),
    ),
  )
  const list = await screen.findByRole('region', { name: 'Zahlungen' })
  expect(
    await within(list).findByRole('link', { name: 'Frühere Zahlung' }),
  ).toHaveAttribute('href', '/zu-erledigen/3')
  expect(
    within(list).getByRole('link', { name: 'Brief dazu' }),
  ).toHaveAttribute('href', '/ablage/33')
})

it('lists all related paid payments and links their letters', async () => {
  const item: PaymentListItem = {
    ...listItem(7),
    dunningLevel: 1,
    relatedPaid: [
      {
        paymentId: 21,
        documentId: 31,
        status: 'bezahlt',
        amountCents: 100,
        paidCents: 100,
        currency: 'EUR',
        paidAt: '2026-10-10',
        settledAt: '2026-10-10 18:00:00',
      },
      {
        paymentId: 22,
        documentId: 32,
        status: 'bezahlt',
        amountCents: 300,
        paidCents: 200,
        currency: 'EUR',
        paidAt: '2026-10-12',
        settledAt: '2026-10-12 18:00:00',
      },
    ],
  }
  renderApp(
    '/zu-erledigen',
    vi.fn<typeof fetch>(async (path) =>
      path === '/api/auth/session'
        ? Response.json(loggedIn)
        : path === '/api/payments'
          ? Response.json(paymentList([item]))
          : Response.json(status),
    ),
  )
  const list = within(await screen.findByRole('region', { name: 'Zahlungen' }))
  const links = await list.findAllByRole('link', { name: 'Frühere Zahlung' })
  expect(links.map((link) => link.getAttribute('href'))).toEqual([
    '/zu-erledigen/21',
    '/zu-erledigen/22',
  ])
  expect(
    list
      .getAllByRole('link', { name: 'Brief dazu' })
      .map((link) => link.getAttribute('href')),
  ).toEqual(['/ablage/31', '/ablage/32'])
  expect(links[0]?.closest('li')).toHaveTextContent(
    '1,00 € bezahlt am 10.10.2026.',
  )
  expect(links[1]?.closest('li')).toHaveTextContent(
    '2,00 € bezahlt am 12.10.2026.',
  )
})

it('shows the billing hold and its actions instead of the key problem', async () => {
  renderApp('/status', respondWithSession(loggedIn), 0, {
    ...readySettings,
    analysisReady: true,
    analysisHold: { reason: 'billing', run: 2, retrying: false, revision: 0 },
    waitingDocuments: 2,
    activeProvider: 'anthropic',
    keyProblem: { code: 'billing', documents: 1 },
  })

  const notice = await screen.findByRole('alert')
  expect(within(notice).getByText('Analyse angehalten')).toBeVisible()
  expect(notice).toHaveTextContent(
    'Bei Anthropic (Claude) ist das Guthaben aufgebraucht',
  )
  expect(notice).toHaveTextContent('2 Briefe warten.')
  expect(
    within(notice).getByRole('link', { name: 'Zu den Einstellungen' }),
  ).toHaveAttribute('href', '/einstellungen/ki')
  expect(
    within(notice).getByRole('button', { name: 'Erneut versuchen' }),
  ).toBeEnabled()
  expect(
    screen.queryByText('Problem mit dem KI-Schlüssel'),
  ).not.toBeInTheDocument()
})

it('refuses the hold retry offline at once and never sends it later', async () => {
  const held: AiSettings = {
    ...readySettings,
    analysisHold: {
      reason: 'request_format',
      run: 7,
      retrying: false,
      revision: 0,
    },
    waitingDocuments: 1,
  }
  const settingsApi = vi.fn<typeof fetch>(async (path) =>
    path === '/api/settings/ai'
      ? Response.json(held)
      : new Response(null, { status: 404 }),
  )
  const user = renderApp(
    '/status',
    respondWithSession(loggedIn),
    0,
    settingsApi,
  )
  user.queryClient.setDefaultOptions(createQueryClient().getDefaultOptions())
  const notice = await screen.findByRole('alert')
  const retries = () =>
    settingsApi.mock.calls.filter(
      ([path]) => path === '/api/settings/ai/hold/retry',
    )

  onTestFinished(() => onlineManager.setOnline(true))
  act(() => onlineManager.setOnline(false))
  const retry = within(notice).getByRole('button', { name: 'Erneut versuchen' })
  await user.click(retry)

  expect(
    await within(notice).findByText(
      'Keine Verbindung. Es wurde nichts gespeichert. Versuch es noch einmal, wenn du wieder online bist.',
    ),
  ).toBeVisible()
  expect(retry).toBeEnabled()
  expect(retry).not.toHaveAttribute('aria-busy')
  await act(async () => onlineManager.setOnline(true))
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(retries()).toEqual([])
})

// A retry names the current hold and stays disabled until the server reports a different hold.
it('explains the rejected format and retries with CSRF protection while the hold stays', async () => {
  let held: AiSettings = {
    ...readySettings,
    analysisHold: {
      reason: 'request_format',
      run: 7,
      retrying: false,
      revision: 0,
    },
    waitingDocuments: 1,
  }
  const settingsApi = vi.fn<typeof fetch>(async (path, options) => {
    if (path === '/api/settings/ai') return Response.json(held)
    if (path === '/api/settings/ai/hold/retry' && options?.method === 'POST') {
      // Like the real server: the letter is queued, the hold stays until
      // the provider accepts it.
      held = {
        ...held,
        analysisHold: { ...held.analysisHold!, retrying: true },
      }
      return Response.json(held)
    }
    return new Response(null, { status: 404 })
  })
  const user = renderApp(
    '/status',
    respondWithSession(loggedIn),
    0,
    settingsApi,
  )

  const notice = await screen.findByRole('alert')
  expect(within(notice).getByText('Analyse angehalten')).toBeVisible()
  expect(notice).toHaveTextContent('lehnt die Anfragen von PostFuchs ab')
  expect(notice).toHaveTextContent('Ein Brief wartet.')

  await user.click(
    within(notice).getByRole('button', { name: 'Erneut versuchen' }),
  )
  const retryCalls = () =>
    settingsApi.mock.calls.filter(
      ([path]) => path === '/api/settings/ai/hold/retry',
    )
  const retries = retryCalls()
  expect(retries).toHaveLength(1)
  expect(retries[0]?.[1]?.method).toBe('POST')
  expect(JSON.parse(String(retries[0]?.[1]?.body))).toEqual({
    run: 7,
    revision: 0,
  })
  expect(new Headers(retries[0]?.[1]?.headers).get('x-csrf-token')).toBe(
    'test-token',
  )
  expect(
    await within(notice).findByText(
      'Ein Brief wird erneut geschickt. Klappt es, folgen die übrigen von selbst.',
    ),
  ).toBeVisible()
  const retry = within(notice).getByRole('button', { name: 'Erneut versuchen' })
  expect(retry).toBeDisabled()
  await user.click(retry)
  expect(retryCalls()).toHaveLength(1)

  held = {
    ...held,
    analysisHold: {
      reason: 'request_format',
      run: 8,
      retrying: false,
      revision: 0,
    },
  }
  await act(async () => {
    await user.queryClient.refetchQueries({
      queryKey: ['ai-settings'],
      exact: true,
    })
  })
  await waitFor(() => expect(retry).toBeEnabled())
  await user.click(retry)
  await waitFor(() => expect(retryCalls()).toHaveLength(2))
  const [path, options] = retryCalls()[1]!
  expect(path).toBe('/api/settings/ai/hold/retry')
  expect(options?.method).toBe('POST')
  expect(JSON.parse(String(options?.body))).toEqual({ run: 8, revision: 0 })
  expect(new Headers(options?.headers).get('x-csrf-token')).toBe('test-token')
  await waitFor(() => expect(retry).toBeDisabled())
})

it.each([
  [
    1,
    'Ein eingescannter Brief liegt schon im Papierkorb. Er wurde nicht doppelt abgelegt.',
  ],
  [
    2,
    '2 eingescannte Briefe liegen schon im Papierkorb. Sie wurden nicht doppelt abgelegt.',
  ],
])(
  'reports %i letters scanned again while in the trash',
  async (rescannedInTrash, message) => {
    renderApp(
      '/',
      respondWithSession(loggedIn, async () => Response.json(noPayments)),
      0,
      readySettings,
      {
        ...healthyIngestion,
        rescannedInTrash,
      },
    )
    const banner = within(
      await screen.findByRole('region', { name: 'Erneut eingescannte Briefe' }),
    )
    expect(banner.getByText(message)).toBeVisible()
    expect(
      banner.getByRole('link', { name: 'Zum Papierkorb' }),
    ).toHaveAttribute('href', '/papierkorb')
  },
)

describe('display names (#92)', () => {
  it('sends the optional display name with the first account', async () => {
    const fetchApi = respondWithSession(
      { ...loggedOut, setupRequired: true },
      async (path) =>
        path === '/api/auth/setup'
          ? Response.json({ ...owner, displayName: 'Zora Muster' })
          : Response.json(status),
    )
    const user = renderApp('/einrichten', fetchApi)
    await user.type(
      await screen.findByLabelText('Benutzername'),
      credentials.username,
    )
    await user.type(
      screen.getByLabelText('Anzeigename (freiwillig)'),
      '  Zora Muster  ',
    )
    await user.type(
      screen.getByLabelText('Passwort', { exact: true }),
      credentials.password,
    )
    await user.type(
      screen.getByLabelText('Passwort wiederholen'),
      credentials.password,
    )
    await user.type(
      screen.getByLabelText('Einrichtungscode'),
      'synthetic-first-account-setup-code',
    )
    await user.click(screen.getByRole('button', { name: 'Konto anlegen' }))
    expect(
      await screen.findByRole('heading', { name: 'Zu erledigen' }),
    ).toBeInTheDocument()
    expect(
      fetchApi.mock.calls.find(([path]) => path === '/api/auth/setup')?.[1]
        ?.body,
    ).toBe(
      '{"username":"Zora.Test","password":"synthetic-password","displayName":"Zora Muster","setupCode":"synthetic-first-account-setup-code"}',
    )
  })

  it('offers no display name on the login page', async () => {
    const fetchApi = respondWithSession(loggedOut)
    renderApp('/anmelden', fetchApi)
    expect(
      await screen.findByRole('heading', { name: 'Bei PostFuchs anmelden' }),
    ).toBeInTheDocument()
    expect(screen.queryByLabelText(/Anzeigename/u)).not.toBeInTheDocument()
  })

  it('adds an account with a display name and lists display and login name', async () => {
    let accounts: Account[] = [owner]
    const fetchApi = respondWithSession(loggedIn, async (path, options) => {
      if (path === '/api/accounts' && options?.method === 'POST') {
        if (
          options.body !==
          '{"username":"Anton.Test","password":"synthetic-password","displayName":"Anton Muster","currentPassword":"synthetic-current-password"}'
        )
          return Response.json({ message: 'Falsche Anfrage' }, { status: 400 })
        const added = { ...second, displayName: 'Anton Muster' }
        accounts = [...accounts, added]
        return Response.json(added, { status: 201 })
      }
      if (path === '/api/accounts')
        return Response.json(savedAccounts(accounts))
      return Response.json({ message: 'Unerwartet' }, { status: 500 })
    })
    const user = renderApp('/konten', fetchApi)
    expect(await screen.findByText('du')).toBeInTheDocument()
    const addForm = within(
      screen.getByRole('button', { name: 'Konto anlegen' }).closest('form')!,
    )
    await user.type(addForm.getByLabelText('Benutzername'), 'Anton.Test')
    await user.type(
      addForm.getByLabelText('Anzeigename (freiwillig)'),
      'Anton Muster',
    )
    await user.type(
      addForm.getByLabelText('Passwort', { exact: true }),
      credentials.password,
    )
    await user.type(
      addForm.getByLabelText('Passwort wiederholen'),
      credentials.password,
    )
    await user.type(
      addForm.getByLabelText('Dein aktuelles Passwort'),
      'synthetic-current-password',
    )
    await user.click(addForm.getByRole('button', { name: 'Konto anlegen' }))
    expect(await screen.findByText('Anton Muster')).toBeInTheDocument()
    expect(screen.getByText('Benutzername: anton.test')).toBeInTheDocument()
    expect(
      screen.getByRole('button', {
        name: 'Entfernen: Anton Muster (Benutzername anton.test)',
      }),
    ).toBeInTheDocument()
  })

  it('changes the own display name and reloads what names the account', async () => {
    let accounts: Account[] = [owner, second]
    // Like the server: the session names the account as it is now.
    const fetchApi = vi.fn<typeof fetch>(async (path, options) => {
      if (path === '/api/auth/session')
        return Response.json({ ...loggedIn, account: accounts[0] })
      if (path === '/api/account/display-name' && options?.method === 'PUT') {
        if (options.body !== '{"displayName":"Zora Muster"}')
          return Response.json({ message: 'Falsche Anfrage' }, { status: 400 })
        const renamed = { ...owner, displayName: 'Zora Muster' }
        accounts = [renamed, second]
        return Response.json(renamed)
      }
      if (path === '/api/accounts')
        return Response.json(savedAccounts(accounts))
      return Response.json({ message: 'Unerwartet' }, { status: 500 })
    })
    const user = renderApp('/konten', fetchApi)
    const field = await screen.findByLabelText('Anzeigename')
    expect(field).toHaveValue('Zora.Test')
    expect(
      screen.getByText(/bleibt es bei deinem Benutzernamen „zora\.test“/u),
    ).toBeInTheDocument()

    await user.clear(field)
    await user.type(field, '   ')
    await user.click(
      screen.getByRole('button', { name: 'Anzeigenamen speichern' }),
    )
    expect(
      await screen.findByText('Bitte gib einen Anzeigenamen ein.'),
    ).toBeInTheDocument()
    expect(
      fetchApi.mock.calls.some(
        ([path]) => path === '/api/account/display-name',
      ),
    ).toBe(false)

    await user.clear(field)
    await user.type(field, ' Zora Muster ')
    await user.click(
      screen.getByRole('button', { name: 'Anzeigenamen speichern' }),
    )
    expect(
      await screen.findByText('Dein Anzeigename wurde gespeichert.'),
    ).toBeInTheDocument()
    expect(field).toHaveValue('Zora Muster')
    // The account list loads anew and shows the new name.
    expect(
      await screen.findByRole('button', {
        name: 'Entfernen: Zora Muster (Benutzername zora.test)',
      }),
    ).toBeInTheDocument()
    expect(
      screen.queryByText('Bitte gib einen Anzeigenamen ein.'),
    ).not.toBeInTheDocument()
  })

  it('follows a name changed in another tab until the person types', async () => {
    let current: Account = owner
    const fetchApi = vi.fn<typeof fetch>(async (path) =>
      path === '/api/auth/session'
        ? Response.json({ ...loggedIn, account: current })
        : Response.json(savedAccounts([current])),
    )
    const user = renderApp('/konten', fetchApi)
    const field = await screen.findByLabelText('Anzeigename')
    expect(field).toHaveValue('Zora.Test')

    // Another tab saves a new name; this tab reloads its session.
    current = { ...owner, displayName: 'Zora aus Tab B' }
    await user.queryClient.invalidateQueries({ queryKey: ['session'] })
    await waitFor(() => expect(field).toHaveValue('Zora aus Tab B'))

    // Once the person types, a reload leaves the input alone.
    await user.clear(field)
    await user.type(field, 'Zora Entwurf')
    current = { ...owner, displayName: 'Zora aus Tab C' }
    await user.queryClient.invalidateQueries({ queryKey: ['session'] })
    expect(field).toHaveValue('Zora Entwurf')
  })

  it('shows the server message when the name cannot be saved', async () => {
    const fetchApi = respondWithSession(loggedIn, async (path) =>
      path === '/api/account/display-name'
        ? Response.json(
            { message: 'Bitte überprüfe deine Eingaben.' },
            { status: 400 },
          )
        : Response.json(savedAccounts([owner])),
    )
    const user = renderApp('/konten', fetchApi)
    const field = await screen.findByLabelText('Anzeigename')
    await user.clear(field)
    await user.type(field, 'Zora Muster')
    await user.click(
      screen.getByRole('button', { name: 'Anzeigenamen speichern' }),
    )
    expect(
      await screen.findByText('Bitte überprüfe deine Eingaben.'),
    ).toBeInTheDocument()
    expect(
      screen.queryByText('Dein Anzeigename wurde gespeichert.'),
    ).not.toBeInTheDocument()
    // The input stays for another try, and the form is free again.
    expect(field).toHaveValue('Zora Muster')
    expect(
      screen.getByRole('button', { name: 'Anzeigenamen speichern' }),
    ).toBeEnabled()
    expect(
      within(screen.getByRole('main')).getByText('Zora.Test'),
    ).toBeInTheDocument()
  })
})

it('T: warns in the settlement dialog about an earlier payment marked as nothing to pay', async () => {
  const item: PaymentListItem = {
    ...listItem(7),
    duplicates: [
      {
        paymentId: 41,
        documentId: 51,
        status: 'nicht_zu_bezahlen',
        amountCents: 25000,
        paidCents: 25000,
        currency: 'EUR',
        paidAt: null,
        settledAt: '2025-10-01 10:00:00.000',
      },
    ],
  }
  const user = renderApp(
    '/zu-erledigen',
    vi.fn<typeof fetch>(async (path) =>
      path === '/api/auth/session'
        ? Response.json(loggedIn)
        : path === '/api/payments'
          ? Response.json(paymentList([item]))
          : Response.json(status),
    ),
  )

  await user.click(
    await screen.findByRole('checkbox', { name: /Empfänger 7/u }),
  )
  const selection = screen.getByRole('group', { name: 'Auswahl' })
  await user.click(within(selection).getByRole('button', { name: 'Bezahlt …' }))

  const dialog = within(await screen.findByRole('dialog'))
  const warning = within(dialog.getByRole('alert'))
  expect(warning.getByText('Vielleicht schon bezahlt')).toBeVisible()
  expect(warning.getByRole('listitem')).toHaveTextContent(
    'als „nicht zu bezahlen“ markiert',
  )
  expect(
    warning.getByRole('link', { name: 'Frühere Zahlung' }),
  ).toHaveAttribute('href', '/zu-erledigen/41')
})

it('shows the GiroCode for a new bank account only after the user confirmed it (#19)', async () => {
  // Invented invoice: the sender used DE89… so far, this letter names DE02….
  let detail: PaymentDetail = {
    ...listItem(5),
    amountCents: 4999,
    payableCents: 4999,
    recipient: 'Muster Wasser GmbH',
    sender: { id: 3, name: 'Muster Wasser GmbH' },
    ibanWarning: {
      senderId: 3,
      trustedIbans: ['DE89370400440532013000'],
      enteredByHand: false,
    },
    origin: 'ai',
    userFields: [],
    letterInvoiceNumber: null,
    crossedHint: null,
    crossedOpened: false,
    principalCents: null,
    iban: 'DE02120300000000202051',
    invalidIban: null,
    referenceText: 'RE-88',
    // Even fields marked uncertain must not open the GiroCode by "Geprüft".
    uncertain: ['amount'],
    creditor: null,
  }
  const confirmed: unknown[] = []
  const user = renderApp(
    '/zu-erledigen/5',
    respondWithSession(loggedIn, async (path, options) => {
      if (path === '/api/payments/5') return Response.json(detail)
      if (path === '/api/senders/3/ibans' && options?.method === 'POST') {
        confirmed.push(JSON.parse(String(options.body)))
        detail = { ...detail, ibanWarning: null }
        return Response.json({})
      }
      return Response.json({ message: 'Nicht gefunden.' }, { status: 404 })
    }),
  )
  const warning = await screen.findByRole('alert', {
    name: 'Neue Bankverbindung',
  })
  expect(warning).toHaveTextContent('Neue Bankverbindung – bitte prüfen')
  expect(warning).toHaveTextContent(
    'Muster Wasser GmbH nennt hier die IBAN DE02 1203 0000 0000 2020 51. Bisher kennt PostFuchs von diesem Absender DE89 3704 0044 0532 0130 00.',
  )
  const region = screen.getByRole('region', { name: 'GiroCode' })
  expect(region).toHaveTextContent(
    'Erst wenn du die neue Bankverbindung oben bestätigt hast.',
  )
  expect(
    within(region).queryByRole('button', { name: 'Geprüft, GiroCode zeigen' }),
  ).toBeNull()
  expect(
    within(region).queryByRole('img', { name: 'GiroCode für die Banking-App' }),
  ).toBeNull()
  expect(screen.getByText('neu, nicht bestätigt')).toBeInTheDocument()
  // No copying the account past the warning either.
  expect(screen.queryByRole('button', { name: 'IBAN kopieren' })).toBeNull()

  await user.click(
    within(warning).getByRole('button', {
      name: 'Bankverbindung bestätigen …',
    }),
  )
  // Nothing is sent before the explicit "yes".
  expect(confirmed).toEqual([])
  await user.click(
    within(warning).getByRole('button', {
      name: 'Ja, geprüft – Bankverbindung stimmt',
    }),
  )
  await waitFor(() =>
    expect(
      screen.queryByRole('alert', { name: 'Neue Bankverbindung' }),
    ).toBeNull(),
  )
  expect(confirmed).toEqual([{ iban: 'DE02120300000000202051' }])
  expect(
    await screen.findByRole('button', { name: 'IBAN kopieren' }),
  ).toBeInTheDocument()
  // The uncertain amount still asks for the usual check.
  await user.click(
    await within(region).findByRole('button', {
      name: 'Geprüft, GiroCode zeigen',
    }),
  )
  expect(
    scan(
      within(region).getByRole('img', { name: 'GiroCode für die Banking-App' }),
    ),
  ).toBe(
    'BCD\n002\n1\nSCT\n\nMuster Wasser GmbH\nDE02120300000000202051\nEUR49.99\n\n\nRE-88',
  )
})

it('hides the GiroCode while a payment is loaded anew (#19)', async () => {
  // Invented invoice whose account is trusted at first.
  const detail: PaymentDetail = {
    ...listItem(6),
    amountCents: 2500,
    payableCents: 2500,
    recipient: 'Muster Strom GmbH',
    sender: { id: 4, name: 'Muster Strom GmbH' },
    origin: 'ai',
    userFields: [],
    letterInvoiceNumber: null,
    crossedHint: null,
    crossedOpened: false,
    principalCents: null,
    iban: 'DE89370400440532013000',
    invalidIban: null,
    referenceText: 'RE-12',
    uncertain: [],
    creditor: null,
  }
  let release: (() => void) | undefined
  let held = false
  const user = renderApp(
    '/zu-erledigen/6',
    respondWithSession(loggedIn, async (path) => {
      if (path === '/api/payments/6') {
        if (held) {
          await new Promise<void>((resolve) => {
            release = resolve
          })
          // The confirmation was withdrawn meanwhile.
          return Response.json({
            ...detail,
            ibanWarning: {
              senderId: 4,
              trustedIbans: [],
              enteredByHand: false,
            },
          })
        }
        return Response.json(detail)
      }
      return Response.json({ message: 'Nicht gefunden.' }, { status: 404 })
    }),
  )
  const region = await screen.findByRole('region', { name: 'GiroCode' })
  expect(
    await within(region).findByRole('img', {
      name: 'GiroCode für die Banking-App',
    }),
  ).toBeInTheDocument()

  held = true
  void user.queryClient.invalidateQueries({ queryKey: ['payments'] })
  expect(
    await within(region).findByText('Die Angaben werden gerade geprüft …'),
  ).toBeInTheDocument()
  expect(
    within(region).queryByRole('img', { name: 'GiroCode für die Banking-App' }),
  ).toBeNull()
  expect(screen.queryByRole('button', { name: 'IBAN kopieren' })).toBeNull()

  release!()
  expect(
    await within(region).findByText(
      'Erst wenn du die neue Bankverbindung oben bestätigt hast.',
    ),
  ).toBeInTheDocument()
  expect(
    within(region).queryByRole('img', { name: 'GiroCode für die Banking-App' }),
  ).toBeNull()
})

it('shows no GiroCode after a failed reload of the payment (#19)', async () => {
  const detail: PaymentDetail = {
    ...listItem(7),
    amountCents: 3300,
    payableCents: 3300,
    recipient: 'Muster Gas GmbH',
    sender: { id: 5, name: 'Muster Gas GmbH' },
    origin: 'ai',
    userFields: [],
    letterInvoiceNumber: null,
    crossedHint: null,
    crossedOpened: false,
    principalCents: null,
    iban: 'DE89370400440532013000',
    invalidIban: null,
    referenceText: 'RE-33',
    uncertain: [],
    creditor: null,
  }
  let failing = false
  const user = renderApp(
    '/zu-erledigen/7',
    respondWithSession(loggedIn, async (path) => {
      if (path === '/api/payments/7')
        return failing
          ? Response.json({ message: 'Serverfehler.' }, { status: 500 })
          : Response.json(detail)
      return Response.json({ message: 'Nicht gefunden.' }, { status: 404 })
    }),
  )
  const region = await screen.findByRole('region', { name: 'GiroCode' })
  expect(
    await within(region).findByRole('img', {
      name: 'GiroCode für die Banking-App',
    }),
  ).toBeInTheDocument()

  failing = true
  await user.queryClient.invalidateQueries({ queryKey: ['payments'] })
  expect(await screen.findByText('Serverfehler.')).toBeInTheDocument()
  expect(
    screen.queryByRole('img', { name: 'GiroCode für die Banking-App' }),
  ).toBeNull()
  expect(screen.queryByRole('button', { name: 'IBAN kopieren' })).toBeNull()
})

it.each([
  {
    path: '/anmelden',
    endpoint: '/api/auth/login',
    button: 'Anmelden',
    setupRequired: false,
  },
  {
    path: '/einrichten',
    endpoint: '/api/auth/setup',
    button: 'Konto anlegen',
    setupRequired: true,
  },
])(
  'refuses $path offline without queuing a credential request',
  async ({ path, endpoint, button, setupRequired }) => {
    const fetchApi = respondWithSession({ ...loggedOut, setupRequired })
    const user = renderApp(path, fetchApi)
    await user.type(
      await screen.findByLabelText('Benutzername'),
      credentials.username,
    )
    await user.type(
      screen.getByLabelText('Passwort', { exact: true }),
      credentials.password,
    )
    if (setupRequired) {
      await user.type(
        screen.getByLabelText('Passwort wiederholen'),
        credentials.password,
      )
      await user.type(
        screen.getByLabelText('Einrichtungscode'),
        'synthetic-first-account-setup-code',
      )
    }
    const submit = screen.getByRole('button', { name: button })
    const writes = () => fetchApi.mock.calls.filter(([url]) => url === endpoint)

    onTestFinished(() => onlineManager.setOnline(true))
    act(() => onlineManager.setOnline(false))
    await user.click(submit)

    expect(
      await screen.findByText(
        'Keine Verbindung. Versuch es noch einmal, wenn du wieder online bist.',
      ),
    ).toBeVisible()
    expect(submit).toBeEnabled()
    expect(writes()).toEqual([])
    await act(async () => onlineManager.setOnline(true))
    expect(writes()).toEqual([])
  },
)

it('uses the password form message if the connection drops during a session reload', async () => {
  const server = slowSessionServer(loggedOut, () => undefined)
  const user = renderApp('/anmelden', server.fetchApi)
  const button = await screen.findByRole('button', { name: 'Anmelden' })
  server.holdSessionReloads()
  void user.queryClient.invalidateQueries({ queryKey: ['session'] })
  await waitFor(() => expect(server.sessionReloads()).toBe(2))
  await submitLogin(user)
  await waitFor(() => expect(button).toHaveAttribute('aria-busy', 'true'))

  onTestFinished(() => onlineManager.setOnline(true))
  act(() => onlineManager.setOnline(false))
  server.releaseSessionReloads()

  expect(
    await screen.findByText(
      'Keine Verbindung. Versuch es noch einmal, wenn du wieder online bist.',
    ),
  ).toBeVisible()
  expect(button).toBeEnabled()
  expect(server.writes).toEqual([])
  await act(async () => onlineManager.setOnline(true))
  expect(server.writes).toEqual([])
})

it('refuses to sign out offline and never sends the sign-out later', async () => {
  const fetchApi = respondWithSession(loggedIn, async () =>
    Response.json(status),
  )
  const user = renderApp('/', fetchApi)
  user.queryClient.setDefaultOptions(createQueryClient().getDefaultOptions())
  const logout = await screen.findByRole('button', { name: 'Abmelden' })
  const writes = () =>
    fetchApi.mock.calls.filter(([path]) => path === '/api/auth/logout')

  onTestFinished(() => onlineManager.setOnline(true))
  act(() => onlineManager.setOnline(false))
  await user.click(logout)

  expect(
    await screen.findByText(
      'Keine Verbindung. Die Abmeldung wurde nicht gesendet.',
    ),
  ).toBeVisible()
  expect(logout).toBeEnabled()
  await act(async () => onlineManager.setOnline(true))
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(writes()).toEqual([])
})

it('shows the running sign-out button until the answer', async () => {
  const reply = Promise.withResolvers<Response>()
  const fetchApi = respondWithSession(loggedIn, async (path) =>
    path === '/api/auth/logout' ? reply.promise : Response.json(status),
  )
  const user = renderApp('/', fetchApi)
  const logout = await screen.findByRole('button', { name: 'Abmelden' })
  await user.click(logout)

  await waitFor(() => expect(logout).toHaveAttribute('aria-busy', 'true'))
  expect(logout).toBeDisabled()
  expect(screen.getByText('Wird abgemeldet …')).toBeInTheDocument()
  reply.resolve(
    Response.json({ message: 'Abmelden fehlgeschlagen.' }, { status: 500 }),
  )
  expect(await screen.findByText('Abmelden fehlgeschlagen.')).toBeVisible()
  expect(logout).toBeEnabled()
  expect(logout).not.toHaveAttribute('aria-busy')
})

it('clears the filing basket when sign-out succeeds', async () => {
  const key = 'postfuchs.ablage.korb'
  const saved = '{"accountId":1,"ids":[8,3]}'
  sessionStorage.setItem(key, saved)
  onTestFinished(() => sessionStorage.removeItem(key))

  const reply = Promise.withResolvers<Response>()
  const fetchApi = respondWithSession(loggedIn, async (path) =>
    path === '/api/auth/logout' ? reply.promise : Response.json(status),
  )
  const user = renderApp('/', fetchApi)
  await user.click(await screen.findByRole('button', { name: 'Abmelden' }))
  expect(sessionStorage.getItem(key)).toBe(saved)
  reply.resolve(new Response(null, { status: 204 }))
  expect(
    await screen.findByRole('heading', { name: 'Bei PostFuchs anmelden' }),
  ).toBeVisible()
  expect(sessionStorage.getItem(key)).toBeNull()
})

it('clears the filing basket when a 401 ends the page', async () => {
  const key = 'postfuchs.ablage.korb'
  sessionStorage.setItem(key, '{"accountId":1,"ids":[8,3]}')
  onTestFinished(() => sessionStorage.removeItem(key))
  let reachable = true
  const fetchApi = vi.fn<typeof fetch>(async (path) => {
    if (path === '/api/auth/session') {
      if (!reachable) throw new TypeError('Network error')
      return Response.json(loggedIn)
    }
    reachable = false
    return Response.json({ message: 'Bitte melde dich an.' }, { status: 401 })
  })
  renderApp('/konten', fetchApi)
  expect(
    await screen.findByRole('heading', { name: 'Bei PostFuchs anmelden' }),
  ).toBeInTheDocument()
  expect(sessionStorage.getItem(key)).toBeNull()
})

it('clears the filing basket when another tab signs out', async () => {
  const key = 'postfuchs.ablage.korb'
  sessionStorage.setItem(key, '{"accountId":1,"ids":[8,3]}')
  onTestFinished(() => sessionStorage.removeItem(key))
  vi.stubGlobal('BroadcastChannel', undefined)
  const refresh = Promise.withResolvers<Response>()
  let loaded = false
  const fetchApi = vi.fn<typeof fetch>(async (path) => {
    if (path !== '/api/auth/session')
      return Response.json(savedAccounts([owner]))
    if (loaded) return refresh.promise
    loaded = true
    return Response.json(loggedIn, {
      headers: {
        'x-postfuchs-session-generation':
          'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      },
    })
  })
  renderApp('/einstellungen/konten', fetchApi, Infinity)
  expect(await screen.findByText('du', { exact: true })).toBeVisible()
  try {
    expect(sessionStorage.getItem(key)).toBe('{"accountId":1,"ids":[8,3]}')
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: 'postfuchs:session',
        newValue: 'signed-out',
      }),
    )
    expect(
      await screen.findByRole('heading', { name: 'Bei PostFuchs anmelden' }),
    ).toBeVisible()
    expect(sessionStorage.getItem(key)).toBeNull()
  } finally {
    refresh.resolve(Response.json(loggedOut))
  }
})

it('clears the filing basket when the page loads without a session', async () => {
  const key = 'postfuchs.ablage.korb'
  // Left from a session that ran out while the tab was closed.
  sessionStorage.setItem(key, '{"accountId":1,"ids":[8,3]}')
  onTestFinished(() => sessionStorage.removeItem(key))
  renderApp('/ablage', respondWithSession(loggedOut))
  expect(
    await screen.findByRole('heading', { name: 'Bei PostFuchs anmelden' }),
  ).toBeVisible()
  expect(sessionStorage.getItem(key)).toBeNull()
})
