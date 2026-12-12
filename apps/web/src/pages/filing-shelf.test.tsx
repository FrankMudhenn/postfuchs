import '@testing-library/jest-dom/vitest'
import type { DocumentListItem, Folder } from '@postfuchs/shared'
import {
  focusManager,
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query'
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, useLocation, useNavigate } from 'react-router'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { SaveNoticeProvider } from '@/components/save-notice'
import { sessionKey } from '@/lib/api'
import { FilingPage } from './filing'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  localStorage.clear()
  sessionStorage.clear()
})

const haus: Folder = {
  id: 7,
  name: 'Haus',
  color: 'gruen',
  aiFiling: false,
  letterCount: 2,
  position: 1,
  years: [
    { year: '2026', letterCount: 1 },
    { year: '2024', letterCount: 1 },
  ],
}

function letter(
  id: number,
  summary: string,
  letterDate: string,
): DocumentListItem {
  return {
    id,
    sender: null,
    originalFileName: 'erfunden.pdf',
    letterDate,
    receivedAt: '2026-11-28T10:00:00Z',
    docType: 'info',
    summary,
    tags: [],
    folders: [],
    status: 'fertig',
    source: 'scan',
    legacy: false,
    qualityWarning: null,
    caseId: null,
    openPaymentId: null,
    openTaskId: null,
    openTaskDocumentId: null,
    letterState: null,
  }
}

function renderShelf({
  initialPath = '/ablage',
  wide = true,
  folders = [],
  respond,
}: {
  initialPath?: string
  wide?: boolean
  folders?: Folder[]
  respond?: (
    path: string,
    init?: RequestInit,
  ) => Response | Promise<Response> | undefined
} = {}) {
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const path = String(input)
    const response = respond?.(path, init)
    if (response) return response
    switch (path) {
      case '/api/folders':
        return Response.json({
          setUp: true,
          folders,
          unfiled: {
            letterCount: 1,
            years: [{ year: '2025', letterCount: 1 }],
          },
          all:
            folders.length > 0
              ? {
                  letterCount: 3,
                  years: [
                    { year: '2026', letterCount: 1 },
                    { year: '2025', letterCount: 1 },
                    { year: '2024', letterCount: 1 },
                  ],
                }
              : { letterCount: 1, years: [{ year: '2025', letterCount: 1 }] },
        })
      case '/api/documents/filters':
        return Response.json({
          senders: [],
          tags: [],
          years: ['2026', '2025', '2024'],
          cases: [],
        })
      case '/api/ingestion':
        return Response.json({
          working: true,
          legacyFolder: false,
          lastIngestedAt: null,
          problems: [],
          moreProblems: 0,
          rescannedInTrash: 0,
        })
      case '/api/contracts':
        return Response.json({ items: [] })
      case '/api/senders':
        return Response.json({ items: [], suggestionCount: 0 })
      case '/api/documents/selection?ids=7':
        return Response.json({
          items: [
            {
              ...letter(7, 'Erfundene Ablesung', '2026-03-01'),
              analysisRevision: 0,
            },
          ],
        })
      case '/api/documents/selection?ids=2':
        return Response.json({
          items: [
            {
              ...letter(2, 'Alte Ablesung', '2018-02-01'),
              analysisRevision: 0,
            },
          ],
        })
      case '/api/documents/selection?ids=72':
        return Response.json({
          items: [
            {
              ...letter(72, 'Erfundene Ablesung', '2025-03-01'),
              analysisRevision: 0,
            },
          ],
        })
      default:
        if (path.startsWith('/api/documents?'))
          return Response.json({
            items: [],
            total: 0,
            page: 1,
            pageSize: 50,
            pageCount: 1,
            refresh: null,
          })
        throw new Error(`Unexpected request: ${init?.method} ${path}`)
    }
  })
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('matchMedia', () => ({
    matches: wide,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }))
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  client.setQueryData(sessionKey, {
    account: { id: 7 },
    generation: 'sitzung-1',
  })
  const { container } = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialPath]}>
        <SaveNoticeProvider>
          <FilingPage />
        </SaveNoticeProvider>
        <Address />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return {
    container,
    user: userEvent.setup(),
    requests: () =>
      fetchMock.mock.calls
        .map(([url]) => String(url))
        .filter((url) => /^\/api\/documents(?:\?|$)/u.test(url)),
    writes: () =>
      fetchMock.mock.calls.flatMap(([path, init]) =>
        init?.method !== 'GET'
          ? [
              [
                init?.method,
                path,
                init?.body
                  ? (JSON.parse(String(init.body)) as unknown)
                  : undefined,
              ],
            ]
          : [],
      ),
  }
}

it('shows the empty filing illustration even when a search is active', async () => {
  const { container } = renderShelf({
    initialPath: '/ablage?ordner=alle&q=Rechnung',
    respond(path) {
      if (path === '/api/folders')
        return Response.json({
          setUp: true,
          folders: [],
          unfiled: { letterCount: 0, years: [] },
          all: { letterCount: 0, years: [] },
        })
    },
  })

  expect(await screen.findByText('Noch keine Briefe.')).toBeVisible()
  expect(container.querySelector('img[src*="no-letters"]')).toHaveAttribute(
    'alt',
    '',
  )
  expect(container.querySelector('img[src*="no-results"]')).toBeNull()
  expect(screen.queryByText('Keine passenden Briefe gefunden.')).toBeNull()
})

it.each([
  '/ablage?ordner=alle&q=Rechnung',
  '/ablage?ordner=alle&quelle=privat',
])(
  'shows the no-results illustration for %s in a non-empty filing',
  async (initialPath) => {
    const { container } = renderShelf({ initialPath })
    expect(
      await screen.findByText('Keine passenden Briefe gefunden.'),
    ).toBeVisible()
    expect(container.querySelector('img[src*="no-results"]')).toHaveAttribute(
      'alt',
      '',
    )
    expect(container.querySelector('img[src*="no-letters"]')).toBeNull()
    expect(screen.queryByText('Noch keine Briefe.')).toBeNull()
  },
)

it('keeps an empty folder in the selected year without an illustration or message', async () => {
  const { container } = renderShelf({
    initialPath: '/ablage?ordner=7&jahr=2025',
    folders: [haus],
  })

  const letters = within(screen.getByRole('region', { name: 'Briefe' }))
  expect(await letters.findByRole('heading', { name: 'Haus' })).toBeVisible()
  expect(await letters.findByText('2025 · 0 Briefe')).toBeVisible()
  expect(letters.queryByText('Noch keine Briefe.')).toBeNull()
  expect(letters.queryByText('Keine passenden Briefe gefunden.')).toBeNull()
  expect(container.querySelector('img[src*="no-letters"]')).toBeNull()
  expect(container.querySelector('img[src*="no-results"]')).toBeNull()
})

it('shows no-results for a search when the shelf data is unavailable', async () => {
  const { container } = renderShelf({
    initialPath: '/ablage?ordner=alle&q=Rechnung',
    respond(path) {
      if (path === '/api/folders') return new Response(null, { status: 503 })
    },
  })

  expect(
    await screen.findByText('Keine passenden Briefe gefunden.'),
  ).toBeVisible()
  expect(container.querySelector('img[src*="no-results"]')).toHaveAttribute(
    'alt',
    '',
  )
  expect(container.querySelector('img[src*="no-letters"]')).toBeNull()
})

it('waits for the letters and omits the empty state if loading fails', async () => {
  const list = Promise.withResolvers<Response>()
  const { container } = renderShelf({
    initialPath: '/ablage?ordner=alle&q=Rechnung',
    respond(path) {
      if (path === '/api/folders')
        return Response.json({
          setUp: true,
          folders: [],
          unfiled: { letterCount: 0, years: [] },
          all: { letterCount: 0, years: [] },
        })
      if (path === '/api/documents?q=Rechnung&seite=1&groesse=50')
        return list.promise
    },
  })

  expect(
    await screen.findByRole('link', { name: 'Alle Briefe, 0 Briefe' }),
  ).toBeVisible()
  expect(screen.getByText('Briefe werden geladen …')).toBeVisible()
  expect(
    container.querySelector('img[src*="no-letters"], img[src*="no-results"]'),
  ).toBeNull()

  list.resolve(
    Response.json(
      { message: 'Testfehler beim Laden der Briefe.' },
      { status: 503 },
    ),
  )
  expect(
    await screen.findByText('Testfehler beim Laden der Briefe.'),
  ).toBeVisible()
  expect(
    container.querySelector('img[src*="no-letters"], img[src*="no-results"]'),
  ).toBeNull()
})

function Address() {
  const { pathname, search } = useLocation()
  const navigate = useNavigate()
  return (
    <>
      <output data-testid="address">
        {pathname}
        {search}
      </output>
      <button onClick={() => void navigate('/ablage')}>Ablage öffnen</button>
      <button onClick={() => void navigate(-1)}>Zurück</button>
    </>
  )
}

