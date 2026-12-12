import '@testing-library/jest-dom/vitest'
import type { CrossedReminderHint } from '@postfuchs/shared'
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from '@tanstack/react-query'
import {
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { apiFetch } from '@/lib/api'
import { CrossedReminderNotice } from './crossed-reminder-notice'

const hint: CrossedReminderHint = {
  reminderPaymentId: 42,
  documentId: 17,
  letterDate: '2026-11-08',
  amountCents: 12500,
  currency: 'EUR',
  paidCents: 12000,
  remainderCents: 500,
  invoiceNumberMatches: true,
  dismissed: false,
  paid: [
    {
      paymentId: 38,
      documentId: 16,
      amountCents: 12000,
      paidCents: 12000,
      currency: 'EUR',
      status: 'bezahlt',
      paidAt: '2026-11-10',
      settledAt: '2026-11-10 18:00:00.000',
    },
  ],
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const assignmentWarning =
  'Die Mahnung nennt nicht die Rechnungsnummer der bezahlten Zahlung; prüf, ob sie dazu gehört.'

function renderNotice(
  props: Parameters<typeof CrossedReminderNotice>[0],
  response = () => Response.json({ id: 42 }),
) {
  const client = new QueryClient()
  const fetchMock = vi.fn<typeof fetch>(async () => response())
  vi.stubGlobal('fetch', fetchMock)
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <CrossedReminderNotice {...props} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { client, fetchMock, user: userEvent.setup() }
}

it('shows the possible fee and links to the reminder and the paid invoice', async () => {
  const { client, fetchMock, user } = renderNotice({ hint })
  const listKey = ['payments', 'list', '']
  const invoiceKey = ['payments', 'detail', 38]
  const reminderKey = ['documents', 'detail', 17]
  for (const key of [listKey, invoiceKey, reminderKey])
    client.setQueryData(key, {})

  expect(
    screen.getByText(
      'Diese Mahnung wurde geschrieben, bevor deine Zahlung beim Absender angekommen sein kann. Möglicherweise sind noch 5,00 € Gebühren offen.',
    ),
  ).toBeVisible()
  expect(
    screen.getByText('über 125,00 €, bezahlt', { exact: false }),
  ).toBeVisible()
  expect(screen.queryByText(assignmentWarning)).not.toBeInTheDocument()
  expect(
    screen.getByRole('link', { name: 'Mahnung vom 08.11.2026' }),
  ).toHaveAttribute('href', '/ablage/17')
  expect(
    screen.getByRole('link', { name: '120,00\u00a0€ am 10.11.2026' }),
  ).toHaveAttribute('href', '/zu-erledigen/38')

  await user.click(screen.getByRole('button', { name: 'Restbetrag öffnen' }))
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/payments/42/crossed',
    expect.objectContaining({
      method: 'POST',
      body: '{"amountCents":12500,"remainderCents":500}',
    }),
  )
  await waitFor(() => {
    for (const key of [listKey, invoiceKey, reminderKey]) {
      expect(client.getQueryState(key)?.isInvalidated).toBe(true)
    }
  })
})

it('asks to verify the assignment when a fee is suggested without a matching invoice number', () => {
  renderNotice({ hint: { ...hint, invoiceNumberMatches: false } })

  expect(screen.getByText(assignmentWarning, { exact: true })).toBeVisible()
})

it('asks to check for fees and opens the reminder when no amount is known', async () => {
  const { fetchMock, user } = renderNotice({
    hint: { ...hint, remainderCents: null, invoiceNumberMatches: false },
  })
  expect(
    screen.getByText(
      'Diese Mahnung wurde geschrieben, bevor deine Zahlung beim Absender angekommen sein kann. Prüf, ob darin Gebühren stehen, die noch offen sind.',
    ),
  ).toBeVisible()
  expect(screen.queryByText(assignmentWarning)).not.toBeInTheDocument()
  // Without a remainder, opening counts the full amount.
  expect(
    screen.getByText(
      'Öffnest du die Mahnung, zählt ihr voller Betrag von 125,00 €. Zieh dann selbst ab, was du schon bezahlt hast.',
    ),
  ).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Restbetrag öffnen' })).toBeNull()
  await user.click(screen.getByRole('button', { name: 'Mahnung öffnen' }))
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/payments/42/crossed',
    expect.objectContaining({
      method: 'POST',
      body: '{"amountCents":12500,"remainderCents":null}',
    }),
  )
})

it('dismisses the reminder hint with the displayed amounts', async () => {
  const { fetchMock, user } = renderNotice({ hint })
  await user.click(screen.getByRole('button', { name: 'Erledigt' }))
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/payments/42/crossed/dismiss',
    expect.objectContaining({
      method: 'POST',
      body: '{"amountCents":12500,"remainderCents":500}',
    }),
  )
})

it('shows only the dismissed hint and lets the user restore it', async () => {
  const { fetchMock, user } = renderNotice({
    hint: { ...hint, dismissed: true },
  })
  expect(
    screen.getByText(
      'Hinweis auf möglicherweise offene Gebühren ausgeblendet.',
    ),
  ).toBeVisible()
  expect(screen.getAllByRole('button')).toHaveLength(1)
  expect(screen.queryByRole('link')).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Wieder einblenden' }))
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/payments/42/crossed/dismiss',
    expect.objectContaining({ method: 'DELETE', body: undefined }),
  )
})

it('shows that the reminder was opened and lets the user undo it', async () => {
  const { fetchMock, user } = renderNotice({ openedPaymentId: 42 })
  expect(
    screen.getByText('Du hast diese Mahnung trotz deiner Zahlung geöffnet.'),
  ).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Zurücknehmen' }))
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/payments/42/crossed',
    expect.objectContaining({ method: 'DELETE', body: undefined }),
  )
})

it('shows the message from a conflicting update', async () => {
  const { user } = renderNotice({ hint }, () =>
    Response.json(
      {
        message:
          'Der Hinweis zu dieser Mahnung oder die Zahlung hat sich inzwischen geändert. Bitte lade die Seite neu und prüfe die Angaben.',
      },
      { status: 409 },
    ),
  )
  await user.click(screen.getByRole('button', { name: 'Restbetrag öffnen' }))
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Der Hinweis zu dieser Mahnung oder die Zahlung hat sich inzwischen geändert. Bitte lade die Seite neu und prüfe die Angaben.',
  )
})

it.each(['Erledigt', 'Restbetrag öffnen'])(
  'reloads the payment list when %s returns a seen conflict',
  async (action) => {
    let listReads = 0
    const { client, fetchMock, user } = renderNotice({ hint })
    fetchMock.mockImplementation(async (path) => {
      if (path === '/api/payments') {
        listReads += 1
        return Response.json({ items: [] })
      }
      return Response.json(
        {
          code: 'seen-changed',
          message: 'Der Hinweis wurde inzwischen geändert.',
        },
        { status: 409 },
      )
    })
    const { result } = renderHook(() =>
      useQuery(
        {
          queryKey: ['payments', 'list', ''],
          queryFn: () => apiFetch(client, '/api/payments'),
        },
        client,
      ),
    )
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(listReads).toBe(1)

    await user.click(screen.getByRole('button', { name: action }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Der Hinweis wurde inzwischen geändert.',
    )
    await waitFor(() => expect(listReads).toBe(2))
  },
)
