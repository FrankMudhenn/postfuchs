import '@testing-library/jest-dom/vitest'
import type {
  PaymentDetail,
  PaymentListItem,
  SenderDetail,
  SenderHistoryEntry,
  TransferDetail,
  TransferRef,
} from '@postfuchs/shared'
import {
  focusManager,
  QueryClient,
  QueryClientProvider,
  onlineManager,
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
import { afterEach, expect, it, vi, type Mock } from 'vitest'
import { SaveNoticeProvider } from '@/components/save-notice'
import { paymentListQuery } from '@/lib/payments'
import { paymentDefaults, paymentDetailFields } from '@/test-fixtures/payments'
import { PaymentPage } from './payment'
import { PaymentsPage } from './payments'
import { SenderPage } from './sender'
import { TransferPage } from './transfer'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const sender = { id: 7, name: 'Gemeinde Fuchsberg' }

function payment(id: number, cents: number, occasion: string): PaymentListItem {
  return {
    ...paymentDefaults(),
    id,
    stamp: `stempel-${id}`,
    letterSenderId: 7,
    caseId: id,
    status: 'offen',
    amountCents: cents,
    payableCents: cents,
    currency: 'EUR',
    recipient: 'Gemeinde Fuchsberg',
    iban: 'DE02120300000000202051',
    dueDate: null,
    dunningLevel: 0,
    occasion,
    documentId: id + 100,
    letterDate: '2026-11-02',
    letterDateState: 'gelesen',
    receivedAt: '2026-11-03 09:00:00',
    sender,
  }
}

const bills = [
  payment(11, 12000, 'Grundsteuer 1. Quartal'),
  payment(12, 8550, 'Abfallgebühr'),
  payment(13, 23040, 'Grundsteuer 2. Quartal'),
  payment(14, 4750, 'Straßenreinigung'),
  payment(15, 20000, 'Grundsteuer 3. Quartal'),
]
const transferRef: TransferRef = {
  id: 41,
  amountCents: 70000,
  currency: 'EUR',
  assignedCents: 68340,
  unassignedCents: 1660,
  paymentCount: 5,
  paidAt: '2026-11-20',
  note: null,
}
const advance: TransferRef = {
  id: 42,
  amountCents: 8990,
  currency: 'EUR',
  assignedCents: 0,
  unassignedCents: 8990,
  paymentCount: 0,
  paidAt: '2026-11-10',
  note: 'Hundesteuer 2026',
}
const transfer: TransferDetail = {
  ...transferRef,
  sender,
  claimOwnerId: null,
  iban: 'DE02120300000000202051',
  createdAt: '2026-11-21 12:00:00',
  createdBy: 'Alex Fiktiv',
  payments: bills.map((bill) => ({
    paymentId: bill.id,
    documentId: bill.documentId,
    letterDeletedAt: null,
    letterInTrash: false,
    paidCents: bill.payableCents,
    currency: bill.currency,
    occasion: bill.occasion,
    letterDate: bill.letterDate,
    invoiceNumber: `FUCHS-${bill.id}`,
    settledAt: '2026-11-21 12:01:00.000',
  })),
}
const senderDetail: SenderDetail = {
  ...sender,
  kind: 'behoerde',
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
}

function renderPage(
  path: string,
  respond: (
    path: string,
    init?: RequestInit,
  ) => Response | Promise<Response> | undefined,
) {
  const fetchMock = vi.fn<typeof fetch>(
    async (input, init) =>
      respond(String(input), init) ??
      Response.json({ message: 'Nicht gefunden.' }, { status: 404 }),
  )
  vi.stubGlobal('fetch', fetchMock)
  const user = userEvent.setup()
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const view = render(
    <QueryClientProvider client={client}>
      <SaveNoticeProvider>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/zu-erledigen" element={<PaymentsPage />} />
            <Route path="/zu-erledigen/:id" element={<PaymentPage />} />
            <Route path="/ueberweisungen/:id" element={<TransferPage />} />
            <Route path="/absender/:id" element={<SenderPage />} />
          </Routes>
        </MemoryRouter>
      </SaveNoticeProvider>
    </QueryClientProvider>,
  )
  return { user, fetchMock, client, unmount: view.unmount }
}

function expectPost(
  fetchMock: Mock<typeof fetch>,
  path: string,
  expected: unknown,
) {
  const calls = fetchMock.mock.calls.filter(
    ([url, options]) => url === path && options?.method === 'POST',
  )
  expect(calls).toHaveLength(1)
  expect(JSON.parse(String(calls[0]?.[1]?.body))).toEqual(expected)
}

function expectNoPost(fetchMock: Mock<typeof fetch>, path: string) {
  expect(fetchMock).not.toHaveBeenCalledWith(
    path,
    expect.objectContaining({ method: 'POST' }),
  )
}

function paymentList(items: PaymentListItem[]) {
  return Response.json({
    items,
    senders: [sender],
    summary: {
      openCount: 5,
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
    crossedHints: [],
    deferredTasks: [],
    deferred: [],
    tasks: [],
    agenda: items.map(({ id }) => ({ type: 'payment', id })),
  })
}

function paymentDetail(bill: PaymentListItem): PaymentDetail {
  return {
    ...bill,
    ...paymentDetailFields(),
    origin: 'ai',
    principalCents: null,
    referenceText: null,
    uncertain: [],
  }
}

async function settleBills(
  items: PaymentListItem[] = bills,
  transferId?: number,
) {
  const rendered = renderPage('/zu-erledigen', (path) => {
    if (path === '/api/payments') return paymentList(items)
    if (path === '/api/payments/settle')
      return Response.json({
        ids: transferId === 43 ? [11, 12, 13, 15] : items.map(({ id }) => id),
        settledAt: '2026-11-21 12:01:00.000',
        transferId,
      })
    if (path === '/api/transfers/41/undo')
      return Response.json({ superseded: [] })
  })
  await rendered.user.click(
    await screen.findByRole('checkbox', { name: 'Alle sichtbaren auswählen' }),
  )
  await rendered.user.click(
    within(screen.getByRole('group', { name: 'Auswahl' })).getByRole('button', {
      name: 'Bezahlt …',
    }),
  )
  return { ...rendered, dialog: within(await screen.findByRole('dialog')) }
}

it('records all five bills with the transferred amount and undoes that transfer from the list', async () => {
  const { user, dialog, fetchMock } = await settleBills(bills, 41)
  const amount = dialog.getByLabelText('Überwiesener Betrag (freiwillig)')
  await user.type(amount, '683,40')
  expect(
    dialog.getByText('683,40 € überwiesen, 683,40 € zugeordnet,'),
  ).toHaveTextContent(
    '683,40 € überwiesen, 683,40 € zugeordnet, alles zugeordnet',
  )
  expect(
    dialog.queryByText(/Der überwiesene Betrag ist kleiner/u),
  ).not.toBeInTheDocument()
  await user.clear(amount)
  await user.type(amount, '700,00')
  const amounts = dialog.getByText('700,00 € überwiesen, 683,40 € zugeordnet,')
  expect(amounts).toHaveTextContent(
    '700,00 € überwiesen, 683,40 € zugeordnet, 16,60 € nicht zugeordnet',
  )
  expect(amounts).toHaveAttribute('aria-live', 'polite')
  await user.click(
    dialog.getByRole('button', { name: '5 Zahlungen als bezahlt markieren' }),
  )
  expectPost(fetchMock, '/api/payments/settle', {
    ids: [11, 12, 13, 14, 15],
    status: 'bezahlt',
    paidAt: null,
    note: '',
    expected: [
      { id: 11, stamp: 'stempel-11' },
      { id: 12, stamp: 'stempel-12' },
      { id: 13, stamp: 'stempel-13' },
      { id: 14, stamp: 'stempel-14' },
      { id: 15, stamp: 'stempel-15' },
    ],
    transfer: {
      amountCents: 70000,
      iban: 'DE02120300000000202051',
    },
  })
  expect(
    await screen.findByText(
      '5 Zahlungen als bezahlt markiert, als eine Überweisung über 700,00 €.',
    ),
  ).toBeVisible()
  expect(
    screen.getByRole('link', { name: 'Überweisung ansehen' }),
  ).toHaveAttribute('href', '/ueberweisungen/41')
  await user.click(screen.getByRole('button', { name: 'Rückgängig' }))
  expectPost(fetchMock, '/api/transfers/41/undo', {
    paymentIds: [11, 12, 13, 14, 15],
  })
  expect(
    await screen.findByText('5 Zahlungen sind wieder offen.'),
  ).toBeVisible()
})

it('asks which bills are paid when the transfer is smaller and sends only the four chosen bills', async () => {
  const { user, dialog, fetchMock } = await settleBills(bills, 43)
  await user.type(
    dialog.getByLabelText('Überwiesener Betrag (freiwillig)'),
    '680,00',
  )
  const choice = within(
    dialog.getByRole('group', {
      name: 'Der überwiesene Betrag ist kleiner als die Summe. Welche Zahlungen hast du mit dieser Überweisung vollständig bezahlt?',
    }),
  )
  const boxes = choice.getAllByRole('checkbox')
  expect(boxes).toHaveLength(5)
  for (const box of boxes) expect(box).not.toBeChecked()
  expect(
    dialog.getByRole('button', { name: '0 Zahlungen als bezahlt markieren' }),
  ).toBeDisabled()
  for (const label of ['120,00', '85,50', '230,40', '200,00']) {
    await user.click(
      choice.getByRole('checkbox', { name: new RegExp(label, 'u') }),
    )
  }
  expect(
    dialog.getByText('680,00 € überwiesen, 635,90 € zugeordnet,'),
  ).toHaveTextContent(
    '680,00 € überwiesen, 635,90 € zugeordnet, 44,10 € nicht zugeordnet',
  )
  const fourth = choice.getByRole('checkbox', {
    name: /Straßenreinigung.*47,50/u,
  })
  await user.click(fourth)
  expect(
    dialog.getByText('680,00 € überwiesen, 683,40 € zugeordnet,'),
  ).toHaveTextContent(
    '680,00 € überwiesen, 683,40 € zugeordnet, 3,40 € mehr zugeordnet als überwiesen',
  )
  await user.click(fourth)
  await user.click(
    dialog.getByRole('button', { name: '4 Zahlungen als bezahlt markieren' }),
  )
  expectPost(fetchMock, '/api/payments/settle', {
    ids: [11, 12, 13, 15],
    status: 'bezahlt',
    paidAt: null,
    note: '',
    expected: [
      { id: 11, stamp: 'stempel-11' },
      { id: 12, stamp: 'stempel-12' },
      { id: 13, stamp: 'stempel-13' },
      { id: 15, stamp: 'stempel-15' },
    ],
    transfer: {
      amountCents: 68000,
      iban: 'DE02120300000000202051',
    },
  })
  expect(
    await screen.findByText(
      '4 Zahlungen als bezahlt markiert, als eine Überweisung über 680,00 €.',
    ),
  ).toBeVisible()
})

it.each([
  [
    'two senders',
    { sender: { id: 8, name: 'Wasserverband Fuchsberg' }, letterSenderId: 8 },
  ],
  ['two bank accounts of one sender', { iban: 'DE89370400440532013000' }],
])('omits the transfer field for %s', async (_description, change) => {
  const { dialog } = await settleBills([bills[0]!, { ...bills[1]!, ...change }])
  expect(
    dialog.queryByLabelText('Überwiesener Betrag (freiwillig)'),
  ).not.toBeInTheDocument()
  expect(
    dialog.getByText(
      'Die Zahlungen gehen an verschiedene Empfänger (Absender oder Bankverbindung). Eine gemeinsame Überweisung lässt sich deshalb nicht eintragen.',
    ),
  ).toBeVisible()
  expect(
    dialog.getByRole('button', { name: '2 Zahlungen als bezahlt markieren' }),
  ).toBeEnabled()
})

it('blocks an invalid amount and leaves the transfer out when the amount is cleared', async () => {
  const { user, dialog, fetchMock } = await settleBills()
  const amount = dialog.getByLabelText('Überwiesener Betrag (freiwillig)')
  const submit = dialog.getByRole('button', {
    name: '5 Zahlungen als bezahlt markieren',
  })
  await user.type(amount, '12,345')
  expect(
    dialog.getByText('Bitte gib einen Betrag wie 700,00 ein.'),
  ).toBeVisible()
  expect(submit).toBeDisabled()
  await user.clear(amount)
  await user.click(submit)
  expectPost(fetchMock, '/api/payments/settle', {
    ids: [11, 12, 13, 14, 15],
    status: 'bezahlt',
    paidAt: null,
    note: '',
    expected: [
      { id: 11, stamp: 'stempel-11' },
      { id: 12, stamp: 'stempel-12' },
      { id: 13, stamp: 'stempel-13' },
      { id: 14, stamp: 'stempel-14' },
      { id: 15, stamp: 'stempel-15' },
    ],
  })
  expect(
    await screen.findByText('5 Zahlungen als bezahlt markiert.'),
  ).toBeVisible()
})

it('warns about a missing letter sender in a selection and does not offer a shared transfer', async () => {
  const { dialog } = await settleBills([
    payment(11, 12000, 'Grundsteuer'),
    { ...payment(12, 8550, 'Abfallgebühr'), letterSenderId: null },
  ])
  expect(
    dialog.getByText(
      'Für Gemeinde Fuchsberg fehlt am Brief der Absender. Prüfe die IBAN selbst. Das Abhaken bestätigt sie nicht.',
    ),
  ).toBeVisible()
  expect(dialog.queryByLabelText('Überwiesener Betrag (freiwillig)')).toBeNull()
  expect(
    dialog.getByRole('button', { name: '2 Zahlungen als bezahlt markieren' }),
  ).toBeEnabled()
})

it('shows the bank account warning and a possible transfer when settling', async () => {
  const { dialog } = await settleBills([
    {
      ...payment(16, 8990, 'Hundesteuer'),
      ibanWarning: {
        senderId: 7,
        trustedIbans: ['DE89370400440532013000'],
        enteredByHand: false,
      },
      possibleTransfers: [advance],
    },
  ])
  expect(
    dialog.getByText(
      'Neue Bankverbindung bei Gemeinde Fuchsberg: Prüf sie vorher. Das Abhaken bestätigt sie nicht.',
    ),
  ).toBeVisible()
  expect(dialog.getByText('Vielleicht schon bezahlt')).toBeVisible()
  expect(
    dialog.getByText(
      'Gemeinde Fuchsberg: Überweisung vom 10.11.2026 über 89,90 €, davon nicht zugeordnet 89,90 €',
    ),
  ).toBeVisible()
  expect(dialog.getByRole('link', { name: 'Überweisung' })).toHaveAttribute(
    'href',
    '/ueberweisungen/42',
  )
})

it('shows the transfer and sends the five displayed payment ids when undoing it', async () => {
  let removed = false
  const { user, fetchMock } = renderPage('/ueberweisungen/41', (path) => {
    if (path === '/api/transfers/41')
      return removed
        ? Response.json(
            { message: 'Die Überweisung wurde nicht gefunden.' },
            { status: 404 },
          )
        : Response.json(transfer)
    if (path === '/api/transfers/41/undo') {
      removed = true
      return Response.json({ superseded: [] })
    }
    if (path === '/api/senders/7') return Response.json(senderDetail)
  })
  expect(
    await screen.findByRole('heading', {
      name: 'Überweisung an Gemeinde Fuchsberg',
    }),
  ).toBeVisible()
  expect(
    screen.getByText('700,00 € überwiesen · 683,40 € zugeordnet ·'),
  ).toHaveTextContent(
    '700,00 € überwiesen · 683,40 € zugeordnet · 16,60 € nicht zugeordnet',
  )
  const payments = within(
    screen.getByRole('region', { name: 'Zugeordnete Zahlungen' }),
  )
  expect(payments.getAllByRole('listitem')).toHaveLength(5)
  expect(payments.getByText('Rechnungsnummer: FUCHS-14')).toBeVisible()
  await user.click(
    screen.getByRole('button', { name: 'Rückgängig (ganze Überweisung)' }),
  )
  const dialog = within(screen.getByRole('dialog'))
  expect(
    dialog.getByText(
      'Alle 5 Zahlungen wieder öffnen und die Überweisung entfernen?',
    ),
  ).toBeVisible()
  await user.click(dialog.getByRole('button', { name: 'Rückgängig' }))
  expectPost(fetchMock, '/api/transfers/41/undo', {
    paymentIds: [11, 12, 13, 14, 15],
  })
  expect(
    await screen.findByText(
      'Überweisung entfernt. 5 Zahlungen sind wieder offen.',
    ),
  ).toBeVisible()
  const detailReads = fetchMock.mock.calls.filter(
    ([path]) => path === '/api/transfers/41',
  )
  expect(detailReads).toHaveLength(1)
})

it('reopens an individual bill using the settlement time shown by the server', async () => {
  const { user, fetchMock } = renderPage('/ueberweisungen/41', (path) => {
    if (path === '/api/transfers/41') return Response.json(transfer)
    if (path === '/api/payments/reopen')
      return Response.json({ ids: [14], superseded: [] })
  })
  const bill = (await screen.findByText('Straßenreinigung')).closest('li')!
  await user.click(within(bill).getByRole('button', { name: 'Entnehmen' }))
  expectPost(fetchMock, '/api/payments/reopen', {
    ids: [14],
    settledAt: '2026-11-21 12:01:00.000',
  })
  expect(await screen.findByText('Die Zahlung ist wieder offen.')).toBeVisible()
})

it('keeps a bill that stays closed explained on the page', async () => {
  const { user } = renderPage('/ueberweisungen/41', (path) => {
    if (path === '/api/transfers/41') return Response.json(transfer)
    if (path === '/api/payments/reopen')
      return Response.json({ ids: [14], superseded: [14] })
  })
  const bill = (await screen.findByText('Straßenreinigung')).closest('li')!
  await user.click(within(bill).getByRole('button', { name: 'Entnehmen' }))
  const payments = within(
    screen.getByRole('region', { name: 'Zugeordnete Zahlungen' }),
  )
  // Not a fading save notice: the explanation stays until the next action.
  expect(
    await payments.findByText(
      'Eine Zahlung bleibt geschlossen, weil es im selben Vorgang einen neueren Brief gibt oder ihr Brief im Altbestand liegt.',
      { exact: true },
    ),
  ).toBeVisible()
})

it('shows that the undo waits while the transfer reloads, and sends it afterwards', async () => {
  const reload = Promise.withResolvers<Response>()
  let reads = 0
  const { user, fetchMock, client } = renderPage(
    '/ueberweisungen/41',
    (path) => {
      if (path === '/api/transfers/41') {
        reads += 1
        return reads === 2 ? reload.promise : Response.json(transfer)
      }
      if (path === '/api/transfers/41/undo')
        return Response.json({ superseded: [] })
      if (path === '/api/senders/7') return Response.json(senderDetail)
    },
  )
  await user.click(
    await screen.findByRole('button', {
      name: 'Rückgängig (ganze Überweisung)',
    }),
  )
  const dialog = within(screen.getByRole('dialog'))
  await act(async () => {
    void client.invalidateQueries()
  })
  const confirm = dialog.getByRole('button', { name: 'Rückgängig' })
  await waitFor(() => expect(confirm).toHaveAttribute('aria-busy', 'true'))
  expect(confirm).toBeDisabled()
  expect(dialog.getByText('Überweisung wird geladen …')).toBeInTheDocument()
  await user.click(confirm)
  expect(
    fetchMock.mock.calls.filter(([path]) => path === '/api/transfers/41/undo'),
  ).toHaveLength(0)

  await act(async () => {
    reload.resolve(Response.json(transfer))
  })
  await user.click(await dialog.findByRole('button', { name: 'Rückgängig' }))
  expectPost(fetchMock, '/api/transfers/41/undo', {
    paymentIds: [11, 12, 13, 14, 15],
  })
})

it('offers only open bills of the same currency with a matching or empty bank account', async () => {
  const allowed = payment(16, 8990, 'Hundesteuer')
  const withoutIban = {
    ...payment(17, 1000, 'Zahlung ohne Bankverbindung'),
    iban: null,
  }
  let rejected = false
  const { user, fetchMock, client } = renderPage(
    '/ueberweisungen/41',
    (path) => {
      if (path === '/api/transfers/41')
        return Response.json(
          rejected ? { ...transfer, note: 'Neu geladen' } : transfer,
        )
      if (path === '/api/payments?absender=7')
        return paymentList([
          allowed,
          withoutIban,
          { ...payment(18, 1000, 'Falsche Währung'), currency: 'CHF' },
          {
            ...payment(19, 1000, 'Andere Bankverbindung'),
            iban: 'DE89370400440532013000',
          },
        ])
      const member = bills.find(({ id }) => path === `/api/payments/${id}`)
      if (member)
        return Response.json(
          paymentDetail({
            ...member,
            transfer: transferRef,
            status: 'bezahlt',
          }),
        )
      if (path === '/api/transfers/41/payments') {
        rejected = true
        return Response.json(
          {
            code: 'seen-changed',
            message: 'Die Zahlung wurde inzwischen geändert.',
          },
          { status: 409 },
        )
      }
    },
  )
  await user.click(
    await screen.findByRole('button', { name: 'Zahlung zuordnen' }),
  )
  const select = within(
    screen.getByRole('combobox', { name: 'Offene Zahlung' }),
  )
  expect(
    await select.findByRole('option', { name: /^Hundesteuer · 89,90\s€$/u }),
  ).toBeVisible()
  expect(
    select.getByRole('option', {
      name: /^Zahlung ohne Bankverbindung · 10,00\s€$/u,
    }),
  ).toBeVisible()
  expect(select.getAllByRole('option')).toHaveLength(3)
  await user.selectOptions(
    screen.getByRole('combobox', { name: 'Offene Zahlung' }),
    '16',
  )
  act(() => {
    const key = paymentListQuery(client, 'absender=7').queryKey
    client.setQueryData(
      key,
      (list) =>
        list && {
          ...list,
          items: list.items.map((item) =>
            item.id === 16 ? { ...item, stamp: 'stempel-geaendert' } : item,
          ),
        },
    )
  })
  await user.click(screen.getByRole('button', { name: 'Trotzdem zuordnen' }))
  expectPost(fetchMock, '/api/transfers/41/payments', {
    paymentId: 16,
    stamp: 'stempel-16',
    unassignedCents: 1660,
  })
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Die Zahlung wurde inzwischen geändert.',
  )
  expect(
    screen.queryByRole('combobox', { name: 'Offene Zahlung' }),
  ).not.toBeInTheDocument()
  expect(await screen.findByText('Notiz: Neu geladen')).toBeVisible()
})

it('shows a transfer once, with its bills and the unassigned part of the year total', async () => {
  renderPage('/absender/7', (path) =>
    path === '/api/senders/7'
      ? Response.json({
          ...senderDetail,
          history: {
            entries: [],
            transfers: [
              {
                ...transferRef,
                date: '2026-11-20',
                countedHere: true,
                payments: transfer.payments.map(
                  (
                    {
                      paymentId,
                      documentId,
                      paidCents,
                      currency,
                      occasion,
                      letterDate,
                    },
                    index,
                  ) => ({
                    paymentId,
                    // The second letter lies in the trash, the third was
                    // deleted for good (#81).
                    documentId: index === 1 || index === 2 ? null : documentId,
                    letterDeletedAt:
                      index === 1
                        ? '2026-11-21T12:00:00.000Z'
                        : index === 2
                          ? '2026-11-22T12:00:00.000Z'
                          : null,
                    letterInTrash: index === 1,
                    paidCents,
                    currency,
                    occasion,
                    letterDate,
                  }),
                ),
              },
            ],
            yearTotals: [
              {
                year: '2026',
                currency: 'EUR',
                amountCents: 83540,
                unassignedCents: 10650,
              },
            ],
          },
        })
      : undefined,
  )
  const history = within(
    await screen.findByRole('region', { name: 'Zahlungshistorie' }),
  )
  const row = within(history.getByRole('row', { name: /Überweisung/u }))
  expect(row.getByText('20.11.2026')).toBeVisible()
  expect(row.getByText('5 Rechnungen · 16,60 € nicht zugeordnet')).toBeVisible()
  expect(row.getAllByRole('listitem')).toHaveLength(5)
  expect(row.getByText('Straßenreinigung')).toBeVisible()
  expect(row.getAllByRole('link', { name: 'Brief' })).toHaveLength(3)
  expect(row.getByText('Brief im Papierkorb seit 21.11.2026')).toBeVisible()
  expect(row.getByText('Brief gelöscht am 22.11.2026')).toBeVisible()
  expect(
    row.getByRole('link', { name: 'Überweisung ansehen' }),
  ).toHaveAttribute('href', '/ueberweisungen/41')
  expect(
    history.getByText('2026: 835,40 € (davon 106,50 € nicht zugeordnet)'),
  ).toBeVisible()
})

it('records a transfer without a letter and reloads the sender history', async () => {
  let created = false
  const { user, fetchMock } = renderPage('/absender/7', (path) => {
    if (path === '/api/transfers') {
      created = true
      return Response.json({ id: 42 })
    }
    if (path === '/api/senders/7')
      return Response.json(
        created
          ? {
              ...senderDetail,
              history: {
                ...senderDetail.history,
                transfers: [
                  {
                    ...advance,
                    date: '2026-11-10',
                    countedHere: true,
                    payments: [],
                  },
                ],
              },
            }
          : senderDetail,
      )
  })
  await user.click(
    await screen.findByRole('button', {
      name: 'Überweisung ohne Brief eintragen',
    }),
  )
  const dialog = within(screen.getByRole('dialog'))
  await user.type(dialog.getByLabelText('Betrag'), '89,90')
  fireEvent.change(dialog.getByLabelText('Bezahlt am (freiwillig)'), {
    target: { value: '2026-11-10' },
  })
  await user.type(
    dialog.getByLabelText('Zweck (freiwillig)'),
    'Hundesteuer 2026',
  )
  await user.click(dialog.getByRole('button', { name: 'Eintragen' }))
  expectPost(fetchMock, '/api/transfers', {
    requestId: expect.stringMatching(/^[a-f0-9]{32}$/u),
    senderId: 7,
    amountCents: 8990,
    currency: 'EUR',
    paidAt: '2026-11-10',
    note: 'Hundesteuer 2026',
  })
  expect(await screen.findByText('Überweisung eingetragen.')).toBeVisible()
  expect(await screen.findByText('Notiz: Hundesteuer 2026')).toBeVisible()
})

it('assigns an open bill to the suggested transfer and reloads the payment', async () => {
  let assigned = false
  const bill = { ...payment(16, 8990, 'Hundesteuer'), documentId: null }
  const { user, fetchMock } = renderPage('/zu-erledigen/16', (path) => {
    if (path === '/api/payments/16')
      return Response.json(
        paymentDetail(
          assigned
            ? {
                ...bill,
                status: 'bezahlt',
                paidAt: '2026-11-10',
                transfer: {
                  ...advance,
                  assignedCents: 8990,
                  unassignedCents: 0,
                  paymentCount: 1,
                },
              }
            : { ...bill, possibleTransfers: [advance] },
        ),
      )
    if (path === '/api/transfers/42/payments') {
      assigned = true
      return Response.json({ id: 42 })
    }
  })
  expect(await screen.findByText('Vielleicht schon bezahlt')).toBeVisible()
  expect(screen.getByText('Notiz: Hundesteuer 2026')).toBeVisible()
  await user.click(
    screen.getByRole('button', { name: 'Dieser Überweisung zuordnen' }),
  )

  expect(
    await screen.findByRole('heading', { name: 'Teil einer Überweisung' }),
  ).toBeVisible()
  expectPost(fetchMock, '/api/transfers/42/payments', {
    paymentId: 16,
    stamp: 'stempel-16',
    unassignedCents: 8990,
  })
  expect(
    screen.getByText('89,90 € am 10.11.2026 für 1 Rechnung, alles zugeordnet'),
  ).toBeVisible()
  expect(
    await screen.findByText('Zahlung zugeordnet.', { exact: true }),
  ).toBeVisible()
})

function renderSender(detail: Partial<SenderDetail>) {
  return renderPage('/absender/7', (path) => {
    if (path === '/api/senders/7')
      return Response.json({ ...senderDetail, ...detail })
    if (path === '/api/transfers') return Response.json({ id: 42 })
  })
}

const paidEntry: SenderHistoryEntry = {
  paymentId: 21,
  documentId: null,
  status: 'bezahlt',
  amountCents: 3500,
  currency: 'EUR',
  paidAt: null,
  letterDate: null,
  date: '2026-10-01',
  occasion: 'Gebühr',
  caseId: 31,
  caseTitle: 'Gebührenbescheid',
  contracts: [],
}

it('sorts open payments first, then by effective date, transfer first and highest id first', async () => {
  renderSender({
    history: {
      entries: [
        { ...paidEntry, paymentId: 20, date: '2024-05-01' },
        paidEntry,
        { ...paidEntry, paymentId: 24, date: '2026-11-20' },
        { ...paidEntry, paymentId: 25, date: '2026-11-20' },
        { ...paidEntry, paymentId: 26, status: 'offen', date: '2024-01-01' },
      ],
      transfers: [
        {
          ...advance,
          id: 41,
          paidAt: '2026-11-20',
          date: '2026-11-20',
          countedHere: true,
          payments: [],
        },
        {
          ...advance,
          paidAt: '2026-11-20',
          date: '2026-11-20',
          countedHere: true,
          payments: [],
        },
      ],
      yearTotals: [],
    },
  })
  const table = await screen.findByRole('table', { name: 'Zahlungshistorie' })
  const links = within(table)
    .getAllByRole('link', { name: /^(Zahlung|Überweisung ansehen)$/u })
    .map((link) => link.getAttribute('href'))
  expect(links).toEqual([
    '/zu-erledigen/26',
    '/ueberweisungen/42',
    '/ueberweisungen/41',
    '/zu-erledigen/25',
    '/zu-erledigen/24',
    '/zu-erledigen/21',
    '/zu-erledigen/20',
  ])
})

it('shows when a transfer counts in a different sender’s total', async () => {
  renderSender({
    history: {
      entries: [],
      transfers: [
        {
          ...transferRef,
          date: '2026-11-20',
          countedHere: false,
          payments: transfer.payments.map(
            ({
              paymentId,
              documentId,
              letterDeletedAt,
              letterInTrash,
              paidCents,
              currency,
              occasion,
              letterDate,
            }) => ({
              paymentId,
              documentId,
              letterDeletedAt,
              letterInTrash,
              paidCents,
              currency,
              occasion,
              letterDate,
            }),
          ),
        },
      ],
      yearTotals: [],
    },
  })
  const row = await screen.findByRole('row', { name: /Überweisung/u })
  expect(
    within(row).getByText('Zählt in der Jahressumme eines anderen Absenders.'),
  ).toBeVisible()
})

it.each([
  [
    { unassignedCents: 1660, overassignedCents: 1000 },
    '2026: 740,00 € (davon 16,60 € nicht zugeordnet; 10,00 € mehr zugeordnet als überwiesen)',
  ],
  [
    { unassignedCents: 1660 },
    '2026: 740,00 € (davon 16,60 € nicht zugeordnet)',
  ],
  [
    { overassignedCents: 1000 },
    '2026: 740,00 € (10,00 € mehr zugeordnet als überwiesen)',
  ],
])(
  'shows the yearly total with differences %j',
  async (differences, expected) => {
    renderSender({
      history: {
        entries: [],
        transfers: [],
        yearTotals: [
          { year: '2026', currency: 'EUR', amountCents: 74000, ...differences },
        ],
      },
    })
    expect(await screen.findByText(expected)).toBeVisible()
  },
)

it('explains which year counts for a transfer without a date or a letter', async () => {
  renderSender({
    history: {
      entries: [],
      transfers: [
        {
          ...advance,
          paidAt: null,
          date: '2026-11-22',
          countedHere: true,
          payments: [],
        },
      ],
      yearTotals: [],
    },
  })
  const row = await screen.findByRole('row', { name: /Überweisung/u })
  expect(
    within(row).getByText(
      'Datum unbekannt: zählt im Jahr, in dem du sie eingetragen hast.',
    ),
  ).toBeVisible()
})

it.each([
  ['CHF', false],
  ['USD', true],
])(
  'records a transfer without a letter in %s',
  async (currency, changeCurrency) => {
    const { user, fetchMock } = renderSender({
      openPayments: [
        {
          id: 22,
          documentId: 122,
          amountCents: 4500,
          currency: 'CHF',
          dueDate: null,
          dunningLevel: 0,
        },
        {
          id: 23,
          documentId: 123,
          amountCents: 6000,
          currency: 'GBP',
          dueDate: null,
          dunningLevel: 0,
        },
      ],
      history: {
        entries: [
          { ...paidEntry, currency: 'CAD', date: '2026-11-20' },
          { ...paidEntry, paymentId: 22, currency: 'CHF', status: 'offen' },
        ],
        transfers: [
          {
            ...advance,
            currency: 'USD',
            date: '2026-11-10',
            countedHere: true,
            payments: [],
          },
        ],
        yearTotals: [],
      },
    })
    await user.click(
      await screen.findByRole('button', {
        name: 'Überweisung ohne Brief eintragen',
      }),
    )
    const dialog = within(screen.getByRole('dialog'))
    const select = dialog.getByRole('combobox', { name: 'Währung' })
    expect(select).toHaveValue('CHF')
    expect(
      within(select)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['EUR', 'CAD', 'CHF', 'GBP', 'USD'])
    if (changeCurrency) await user.selectOptions(select, 'USD')
    await user.type(dialog.getByLabelText('Betrag'), '45,00')
    await user.click(dialog.getByRole('button', { name: 'Eintragen' }))
    expectPost(fetchMock, '/api/transfers', {
      requestId: expect.stringMatching(/^[a-f0-9]{32}$/u),
      senderId: 7,
      amountCents: 4500,
      currency,
      paidAt: null,
      note: null,
    })
  },
)

it('explains and blocks a future transfer date', async () => {
  vi.setSystemTime(new Date(2026, 10, 22, 12))
  const { user, fetchMock } = renderSender({})
  await user.click(
    await screen.findByRole('button', {
      name: 'Überweisung ohne Brief eintragen',
    }),
  )
  const dialog = within(screen.getByRole('dialog'))
  await user.type(dialog.getByLabelText('Betrag'), '45,00')
  fireEvent.change(dialog.getByLabelText('Bezahlt am (freiwillig)'), {
    target: { value: '2026-11-23' },
  })
  expect(dialog.getByRole('alert')).toHaveTextContent(
    'Das Datum darf nicht in der Zukunft liegen.',
  )
  const submit = dialog.getByRole('button', { name: 'Eintragen' })
  expect(submit).toBeDisabled()
  await user.click(submit)
  expectNoPost(fetchMock, '/api/transfers')
})

const hundredEuroTransfer: TransferRef = {
  ...advance,
  amountCents: 10000,
  unassignedCents: 10000,
  note: 'Mahnung FUCHS-16',
}

const dunningBill: PaymentListItem = {
  ...payment(16, 12000, 'Mahnung zur Hundesteuer'),
  amountCents: 10000,
  dunningLevel: 1,
  possibleTransfers: [hundredEuroTransfer],
}

it('asks before assigning a dunning letter for more than the unassigned amount', async () => {
  const { user, fetchMock } = renderPage('/zu-erledigen/16', (path) => {
    if (path === '/api/payments/16')
      return Response.json(paymentDetail({ ...dunningBill, documentId: null }))
    if (path === '/api/transfers/42/payments') return Response.json({ id: 42 })
  })
  const assign = await screen.findByRole('button', {
    name: 'Dieser Überweisung zuordnen',
  })
  await user.click(assign)
  expect(
    screen.getByText(
      'Danach: 20,00 € mehr zugeordnet als überwiesen. Die Zahlung gilt dann als vollständig bezahlt.',
    ),
  ).toBeVisible()
  expectNoPost(fetchMock, '/api/transfers/42/payments')
  await user.click(screen.getByRole('button', { name: 'Abbrechen' }))
  expect(
    screen.queryByRole('button', { name: 'Trotzdem zuordnen' }),
  ).not.toBeInTheDocument()
  expectNoPost(fetchMock, '/api/transfers/42/payments')
  await user.click(
    screen.getByRole('button', { name: 'Dieser Überweisung zuordnen' }),
  )
  await user.click(screen.getByRole('button', { name: 'Trotzdem zuordnen' }))
  expectPost(fetchMock, '/api/transfers/42/payments', {
    paymentId: 16,
    stamp: 'stempel-16',
    unassignedCents: 10000,
  })
})

it('closes a stale assignment confirmation on conflict and reloads the payment', async () => {
  const message =
    'Die Zahlung wurde inzwischen geändert. Bitte prüfe die Zuordnung.'
  let currentStamp = 'stempel-alt'
  let reads = 0
  const { user, fetchMock, client } = renderPage(
    '/zu-erledigen/16',
    (path, init) => {
      if (path === '/api/payments/16') {
        reads += 1
        return Response.json(
          paymentDetail({
            ...dunningBill,
            documentId: null,
            stamp: currentStamp,
            possibleTransfers: [
              {
                ...hundredEuroTransfer,
                unassignedCents: reads === 1 ? 10000 : 9000,
                note:
                  reads === 3
                    ? 'Zuordnung erneut geprüft'
                    : hundredEuroTransfer.note,
              },
            ],
          }),
        )
      }
      if (path === '/api/transfers/42/payments' && init?.method === 'POST') {
        const { stamp } = JSON.parse(String(init.body)) as { stamp: string }
        return stamp === currentStamp
          ? Response.json({ id: 42 })
          : Response.json({ code: 'seen-changed', message }, { status: 409 })
      }
    },
  )

  await user.click(
    await screen.findByRole('button', { name: 'Dieser Überweisung zuordnen' }),
  )
  expect(reads).toBe(1)
  currentStamp = 'stempel-neu'
  await act(() =>
    client.invalidateQueries({ queryKey: ['payments', 'detail', 16] }),
  )
  expect(reads).toBe(2)
  await user.click(screen.getByRole('button', { name: 'Trotzdem zuordnen' }))

  expectPost(fetchMock, '/api/transfers/42/payments', {
    paymentId: 16,
    stamp: 'stempel-alt',
    unassignedCents: 10000,
  })
  expect(await screen.findByText(message)).toBeVisible()
  // A changed payment is a conflict notice on the page, not a save error.
  expect(
    screen.getByRole('button', { name: 'Hinweis schließen' }),
  ).toBeVisible()
  expect(
    screen.queryByRole('button', { name: 'Meldung schließen' }),
  ).not.toBeInTheDocument()
  expect(
    screen.queryByRole('button', { name: 'Trotzdem zuordnen' }),
  ).not.toBeInTheDocument()
  expect(
    await screen.findByText('Notiz: Zuordnung erneut geprüft'),
  ).toBeVisible()
  expect(reads).toBe(3)
})

it('shows the refreshed deadline while the assignment confirmation is open', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-11-10T12:00:00Z'))
  let reads = 0
  renderPage('/zu-erledigen/16', (path) => {
    if (path === '/api/payments/16') {
      reads += 1
      return Response.json(
        paymentDetail({
          ...dunningBill,
          dueDate: reads === 1 ? '2026-11-15' : '2026-11-30',
        }),
      )
    }
    if (path === '/api/payments/defer-choices')
      return Response.json({
        today: '2026-11-10',
        tomorrow: '2026-11-11',
        inAWeek: '2026-11-17',
        inAMonth: '2026-12-10',
        latest: '2029-11-10',
        daysBeforeDeadline: 3,
      })
  })
  await act(() => vi.advanceTimersByTimeAsync(100))
  const details = within(
    screen.getByRole('region', { name: 'Zahlungsdetails' }),
  )
  expect(details.getByText('15.11.2026')).toBeVisible()
  fireEvent.click(
    screen.getByRole('button', { name: 'Dieser Überweisung zuordnen' }),
  )
  expect(
    screen.getByRole('button', { name: 'Trotzdem zuordnen' }),
  ).toBeVisible()

  // Coming back to the window loads the payment anew, as on main.
  await act(async () => {
    focusManager.setFocused(false)
    focusManager.setFocused(true)
    await vi.advanceTimersByTimeAsync(100)
  })
  expect(reads).toBe(2)
  expect(
    screen.getByRole('button', { name: 'Trotzdem zuordnen' }),
  ).toBeVisible()
  expect(details.getByText('30.11.2026')).toBeVisible()
  expect(details.queryByText('15.11.2026')).not.toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: 'Zurückstellen …' }))
  await act(() => vi.advanceTimersByTimeAsync(100))
  const defer = within(
    screen.getByRole('dialog', { name: '1 Zahlung zurückstellen' }),
  )
  fireEvent.click(
    defer.getByRole('radio', { name: 'Einen Monat (bis 10.12.2026)' }),
  )
  expect(
    defer.getByText(
      'Die Frist endet am 30.11.2026. PostFuchs zeigt die Zahlung deshalb 3 Tage vor Fristende wieder an, also vor dem gewählten Tag, außer du hakst „Frist ist geklärt“ an.',
    ),
  ).toBeVisible()
  expect(
    defer.getByRole('checkbox', {
      name: 'Frist ist geklärt (zum Beispiel eine vereinbarte Stundung)',
    }),
  ).not.toBeChecked()
})