it('shows five upright spines, counts the selected year and keeps an empty spine visible', async () => {
  const folders: Folder[] = [
    {
      ...haus,
      id: 7,
      name: 'Versicherungen',
      letterCount: 9,
      years: [
        { year: '2026', letterCount: 8 },
        { year: '2024', letterCount: 1 },
      ],
    },
    {
      ...haus,
      id: 8,
      name: 'Auto',
      letterCount: 1,
      years: [{ year: '2024', letterCount: 1 }],
    },
    { ...haus, id: 9, name: 'Garten' },
    { ...haus, id: 10, name: 'Wohnung' },
    { ...haus, id: 11, name: 'Steuer' },
  ]
  const { user, requests } = renderShelf({
    initialPath: '/ablage?ordner=7&jahr=2026',
    folders,
    respond(path) {
      if (path === '/api/folders')
        return Response.json({
          setUp: true,
          folders,
          unfiled: {
            letterCount: 1,
            years: [{ year: '2026', letterCount: 1 }],
          },
          all: {
            letterCount: 17,
            years: [
              { year: '2024', letterCount: 5 },
              { year: '2026', letterCount: 12 },
            ],
          },
        })
      if (path === '/api/documents?ordner=7&jahr=2026&seite=1&groesse=50')
        return Response.json({
          items: [letter(7, 'Neue Ablesung', '2026-03-01')],
          total: 8,
          page: 1,
          pageSize: 50,
          pageCount: 1,
          refresh: null,
        })
    },
  })
  const group = within(
    await screen.findByRole('group', { name: 'Ordner im Regal' }),
  )
  expect(group.getAllByRole('link')).toHaveLength(5)
  expect(
    group
      .getAllByRole('list')
      .map((board) => within(board).getAllByRole('link').length),
  ).toEqual([4, 1])
  const selected = group.getByRole('link', {
    name: 'Versicherungen, 8 Briefe in 2026',
  })
  expect(selected).toHaveAttribute('aria-current', 'page')
  expect(selected).toHaveAttribute('title', 'Versicherungen')
  const name = within(selected).getByText('Versicherungen')
  expect(name).toHaveAttribute('lang', 'de')
  expect(name.parentElement).toHaveTextContent('2026')
  expect(within(selected).getByText('8', { exact: true })).toBeVisible()
  const empty = group.getByRole('link', { name: 'Auto, 0 Briefe in 2026' })
  expect(within(empty).getByText('0', { exact: true })).toBeVisible()
  expect(empty).not.toHaveAttribute('aria-current')
  const list = within(screen.getByRole('region', { name: 'Briefe' }))
  expect(list.getByRole('heading', { name: 'Versicherungen' })).toBeVisible()
  expect(await list.findByText('2026 · 8 Briefe')).toBeVisible()
  expect(
    screen.getByRole('heading', { name: 'Ablage', level: 1 }),
  ).toBeVisible()
  const loose = screen.getByRole('link', {
    name: 'Lose Blätter, 1 Brief in 2026',
  })
  expect(loose).toHaveTextContent('1 Brief')
  await user.click(loose)
  expect(loose).toHaveAttribute('aria-current', 'page')
  expect(screen.getByTestId('address')).toHaveTextContent(
    '/ablage?ordner=ohne&jahr=2026',
  )
  expect(
    screen.queryByRole('button', { name: 'Ordner bearbeiten' }),
  ).not.toBeInTheDocument()
  expect(requests()).toContain(
    '/api/documents?ordner=ohne&jahr=2026&seite=1&groesse=50',
  )
})

it('skips empty years, returns to all years and remembers only the chosen tray', async () => {
  const { user } = renderShelf({
    initialPath: '/ablage?ordner=7&jahr=2026',
    folders: [haus],
    respond(path) {
      if (path === '/api/folders')
        return Response.json({
          setUp: true,
          folders: [haus],
          unfiled: { letterCount: 0, years: [] },
          all: {
            letterCount: 2,
            years: [
              { year: '2026', letterCount: 1 },
              { year: '2024', letterCount: 1 },
            ],
          },
        })
    },
  })
  const previous = await screen.findByRole('button', {
    name: 'Vorheriges Jahr',
  })
  const next = screen.getByRole('button', { name: 'Nächstes Jahr' })
  expect(next).toBeDisabled()
  await user.click(previous)
  expect(screen.getByTestId('address')).toHaveTextContent(
    '/ablage?ordner=7&jahr=2024',
  )
  expect(previous).toBeDisabled()
  await user.click(next)
  expect(screen.getByTestId('address')).toHaveTextContent(
    '/ablage?ordner=7&jahr=2026',
  )
  const allYears = screen.getByRole('button', { name: 'Alle Jahre' })
  await user.click(allYears)
  expect(screen.getByTestId('address')).toHaveTextContent(
    /^\/ablage\?ordner=7$/u,
  )
  expect(allYears).toHaveAttribute('aria-pressed', 'true')
  await user.click(previous)
  expect(screen.getByTestId('address')).toHaveTextContent(
    '/ablage?ordner=7&jahr=2026',
  )
  await user.click(
    screen.getByRole('link', { name: 'Alle Briefe, 1 Brief in 2026' }),
  )
  await user.click(previous)
  expect(screen.getByTestId('address')).toHaveTextContent(
    /^\/ablage\?ordner=alle&jahr=2024$/u,
  )
  await user.click(screen.getByRole('button', { name: 'Ablage öffnen' }))
  expect(screen.getByTestId('address')).toHaveTextContent(
    /^\/ablage\?ordner=alle$/u,
  )
  expect(localStorage.getItem('postfuchs.ablage.jahr')).toBeNull()
})

it('filters forty lying spines by their names', async () => {
  const folders = Array.from({ length: 40 }, (_, index): Folder => ({
    ...haus,
    id: index + 1,
    name: index === 27 ? 'Strom und Gas' : `Mappenfach ${index + 1}`,
    position: index,
  }))
  const { user } = renderShelf({ folders })
  const group = within(
    await screen.findByRole('group', { name: 'Ordner im Regal' }),
  )
  expect(group.getAllByRole('link')).toHaveLength(40)
  expect(group.getByRole('list')).toHaveClass('lg:grid-cols-2')
  const search = group.getByRole('searchbox', { name: 'Ordner suchen' })
  await user.type(search, 'STROM')
  expect(group.getAllByRole('link')).toHaveLength(1)
  expect(
    group.getByRole('link', { name: 'Strom und Gas, 2 Briefe' }),
  ).toHaveClass('border-l-8')
  expect(
    group.queryByRole('link', { name: 'Mappenfach 1, 2 Briefe' }),
  ).not.toBeInTheDocument()
  await user.type(search, 'miete')
  expect(group.queryAllByRole('link')).toHaveLength(0)
  expect(group.getByRole('status')).toHaveTextContent(
    /^Kein Ordner gefunden\.$/u,
  )
})

it.each([
  [true, [5, 5, 3]],
  [false, [4, 4, 4, 1]],
])('groups thirteen short spines into rows (wide: %s)', async (wide, rows) => {
  const folders = Array.from({ length: 13 }, (_, index): Folder => ({
    ...haus,
    id: index + 1,
    name: `Mappenfach ${index + 1}`,
    position: index,
  }))
  const { user } = renderShelf({ folders, wide })
  if (!wide) await user.click(screen.getByRole('button', { name: /^Regal:/u }))
  const group = within(
    await screen.findByRole('group', { name: 'Ordner im Regal' }),
  )
  expect(
    group
      .getAllByRole('list')
      .map((board) => within(board).getAllByRole('link').length),
  ).toEqual(rows)
  expect(
    group.getByRole('link', { name: 'Mappenfach 13, 2 Briefe' }),
  ).toHaveClass('h-[7.5rem]')
  expect(
    group.queryByRole('searchbox', { name: 'Ordner suchen' }),
  ).not.toBeInTheDocument()
})

it('opens and closes the shelf on a phone and focuses its toggle after choosing a tray', async () => {
  const { user } = renderShelf({ wide: false, folders: [haus] })
  const toggle = await screen.findByRole('button', {
    name: 'Regal: Lose Blätter · alle Jahre',
  })
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  expect(
    screen.queryByRole('link', { name: 'Haus, 2 Briefe' }),
  ).not.toBeInTheDocument()
  await user.click(toggle)
  expect(toggle).toHaveAttribute('aria-expanded', 'true')
  expect(
    await screen.findByRole('link', { name: 'Haus, 2 Briefe' }),
  ).toBeVisible()
  await user.click(screen.getByRole('link', { name: 'Alle Briefe, 3 Briefe' }))
  expect(toggle).toHaveAccessibleName('Regal: Alle Briefe · alle Jahre')
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  expect(toggle).toHaveFocus()
  expect(
    screen.queryByRole('link', { name: 'Haus, 2 Briefe' }),
  ).not.toBeInTheDocument()
})

