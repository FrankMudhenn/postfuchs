import '@testing-library/jest-dom/vitest'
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
import {
  createMemoryRouter,
  MemoryRouter,
  RouterProvider,
  useLocation,
} from 'react-router'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type {
  DocumentListItem,
  DocumentListResponse,
  DocumentSelectionResponse,
  SessionResponse,
} from '@postfuchs/shared'
import { SaveNoticeProvider } from '@/components/save-notice'
import { sessionKey } from '@/lib/api'
import { changeTrash } from '@/lib/trash'
import { FilingPage } from './filing'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  localStorage.clear()
  sessionStorage.clear()
  onlineManager.setOnline(true)
  vi.unstubAllGlobals()
})

function CurrentAddress() {
  const { pathname, search } = useLocation()
  return (
    <span hidden data-testid="current-address">
      {pathname}
      {search}
    </span>
  )
}

function renderFiling(
  legacyFolder: boolean,
  respond?: (
    path: string,
    init?: RequestInit,
  ) => Response | Promise<Response> | undefined,
  initialPath = '/ablage?ordner=alle',
  dataRouter = false,
) {
  if (typeof matchMedia !== 'function')
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const path = String(input)
    const response = respond?.(path, init)
    if (response) return response
    if (path.startsWith('/api/documents/selection?'))
      return selectionReply(path, [
        filingLetter(57, 'Leuchtturmpost.pdf'),
        filingLetter(56, 'Parkpost.pdf'),
        filingLetter(55, 'Gartenpost.pdf'),
      ])
    if (path.startsWith('/api/documents?'))
      return Response.json({
        items: [],
        total: 0,
        page: 1,
        pageSize: 50,
        pageCount: 1,
        refresh: null,
      })
    switch (path) {
      case '/api/ingestion':
        return Response.json({
          working: true,
          legacyFolder,
          lastIngestedAt: null,
          problems: [],
          moreProblems: 0,
          rescannedInTrash: 0,
        })
      case '/api/documents/filters':
        return Response.json({ senders: [], tags: [], years: [], cases: [] })
      case '/api/contracts':
        return Response.json({ items: [] })
      case '/api/senders':
        return Response.json({ items: [], suggestionCount: 0 })
      default:
        return Response.json(
          { message: 'Erfundener Upload-Fehler.' },
          { status: 409 },
        )
    }
  })
  vi.stubGlobal('fetch', fetchMock)
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  client.setQueryData(sessionKey, {
    account: { id: 7 },
    generation: 'sitzung-1',
  })
  const filing = (
    <>
      <SaveNoticeProvider>
        <FilingPage />
      </SaveNoticeProvider>
      <CurrentAddress />
    </>
  )
  const router = createMemoryRouter(
    [
      { path: '/ablage', element: filing },
      { path: '/ablage/:id', element: <h1>Brief geöffnet</h1> },
    ],
    { initialEntries: [initialPath] },
  )
  const view = render(
    <QueryClientProvider client={client}>
      {dataRouter ? (
        <RouterProvider router={router} />
      ) : (
        <MemoryRouter initialEntries={[initialPath]}>{filing}</MemoryRouter>
      )}
    </QueryClientProvider>,
  )
  return {
    fetchMock,
    client,
    router,
    container: view.container,
    unmount: view.unmount,
  }
}

function filingLetter(id: number, originalFileName: string): DocumentListItem {
  return {
    id,
    letterDate: null,
    receivedAt: '2026-11-03 08:00:00',
    summary: null,
    docType: null,
    sender: null,
    originalFileName,
    source: 'scan',
    legacy: false,
    status: 'fertig',
    qualityWarning: null,
    caseId: null,
    openPaymentId: null,
    openTaskId: null,
    openTaskDocumentId: null,
    letterState: null,
    tags: [],
    folders: [],
  }
}

function selectionResponse(letters: DocumentListItem[]) {
  return Response.json({
    items: letters.map((item) => ({ ...item, analysisRevision: 0 })),
  } satisfies DocumentSelectionResponse)
}

function selectionReply(path: string, letters: DocumentListItem[]) {
  const ids =
    new URLSearchParams(path.split('?')[1]).get('ids')?.split(',') ?? []
  return selectionResponse(
    ids.flatMap((id) => letters.filter((item) => String(item.id) === id)),
  )
}

function filingReply(overrides: Partial<DocumentListResponse> = {}) {
  return Response.json({
    items: [filingLetter(57, 'Leuchtturmpost.pdf')],
    total: 2970,
    page: 1,
    pageSize: 50,
    pageCount: 60,
    refresh: null,
    ...overrides,
  } satisfies DocumentListResponse)
}

it.each([
  [
    'aus der Adresse',
    '20',
    '?seite=3&groesse=100',
    '/api/documents?seite=3&groesse=100',
  ],
  [
    'aus dem Speicher',
    '20',
    '?ordner=alle',
    '/api/documents?seite=1&groesse=20',
  ],
  [
    'als Standard',
    '30',
    '?seite=0&groesse=30',
    '/api/documents?seite=1&groesse=50',
  ],
])('uses the filing page size %s', async (_label, stored, query, expected) => {
  localStorage.setItem('postfuchs.ablage.groesse', stored)
  const { fetchMock } = renderFiling(false, undefined, `/ablage${query}`)
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith(expected, expect.anything()),
  )
})

it('replaces an address beyond the last filing page with the page returned by the server', async () => {
  const { fetchMock, router } = renderFiling(
    false,
    (path) => {
      if (
        path === '/api/documents?seite=9&groesse=50' ||
        path === '/api/documents?seite=3&groesse=50'
      )
        return filingReply({ page: 3, total: 110, pageCount: 3 })
    },
    '/ablage?seite=9',
    true,
  )
  await waitFor(() =>
    expect(router.state.location.search).toBe('?seite=3&groesse=50'),
  )
  expect(router.state.historyAction).toBe('REPLACE')
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/documents?seite=9&groesse=50',
    expect.anything(),
  )
  expect(
    await screen.findByRole('link', { name: 'Leuchtturmpost.pdf' }),
  ).toBeVisible()
})

it('keeps the previous page visible and locked while loading, and moves focus only for the lower pager', async () => {
  const user = userEvent.setup()
  const second = Promise.withResolvers<Response>()
  const { fetchMock, router } = renderFiling(
    false,
    (path) => {
      if (path === '/api/documents?seite=1&groesse=50') return filingReply()
      if (path === '/api/documents?seite=2&groesse=50') return second.promise
      if (path === '/api/documents?seite=60&groesse=50')
        return filingReply({
          page: 60,
          items: [filingLetter(55, 'Gartenpost.pdf')],
        })
    },
    '/ablage?ordner=alle',
    true,
  )

  const top = within(
    await screen.findByRole('navigation', { name: 'Seiten oben' }),
  )
  const bottom = within(
    screen.getByRole('navigation', { name: 'Seiten unten' }),
  )
  expect(top.getByRole('button', { name: 'Erste Seite' })).toHaveAttribute(
    'aria-disabled',
    'true',
  )
  expect(top.getByRole('button', { name: 'Zurück' })).toHaveAttribute(
    'aria-disabled',
    'true',
  )
  const next = top.getByRole('button', { name: 'Weiter' })
  await user.click(next)
  expect(router.state.location.search).toBe('?ordner=alle&groesse=50&seite=2')
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/documents?seite=2&groesse=50',
    expect.anything(),
  )
  expect(screen.getByRole('link', { name: 'Leuchtturmpost.pdf' })).toBeVisible()
  expect(screen.getByRole('list', { busy: true })).toBeVisible()
  expect(
    screen.getByRole('checkbox', { name: 'In den Korb: Leuchtturmpost.pdf' }),
  ).toBeDisabled()
  expect(
    screen.getByRole('button', { name: 'Zuordnen: Leuchtturmpost.pdf' }),
  ).toBeDisabled()
  expect(next).toHaveAttribute('aria-disabled', 'true')
  expect(top.getByText('Seite wird geladen …')).toBeVisible()
  expect(top.queryByText(/^Seite 1 von/u)).not.toBeInTheDocument()
  const size = top.getByRole('combobox', { name: 'Briefe je Seite' })
  expect(size).toHaveAttribute('aria-disabled', 'true')
  fireEvent.change(size, { target: { value: '20' } })
  expect(router.state.location.search).toBe('?ordner=alle&groesse=50&seite=2')
  expect(size).toHaveValue('50')
  expect(next).toHaveFocus()
  second.resolve(
    filingReply({ page: 2, items: [filingLetter(56, 'Parkpost.pdf')] }),
  )

  expect(
    await screen.findByRole('link', { name: 'Parkpost.pdf' }),
  ).toBeVisible()
  expect(
    screen.queryByRole('link', { name: 'Leuchtturmpost.pdf' }),
  ).not.toBeInTheDocument()
  expect(top.getByText('Seite 2 von 60 · 2.970 Briefe')).toBeVisible()
  expect(top.queryByText('Seite wird geladen …')).not.toBeInTheDocument()
  expect(next).toHaveFocus()
  await user.click(bottom.getByRole('button', { name: 'Letzte Seite' }))
  expect(
    await screen.findByRole('link', { name: 'Gartenpost.pdf' }),
  ).toBeVisible()
  expect(top.getByRole('button', { name: 'Weiter' })).toHaveAttribute(
    'aria-disabled',
    'true',
  )
  expect(top.getByRole('button', { name: 'Letzte Seite' })).toHaveAttribute(
    'aria-disabled',
    'true',
  )
  await waitFor(() =>
    expect(screen.getByRole('heading', { name: 'Alle Briefe' })).toHaveFocus(),
  )
})

it('shows no empty state and no old count while another search loads', async () => {
  const other = Promise.withResolvers<Response>()
  const { router, container } = renderFiling(
    false,
    (path) => {
      if (path === '/api/documents?q=Rechnun&seite=1&groesse=50')
        return filingReply({ items: [], total: 0, pageCount: 1 })
      if (path === '/api/documents?q=Rechnung&seite=1&groesse=50')
        return other.promise
    },
    '/ablage?q=Rechnun',
    true,
  )
  expect(
    await screen.findByText('Keine passenden Briefe gefunden.'),
  ).toBeVisible()
  expect(screen.getByText('0 Briefe')).toBeVisible()

  await act(() => router.navigate('/ablage?q=Rechnung'))
  expect(
    screen.queryByText('Keine passenden Briefe gefunden.'),
  ).not.toBeInTheDocument()
  expect(container.querySelector('img[src*="no-results"]')).toBeNull()
  expect(screen.queryByText('0 Briefe')).not.toBeInTheDocument()
  expect(screen.getByText('Briefe werden geladen …')).toBeVisible()
  expect(screen.getByRole('list', { busy: true })).toBeInTheDocument()

  other.resolve(
    filingReply({
      items: [filingLetter(57, 'Leuchtturmpost.pdf')],
      total: 1,
      pageCount: 1,
    }),
  )
  expect(
    await screen.findByRole('link', { name: 'Leuchtturmpost.pdf' }),
  ).toBeVisible()
  expect(screen.getByText('1 Brief')).toBeVisible()
  expect(screen.queryByRole('list', { busy: true })).not.toBeInTheDocument()
})

it('keeps the count while paging within the same search', async () => {
  const user = userEvent.setup()
  const second = Promise.withResolvers<Response>()
  renderFiling(
    false,
    (path) => {
      if (path === '/api/documents?seite=1&groesse=50') return filingReply()
      if (path === '/api/documents?seite=2&groesse=50') return second.promise
    },
    '/ablage?ordner=alle',
    true,
  )
  const top = within(
    await screen.findByRole('navigation', { name: 'Seiten oben' }),
  )
  expect(screen.getByText('2.970 Briefe')).toBeVisible()
  await user.click(top.getByRole('button', { name: 'Weiter' }))
  expect(screen.getByRole('list', { busy: true })).toBeVisible()
  expect(screen.getByText('2.970 Briefe')).toBeVisible()
  second.resolve(filingReply({ page: 2 }))
  expect(await top.findByText('Seite 2 von 60 · 2.970 Briefe')).toBeVisible()
})

it('waits for a fresh answer before correcting the page from an outdated cached one', async () => {
  const user = userEvent.setup()
  const fresh = Promise.withResolvers<Response>()
  let thirdPageRequests = 0
  const { router } = renderFiling(
    false,
    (path) => {
      if (path === '/api/documents?seite=2&groesse=50')
        return filingReply({
          page: 2,
          pageCount: 3,
          items: [filingLetter(56, 'Parkpost.pdf')],
        })
      if (path === '/api/documents?seite=3&groesse=50') {
        thirdPageRequests += 1
        if (thirdPageRequests > 1) return fresh.promise
        return filingReply({
          page: 2,
          pageCount: 2,
          items: [filingLetter(56, 'Parkpost.pdf')],
        })
      }
    },
    '/ablage?seite=3',
    true,
  )
  await waitFor(() =>
    expect(router.state.location.search).toBe('?seite=2&groesse=50'),
  )
  const top = within(screen.getByRole('navigation', { name: 'Seiten oben' }))
  expect(await top.findByText('Seite 2 von 3 · 2.970 Briefe')).toBeVisible()

  await user.click(top.getByRole('button', { name: 'Weiter' }))
  await act(async () => {})
  expect(thirdPageRequests).toBe(2)
  expect(router.state.location.search).toBe('?seite=3&groesse=50')
  // The cached rows belong to page 2: locked until page 3 arrives.
  expect(screen.getByRole('list', { busy: true })).toBeVisible()
  expect(
    screen.getByRole('checkbox', { name: 'In den Korb: Parkpost.pdf' }),
  ).toBeDisabled()
  expect(top.getByText('Seite wird geladen …')).toBeVisible()
  fresh.resolve(
    filingReply({
      page: 3,
      pageCount: 3,
      items: [filingLetter(55, 'Gartenpost.pdf')],
    }),
  )
  expect(
    await screen.findByRole('link', { name: 'Gartenpost.pdf' }),
  ).toBeVisible()
  expect(router.state.location.search).toBe('?seite=3&groesse=50')
  expect(screen.queryByRole('list', { busy: true })).not.toBeInTheDocument()
  expect(top.getByText('Seite 3 von 3 · 2.970 Briefe')).toBeVisible()
})

it('does not bring a returned letter back into view when a refresh corrects the page', async () => {
  let shrunk = false
  const { router } = renderFiling(
    false,
    (path) => {
      if (path === '/api/documents?seite=3&groesse=50')
        return shrunk
          ? filingReply({ page: 2, pageCount: 2 })
          : filingReply({ page: 3, pageCount: 3 })
      if (path === '/api/documents?seite=2&groesse=50')
        return filingReply({ page: 2, pageCount: 2 })
    },
    '/ablage?ordner=alle',
    true,
  )
  await act(() =>
    router.navigate('/ablage?seite=3', { state: { letterId: 57 } }),
  )
  const letter = await screen.findByRole('link', { name: 'Leuchtturmpost.pdf' })
  await waitFor(() => expect(letter).toHaveFocus())
  const search = screen.getByRole('searchbox', { name: 'Suche im Brieftext' })
  act(() => search.focus())

  shrunk = true
  act(() => {
    focusManager.setFocused(false)
    focusManager.setFocused(true)
  })
  onTestFinished(() => focusManager.setFocused(undefined))
  await waitFor(() =>
    expect(router.state.location.search).toBe('?seite=2&groesse=50'),
  )
  await act(async () => {})
  expect(screen.getByRole('link', { name: 'Leuchtturmpost.pdf' })).toBe(letter)
  expect(search).toHaveFocus()
})

it('says that the next page waits for the connection', async () => {
  const user = userEvent.setup()
  renderFiling(
    false,
    (path) => {
      if (path === '/api/documents?seite=1&groesse=50') return filingReply()
      if (path === '/api/documents?seite=2&groesse=50')
        return filingReply({
          page: 2,
          items: [filingLetter(56, 'Parkpost.pdf')],
        })
    },
    '/ablage?ordner=alle',
    true,
  )
  const top = within(
    await screen.findByRole('navigation', { name: 'Seiten oben' }),
  )
  act(() => onlineManager.setOnline(false))
  await user.click(top.getByRole('button', { name: 'Weiter' }))
  expect(
    await top.findByText(
      'Keine Verbindung – die Seite lädt, sobald du wieder online bist.',
    ),
  ).toBeVisible()
  expect(top.queryByText('Seite wird geladen …')).not.toBeInTheDocument()

  act(() => onlineManager.setOnline(true))
  expect(
    await screen.findByRole('link', { name: 'Parkpost.pdf' }),
  ).toBeVisible()
  expect(top.getByText('Seite 2 von 60 · 2.970 Briefe')).toBeVisible()
})

it.each([
  {
    size: '20',
    address: '?ordner=alle&seite=6&groesse=20',
    api: '/api/documents?seite=6&groesse=20',
  },
  {
    size: '100',
    address: '?ordner=alle&seite=2&groesse=100',
    api: '/api/documents?seite=2&groesse=100',
  },
])(
  'opens the page with the first letter shown so far when switching from 50 to $size, keeping the focus',
  async ({ size, address, api }) => {
    const user = userEvent.setup()
    const { fetchMock, router } = renderFiling(
      false,
      (path) => {
        if (path === '/api/documents?seite=3&groesse=50')
          return filingReply({ page: 3 })
        if (path === '/api/documents?seite=6&groesse=20')
          return filingReply({ page: 6, pageSize: 20, pageCount: 149 })
        if (path === '/api/documents?seite=2&groesse=100')
          return filingReply({ page: 2, pageSize: 100, pageCount: 30 })
      },
      '/ablage?ordner=alle&seite=3&groesse=50',
      true,
    )
    const top = within(
      await screen.findByRole('navigation', { name: 'Seiten oben' }),
    )
    expect(top.getByText('Seite 3 von 60 · 2.970 Briefe')).toBeVisible()
    await user.selectOptions(
      top.getByRole('combobox', { name: 'Briefe je Seite' }),
      size,
    )
    expect(router.state.location.search).toBe(address)
    expect(fetchMock).toHaveBeenCalledWith(api, expect.anything())
    expect(localStorage.getItem('postfuchs.ablage.groesse')).toBe(size)
    const select = top.getByRole('combobox', { name: 'Briefe je Seite' })
    await waitFor(() => expect(select).toHaveValue(size))
    expect(select).toHaveFocus()
  },
)