it('uses the refreshed settle stamp on retry while the assignment confirmation is open', async () => {
  const message =
    'Die Zahlung wurde inzwischen geändert. Bitte prüfe die Angaben.'
  const submitted: unknown[] = []
  let currentStamp = 'stempel-alt'
  let reads = 0
  const { user, client } = renderPage('/zu-erledigen/16', (path, init) => {
    if (path === '/api/payments/16') {
      reads += 1
      return Response.json(
        paymentDetail({ ...dunningBill, stamp: currentStamp }),
      )
    }
    if (path === '/api/payments/settle' && init?.method === 'POST') {
      const { expected } = JSON.parse(String(init.body)) as {
        expected: { stamp: string }[]
      }
      submitted.push(expected)
      return expected[0]?.stamp === currentStamp
        ? Response.json({ ids: [16], settledAt: '2026-11-10 12:00:00.000' })
        : Response.json({ code: 'seen-changed', message }, { status: 409 })
    }
  })
  await user.click(
    await screen.findByRole('button', { name: 'Dieser Überweisung zuordnen' }),
  )
  expect(reads).toBe(1)
  currentStamp = 'stempel-neu'

  async function markAsPaid() {
    await user.click(
      screen.getByRole('button', { name: 'Als bezahlt markieren …' }),
    )
    const dialog = within(
      screen.getByRole('dialog', { name: '1 Zahlung als bezahlt markieren?' }),
    )
    await user.click(
      dialog.getByRole('button', { name: '1 Zahlung als bezahlt markieren' }),
    )
  }

  await markAsPaid()
  expect(await screen.findByText(message)).toBeVisible()
  await waitFor(() =>
    expect(client.getQueryData(['payments', 'detail', 16])).toMatchObject({
      stamp: 'stempel-neu',
    }),
  )
  expect(reads).toBe(2)
  expect(
    screen.getByRole('button', { name: 'Trotzdem zuordnen' }),
  ).toBeVisible()

  await markAsPaid()
  expect(submitted).toEqual([
    [{ id: 16, stamp: 'stempel-alt' }],
    [{ id: 16, stamp: 'stempel-neu' }],
  ])
  expect(await screen.findByText('Als bezahlt markiert.')).toBeVisible()
})

