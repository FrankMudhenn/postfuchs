import '@testing-library/jest-dom/vitest'
import type { PaymentListItem, PaymentListResponse } from '@postfuchs/shared'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { SaveNoticeProvider } from '@/components/save-notice'
import { setLanguage } from '@/lib/i18n'
import { PaymentsPage } from './payments'

afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
  await setLanguage('de')
})

const sender = { id: 3, name: 'Fox Hill Council' }
const payment: PaymentListItem = {
  stamp: 'test-stamp',
  id: 18,
  status: 'offen',
  amountCents: 4000,
  payableCents: 4000,
  currency: 'EUR',
  recipient: sender.name,
  dueDate: '2026-12-16',
  dunningLevel: 0,
  overdue: false,
  occasion: null,
  documentId: 7,
  letterDate: '2026-11-01',
  letterDateState: 'gelesen',
  receivedAt: '2026-11-02 08:00:00',
  sender,
  caseId: 4,
  paidAt: null,
  settledAt: null,
  settledBy: null,
  note: null,
  letterDeletedAt: null,
  letterInTrash: false,
  reopenedAfter: null,
  duplicates: [],
  iban: null,
  ibanWarning: null,
  transfer: null,
  possibleTransfers: [],
  claimOwnerId: null,
  letterSenderId: sender.id,
  paidInCase: null,
  remainder: null,
  relatedPaid: [],
  caseUncertain: false,
  sameFileOpen: [],
  deferral: null,
}

it('shows the to-do heading, filters, total and selected payments in English', async () => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-GB'])
  await setLanguage('en')
  localStorage.setItem('postfuchs.zu-erledigen.sortierung', 'briefdatum-ab')
  const items = [
    {
      ...payment,
      id: 19,
      documentId: 8,
      letterDate: '2026-11-12',
      amountCents: 2600,
      payableCents: 2600,
    },
    payment,
  ]
  const response: PaymentListResponse = {
    items,
    summary: {
      openCount: 2,
      overdueCount: 0,
      totals: [{ currency: 'EUR', amountCents: 6600 }],
      unreadLetters: 0,
      pageLimitHeldLetters: 0,
      waitingForKey: false,
      deferredCount: 0,
      deferredTotals: [],
      taskCount: 0,
      taskOverdueCount: 0,
      taskDeferredCount: 0,
    },
    senders: [sender],
    tasks: [],
    agenda: items.map(({ id }) => ({ type: 'payment', id })),
    crossedHints: [],
    deferred: [],
    deferredTasks: [],
  }
  const fetchMock = vi.fn<typeof fetch>(async (url) =>
    url === '/api/payments?absender=3&sortierung=briefdatum-ab'
      ? Response.json(response)
      : new Response(null, { status: 404 }),
  )
  vi.stubGlobal('fetch', fetchMock)
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  })
  const user = userEvent.setup()
  render(
    <QueryClientProvider client={client}>
      <SaveNoticeProvider>
        <MemoryRouter initialEntries={['/zu-erledigen?absender=3']}>
          <PaymentsPage />
        </MemoryRouter>
      </SaveNoticeProvider>
    </QueryClientProvider>,
  )

  expect(screen.getByRole('heading', { name: 'To do' })).toBeVisible()
  const summary = within(await screen.findByRole('region', { name: 'Summary' }))
  expect(summary.getByText('Total open')).toBeVisible()
  expect(summary.getByText('€66.00')).toBeVisible()

  const filters = within(screen.getByRole('search', { name: 'Filter' }))
  const senderFilter = filters.getByRole('combobox', { name: 'Sender' })
  expect(senderFilter).toHaveValue('3')
  expect(
    within(senderFilter).getByRole('option', { name: 'All' }),
  ).toBeVisible()
  const sort = filters.getByRole('combobox', { name: 'Sort order' })
  expect(sort).toHaveValue('briefdatum-ab')
  expect(
    within(sort).getByRole('option', {
      name: 'Letter date, newest first',
      selected: true,
    }),
  ).toBeVisible()
  expect(filters.getByRole('button', { name: 'Reset filters' })).toBeVisible()

  const selection = within(screen.getByRole('group', { name: 'Selection' }))
  await user.click(
    selection.getByRole('checkbox', { name: 'Select all visible payments' }),
  )
  expect(selection.getByText('2 payments selected, €66.00')).toBeVisible()
})