it.each([
  {
    change: 'page',
    initial: '?ordner=alle&groesse=50',
    next: '?ordner=alle&groesse=50&seite=2',
    request: '/api/documents?seite=2&groesse=50',
  },
  {
    change: 'size',
    initial: '?ordner=alle&groesse=50&seite=3',
    next: '?ordner=alle&groesse=20&seite=6',
    request: '/api/documents?seite=6&groesse=20',
  },
  {
    change: 'filter',
    initial: '?ordner=alle&groesse=50&seite=3',
    next: '?ordner=alle&groesse=50&typ=info',
    request: '/api/documents?typ=info&seite=1&groesse=50',
  },
])(
  'keeps collecting letters after a $change change',
  async ({ change, initial, next, request }) => {
    const user = userEvent.setup()
    const items = [
      filingLetter(57, 'Leuchtturmpost.pdf'),
      filingLetter(56, 'Parkpost.pdf'),
      filingLetter(55, 'Gartenpost.pdf'),
    ]
    const { fetchMock, router } = renderFiling(
      false,
      (path) => {
        switch (path) {
          case '/api/documents?seite=1&groesse=50':
            return filingReply({ items })
          case '/api/documents?typ=info&seite=1&groesse=50':
            return filingReply({ items: [filingLetter(19, 'Filterpost.pdf')] })
          case '/api/documents/selection?ids=57,19':
            return selectionReply(path, [
              ...items,
              filingLetter(19, 'Filterpost.pdf'),
            ])
          case '/api/documents?seite=3&groesse=50':
            return filingReply({ items, page: 3 })
          case '/api/documents?seite=2&groesse=50':
            return filingReply({ items: [items[1]!], page: 2 })
          case '/api/documents?seite=6&groesse=20':
            return filingReply({ items, page: 6, pageSize: 20, pageCount: 149 })
        }
      },
      `/ablage${initial}`,
      true,
    )
    const top = within(
      await screen.findByRole('navigation', { name: 'Seiten oben' }),
    )

    if (change === 'size') {
      await user.click(
        screen.getByRole('checkbox', {
          name: 'Alle auf dieser Seite in den Korb',
        }),
      )
      expect(screen.getByText('3 von 3 auf dieser Seite im Korb')).toBeVisible()
      await user.selectOptions(
        top.getByRole('combobox', { name: 'Briefe je Seite' }),
        '20',
      )
    } else {
      const selected = screen.getByRole('checkbox', {
        name: 'In den Korb: Leuchtturmpost.pdf',
      })
      await user.click(selected)
      expect(selected).toBeChecked()
      if (change === 'filter') {
        await user.click(screen.getByRole('button', { name: 'Filter' }))
        await user.selectOptions(
          screen.getByRole('combobox', { name: 'Typ' }),
          'info',
        )
      } else {
        await user.click(top.getByRole('button', { name: 'Weiter' }))
      }
    }

    expect(router.state.location.search).toBe(next)
    expect(fetchMock).toHaveBeenCalledWith(request, expect.anything())
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    const basket = within(screen.getByRole('region', { name: 'Korb' }))
    const kept = await basket.findByRole('link', { name: 'Leuchtturmpost.pdf' })
    expect(kept).toBeVisible()
    expect(
      screen.queryByRole('button', { name: 'Hinweis schließen' }),
    ).not.toBeInTheDocument()

    if (change === 'size') {
      expect(
        screen.getByRole('checkbox', {
          name: 'Alle auf dieser Seite in den Korb',
        }),
      ).toBeChecked()
      expect(basket.getByText('Alle stehen auf dieser Seite.')).toBeVisible()
    } else {
      expect(
        basket.getByText('Keiner davon steht auf dieser Seite.'),
      ).toBeVisible()
      const newName = change === 'filter' ? 'Filterpost.pdf' : 'Parkpost.pdf'
      const nextLetter = await screen.findByRole('checkbox', {
        name: `In den Korb: ${newName}`,
      })
      await user.click(nextLetter)
      expect(await basket.findByRole('link', { name: newName })).toBeVisible()
      expect(
        basket.getByRole('link', { name: 'Leuchtturmpost.pdf' }),
      ).toBeVisible()
      expect(
        basket.getByText('Ein Brief davon steht nicht auf dieser Seite.'),
      ).toBeVisible()
      await user.click(
        screen.getByRole('checkbox', {
          name: 'Alle auf dieser Seite in den Korb',
        }),
      )
      expect(
        basket.queryByRole('link', { name: newName }),
      ).not.toBeInTheDocument()
      expect(
        basket.getByRole('link', { name: 'Leuchtturmpost.pdf' }),
      ).toBeVisible()
    }
  },
)

it('keeps the basket when the search address changes after typing', async () => {
  vi.useFakeTimers()
  const { fetchMock, router } = renderFiling(
    false,
    (path) => {
      if (path === '/api/documents?q=Leuchtturm&seite=2&groesse=50')
        return filingReply({ page: 2 })
      if (path === '/api/documents?q=Bootshaus&seite=1&groesse=50')
        return filingReply()
    },
    '/ablage?q=Leuchtturm&seite=2',
    true,
  )
  const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
  await advance(2)
  const selected = screen.getByRole('checkbox', {
    name: 'In den Korb: Leuchtturmpost.pdf',
  })
  fireEvent.click(selected)
  const search = screen.getByRole('searchbox', { name: 'Suche im Brieftext' })
  fireEvent.change(search, { target: { value: 'Bootshaus' } })
  await advance(299)
  expect(router.state.location.search).toBe('?q=Leuchtturm&seite=2')
  expect(selected).toBeChecked()
  expect(
    screen.queryByRole('button', { name: 'Hinweis schließen' }),
  ).not.toBeInTheDocument()

  await advance(1)
  expect(router.state.location.search).toBe('?q=Bootshaus')
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/documents?q=Bootshaus&seite=1&groesse=50',
    expect.anything(),
  )
  expect(search).toHaveValue('Bootshaus')
  expect(selected).toBeChecked()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(
    screen.queryByRole('button', { name: 'Hinweis schließen' }),
  ).not.toBeInTheDocument()
})

it('opens a basket letter at once and keeps its return address', async () => {
  const user = userEvent.setup()
  const { router } = renderFiling(
    false,
    (path) => {
      if (path === '/api/documents?q=Leuchtturm&seite=2&groesse=50')
        return filingReply({ page: 2 })
    },
    '/ablage?q=Leuchtturm&seite=2',
    true,
  )
  const selected = await screen.findByRole('checkbox', {
    name: 'In den Korb: Leuchtturmpost.pdf',
  })
  await user.click(selected)
  expect(selected).toBeChecked()
  await user.click(
    await within(screen.getByRole('region', { name: 'Korb' })).findByRole(
      'link',
      {
        name: 'Leuchtturmpost.pdf',
      },
    ),
  )
  expect(screen.getByRole('heading', { name: 'Brief geöffnet' })).toBeVisible()
  expect(router.state.location.pathname).toBe('/ablage/57')
  expect(router.state.location.state).toEqual({
    returnTo: 'q=Leuchtturm&seite=2',
  })
})

it('restores the basket on a new render and moves focus to it from the list', async () => {
  const user = userEvent.setup()
  const respond = (path: string) =>
    path === '/api/documents?seite=1&groesse=50' ? filingReply() : undefined
  const first = renderFiling(false, respond)
  await user.click(
    await screen.findByRole('checkbox', {
      name: 'In den Korb: Leuchtturmpost.pdf',
    }),
  )
  first.unmount()

  const { fetchMock } = renderFiling(false, respond)
  const basket = within(screen.getByRole('region', { name: 'Korb' }))
  expect(
    await basket.findByRole('link', { name: 'Leuchtturmpost.pdf' }),
  ).toBeVisible()
  expect(
    await screen.findByRole('checkbox', {
      name: 'In den Korb: Leuchtturmpost.pdf',
    }),
  ).toBeChecked()
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/documents/selection?ids=57',
    expect.anything(),
  )
  const heading = basket.getByRole('heading', { name: 'Korb' })
  await user.click(screen.getByRole('button', { name: 'Zum Korb' }))
  expect(heading).toHaveFocus()
  await user.click(basket.getByRole('button', { name: 'Korb leeren' }))
  expect(heading).toHaveFocus()
  expect(basket.getByText('leer')).toBeVisible()
})

it('moves focus to the next removal button, the previous one, and then the basket heading', async () => {
  const user = userEvent.setup()
  sessionStorage.setItem(
    'postfuchs.ablage.korb',
    '{"accountId":7,"session":"sitzung-1","ids":[57,56,55]}',
  )
  renderFiling(false)
  const basket = within(screen.getByRole('region', { name: 'Korb' }))
  const middle = await basket.findByRole('button', {
    name: 'Aus dem Korb nehmen: Parkpost.pdf',
  })
  await user.click(middle)
  const last = basket.getByRole('button', {
    name: 'Aus dem Korb nehmen: Gartenpost.pdf',
  })
  expect(last).toHaveFocus()
  await user.click(last)
  const first = basket.getByRole('button', {
    name: 'Aus dem Korb nehmen: Leuchtturmpost.pdf',
  })
  expect(first).toHaveFocus()
  await user.click(first)
  expect(basket.getByRole('heading', { name: 'Korb' })).toHaveFocus()
  expect(basket.getByText('leer')).toBeVisible()
})

it('shows ten letters first and explains why assignment is disabled for 51 loaded letters', async () => {
  const user = userEvent.setup()
  const items = Array.from({ length: 51 }, (_, index) =>
    filingLetter(index + 1, `Brief-${index + 1}.pdf`),
  )
  sessionStorage.setItem(
    'postfuchs.ablage.korb',
    JSON.stringify({
      accountId: 7,
      session: 'sitzung-1',
      ids: Array.from({ length: 51 }, (_, index) => index + 1),
    }),
  )
  renderFiling(false, (path) => {
    if (path.startsWith('/api/documents/selection?'))
      return selectionReply(path, items)
  })
  const basket = within(screen.getByRole('region', { name: 'Korb' }))
  expect(
    await basket.findByRole('link', { name: 'Brief-10.pdf' }),
  ).toBeVisible()
  expect(basket.getAllByRole('link')).toHaveLength(10)
  const assign = basket.getByRole('button', { name: 'Zuordnen … (51 Briefe)' })
  const hint =
    'Zuordnen geht mit höchstens 50 Briefen auf einmal. Nimm Briefe aus dem Korb.'
  expect(assign).toBeDisabled()
  expect(basket.getByText(hint)).toBeVisible()
  expect(assign).toHaveAccessibleDescription(hint)
  await user.click(basket.getByRole('button', { name: 'Alle 51 zeigen' }))
  expect(basket.getAllByRole('link')).toHaveLength(51)
  expect(basket.getByRole('link', { name: 'Brief-51.pdf' })).toBeVisible()
  await user.click(basket.getByRole('button', { name: 'Weniger zeigen' }))
  expect(basket.getAllByRole('link')).toHaveLength(10)
  await user.click(
    basket.getByRole('button', { name: 'Aus dem Korb nehmen: Brief-1.pdf' }),
  )
  expect(basket.queryByText(hint)).not.toBeInTheDocument()
  expect(
    basket.getByRole('button', { name: 'Zuordnen … (50 Briefe)' }),
  ).toBeEnabled()
})

it('locks the basket actions until the basket shows every letter, and says why', async () => {
  const user = userEvent.setup()
  const before = Promise.withResolvers<Response>()
  const after = Promise.withResolvers<Response>()
  const first = filingLetter(57, 'Leuchtturmpost.pdf')
  const later = filingLetter(56, 'Parkpost.pdf')
  renderFiling(false, (path) => {
    if (path.startsWith('/api/documents?'))
      return filingReply({ items: [first, later] })
    if (path === '/api/documents/selection?ids=57') return before.promise
    if (path === '/api/documents/selection?ids=57,56') return after.promise
  })
  await user.click(
    await screen.findByRole('checkbox', {
      name: 'In den Korb: Leuchtturmpost.pdf',
    }),
  )
  const basket = within(screen.getByRole('region', { name: 'Korb' }))
  const reason =
    'Die Briefe im Korb werden geladen. Danach kannst du wählen, was mit ihnen geschehen soll.'
  expect(basket.getByText('Wird geladen …')).toBeVisible()
  expect(basket.getByText(reason)).toBeVisible()
  for (const name of [
    'Zuordnen … (1 Brief)',
    'Analysieren',
    'In den Papierkorb',
  ]) {
    const button = basket.getByRole('button', { name })
    expect(button).toBeDisabled()
    expect(button).toHaveAccessibleDescription(reason)
  }
  // Taking letters out stays possible.
  expect(basket.getByRole('button', { name: 'Korb leeren' })).toBeEnabled()

  before.resolve(selectionResponse([first]))
  expect(
    await basket.findByRole('link', { name: 'Leuchtturmpost.pdf' }),
  ).toBeVisible()
  expect(
    basket.getByRole('button', { name: 'In den Papierkorb' }),
  ).toBeEnabled()
  expect(basket.queryByText(reason)).not.toBeInTheDocument()

  // A letter added later locks them again until it is shown.
  await user.click(
    screen.getByRole('checkbox', { name: 'In den Korb: Parkpost.pdf' }),
  )
  expect(basket.getByText(reason)).toBeVisible()
  expect(basket.getByRole('button', { name: 'Analysieren' })).toBeDisabled()
  after.resolve(selectionResponse([first, later]))
  expect(
    await basket.findByRole('link', { name: 'Parkpost.pdf' }),
  ).toBeVisible()
  expect(basket.getByRole('button', { name: 'Analysieren' })).toBeEnabled()
})

it('moves to the trash the letters in the basket at the click, not at opening', async () => {
  const user = userEvent.setup()
  sessionStorage.setItem(
    'postfuchs.ablage.korb',
    '{"accountId":7,"session":"sitzung-1","ids":[57,56]}',
  )
  let trashedElsewhere = false
  const { client, fetchMock } = renderFiling(false, (path) => {
    if (path.startsWith('/api/documents/selection?'))
      return selectionReply(
        path,
        trashedElsewhere
          ? [filingLetter(57, 'Leuchtturmpost.pdf')]
          : [
              filingLetter(57, 'Leuchtturmpost.pdf'),
              filingLetter(56, 'Parkpost.pdf'),
            ],
      )
    if (path === '/api/trash/preview')
      return Response.json({ count: 1, openPayments: 0, paidPayments: 0 })
    if (path === '/api/trash') return Response.json({ count: 1 })
  })
  const basket = within(screen.getByRole('region', { name: 'Korb' }))
  await basket.findByRole('link', { name: 'Parkpost.pdf' })
  await user.click(basket.getByRole('button', { name: 'In den Papierkorb' }))
  expect(
    screen.getByRole('dialog', { name: '2 Briefe in den Papierkorb legen?' }),
  ).toBeVisible()
  // Meanwhile letter 56 went to the trash elsewhere; the refresh takes it out.
  trashedElsewhere = true
  await act(() => client.invalidateQueries({ queryKey: ['documents'] }))
  const dialog = within(
    await screen.findByRole('dialog', {
      name: '1 Brief in den Papierkorb legen?',
    }),
  )
  const confirm = dialog.getByRole('button', { name: 'In den Papierkorb' })
  await waitFor(() => expect(confirm).toBeEnabled())
  await user.click(confirm)
  expect(await screen.findByText('1 Brief liegt im Papierkorb.')).toBeVisible()
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/trash',
    expect.objectContaining({ method: 'POST', body: '{"ids":[57]}' }),
  )
  expect(
    fetchMock.mock.calls.filter(([path]) => path === '/api/trash'),
  ).toHaveLength(1)
})

it('replaces the full-basket notice when a later answer finds a missing letter', async () => {
  const user = userEvent.setup()
  const pending = Promise.withResolvers<Response>()
  const existing = Array.from({ length: 499 }, (_, index) =>
    filingLetter(index + 1, `Brief-${index + 1}.pdf`),
  )
  const extra = filingLetter(501, 'Nordpost.pdf')
  const over = filingLetter(502, 'Südpost.pdf')
  sessionStorage.setItem(
    'postfuchs.ablage.korb',
    JSON.stringify({
      accountId: 7,
      session: 'sitzung-1',
      ids: Array.from({ length: 499 }, (_, index) => index + 1),
    }),
  )
  const { fetchMock } = renderFiling(false, (path) => {
    if (path.startsWith('/api/documents?'))
      return filingReply({
        items: [existing[0]!, extra, over],
        total: 3,
        pageCount: 1,
      })
    if (path.endsWith(',501')) return pending.promise
    if (path.startsWith('/api/documents/selection?'))
      return selectionReply(path, [...existing, extra])
  })
  const all = await screen.findByRole('checkbox', {
    name: 'Alle auf dieser Seite in den Korb',
  })
  expect(all).toBePartiallyChecked()
  await user.click(all)
  expect(all).toBePartiallyChecked()
  expect(screen.getByText('2 von 3 auf dieser Seite im Korb')).toBeVisible()
  expect(
    screen.getByRole('checkbox', { name: 'In den Korb: Südpost.pdf' }),
  ).toBeDisabled()
  const full =
    'Der Korb ist voll: Höchstens 500 Briefe passen hinein. Ein Brief ist nicht dazugekommen.'
  expect(screen.getByText(full)).toBeVisible()
  expect(
    fetchMock.mock.calls.some(([path]) => String(path).endsWith(',501')),
  ).toBe(true)

  pending.resolve(selectionResponse([...existing.slice(1), extra]))
  const missing =
    'Nicht mehr in der Ablage (gelöscht oder im Papierkorb) und aus dem Korb genommen: Brief-1.pdf.'
  expect(await screen.findByText(missing)).toBeVisible()
  expect(screen.queryByText(full)).not.toBeInTheDocument()
  expect(
    screen.getByRole('checkbox', { name: 'In den Korb: Brief-1.pdf' }),
  ).not.toBeChecked()
  expect(
    screen.getByRole('checkbox', { name: 'In den Korb: Nordpost.pdf' }),
  ).toBeChecked()
  await user.click(screen.getByRole('button', { name: 'Hinweis schließen' }))
  expect(screen.queryByText(missing)).not.toBeInTheDocument()
})

it('corrects the last page after a refresh without clearing or reporting a selection that still fits', async () => {
  vi.useFakeTimers()
  const reply = vi
    .fn()
    .mockImplementationOnce(() =>
      filingReply({ page: 3, total: 101, pageCount: 3, refresh: 'soon' }),
    )
    .mockImplementation(() =>
      filingReply({ page: 2, total: 100, pageCount: 2 }),
    )
  const { router } = renderFiling(
    false,
    (path) => {
      if (path === '/api/documents?seite=3&groesse=50') return reply()
      if (path === '/api/documents?seite=2&groesse=50')
        return filingReply({ page: 2, total: 100, pageCount: 2 })
    },
    '/ablage?seite=3',
    true,
  )
  await act(() => vi.advanceTimersByTimeAsync(2))
  const selected = screen.getByRole('checkbox', {
    name: 'In den Korb: Leuchtturmpost.pdf',
  })
  fireEvent.click(selected)
  await act(() => vi.advanceTimersByTimeAsync(5000))
  expect(router.state.location.search).toBe('?seite=2&groesse=50')
  expect(router.state.historyAction).toBe('REPLACE')
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(
    screen.queryByRole('button', { name: 'Hinweis schließen' }),
  ).not.toBeInTheDocument()
  expect(selected).toBeChecked()
})

it.each([
  {
    refresh: 'soon',
    initialStatus: 'in-arbeit',
    badge: 'Wird verarbeitet',
    before: 4997,
  },
  {
    refresh: 'later',
    initialStatus: 'wartet',
    badge: 'Wartet vor der Analyse',
    before: 59997,
  },
] as const)(
  'automatically refreshes $refresh at the requested interval and stops when finished',
  async ({ refresh, initialStatus, badge, before }) => {
    vi.useFakeTimers()
    const reply = vi
      .fn()
      .mockImplementationOnce(() =>
        filingReply({
          items: [
            { ...filingLetter(12, 'Lotsenpost.pdf'), status: initialStatus },
            filingLetter(57, 'Leuchtturmpost.pdf'),
          ],
          refresh,
        }),
      )
      .mockImplementation(() =>
        filingReply({
          items: [
            filingLetter(12, 'Lotsenpost.pdf'),
            filingLetter(57, 'Leuchtturmpost.pdf'),
          ],
        }),
      )
    const shelfReply = vi.fn(() =>
      Response.json({
        setUp: true,
        folders: [],
        unfiled: { letterCount: 1, years: [] },
        all: { letterCount: 2970, years: [] },
      }),
    )
    const { fetchMock } = renderFiling(false, (path) => {
      if (path === '/api/documents?seite=1&groesse=50') return reply()
      if (path === '/api/folders') return shelfReply()
    })
    const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
    await advance(2)
    expect(screen.getByText(badge)).toBeVisible()
    if (refresh === 'soon')
      expect(
        screen.getByText(
          'Ein Brief wird verarbeitet – die Liste zeigt den neuen Stand von selbst.',
        ),
      ).toBeVisible()
    const selection = screen.getByRole('checkbox', {
      name: 'In den Korb: Leuchtturmpost.pdf',
    })
    fireEvent.click(selection)
    await advance(before)
    expect(reply).toHaveBeenCalledTimes(1)
    expect(shelfReply).toHaveBeenCalledTimes(1)
    expect(screen.getByText(badge)).toBeVisible()
    await advance(3)
    expect(reply).toHaveBeenCalledTimes(2)
    expect(screen.queryByText(badge)).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Lotsenpost.pdf' })).toBeVisible()
    expect(selection).toBeChecked()
    expect(shelfReply).toHaveBeenCalledTimes(2)
    await advance(120_000)
    expect(reply).toHaveBeenCalledTimes(2)
    expect(shelfReply).toHaveBeenCalledTimes(2)
    expect(
      fetchMock.mock.calls.every(([, options]) => options?.method === 'GET'),
    ).toBe(true)
  },
)