it('shows the amount left over when selecting a smaller bill and waits for confirmation', async () => {
  const { user, fetchMock } = renderPage('/ueberweisungen/42', (path) => {
    if (path === '/api/transfers/42')
      return Response.json({
        ...transfer,
        ...hundredEuroTransfer,
        iban: null,
        payments: [],
      })
    if (path === '/api/payments?absender=7')
      return paymentList([payment(16, 9500, 'Hundesteuer')])
    if (path === '/api/transfers/42/payments') return Response.json({ id: 42 })
  })
  await user.click(
    await screen.findByRole('button', { name: 'Zahlung zuordnen' }),
  )
  await screen.findByRole('option', { name: /Hundesteuer/u })
  await user.selectOptions(
    screen.getByRole('combobox', { name: 'Offene Zahlung' }),
    '16',
  )
  expect(
    screen.getByText(
      'Danach: 5,00 € nicht zugeordnet. Die Zahlung gilt dann als vollständig bezahlt.',
    ),
  ).toBeVisible()
  expectNoPost(fetchMock, '/api/transfers/42/payments')
  await user.click(screen.getByRole('button', { name: 'Trotzdem zuordnen' }))
  expectPost(fetchMock, '/api/transfers/42/payments', {
    paymentId: 16,
    stamp: 'stempel-16',
    unassignedCents: 10000,
  })
})

