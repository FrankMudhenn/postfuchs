import '@testing-library/jest-dom/vitest'
import type {
  PaymentDetail,
  PaymentListItem,
  PaymentListResponse,
  TransferDetail,
} from '@postfuchs/shared'
import {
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
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { paymentQuery } from '@/lib/payments'
import { taskDeferralFixture, taskFixture } from '@/test-fixtures/tasks'
import { SaveNoticeProvider } from '@/components/save-notice'
import { PaymentPage } from './payment'
import { PaymentsPage } from './payments'
import { TransferPage } from './transfer'

afterEach(() => {
  cleanup()
  onlineManager.setOnline(true)
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const payee = { id: 3, name: 'Erfundene Auenwerke GmbH' }

const payment: PaymentListItem = {
  stamp: 'stempel-1',
  id: 18,
  documentId: 7,
  caseId: 4,
  status: 'offen',
  amountCents: 12345,
  payableCents: 12345,
  currency: 'EUR',
  recipient: payee.name,
  iban: 'DE02120300000000202051',
  dueDate: '2026-12-16',
  dunningLevel: 0,
  overdue: false,
  occasion: null,
  letterDate: '2026-11-01',
  letterDateState: 'gelesen',
  receivedAt: '2026-11-02 08:00:00',
  sender: payee,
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
  claimOwnerId: payee.id,
  letterSenderId: payee.id,
  paidInCase: null,
  remainder: null,
  relatedPaid: [],
  caseUncertain: false,
  sameFileOpen: [],
  deferral: null,
}

const paymentDetail: PaymentDetail = {
  ...payment,
  origin: 'ai',
  userFields: [],
  letterInvoiceNumber: 'RE-AUE-26',
  crossedHint: null,
  crossedOpened: false,
  principalCents: null,
  invalidIban: null,
  referenceText: 'RE-AUE-26',
  uncertain: [],
  creditor: null,
}

const emptyList: PaymentListResponse = {
  items: [],
  deferred: [],
  tasks: [],
  deferredTasks: [],
  agenda: [],
  crossedHints: [],
  senders: [],
  summary: {
    openCount: 0,
    overdueCount: 0,
    unreadLetters: 0,
    pageLimitHeldLetters: 0,
    waitingForKey: false,
    totals: [],
    deferredCount: 0,
    deferredTotals: [],
    taskCount: 0,
    taskOverdueCount: 0,
    taskDeferredCount: 0,
  },
}

function queryClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } })
}

function renderPayment(client: QueryClient) {
  return render(
    <QueryClientProvider client={client}>
      <SaveNoticeProvider>
        <MemoryRouter initialEntries={['/zu-erledigen/18']}>
          <Routes>
            <Route path="/zu-erledigen/:id" element={<PaymentPage />} />
          </Routes>
        </MemoryRouter>
      </SaveNoticeProvider>
    </QueryClientProvider>,
  )
}

function unexpectedRequest() {
  return Response.json({ message: 'Unerwartete Anfrage.' }, { status: 404 })
}

describe('GiroCode aus dem Offline-Cache', () => {
  it('sperrt den GiroCode, solange die erneute IBAN-Prüfung offline pausiert', async () => {
    const client = queryClient()
    let revoked = false
    const fetchMock = vi.fn<typeof fetch>(async (path) =>
      path === '/api/payments/18'
        ? Response.json({
            ...paymentDetail,
            ibanWarning: revoked
              ? {
                  senderId: 3,
                  trustedIbans: ['DE89370400440532013000'],
                  enteredByHand: false,
                }
              : null,
          })
        : unexpectedRequest(),
    )
    vi.stubGlobal('fetch', fetchMock)
    const firstView = renderPayment(client)
    expect(
      await screen.findByRole('img', { name: 'GiroCode für die Banking-App' }),
    ).toBeVisible()
    expect(screen.getByRole('button', { name: 'IBAN kopieren' })).toBeEnabled()
    firstView.unmount()

    revoked = true
    onlineManager.setOnline(false)
    renderPayment(client)
    await waitFor(() =>
      expect(
        client.getQueryState(paymentQuery(client, 18).queryKey)?.fetchStatus,
      ).toBe('paused'),
    )
    expect(
      fetchMock.mock.calls.filter(([path]) => path === '/api/payments/18'),
    ).toHaveLength(1)
    expect
      .soft(
        screen.queryAllByRole('img', { name: 'GiroCode für die Banking-App' }),
        'Sichtbare GiroCodes während der Offline-Prüfung',
      )
      .toHaveLength(0)

    expect
      .soft(screen.queryByRole('button', { name: 'IBAN kopieren' }))
      .not.toBeInTheDocument()

    await act(async () => {
      onlineManager.setOnline(true)
    })
    expect(
      await screen.findByRole('alert', { name: 'Neue Bankverbindung' }),
    ).toBeVisible()
  })
})

