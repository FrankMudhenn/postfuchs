import '@testing-library/jest-dom/vitest'
import type { ContractDetail, ContractSummary } from '@postfuchs/shared'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { SaveNoticeProvider } from '@/components/save-notice'
import { setLanguage } from '@/lib/i18n'
import { ContractPage } from './contract'
import { ContractsPage } from './contracts'

afterEach(async () => {
  cleanup()
  vi.unstubAllGlobals()
  localStorage.clear()
  await setLanguage('de')
})

it('shows the contract overview, form and details in English', async () => {
  await setLanguage('en')
  const insurance: ContractSummary = {
    id: 1,
    category: 'versicherung',
    title: null,
    provider: { id: 1, name: 'Example Insurance' },
    contractNumber: 'EX-1',
    premiumCents: 123450,
    premiumInterval: 'jährlich',
    endDate: null,
    noticePeriod: null,
    nextPremiumChange: null,
    endedOn: null,
    documentCount: 1,
    openPaymentCount: 1,
    userFields: [],
    uncertainFields: [],
  }
  const energy: ContractSummary = {
    ...insurance,
    id: 2,
    category: 'energie',
    provider: { id: 2, name: 'Example Energy' },
    contractNumber: 'EX-2',
    premiumCents: null,
    premiumInterval: null,
    documentCount: 2,
    openPaymentCount: 2,
  }
  const detail: ContractDetail = {
    ...insurance,
    documentCount: 1,
    notes: null,
    documents: [
      {
        id: 5,
        letterDate: '2026-10-01',
        receivedAt: '2026-10-02 08:00:00',
        docType: 'rechnung',
        senderName: 'Example Insurance',
        summary: null,
        letterState: null,
      },
    ],
    openPayments: [
      {
        id: 3,
        documentId: 4,
        amountCents: 3200,
        currency: 'EUR',
        recipient: 'Example & Co.',
        dueDate: null,
        dunningLevel: 0,
      },
    ],
  }
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input, init) => {
      const path = String(input)
      if (path === '/api/contracts' && init?.method === 'GET')
        return Response.json([insurance, energy])
      if (path === '/api/contracts/1' && init?.method === 'GET')
        return Response.json(detail)
      if (path === '/api/documents/filters' && init?.method === 'GET')
        return Response.json({ senders: [], tags: [], years: [], cases: [] })
      throw new Error(`Unexpected request: ${init?.method} ${path}`)
    }),
  )
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const router = createMemoryRouter(
    [
      { path: '/vertraege', element: <ContractsPage /> },
      { path: '/vertraege/:id', element: <ContractPage /> },
    ],
    { initialEntries: ['/vertraege'] },
  )
  const user = userEvent.setup()
  render(
    <QueryClientProvider client={client}>
      <SaveNoticeProvider>
        <RouterProvider router={router} />
      </SaveNoticeProvider>
    </QueryClientProvider>,
  )

  expect(
    screen.getByRole('heading', { name: 'Contracts and insurance' }),
  ).toBeVisible()
  expect(await screen.findByText('1 letter')).toBeVisible()
  expect(screen.getByText('2 letters')).toBeVisible()
  expect(screen.getByText('1 open payment')).toBeVisible()
  expect(screen.getByText('2 open payments')).toBeVisible()
  expect(
    screen.getByText('2 active contracts, about €1,234.50 a year in total'),
  ).toBeVisible()
  expect(screen.getByText('€1,234.50 yearly')).toBeVisible()
  expect(screen.getByRole('link', { name: 'Insurance' })).toBeVisible()

  await user.click(screen.getByRole('button', { name: 'New contract' }))
  const dialog = within(screen.getByRole('dialog', { name: 'New contract' }))
  expect(dialog.getByRole('combobox', { name: 'Provider' })).toBeVisible()
  expect(dialog.getByRole('button', { name: 'Create contract' })).toBeVisible()

  await user.keyboard('{Escape}')
  await user.click(screen.getByRole('link', { name: 'Insurance' }))
  expect(await screen.findByText('Open payments')).toBeVisible()
  expect(
    screen.getByRole('link', { name: 'View payment' }).closest('li'),
  ).toHaveTextContent('to Example & Co. · View payment · View letter')
  expect(
    screen.getByRole('link', { name: /Invoice, Example Insurance/u }),
  ).toHaveAttribute('href', '/ablage/5')
  expect(screen.getByRole('link', { name: 'View payment' })).toHaveAttribute(
    'href',
    '/zu-erledigen/3',
  )
  expect(screen.getByRole('link', { name: 'View letter' })).toHaveAttribute(
    'href',
    '/ablage/4',
  )
  expect(screen.getByRole('link', { name: 'archive' })).toHaveAttribute(
    'href',
    '/ablage',
  )
})
