import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { SaveNoticeProvider } from '@/components/save-notice'
import { ContractsPage } from './contracts'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function renderContracts() {
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const path = String(input)
    if (path === '/api/contracts' && init?.method === 'GET')
      return Response.json([])
    if (path === '/api/documents/filters' && init?.method === 'GET')
      return Response.json({ senders: [], tags: [], years: [], cases: [] })
    throw new Error(`Unexpected request: ${init?.method} ${path}`)
  })
  vi.stubGlobal('fetch', fetchMock)
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const router = createMemoryRouter(
    [{ path: '/vertraege', element: <ContractsPage /> }],
    { initialEntries: ['/vertraege'] },
  )
  render(
    <QueryClientProvider client={client}>
      <SaveNoticeProvider>
        <RouterProvider router={router} />
      </SaveNoticeProvider>
    </QueryClientProvider>,
  )
  return {
    user: userEvent.setup(),
    writes: () =>
      fetchMock.mock.calls.filter(([, init]) => init?.method !== 'GET'),
  }
}

it('asks before Escape discards a typed new contract', async () => {
  const { user, writes } = renderContracts()
  await user.click(await screen.findByRole('button', { name: 'Neuer Vertrag' }))
  const form = screen.getByRole('dialog', { name: 'Neuer Vertrag' })
  const provider = within(form).getByRole('textbox', { name: 'Bezeichnung' })
  await user.type(provider, 'Hausrat Pegelhaus')

  await user.keyboard('{Escape}')
  const guard = screen.getByRole('dialog', { name: 'Ungespeicherte Eingaben' })
  await user.click(within(guard).getByRole('button', { name: 'Hierbleiben' }))
  expect(
    screen.queryByRole('dialog', { name: 'Ungespeicherte Eingaben' }),
  ).not.toBeInTheDocument()
  expect(provider).toHaveValue('Hausrat Pegelhaus')

  await user.keyboard('{Escape}')
  await user.click(
    within(
      screen.getByRole('dialog', { name: 'Ungespeicherte Eingaben' }),
    ).getByRole('button', { name: 'Verwerfen und weiter' }),
  )
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(writes()).toEqual([])
})

it('closes an untouched new contract without asking', async () => {
  const { user } = renderContracts()
  await user.click(await screen.findByRole('button', { name: 'Neuer Vertrag' }))
  expect(screen.getByRole('dialog', { name: 'Neuer Vertrag' })).toBeVisible()
  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})