it('offers only payments of the same claim owner and assigns an exact amount immediately', async () => {
  const { user, fetchMock } = renderPage('/ueberweisungen/42', (path) => {
    if (path === '/api/transfers/42')
      return Response.json({
        ...transfer,
        id: 42,
        amountCents: 78340,
        unassignedCents: 10000,
        claimOwnerId: 8,
      })
    if (path === '/api/payments?absender=7')
      return paymentList([
        { ...payment(16, 10000, 'Hundesteuer'), claimOwnerId: 8 },
        { ...payment(17, 10000, 'Kanalgebühr'), claimOwnerId: 9 },
      ])
    if (path === '/api/transfers/42/payments') return Response.json({ id: 42 })
  })
  await user.click(
    await screen.findByRole('button', { name: 'Zahlung zuordnen' }),
  )
  const select = screen.getByRole('combobox', { name: 'Offene Zahlung' })
  await within(select).findByRole('option', { name: /Hundesteuer/u })
  expect(within(select).getAllByRole('option')).toHaveLength(2)
  expect(
    within(select).queryByRole('option', { name: /Kanalgebühr/u }),
  ).not.toBeInTheDocument()
  await user.selectOptions(select, '16')
  expect(
    screen.queryByRole('button', { name: 'Trotzdem zuordnen' }),
  ).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Zuordnen' }))
  expectPost(fetchMock, '/api/transfers/42/payments', {
    paymentId: 16,
    stamp: 'stempel-16',
    unassignedCents: 10000,
  })
})