describe('Zuordnung eines zurückgestellten Rests in der Oberfläche', () => {
  it('bietet auf der Überweisungsseite den zurückgestellten Rest von 5,00 € an', async () => {
    const user = userEvent.setup()
    const transfer: TransferDetail = {
      id: 30,
      amountCents: 500,
      currency: 'EUR',
      paidAt: '2026-11-21',
      note: null,
      assignedCents: 0,
      unassignedCents: 500,
      paymentCount: 0,
      sender: payee,
      iban: null,
      claimOwnerId: null,
      createdAt: '2026-11-23 11:00:00.000',
      createdBy: null,
      payments: [],
    }
    const list: PaymentListResponse = {
      ...emptyList,
      deferred: [
        {
          ...payment,
          amountCents: 12845,
          payableCents: 500,
          dunningLevel: 1,
          remainder: {
            remainderCents: 500,
            basisCents: 12845,
            confirmedAt: '2026-11-23 11:00:00.000',
            confirmedBy: null,
            current: true,
          },
          deferral: {
            paymentId: 18,
            state: 'zurueckgestellt',
            until: '2026-12-01',
            returnsOn: '2026-12-01',
            deferredAt: '2026-11-23 11:00:00.000',
            deferredBy: null,
            deadlineCleared: false,
            newLetter: null,
          },
        },
      ],
      summary: {
        ...emptyList.summary,
        deferredCount: 1,
        deferredTotals: [{ currency: 'EUR', amountCents: 500 }],
      },
    }
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (path) => {
        if (path === '/api/transfers/30') return Response.json(transfer)
        if (path === '/api/payments?absender=3') return Response.json(list)
        return unexpectedRequest()
      }),
    )
    const client = queryClient()
    render(
      <QueryClientProvider client={client}>
        <SaveNoticeProvider>
          <MemoryRouter initialEntries={['/ueberweisungen/30']}>
            <Routes>
              <Route path="/ueberweisungen/:id" element={<TransferPage />} />
            </Routes>
          </MemoryRouter>
        </SaveNoticeProvider>
      </QueryClientProvider>,
    )

    await user.click(
      await screen.findByRole('button', { name: 'Zahlung zuordnen' }),
    )
    const choices = screen.getByRole('combobox', { name: 'Offene Zahlung' })
    await waitFor(() => expect(choices).toBeEnabled())
    expect(
      await within(choices).findByRole('option', {
        name: /Erfundene Auenwerke GmbH\s+·\s+5,00\s+€/u,
      }),
    ).toBeInTheDocument()
  })
})

it('keeps the draft for a deferred task over the minute refresh and moves its row after closing', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-11-28T22:59:55Z'))
  const midnight = Date.parse('2026-11-28T23:00:00Z')
  const title = '100 € mit Absender klären'
  const open = { ...taskFixture, title }
  const deferred = {
    ...open,
    listed: false,
    deferral: {
      ...taskDeferralFixture,
      until: '2026-11-29',
      returnsOn: '2026-11-29',
    },
  }
  const fetchMock = vi.fn<typeof fetch>(async (path) => {
    if (path !== '/api/payments') return unexpectedRequest()
    const afterMidnight = Date.now() >= midnight
    return Response.json({
      ...emptyList,
      tasks: afterMidnight ? [open] : [],
      deferredTasks: afterMidnight ? [] : [deferred],
      agenda: afterMidnight ? [{ type: 'task', id: 31 }] : [],
      summary: {
        ...emptyList.summary,
        taskCount: afterMidnight ? 1 : 0,
        taskDeferredCount: afterMidnight ? 0 : 1,
      },
    } satisfies PaymentListResponse)
  })
  vi.stubGlobal('fetch', fetchMock)
  render(
    <QueryClientProvider client={queryClient()}>
      <SaveNoticeProvider>
        <MemoryRouter>
          <PaymentsPage />
        </MemoryRouter>
      </SaveNoticeProvider>
    </QueryClientProvider>,
  )
  await act(() => vi.advanceTimersByTimeAsync(100))
  const section = within(screen.getByRole('region', { name: 'Zurückgestellt' }))
  const row = section.getByRole('listitem', { name: title })
  fireEvent.click(within(row).getByRole('button', { name: 'Bearbeiten' }))
  await act(() => vi.advanceTimersByTimeAsync(100))
  const dialog = within(
    screen.getByRole('dialog', { name: 'Aufgabe bearbeiten' }),
  )
  const textbox = dialog.getByRole('textbox', { name: 'Titel' })
  fireEvent.change(textbox, {
    target: { value: '100 € mit Absender klären am Dienstag' },
  })
  await act(() => vi.advanceTimersByTimeAsync(65_000))

  expect(
    screen.getByRole('dialog', { name: 'Aufgabe bearbeiten' }),
  ).toBeVisible()
  expect(row).toBeInTheDocument()
  expect(textbox).toHaveValue('100 € mit Absender klären am Dienstag')
  fireEvent.click(dialog.getByRole('button', { name: 'Abbrechen' }))
  await act(() => vi.advanceTimersByTimeAsync(100))
  const agenda = within(screen.getByRole('region', { name: 'Zahlungen' }))
  expect(agenda.getByRole('listitem', { name: title })).toBeVisible()
  expect(screen.queryByRole('region', { name: 'Zurückgestellt' })).toBeNull()
})
