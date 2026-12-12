import '@testing-library/jest-dom/vitest'
import type { TransferDetail } from '@postfuchs/shared'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { SaveNoticeProvider } from '@/components/save-notice'
import { setLanguage } from '@/lib/i18n'
import { TransferPage } from './transfer'

afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
  await setLanguage('de')
})

const transfer: TransferDetail = {
  id: 41,
  sender: { id: 7, name: 'Fox Hill Council' },
  amountCents: 70000,
  currency: 'EUR',
  assignedCents: 68340,
  unassignedCents: 1660,
  paymentCount: 1,
  paidAt: null,
  note: 'November invoice',
  iban: null,
  claimOwnerId: null,
  createdAt: '2026-11-21 12:00:00',
  createdBy: 'Sam Example',
  payments: [
    {
      paymentId: 11,
      documentId: 101,
      letterDeletedAt: null,
      letterInTrash: false,
      paidCents: 68340,
      currency: 'EUR',
      occasion: null,
      letterDate: null,
      invoiceNumber: 'FOX-11',
      settledAt: '2026-11-21 12:01:00',
    },
  ],
}

it('shows the transfer, its assigned payment and the undo dialog in English', async () => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-GB'])
  await setLanguage('en')
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (url) =>
      url === '/api/transfers/41'
        ? Response.json(transfer)
        : new Response(null, { status: 404 }),
    ),
  )
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  })
  const user = userEvent.setup()
  render(
    <QueryClientProvider client={client}>
      <SaveNoticeProvider>
        <MemoryRouter initialEntries={['/ueberweisungen/41']}>
          <Routes>
            <Route path="/ueberweisungen/:id" element={<TransferPage />} />
          </Routes>
        </MemoryRouter>
      </SaveNoticeProvider>
    </QueryClientProvider>,
  )

  const heading = await screen.findByRole('heading', {
    name: 'Transfer to Fox Hill Council',
  })
  expect(
    within(heading).getByRole('link', { name: 'Fox Hill Council' }),
  ).toHaveAttribute('href', '/absender/7')
  expect(
    screen.getByText('€700.00 transferred · €683.40 assigned ·'),
  ).toHaveTextContent(
    '€700.00 transferred · €683.40 assigned · €16.60 unassigned',
  )
  expect(screen.getByText('Note: November invoice')).toBeVisible()
  const payments = within(
    screen.getByRole('region', { name: 'Assigned payments' }),
  )
  expect(payments.getByText('Invoice number: FOX-11')).toBeVisible()
  expect(payments.getByRole('link', { name: 'Letter' })).toBeVisible()

  await user.click(
    screen.getByRole('button', { name: 'Undo (whole transfer)' }),
  )
  const dialog = within(screen.getByRole('dialog', { name: 'Undo transfer' }))
  expect(
    dialog.getByText('Reopen 1 payment and remove the transfer?'),
  ).toBeVisible()
  expect(dialog.getByRole('button', { name: 'Cancel' })).toBeVisible()
})