it.each([
  {
    status: 409,
    body: {
      code: 'seen-changed',
      message:
        'Die Zahlung wurde inzwischen geändert. Bitte prüfe die Zuordnung.',
    },
    conflict: true,
  },
  {
    status: 500,
    body: { message: 'Die Zuordnung ist fehlgeschlagen.' },
    conflict: false,
  },
])(
  'shows a failed assignment with status $status as conflict: $conflict',
  async ({ status, body, conflict }) => {
    const { user } = renderPage('/ueberweisungen/42', (path) => {
      if (path === '/api/transfers/42')
        return Response.json({
          ...transfer,
          id: 42,
          amountCents: 78340,
          unassignedCents: 10000,
          claimOwnerId: 8,
        })
      if (path === '/api/payments?absender=7')
        return paymentList([
          { ...payment(16, 10000, 'Hundesteuer'), claimOwnerId: 8 },
        ])
      if (path === '/api/transfers/42/payments')
        return Response.json(body, { status })
    })
    await user.click(
      await screen.findByRole('button', { name: 'Zahlung zuordnen' }),
    )
    const select = screen.getByRole('combobox', { name: 'Offene Zahlung' })
    await within(select).findByRole('option', { name: /Hundesteuer/u })
    await user.selectOptions(select, '16')
    await user.click(screen.getByRole('button', { name: 'Zuordnen' }))
    expect(await screen.findByText(body.message)).toBeVisible()
    // A changed payment is a conflict notice on the page; other errors stay
    // in the save notice until closed.
    expect(screen.queryByRole('button', { name: 'Hinweis schließen' })).toEqual(
      conflict ? expect.anything() : null,
    )
    expect(screen.queryByRole('button', { name: 'Meldung schließen' })).toEqual(
      conflict ? null : expect.anything(),
    )
  },
)