it('keeps the basket and closes the shelf when a folder link resets the page', async () => {
  const { user, requests } = renderShelf({
    initialPath: '/ablage?ordner=alle&seite=3',
    wide: false,
    folders: [haus],
    respond(path) {
      if (path === '/api/documents?seite=3&groesse=50')
        return Response.json({
          items: [letter(7, 'Erfundene Ablesung', '2026-03-01')],
          total: 101,
          page: 3,
          pageSize: 50,
          pageCount: 3,
          refresh: null,
        })
      if (path === '/api/documents?ordner=7&seite=1&groesse=50')
        return Response.json({
          items: [letter(7, 'Erfundene Ablesung', '2026-03-01')],
          total: 1,
          page: 1,
          pageSize: 50,
          pageCount: 1,
          refresh: null,
        })
    },
  })
  const checkbox = await screen.findByRole('checkbox', {
    name: 'In den Korb: Info',
  })
  await user.click(checkbox)
  expect(checkbox).toBeChecked()
  const toggle = screen.getByRole('button', {
    name: 'Regal: Alle Briefe · alle Jahre',
  })
  await user.click(toggle)
  await user.click(await screen.findByRole('link', { name: 'Haus, 2 Briefe' }))

  expect(screen.getByTestId('address')).toHaveTextContent(
    /^\/ablage\?ordner=7$/u,
  )
  expect(requests()).toContain('/api/documents?ordner=7&seite=1&groesse=50')
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(checkbox).toBeChecked()
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  expect(toggle).toHaveFocus()
  const basketToggle = screen.getByRole('button', { name: 'Korb: 1 Brief' })
  expect(basketToggle).toHaveAttribute('aria-expanded', 'false')
  expect(screen.queryByRole('region', { name: 'Korb' })).not.toBeInTheDocument()
  await user.click(basketToggle)
  expect(basketToggle).toHaveAttribute('aria-expanded', 'true')
  const basket = within(screen.getByRole('region', { name: 'Korb' }))
  expect(await basket.findByRole('link', { name: 'Info' })).toBeVisible()
  expect(basket.getByText('Alle stehen auf dieser Seite.')).toBeVisible()
  expect(
    screen.queryByRole('button', { name: 'Hinweis schließen' }),
  ).not.toBeInTheDocument()
  await user.click(basket.getByRole('button', { name: 'Korb leeren' }))
  expect(basketToggle).not.toBeInTheDocument()
  expect(screen.getByRole('heading', { name: 'Haus' })).toHaveFocus()
})

it('keeps a basket letter when its last page no longer exists', async () => {
  let shrunk = false
  const { user } = renderShelf({
    initialPath: '/ablage?ordner=alle&seite=3',
    respond(path) {
      if (path === '/api/documents?seite=3&groesse=50')
        return Response.json(
          shrunk
            ? {
                items: [letter(8, 'Erfundene Abrechnung', '2026-02-01')],
                total: 100,
                page: 2,
                pageSize: 50,
                pageCount: 2,
                refresh: null,
              }
            : {
                items: [letter(7, 'Erfundene Ablesung', '2026-03-01')],
                total: 101,
                page: 3,
                pageSize: 50,
                pageCount: 3,
                refresh: null,
              },
        )
      if (path === '/api/documents?seite=2&groesse=50')
        return Response.json({
          items: [letter(8, 'Erfundene Abrechnung', '2026-02-01')],
          total: 100,
          page: 2,
          pageSize: 50,
          pageCount: 2,
          refresh: null,
        })
    },
  })
  const checkbox = await screen.findByRole('checkbox', {
    name: 'In den Korb: Info',
  })
  await user.click(checkbox)
  expect(checkbox).toBeChecked()

  shrunk = true
  act(() => {
    focusManager.setFocused(false)
    focusManager.setFocused(true)
  })
  onTestFinished(() => focusManager.setFocused(undefined))

  await waitFor(() =>
    expect(screen.getByTestId('address')).toHaveTextContent(
      /^\/ablage\?ordner=alle&seite=2&groesse=50$/u,
    ),
  )
  expect(
    screen.getByRole('checkbox', { name: 'In den Korb: Info' }),
  ).not.toBeChecked()
  const basket = within(screen.getByRole('region', { name: 'Korb' }))
  expect(await basket.findByRole('link', { name: 'Info' })).toHaveAttribute(
    'href',
    '/ablage/7',
  )
  expect(basket.getByText('Keiner davon steht auf dieser Seite.')).toBeVisible()
  expect(
    screen.queryByRole('button', { name: 'Hinweis schließen' }),
  ).not.toBeInTheDocument()
})

it('keeps the basket when the bare filing address redirects to the default tray', async () => {
  const { user, requests } = renderShelf({
    initialPath: '/ablage?ordner=7&groesse=20',
    folders: [haus],
    respond(path) {
      if (
        path === '/api/documents?ordner=7&seite=1&groesse=20' ||
        path === '/api/documents?ordner=ohne&seite=1&groesse=50'
      )
        return Response.json({
          items: [letter(7, 'Erfundene Ablesung', '2026-03-01')],
          total: 1,
          page: 1,
          pageSize:
            path === '/api/documents?ordner=7&seite=1&groesse=20' ? 20 : 50,
          pageCount: 1,
          refresh: null,
        })
    },
  })
  const checkbox = await screen.findByRole('checkbox', {
    name: 'In den Korb: Info',
  })
  await user.click(checkbox)
  expect(checkbox).toBeChecked()
  await user.click(screen.getByRole('button', { name: 'Ablage öffnen' }))

  expect(screen.getByTestId('address')).toHaveTextContent(
    /^\/ablage\?ordner=ohne$/u,
  )
  expect(requests()).toContain('/api/documents?ordner=ohne&seite=1&groesse=50')
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(
    screen.getByRole('checkbox', { name: 'In den Korb: Info' }),
  ).toBeChecked()
  expect(
    screen.queryByRole('button', { name: 'Hinweis schließen' }),
  ).not.toBeInTheDocument()
})

it('opens the loose tray across all years even with an old stored year', async () => {
  localStorage.setItem('postfuchs.ablage.jahr', '2024')
  const { requests } = renderShelf()
  expect(
    await screen.findByRole('heading', { name: 'Lose Blätter' }),
  ).toBeVisible()
  expect(screen.getByTestId('address')).toHaveTextContent(
    /^\/ablage\?ordner=ohne$/u,
  )
  expect(requests()).toEqual(['/api/documents?ordner=ohne&seite=1&groesse=50'])
})

it('opens the stored all-letters tray across all years without sending ordner=alle', async () => {
  localStorage.setItem('postfuchs.ablage.fach', 'alle')
  localStorage.setItem('postfuchs.ablage.jahr', '2024')
  const { requests } = renderShelf()
  expect(
    await screen.findByRole('heading', { name: 'Alle Briefe' }),
  ).toBeVisible()
  expect(screen.getByTestId('address')).toHaveTextContent(
    /^\/ablage\?ordner=alle$/u,
  )
  expect(requests()).toEqual(['/api/documents?seite=1&groesse=50'])
})

it('keeps sender links without ordner on all letters', async () => {
  const { requests } = renderShelf({ initialPath: '/ablage?absender=5' })
  const tray = await screen.findByRole('link', { name: 'Alle Briefe, 1 Brief' })
  expect(tray).toHaveAttribute('aria-current', 'page')
  expect(screen.getByTestId('address')).toHaveTextContent(
    /^\/ablage\?absender=5$/u,
  )
  expect(requests()).toEqual(['/api/documents?absender=5&seite=1&groesse=50'])
})

it('searches across folders and years, keeps the address and basket when the scope changes', async () => {
  const { user, requests } = renderShelf({
    initialPath: '/ablage?ordner=7&jahr=2026&q=Ablesung',
    respond(path) {
      if (path === '/api/folders')
        return Response.json({
          setUp: true,
          folders: [
            haus,
            {
              ...haus,
              id: 8,
              name: 'Wasser',
              letterCount: 1,
              years: [{ year: '2025', letterCount: 1 }],
            },
          ],
          unfiled: { letterCount: 0, years: [] },
          all: {
            letterCount: 3,
            years: [
              { year: '2026', letterCount: 1 },
              { year: '2025', letterCount: 1 },
              { year: '2024', letterCount: 1 },
            ],
          },
        })
      if (path === '/api/documents?q=Ablesung&seite=1&groesse=50')
        return Response.json({
          items: [letter(2, 'Alte Ablesung', '2018-02-01')],
          total: 1,
          page: 1,
          pageSize: 50,
          pageCount: 1,
          refresh: null,
        })
    },
  })
  expect(await screen.findByText('Alte Ablesung')).toBeVisible()
  const letters = within(screen.getByRole('region', { name: 'Briefe' }))
  const shelf = within(screen.getByRole('complementary', { name: 'Regal' }))
  const spine = await shelf.findByRole('link', {
    name: 'Haus, 1 Brief in 2026',
  })
  expect(
    letters.getByRole('heading', { name: 'Suche in allen Briefen', level: 2 }),
  ).toBeVisible()
  expect(letters.getByText('1 Brief', { exact: true })).toBeVisible()
  expect(
    letters.queryByRole('button', { name: 'Ordner bearbeiten' }),
  ).not.toBeInTheDocument()
  expect(shelf.queryByRole('link', { current: 'page' })).not.toBeInTheDocument()
  expect(spine).not.toHaveAttribute('aria-current')
  expect(spine).not.toHaveClass('top-4')
  expect(screen.getByTestId('address')).toHaveTextContent(
    '/ablage?ordner=7&jahr=2026&q=Ablesung',
  )
  const row = letters.getByRole('listitem')
  const checkbox = within(row).getByRole('checkbox')
  await user.click(checkbox)
  expect(checkbox).toBeChecked()
  await user.click(
    await screen.findByRole('button', { name: 'Vorheriges Jahr' }),
  )
  expect(checkbox).toBeChecked()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(
    letters.queryByRole('button', { name: 'Hinweis schließen' }),
  ).not.toBeInTheDocument()
  // Choosing a tray ends the search.
  await user.click(
    screen.getByRole('link', { name: 'Lose Blätter, 0 Briefe in 2025' }),
  )
  expect(screen.getByTestId('address')).toHaveTextContent(
    '/ablage?ordner=ohne&jahr=2025',
  )
  expect(screen.queryByText('Suche in allen Briefen')).toBeNull()
  expect(
    letters.queryByRole('button', { name: 'Hinweis schließen' }),
  ).not.toBeInTheDocument()
  const basket = within(screen.getByRole('region', { name: 'Korb' }))
  expect(
    await basket.findByText('Keiner davon steht auf dieser Seite.'),
  ).toBeVisible()
  expect(
    shelf.getByRole('link', { name: 'Lose Blätter, 0 Briefe in 2025' }),
  ).toHaveAttribute('aria-current', 'page')
  await user.click(screen.getByRole('button', { name: 'Zurück' }))
  expect(screen.getByTestId('address')).toHaveTextContent(
    '/ablage?ordner=7&jahr=2025&q=Ablesung',
  )
  const back = within(
    await screen.findByRole('region', { name: 'Briefe' }),
  ).getByRole('listitem')
  expect(within(back).getByRole('checkbox')).toBeChecked()
  expect(requests()).toContain('/api/documents?q=Ablesung&seite=1&groesse=50')
})