it('removes a letter only when a refreshed basket answer omits it', async () => {
  vi.useFakeTimers()
  const item = filingLetter(57, 'Leuchtturmpost.pdf')
  let containsLetter = true
  const { client } = renderFiling(false, (path) => {
    if (path.startsWith('/api/documents?')) return filingReply()
    if (path === '/api/documents/selection?ids=57')
      return selectionResponse(containsLetter ? [item] : [])
  })
  const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
  await advance(2)
  const checkbox = screen.getByRole('checkbox', {
    name: 'In den Korb: Leuchtturmpost.pdf',
  })
  fireEvent.click(checkbox)
  await advance(2)
  expect(checkbox).toBeChecked()
  containsLetter = false
  await act(() => client.invalidateQueries({ queryKey: ['documents'] }))
  await advance(2)
  const notice =
    'Nicht mehr in der Ablage (gelöscht oder im Papierkorb) und aus dem Korb genommen: Leuchtturmpost.pdf.'
  expect(screen.getByText(notice)).toBeVisible()
  expect(checkbox).not.toBeChecked()
  expect(screen.getByText('leer')).toBeVisible()
})

it('keeps full-text search visible and remembers the filter panel across mounts', async () => {
  const user = userEvent.setup()
  const { unmount } = renderFiling(false)
  expect(
    screen.getByRole('searchbox', { name: 'Suche im Brieftext' }),
  ).toBeVisible()
  const button = screen.getByRole('button', { name: 'Filter' })
  expect(button).toHaveAttribute('aria-expanded', 'false')
  expect(
    screen.queryByRole('combobox', { name: 'Typ' }),
  ).not.toBeInTheDocument()
  await user.click(button)
  expect(button).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByRole('combobox', { name: 'Typ' })).toBeVisible()
  expect(screen.getByRole('combobox', { name: 'Quelle' })).toBeVisible()
  expect(
    screen.queryByRole('combobox', { name: 'Jahr' }),
  ).not.toBeInTheDocument()
  unmount()

  const reopened = renderFiling(false)
  const reopenedButton = screen.getByRole('button', { name: 'Filter' })
  expect(reopenedButton).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByRole('combobox', { name: 'Typ' })).toBeVisible()
  await user.click(reopenedButton)
  reopened.unmount()

  renderFiling(false)
  expect(screen.getByRole('button', { name: 'Filter' })).toHaveAttribute(
    'aria-expanded',
    'false',
  )
})

it('keeps a trailing space while updating the full-text search address', async () => {
  const user = userEvent.setup()
  renderFiling(false)
  const search = screen.getByRole('searchbox', { name: 'Suche im Brieftext' })
  const address = screen.getByTestId('current-address')

  await user.type(search, 'abc ')
  await waitFor(() =>
    expect(address.textContent).toBe('/ablage?ordner=alle&q=abc'),
  )
  await user.keyboard('def')
  expect(search).toHaveValue('abc def')
  await waitFor(() =>
    expect(address.textContent).toBe('/ablage?ordner=alle&q=abc+def'),
  )
})

it('shows both active filters while collapsed and removes only the chosen one', async () => {
  const user = userEvent.setup()
  renderFiling(
    false,
    (path) => {
      if (path === '/api/documents/filters')
        return Response.json({
          senders: [{ id: 5, name: 'Stadtwerke Musterstadt' }],
          tags: [],
          years: [],
          cases: [],
        })
    },
    '/ablage?absender=5&typ=rechnung',
  )

  expect(screen.getByRole('button', { name: 'Filter (2)' })).toHaveAttribute(
    'aria-expanded',
    'false',
  )
  const chips = within(screen.getByRole('list', { name: 'Aktive Filter' }))
  expect(chips.getAllByRole('listitem')).toHaveLength(2)
  expect(
    await chips.findByText('Absender: Stadtwerke Musterstadt'),
  ).toBeVisible()
  expect(chips.getByText('Typ: Rechnung')).toBeVisible()
  expect(
    chips.getByRole('button', { name: 'Filter Absender entfernen' }),
  ).toBeVisible()
  await user.click(chips.getByRole('button', { name: 'Filter Typ entfernen' }))
  expect(screen.getByTestId('current-address')).toHaveTextContent(
    /^\/ablage\?absender=5$/u,
  )
  expect(chips.getAllByRole('listitem')).toHaveLength(1)

  await user.click(screen.getByRole('button', { name: 'Filter (1)' }))
  expect(screen.getByRole('combobox', { name: 'Absender' })).toHaveValue(
    'Stadtwerke Musterstadt',
  )
})

it('counts and labels the document type separately from the case filter', async () => {
  const user = userEvent.setup()
  renderFiling(false, undefined, '/ablage?vorgang=5')

  const filter = screen.getByRole('button', { name: 'Filter' })
  const showAll = screen.getByRole('button', { name: 'Alle Briefe zeigen' })
  expect(showAll).toBeVisible()
  expect(
    screen.queryByRole('list', { name: 'Aktive Filter' }),
  ).not.toBeInTheDocument()
  await user.click(filter)
  expect(
    screen.queryByRole('button', { name: 'Filter zurücksetzen' }),
  ).not.toBeInTheDocument()

  await user.selectOptions(
    screen.getByRole('combobox', { name: 'Typ' }),
    'rechnung',
  )
  expect(screen.getByTestId('current-address')).toHaveTextContent(
    /^\/ablage\?vorgang=5&typ=rechnung$/u,
  )
  expect(filter).toHaveAccessibleName('Filter (1)')
  const chips = within(screen.getByRole('list', { name: 'Aktive Filter' }))
  expect(chips.getByRole('listitem')).toHaveTextContent(/^Typ: Rechnung$/u)
  expect(
    screen.getByRole('button', { name: 'Filter zurücksetzen' }),
  ).toBeVisible()

  await user.click(showAll)
  expect(screen.getByTestId('current-address')).toHaveTextContent(
    /^\/ablage\?typ=rechnung$/u,
  )
  expect(showAll).not.toBeInTheDocument()
})

it('resolves a saved sender absent from the filter options', async () => {
  const user = userEvent.setup()
  renderFiling(
    false,
    (path) => {
      if (path === '/api/senders/19')
        return Response.json({
          id: 19,
          name: 'Wombat Pegelwerk',
          kind: null,
          address: null,
          phone: null,
          email: null,
          website: null,
          notes: null,
          userFields: [],
          aliases: [],
          spellings: [],
          ibans: [],
          references: [],
          documents: [],
          cases: [],
          contracts: [],
          openPayments: [],
          history: { entries: [], transfers: [], yearTotals: [] },
          onBehalfLetters: [],
          suggestions: [],
        })
    },
    '/ablage?absender=19',
  )

  expect(await screen.findByText('Absender: Wombat Pegelwerk')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Filter (1)' }))
  expect(screen.getByRole('combobox', { name: 'Absender' })).toHaveValue(
    'Wombat Pegelwerk',
  )
})

it('searches senders after typing and selects the highlighted server result', async () => {
  const user = userEvent.setup()
  const { fetchMock } = renderFiling(false, (path) => {
    if (path === '/api/senders?q=Stad')
      return Response.json({
        items: [
          {
            id: 23,
            name: 'Stadtwerke Musterstadt',
            kind: null,
            aliases: [],
            documentCount: 2,
            openPaymentCount: 0,
            lastLetterDate: null,
            suggestionCount: 0,
          },
        ],
        suggestionCount: 0,
      })
  })

  await user.click(screen.getByRole('button', { name: 'Filter' }))
  const sender = screen.getByRole('combobox', { name: 'Absender' })
  await user.type(sender, 'Stad')
  expect(
    await screen.findByRole('option', { name: 'Stadtwerke Musterstadt' }),
  ).toBeVisible()
  expect(
    fetchMock.mock.calls
      .map(([path]) => String(path))
      .filter((path) => path.startsWith('/api/senders')),
  ).toEqual(['/api/senders?q=Stad'])
  await user.keyboard('{ArrowDown}')
  expect(
    within(screen.getByRole('listbox', { name: 'Absender' })).getByRole(
      'option',
      { selected: true },
    ),
  ).toHaveTextContent('Stadtwerke Musterstadt')
  await user.keyboard('{Enter}')
  expect(screen.getByTestId('current-address')).toHaveTextContent(
    /^\/ablage\?ordner=alle&absender=23$/u,
  )
  expect(sender).toHaveValue('Stadtwerke Musterstadt')
  expect(sender).toHaveAttribute('aria-expanded', 'false')
  expect(sender).toHaveFocus()
})

it('replaces the selected sender label when typing a new search after focusing', async () => {
  const user = userEvent.setup()
  const { fetchMock } = renderFiling(
    false,
    (path) => {
      if (path === '/api/documents/filters')
        return Response.json({
          senders: [{ id: 5, name: 'Stadtwerke' }],
          tags: [],
          years: [],
          cases: [],
        })
      if (path === '/api/senders?q=Bank')
        return Response.json({ items: [], suggestionCount: 0 })
    },
    '/ablage?absender=5',
  )

  await screen.findByText('Absender: Stadtwerke')
  await user.click(screen.getByRole('button', { name: 'Filter (1)' }))
  const sender = screen.getByRole('combobox', { name: 'Absender' })
  expect(sender).toHaveValue('Stadtwerke')
  await user.click(sender)
  await user.keyboard('Bank')

  expect(sender).toHaveValue('Bank')
  await waitFor(() =>
    expect(
      fetchMock.mock.calls
        .map(([path]) => String(path))
        .filter((path) => path.startsWith('/api/senders')),
    ).toEqual(['/api/senders?q=Bank']),
  )
})

it('filters loaded tags, shows at most eight matches and cancels typing with Escape', async () => {
  const user = userEvent.setup()
  const { fetchMock } = renderFiling(false, (path) => {
    if (path === '/api/documents/filters')
      return Response.json({
        senders: [],
        tags: [
          { id: 1, name: 'Ablesung A' },
          { id: 2, name: 'Ablesung B' },
          { id: 3, name: 'Ablesung C' },
          { id: 4, name: 'Ablesung D' },
          { id: 5, name: 'Ablesung E' },
          { id: 6, name: 'Ablesung F' },
          { id: 7, name: 'Ablesung G' },
          { id: 8, name: 'Ablesung H' },
          { id: 9, name: 'Ablesung I' },
          { id: 10, name: 'Steuer' },
        ],
        years: [],
        cases: [],
      })
  })

  await user.click(screen.getByRole('button', { name: 'Filter' }))
  const tag = screen.getByRole('combobox', { name: 'Schlagwort' })
  await user.type(tag, 'ABLES')
  const matches = within(
    await screen.findByRole('listbox', { name: 'Schlagwort' }),
  )
  expect(matches.getAllByRole('option')).toHaveLength(8)
  expect(matches.getByRole('option', { name: 'Ablesung A' })).toBeVisible()
  expect(
    matches.queryByRole('option', { name: 'Ablesung I' }),
  ).not.toBeInTheDocument()
  expect(
    matches.queryByRole('option', { name: 'Steuer' }),
  ).not.toBeInTheDocument()
  await user.keyboard('{ArrowUp}{Enter}')
  expect(screen.getByTestId('current-address')).toHaveTextContent(
    /^\/ablage\?ordner=alle&schlagwort=Ablesung\+H$/u,
  )
  await user.clear(tag)
  await user.type(tag, 'Steu')
  expect(matches.getAllByRole('option')).toHaveLength(1)
  expect(matches.getByRole('option', { name: 'Steuer' })).toBeVisible()
  await user.keyboard('{Escape}')
  expect(
    screen.queryByRole('listbox', { name: 'Schlagwort' }),
  ).not.toBeInTheDocument()
  expect(tag).toHaveValue('Ablesung H')
  expect(fetchMock).not.toHaveBeenCalledWith(
    expect.stringMatching(/^\/api\/(senders|tags)(?:[?/]|$)/u),
    expect.anything(),
  )
})

it('resets filters while keeping the shelf, year and full-text search', async () => {
  const user = userEvent.setup()
  renderFiling(
    false,
    undefined,
    '/ablage?ordner=7&jahr=2025&q=Beleg&typ=rechnung&quelle=privat&status=fertig&vorgang=4',
  )
  expect(
    screen.getByRole('button', { name: 'Alle Briefe zeigen' }),
  ).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Filter (3)' }))
  await user.click(screen.getByRole('button', { name: 'Filter zurücksetzen' }))
  expect(screen.getByTestId('current-address')).toHaveTextContent(
    /^\/ablage\?ordner=7&jahr=2025&q=Beleg$/u,
  )
  expect(
    screen.getByRole('searchbox', { name: 'Suche im Brieftext' }),
  ).toHaveValue('Beleg')
  expect(
    screen.queryByRole('button', { name: 'Alle Briefe zeigen' }),
  ).not.toBeInTheDocument()
})

it.each([
  [0, [], 'Keiner der Briefe im Korb wird analysiert.'],
  [1, [12], 'Ein Brief wird analysiert.'],
  [2, [12, 19], '2 Briefe werden analysiert.'],
] as const)(
  'reports %i started letters and removes only those the server started',
  async (queued, queuedIds, message) => {
    const user = userEvent.setup()
    const analysis = Promise.withResolvers<Response>()
    const items = [
      { ...filingLetter(12, 'Musterbrief.pdf'), status: 'wartet' },
      {
        ...filingLetter(19, 'Erfundener Bescheid.pdf'),
        status: 'nicht-analysiert',
      },
      { ...filingLetter(23, 'Weitere Testpost.pdf'), status: 'fertig' },
    ] satisfies DocumentListItem[]
    const { fetchMock } = renderFiling(false, (path, init) => {
      if (path === '/api/documents?seite=1&groesse=50')
        return filingReply({ items, total: 3, pageCount: 1 })
      if (path.startsWith('/api/documents/selection?'))
        return selectionReply(path, items)
      if (path === '/api/documents/analyze' && init?.method === 'POST')
        return analysis.promise
    })
    await user.click(screen.getByRole('button', { name: 'Filter' }))
    const status = screen.getByRole('combobox', { name: 'Status' })
    expect(
      within(status).getByRole('option', { name: 'Wartet vor der Analyse' }),
    ).toHaveValue('wartet')
    expect(
      within(status).getByRole('option', { name: 'Noch nicht analysiert' }),
    ).toHaveValue('nicht-analysiert')
    const first = await screen.findByRole('checkbox', {
      name: 'In den Korb: Musterbrief.pdf',
    })
    const second = screen.getByRole('checkbox', {
      name: 'In den Korb: Erfundener Bescheid.pdf',
    })
    const third = screen.getByRole('checkbox', {
      name: 'In den Korb: Weitere Testpost.pdf',
    })
    const basket = within(screen.getByRole('region', { name: 'Korb' }))
    expect(
      basket.queryByRole('button', { name: 'Analysieren' }),
    ).not.toBeInTheDocument()
    await user.click(first)
    await user.click(second)
    expect(third).not.toBeChecked()
    const analyse = basket.getByRole('button', { name: 'Analysieren' })
    expect(analyse).toHaveAccessibleDescription(
      'PostFuchs sendet an den KI-Anbieter, den dein Haushalt beim Versand ausgewählt hat.',
    )
    await user.click(analyse)
    const pending = await basket.findByRole('button', {
      name: 'Analyse wird gestartet …',
    })
    expect(pending).toBeDisabled()
    expect(pending).toHaveAttribute('aria-busy', 'true')
    expect(within(pending).getByText('Analyse wird gestartet …')).toBeVisible()
    expect(
      basket.getByRole('button', { name: 'Zuordnen … (2 Briefe)' }),
    ).toBeDisabled()
    expect(
      basket.getByRole('button', { name: 'In den Papierkorb' }),
    ).toBeEnabled()
    expect(first).toBeDisabled()
    analysis.resolve(
      Response.json({
        queued,
        queuedIds,
        skipped:
          queued === 2
            ? []
            : queued === 1
              ? [{ id: 19, reason: 'reading' }]
              : [
                  { id: 12, reason: 'not-waiting' },
                  { id: 19, reason: 'reading' },
                ],
      }),
    )

    expect(
      await screen.findByText(
        queued === 2 ? message : new RegExp(`^${message}`, 'u'),
      ),
    ).toBeVisible()
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/documents/analyze',
      expect.objectContaining({
        method: 'POST',
        body: '{"letters":[{"id":12,"revision":0},{"id":19,"revision":0}]}',
      }),
    )
    expect(
      fetchMock.mock.calls.filter(
        ([path]) => path === '/api/documents?seite=1&groesse=50',
      ),
    ).toHaveLength(2)
    if (queued === 0) expect(first).toBeChecked()
    else expect(first).not.toBeChecked()
    if (queued === 2) {
      expect(second).not.toBeChecked()
      expect(basket.getByText('leer')).toBeVisible()
    } else {
      expect(second).toBeChecked()
      expect(basket.getByRole('button', { name: 'Analysieren' })).toBeEnabled()
    }
  },
)

it('sends the revisions from the basket and reports a changed letter', async () => {
  const user = userEvent.setup()
  sessionStorage.setItem(
    'postfuchs.ablage.korb',
    '{"accountId":7,"session":"sitzung-1","ids":[57,56]}',
  )
  let analyzed = false
  const { fetchMock } = renderFiling(false, (path, init) => {
    if (path === '/api/documents/selection?ids=57,56')
      return Response.json({
        items: [
          { ...filingLetter(57, 'Leuchtturmpost.pdf'), analysisRevision: 3 },
          { ...filingLetter(56, 'Parkpost.pdf'), analysisRevision: 5 },
        ],
      } satisfies DocumentSelectionResponse)
    if (analyzed && path === '/api/documents/selection?ids=57')
      return Response.json({
        items: [
          { ...filingLetter(57, 'Leuchtturmpost.pdf'), analysisRevision: 4 },
        ],
      } satisfies DocumentSelectionResponse)
    if (path === '/api/documents/analyze' && init?.method === 'POST') {
      analyzed = true
      return Response.json({
        queued: 1,
        queuedIds: [56],
        skipped: [{ id: 57, reason: 'changed' }],
      })
    }
  })

  const basket = within(screen.getByRole('region', { name: 'Korb' }))
  expect(
    await basket.findByRole('link', { name: 'Parkpost.pdf' }),
  ).toBeVisible()
  await user.click(basket.getByRole('button', { name: 'Analysieren' }))

  expect(
    await screen.findByText(
      'Ein Brief wird analysiert. Nicht analysiert: Leuchtturmpost.pdf (wurde inzwischen geändert – sieh ihn dir noch einmal an).',
    ),
  ).toBeVisible()
  expect(
    fetchMock.mock.calls
      .filter(
        ([path, init]) =>
          path === '/api/documents/analyze' && init?.method === 'POST',
      )
      .map(([, init]) => JSON.parse(String(init?.body)) as unknown),
  ).toEqual([
    {
      letters: [
        { id: 57, revision: 3 },
        { id: 56, revision: 5 },
      ],
    },
  ])
  expect(
    fetchMock.mock.calls
      .filter(([path]) => String(path).startsWith('/api/documents/selection?'))
      .map(([path]) => path),
  ).toEqual([
    '/api/documents/selection?ids=57,56',
    '/api/documents/selection?ids=57',
  ])
})

