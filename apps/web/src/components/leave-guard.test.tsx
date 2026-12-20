import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import {
  createMemoryRouter,
  Link,
  MemoryRouter,
  RouterProvider,
} from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { browserPage, endPage } from '@/lib/api'
import { LeaveGuard } from './leave-guard'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function withClient(node: ReactNode, client = new QueryClient()) {
  return <QueryClientProvider client={client}>{node}</QueryClientProvider>
}

function renderGuard(dirty: boolean) {
  const router = createMemoryRouter(
    [
      {
        path: '/einstellungen',
        element: (
          <>
            <LeaveGuard dirty={dirty} />
            <Link to="/status">Zum Status</Link>
          </>
        ),
      },
      { path: '/status', element: <h1>Systemstatus</h1> },
    ],
    { initialEntries: ['/status', '/einstellungen'] },
  )
  render(withClient(<RouterProvider router={router} />))
  return { router, user: userEvent.setup() }
}

it('asks before leaving and lets the user stay or discard the changes', async () => {
  const { router, user } = renderGuard(true)
  const link = screen.getByRole('link', { name: 'Zum Status' })
  await user.click(link)

  const dialog = screen.getByRole('dialog', { name: 'Ungespeicherte Eingaben' })
  expect(dialog).toBeVisible()
  expect(dialog).toHaveAccessibleDescription(
    'Hier stehen Änderungen, die noch nicht gespeichert sind. Gespeichert bleibt der bisherige Stand.',
  )
  expect(router.state.location.pathname).toBe('/einstellungen')
  const stay = within(dialog).getByRole('button', { name: 'Hierbleiben' })
  expect(stay).toHaveFocus()

  await user.click(stay)
  expect(router.state.location.pathname).toBe('/einstellungen')
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

  await user.click(link)
  await user.click(screen.getByRole('button', { name: 'Verwerfen und weiter' }))
  expect(router.state.location.pathname).toBe('/status')
  expect(screen.getByRole('heading', { name: 'Systemstatus' })).toBeVisible()
})

it('also guards the back button', async () => {
  const { router, user } = renderGuard(true)
  await act(() => router.navigate(-1))

  expect(router.state.location.pathname).toBe('/einstellungen')
  expect(
    screen.getByRole('dialog', { name: 'Ungespeicherte Eingaben' }),
  ).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Verwerfen und weiter' }))
  expect(router.state.location.pathname).toBe('/status')
})

it('navigates directly when there are no unsaved changes', async () => {
  const { router, user } = renderGuard(false)
  await user.click(screen.getByRole('link', { name: 'Zum Status' }))

  expect(router.state.location.pathname).toBe('/status')
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

it('only prevents unloading while dirty and works without a data router', () => {
  const client = new QueryClient()
  const { rerender } = render(
    withClient(
      <MemoryRouter>
        <LeaveGuard dirty />
      </MemoryRouter>,
      client,
    ),
  )
  const dirtyEvent = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(dirtyEvent)
  expect(dirtyEvent.defaultPrevented).toBe(true)

  rerender(
    withClient(
      <MemoryRouter>
        <LeaveGuard dirty={false} />
      </MemoryRouter>,
      client,
    ),
  )
  const cleanEvent = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(cleanEvent)
  expect(cleanEvent.defaultPrevented).toBe(false)
})

it('does not ask when an ended session reloads the page', async () => {
  const reload = vi.spyOn(browserPage, 'reload').mockImplementation(() => {})
  const client = new QueryClient()
  render(
    withClient(
      <MemoryRouter>
        <LeaveGuard dirty />
      </MemoryRouter>,
      client,
    ),
  )

  endPage(client)
  // The reload first waits (briefly) for shared files to be discarded.
  await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1))
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  expect(event.defaultPrevented).toBe(false)
})