it('keeps basket actions enabled when the same tray ends the search', async () => {
  const { user } = renderShelf({
    initialPath: '/ablage?ordner=ohne&q=Ablesung',
    respond(path) {
      if (
        path === '/api/documents?q=Ablesung&seite=1&groesse=50' ||
        path === '/api/documents?ordner=ohne&seite=1&groesse=50'
      )
        return Response.json({
          items: [letter(72, 'Erfundene Ablesung', '2025-03-01')],
          total: 1,
          page: 1,
          pageSize: 50,
          pageCount: 1,
          refresh: null,
        })
    },
  })
  const checkbox = await screen.findByRole('checkbox', {
    name: 'In den Korb: Info',
  })
  await user.click(checkbox)
  expect(checkbox).toBeChecked()
  const basket = within(screen.getByRole('region', { name: 'Korb' }))
  expect(basket.getByRole('button', { name: 'Analysieren' })).toBeEnabled()

  await user.click(
    await screen.findByRole('link', { name: 'Lose Blätter, 1 Brief' }),
  )

  expect(screen.getByTestId('address')).toHaveTextContent(
    /^\/ablage\?ordner=ohne$/u,
  )
  expect(
    await screen.findByRole('checkbox', { name: 'In den Korb: Info' }),
  ).toBeChecked()
  expect(
    basket.getByRole('button', { name: 'Zuordnen … (1 Brief)' }),
  ).toBeEnabled()
  expect(basket.getByRole('button', { name: 'Analysieren' })).toBeEnabled()
  expect(
    basket.getByRole('button', { name: 'In den Papierkorb' }),
  ).toBeEnabled()
})