it('keeps the basket usable while a refresh in the background loads its letters', async () => {
  vi.useFakeTimers()
  sessionStorage.setItem(
    'postfuchs.ablage.korb',
    '{"accountId":7,"session":"sitzung-1","ids":[57]}',
  )
  let selections = 0
  const refreshed = Promise.withResolvers<void>()
  const letter = () =>
    Response.json({
      items: [
        { ...filingLetter(57, 'Leuchtturmpost.pdf'), analysisRevision: 3 },
      ],
    } satisfies DocumentSelectionResponse)
  const { fetchMock } = renderFiling(false, (path) => {
    if (path.startsWith('/api/documents?'))
      return filingReply({ refresh: 'soon' })
    if (path === '/api/documents/selection?ids=57') {
      selections += 1
      return selections === 1 ? letter() : refreshed.promise.then(letter)
    }
  })
  await act(() => vi.advanceTimersByTimeAsync(2))
  const basket = within(screen.getByRole('region', { name: 'Korb' }))
  expect(basket.getByRole('button', { name: 'Analysieren' })).toBeEnabled()

  await act(() => vi.advanceTimersByTimeAsync(5000))
  expect(
    fetchMock.mock.calls.filter(
      ([path]) => path === '/api/documents/selection?ids=57',
    ),
  ).toHaveLength(2)
  expect(basket.getByRole('button', { name: 'Analysieren' })).toBeEnabled()
  expect(
    basket.getByRole('button', { name: 'In den Papierkorb' }),
  ).toBeEnabled()
  expect(
    basket.queryByText(
      'Die Briefe im Korb werden geladen. Danach kannst du wählen, was mit ihnen geschehen soll.',
    ),
  ).not.toBeInTheDocument()
  refreshed.resolve()
  await act(() => vi.advanceTimersByTimeAsync(2))
  expect(basket.getByRole('button', { name: 'Analysieren' })).toBeEnabled()
})

it('keeps outdated letters locked when their reload is broken off, until "Erneut laden"', async () => {
  const user = userEvent.setup()
  sessionStorage.setItem(
    'postfuchs.ablage.korb',
    '{"accountId":7,"session":"sitzung-1","ids":[57]}',
  )
  let selections = 0
  const letter = (analysisRevision: number) =>
    Response.json({
      items: [{ ...filingLetter(57, 'Leuchtturmpost.pdf'), analysisRevision }],
    } satisfies DocumentSelectionResponse)
  const { client, fetchMock } = renderFiling(false, (path, init) => {
    if (path === '/api/documents/selection?ids=57') {
      selections += 1
      if (selections === 1) return letter(3)
      // The reload after the change never answers before it is broken off.
      if (selections === 2) return new Promise<Response>(() => {})
      return letter(4)
    }
    if (path === '/api/documents/analyze' && init?.method === 'POST')
      return Response.json({ queued: 1, queuedIds: [57], skipped: [] })
  })
  const basket = within(screen.getByRole('region', { name: 'Korb' }))
  await basket.findByRole('link', { name: 'Leuchtturmpost.pdf' })
  expect(basket.getByRole('button', { name: 'Analysieren' })).toBeEnabled()

  // A change marks the letters as outdated, and their reload is broken off.
  act(() => {
    void client.invalidateQueries({ queryKey: ['documents'] })
  })
  await waitFor(() => expect(selections).toBe(2))
  expect(basket.getByRole('button', { name: 'Analysieren' })).toBeDisabled()
  await act(() =>
    client.cancelQueries({ queryKey: ['documents', 'selection'] }),
  )
  const waiting =
    'Die Briefe im Korb werden geladen. Danach kannst du wählen, was mit ihnen geschehen soll.'
  expect(basket.getByText(waiting)).toBeVisible()
  expect(basket.getByRole('button', { name: 'Analysieren' })).toBeDisabled()

  await user.click(basket.getByRole('button', { name: 'Erneut laden' }))
  await waitFor(() =>
    expect(basket.getByRole('button', { name: 'Analysieren' })).toBeEnabled(),
  )
  expect(basket.queryByText(waiting)).not.toBeInTheDocument()
  await user.click(basket.getByRole('button', { name: 'Analysieren' }))
  expect(await screen.findByText('Ein Brief wird analysiert.')).toBeVisible()
  expect(
    fetchMock.mock.calls
      .filter(
        ([path, init]) =>
          path === '/api/documents/analyze' && init?.method === 'POST',
      )
      .map(([, init]) => JSON.parse(String(init?.body)) as unknown),
  ).toEqual([{ letters: [{ id: 57, revision: 4 }] }])
})

it('locks the basket for a change that comes while a refresh in the background loads it', async () => {
  const user = userEvent.setup()
  sessionStorage.setItem(
    'postfuchs.ablage.korb',
    '{"accountId":7,"session":"sitzung-1","ids":[57]}',
  )
  let selections = 0
  let refreshing = false
  const reload = Promise.withResolvers<void>()
  const letter = (analysisRevision: number) =>
    Response.json({
      items: [{ ...filingLetter(57, 'Leuchtturmpost.pdf'), analysisRevision }],
    } satisfies DocumentSelectionResponse)
  const { client, fetchMock } = renderFiling(false, (path, init) => {
    if (path === '/api/documents/selection?ids=57') {
      selections += 1
      if (selections === 1) return letter(3)
      // The refresh in the background is still on its way at the change.
      if (selections === 2) return new Promise<Response>(() => {})
      return reload.promise.then(() => letter(4))
    }
    // The rest of the page refreshes at the same time and stays on its way.
    if (refreshing && init?.method !== 'POST')
      return new Promise<Response>(() => {})
    if (path === '/api/documents/analyze' && init?.method === 'POST')
      return Response.json({ queued: 1, queuedIds: [57], skipped: [] })
  })
  const basket = within(screen.getByRole('region', { name: 'Korb' }))
  await basket.findByRole('link', { name: 'Leuchtturmpost.pdf' })

  refreshing = true
  act(() => {
    void client.refetchQueries({ queryKey: ['documents'] })
  })
  await waitFor(() => expect(selections).toBe(2))
  expect(basket.getByRole('button', { name: 'Analysieren' })).toBeEnabled()

  act(() => {
    void client.invalidateQueries({ queryKey: ['documents'] })
  })
  await waitFor(() => expect(selections).toBe(3))
  expect(basket.getByRole('button', { name: 'Analysieren' })).toBeDisabled()
  expect(
    basket.getByText(
      'Die Briefe im Korb werden geladen. Danach kannst du wählen, was mit ihnen geschehen soll.',
    ),
  ).toBeVisible()

  reload.resolve()
  await waitFor(() =>
    expect(basket.getByRole('button', { name: 'Analysieren' })).toBeEnabled(),
  )
  await user.click(basket.getByRole('button', { name: 'Analysieren' }))
  expect(await screen.findByText('Ein Brief wird analysiert.')).toBeVisible()
  expect(
    fetchMock.mock.calls
      .filter(
        ([path, init]) =>
          path === '/api/documents/analyze' && init?.method === 'POST',
      )
      .map(([, init]) => JSON.parse(String(init?.body)) as unknown),
  ).toEqual([{ letters: [{ id: 57, revision: 4 }] }])
})

it('keeps the basket usable after a letter leaves it, but not with outdated letters', async () => {
  const user = userEvent.setup()
  sessionStorage.setItem(
    'postfuchs.ablage.korb',
    '{"accountId":7,"session":"sitzung-1","ids":[57,56,58]}',
  )
  let pairs = 0
  const smaller = Promise.withResolvers<void>()
  const reload = Promise.withResolvers<void>()
  const letters = (ids: number[], analysisRevision: number) =>
    Response.json({
      items: ids.map((id) => ({
        ...filingLetter(
          id,
          {
            56: 'Parkpost.pdf',
            57: 'Leuchtturmpost.pdf',
            58: 'Gartenpost.pdf',
          }[id] ?? '',
        ),
        analysisRevision,
      })),
    } satisfies DocumentSelectionResponse)
  const { client, fetchMock } = renderFiling(false, (path, init) => {
    if (path === '/api/documents/selection?ids=57,56,58')
      return letters([57, 56, 58], 3)
    if (path === '/api/documents/selection?ids=57,56') {
      pairs += 1
      if (pairs === 1) return smaller.promise.then(() => letters([57, 56], 3))
      // The reload after the change never answers.
      return new Promise<Response>(() => {})
    }
    if (path === '/api/documents/selection?ids=57')
      return reload.promise.then(() => letters([57], 4))
    if (path === '/api/documents/analyze' && init?.method === 'POST')
      return Response.json({ queued: 1, queuedIds: [57], skipped: [] })
  })
  const basket = within(screen.getByRole('region', { name: 'Korb' }))
  await basket.findByRole('link', { name: 'Gartenpost.pdf' })

  // The letters shown are up to date: the basket stays usable while the
  // smaller basket loads.
  await user.click(
    basket.getByRole('button', { name: 'Aus dem Korb nehmen: Gartenpost.pdf' }),
  )
  await waitFor(() => expect(pairs).toBe(1))
  expect(basket.getByRole('button', { name: 'Analysieren' })).toBeEnabled()
  smaller.resolve()
  await waitFor(() =>
    expect(
      basket.queryByRole('link', { name: 'Gartenpost.pdf' }),
    ).not.toBeInTheDocument(),
  )
  expect(basket.getByRole('button', { name: 'Analysieren' })).toBeEnabled()

  // After a change they are outdated, and the next smaller basket keeps the
  // mark until its own answer comes.
  act(() => {
    void client.invalidateQueries({ queryKey: ['documents'] })
  })
  await waitFor(() => expect(pairs).toBe(2))
  expect(basket.getByRole('button', { name: 'Analysieren' })).toBeDisabled()
  await user.click(
    basket.getByRole('button', { name: 'Aus dem Korb nehmen: Parkpost.pdf' }),
  )
  expect(basket.getByRole('button', { name: 'Analysieren' })).toBeDisabled()
  expect(
    basket.getByText(
      'Die Briefe im Korb werden geladen. Danach kannst du wählen, was mit ihnen geschehen soll.',
    ),
  ).toBeVisible()

  reload.resolve()
  await waitFor(() =>
    expect(basket.getByRole('button', { name: 'Analysieren' })).toBeEnabled(),
  )
  await user.click(basket.getByRole('button', { name: 'Analysieren' }))
  expect(await screen.findByText('Ein Brief wird analysiert.')).toBeVisible()
  expect(
    fetchMock.mock.calls
      .filter(
        ([path, init]) =>
          path === '/api/documents/analyze' && init?.method === 'POST',
      )
      .map(([, init]) => JSON.parse(String(init?.body)) as unknown),
  ).toEqual([{ letters: [{ id: 57, revision: 4 }] }])
})

it('says why the basket waits without a connection and frees it once online', async () => {
  sessionStorage.setItem(
    'postfuchs.ablage.korb',
    '{"accountId":7,"session":"sitzung-1","ids":[57]}',
  )
  onlineManager.setOnline(false)
  try {
    renderFiling(false)
    const basket = within(screen.getByRole('region', { name: 'Korb' }))
    expect(
      await basket.findByText(
        'Keine Verbindung – die Briefe im Korb werden geladen, sobald du wieder online bist. Danach kannst du wählen, was mit ihnen geschehen soll.',
      ),
    ).toBeVisible()
    expect(basket.getByRole('button', { name: 'Analysieren' })).toBeDisabled()
    expect(basket.getByRole('button', { name: 'Erneut laden' })).toBeEnabled()
    act(() => onlineManager.setOnline(true))
    await waitFor(() =>
      expect(basket.getByRole('button', { name: 'Analysieren' })).toBeEnabled(),
    )
    expect(basket.queryByText(/^Keine Verbindung/u)).not.toBeInTheDocument()
  } finally {
    onlineManager.setOnline(true)
  }
})

it('waits for the reloaded letter after trash and restore before the basket acts on it', async () => {
  const user = userEvent.setup()
  sessionStorage.setItem(
    'postfuchs.ablage.korb',
    '{"accountId":7,"session":"sitzung-1","ids":[57]}',
  )
  let state: 'shown' | 'trashed' | 'restored' = 'shown'
  const reload = Promise.withResolvers<void>()
  const letter = (analysisRevision: number) =>
    Response.json({
      items: [{ ...filingLetter(57, 'Leuchtturmpost.pdf'), analysisRevision }],
    } satisfies DocumentSelectionResponse)
  const { fetchMock } = renderFiling(false, (path, init) => {
    if (path.startsWith('/api/documents?'))
      return filingReply(state === 'trashed' ? { items: [], total: 0 } : {})
    if (path === '/api/documents/selection?ids=57') {
      if (state === 'shown') return letter(3)
      if (state === 'trashed')
        return Response.json({ items: [] } satisfies DocumentSelectionResponse)
      // Restoring changed the letter; this answer is still on its way.
      return reload.promise.then(() => letter(4))
    }
    if (path === '/api/trash/preview')
      return Response.json({ count: 1, openPayments: 0, paidPayments: 0 })
    if (path === '/api/trash') {
      state = 'trashed'
      return Response.json({ count: 1 })
    }
    if (path === '/api/trash/restore') {
      state = 'restored'
      return Response.json({ count: 1 })
    }
    if (path === '/api/documents/analyze' && init?.method === 'POST')
      return Response.json({ queued: 1, queuedIds: [57], skipped: [] })
  })

  const basket = within(screen.getByRole('region', { name: 'Korb' }))
  expect(
    await basket.findByRole('link', { name: 'Leuchtturmpost.pdf' }),
  ).toBeVisible()
  await user.click(basket.getByRole('button', { name: 'In den Papierkorb' }))
  const dialog = within(
    await screen.findByRole('dialog', {
      name: '1 Brief in den Papierkorb legen?',
    }),
  )
  await user.click(dialog.getByRole('button', { name: 'In den Papierkorb' }))
  expect(await screen.findByText('1 Brief liegt im Papierkorb.')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Rückgängig' }))
  expect(await screen.findByText('1 Brief wiederhergestellt.')).toBeVisible()
  await user.click(
    await screen.findByRole('checkbox', {
      name: 'In den Korb: Leuchtturmpost.pdf',
    }),
  )

  // The basket knows its letter from before the trash, but not as it is now.
  expect(
    await basket.findByText(
      'Die Briefe im Korb werden geladen. Danach kannst du wählen, was mit ihnen geschehen soll.',
    ),
  ).toBeVisible()
  expect(basket.getByRole('button', { name: 'Analysieren' })).toBeDisabled()
  expect(
    basket.getByRole('button', { name: 'In den Papierkorb' }),
  ).toBeDisabled()
  expect(
    basket.getByRole('button', { name: 'Zuordnen … (1 Brief)' }),
  ).toBeDisabled()
  reload.resolve()
  await waitFor(() =>
    expect(basket.getByRole('button', { name: 'Analysieren' })).toBeEnabled(),
  )
  expect(
    basket.queryByText(
      'Die Briefe im Korb werden geladen. Danach kannst du wählen, was mit ihnen geschehen soll.',
    ),
  ).not.toBeInTheDocument()
  await user.click(basket.getByRole('button', { name: 'Analysieren' }))

  expect(await screen.findByText('Ein Brief wird analysiert.')).toBeVisible()
  expect(
    fetchMock.mock.calls
      .filter(
        ([path, init]) =>
          path === '/api/documents/analyze' && init?.method === 'POST',
      )
      .map(([, init]) => JSON.parse(String(init?.body)) as unknown),
  ).toEqual([{ letters: [{ id: 57, revision: 4 }] }])
})

it('names private letters left in the basket and removes started and gone letters', async () => {
  const user = userEvent.setup()
  const items = [
    filingLetter(12, 'Musterbrief.pdf'),
    { ...filingLetter(19, 'Privater Musterbrief.pdf'), source: 'privat' },
    filingLetter(23, 'Alte Testpost.pdf'),
  ] satisfies DocumentListItem[]
  let analyzed = false
  renderFiling(false, (path) => {
    if (path === '/api/documents?seite=1&groesse=50')
      return filingReply({ items, total: 3, pageCount: 1 })
    // Letter 23 went to the trash in another tab before the analysis.
    if (path.startsWith('/api/documents/selection?'))
      return selectionReply(path, analyzed ? items.slice(0, 2) : items)
    if (path === '/api/documents/analyze') {
      analyzed = true
      return Response.json({
        queued: 1,
        queuedIds: [12],
        skipped: [
          { id: 19, reason: 'private' },
          { id: 23, reason: 'gone' },
        ],
      })
    }
  })
  await user.click(
    await screen.findByRole('checkbox', {
      name: 'Alle auf dieser Seite in den Korb',
    }),
  )
  const basket = within(screen.getByRole('region', { name: 'Korb' }))
  expect(
    await basket.findByRole('link', { name: 'Privater Musterbrief.pdf' }),
  ).toBeVisible()
  await user.click(basket.getByRole('button', { name: 'Analysieren' }))
  expect(
    await screen.findByText(
      'Ein Brief wird analysiert. Nicht analysiert: Alte Testpost.pdf (nicht mehr in der Ablage). Nicht analysiert: Privater Musterbrief.pdf (privat – wird nicht analysiert).',
    ),
  ).toBeVisible()
  // The next basket answer confirms that letter 23 is gone.
  expect(
    await screen.findByText(
      'Nicht mehr in der Ablage (gelöscht oder im Papierkorb) und aus dem Korb genommen: Alte Testpost.pdf.',
    ),
  ).toBeVisible()
  expect(basket.getAllByRole('link')).toHaveLength(1)
  expect(
    basket.getByRole('link', { name: 'Privater Musterbrief.pdf' }),
  ).toBeVisible()
  expect(
    screen.getByRole('checkbox', {
      name: 'In den Korb: Privater Musterbrief.pdf',
    }),
  ).toBeChecked()
  expect(
    screen.getByRole('checkbox', { name: 'In den Korb: Musterbrief.pdf' }),
  ).not.toBeChecked()
  expect(
    screen.getByRole('checkbox', { name: 'In den Korb: Alte Testpost.pdf' }),
  ).not.toBeChecked()
})

it.each([
  ['Privat', '/api/uploads?privat=1'],
  ['Altbestand', '/api/uploads?altbestand=1'],
])(
  'keeps the PDF destination %s while the request is pending',
  async (label, path) => {
    const user = userEvent.setup()
    const response = Promise.withResolvers<Response>()
    const { fetchMock } = renderFiling(true, (requested, init) => {
      if (init?.method !== 'POST' || !requested.startsWith('/api/uploads'))
        return
      if (new Headers(init?.headers).get('x-file-name') === 'a.pdf')
        return response.promise
      return Response.json({}, { status: 202 })
    })
    const uploads = () =>
      fetchMock.mock.calls
        .filter(([input]) => String(input).startsWith('/api/uploads'))
        .map(([input, init]) => [init?.method, String(input)])
    const target = screen.getByRole('combobox', { name: 'Ablegen als' })
    await within(target).findByRole('option', { name: label })
    await user.selectOptions(
      target,
      within(target).getByRole('option', { name: label }),
    )

    fireEvent.change(screen.getByLabelText('PDF-Datei auswählen'), {
      target: {
        files: ['a.pdf', 'b.pdf'].map(
          (name) => new File(['%PDF-1.4'], name, { type: 'application/pdf' }),
        ),
      },
    })
    await waitFor(() => expect(uploads()).toEqual([['POST', path]]))
    const upload = await screen.findByRole('button', {
      name: 'Wird hochgeladen …',
    })
    expect(upload).toBeDisabled()
    expect(upload).toHaveAttribute('aria-busy', 'true')
    expect(within(upload).getByText('Wird hochgeladen …')).toBeVisible()
    await user.selectOptions(
      target,
      within(target).getByRole('option', { name: 'Normal' }),
    )
    expect(
      within(target).getByRole('option', { name: 'Normal', selected: true }),
    ).toBeVisible()
    response.resolve(Response.json({}, { status: 202 }))

    expect(
      await screen.findByText(
        '2 PDFs wurden hochgeladen und erscheinen in Kürze in der Ablage.',
      ),
    ).toBeVisible()
    expect(screen.getByRole('button', { name: 'PDF hochladen' })).toBeEnabled()
    expect(uploads()).toEqual([
      ['POST', path],
      ['POST', path],
    ])
  },
)

it('lists both PDFs in one offline error and sends neither on reconnect', async () => {
  const { fetchMock } = renderFiling(false)
  const upload = screen.getByRole('button', { name: 'PDF hochladen' })
  onTestFinished(() => onlineManager.setOnline(true))
  act(() => onlineManager.setOnline(false))
  fireEvent.change(screen.getByLabelText('PDF-Datei auswählen'), {
    target: {
      files: [
        new File(['%PDF-1.4'], 'a.pdf', { type: 'application/pdf' }),
        new File(['%PDF-1.4'], 'b.pdf', { type: 'application/pdf' }),
      ],
    },
  })

  expect(
    await screen.findByText(
      'Nicht hochgeladen (keine Verbindung): a.pdf, b.pdf. Lade die Dateien noch einmal hoch, wenn du wieder online bist.',
    ),
  ).toBeVisible()
  expect(
    screen.queryByText(/Es wurde nichts gespeichert/u),
  ).not.toBeInTheDocument()
  expect(upload).toBeEnabled()
  const uploads = () =>
    fetchMock.mock.calls.filter(([path]) =>
      String(path).startsWith('/api/uploads'),
    )
  expect(uploads()).toEqual([])
  await act(async () => onlineManager.setOnline(true))
  expect(uploads()).toEqual([])
})

it.each([
  [
    ['a.pdf', 'b.pdf'],
    'Nicht hochgeladen (keine Verbindung): b.pdf. Lade die Datei noch einmal hoch, wenn du wieder online bist.',
  ],
  [
    ['a.pdf', 'b.pdf', 'c.pdf'],
    'Nicht hochgeladen (keine Verbindung): b.pdf, c.pdf. Lade die Dateien noch einmal hoch, wenn du wieder online bist.',
  ],
] as const)(
  'keeps already uploaded PDFs counted when the connection drops during %j',
  async (files, message) => {
    const response = Promise.withResolvers<Response>()
    const { fetchMock } = renderFiling(false, (path) => {
      if (path === '/api/uploads') return response.promise
    })
    onTestFinished(() => onlineManager.setOnline(true))
    fireEvent.change(screen.getByLabelText('PDF-Datei auswählen'), {
      target: {
        files: files.map(
          (name) => new File(['%PDF-1.4'], name, { type: 'application/pdf' }),
        ),
      },
    })
    const uploads = () =>
      fetchMock.mock.calls.filter(([path]) => path === '/api/uploads')
    await waitFor(() => expect(uploads()).toHaveLength(1))
    act(() => onlineManager.setOnline(false))
    response.resolve(Response.json({}, { status: 202 }))

    expect(await screen.findByText(message)).toBeVisible()
    expect(
      screen.getByText(
        'Das PDF wurde hochgeladen und erscheint in Kürze in der Ablage.',
      ),
    ).toBeVisible()
    expect(
      screen.queryByText(/Es wurde nichts gespeichert/u),
    ).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'PDF hochladen' })).toBeEnabled()
    expect(uploads()).toHaveLength(1)
  },
)