it('confirms a new bank account on the payment page with a save notice', async () => {
  const bill = {
    ...payment(16, 8990, 'Hundesteuer'),
    iban: 'DE02120300000000202051',
  }
  let trusted = false
  const { user, fetchMock } = renderPage('/zu-erledigen/16', (path) => {
    if (path === '/api/payments/16')
      return Response.json(
        paymentDetail({
          ...bill,
          ibanWarning: trusted
            ? null
            : { senderId: 7, trustedIbans: [], enteredByHand: false },
        }),
      )
    if (path === '/api/senders/7/ibans') {
      trusted = true
      return Response.json({ ok: true })
    }
  })
  await user.click(
    await screen.findByRole('button', { name: 'Bankverbindung bestätigen …' }),
  )
  await user.click(
    screen.getByRole('button', { name: 'Ja, geprüft – Bankverbindung stimmt' }),
  )
  expectPost(fetchMock, '/api/senders/7/ibans', {
    iban: 'DE02120300000000202051',
  })
  expect(
    await screen.findByText('Bankverbindung bestätigt.', { exact: true }),
  ).toBeVisible()
})

it('names the possible transfer with a link in the to-do list', async () => {
  renderPage('/zu-erledigen', (path) =>
    path.startsWith('/api/payments')
      ? paymentList([
          { ...payment(16, 8990, 'Hundesteuer'), possibleTransfers: [advance] },
        ])
      : undefined,
  )
  const hint = await screen.findByText(
    /Überweisung vom 10\.11\.2026 über 89,90 €, davon nicht zugeordnet 89,90 €/u,
  )
  expect(hint).toBeVisible()
  expect(
    within(hint).getByRole('link', { name: 'Überweisung' }),
  ).toHaveAttribute('href', '/ueberweisungen/42')
})