it('disables assignment on the letter row while analysis starts', async () => {
  const analysis = Promise.withResolvers<Response>()
  const { user } = renderShelf({
    initialPath: '/ablage?ordner=alle',
    respond(path, init) {
      if (path === '/api/documents?seite=1&groesse=50')
        return Response.json({
          items: [
            {
              ...letter(72, 'Erfundene Ablesung', '2025-03-01'),
              status: 'wartet',
            },
          ],
          total: 1,
          page: 1,
          pageSize: 50,
          pageCount: 1,
          refresh: null,
        })
      if (path === '/api/documents/analyze' && init?.method === 'POST')
        return analysis.promise
    },
  })
  const assignment = await screen.findByRole('button', {
    name: 'Zuordnen: Info',
  })
  expect(assignment).toBeEnabled()
  await user.click(screen.getByRole('checkbox', { name: 'In den Korb: Info' }))
  const basket = within(screen.getByRole('region', { name: 'Korb' }))
  await user.click(basket.getByRole('button', { name: 'Analysieren' }))
  expect(
    await basket.findByRole('button', { name: 'Analyse wird gestartet …' }),
  ).toBeDisabled()
  expect(assignment).toBeDisabled()

  analysis.resolve(Response.json({ queued: 1, queuedIds: [72], skipped: [] }))

  expect(await screen.findByText('Ein Brief wird analysiert.')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Zuordnen: Info' })).toBeEnabled()
})

function analysisList(
  summary = 'Erfundene Ablesung',
  status: DocumentListItem['status'] = 'wartet',
) {
  return Response.json({
    items: [{ ...letter(72, summary, '2025-03-01'), status }],
    total: 1,
    page: 1,
    pageSize: 50,
    pageCount: 1,
    refresh: null,
  })
}

it.each([
  // The analysis reached the server first; the trash took the approval back.
  ['before', { queued: 1, queuedIds: [72], skipped: [] }],
  // The analysis came after the trash: the server found the letter gone.
  [
    'after',
    { queued: 0, queuedIds: [], skipped: [{ id: 72, reason: 'gone' }] },
  ],
])(
  'lets trash go through during the analysis POST and leaves the trashed letter out of its answer (analysis %s the trash)',
  async (_order, answer) => {
    const analysis = Promise.withResolvers<Response>()
    onTestFinished(() => analysis.resolve(Response.json(answer)))
    const { user, writes } = renderShelf({
      initialPath: '/ablage?ordner=alle',
      respond(path, init) {
        if (
          path === '/api/documents?seite=1&groesse=50' &&
          init?.method === 'GET'
        )
          return analysisList()
        if (init?.method !== 'POST') return
        if (path === '/api/documents/analyze') return analysis.promise
        if (path === '/api/trash/preview')
          return Response.json({ count: 1, openPayments: 0, paidPayments: 0 })
        if (path === '/api/trash') return Response.json({ count: 1 })
      },
    })

    const checkbox = await screen.findByRole('checkbox', {
      name: 'In den Korb: Info',
    })
    await user.click(checkbox)
    const basket = within(screen.getByRole('region', { name: 'Korb' }))
    await basket.findByRole('link', { name: 'Info' })
    await user.click(basket.getByRole('button', { name: 'Analysieren' }))
    expect(
      basket.getByRole('button', { name: 'Analyse wird gestartet …' }),
    ).toBeDisabled()
    // The basket itself stays as it was sent until the answer.
    expect(
      basket.getByRole('button', { name: 'Zuordnen … (1 Brief)' }),
    ).toBeDisabled()
    expect(
      basket.getByRole('button', { name: 'Aus dem Korb nehmen: Info' }),
    ).toBeDisabled()

    const trash = basket.getByRole('button', { name: 'In den Papierkorb' })
    expect(trash).toBeEnabled()
    expect(trash).not.toHaveAttribute('aria-busy')
    await user.click(trash)
    const dialog = within(
      screen.getByRole('dialog', { name: '1 Brief in den Papierkorb legen?' }),
    )
    const confirm = dialog.getByRole('button', { name: 'In den Papierkorb' })
    await waitFor(() => expect(confirm).toBeEnabled())
    await user.click(confirm)
    expect(
      await screen.findByText('1 Brief liegt im Papierkorb.'),
    ).toBeVisible()
    expect(checkbox).not.toBeChecked()
    expect(checkbox).toBeDisabled()

    analysis.resolve(Response.json(answer))
    // The answer is in: the basket takes letters again.
    await waitFor(() => expect(checkbox).toBeEnabled())
    expect(screen.getByText('1 Brief liegt im Papierkorb.')).toBeVisible()
    expect(screen.queryByText(/analysiert/u)).not.toBeInTheDocument()
    expect(writes()).toEqual([
      [
        'POST',
        '/api/documents/analyze',
        { letters: [{ id: 72, revision: 0 }] },
      ],
      ['POST', '/api/trash/preview', { ids: [72] }],
      ['POST', '/api/trash', { ids: [72] }],
    ])
  },
)

it('reports nothing for a letter trashed and restored while its analysis answer was on its way', async () => {
  const analysis = Promise.withResolvers<Response>()
  const answer = { queued: 1, queuedIds: [72], skipped: [] }
  onTestFinished(() => analysis.resolve(Response.json(answer)))
  const { user, writes } = renderShelf({
    initialPath: '/ablage?ordner=alle',
    respond(path, init) {
      if (
        path === '/api/documents?seite=1&groesse=50' &&
        init?.method === 'GET'
      )
        return analysisList()
      if (init?.method !== 'POST') return
      if (path === '/api/documents/analyze') return analysis.promise
      if (path === '/api/trash/preview')
        return Response.json({ count: 1, openPayments: 0, paidPayments: 0 })
      if (path === '/api/trash' || path === '/api/trash/restore')
        return Response.json({ count: 1 })
    },
  })

  await user.click(
    await screen.findByRole('checkbox', { name: 'In den Korb: Info' }),
  )
  const basket = () => within(screen.getByRole('region', { name: 'Korb' }))
  await basket().findByRole('link', { name: 'Info' })
  await user.click(basket().getByRole('button', { name: 'Analysieren' }))
  await user.click(basket().getByRole('button', { name: 'In den Papierkorb' }))
  const confirm = within(screen.getByRole('dialog')).getByRole('button', {
    name: 'In den Papierkorb',
  })
  await waitFor(() => expect(confirm).toBeEnabled())
  await user.click(confirm)
  await user.click(await screen.findByRole('button', { name: 'Rückgängig' }))
  expect(await screen.findByText('1 Brief wiederhergestellt.')).toBeVisible()
  // The basket takes letters again only after the answer.
  const checkbox = screen.getByRole('checkbox', { name: 'In den Korb: Info' })
  expect(checkbox).toBeDisabled()

  // The server took the analysis before the trash: it says "queued", but
  // the trash took that back, and the restored letter is not approved.
  analysis.resolve(Response.json(answer))
  await waitFor(() => expect(checkbox).toBeEnabled())
  expect(screen.getByText('1 Brief wiederhergestellt.')).toBeVisible()
  expect(screen.queryByText(/analysiert/u)).not.toBeInTheDocument()
  expect(writes()).toEqual([
    ['POST', '/api/documents/analyze', { letters: [{ id: 72, revision: 0 }] }],
    ['POST', '/api/trash/preview', { ids: [72] }],
    ['POST', '/api/trash', { ids: [72] }],
    ['POST', '/api/trash/restore', { ids: [72] }],
  ])
})

it('reports zero queued on a second analysis request while the list is stale', async () => {
  const refresh = Promise.withResolvers<void>()
  onTestFinished(() => refresh.resolve())
  let listRequests = 0
  let analyses = 0
  const { user, writes } = renderShelf({
    initialPath: '/ablage?ordner=alle',
    respond(path, init) {
      if (
        path === '/api/documents?seite=1&groesse=50' &&
        init?.method === 'GET'
      )
        return ++listRequests === 1
          ? analysisList()
          : refresh.promise.then(() =>
              analysisList('Aktualisierte Ablesung', 'fertig'),
            )
      if (path === '/api/documents/analyze' && init?.method === 'POST')
        return ++analyses === 1
          ? Response.json({ queued: 1, queuedIds: [72], skipped: [] })
          : Response.json({
              queued: 0,
              queuedIds: [],
              skipped: [{ id: 72, reason: 'already-queued' }],
            })
    },
  })

  await user.click(
    await screen.findByRole('checkbox', { name: 'In den Korb: Info' }),
  )
  const basket = within(screen.getByRole('region', { name: 'Korb' }))
  const analyze = basket.getByRole('button', { name: 'Analysieren' })
  await user.click(analyze)
  expect(await screen.findByText('Ein Brief wird analysiert.')).toBeVisible()
  expect(listRequests).toBe(2)
  expect(screen.getByText('Erfundene Ablesung')).toBeVisible()
  const checkbox = screen.getByRole('checkbox', { name: 'In den Korb: Info' })
  expect(checkbox).not.toBeChecked()
  await user.click(checkbox)
  expect(await basket.findByRole('link', { name: 'Info' })).toBeVisible()
  const retry = basket.getByRole('button', { name: 'Analysieren' })
  expect(retry).toBeEnabled()
  await user.click(retry)
  expect(
    await screen.findByText(
      'Keiner der Briefe im Korb wird analysiert. Nicht analysiert: Info (wartet schon auf die Analyse).',
    ),
  ).toBeVisible()
  expect(checkbox).toBeChecked()
  expect(
    screen.queryByText('Ein Brief wird analysiert.'),
  ).not.toBeInTheDocument()
  expect(writes()).toEqual([
    ['POST', '/api/documents/analyze', { letters: [{ id: 72, revision: 0 }] }],
    ['POST', '/api/documents/analyze', { letters: [{ id: 72, revision: 0 }] }],
  ])

  refresh.resolve()
  expect(await screen.findByText('Aktualisierte Ablesung')).toBeVisible()
  expect(
    screen.getByText(/^Keiner der Briefe im Korb wird analysiert\./u),
  ).toBeVisible()
})

it.each([
  [500, 'Der Analysestart ist fehlgeschlagen.'],
  [409, 'Die Analyse konnte wegen eines Konflikts nicht starten.'],
])('unlocks the basket after analysis returns %i', async (status, message) => {
  const analysis = Promise.withResolvers<Response>()
  const refresh = Promise.withResolvers<void>()
  onTestFinished(() => {
    analysis.resolve(Response.json({ message }, { status }))
    refresh.resolve()
  })
  let lists = 0
  const { user, writes } = renderShelf({
    initialPath: '/ablage?ordner=alle',
    respond(path, init) {
      if (
        path === '/api/documents?seite=1&groesse=50' &&
        init?.method === 'GET'
      )
        return ++lists === 1
          ? analysisList()
          : refresh.promise.then(() => analysisList())
      if (path === '/api/documents/analyze' && init?.method === 'POST')
        return analysis.promise
    },
  })
  await user.click(
    await screen.findByRole('checkbox', { name: 'In den Korb: Info' }),
  )
  await user.click(screen.getByRole('button', { name: 'Analysieren' }))
  expect(writes()).toEqual([
    ['POST', '/api/documents/analyze', { letters: [{ id: 72, revision: 0 }] }],
  ])
  expect(
    screen.getByRole('button', { name: 'Analyse wird gestartet …' }),
  ).toBeDisabled()
  expect(
    screen.getByRole('button', { name: 'Zuordnen … (1 Brief)' }),
  ).toBeDisabled()

  analysis.resolve(Response.json({ message }, { status }))
  expect(await screen.findByText(message)).toBeVisible()
  for (const button of [
    'Analysieren',
    'In den Papierkorb',
    'Zuordnen … (1 Brief)',
  ]) {
    expect(screen.getByRole('button', { name: button })).toBeEnabled()
  }
  refresh.resolve()
})

it('never gives up an analysis request without an answer, and trash stays usable meanwhile', async () => {
  const reply = Promise.withResolvers<Response>()
  const { user, writes } = renderShelf({
    initialPath: '/ablage?ordner=alle',
    respond(path, init) {
      if (
        path === '/api/documents?seite=1&groesse=50' &&
        init?.method === 'GET'
      )
        return analysisList()
      if (path === '/api/documents/analyze' && init?.method === 'POST')
        // Like a browser: an aborted request fails at once.
        return new Promise<Response>((resolve, reject) => {
          init.signal?.addEventListener('abort', () =>
            reject(init.signal?.reason),
          )
          void reply.promise.then(resolve)
        })
    },
  })
  await user.click(
    await screen.findByRole('checkbox', { name: 'In den Korb: Info' }),
  )
  const basket = within(screen.getByRole('region', { name: 'Korb' }))
  // Use the browser implementation: Node's AbortSignal.timeout has an
  // internal clock that fake timers cannot advance.
  const { jsdom } = globalThis as typeof globalThis & {
    jsdom: { window: Pick<typeof globalThis, 'AbortSignal'> }
  }
  vi.stubGlobal('AbortSignal', jsdom.window.AbortSignal)
  vi.useFakeTimers()
  try {
    await act(async () => {
      fireEvent.click(basket.getByRole('button', { name: 'Analysieren' }))
    })
    expect(writes()).toEqual([
      [
        'POST',
        '/api/documents/analyze',
        { letters: [{ id: 72, revision: 0 }] },
      ],
    ])
    await act(async () => vi.advanceTimersByTimeAsync(5 * 60_000))
    expect(
      basket.getByRole('button', { name: 'Analyse wird gestartet …' }),
    ).toBeDisabled()
    expect(
      basket.getByRole('button', { name: 'In den Papierkorb' }),
    ).toBeEnabled()
    expect(writes()).toHaveLength(1)
  } finally {
    vi.useRealTimers()
  }
  reply.resolve(Response.json({ queued: 1, queuedIds: [72], skipped: [] }))
  expect(await screen.findByText('Ein Brief wird analysiert.')).toBeVisible()
})

it('aborts analysis offline and unlocks the basket', async () => {
  const { user, writes } = renderShelf({
    initialPath: '/ablage?ordner=alle',
    respond(path) {
      if (path === '/api/documents?seite=1&groesse=50') return analysisList()
    },
  })
  await user.click(
    await screen.findByRole('checkbox', { name: 'In den Korb: Info' }),
  )
  const analyze = screen.getByRole('button', { name: 'Analysieren' })
  expect(
    await within(screen.getByRole('region', { name: 'Korb' })).findByRole(
      'link',
      { name: 'Info' },
    ),
  ).toBeVisible()
  onTestFinished(() => onlineManager.setOnline(true))
  act(() => onlineManager.setOnline(false))
  await user.click(analyze)
  expect(
    await screen.findByText(
      'Keine Verbindung. Es wurde nichts gespeichert. Versuch es noch einmal, wenn du wieder online bist.',
    ),
  ).toBeVisible()
  expect(writes()).toEqual([])
  expect(analyze).toBeEnabled()
  for (const button of ['In den Papierkorb', 'Zuordnen … (1 Brief)']) {
    expect(screen.getByRole('button', { name: button })).toBeEnabled()
  }
  await act(async () => onlineManager.setOnline(true))
  expect(writes()).toEqual([])
})

it('keeps the shelf and list in the page flow', async () => {
  renderShelf({ folders: [haus] })
  expect(
    await screen.findByRole('link', { name: 'Haus, 2 Briefe' }),
  ).toBeVisible()
  const layout = '.sticky, .fixed, .overflow-y-auto'
  const main = screen.getByRole('main')
  expect(main.matches(layout)).toBe(false)
  expect(main.querySelector(layout)).toBeNull()
})

it('shows a shelf load error and keeps the list usable', async () => {
  const { user, requests } = renderShelf({
    initialPath: '/ablage?ordner=ohne',
    respond(path) {
      if (path === '/api/folders') return Response.json({}, { status: 500 })
    },
  })
  expect(screen.getByText('Das Regal wird geladen …')).toBeVisible()
  expect(
    await screen.findByText('Die Ordner konnten nicht geladen werden.'),
  ).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Filter' }))
  await user.selectOptions(
    screen.getByRole('combobox', { name: 'Typ' }),
    'info',
  )
  await waitFor(() =>
    expect(requests()).toContain(
      '/api/documents?typ=info&ordner=ohne&seite=1&groesse=50',
    ),
  )
})

it('requires an AI choice and shows the effect of making a tag a folder before saving', async () => {
  const folders: Folder[] = []
  const { user, writes } = renderShelf({
    folders,
    respond(path, init) {
      if (path === '/api/folders/preview')
        return Response.json({ letters: 2, nowUnfiled: 0, newlyFiled: 2 })
      if (path === '/api/folders' && init?.method === 'POST') {
        folders.push(haus)
        return Response.json({ id: 7 }, { status: 201 })
      }
    },
  })
  expect(await screen.findByRole('heading', { name: 'Ablage' })).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Neuer Ordner' }))
  const dialog = within(screen.getByRole('dialog', { name: 'Neuer Ordner' }))
  await user.type(dialog.getByRole('textbox', { name: 'Name' }), 'Haus')
  const colors = within(dialog.getByRole('group', { name: 'Farbe' }))
  expect(
    colors
      .getAllByRole('radio')
      .map((input) => input.parentElement?.textContent),
  ).toEqual(['Blau', 'Grün', 'Rot', 'Gelb', 'Orange', 'Lila', 'Türkis', 'Grau'])
  await user.click(colors.getByRole('radio', { name: 'Grün' }))
  expect(dialog.getByRole('radio', { name: 'Ja' })).not.toBeChecked()
  expect(dialog.getByRole('radio', { name: 'Nein' })).not.toBeChecked()
  expect(
    dialog.getByText(
      'Dafür geht der Name des Ordners bei jeder Analyse an die KI.',
    ),
  ).toBeVisible()
  expect(dialog.getByRole('button', { name: 'Weiter' })).toBeDisabled()
  expect(writes()).toEqual([])
  await user.click(dialog.getByRole('radio', { name: 'Nein' }))
  await user.click(dialog.getByRole('button', { name: 'Weiter' }))
  expect(
    await dialog.findByText(/Ablage für 2 Briefe.*Schlagwort „Haus“/u),
  ).toBeVisible()
  expect(writes()).toEqual([['POST', '/api/folders/preview', { name: 'Haus' }]])
  await user.click(dialog.getByRole('button', { name: 'Ordner anlegen' }))
  expect(
    await screen.findByRole('link', { name: 'Haus, 2 Briefe' }),
  ).toBeVisible()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(writes()).toEqual([
    ['POST', '/api/folders/preview', { name: 'Haus' }],
    ['POST', '/api/folders', { name: 'Haus', color: 'gruen', aiFiling: false }],
  ])
})

it('offers the starter folders checked and tag folders unchecked, and saves the selected folders', async () => {
  const folders: Folder[] = [{ ...haus, name: 'HAUS UND WOHNEN' }]
  let setUp = false
  const { user, writes } = renderShelf({
    folders,
    respond(path, init) {
      if (path === '/api/folders') {
        return Response.json({
          setUp,
          folders,
          unfiled: setUp
            ? { letterCount: 0, years: [] }
            : { letterCount: 14, years: [{ year: '2026', letterCount: 14 }] },
          all: {
            letterCount: 16,
            years: [
              { year: '2026', letterCount: 15 },
              { year: '2024', letterCount: 1 },
            ],
          },
        })
      }
      if (path === '/api/shelf/starter') {
        return Response.json({
          starter: [
            { name: 'Haus und Wohnen', color: 'gruen' },
            { name: 'Auto und Verkehr', color: 'blau' },
            { name: 'Steuer', color: 'gelb' },
          ],
          fromTags: [{ name: 'Strom', letterCount: 14 }],
        })
      }
      if (path === '/api/shelf/set-up' && init?.method === 'POST') {
        setUp = true
        folders.push(
          {
            id: 8,
            name: 'Auto und Verkehr',
            color: 'blau',
            aiFiling: true,
            letterCount: 0,
            position: 2,
            years: [],
          },
          {
            id: 9,
            name: 'Strom',
            color: 'grau',
            aiFiling: false,
            letterCount: 14,
            position: 3,
            years: [{ year: '2026', letterCount: 14 }],
          },
        )
        return new Response(null, { status: 204 })
      }
    },
  })
  const title = 'Mit welchen Ordnern möchtest du anfangen?'
  const setup = within(await screen.findByRole('region', { name: title }))
  expect(setup.getByRole('heading', { name: title })).toBeVisible()
  const starter = within(
    await setup.findByRole('group', { name: 'Grundausstattung' }),
  )
  expect(
    starter.queryByRole('checkbox', { name: 'Haus und Wohnen' }),
  ).not.toBeInTheDocument()
  expect(
    starter.getByRole('checkbox', { name: 'Auto und Verkehr' }),
  ).toBeChecked()
  const tax = starter.getByRole('checkbox', { name: 'Steuer' })
  expect(tax).toBeChecked()
  expect(
    starter.getByText(
      'In diese Ordner darf PostFuchs Briefe selbst legen. Dafür gehen die Ordnernamen bei der Analyse an die KI. Das kannst du bei jedem Ordner ändern.',
    ),
  ).toBeVisible()
  const tags = within(
    setup.getByRole('group', { name: 'Aus deinen Schlagworten' }),
  )
  const electricity = tags.getByRole('checkbox', { name: 'Strom · 14 Briefe' })
  expect(electricity).not.toBeChecked()
  expect(
    screen.queryByRole('link', { name: 'HAUS UND WOHNEN, 2 Briefe' }),
  ).not.toBeInTheDocument()
  expect(writes()).toEqual([])

  tax.focus()
  await user.keyboard(' ')
  expect(tax).not.toBeChecked()
  await user.click(electricity)
  await user.click(setup.getByRole('button', { name: 'Ordner anlegen' }))

  expect(
    await screen.findByRole('link', { name: 'Strom, 14 Briefe' }),
  ).toBeVisible()
  expect(
    screen.getByRole('link', { name: 'Auto und Verkehr, 0 Briefe' }),
  ).toBeVisible()
  expect(
    screen.getByRole('link', { name: 'HAUS UND WOHNEN, 2 Briefe' }),
  ).toBeVisible()
  expect(screen.queryByRole('region', { name: title })).not.toBeInTheDocument()
  expect(writes()).toEqual([
    [
      'POST',
      '/api/shelf/set-up',
      {
        folders: [
          { name: 'Auto und Verkehr', color: 'blau', aiFiling: true },
          { name: 'Strom', color: 'grau', aiFiling: false },
        ],
      },
    ],
  ])
})

it('starts without suggestions even when a starter folder is checked', async () => {
  let setUp = false
  const { user, writes } = renderShelf({
    respond(path, init) {
      if (path === '/api/folders') {
        return Response.json({
          setUp,
          folders: [],
          unfiled: { letterCount: 0, years: [] },
          all: { letterCount: 0, years: [] },
        })
      }
      if (path === '/api/shelf/starter')
        return Response.json({
          starter: [{ name: 'Steuer', color: 'gelb' }],
          fromTags: [],
        })
      if (path === '/api/shelf/set-up' && init?.method === 'POST') {
        setUp = true
        return new Response(null, { status: 204 })
      }
    },
  })
  expect(await screen.findByRole('checkbox', { name: 'Steuer' })).toBeChecked()
  await user.click(
    screen.getByRole('button', { name: 'Ohne Vorschläge anfangen' }),
  )
  await waitFor(() =>
    expect(
      screen.queryByRole('heading', {
        name: 'Mit welchen Ordnern möchtest du anfangen?',
      }),
    ).not.toBeInTheDocument(),
  )
  expect(
    screen.queryByRole('group', { name: 'Ordner im Regal' }),
  ).not.toBeInTheDocument()
  expect(writes()).toEqual([['POST', '/api/shelf/set-up', undefined]])
})

it('keeps the shelf setup conflict visible after reloading the shelf', async () => {
  const refresh = Promise.withResolvers<void>()
  onTestFinished(() => refresh.resolve())
  let setUp = false
  let reloads = 0
  const { user, writes } = renderShelf({
    respond(path, init) {
      if (path === '/api/folders' && init?.method === 'GET') {
        if (setUp) reloads += 1
        const response = Response.json({
          setUp,
          folders: setUp ? [haus] : [],
          unfiled: { letterCount: 0, years: [] },
          all: { letterCount: 0, years: [] },
        })
        return setUp ? refresh.promise.then(() => response) : response
      }
      if (path === '/api/shelf/starter')
        return Response.json({
          starter: [{ name: 'Steuer', color: 'gelb' }],
          fromTags: [],
        })
      if (path === '/api/shelf/set-up' && init?.method === 'POST') {
        setUp = true
        return Response.json(
          { message: 'Dein Regal ist bereits eingerichtet.' },
          { status: 409 },
        )
      }
    },
  })
  const setup = await screen.findByRole('region', {
    name: 'Mit welchen Ordnern möchtest du anfangen?',
  })
  const start = within(setup).getByRole('button', {
    name: 'Ohne Vorschläge anfangen',
  })
  await user.click(start)
  expect(
    await screen.findByText('Dein Regal ist bereits eingerichtet.'),
  ).toBeVisible()
  expect(reloads).toBe(1)
  await waitFor(() => expect(start).toBeEnabled())
  expect(
    within(setup).getByRole('button', { name: 'Ordner anlegen' }),
  ).toBeEnabled()
  expect(setup).toBeVisible()
  expect(
    screen.getAllByText('Dein Regal ist bereits eingerichtet.'),
  ).toHaveLength(1)

  refresh.resolve()
  expect(
    await screen.findByRole('link', { name: 'Haus, 2 Briefe' }),
  ).toBeVisible()
  expect(setup).not.toBeInTheDocument()
  expect(screen.getByText('Dein Regal ist bereits eingerichtet.')).toBeVisible()
  expect(writes()).toEqual([['POST', '/api/shelf/set-up', undefined]])

  await user.click(screen.getByRole('button', { name: 'Meldung schließen' }))
  expect(
    screen.queryByText('Dein Regal ist bereits eingerichtet.'),
  ).not.toBeInTheDocument()
})

it.each([
  ['Ordner anlegen', 'Ohne Vorschläge anfangen'],
  ['Ohne Vorschläge anfangen', 'Ordner anlegen'],
])('marks only %s as busy and aborts setup offline', async (action, other) => {
  const pending = Promise.withResolvers<Response>()
  const { user, writes } = renderShelf({
    respond(path) {
      if (path === '/api/folders')
        return Response.json({
          setUp: false,
          folders: [],
          unfiled: { letterCount: 0, years: [] },
          all: { letterCount: 0, years: [] },
        })
      if (path === '/api/shelf/starter')
        return Response.json({
          starter: [{ name: 'Steuer', color: 'gelb' }],
          fromTags: [],
        })
      if (path === '/api/shelf/set-up') return pending.promise
    },
  })
  expect(await screen.findByRole('checkbox', { name: 'Steuer' })).toBeChecked()
  const button = screen.getByRole('button', { name: action })
  const otherButton = screen.getByRole('button', { name: other })
  onTestFinished(() => onlineManager.setOnline(true))
  act(() => onlineManager.setOnline(false))
  await user.click(button)
  expect(
    await screen.findByText(
      'Keine Verbindung. Es wurde nichts gespeichert. Versuch es noch einmal, wenn du wieder online bist.',
    ),
  ).toBeVisible()
  expect(writes()).toEqual([])
  expect(button).toBeEnabled()
  expect(otherButton).toBeEnabled()

  act(() => onlineManager.setOnline(true))
  await user.click(button)
  await waitFor(() => expect(button).toHaveAttribute('aria-busy', 'true'))
  expect(button).toBeDisabled()
  expect(within(button).getByText('Wird eingerichtet …')).toBeVisible()
  expect(otherButton).toBeDisabled()
  expect(otherButton).not.toHaveAttribute('aria-busy')
  pending.resolve(
    Response.json(
      { message: 'Das Regal wurde gerade eingerichtet.' },
      { status: 409 },
    ),
  )
  expect(
    await screen.findByText('Das Regal wurde gerade eingerichtet.'),
  ).toBeVisible()
  expect(button).toBeEnabled()
  expect(otherButton).toBeEnabled()
  expect(writes()).toHaveLength(1)
})

it.each([
  {
    action: 'Ordner anlegen',
    pendingLabel: 'Wird angelegt …',
    method: 'POST',
    endpoint: '/api/folders',
  },
  {
    action: 'Speichern',
    pendingLabel: 'Wird gespeichert …',
    method: 'PATCH',
    endpoint: '/api/folders/7',
  },
  {
    action: 'Ordner auflösen',
    pendingLabel: 'Wird aufgelöst …',
    method: 'POST',
    endpoint: '/api/folders/7/dissolve',
  },
])(
  'locks $action and the folder dialog only while the request runs',
  async ({ action, pendingLabel, method, endpoint }) => {
    const creating = action === 'Ordner anlegen'
    const pending = Promise.withResolvers<Response>()
    const { user, writes } = renderShelf({
      initialPath: creating ? '/ablage?ordner=alle' : '/ablage?ordner=7',
      folders: [haus],
      respond(path, init) {
        if (path === endpoint && init?.method === method) return pending.promise
        if (
          path === '/api/folders/preview' ||
          path === '/api/folders/7/dissolve/preview'
        )
          return Response.json({ letters: 2, nowUnfiled: 2, newlyFiled: 2 })
      },
    })
    async function openDialog() {
      await user.click(
        await screen.findByRole('button', {
          name: creating ? 'Neuer Ordner' : 'Ordner bearbeiten',
        }),
      )
      const panel = screen.getByRole('dialog')
      const dialog = within(panel)
      if (creating) {
        await user.type(
          dialog.getByRole('textbox', { name: 'Name' }),
          'Wochenpost',
        )
        await user.click(dialog.getByRole('radio', { name: 'Nein' }))
        await user.click(dialog.getByRole('button', { name: 'Weiter' }))
      }
      if (action === 'Ordner auflösen') {
        await user.click(dialog.getByRole('button', { name: action }))
        await dialog.findByText('2 Briefe liegen danach in keinem Ordner mehr.')
      }
      return {
        panel,
        dialog,
        submit: await dialog.findByRole('button', { name: action }),
        close: dialog.getByRole('button', { name: 'Schließen' }),
      }
    }
    const writeRequests = () =>
      writes().filter(([verb, path]) => verb === method && path === endpoint)
    const offline = await openDialog()
    onTestFinished(() => onlineManager.setOnline(true))
    act(() => onlineManager.setOnline(false))
    await user.click(offline.submit)
    expect(await offline.dialog.findByRole('alert')).toHaveTextContent(
      'Keine Verbindung. Es wurde nichts gespeichert. Versuch es noch einmal, wenn du wieder online bist.',
    )
    expect(writeRequests()).toEqual([])
    expect(offline.submit).toBeEnabled()
    expect(offline.close).toBeEnabled()
    await user.click(offline.close)
    expect(offline.panel).not.toBeInTheDocument()

    act(() => onlineManager.setOnline(true))
    const { panel, dialog, submit, close } = await openDialog()
    await user.click(submit)
    await waitFor(() => expect(submit).toHaveAttribute('aria-busy', 'true'))
    expect(submit).toBeDisabled()
    expect(within(submit).getByText(pendingLabel)).toBeVisible()
    expect(close).toBeDisabled()
    if (action === 'Ordner auflösen')
      expect(dialog.getByRole('button', { name: 'Zurück' })).toBeDisabled()
    await user.keyboard('{Escape}')
    expect(panel).toBeVisible()

    pending.resolve(
      Response.json({ message: 'Der Ordner wurde geändert.' }, { status: 409 }),
    )
    expect(await dialog.findByText('Der Ordner wurde geändert.')).toBeVisible()
    expect(writeRequests()).toHaveLength(1)
    expect(submit).toBeEnabled()
    expect(close).toBeEnabled()
    await user.click(close)
    expect(panel).not.toBeInTheDocument()
  },
)

it('aborts folder undo offline and releases it after a failed retry', async () => {
  const pending = Promise.withResolvers<Response>()
  const { user, writes } = renderShelf({
    initialPath: '/ablage?ordner=7',
    folders: [haus],
    respond(path) {
      if (path === '/api/folders/7/dissolve/preview')
        return Response.json({ letters: 2, nowUnfiled: 2, newlyFiled: 0 })
      if (path === '/api/folders/7/dissolve')
        return new Response(null, { status: 204 })
      if (path === '/api/folders/7/restore') return pending.promise
    },
  })
  await user.click(
    await screen.findByRole('button', { name: 'Ordner bearbeiten' }),
  )
  await user.click(screen.getByRole('button', { name: 'Ordner auflösen' }))
  const dialog = within(
    screen.getByRole('dialog', { name: 'Ordner auflösen?' }),
  )
  await dialog.findByText('2 Briefe liegen danach in keinem Ordner mehr.')
  await user.click(dialog.getByRole('button', { name: 'Ordner auflösen' }))
  const undo = await screen.findByRole('button', { name: 'Rückgängig' })
  const restores = () =>
    writes().filter(([, path]) => path === '/api/folders/7/restore')
  onTestFinished(() => onlineManager.setOnline(true))
  act(() => onlineManager.setOnline(false))
  await user.click(undo)
  expect(
    await screen.findByText(
      'Keine Verbindung. Es wurde nichts gespeichert. Versuch es noch einmal, wenn du wieder online bist.',
    ),
  ).toBeVisible()
  expect(restores()).toEqual([])
  expect(undo).toBeEnabled()

  act(() => onlineManager.setOnline(true))
  await user.click(undo)
  await waitFor(() => expect(undo).toHaveAttribute('aria-busy', 'true'))
  expect(undo).toBeDisabled()
  expect(within(undo).getByText('Wird rückgängig gemacht …')).toBeVisible()
  expect(
    screen.getByRole('button', { name: 'Hinweis schließen' }),
  ).toBeDisabled()
  pending.resolve(
    Response.json(
      { message: 'Der Ordner konnte nicht wiederhergestellt werden.' },
      { status: 409 },
    ),
  )
  expect(
    await screen.findByText(
      'Der Ordner konnte nicht wiederhergestellt werden.',
    ),
  ).toBeVisible()
  expect(undo).toBeEnabled()
  expect(restores()).toHaveLength(1)
  expect(
    screen.getByRole('button', { name: 'Hinweis schließen' }),
  ).toBeEnabled()
})

it('focuses the letters heading when a delayed refresh removes the assignment trigger', async () => {
  const refreshed = Promise.withResolvers<Response>()
  let filed = false
  const { user, writes } = renderShelf({
    initialPath: '/ablage?ordner=ohne',
    folders: [haus],
    respond(path, init) {
      if (path === '/api/documents?ordner=ohne&seite=1&groesse=50')
        return filed
          ? refreshed.promise
          : Response.json({
              items: [letter(72, 'Erfundene Ablesung', '2026-03-01')],
              total: 1,
              page: 1,
              pageSize: 50,
              pageCount: 1,
              refresh: null,
            })
      if (path === '/api/documents/72/folders' && init?.method === 'POST') {
        filed = true
        return Response.json({ ruleOffer: null })
      }
    },
  })

  const letters = within(screen.getByRole('region', { name: 'Briefe' }))
  const trigger = await letters.findByRole('button', { name: 'Zuordnen: Info' })
  await user.click(trigger)
  const dialog = within(screen.getByRole('dialog', { name: 'Zuordnen' }))
  await user.click(await dialog.findByRole('checkbox', { name: 'Haus' }))
  await user.click(dialog.getByRole('button', { name: 'Übernehmen' }))
  await waitFor(() => expect(trigger).toHaveFocus())

  refreshed.resolve(
    Response.json({
      items: [],
      total: 0,
      page: 1,
      pageSize: 50,
      pageCount: 1,
      refresh: null,
    }),
  )
  await waitFor(() => {
    expect(trigger).not.toBeInTheDocument()
    expect(letters.getByRole('heading', { name: 'Lose Blätter' })).toHaveFocus()
  })
  expect(writes()).toEqual([
    ['POST', '/api/documents/72/folders', { folderIds: [7] }],
  ])
})

it.each([
  ['searching', '/ablage?ordner=ohne&q=Winter'],
  ['filtering', '/ablage?ordner=ohne&typ=info'],
] as const)('can undo a dissolved folder after %s', async (action, address) => {
  const folders = [haus]
  const { user, writes } = renderShelf({
    initialPath: '/ablage?ordner=7',
    folders,
    respond(path, init) {
      if (path === '/api/folders/7/dissolve/preview')
        return Response.json({ letters: 2, nowUnfiled: 1, newlyFiled: 0 })
      if (path === '/api/folders/7/dissolve' && init?.method === 'POST') {
        folders.pop()
        return new Response(null, { status: 204 })
      }
      if (path === '/api/folders/7/restore' && init?.method === 'POST') {
        folders.push(haus)
        return new Response(null, { status: 204 })
      }
    },
  })

  await user.click(
    await screen.findByRole('button', { name: 'Ordner bearbeiten' }),
  )
  await user.click(screen.getByRole('button', { name: 'Ordner auflösen' }))
  const confirmation = within(
    screen.getByRole('dialog', { name: 'Ordner auflösen?' }),
  )
  await user.click(
    await confirmation.findByRole('button', { name: 'Ordner auflösen' }),
  )
  expect(await screen.findByText('Ordner „Haus“ aufgelöst.')).toBeVisible()

  if (action === 'searching') {
    await user.type(
      screen.getByRole('searchbox', { name: 'Suche im Brieftext' }),
      'Winter',
    )
  } else {
    await user.click(screen.getByRole('button', { name: 'Filter' }))
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Typ' }),
      'info',
    )
  }
  await waitFor(() =>
    expect(screen.getByTestId('address')).toHaveTextContent(address),
  )
  await user.click(screen.getByRole('button', { name: 'Rückgängig' }))
  expect(await screen.findByText('„Haus“ steht wieder im Regal.')).toBeVisible()
  expect(screen.getByRole('link', { name: 'Haus, 2 Briefe' })).toBeVisible()
  expect(screen.getByTestId('address')).toHaveTextContent(address)
  expect(
    screen.queryByRole('button', { name: 'Rückgängig' }),
  ).not.toBeInTheDocument()
  expect(writes()).toEqual([
    ['POST', '/api/folders/7/dissolve/preview', undefined],
    ['POST', '/api/folders/7/dissolve', undefined],
    [
      'POST',
      '/api/folders/7/restore',
      { name: 'Haus', color: 'gruen', aiFiling: false, position: 1 },
    ],
  ])
})