it('still uploads a dropped PDF while the file chooser upload is pending', async () => {
  const first = Promise.withResolvers<Response>()
  const second = Promise.withResolvers<Response>()
  const { fetchMock } = renderFiling(false, (path, init) => {
    if (path === '/api/uploads') {
      const name = new Headers(init?.headers).get('x-file-name')
      if (name === 'auswahl.pdf') return first.promise
      if (name === 'abgelegt.pdf') return second.promise
    }
  })
  const file = (name: string) =>
    new File(['%PDF-1.4'], name, { type: 'application/pdf' })
  fireEvent.change(screen.getByLabelText('PDF-Datei auswählen'), {
    target: { files: [file('auswahl.pdf')] },
  })
  const button = await screen.findByRole('button', {
    name: 'Wird hochgeladen …',
  })
  expect(button).toBeDisabled()

  fireEvent.drop(screen.getByRole('heading', { name: 'Ablage' }), {
    dataTransfer: { types: ['Files'], files: [file('abgelegt.pdf')] },
  })
  await waitFor(() =>
    expect(
      fetchMock.mock.calls
        .filter(([path]) => path === '/api/uploads')
        .map(([, init]) => new Headers(init?.headers).get('x-file-name')),
    ).toEqual(['auswahl.pdf', 'abgelegt.pdf']),
  )

  first.resolve(Response.json({}, { status: 202 }))
  expect(
    await screen.findByText(
      'Das PDF wurde hochgeladen und erscheint in Kürze in der Ablage.',
    ),
  ).toBeVisible()
  expect(button).toBeDisabled()
  second.resolve(
    Response.json({ message: 'Testkonflikt beim Upload.' }, { status: 409 }),
  )
  expect(
    await screen.findByText(
      'Nicht hochgeladen: abgelegt.pdf: Testkonflikt beim Upload.',
    ),
  ).toBeVisible()
  expect(screen.getByRole('button', { name: 'PDF hochladen' })).toBeEnabled()
})

it('keeps the upload button busy while the first upload runs after a dropped one ends', async () => {
  const first = Promise.withResolvers<Response>()
  const second = Promise.withResolvers<Response>()
  renderFiling(false, (path, init) => {
    if (path === '/api/uploads') {
      const name = new Headers(init?.headers).get('x-file-name')
      if (name === 'auswahl.pdf') return first.promise
      if (name === 'abgelegt.pdf') return second.promise
    }
  })
  const file = (name: string) =>
    new File(['%PDF-1.4'], name, { type: 'application/pdf' })
  fireEvent.change(screen.getByLabelText('PDF-Datei auswählen'), {
    target: { files: [file('auswahl.pdf')] },
  })
  const button = await screen.findByRole('button', {
    name: 'Wird hochgeladen …',
  })
  fireEvent.drop(screen.getByRole('heading', { name: 'Ablage' }), {
    dataTransfer: { types: ['Files'], files: [file('abgelegt.pdf')] },
  })

  second.resolve(
    Response.json({ message: 'Testkonflikt beim Upload.' }, { status: 409 }),
  )
  expect(
    await screen.findByText(
      'Nicht hochgeladen: abgelegt.pdf: Testkonflikt beim Upload.',
    ),
  ).toBeVisible()
  expect(button).toBeDisabled()
  expect(button).toHaveAttribute('aria-busy', 'true')
  expect(button).toHaveTextContent('Wird hochgeladen …')

  first.resolve(Response.json({}, { status: 202 }))
  expect(
    await screen.findByRole('button', { name: 'PDF hochladen' }),
  ).toBeEnabled()
  expect(
    screen.getByText(
      'Nicht hochgeladen: abgelegt.pdf: Testkonflikt beim Upload.',
    ),
  ).toBeVisible()
})

it.each([true, false])(
  'offers the Altbestand upload destination only when the server reports %s',
  async (legacyFolder) => {
    const user = userEvent.setup()
    const { client } = renderFiling(legacyFolder)
    // Wait for the real ingestion query to complete, including in the false case.
    await waitFor(() =>
      expect(client.getQueryState(['ingestion'])?.status).toBe('success'),
    )

    const target = within(screen.getByRole('combobox', { name: 'Ablegen als' }))
    if (legacyFolder) {
      await user.selectOptions(
        screen.getByRole('combobox', { name: 'Ablegen als' }),
        await target.findByRole('option', { name: 'Altbestand' }),
      )
    } else {
      expect(target.queryByRole('option', { name: 'Altbestand' })).toBeNull()
    }
    await user.click(screen.getByRole('button', { name: 'Fotos hochladen' }))
    const dialog = within(
      screen.getByRole('dialog', { name: 'Fotos als Brief hochladen' }),
    )
    if (legacyFolder) {
      expect(dialog.getByRole('radio', { name: /^Altbestand/u })).toBeChecked()
    } else {
      expect(dialog.queryByRole('radio', { name: /^Altbestand/u })).toBeNull()
    }
  },
)

const session: SessionResponse = {
  setupRequired: false,
  account: { id: 4, username: 'Ida.Test', displayName: 'Ida Test' },
  csrfToken: 'token-ablage-test',
  timeZone: 'Europe/Berlin',
  sourceUrl: 'https://github.com/FrankMudhenn/postfuchs',
}

// A PDF dropped by one account is never sent as another account that signs
// in while the dropped files are being checked.
it('does not upload a dropped PDF as the account that signed in meanwhile', async () => {
  const uploads: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>((input) => {
      const url = String(input)
      if (url.startsWith('/api/uploads')) {
        uploads.push(url)
        return Promise.resolve(Response.json({ name: 'brief.pdf' }))
      }
      return new Promise<Response>(() => undefined)
    }),
  )
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  client.setQueryData(sessionKey, session)
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/ablage?ordner=alle']}>
        <FilingPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )

  // Reading the dropped file is slow; meanwhile another account signs in.
  const file = new File(['%PDF-1.7'], 'brief.pdf', { type: 'application/pdf' })
  const slice = file.slice.bind(file)
  Object.assign(file, {
    slice: (start?: number, end?: number) => ({
      arrayBuffer: async () => {
        client.setQueryData(sessionKey, {
          ...session,
          account: { id: 5, username: 'Ole.Test', displayName: 'Ole Test' },
          csrfToken: 'token-anderes-konto',
        })
        return slice(start, end).arrayBuffer()
      },
    }),
  })
  fireEvent.drop(screen.getByRole('heading', { name: 'Ablage' }), {
    dataTransfer: { types: ['Files'], files: [file] },
  })

  expect(
    await screen.findByText(/Nicht hochgeladen: brief\.pdf/u),
  ).toBeVisible()
  expect(uploads).toEqual([])
})

// The start of a PNG with an IHDR of 1240 × 1754 pixels.
const pngHead = (() => {
  const head = new Uint8Array(33)
  head.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])
  head.set([0x49, 0x48, 0x44, 0x52], 12)
  new DataView(head.buffer).setUint32(16, 1240)
  new DataView(head.buffer).setUint32(20, 1754)
  return head
})()

it('keeps PDF errors when an overlapping photo upload succeeds', async () => {
  const user = userEvent.setup()
  const pdf = Promise.withResolvers<Response>()
  const photo = Promise.withResolvers<Response>()
  onTestFinished(() => {
    pdf.resolve(
      Response.json({ message: 'Später PDF-Fehler.' }, { status: 409 }),
    )
    photo.resolve(Response.json({}, { status: 202 }))
  })
  const { fetchMock } = renderFiling(false, (path, init) => {
    if (init?.method !== 'POST') return
    if (path === '/api/uploads/fotos') return photo.promise
    if (path !== '/api/uploads') return
    const name = new Headers(init.headers).get('x-file-name')
    if (name === 'langsam.pdf') return pdf.promise
    if (name === 'abgelehnt.pdf')
      return Response.json({ message: 'Erster PDF-Fehler.' }, { status: 409 })
    return Response.json({}, { status: 202 })
  })
  const file = (name: string) =>
    new File(['%PDF-1.4'], name, { type: 'application/pdf' })
  const input = screen.getByLabelText('PDF-Datei auswählen')
  fireEvent.change(input, { target: { files: [file('langsam.pdf')] } })
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/uploads',
      expect.objectContaining({ method: 'POST' }),
    ),
  )
  fireEvent.drop(screen.getByRole('heading', { name: 'Ablage' }), {
    dataTransfer: {
      types: ['Files'],
      files: [file('abgelehnt.pdf'), file('angenommen.pdf')],
    },
  })
  expect(
    await screen.findByText(
      'Nicht hochgeladen: abgelehnt.pdf: Erster PDF-Fehler.',
    ),
  ).toBeVisible()
  expect(
    screen.getByText(
      'Das PDF wurde hochgeladen und erscheint in Kürze in der Ablage.',
    ),
  ).toBeVisible()

  await user.click(screen.getByRole('button', { name: 'Fotos hochladen' }))
  const dialog = within(
    screen.getByRole('dialog', { name: 'Fotos als Brief hochladen' }),
  )
  fireEvent.change(dialog.getByLabelText('Fotos auswählen'), {
    target: {
      files: [new File([pngHead], 'seite.png', { type: 'image/png' })],
    },
  })
  await user.click(
    await dialog.findByRole('button', {
      name: 'Als Brief mit 1 Seite hochladen',
    }),
  )
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/uploads/fotos',
      expect.objectContaining({ method: 'POST' }),
    ),
  )
  pdf.resolve(Response.json({ message: 'Später PDF-Fehler.' }, { status: 409 }))
  const errors =
    'Nicht hochgeladen: abgelehnt.pdf: Erster PDF-Fehler. Nicht hochgeladen: langsam.pdf: Später PDF-Fehler.'
  expect(await screen.findByText(errors)).toBeInTheDocument()
  photo.resolve(Response.json({}, { status: 202 }))

  expect(
    await screen.findByText(
      'Das Foto wurde als Brief hochgeladen und erscheint in Kürze in der Ablage.',
    ),
  ).toBeVisible()
  expect(screen.getByText(errors)).toBeVisible()
  expect(
    screen.queryByText(
      'Das PDF wurde hochgeladen und erscheint in Kürze in der Ablage.',
    ),
  ).not.toBeInTheDocument()
})

it.each([
  [
    'PDF',
    '/api/uploads',
    'Nicht hochgeladen: neu.pdf: Zweiter Stapel abgelehnt.',
  ],
  ['photo', '/api/uploads/fotos', 'Zweiter Stapel abgelehnt.'],
])(
  'clears earlier upload messages when a new %s batch fails',
  async (kind, destination, error) => {
    const user = userEvent.setup()
    const failure = Promise.withResolvers<Response>()
    onTestFinished(() =>
      failure.resolve(
        Response.json(
          { message: 'Zweiter Stapel abgelehnt.' },
          { status: 409 },
        ),
      ),
    )
    const { fetchMock } = renderFiling(false, (path, init) => {
      if (init?.method !== 'POST') return
      if (path === '/api/uploads/fotos') return failure.promise
      if (path !== '/api/uploads') return
      const name = new Headers(init.headers).get('x-file-name')
      if (name === 'neu.pdf') return failure.promise
      if (name === 'abgelehnt.pdf')
        return Response.json(
          { message: 'Erster Stapel teilweise abgelehnt.' },
          { status: 409 },
        )
      return Response.json({}, { status: 202 })
    })
    const file = (name: string) =>
      new File(['%PDF-1.4'], name, { type: 'application/pdf' })
    const input = screen.getByLabelText('PDF-Datei auswählen')
    const oldNotice =
      'Das PDF wurde hochgeladen und erscheint in Kürze in der Ablage.'
    const oldError =
      'Nicht hochgeladen: abgelehnt.pdf: Erster Stapel teilweise abgelehnt.'
    fireEvent.change(input, {
      target: { files: [file('angenommen.pdf'), file('abgelehnt.pdf')] },
    })
    expect(await screen.findByText(oldNotice)).toBeVisible()
    expect(screen.getByText(oldError)).toBeVisible()
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'PDF hochladen' }),
      ).toBeEnabled(),
    )

    if (kind === 'PDF') {
      fireEvent.change(input, { target: { files: [file('neu.pdf')] } })
    } else {
      await user.click(screen.getByRole('button', { name: 'Fotos hochladen' }))
      const dialog = within(
        screen.getByRole('dialog', { name: 'Fotos als Brief hochladen' }),
      )
      fireEvent.change(dialog.getByLabelText('Fotos auswählen'), {
        target: {
          files: [new File([pngHead], 'seite.png', { type: 'image/png' })],
        },
      })
      await user.click(
        await dialog.findByRole('button', {
          name: 'Als Brief mit 1 Seite hochladen',
        }),
      )
    }
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.filter(
          ([path, init]) => path === destination && init?.method === 'POST',
        ),
      ).toHaveLength(kind === 'PDF' ? 3 : 1),
    )
    expect(screen.queryByText(oldNotice)).not.toBeInTheDocument()
    expect(screen.queryByText(oldError)).not.toBeInTheDocument()
    failure.resolve(
      Response.json({ message: 'Zweiter Stapel abgelehnt.' }, { status: 409 }),
    )

    if (kind === 'photo') {
      const dialog = within(
        screen.getByRole('dialog', { name: 'Fotos als Brief hochladen' }),
      )
      expect(await dialog.findByText('Zweiter Stapel abgelehnt.')).toBeVisible()
      await user.click(await dialog.findByRole('button', { name: 'Schließen' }))
    }
    expect(await screen.findByText(error)).toBeVisible()
    expect(screen.queryByText(oldNotice)).not.toBeInTheDocument()
  },
)

// Dropped photos keep the account and the target folder of the moment they
// were dropped, even if both change while the photos are being checked.
it('opens dropped photos with the account and folder chosen at the drop', async () => {
  const uploads: string[] = []
  vi.stubGlobal('URL', {
    ...URL,
    createObjectURL: (file: File) => `blob:${file.name}`,
    revokeObjectURL: () => undefined,
  })
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>((input) => {
      const url = String(input)
      if (url.startsWith('/api/uploads')) {
        uploads.push(url)
        return Promise.resolve(Response.json({ name: 'foto' }))
      }
      return new Promise<Response>(() => undefined)
    }),
  )
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  client.setQueryData(sessionKey, session)
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/ablage?ordner=alle']}>
        <FilingPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  const target = screen.getByRole('combobox', { name: 'Ablegen als' })
  fireEvent.change(target, { target: { value: 'privat' } })
  expect(target).toHaveValue('privat')

  const photo = new File([pngHead], 'seite.png', { type: 'image/png' })
  const slice = photo.slice.bind(photo)
  let switched = false
  Object.assign(photo, {
    slice: (start?: number, end?: number) => ({
      arrayBuffer: async () => {
        if (!switched) {
          // While the photo is checked: another account signs in, and the
          // page is set back to "Normal".
          switched = true
          client.setQueryData(sessionKey, {
            ...session,
            account: { id: 5, username: 'Ole.Test', displayName: 'Ole Test' },
            csrfToken: 'token-anderes-konto',
          })
          fireEvent.change(target, { target: { value: 'scan' } })
        }
        return slice(start, end).arrayBuffer()
      },
    }),
  })
  fireEvent.drop(screen.getByRole('heading', { name: 'Ablage' }), {
    dataTransfer: { types: ['Files'], files: [photo] },
  })

  const send = await screen.findByRole('button', {
    name: 'Als Brief mit 1 Seite hochladen',
  })
  expect(target).toHaveValue('scan')
  expect(screen.getByRole('radio', { name: /^Privat/u })).toBeChecked()
  fireEvent.click(send)
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: 'Als Brief mit 1 Seite hochladen' }),
    ).toBeEnabled(),
  )
  expect(uploads).toEqual([])
})