it('retries a standalone write whose reply was lost with the same request ID', async () => {
  const bodies: Array<Record<string, unknown>> = []
  const { user } = renderPage('/absender/7', (path, init) => {
    if (path === '/api/senders/7') return Response.json(senderDetail)
    if (path !== '/api/transfers') return
    bodies.push(JSON.parse(String(init?.body)))
    if (bodies.length === 1) throw new TypeError('Lost response')
    return Response.json({ id: 42 })
  })
  await user.click(
    await screen.findByRole('button', {
      name: 'Überweisung ohne Brief eintragen',
    }),
  )
  const dialog = within(screen.getByRole('dialog'))
  await user.type(dialog.getByLabelText('Betrag'), '89,90')
  await user.click(dialog.getByRole('button', { name: 'Eintragen' }))
  expect(await dialog.findByRole('alert')).toBeVisible()
  await user.click(dialog.getByRole('button', { name: 'Eintragen' }))
  expect(await screen.findByText('Überweisung eingetragen.')).toBeVisible()
  expect(bodies).toHaveLength(2)
  expect(bodies[0]).toMatchObject({
    amountCents: 8990,
    requestId: expect.stringMatching(/^[a-f0-9]{32}$/u),
  })
  expect(bodies[1]).toEqual(bodies[0])
})

async function openTransferDraft(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    await screen.findByRole('button', {
      name: 'Überweisung ohne Brief eintragen',
    }),
  )
  const dialog = within(screen.getByRole('dialog'))
  await user.type(dialog.getByLabelText('Betrag'), '89,90')
  return dialog
}