it('shows an offline dissolution preview error without sending a request', async () => {
  const { user, writes } = renderShelf({
    initialPath: '/ablage?ordner=7',
    folders: [haus],
  })
  const edit = await screen.findByRole('button', { name: 'Ordner bearbeiten' })
  onTestFinished(() => onlineManager.setOnline(true))
  act(() => onlineManager.setOnline(false))
  await user.click(edit)
  await user.click(screen.getByRole('button', { name: 'Ordner auflösen' }))
  const confirmation = within(
    screen.getByRole('dialog', { name: 'Ordner auflösen?' }),
  )
  expect(
    await confirmation.findByText(
      'Keine Verbindung. Versuch es noch einmal, wenn du wieder online bist.',
    ),
  ).toBeVisible()
  expect(
    confirmation.queryByText('Vorschau wird geladen …'),
  ).not.toBeInTheDocument()
  expect(
    confirmation.getByRole('button', { name: 'Ordner auflösen' }),
  ).toBeDisabled()
  await user.click(confirmation.getByRole('button', { name: 'Zurück' }))
  expect(
    screen.getByRole('dialog', { name: 'Ordner bearbeiten' }),
  ).toBeVisible()
  expect(writes()).toEqual([])
})

it('saves folder edits, confirms dissolution and repeats undo after losing the first response', async () => {
  const folders = [haus]
  let restoreAttempts = 0
  const edited = {
    ...haus,
    name: 'Wohnen',
    color: 'orange',
    aiFiling: true,
  } satisfies Folder
  const { user, writes } = renderShelf({
    initialPath: '/ablage?ordner=7',
    folders,
    respond(path, init) {
      if (path === '/api/folders/7/dissolve/preview')
        return Response.json({ letters: 2, nowUnfiled: 1, newlyFiled: 0 })
      if (path === '/api/folders/7/dissolve') {
        folders.pop()
        return new Response(null, { status: 204 })
      }
      if (path === '/api/folders/7/restore' && init?.method === 'POST') {
        folders[0] = edited
        restoreAttempts += 1
        if (restoreAttempts === 1) throw new TypeError('fetch failed')
        return new Response(null, { status: 204 })
      }
      if (path === '/api/folders/7' && init?.method === 'PATCH') {
        folders[0] = edited
        return new Response(null, { status: 204 })
      }
    },
  })

  await user.click(
    await screen.findByRole('button', { name: 'Ordner bearbeiten' }),
  )
  const editor = within(
    screen.getByRole('dialog', { name: 'Ordner bearbeiten' }),
  )
  expect(editor.getByRole('radio', { name: 'Nein' })).toBeChecked()
  await user.clear(editor.getByRole('textbox', { name: 'Name' }))
  await user.type(editor.getByRole('textbox', { name: 'Name' }), 'Wohnen')
  await user.click(editor.getByRole('radio', { name: 'Orange' }))
  await user.click(editor.getByRole('radio', { name: 'Ja' }))
  await user.click(editor.getByRole('button', { name: 'Speichern' }))
  expect(await screen.findByRole('heading', { name: 'Wohnen' })).toBeVisible()

  await user.click(screen.getByRole('button', { name: 'Ordner bearbeiten' }))
  await user.click(screen.getByRole('button', { name: 'Ordner auflösen' }))
  const confirmation = within(
    screen.getByRole('dialog', { name: 'Ordner auflösen?' }),
  )
  expect(
    await confirmation.findByText(
      '1 Brief liegt danach in keinem Ordner mehr.',
    ),
  ).toBeVisible()
  expect(
    confirmation.getByText(
      '„Wohnen“ bleibt als Schlagwort an Briefen, die du von Hand dort abgelegt hast oder für die PostFuchs den Ordner vorgeschlagen hat. Ablagen durch Regeln oder Vorgänge fallen weg.',
    ),
  ).toBeVisible()
  expect(writes()).toEqual([
    [
      'PATCH',
      '/api/folders/7',
      { name: 'Wohnen', color: 'orange', aiFiling: true },
    ],
    ['POST', '/api/folders/7/dissolve/preview', undefined],
  ])
  await user.click(
    confirmation.getByRole('button', { name: 'Ordner auflösen' }),
  )
  expect(await screen.findByText('Ordner „Wohnen“ aufgelöst.')).toBeVisible()
  await waitFor(() =>
    expect(
      screen.queryByRole('link', { name: 'Wohnen, 2 Briefe' }),
    ).not.toBeInTheDocument(),
  )

  await user.click(screen.getByRole('button', { name: 'Rückgängig' }))
  expect(
    await screen.findByText('Die Anfrage konnte nicht verarbeitet werden.'),
  ).toBeVisible()
  const undoRequest = [
    'POST',
    '/api/folders/7/restore',
    { name: 'Wohnen', color: 'orange', aiFiling: true, position: 1 },
  ]
  expect(writes().slice(3)).toEqual([undoRequest])
  expect(screen.getByRole('button', { name: 'Rückgängig' })).toBeEnabled()
  await user.click(screen.getByRole('button', { name: 'Rückgängig' }))
  expect(
    await screen.findByText('„Wohnen“ steht wieder im Regal.'),
  ).toBeVisible()
  expect(screen.getByRole('link', { name: 'Wohnen, 2 Briefe' })).toBeVisible()
  await waitFor(() =>
    expect(
      screen.queryByRole('button', { name: 'Rückgängig' }),
    ).not.toBeInTheDocument(),
  )
  expect(writes().slice(2)).toEqual([
    ['POST', '/api/folders/7/dissolve', undefined],
    undoRequest,
    undoRequest,
  ])
})