it.each(['button', 'drop'] as const)(
  'adds a folder to a list entry by %s',
  async (action) => {
    vi.stubGlobal('matchMedia', () => ({
      matches: action === 'drop',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))
    const user = userEvent.setup()
    const filing = Promise.withResolvers<void>()
    const letter: DocumentListItem = {
      id: 72,
      letterDate: '2026-11-10',
      receivedAt: '2026-11-22 08:00:00',
      docType: 'info',
      sender: { id: 31, name: 'Otter Pegelwerk' },
      summary: 'Pegel am Kanal',
      originalFileName: 'pegelnotiz.pdf',
      source: 'scan',
      legacy: false,
      status: 'fertig',
      qualityWarning: null,
      caseId: null,
      openPaymentId: null,
      openTaskId: null,
      openTaskDocumentId: null,
      letterState: null,
      tags: [{ id: 16, name: 'Abgelesen' }],
      folders: [{ id: 11, name: 'Haus', color: 'blau' }],
    }
    const { fetchMock } = renderFiling(false, (path, init) => {
      if (path === '/api/documents?seite=1&groesse=50')
        return Response.json({
          items: [letter],
          total: 1,
          page: 1,
          pageSize: 50,
          pageCount: 1,
          refresh: null,
        })
      if (path === '/api/folders')
        return Response.json({
          setUp: true,
          folders: [
            {
              id: 11,
              name: 'Haus',
              color: 'blau',
              position: 1,
              aiFiling: false,
              letterCount: 1,
              years: [{ year: '2026', letterCount: 1 }],
            },
            {
              id: 12,
              name: 'Wasser',
              color: 'tuerkis',
              position: 2,
              aiFiling: false,
              letterCount: 0,
              years: [],
            },
          ],
          unfiled: { letterCount: 0, years: [] },
          all: { letterCount: 1, years: [{ year: '2026', letterCount: 1 }] },
        })
      if (path === '/api/documents/72/folders' && init?.method === 'POST') {
        return filing.promise.then(() => {
          letter.folders.push({ id: 12, name: 'Wasser', color: 'tuerkis' })
          return Response.json({
            ruleOffer: {
              senderId: 31,
              senderName: 'Otter Pegelwerk',
              folderId: 12,
              folderName: 'Wasser',
            },
          })
        })
      }
    })

    const letters = within(screen.getByRole('region', { name: 'Briefe' }))
    const row = await letters.findByRole('listitem')
    expect(within(row).getByText('Haus', { exact: true })).toHaveAttribute(
      'data-color',
      'blau',
    )
    if (action === 'drop') {
      const dropTarget = await screen.findByRole('link', {
        name: 'Wasser, 0 Briefe',
      })
      expect(dropTarget).toHaveAttribute('href', '/ablage?ordner=12')
      const dragged = new Map<string, string>()
      const dataTransfer = {
        get types() {
          return [...dragged.keys()]
        },
        setData: (type: string, value: string) => dragged.set(type, value),
        getData: (type: string) => dragged.get(type) ?? '',
      }
      fireEvent.dragStart(row, { dataTransfer })
      fireEvent.dragOver(dropTarget, { dataTransfer })
      expect(within(dropTarget).getByText('hier ablegen')).toBeVisible()
      fireEvent.drop(dropTarget, { dataTransfer })
      expect(
        within(dropTarget).queryByText('hier ablegen'),
      ).not.toBeInTheDocument()
      const busy = await screen.findByRole('link', {
        name: 'Wasser, 0 Briefe · Wird abgelegt …',
      })
      expect(within(busy).getByText('Wird abgelegt …')).toBeVisible()
      fireEvent.drop(busy, { dataTransfer })
      expect(
        fetchMock.mock.calls.filter(
          ([path]) => path === '/api/documents/72/folders',
        ),
      ).toHaveLength(1)
    } else {
      expect(row).toHaveAttribute('draggable', 'false')
      await user.click(
        within(row).getByRole('button', {
          name: 'Zuordnen: Info von Otter Pegelwerk',
        }),
      )
      const dialog = within(screen.getByRole('dialog', { name: 'Zuordnen' }))
      await user.click(await dialog.findByRole('checkbox', { name: 'Wasser' }))
      await user.click(dialog.getByRole('button', { name: 'Übernehmen' }))
    }

    filing.resolve()
    const message =
      action === 'drop' ? 'In „Wasser“ gelegt.' : 'Zugeordnet: Ordner Wasser.'
    expect(await screen.findByText(message)).toBeVisible()
    expect(
      screen.getByText(
        'Sollen Briefe von Otter Pegelwerk künftig immer in „Wasser“?',
      ),
    ).toBeVisible()
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/documents/72/folders',
      expect.objectContaining({ method: 'POST', body: '{"folderIds":[12]}' }),
    )
    expect(
      await within(row).findByText('Wasser', { exact: true }),
    ).toHaveAttribute('data-color', 'tuerkis')
    expect(within(row).getByText('Haus', { exact: true })).toBeVisible()
  },
)

it.each([
  {
    folderCount: 7,
    visibleFolderCount: 7,
    body: { documentIds: [72, 73], folderIds: [11] },
    message: 'Zugeordnet: Ordner Haus.',
  },
  {
    folderCount: 8,
    visibleFolderCount: 8,
    body: { documentIds: [72, 73], folderIds: [11, 12] },
    message: 'Zugeordnet: Ordner Haus, Ordner Wasserpläne.',
  },
])(
  'files letters from the basket with $folderCount folders on the shelf',
  async ({ folderCount, visibleFolderCount, body, message }) => {
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))
    const user = userEvent.setup()
    const items: DocumentListItem[] = [72, 73, 74].map((id) => ({
      id,
      letterDate: null,
      receivedAt: '2026-11-22 08:00:00',
      docType: 'info',
      sender: { id: 31, name: 'Otter Pegelwerk' },
      summary: null,
      originalFileName: `pegelbrief-${id}.pdf`,
      source: 'scan',
      legacy: false,
      status: 'fertig',
      qualityWarning: null,
      caseId: null,
      openPaymentId: null,
      openTaskId: null,
      openTaskDocumentId: null,
      letterState: null,
      tags: [],
      folders: [],
    }))
    const folders = [
      'Haus',
      'Wasserpläne',
      'Wiese',
      'Garten',
      'Bach',
      'Wald',
      'Weg',
      'Werkstatt',
    ]
      .slice(0, folderCount)
      .map((name, index) => ({
        id: 11 + index,
        name,
        color: 'blau',
        position: index,
        aiFiling: false,
        letterCount: 0,
        years: [],
      }))
    const { fetchMock } = renderFiling(false, (path, init) => {
      if (path === '/api/documents?seite=1&groesse=50')
        return Response.json({
          items,
          total: 3,
          page: 1,
          pageSize: 50,
          pageCount: 1,
          refresh: null,
        })
      if (path.startsWith('/api/documents/selection?'))
        return selectionReply(path, items)
      if (path === '/api/folders')
        return Response.json({
          setUp: true,
          folders,
          unfiled: { letterCount: 0, years: [] },
          all: { letterCount: 3, years: [{ year: '2026', letterCount: 3 }] },
        })
      if (path === '/api/folders/file' && init?.method === 'POST')
        return Response.json({ filed: 2 })
    })

    const letters = within(screen.getByRole('region', { name: 'Briefe' }))
    const rows = await letters.findAllByRole('listitem')
    for (const row of rows.slice(0, 2))
      await user.click(
        within(row).getByRole('checkbox', {
          name: 'In den Korb: Info von Otter Pegelwerk',
        }),
      )
    await user.click(letters.getByRole('button', { name: 'Korb: 2 Briefe' }))
    const trigger = within(
      letters.getByRole('region', { name: 'Korb' }),
    ).getByRole('button', { name: 'Zuordnen … (2 Briefe)' })
    await waitFor(() => expect(trigger).toBeEnabled())
    await user.click(trigger)
    const dialog = within(screen.getByRole('dialog', { name: 'Zuordnen' }))
    const house = await dialog.findByRole('checkbox', { name: 'Haus' })
    expect(house).not.toBeChecked()
    const search = dialog.getByRole('searchbox', { name: 'Ziele suchen' })
    expect(search).toHaveFocus()
    expect(dialog.getAllByRole('checkbox')).toHaveLength(visibleFolderCount)
    await user.click(house)
    if (folderCount === 8) {
      await user.type(search, 'SERPL')
      expect(dialog.getByRole('checkbox', { name: 'Haus' })).toBeChecked()
      expect(dialog.getAllByRole('checkbox')).toHaveLength(2)
      await user.click(dialog.getByRole('checkbox', { name: 'Wasserpläne' }))
      expect(fetchMock).not.toHaveBeenCalledWith(
        '/api/folders/file',
        expect.anything(),
      )
      await user.clear(search)
      expect(dialog.getByRole('checkbox', { name: 'Haus' })).toBeChecked()
      expect(
        dialog.getByRole('checkbox', { name: 'Wasserpläne' }),
      ).toBeChecked()
      await user.type(search, 'SERPL')
    }
    await user.click(dialog.getByRole('button', { name: 'Übernehmen' }))
    expect(await screen.findByText(message)).toHaveAttribute('role', 'status')
    const requests = fetchMock.mock.calls.filter(
      ([path, init]) => path === '/api/folders/file' && init?.method === 'POST',
    )
    expect(requests).toHaveLength(1)
    expect(JSON.parse(String(requests[0]?.[1]?.body))).toEqual(body)
    expect(
      screen.queryByRole('button', { name: 'Ja, immer' }),
    ).not.toBeInTheDocument()
    expect(
      letters.queryByRole('button', { name: 'Korb: 2 Briefe' }),
    ).not.toBeInTheDocument()
    expect(
      letters.getByRole('checkbox', {
        name: 'Alle auf dieser Seite in den Korb',
      }),
    ).not.toBePartiallyChecked()
    await waitFor(() =>
      expect(
        letters.getByRole('heading', { name: 'Alle Briefe' }),
      ).toHaveFocus(),
    )
  },
)

it('keeps the letters whose assignment failed after the dialog closes', async () => {
  const user = userEvent.setup()
  const house = { id: 11, name: 'Haus', color: 'blau' } as const
  const garden = { id: 12, name: 'Garten', color: 'gruen' } as const
  const items = [
    { ...filingLetter(57, 'Leuchtturmpost.pdf'), folders: [garden] },
    filingLetter(56, 'Parkpost.pdf'),
  ]
  sessionStorage.setItem(
    'postfuchs.ablage.korb',
    '{"accountId":7,"session":"sitzung-1","ids":[57,56]}',
  )
  const { fetchMock } = renderFiling(false, (path, init) => {
    if (path === '/api/folders')
      return Response.json({
        setUp: true,
        folders: [house, garden].map((folder, position) => ({
          ...folder,
          position,
          aiFiling: false,
          letterCount: 0,
          years: [],
        })),
        unfiled: { letterCount: 1, years: [] },
        all: { letterCount: 2, years: [] },
      })
    if (path.startsWith('/api/documents/selection?'))
      return selectionReply(path, items)
    if (path === '/api/folders/file') {
      const { folderIds } = JSON.parse(String(init?.body)) as {
        folderIds: number[]
      }
      return folderIds.includes(12)
        ? Response.json(
            { message: 'Der Ordner war nicht erreichbar.' },
            { status: 409 },
          )
        : Response.json({ filed: 2 })
    }
  })
  const basket = within(screen.getByRole('region', { name: 'Korb' }))
  const assign = basket.getByRole('button', { name: 'Zuordnen … (2 Briefe)' })
  await waitFor(() => expect(assign).toBeEnabled())
  await user.click(assign)
  const dialog = within(screen.getByRole('dialog', { name: 'Zuordnen' }))
  const houseChoice = await dialog.findByRole('checkbox', { name: 'Haus' })
  const gardenChoice = dialog.getByRole('checkbox', { name: 'Garten' })
  expect(gardenChoice).toBePartiallyChecked()
  await user.click(houseChoice)
  await user.click(gardenChoice)
  expect(houseChoice).toBeChecked()
  expect(gardenChoice).toBeChecked()
  await user.click(dialog.getByRole('button', { name: 'Übernehmen' }))
  const alert = await dialog.findByRole('alert')
  expect(alert).toHaveTextContent('Zugeordnet: Ordner Haus.')
  expect(alert).toHaveTextContent('Der Ordner war nicht erreichbar.')
  const writes = fetchMock.mock.calls
    .filter(
      ([path, init]) => path === '/api/folders/file' && init?.method === 'POST',
    )
    .map(([, init]) => JSON.parse(String(init?.body)) as unknown)
  expect(writes).toEqual([
    { documentIds: [57, 56], folderIds: [11] },
    { documentIds: [56], folderIds: [12] },
  ])
  await user.click(dialog.getByRole('button', { name: 'Abbrechen' }))
  expect(
    await basket.findByRole('link', { name: 'Parkpost.pdf' }),
  ).toBeVisible()
  expect(
    basket.queryByRole('link', { name: 'Leuchtturmpost.pdf' }),
  ).not.toBeInTheDocument()
})

it('undoes exactly the basket letters that were moved', async () => {
  const user = userEvent.setup()
  const letter: Omit<DocumentListItem, 'id' | 'sender'> = {
    letterDate: '2026-11-21',
    receivedAt: '2026-11-22 12:00:00',
    docType: 'info',
    summary: null,
    originalFileName: 'musterbrief.pdf',
    source: 'scan',
    legacy: false,
    status: 'fertig',
    qualityWarning: null,
    openTaskId: null,
    openTaskDocumentId: null,
    letterState: null,
    tags: [],
    folders: [],
    caseId: null,
    openPaymentId: null,
  }
  const letters = [
    { ...letter, id: 12, sender: { id: 1, name: 'Sonnenpost Muster' } },
    { ...letter, id: 23, sender: { id: 2, name: 'Wiesenpost Muster' } },
    { ...letter, id: 34, sender: { id: 3, name: 'Bergpost Muster' } },
  ]
  let moved = false
  const move = Promise.withResolvers<void>()
  const fetchMock = vi.fn<typeof fetch>(async (input) => {
    const path = String(input)
    if (path.startsWith('/api/documents/selection?'))
      return selectionReply(path, moved ? [letters[2]!] : letters)
    switch (path) {
      case '/api/documents?seite=1&groesse=50':
        return Response.json({
          items: moved ? [letters[2]] : letters,
          total: moved ? 1 : 3,
          page: 1,
          pageSize: 50,
          pageCount: 1,
          refresh: null,
        })
      case '/api/documents/filters':
        return Response.json({ senders: [], tags: [], years: [], cases: [] })
      case '/api/contracts':
        return Response.json({ items: [] })
      case '/api/ingestion':
        return Response.json({
          working: true,
          legacyFolder: false,
          lastIngestedAt: null,
          problems: [],
          moreProblems: 0,
          rescannedInTrash: 0,
        })
      case '/api/trash/preview':
        return Response.json({ count: 2, openPayments: 2, paidPayments: 1 })
      case '/api/trash':
        await move.promise
        moved = true
        return Response.json({ count: 2 })
      case '/api/trash/restore':
        moved = false
        return Response.json({ count: 2 })
      default:
        return Response.json(
          { message: 'Unerwartete Anfrage.' },
          { status: 404 },
        )
    }
  })
  vi.stubGlobal('fetch', fetchMock)
  const client = new QueryClient()
  client.setQueryData(sessionKey, {
    account: { id: 7 },
    generation: 'sitzung-1',
  })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/ablage?ordner=alle']}>
        <FilingPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )

  await screen.findByRole('link', { name: 'Sonnenpost Muster' })
  expect(
    screen.queryByRole('button', { name: 'Korb: 1 Brief' }),
  ).not.toBeInTheDocument()
  await user.click(
    screen.getByRole('checkbox', {
      name: 'In den Korb: Info von Sonnenpost Muster',
    }),
  )
  await user.click(screen.getByRole('button', { name: 'Korb: 1 Brief' }))
  const basket = within(screen.getByRole('region', { name: 'Korb' }))
  expect(
    basket.getByRole('button', { name: 'In den Papierkorb' }),
  ).toBeEnabled()
  await user.click(
    screen.getByRole('checkbox', { name: 'Alle auf dieser Seite in den Korb' }),
  )
  await user.click(
    screen.getByRole('checkbox', {
      name: 'In den Korb: Info von Bergpost Muster',
    }),
  )
  await user.click(
    basket.getByRole('button', {
      name: 'In den Papierkorb',
    }),
  )
  const dialog = within(
    screen.getByRole('dialog', { name: '2 Briefe in den Papierkorb legen?' }),
  )
  expect(
    await dialog.findByText(
      'Offene Zahlungen: 2. Sie verschwinden aus „Zu erledigen“.',
    ),
  ).toBeVisible()
  expect(
    dialog.getByText(
      'Bezahlte Zahlung: 1. Sie bleibt unter „Erledigt“ sichtbar, damit du nichts doppelt bezahlst.',
    ),
  ).toBeVisible()
  expect(
    dialog.getByText(
      'Du kannst sie 30 Tage lang im Papierkorb wiederherstellen.',
    ),
  ).toBeVisible()
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/trash/preview',
    expect.objectContaining({ method: 'POST', body: '{"ids":[12,23]}' }),
  )
  await user.click(dialog.getByRole('button', { name: 'In den Papierkorb' }))
  expect(
    await dialog.findByRole('button', {
      name: 'Wird in den Papierkorb gelegt …',
    }),
  ).toBeDisabled()
  expect(dialog.getByRole('button', { name: 'Abbrechen' })).toBeDisabled()
  expect(dialog.getByRole('button', { name: 'Schließen' })).toBeDisabled()
  move.resolve()
  expect(
    await screen.findByText('2 Briefe liegen im Papierkorb.'),
  ).toBeVisible()
  await waitFor(() =>
    expect(
      screen.queryByRole('link', { name: 'Sonnenpost Muster' }),
    ).not.toBeInTheDocument(),
  )
  expect(screen.getByRole('link', { name: 'Bergpost Muster' })).toBeVisible()
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/trash',
    expect.objectContaining({ method: 'POST', body: '{"ids":[12,23]}' }),
  )
  await user.click(screen.getByRole('button', { name: 'Rückgängig' }))
  expect(await screen.findByText('2 Briefe wiederhergestellt.')).toBeVisible()
  expect(
    await screen.findByRole('link', { name: 'Sonnenpost Muster' }),
  ).toBeVisible()
  expect(screen.getByRole('link', { name: 'Wiesenpost Muster' })).toBeVisible()
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/trash/restore',
    expect.objectContaining({ method: 'POST', body: '{"ids":[12,23]}' }),
  )
})