it.each([
  { failure: 'a network error', status: null },
  { failure: 'HTTP 500', status: 500 },
])(
  'reloads the sender when closing the transfer dialog after $failure',
  async ({ status }) => {
    let senderGets = 0
    let created = false
    const { user } = renderPage('/absender/7', (path, init) => {
      if (path === '/api/transfers' && init?.method === 'POST') {
        created = true
        if (status === null) throw new TypeError('Lost response')
        return Response.json({ message: 'Serverfehler.' }, { status })
      }
      if (path === '/api/senders/7' && init?.method === 'GET') {
        senderGets += 1
        return Response.json({
          ...senderDetail,
          history: {
            ...senderDetail.history,
            transfers: created
              ? [
                  {
                    ...advance,
                    date: '2026-11-10',
                    countedHere: true,
                    payments: [],
                  },
                ]
              : [],
          },
        })
      }
    })

    const dialog = await openTransferDraft(user)
    await user.click(dialog.getByRole('button', { name: 'Eintragen' }))
    expect(await dialog.findByRole('alert')).toBeVisible()
    expect(senderGets).toBe(1)
    expect(screen.queryByText('Notiz: Hundesteuer 2026')).toBeNull()

    await user.click(dialog.getByRole('button', { name: 'Abbrechen' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(senderGets).toBe(2)
    const history = within(
      screen.getByRole('region', { name: 'Zahlungshistorie' }),
    )
    expect(await history.findByText('Notiz: Hundesteuer 2026')).toBeVisible()
  },
)

it('does not reload the sender when closing the transfer dialog without submitting', async () => {
  let senderGets = 0
  const { user } = renderPage('/absender/7', (path, init) => {
    if (path === '/api/senders/7' && init?.method === 'GET') {
      senderGets += 1
      return Response.json(senderDetail)
    }
  })
  await user.click(
    await screen.findByRole('button', {
      name: 'Überweisung ohne Brief eintragen',
    }),
  )
  const dialog = within(screen.getByRole('dialog'))
  expect(senderGets).toBe(1)

  await user.click(dialog.getByRole('button', { name: 'Abbrechen' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(senderGets).toBe(1)
})

function mockTransferRequestIds() {
  vi.spyOn(crypto, 'getRandomValues')
    .mockReturnValueOnce(new Uint8Array(16).fill(0x11))
    .mockReturnValueOnce(new Uint8Array(16).fill(0x22))
}

it('reuses the transfer request ID after HTTP 429', async () => {
  mockTransferRequestIds()
  const bodies: unknown[] = []
  const { user } = renderPage('/absender/7', (path, init) => {
    if (path === '/api/senders/7') return Response.json(senderDetail)
    if (path === '/api/transfers' && init?.method === 'POST') {
      bodies.push(JSON.parse(String(init.body)))
      return bodies.length === 1
        ? Response.json({ message: 'Zu viele Anfragen.' }, { status: 429 })
        : Response.json({ id: 42 })
    }
  })

  const dialog = await openTransferDraft(user)
  const submit = dialog.getByRole('button', { name: 'Eintragen' })
  await user.click(submit)
  expect(await dialog.findByRole('alert')).toHaveTextContent(
    'Zu viele Anfragen.',
  )
  await user.click(submit)

  expect(await screen.findByText('Überweisung eingetragen.')).toBeVisible()
  expect(bodies).toMatchObject([
    { requestId: '11111111111111111111111111111111' },
    { requestId: '11111111111111111111111111111111' },
  ])
})

it('reuses the transfer request ID when the note and amount change after a network error', async () => {
  mockTransferRequestIds()
  const bodies: unknown[] = []
  const { user } = renderPage('/absender/7', (path, init) => {
    if (path === '/api/senders/7') return Response.json(senderDetail)
    if (path === '/api/transfers') {
      bodies.push(JSON.parse(String(init?.body)))
      throw new TypeError('Lost response')
    }
  })
  const dialog = await openTransferDraft(user)
  const submit = dialog.getByRole('button', { name: 'Eintragen' })
  await user.click(submit)
  expect(await dialog.findByRole('alert')).toBeVisible()
  await user.type(dialog.getByLabelText('Zweck (freiwillig)'), 'Hundesteuer')
  const amount = dialog.getByLabelText('Betrag')
  await user.clear(amount)
  await user.type(amount, '99,00')
  await user.click(submit)
  expect(bodies).toMatchObject([
    {
      requestId: '11111111111111111111111111111111',
      amountCents: 8990,
      note: null,
    },
    {
      requestId: '11111111111111111111111111111111',
      amountCents: 9900,
      note: 'Hundesteuer',
    },
  ])
})

it.each([502, 504])(
  'reuses the transfer request ID after a gateway error %i',
  async (status) => {
    mockTransferRequestIds()
    const bodies: unknown[] = []
    const { user } = renderPage('/absender/7', (path, init) => {
      if (path === '/api/senders/7') return Response.json(senderDetail)
      if (path === '/api/transfers') {
        bodies.push(JSON.parse(String(init?.body)))
        return Response.json({ message: 'Gateway' }, { status })
      }
    })
    const dialog = await openTransferDraft(user)
    const submit = dialog.getByRole('button', { name: 'Eintragen' })
    await user.click(submit)
    expect(await dialog.findByRole('alert')).toBeVisible()
    await user.click(submit)
    await waitFor(() => expect(bodies).toHaveLength(2))
    expect(bodies).toMatchObject([
      { requestId: '11111111111111111111111111111111' },
      { requestId: '11111111111111111111111111111111' },
    ])
  },
)

it.each(['Abbrechen', 'Schließen', 'Escape', 'outside'])(
  'uses a fresh transfer request ID after a network error and closing with %s',
  async (closeWith) => {
    mockTransferRequestIds()
    const bodies: unknown[] = []
    const { user } = renderPage('/absender/7', (path, init) => {
      if (path === '/api/senders/7') return Response.json(senderDetail)
      if (path === '/api/transfers') {
        bodies.push(JSON.parse(String(init?.body)))
        if (bodies.length === 1) throw new TypeError('Lost response')
        return Response.json({ id: 42 })
      }
    })
    const first = await openTransferDraft(user)
    await user.click(first.getByRole('button', { name: 'Eintragen' }))
    expect(await first.findByRole('alert')).toBeVisible()

    if (closeWith === 'Escape') {
      await user.keyboard('{Escape}')
    } else if (closeWith === 'outside') {
      // An outside click is pointerdown followed by click. The dialog closes
      // on the click, one microtask later for synthetic events.
      await act(async () => {
        fireEvent.pointerDown(document.body, {
          button: 0,
          pointerType: 'mouse',
        })
        fireEvent.click(document.body)
      })
    } else {
      await user.click(first.getByRole('button', { name: closeWith }))
    }
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    const second = await openTransferDraft(user)
    await user.click(second.getByRole('button', { name: 'Eintragen' }))
    expect(await screen.findByText('Überweisung eingetragen.')).toBeVisible()
    expect(bodies).toMatchObject([
      { amountCents: 8990, requestId: '11111111111111111111111111111111' },
      { amountCents: 8990, requestId: '22222222222222222222222222222222' },
    ])
  },
)

it('uses a fresh transfer request ID after a reload with the same details', async () => {
  mockTransferRequestIds()
  const respond = (path: string) => {
    if (path === '/api/senders/7') return Response.json(senderDetail)
    if (path === '/api/transfers') throw new TypeError('Lost response')
  }
  const first = renderPage('/absender/7', respond)
  const firstDraft = await openTransferDraft(first.user)
  await first.user.click(firstDraft.getByRole('button', { name: 'Eintragen' }))
  expect(await firstDraft.findByRole('alert')).toBeVisible()
  expectPost(first.fetchMock, '/api/transfers', {
    requestId: '11111111111111111111111111111111',
    senderId: 7,
    amountCents: 8990,
    currency: 'EUR',
    paidAt: null,
    note: null,
  })
  first.unmount()

  const second = renderPage('/absender/7', respond)
  const secondDraft = await openTransferDraft(second.user)
  await second.user.click(
    secondDraft.getByRole('button', { name: 'Eintragen' }),
  )
  expectPost(second.fetchMock, '/api/transfers', {
    requestId: '22222222222222222222222222222222',
    senderId: 7,
    amountCents: 8990,
    currency: 'EUR',
    paidAt: null,
    note: null,
  })
})

it.each([
  { status: 200, message: 'Überweisung eingetragen.' },
  { status: 409, message: 'Die Überweisung wurde inzwischen eingetragen.' },
])(
  'uses a fresh transfer request ID after status $status',
  async ({ status, message }) => {
    mockTransferRequestIds()
    const bodies: unknown[] = []
    const { user } = renderPage('/absender/7', (path, init) => {
      if (path === '/api/senders/7') return Response.json(senderDetail)
      if (path === '/api/transfers') {
        bodies.push(JSON.parse(String(init?.body)))
        return status === 409
          ? Response.json({ code: 'seen-changed', message }, { status })
          : Response.json({ id: 42 })
      }
    })
    const first = await openTransferDraft(user)
    await user.click(first.getByRole('button', { name: 'Eintragen' }))
    if (status === 409) {
      expect(await first.findByRole('alert')).toHaveTextContent(message)
      expect(first.getByRole('button', { name: 'Eintragen' })).toBeDisabled()
      await user.click(first.getByRole('button', { name: 'Abbrechen' }))
    } else {
      expect(await screen.findByText(message)).toBeVisible()
    }

    const second = await openTransferDraft(user)
    await user.click(second.getByRole('button', { name: 'Eintragen' }))
    if (status === 409) {
      expect(await second.findByRole('alert')).toHaveTextContent(message)
    } else {
      await waitFor(() =>
        expect(screen.getAllByText('Überweisung eingetragen.')).toHaveLength(2),
      )
      for (const notice of screen.getAllByText('Überweisung eingetragen.'))
        expect(notice).toBeVisible()
    }
    expect(bodies).toMatchObject([
      { requestId: '11111111111111111111111111111111' },
      { requestId: '22222222222222222222222222222222' },
    ])
  },
)

it('submits a transfer assignment once and shows the success in the save notice', async () => {
  const response = Promise.withResolvers<Response>()
  const { user, fetchMock } = renderPage('/ueberweisungen/41', (path) => {
    if (path === '/api/transfers/41') return Response.json(transfer)
    if (path === '/api/payments?absender=7')
      return paymentList([payment(16, 1660, 'Hundesteuer')])
    if (path === '/api/transfers/41/payments') return response.promise
  })
  await user.click(
    await screen.findByRole('button', { name: 'Zahlung zuordnen' }),
  )
  await screen.findByRole('option', { name: /Hundesteuer/u })
  await user.selectOptions(
    screen.getByRole('combobox', { name: 'Offene Zahlung' }),
    '16',
  )
  const submit = screen.getByRole('button', { name: 'Zuordnen' })
  act(() => {
    fireEvent.click(submit)
    fireEvent.click(submit)
  })

  await waitFor(() => expect(submit).toHaveAttribute('aria-busy', 'true'))
  expect(submit).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Abbrechen' })).toBeDisabled()
  expect(screen.getByText('Wird zugeordnet …')).toHaveAttribute(
    'aria-live',
    'polite',
  )
  expect(document.querySelectorAll('button[aria-busy="true"]')).toHaveLength(1)
  await user.click(submit)
  expectPost(fetchMock, '/api/transfers/41/payments', {
    paymentId: 16,
    stamp: 'stempel-16',
    unassignedCents: 1660,
  })

  response.resolve(Response.json({ id: 41 }))
  const notice = await screen.findByText('Zahlung zugeordnet.', { exact: true })
  expect(notice).toBeVisible()
  expect(notice.closest('[aria-live="polite"]')).not.toBeNull()
  expect(screen.getByRole('main')).not.toContainElement(notice)
})

it('says nothing was saved when offline, lets the settle dialog close and sends nothing later', async () => {
  const bill = payment(16, 8990, 'Hundesteuer')
  const { user, fetchMock } = renderPage('/zu-erledigen/16', (path) => {
    if (path === '/api/payments/16') return Response.json(paymentDetail(bill))
    if (path === '/api/payments/settle')
      return Response.json({ ids: [16], settledAt: '2026-11-21 12:01:00.000' })
  })
  await user.click(
    await screen.findByRole('button', { name: 'Als bezahlt markieren …' }),
  )
  const dialog = screen.getByRole('dialog')
  const settles = () =>
    fetchMock.mock.calls.filter(([path]) => path === '/api/payments/settle')
  try {
    act(() => onlineManager.setOnline(false))
    await user.click(
      within(dialog).getByRole('button', {
        name: '1 Zahlung als bezahlt markieren',
      }),
    )
    expect(
      await within(dialog).findByText(
        'Keine Verbindung. Es wurde nichts gespeichert. Versuch es noch einmal, wenn du wieder online bist.',
      ),
    ).toBeVisible()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    act(() => onlineManager.setOnline(true))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(settles()).toHaveLength(0)
    expect(screen.queryByText('Als bezahlt markiert.')).toBeNull()
  } finally {
    act(() => onlineManager.setOnline(true))
  }
})

it('only settles a payment once and keeps the settle dialog open during the request', async () => {
  const response = Promise.withResolvers<Response>()
  const bill = payment(16, 8990, 'Hundesteuer')
  const { user, fetchMock } = renderPage('/zu-erledigen/16', (path) => {
    if (path === '/api/payments/16') return Response.json(paymentDetail(bill))
    if (path === '/api/payments/settle') return response.promise
  })
  await user.click(
    await screen.findByRole('button', { name: 'Als bezahlt markieren …' }),
  )
  const dialog = screen.getByRole('dialog')
  const submit = within(dialog).getByRole<HTMLButtonElement>('button', {
    name: '1 Zahlung als bezahlt markieren',
  })
  const close = within(dialog).getByRole('button', { name: 'Schließen' })
  act(() => {
    fireEvent.submit(submit.form!)
    fireEvent.submit(submit.form!)
  })

  await waitFor(() => expect(submit).toHaveAttribute('aria-busy', 'true'))
  expect(submit).toBeDisabled()
  expect(close).toBeDisabled()
  expect(within(dialog).getByText('Wird markiert …')).toHaveAttribute(
    'aria-live',
    'polite',
  )
  expect(document.querySelectorAll('button[aria-busy="true"]')).toHaveLength(1)
  await user.click(submit)
  await user.click(close)
  await user.keyboard('{Escape}')
  expect(dialog).toBeVisible()
  expectPost(fetchMock, '/api/payments/settle', {
    ids: [16],
    status: 'bezahlt',
    paidAt: null,
    note: '',
    expected: [{ id: 16, stamp: 'stempel-16' }],
  })

  response.resolve(
    Response.json({ ids: [16], settledAt: '2026-11-21 12:01:00.000' }),
  )
  await waitFor(() => expect(dialog).not.toBeInTheDocument())
  const notice = await screen.findByText('Als bezahlt markiert.', {
    exact: true,
  })
  expect(notice).toBeVisible()
  expect(notice.closest('[aria-live="polite"]')).not.toBeNull()
  expect(screen.getByRole('main')).not.toContainElement(notice)
})