it('links an open task on another letter and saves the task filter in the address', async () => {
  const user = userEvent.setup()
  const letter: DocumentListItem = {
    id: 20,
    letterDate: '2026-11-22',
    receivedAt: '2026-11-23 08:00:00',
    docType: 'mahnung',
    sender: { id: 3, name: 'Musteramt Nord' },
    summary: 'Erinnerung an den Nachweis',
    originalFileName: 'erfundene-erinnerung.pdf',
    source: 'scan',
    legacy: false,
    status: 'fertig',
    qualityWarning: null,
    tags: [],
    folders: [],
    caseId: 1,
    letterState: {
      kind: 'task_open',
      taskId: 7,
      taskDocumentId: 14,
      deferredUntil: null,
    },
    openPaymentId: null,
    openTaskId: 7,
    openTaskDocumentId: 14,
  }
  const { fetchMock } = renderFiling(false, (path) => {
    if (
      path === '/api/documents?seite=1&groesse=50' ||
      path === '/api/documents?aufgabe=offen&seite=1&groesse=50'
    )
      return Response.json({
        items: [letter],
        total: 1,
        page: 1,
        pageSize: 50,
        pageCount: 1,
        refresh: null,
      })
  })
  const badge = await screen.findByRole('link', { name: /^Aufgabe offen:/u })
  expect(badge).toHaveAttribute('href', '/ablage/14#aufgabe-7')
  expect(badge).toHaveTextContent('Aufgabe offen')

  await user.click(screen.getByRole('button', { name: 'Filter' }))
  const filter = screen.getByRole('combobox', { name: 'Aufgaben' })
  await user.selectOptions(
    filter,
    screen.getByRole('option', { name: 'mit offener Aufgabe' }),
  )
  expect(screen.getByTestId('current-address')).toHaveTextContent(
    /^\/ablage\?ordner=alle&aufgabe=offen$/u,
  )
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/documents?aufgabe=offen&seite=1&groesse=50',
      expect.anything(),
    ),
  )
  await user.click(screen.getByRole('button', { name: 'Filter zurücksetzen' }))
  expect(filter).toHaveValue('')
  expect(screen.getByTestId('current-address')).toHaveTextContent(
    /^\/ablage\?ordner=alle$/u,
  )
})

it('shows only the server’s letter state with its text and target', async () => {
  const rows: {
    summary: string
    state: DocumentListItem['letterState']
    badge: string | null
    href?: string
  }[] = [
    {
      summary: 'Offene Gebühr',
      state: { kind: 'payment_open', paymentId: 19, deferredUntil: null },
      badge: 'Zahlung offen',
      href: '/zu-erledigen/19',
    },
    {
      summary: 'Spätere Gebühr',
      state: {
        kind: 'payment_open',
        paymentId: 20,
        deferredUntil: '2027-01-15',
      },
      badge: 'Zahlung offen · zurückgestellt bis 15.01.2027',
      href: '/zu-erledigen/20',
    },
    {
      summary: 'Späterer Antrag',
      state: {
        kind: 'task_open',
        taskId: 27,
        taskDocumentId: 14,
        deferredUntil: '2027-02-01',
      },
      badge: 'Aufgabe offen · zurückgestellt bis 01.02.2027',
      href: '/ablage/14#aufgabe-27',
    },
    {
      summary: 'Alte Gebühr',
      state: { kind: 'replaced', caseOpen: true },
      badge: 'Ersetzt · Zahlung offen',
    },
    {
      summary: 'Abgelöste Quittung',
      state: { kind: 'replaced', caseOpen: false },
      badge: 'Ersetzt · erledigt',
    },
    {
      summary: 'Abgehakte Gebühr',
      state: { kind: 'done', doneOn: '2026-11-18' },
      badge: 'Erledigt',
    },
    { summary: 'Reine Auskunft', state: null, badge: null },
  ]
  const items: DocumentListItem[] = rows.map(({ summary, state }, index) => ({
    id: index + 1,
    sender: null,
    summary,
    originalFileName: 'faltbrief.pdf',
    letterDate: '2026-11-10',
    receivedAt: '2026-11-10 08:00:00',
    docType: 'info',
    source: 'scan',
    legacy: false,
    status: 'fertig',
    qualityWarning: null,
    tags: [],
    folders: [],
    caseId: null,
    letterState: state,
    openPaymentId: null,
    openTaskId: index === 0 ? 31 : null,
    openTaskDocumentId: index === 0 ? 1 : null,
  }))
  renderFiling(false, (path) => {
    if (path === '/api/documents?seite=1&groesse=50')
      return Response.json({
        items,
        total: 7,
        page: 1,
        pageSize: 50,
        pageCount: 1,
        refresh: null,
      })
  })
  for (const { summary, badge, href } of rows) {
    const row = within((await screen.findByText(summary)).closest('li')!)
    const badges = row.queryAllByText(
      /^(Zahlung offen|Aufgabe offen|Ersetzt|Erledigt)/u,
    )
    if (badge === null) {
      expect(badges).toHaveLength(0)
    } else {
      expect(badges).toHaveLength(1)
      const text = row.getByText(badge, { exact: true })
      expect(text).toBeVisible()
      if (href) expect(text.closest('a')).toHaveAttribute('href', href)
      else expect(text.closest('a')).toBeNull()
    }
  }
})

it('names basket letters off this page in the trash dialog and refreshes the basket when one is gone', async () => {
  const user = userEvent.setup()
  sessionStorage.setItem(
    'postfuchs.ablage.korb',
    '{"accountId":7,"session":"sitzung-1","ids":[57,56]}',
  )
  let trashedElsewhere = false
  renderFiling(false, (path) => {
    if (path.startsWith('/api/documents/selection?'))
      return selectionReply(
        path,
        trashedElsewhere
          ? [filingLetter(57, 'Leuchtturmpost.pdf')]
          : [
              filingLetter(57, 'Leuchtturmpost.pdf'),
              filingLetter(56, 'Parkpost.pdf'),
            ],
      )
    if (path.startsWith('/api/documents?'))
      return filingReply({ items: [filingLetter(57, 'Leuchtturmpost.pdf')] })
    if (path === '/api/trash/preview')
      return Response.json({ count: 2, openPayments: 0, paidPayments: 0 })
    if (path === '/api/trash') {
      // Moved to the trash in another tab meanwhile: the server moves none.
      trashedElsewhere = true
      return Response.json(
        { message: 'Mindestens ein Brief wurde inzwischen geändert.' },
        { status: 409 },
      )
    }
    return undefined
  })
  const basket = within(screen.getByRole('region', { name: 'Korb' }))
  await basket.findByRole('link', { name: 'Parkpost.pdf' })

  await user.click(basket.getByRole('button', { name: 'In den Papierkorb' }))
  const dialog = within(
    screen.getByRole('dialog', { name: '2 Briefe in den Papierkorb legen?' }),
  )
  expect(
    dialog.getByText(
      'Ein Brief davon steht nicht auf der Seite, die du gerade siehst.',
    ),
  ).toBeVisible()
  const confirm = dialog.getByRole('button', { name: 'In den Papierkorb' })
  await waitFor(() => expect(confirm).toBeEnabled())
  await user.click(confirm)

  expect(
    await screen.findByText(
      'Nicht mehr in der Ablage (gelöscht oder im Papierkorb) und aus dem Korb genommen: Parkpost.pdf.',
    ),
  ).toBeVisible()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(basket.getByText('1 Brief')).toBeVisible()
  expect(
    basket.queryByRole('link', { name: 'Parkpost.pdf' }),
  ).not.toBeInTheDocument()
  expect(sessionStorage.getItem('postfuchs.ablage.korb')).toBe(
    '{"accountId":7,"session":"sitzung-1","ids":[57]}',
  )
})

it('names at most five titles per reason', async () => {
  const user = userEvent.setup()
  const items = Array.from({ length: 7 }, (_, index) =>
    filingLetter(index + 1, `Testbrief-${index + 1}.pdf`),
  )
  sessionStorage.setItem(
    'postfuchs.ablage.korb',
    '{"accountId":7,"session":"sitzung-1","ids":[1,2,3,4,5,6,7]}',
  )
  renderFiling(false, (path) => {
    if (path.startsWith('/api/documents/selection?'))
      return selectionReply(path, items)
    if (path === '/api/documents/analyze')
      return Response.json({
        queued: 0,
        queuedIds: [],
        skipped: items.map(({ id }) => ({ id, reason: 'done' })),
      })
  })
  const basket = within(screen.getByRole('region', { name: 'Korb' }))
  await basket.findByRole('link', { name: 'Testbrief-7.pdf' })
  await user.click(basket.getByRole('button', { name: 'Analysieren' }))
  expect(
    await screen.findByText(
      'Keiner der Briefe im Korb wird analysiert. Nicht analysiert: Testbrief-1.pdf, Testbrief-2.pdf, Testbrief-3.pdf, Testbrief-4.pdf, Testbrief-5.pdf und 2 weitere (ist schon analysiert).',
    ),
  ).toBeVisible()
})

it('moves focus to the basket heading when the analysis takes out every letter', async () => {
  const user = userEvent.setup()
  sessionStorage.setItem(
    'postfuchs.ablage.korb',
    '{"accountId":7,"session":"sitzung-1","ids":[57]}',
  )
  renderFiling(false, (path) => {
    if (path === '/api/documents/analyze')
      return Response.json({ queued: 1, queuedIds: [57], skipped: [] })
  })
  const basket = within(screen.getByRole('region', { name: 'Korb' }))
  await basket.findByRole('link', { name: 'Leuchtturmpost.pdf' })
  await user.click(basket.getByRole('button', { name: 'Analysieren' }))
  expect(await screen.findByText('Ein Brief wird analysiert.')).toBeVisible()
  expect(basket.getByText('leer')).toBeVisible()
  expect(basket.getByRole('heading', { name: 'Korb' })).toHaveFocus()
})

it('keeps every basket letter and locks the actions when the basket cannot be loaded', async () => {
  const user = userEvent.setup()
  sessionStorage.setItem(
    'postfuchs.ablage.korb',
    '{"accountId":7,"session":"sitzung-1","ids":[57,56]}',
  )
  let serverUp = false
  renderFiling(false, (path) => {
    if (path.startsWith('/api/documents/selection?') && !serverUp)
      return Response.json(
        { message: 'Erfundener Serverfehler.' },
        { status: 500 },
      )
  })
  const basket = within(screen.getByRole('region', { name: 'Korb' }))
  const reason =
    'Die Briefe im Korb konnten nicht geladen werden. Bis dahin kannst du nichts mit ihnen tun.'
  expect(await basket.findByText(reason)).toBeVisible()
  expect(basket.getByText('2 Briefe')).toBeVisible()
  expect(basket.getAllByText('Wird geladen …')).toHaveLength(2)
  for (const name of [
    'Zuordnen … (2 Briefe)',
    'Analysieren',
    'In den Papierkorb',
  ]) {
    const button = basket.getByRole('button', { name })
    expect(button).toBeDisabled()
    expect(button).toHaveAccessibleDescription(reason)
  }
  expect(
    screen.queryByRole('button', { name: 'Hinweis schließen' }),
  ).not.toBeInTheDocument()
  expect(sessionStorage.getItem('postfuchs.ablage.korb')).toBe(
    '{"accountId":7,"session":"sitzung-1","ids":[57,56]}',
  )

  serverUp = true
  await user.click(basket.getByRole('button', { name: 'Erneut laden' }))
  expect(
    await basket.findByRole('link', { name: 'Parkpost.pdf' }),
  ).toBeVisible()
  expect(basket.queryByText(reason)).not.toBeInTheDocument()
  expect(
    basket.getByRole('button', { name: 'In den Papierkorb' }),
  ).toBeEnabled()
})

it('keeps the basket fixed, but not trash, for an analysis started before the filing was left and opened again', async () => {
  const user = userEvent.setup()
  sessionStorage.setItem(
    'postfuchs.ablage.korb',
    '{"accountId":7,"session":"sitzung-1","ids":[57]}',
  )
  const reply = Promise.withResolvers<Response>()
  const { client, unmount } = renderFiling(false, (path) => {
    if (path === '/api/documents/analyze') return reply.promise
  })
  const first = within(screen.getByRole('region', { name: 'Korb' }))
  await first.findByRole('link', { name: 'Leuchtturmpost.pdf' })
  await user.click(first.getByRole('button', { name: 'Analysieren' }))
  // Opened a letter and came back: a new page, the request still runs.
  unmount()
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/ablage?ordner=alle']}>
        <FilingPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  const basket = within(screen.getByRole('region', { name: 'Korb' }))
  await basket.findByRole('link', { name: 'Leuchtturmpost.pdf' })
  const remove = basket.getByRole('button', {
    name: 'Aus dem Korb nehmen: Leuchtturmpost.pdf',
  })
  expect(remove).toBeDisabled()
  expect(
    basket.getByRole('button', { name: 'In den Papierkorb' }),
  ).toBeEnabled()

  reply.resolve(Response.json({ queued: 0, queuedIds: [], skipped: [] }))
  await waitFor(() => expect(remove).toBeEnabled())
})

it('keeps a letter reported gone by the analysis when the basket still finds it', async () => {
  const user = userEvent.setup()
  sessionStorage.setItem(
    'postfuchs.ablage.korb',
    '{"accountId":7,"session":"sitzung-1","ids":[57]}',
  )
  renderFiling(false, (path) => {
    // Was in the trash during the analysis, restored right after.
    if (path === '/api/documents/analyze')
      return Response.json({
        queued: 0,
        queuedIds: [],
        skipped: [{ id: 57, reason: 'gone' }],
      })
  })
  const basket = within(screen.getByRole('region', { name: 'Korb' }))
  await basket.findByRole('link', { name: 'Leuchtturmpost.pdf' })
  await user.click(basket.getByRole('button', { name: 'Analysieren' }))
  expect(
    await screen.findByText(
      'Keiner der Briefe im Korb wird analysiert. Nicht analysiert: Leuchtturmpost.pdf (nicht mehr in der Ablage).',
    ),
  ).toBeVisible()
  await waitFor(() =>
    expect(basket.getByRole('button', { name: 'Analysieren' })).toBeEnabled(),
  )
  expect(basket.getByRole('link', { name: 'Leuchtturmpost.pdf' })).toBeVisible()
  expect(sessionStorage.getItem('postfuchs.ablage.korb')).toBe(
    '{"accountId":7,"session":"sitzung-1","ids":[57]}',
  )
})

it('leaves the focus alone when a refresh takes a letter out of the basket', async () => {
  sessionStorage.setItem(
    'postfuchs.ablage.korb',
    '{"accountId":7,"session":"sitzung-1","ids":[57,56]}',
  )
  let trashedElsewhere = false
  const { client } = renderFiling(false, (path) => {
    if (path.startsWith('/api/documents/selection?'))
      return selectionReply(
        path,
        trashedElsewhere
          ? [filingLetter(57, 'Leuchtturmpost.pdf')]
          : [
              filingLetter(57, 'Leuchtturmpost.pdf'),
              filingLetter(56, 'Parkpost.pdf'),
            ],
      )
  })
  const basket = within(screen.getByRole('region', { name: 'Korb' }))
  await basket.findByRole('link', { name: 'Parkpost.pdf' })
  // Reading the list: nothing has the focus.
  ;(document.activeElement as HTMLElement | null)?.blur()
  trashedElsewhere = true
  await act(() => client.invalidateQueries({ queryKey: ['documents'] }))
  expect(
    await screen.findByText(
      'Nicht mehr in der Ablage (gelöscht oder im Papierkorb) und aus dem Korb genommen: Parkpost.pdf.',
    ),
  ).toBeVisible()
  expect(basket.getByText('1 Brief')).toBeVisible()
  expect(document.activeElement).toBe(document.body)
})

it('keeps a letter added while an older basket answer is still on its way', async () => {
  const user = userEvent.setup()
  const older = Promise.withResolvers<Response>()
  const newer = Promise.withResolvers<Response>()
  const first = filingLetter(57, 'Leuchtturmpost.pdf')
  const later = filingLetter(56, 'Parkpost.pdf')
  renderFiling(false, (path) => {
    if (path.startsWith('/api/documents?'))
      return filingReply({ items: [first, later] })
    if (path === '/api/documents/selection?ids=57') return older.promise
    if (path === '/api/documents/selection?ids=57,56') return newer.promise
  })
  await user.click(
    await screen.findByRole('checkbox', {
      name: 'In den Korb: Leuchtturmpost.pdf',
    }),
  )
  await user.click(
    screen.getByRole('checkbox', { name: 'In den Korb: Parkpost.pdf' }),
  )
  // The answer for the basket before the addition arrives late.
  await act(async () => {
    older.resolve(selectionResponse([first]))
    await older.promise
  })
  const basket = within(screen.getByRole('region', { name: 'Korb' }))
  expect(
    screen.getByRole('checkbox', { name: 'In den Korb: Parkpost.pdf' }),
  ).toBeChecked()
  expect(basket.getByText('2 Briefe')).toBeVisible()
  expect(sessionStorage.getItem('postfuchs.ablage.korb')).toBe(
    '{"accountId":7,"session":"sitzung-1","ids":[57,56]}',
  )
  newer.resolve(selectionResponse([first, later]))
  expect(
    await basket.findByRole('link', { name: 'Parkpost.pdf' }),
  ).toBeVisible()
  expect(
    screen.queryByRole('button', { name: 'Hinweis schließen' }),
  ).not.toBeInTheDocument()
})

it('keeps the basket fixed, but not trash, while "Jetzt analysieren" of a letter is on its way', async () => {
  sessionStorage.setItem(
    'postfuchs.ablage.korb',
    '{"accountId":7,"session":"sitzung-1","ids":[57]}',
  )
  const { client } = renderFiling(false)
  const basket = within(screen.getByRole('region', { name: 'Korb' }))
  await basket.findByRole('link', { name: 'Leuchtturmpost.pdf' })
  expect(
    basket.getByRole('button', { name: 'In den Papierkorb' }),
  ).toBeEnabled()
  // Started in the letter view, which was left since.
  const reply = Promise.withResolvers<void>()
  let single!: Promise<unknown>
  act(() => {
    single = client
      .getMutationCache()
      .build(client, {
        mutationKey: ['documents', 'analyze', 57],
        mutationFn: () => reply.promise,
      })
      .execute(7)
  })
  const remove = basket.getByRole('button', {
    name: 'Aus dem Korb nehmen: Leuchtturmpost.pdf',
  })
  await waitFor(() => expect(remove).toBeDisabled())
  expect(
    basket.getByRole('button', { name: 'In den Papierkorb' }),
  ).toBeEnabled()
  await act(async () => {
    reply.resolve()
    await single
  })
  await waitFor(() => expect(remove).toBeEnabled())
})

it('shows the analysis message in the filing opened again after the request was sent', async () => {
  const user = userEvent.setup()
  sessionStorage.setItem(
    'postfuchs.ablage.korb',
    '{"accountId":7,"session":"sitzung-1","ids":[57,56]}',
  )
  const reply = Promise.withResolvers<Response>()
  const { client, unmount } = renderFiling(false, (path) => {
    if (path === '/api/documents/analyze') return reply.promise
  })
  const first = within(screen.getByRole('region', { name: 'Korb' }))
  await first.findByRole('link', { name: 'Parkpost.pdf' })
  await user.click(first.getByRole('button', { name: 'Analysieren' }))
  unmount()
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/ablage?ordner=alle']}>
        <FilingPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  const basket = within(screen.getByRole('region', { name: 'Korb' }))
  await basket.findByRole('link', { name: 'Parkpost.pdf' })
  expect(
    basket.getByRole('button', { name: 'Analyse wird gestartet …' }),
  ).toBeDisabled()
  reply.resolve(
    Response.json({
      queued: 1,
      queuedIds: [57],
      skipped: [{ id: 56, reason: 'private' }],
    }),
  )
  expect(
    await screen.findByText(
      'Ein Brief wird analysiert. Nicht analysiert: Parkpost.pdf (privat – wird nicht analysiert).',
    ),
  ).toBeVisible()
  expect(basket.getByText('1 Brief')).toBeVisible()
})

it('keeps a letter in the basket that the letter view trashed and restored while its analysis answer was on its way', async () => {
  const user = userEvent.setup()
  sessionStorage.setItem(
    'postfuchs.ablage.korb',
    '{"accountId":7,"session":"sitzung-1","ids":[57,56]}',
  )
  const reply = Promise.withResolvers<Response>()
  const { client } = renderFiling(false, (path, init) => {
    if (path === '/api/documents/analyze') return reply.promise
    if (
      init?.method === 'POST' &&
      (path === '/api/trash' || path === '/api/trash/restore')
    )
      return Response.json({ count: 1 })
  })
  const basket = within(screen.getByRole('region', { name: 'Korb' }))
  await basket.findByRole('link', { name: 'Parkpost.pdf' })
  await user.click(basket.getByRole('button', { name: 'Analysieren' }))
  // "Löschen" and "Rückgängig" in the letter view of letter 57.
  await act(async () => {
    await changeTrash(client, 'move', [57])
    await changeTrash(client, 'restore', [57])
  })

  // The server took the analysis of both before the trash; the trash took
  // back the approval of 57.
  reply.resolve(Response.json({ queued: 2, queuedIds: [57, 56], skipped: [] }))
  expect(await screen.findByText('Ein Brief wird analysiert.')).toBeVisible()
  expect(basket.getByRole('link', { name: 'Leuchtturmpost.pdf' })).toBeVisible()
  expect(
    basket.queryByRole('link', { name: 'Parkpost.pdf' }),
  ).not.toBeInTheDocument()
  expect(sessionStorage.getItem('postfuchs.ablage.korb')).toBe(
    '{"accountId":7,"session":"sitzung-1","ids":[57]}',
  )
})

it.each(['refused', 'offline'] as const)(
  'still takes a letter out of the basket whose move to the trash was not made (%s)',
  async (failure) => {
    const user = userEvent.setup()
    sessionStorage.setItem(
      'postfuchs.ablage.korb',
      '{"accountId":7,"session":"sitzung-1","ids":[57]}',
    )
    const reply = Promise.withResolvers<Response>()
    const { client, fetchMock } = renderFiling(false, (path, init) => {
      if (path === '/api/documents/analyze') return reply.promise
      if (init?.method === 'POST' && path === '/api/trash')
        return Response.json(
          { message: 'Erfundener Konflikt.' },
          { status: 409 },
        )
    })
    const basket = within(screen.getByRole('region', { name: 'Korb' }))
    await basket.findByRole('link', { name: 'Leuchtturmpost.pdf' })
    await user.click(basket.getByRole('button', { name: 'Analysieren' }))
    if (failure === 'offline') act(() => onlineManager.setOnline(false))
    await act(async () => {
      await changeTrash(client, 'move', [57]).catch(() => {})
    })
    if (failure === 'offline') act(() => onlineManager.setOnline(true))
    expect(
      fetchMock.mock.calls.filter(([path]) => path === '/api/trash'),
    ).toHaveLength(failure === 'offline' ? 0 : 1)

    reply.resolve(Response.json({ queued: 1, queuedIds: [57], skipped: [] }))
    expect(await screen.findByText('Ein Brief wird analysiert.')).toBeVisible()
    expect(sessionStorage.getItem('postfuchs.ablage.korb')).toBe(
      '{"accountId":7,"session":"sitzung-1","ids":[]}',
    )
  },
)

it.each([
  ['refused', 409, 'Ein Brief wird analysiert.', '[]'],
  ['made', 200, null, '[57]'],
] as const)(
  'waits with the analysis message for a move to the trash still on its way (%s)',
  async (_outcome, status, message, kept) => {
    const user = userEvent.setup()
    sessionStorage.setItem(
      'postfuchs.ablage.korb',
      '{"accountId":7,"session":"sitzung-1","ids":[57]}',
    )
    const analysis = Promise.withResolvers<Response>()
    const trash = Promise.withResolvers<Response>()
    const { client } = renderFiling(false, (path, init) => {
      if (path === '/api/documents/analyze') return analysis.promise
      if (init?.method === 'POST' && path === '/api/trash') return trash.promise
    })
    const basket = within(screen.getByRole('region', { name: 'Korb' }))
    await basket.findByRole('link', { name: 'Leuchtturmpost.pdf' })
    await user.click(basket.getByRole('button', { name: 'Analysieren' }))
    let moving!: Promise<unknown>
    act(() => {
      moving = changeTrash(client, 'move', [57]).catch(() => {})
    })
    // The analysis answers while the trash has no answer yet.
    await act(async () => {
      analysis.resolve(
        Response.json({ queued: 1, queuedIds: [57], skipped: [] }),
      )
      await analysis.promise
    })
    expect(screen.queryByText(/analysiert/u)).not.toBeInTheDocument()

    await act(async () => {
      trash.resolve(
        status === 200
          ? Response.json({ count: 1 })
          : Response.json({ message: 'Erfundener Konflikt.' }, { status }),
      )
      await moving
    })
    if (message) expect(await screen.findByText(message)).toBeVisible()
    await waitFor(() =>
      expect(sessionStorage.getItem('postfuchs.ablage.korb')).toBe(
        `{"accountId":7,"session":"sitzung-1","ids":${kept}}`,
      ),
    )
    if (!message)
      expect(screen.queryByText(/analysiert/u)).not.toBeInTheDocument()
  },
)

it('counts a letter as trashed when an older move succeeds and a newer one for it is refused', async () => {
  const user = userEvent.setup()
  sessionStorage.setItem(
    'postfuchs.ablage.korb',
    '{"accountId":7,"session":"sitzung-1","ids":[57]}',
  )
  const analysis = Promise.withResolvers<Response>()
  const older = Promise.withResolvers<Response>()
  const newer = Promise.withResolvers<Response>()
  let moves = 0
  const { client } = renderFiling(false, (path, init) => {
    if (path === '/api/documents/analyze') return analysis.promise
    if (init?.method === 'POST' && path === '/api/trash')
      return ++moves === 1 ? older.promise : newer.promise
  })
  const basket = within(screen.getByRole('region', { name: 'Korb' }))
  await basket.findByRole('link', { name: 'Leuchtturmpost.pdf' })
  await user.click(basket.getByRole('button', { name: 'Analysieren' }))
  let first!: Promise<unknown>
  let second!: Promise<unknown>
  act(() => {
    first = changeTrash(client, 'move', [57]).catch(() => {})
    second = changeTrash(client, 'move', [57]).catch(() => {})
  })
  await waitFor(() => expect(moves).toBe(2))
  await act(async () => {
    newer.resolve(
      Response.json({ message: 'Erfundener Konflikt.' }, { status: 409 }),
    )
    await second
    older.resolve(Response.json({ count: 1 }))
    await first
  })

  analysis.resolve(Response.json({ queued: 1, queuedIds: [57], skipped: [] }))
  await waitFor(() =>
    expect(basket.getByRole('button', { name: 'Analysieren' })).toBeEnabled(),
  )
  expect(screen.queryByText(/analysiert/u)).not.toBeInTheDocument()
  expect(sessionStorage.getItem('postfuchs.ablage.korb')).toBe(
    '{"accountId":7,"session":"sitzung-1","ids":[57]}',
  )
})

it('locks the basket actions and the open trash dialog when refreshing the basket fails', async () => {
  const user = userEvent.setup()
  sessionStorage.setItem(
    'postfuchs.ablage.korb',
    '{"accountId":7,"session":"sitzung-1","ids":[57]}',
  )
  let serverDown = false
  const { client, fetchMock } = renderFiling(false, (path) => {
    if (path.startsWith('/api/documents/selection?') && serverDown)
      return Response.json(
        { message: 'Erfundener Serverfehler.' },
        { status: 500 },
      )
    if (path === '/api/trash/preview')
      return Response.json({ count: 1, openPayments: 0, paidPayments: 0 })
  })
  const basket = within(screen.getByRole('region', { name: 'Korb' }))
  await basket.findByRole('link', { name: 'Leuchtturmpost.pdf' })
  await user.click(basket.getByRole('button', { name: 'In den Papierkorb' }))
  const dialog = within(
    screen.getByRole('dialog', { name: '1 Brief in den Papierkorb legen?' }),
  )
  const confirm = dialog.getByRole('button', { name: 'In den Papierkorb' })
  await waitFor(() => expect(confirm).toBeEnabled())

  serverDown = true
  await act(() => client.invalidateQueries({ queryKey: ['documents'] }))
  await waitFor(() => expect(confirm).toBeDisabled())
  await user.click(dialog.getByRole('button', { name: 'Abbrechen' }))
  expect(
    basket.getByText(
      'Die Briefe im Korb konnten nicht geladen werden. Bis dahin kannst du nichts mit ihnen tun.',
    ),
  ).toBeVisible()
  expect(basket.getByRole('button', { name: 'Analysieren' })).toBeDisabled()
  expect(
    basket.getByRole('button', { name: 'In den Papierkorb' }),
  ).toBeDisabled()
  expect(
    fetchMock.mock.calls.filter(([path]) => path === '/api/trash'),
  ).toHaveLength(0)
})

it('counts a letter that left the filing before the basket ever showed it', async () => {
  sessionStorage.setItem(
    'postfuchs.ablage.korb',
    '{"accountId":7,"session":"sitzung-1","ids":[57,98,99]}',
  )
  renderFiling(false, (path) => {
    if (path.startsWith('/api/documents/selection?'))
      return selectionReply(path, [filingLetter(57, 'Leuchtturmpost.pdf')])
  })
  expect(
    await screen.findByText(
      'Nicht mehr in der Ablage (gelöscht oder im Papierkorb) und aus dem Korb genommen: 2 Briefe.',
    ),
  ).toBeVisible()
  expect(
    within(screen.getByRole('region', { name: 'Korb' })).getByText('1 Brief'),
  ).toBeVisible()
})

it.each([
  {
    name: 'single',
    key: ['documents', 'analyze', 99],
    variables: 7,
  },
  {
    name: 'bulk',
    key: ['documents', 'analyze'],
    variables: [{ id: 99, revision: 7 }],
  },
])(
  'does not hold the basket for a $name analysis outside it',
  async ({ key, variables }) => {
    sessionStorage.setItem(
      'postfuchs.ablage.korb',
      '{"accountId":7,"session":"sitzung-1","ids":[57]}',
    )
    const selection = Promise.withResolvers<Response>()
    const { client } = renderFiling(false, (path) => {
      if (path === '/api/documents/selection?ids=57') return selection.promise
    })
    const basket = within(screen.getByRole('region', { name: 'Korb' }))
    const reply = Promise.withResolvers<void>()
    let running!: Promise<unknown>
    act(() => {
      running = client
        .getMutationCache()
        .build(client, {
          mutationKey: key,
          mutationFn: () => reply.promise,
        })
        .execute(variables)
    })
    selection.resolve(
      selectionResponse([filingLetter(57, 'Leuchtturmpost.pdf')]),
    )
    await basket.findByRole('link', { name: 'Leuchtturmpost.pdf' })
    expect(client.isMutating({ mutationKey: ['documents', 'analyze'] })).toBe(1)
    expect(
      basket.getByRole('button', { name: 'In den Papierkorb' }),
    ).toBeEnabled()
    expect(basket.getByRole('button', { name: 'Analysieren' })).toBeEnabled()
    await act(async () => {
      reply.resolve()
      await running
    })
  },
)

it('offers to load the basket again while its first request does not answer', async () => {
  const user = userEvent.setup()
  sessionStorage.setItem(
    'postfuchs.ablage.korb',
    '{"accountId":7,"session":"sitzung-1","ids":[57]}',
  )
  let calls = 0
  const { fetchMock } = renderFiling(false, (path) => {
    if (path === '/api/documents/selection?ids=57') {
      calls += 1
      // The first request hangs; the second answers.
      return calls === 1
        ? new Promise<Response>(() => {})
        : selectionResponse([filingLetter(57, 'Leuchtturmpost.pdf')])
    }
  })
  const basket = within(screen.getByRole('region', { name: 'Korb' }))
  expect(
    await basket.findByText(
      'Die Briefe im Korb werden geladen. Danach kannst du wählen, was mit ihnen geschehen soll.',
    ),
  ).toBeVisible()
  expect(
    basket.getByRole('button', { name: 'In den Papierkorb' }),
  ).toBeDisabled()
  await user.click(basket.getByRole('button', { name: 'Erneut laden' }))
  expect(
    await basket.findByRole('link', { name: 'Leuchtturmpost.pdf' }),
  ).toBeVisible()
  expect(
    basket.getByRole('button', { name: 'In den Papierkorb' }),
  ).toBeEnabled()
  expect(
    basket.queryByRole('button', { name: 'Erneut laden' }),
  ).not.toBeInTheDocument()
  expect(
    fetchMock.mock.calls.filter(
      ([path]) => path === '/api/documents/selection?ids=57',
    ),
  ).toHaveLength(2)
})

describe('assigning the basket', () => {
  const house = { id: 11, name: 'Haus', color: 'blau' } as const
  const folders = () =>
    Response.json({
      setUp: true,
      folders: [house].map((folder, position) => ({
        ...folder,
        position,
        aiFiling: false,
        letterCount: 0,
        years: [],
      })),
      unfiled: { letterCount: 2, years: [] },
      all: { letterCount: 2, years: [] },
    })

  it('files the letters in the basket at the click, not at opening', async () => {
    const user = userEvent.setup()
    sessionStorage.setItem(
      'postfuchs.ablage.korb',
      '{"accountId":7,"session":"sitzung-1","ids":[57,56]}',
    )
    let trashedElsewhere = false
    const { client, fetchMock } = renderFiling(false, (path) => {
      if (path === '/api/folders') return folders()
      if (path.startsWith('/api/documents/selection?'))
        return selectionReply(
          path,
          trashedElsewhere
            ? [filingLetter(57, 'Leuchtturmpost.pdf')]
            : [
                filingLetter(57, 'Leuchtturmpost.pdf'),
                filingLetter(56, 'Parkpost.pdf'),
              ],
        )
      if (path === '/api/folders/file') return Response.json({ filed: 1 })
    })
    const basket = within(screen.getByRole('region', { name: 'Korb' }))
    const assign = basket.getByRole('button', {
      name: 'Zuordnen … (2 Briefe)',
    })
    await waitFor(() => expect(assign).toBeEnabled())
    await user.click(assign)
    const dialog = within(screen.getByRole('dialog', { name: 'Zuordnen' }))
    await user.click(await dialog.findByRole('checkbox', { name: 'Haus' }))
    // Meanwhile letter 56 went to the trash elsewhere; the refresh takes it out.
    trashedElsewhere = true
    await act(() => client.invalidateQueries({ queryKey: ['documents'] }))
    await waitFor(() =>
      expect(sessionStorage.getItem('postfuchs.ablage.korb')).toBe(
        '{"accountId":7,"session":"sitzung-1","ids":[57]}',
      ),
    )
    const confirm = dialog.getByRole('button', { name: 'Übernehmen' })
    await waitFor(() => expect(confirm).toBeEnabled())
    await user.click(confirm)
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    )
    const writes = fetchMock.mock.calls
      .filter(
        ([path, init]) =>
          path === '/api/folders/file' && init?.method === 'POST',
      )
      .map(([, init]) => JSON.parse(String(init?.body)) as unknown)
    expect(writes).toEqual([{ documentIds: [57], folderIds: [11] }])
  })

  it('locks saving with the reason while the basket cannot be confirmed', async () => {
    const user = userEvent.setup()
    sessionStorage.setItem(
      'postfuchs.ablage.korb',
      '{"accountId":7,"session":"sitzung-1","ids":[57]}',
    )
    let serverDown = false
    const { client, fetchMock } = renderFiling(false, (path) => {
      if (path === '/api/folders') return folders()
      if (path.startsWith('/api/documents/selection?') && serverDown)
        return Response.json(
          { message: 'Erfundener Serverfehler.' },
          { status: 500 },
        )
      if (path === '/api/folders/file') return Response.json({ filed: 1 })
    })
    const basket = within(screen.getByRole('region', { name: 'Korb' }))
    const assign = basket.getByRole('button', { name: 'Zuordnen … (1 Brief)' })
    await waitFor(() => expect(assign).toBeEnabled())
    await user.click(assign)
    const dialog = within(screen.getByRole('dialog', { name: 'Zuordnen' }))
    await user.click(await dialog.findByRole('checkbox', { name: 'Haus' }))
    serverDown = true
    await act(() => client.invalidateQueries({ queryKey: ['documents'] }))
    const confirm = dialog.getByRole('button', { name: 'Übernehmen' })
    await waitFor(() => expect(confirm).toBeDisabled())
    const reason =
      'Die Briefe im Korb konnten nicht geladen werden. Schließe den Dialog und lade sie am Korb erneut.'
    expect(dialog.getByText(reason)).toBeVisible()
    expect(confirm).toHaveAccessibleDescription(reason)
    expect(
      fetchMock.mock.calls.filter(([path]) => path === '/api/folders/file'),
    ).toHaveLength(0)
  })
})

it('shows a late analysis message once, also over a message of the filing shown meanwhile', async () => {
  const user = userEvent.setup()
  sessionStorage.setItem(
    'postfuchs.ablage.korb',
    '{"accountId":7,"session":"sitzung-1","ids":[57]}',
  )
  const reply = Promise.withResolvers<Response>()
  const { client, unmount } = renderFiling(false, (path) => {
    if (path.startsWith('/api/documents/selection?'))
      return selectionReply(path, [
        filingLetter(57, 'Leuchtturmpost.pdf'),
        filingLetter(56, 'Parkpost.pdf'),
      ])
    if (path.startsWith('/api/documents?'))
      return filingReply({
        items: [
          filingLetter(57, 'Leuchtturmpost.pdf'),
          filingLetter(56, 'Parkpost.pdf'),
        ],
      })
    if (path === '/api/documents/analyze') return reply.promise
    if (path === '/api/trash/preview')
      return Response.json({ count: 1, openPayments: 0, paidPayments: 0 })
    if (path === '/api/trash') return Response.json({ count: 1 })
    if (path === '/api/trash/restore') return Response.json({ count: 1 })
  })
  const visit = (state?: unknown) => {
    const shown = render(
      <QueryClientProvider client={client}>
        <MemoryRouter
          initialEntries={[
            { pathname: '/ablage', search: '?ordner=alle', state },
          ]}
        >
          <FilingPage />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    return {
      ...shown,
      basket: within(screen.getByRole('region', { name: 'Korb' })),
    }
  }
  const first = within(screen.getByRole('region', { name: 'Korb' }))
  await first.findByRole('link', { name: 'Leuchtturmpost.pdf' })
  await user.click(first.getByRole('button', { name: 'Analysieren' }))
  unmount()

  // Meanwhile Parkpost was deleted in the letter view; back in the filing,
  // undoing it shows a message of the filing.
  const second = visit({ trashMove: { ids: [56], count: 1 } })
  await second.basket.findByRole('link', { name: 'Leuchtturmpost.pdf' })
  await user.click(await screen.findByRole('button', { name: 'Rückgängig' }))
  expect(await screen.findByText('1 Brief wiederhergestellt.')).toBeVisible()

  // The answer comes now: it is the newest message.
  reply.resolve(
    Response.json({
      queued: 0,
      queuedIds: [],
      skipped: [{ id: 57, reason: 'private' }],
    }),
  )
  const late =
    'Keiner der Briefe im Korb wird analysiert. Nicht analysiert: Leuchtturmpost.pdf (privat – wird nicht analysiert).'
  expect(await screen.findByText(late)).toBeVisible()
  expect(
    screen.queryByText('1 Brief wiederhergestellt.'),
  ).not.toBeInTheDocument()
  second.unmount()

  // Shown once: the next visit does not bring it back.
  const third = visit()
  await third.basket.findByRole('link', { name: 'Leuchtturmpost.pdf' })
  expect(screen.queryByText(late)).not.toBeInTheDocument()
})
