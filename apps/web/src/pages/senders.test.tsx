import '@testing-library/jest-dom/vitest'
import type { SenderDetail, SenderList } from '@postfuchs/shared'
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
import {
  createMemoryRouter,
  Outlet,
  RouterProvider,
  useLocation,
} from 'react-router'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { SaveNoticeProvider } from '@/components/save-notice'
import { setLanguage } from '@/lib/i18n'
import { SenderPage } from './sender'
import { SendersPage } from './senders'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const directory: SenderList = {
  items: [
    {
      id: 7,
      name: 'Fiktive Stadtwerke',
      kind: 'firma',
      aliases: ['SWM Versorgung'],
      documentCount: 4,
      openPaymentCount: 1,
      lastLetterDate: '2026-11-15',
      suggestionCount: 1,
    },
    {
      id: 8,
      name: 'Beispielbank Nord',
      kind: 'bank',
      aliases: [],
      documentCount: 2,
      openPaymentCount: 0,
      lastLetterDate: '2026-10-01',
      suggestionCount: 1,
    },
  ],
  suggestionCount: 1,
}

const sender: SenderDetail = {
  id: 7,
  name: 'Fiktive Stadtwerke',
  kind: 'firma',
  address: null,
  phone: null,
  email: null,
  website: null,
  notes: null,
  userFields: [],
  aliases: ['SWM Versorgung GmbH'],
  spellings: [
    { name: 'Fiktive Stadtwerke', main: true, documentCount: 3 },
    { name: 'SWM Versorgung GmbH', main: false, documentCount: 1 },
  ],
  ibans: [
    {
      iban: 'DE02120300000000202051',
      firstSeen: '2026-11-15',
      lastSeen: '2026-11-15',
      letterCount: 1,
      oldest: false,
      confirmed: false,
      trusted: false,
    },
  ],
  references: [],
  documents: [],
  cases: [],
  contracts: [],
  openPayments: [],
  history: {
    transfers: [],
    entries: [
      {
        paymentId: 91,
        documentId: 81,
        status: 'offen',
        amountCents: 3001,
        currency: 'EUR',
        paidAt: null,
        letterDate: '2026-11-15',
        date: '2026-11-15',
        occasion: 'November-Abschlag',
        caseId: 71,
        caseTitle: 'Strom im November',
        contracts: [{ id: 61, title: 'Stromvertrag Beispiel' }],
      },
      {
        paymentId: 92,
        documentId: 82,
        status: 'bezahlt',
        amountCents: 8999,
        currency: 'EUR',
        paidAt: '2026-10-12',
        letterDate: '2026-10-01',
        date: '2026-10-12',
        occasion: 'Oktober-Abschlag',
        caseId: 72,
        caseTitle: 'Strom im Oktober',
        contracts: [],
      },
      {
        paymentId: 93,
        documentId: 83,
        status: 'bezahlt',
        amountCents: 12000,
        currency: 'EUR',
        paidAt: '2026-07-20',
        letterDate: '2026-07-01',
        date: '2026-07-20',
        occasion: 'Nachzahlung',
        caseId: 73,
        caseTitle: 'Sommerrechnung',
        contracts: [],
      },
      {
        paymentId: 94,
        documentId: 84,
        status: 'bezahlt',
        amountCents: 4550,
        currency: 'EUR',
        paidAt: null,
        letterDate: '2025-11-15',
        date: '2025-11-15',
        occasion: 'Grundgebühr',
        caseId: 74,
        caseTitle: 'Gebühren 2025',
        contracts: [],
      },
    ],
    yearTotals: [
      { year: '2026', currency: 'EUR', amountCents: 20999 },
      { year: '2025', currency: 'EUR', amountCents: 4550 },
    ],
  },
  onBehalfLetters: [],
  suggestions: [
    { other: { id: 8, name: 'Beispielbank Nord' }, reasons: ['iban'] },
  ],
}

function Address() {
  const { pathname, search } = useLocation()
  return (
    <output aria-label="Seitenadresse">
      {pathname}
      {search}
    </output>
  )
}

function renderDirectory(path: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const router = createMemoryRouter(
    [
      {
        element: (
          <>
            <Address />
            <Outlet />
          </>
        ),
        children: [
          { path: '/absender', element: <SendersPage /> },
          { path: '/absender/:id', element: <SenderPage /> },
        ],
      },
    ],
    { initialEntries: [path] },
  )
  render(
    <QueryClientProvider client={client}>
      <SaveNoticeProvider>
        <RouterProvider router={router} />
      </SaveNoticeProvider>
    </QueryClientProvider>,
  )
  return client
}

function mockServer(
  handler: (
    path: string,
    init?: RequestInit,
  ) => Response | Promise<Response> | undefined,
) {
  const requests = vi.fn<typeof fetch>(
    async (input, init) =>
      (await handler(String(input), init)) ??
      Response.json({ message: 'Nicht gefunden.' }, { status: 404 }),
  )
  vi.stubGlobal('fetch', requests)
  return requests
}

it.each([
  {
    path: '/absender?q=Unbekannt',
    request: '/api/senders?q=Unbekannt',
    message: 'Keine passenden Absender gefunden.',
    illustrated: true,
  },
  {
    path: '/absender',
    request: '/api/senders',
    message:
      'Noch keine Absender. Sie entstehen, sobald Briefe ausgewertet sind.',
    illustrated: false,
  },
])(
  'shows "$message" in an empty sender list',
  async ({ path, request, message, illustrated }) => {
    mockServer((url) =>
      url === request
        ? Response.json({ items: [], suggestionCount: 0 })
        : undefined,
    )
    renderDirectory(path)

    expect(await screen.findByText(message)).toBeVisible()
    const image = screen
      .getByRole('main')
      .querySelector('img[src*="no-results"]')
    if (illustrated) expect(image).toHaveAttribute('alt', '')
    else expect(image).toBeNull()
  },
)

it('shows both senders, aliases and duplicates and puts the filters in the address and request', async () => {
  const user = userEvent.setup()
  const requests = mockServer((path) => {
    if (path === '/api/senders') return Response.json(directory)
    if (
      path === '/api/senders?art=bank' ||
      path === '/api/senders?q=Nord&art=bank'
    )
      return Response.json({ items: [directory.items[1]], suggestionCount: 1 })
  })

  renderDirectory('/absender')
  expect(await screen.findByText('auch: SWM Versorgung')).toBeVisible()
  expect(
    screen.getByText('PostFuchs hat 1 mögliche Doppel gefunden.'),
  ).toBeVisible()
  expect(
    screen.getByText('Du entscheidest, ob es derselbe Absender ist.'),
  ).toBeVisible()
  expect(
    screen.getByRole('link', { name: /Fiktive Stadtwerke/u }),
  ).toHaveAttribute('href', '/absender/7')
  expect(
    screen.getByRole('link', { name: /Beispielbank Nord/u }),
  ).toHaveAttribute('href', '/absender/8')

  await user.selectOptions(
    screen.getByRole('combobox', { name: 'Art' }),
    'Bank',
  )
  await waitFor(() =>
    expect(requests).toHaveBeenCalledWith(
      '/api/senders?art=bank',
      expect.objectContaining({ method: 'GET' }),
    ),
  )
  expect(screen.getByLabelText('Seitenadresse')).toHaveTextContent(
    '/absender?art=bank',
  )

  await user.type(
    screen.getByRole('searchbox', { name: 'Absender suchen' }),
    'Nord',
  )
  await waitFor(() =>
    expect(requests).toHaveBeenCalledWith(
      '/api/senders?q=Nord&art=bank',
      expect.objectContaining({ method: 'GET' }),
    ),
  )
  expect(screen.getByLabelText('Seitenadresse')).toHaveTextContent(
    '/absender?art=bank&q=Nord',
  )
  expect(
    await screen.findByRole('link', { name: /Beispielbank Nord/u }),
  ).toBeVisible()
  expect(screen.queryByRole('link', { name: /Fiktive Stadtwerke/u })).toBeNull()
})

it('displays payment history and the paid totals from the server', async () => {
  mockServer((path) =>
    path === '/api/senders/7' ? Response.json(sender) : undefined,
  )
  renderDirectory('/absender/7')

  const history = within(
    await screen.findByRole('region', { name: 'Zahlungshistorie' }),
  )
  for (const amount of ['30,01 €', '89,99 €', '120,00 €', '45,50 €']) {
    expect(history.getByText(amount)).toBeVisible()
  }
  expect(history.getByText('2026: 209,99 €')).toBeVisible()
  expect(history.getByText('2025: 45,50 €')).toBeVisible()
  expect(history.getByText('12.10.2026')).toBeVisible()
  expect(history.getByText('offen')).toBeVisible()
  expect(history.getByText('vor PostFuchs bezahlt')).toBeVisible()
  const installment = within(
    history.getByRole('row', { name: /November-Abschlag/u }),
  )
  expect(installment.getByRole('link', { name: 'Brief' })).toHaveAttribute(
    'href',
    '/ablage/81',
  )
  expect(installment.getByRole('link', { name: 'Zahlung' })).toHaveAttribute(
    'href',
    '/zu-erledigen/91',
  )
  expect(
    installment.getByRole('link', { name: 'Strom im November' }),
  ).toHaveAttribute('href', '/ablage?vorgang=71')
  expect(
    installment.getByRole('link', { name: 'Stromvertrag Beispiel' }),
  ).toHaveAttribute('href', '/vertraege/61')
})

it('asks before confirming a new bank account and sends exactly one POST', async () => {
  const user = userEvent.setup()
  let current = sender
  const requests = mockServer((path, init) => {
    if (path === '/api/senders/7') return Response.json(current)
    if (path === '/api/senders/7/ibans' && init?.method === 'POST') {
      current = {
        ...sender,
        ibans: [{ ...sender.ibans[0]!, trusted: true, confirmed: true }],
      }
      return Response.json(current)
    }
  })
  renderDirectory('/absender/7')

  expect(await screen.findByText('Neu – noch nicht bestätigt')).toBeVisible()
  expect(screen.getByText('DE02 1203 0000 0000 2020 51')).toBeVisible()
  await user.click(
    screen.getByRole('button', { name: 'Bankverbindung bestätigen …' }),
  )
  const dialog = within(
    screen.getByRole('dialog', { name: 'Bankverbindung bestätigen' }),
  )
  expect(
    dialog.getByText(
      'Hast du die neue Bankverbindung geprüft, zum Beispiel über eine Telefonnummer, die du schon kennst (nicht die aus dem Brief)? Danach warnt PostFuchs bei diesem Absender nicht mehr vor dieser IBAN.',
    ),
  ).toBeVisible()
  expect(
    requests.mock.calls.filter(([, init]) => init?.method === 'POST'),
  ).toHaveLength(0)

  await user.click(dialog.getByRole('button', { name: 'Bestätigen' }))
  expect(await screen.findByText('von dir bestätigt')).toBeVisible()
  expect(
    requests.mock.calls.filter(([, init]) => init?.method === 'POST'),
  ).toEqual([
    [
      '/api/senders/7/ibans',
      expect.objectContaining({
        method: 'POST',
        body: '{"iban":"DE02120300000000202051"}',
      }),
    ],
  ])
})

it('asks before merging the selected sender and sends its id as the source', async () => {
  const user = userEvent.setup()
  let current = sender
  const requests = mockServer((path, init) => {
    if (path === '/api/senders') return Response.json(directory)
    if (path === '/api/senders?q=Nord')
      return Response.json({ items: [directory.items[1]], suggestionCount: 1 })
    if (path === '/api/senders/7') return Response.json(current)
    if (path === '/api/senders/7/merge' && init?.method === 'POST') {
      current = { ...sender, suggestions: [] }
      return Response.json(current)
    }
  })
  renderDirectory('/absender/7')

  await user.click(
    await screen.findByRole('button', {
      name: 'Mit anderem Absender zusammenführen …',
    }),
  )
  const dialog = within(
    screen.getByRole('dialog', { name: 'Absender zusammenführen' }),
  )
  await dialog.findByRole('option', { name: 'Beispielbank Nord' })
  expect(
    dialog.queryByRole('option', { name: 'Fiktive Stadtwerke' }),
  ).toBeNull()
  await user.type(
    dialog.getByRole('searchbox', { name: 'Absender suchen' }),
    'Nord',
  )
  await dialog.findByRole('option', { name: 'Beispielbank Nord' })
  await user.selectOptions(
    dialog.getByRole('combobox', { name: 'Absender' }),
    'Beispielbank Nord',
  )
  await user.click(dialog.getByRole('button', { name: 'Weiter' }))
  expect(
    dialog.getByText(
      'Beispielbank Nord wird mit Fiktive Stadtwerke zusammengeführt. Alle Briefe, Vorgänge, Verträge und Bankverbindungen kommen hierher; Beispielbank Nord verschwindet als eigener Eintrag. Weiter?',
    ),
  ).toBeVisible()
  expect(
    requests.mock.calls.filter(([, init]) => init?.method === 'POST'),
  ).toHaveLength(0)

  await user.click(dialog.getByRole('button', { name: 'Zusammenführen' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(requests).toHaveBeenCalledWith(
    '/api/senders/7/merge',
    expect.objectContaining({ method: 'POST', body: '{"sourceId":8}' }),
  )
})

it('prefills the merge dialog with the sender named by the server after a name conflict', async () => {
  const user = userEvent.setup()
  const requests = mockServer((path, init) => {
    if (path === '/api/senders/7' && init?.method === 'PATCH')
      return Response.json(
        {
          message:
            'Diesen Namen hat schon ein anderer Absender. Führe die beiden zusammen, wenn es derselbe ist.',
          senderId: 8,
        },
        { status: 409 },
      )
    if (path === '/api/senders/7') return Response.json(sender)
    if (path === '/api/senders/8')
      return Response.json({ ...sender, id: 8, name: 'Beispielbank Nord' })
  })
  renderDirectory('/absender/7')
  await user.click(await screen.findByRole('button', { name: 'Bearbeiten' }))
  await user.clear(screen.getByRole('textbox', { name: 'Name' }))
  await user.type(
    screen.getByRole('textbox', { name: 'Name' }),
    'Beispielbank Nord',
  )
  await user.click(screen.getByRole('button', { name: 'Speichern' }))

  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Diesen Namen hat schon ein anderer Absender. Führe die beiden zusammen, wenn es derselbe ist.',
  )
  expect(requests).toHaveBeenCalledWith(
    '/api/senders/7',
    expect.objectContaining({
      method: 'PATCH',
      body: '{"name":"Beispielbank Nord"}',
    }),
  )
  await user.click(
    screen.getByRole('button', { name: 'Mit diesem Absender zusammenführen' }),
  )
  const dialog = within(
    screen.getByRole('dialog', { name: 'Absender zusammenführen' }),
  )
  expect(
    await dialog.findByText(
      /^Beispielbank Nord wird mit Fiktive Stadtwerke zusammengeführt\./u,
    ),
  ).toBeVisible()
  expect(requests).toHaveBeenCalledWith(
    '/api/senders/8',
    expect.objectContaining({ method: 'GET' }),
  )
})

it('asks before splitting off a spelling and opens the new sender', async () => {
  const user = userEvent.setup()
  const requests = mockServer((path, init) => {
    if (path === '/api/senders/7') return Response.json(sender)
    if (path === '/api/senders/7/split' && init?.method === 'POST')
      return Response.json({ id: 12 }, { status: 201 })
    if (path === '/api/senders/12')
      return Response.json({ ...sender, id: 12, name: 'SWM Versorgung GmbH' })
  })
  renderDirectory('/absender/7')

  await user.click(await screen.findByRole('button', { name: 'Abtrennen …' }))
  const dialog = within(
    screen.getByRole('dialog', { name: 'Schreibweise abtrennen' }),
  )
  expect(
    dialog.getByText(
      'Die Briefe unter „SWM Versorgung GmbH“ bekommen einen eigenen Absender. Briefe, deren Absender du von Hand gesetzt hast, bleiben hier.',
    ),
  ).toBeVisible()
  await user.click(dialog.getByRole('button', { name: 'Abtrennen' }))

  expect(
    await screen.findByRole('heading', { name: 'SWM Versorgung GmbH' }),
  ).toBeVisible()
  expect(screen.getByLabelText('Seitenadresse')).toHaveTextContent(
    '/absender/12',
  )
  expect(requests).toHaveBeenCalledWith(
    '/api/senders/7/split',
    expect.objectContaining({
      method: 'POST',
      body: '{"spelling":"SWM Versorgung GmbH"}',
    }),
  )
})

function writeRequests(requests: ReturnType<typeof mockServer>) {
  return requests.mock.calls
    .filter(([, init]) => init?.method !== 'GET')
    .map(([path, init]) => [path, init?.method, init?.body])
}

it('saves only the chosen kind and keeps the select focused while a second choice is blocked', async () => {
  const user = userEvent.setup()
  let current = sender
  const reply = Promise.withResolvers<Response>()
  const requests = mockServer((path, init) => {
    if (path !== '/api/senders/7') return
    if (init?.method === 'PATCH') return reply.promise
    return Response.json(current)
  })
  renderDirectory('/absender/7')

  const kind = await screen.findByRole('combobox', { name: 'Art' })
  kind.focus()
  await user.selectOptions(kind, 'bank')
  expect(kind).toHaveValue('bank')
  expect(kind).toHaveFocus()
  expect(kind).toBeEnabled()
  expect(kind).toHaveAttribute('aria-disabled', 'true')
  expect(kind).toHaveAttribute('aria-busy', 'true')
  expect(screen.getByText('Wird gespeichert …')).toBeVisible()

  await act(async () => {
    fireEvent.change(kind, { target: { value: 'behoerde' } })
  })
  expect(kind).toHaveValue('bank')
  expect(kind).toHaveFocus()
  expect(writeRequests(requests)).toEqual([
    ['/api/senders/7', 'PATCH', '{"kind":"bank"}'],
  ])

  current = { ...sender, kind: 'bank', userFields: ['kind'] }
  reply.resolve(Response.json(current))
  expect(await screen.findByText('Art gespeichert.')).toBeVisible()
  expect(kind).toHaveFocus()
  expect(kind).toHaveValue('bank')
  expect(kind).not.toHaveAttribute('aria-disabled')
  expect(within(kind.closest('section')!).getByText('von Hand')).toBeVisible()
})

it('saves unknown as a null kind', async () => {
  const user = userEvent.setup()
  let current = sender
  const requests = mockServer((path, init) => {
    if (path !== '/api/senders/7') return
    if (init?.method === 'PATCH') {
      current = { ...sender, kind: null }
    }
    return Response.json(current)
  })
  renderDirectory('/absender/7')

  const kind = await screen.findByRole('combobox', { name: 'Art' })
  await user.selectOptions(kind, 'Unbekannt')
  expect(await screen.findByText('Art gespeichert.')).toBeVisible()
  expect(kind).toHaveValue('')
  expect(writeRequests(requests)).toEqual([
    ['/api/senders/7', 'PATCH', '{"kind":null}'],
  ])
})

it('restores the saved kind after a rejection and keeps the failure visible', async () => {
  const user = userEvent.setup()
  mockServer((path, init) => {
    if (path !== '/api/senders/7') return
    if (init?.method === 'PATCH')
      return Response.json(
        { message: 'Die Art konnte nicht gespeichert werden.' },
        { status: 400 },
      )
    return Response.json(sender)
  })
  renderDirectory('/absender/7')

  const kind = await screen.findByRole('combobox', { name: 'Art' })
  await user.selectOptions(kind, 'versicherung')
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Nicht gespeichert: Die Art konnte nicht gespeichert werden. Angezeigt bleibt „Firma“.',
  )
  expect(kind).toHaveValue('firma')
  expect(kind).not.toHaveAttribute('aria-disabled')
  expect(kind).toHaveFocus()
  await user.click(screen.getByRole('button', { name: 'Bearbeiten' }))
  expect(screen.getByText('✕ Nicht gespeichert')).toBeVisible()
  expect(screen.getByRole('alert')).toBeVisible()
})

it('submits only changed text fields and ignores repeat clicks and submits', async () => {
  const user = userEvent.setup()
  let current: SenderDetail = {
    ...sender,
    phone: '0123',
    notes: 'Alte Notiz',
  }
  const reply = Promise.withResolvers<Response>()
  const requests = mockServer((path, init) => {
    if (path !== '/api/senders/7') return
    if (init?.method === 'PATCH') return reply.promise
    return Response.json(current)
  })
  renderDirectory('/absender/7')

  await user.click(await screen.findByRole('button', { name: 'Bearbeiten' }))
  const form = screen.getByRole('form', { name: 'Stammdaten' })
  expect(within(form).queryByRole('combobox', { name: 'Art' })).toBeNull()
  expect(screen.getByRole('combobox', { name: 'Art' })).toHaveValue('firma')
  fireEvent.change(within(form).getByRole('textbox', { name: 'Name' }), {
    target: { value: '  Stadtwerke Fuchstal  ' },
  })
  fireEvent.change(within(form).getByRole('textbox', { name: 'Telefon' }), {
    target: { value: '0123  ' },
  })
  await user.clear(within(form).getByRole('textbox', { name: 'Notiz' }))

  const save = within(form).getByRole('button', { name: 'Speichern' })
  await act(async () => {
    fireEvent.click(save)
    fireEvent.click(save)
    fireEvent.submit(form)
  })
  expect(save).toBeDisabled()
  expect(save).toHaveAttribute('aria-busy', 'true')
  expect(within(form).getByText('Wird gespeichert …')).toBeInTheDocument()
  await user.click(save)
  await act(async () => {
    fireEvent.submit(form)
  })
  expect(writeRequests(requests)).toEqual([
    ['/api/senders/7', 'PATCH', '{"name":"Stadtwerke Fuchstal","notes":null}'],
  ])

  current = { ...current, name: 'Stadtwerke Fuchstal', notes: null }
  reply.resolve(Response.json(current))
  expect(await screen.findByText('Absender gespeichert.')).toBeVisible()
  expect(
    screen.getByRole('heading', { name: 'Stadtwerke Fuchstal' }),
  ).toBeVisible()
  expect(screen.queryByRole('form', { name: 'Stammdaten' })).toBeNull()
})

it('removes a reference only once and keeps the other remove button idle', async () => {
  const reply = Promise.withResolvers<Response>()
  let current: SenderDetail = {
    ...sender,
    references: [
      { id: 21, kind: 'customer', value: 'KD-1', origin: 'user' },
      { id: 22, kind: 'contract', value: 'VT-2', origin: 'user' },
    ],
  }
  const requests = mockServer((path, init) => {
    if (path === '/api/senders/7') return Response.json(current)
    if (path === '/api/senders/7/references/21' && init?.method === 'DELETE')
      return reply.promise
  })
  renderDirectory('/absender/7')

  const numbers = within(
    await screen.findByRole('region', {
      name: 'Kunden-, Vertrags- und Aktenzeichen',
    }),
  )
  const [remove, other] = numbers.getAllByRole('button', { name: 'Entfernen' })
  await act(async () => {
    fireEvent.click(remove!)
    fireEvent.click(remove!)
  })
  expect(remove).toBeDisabled()
  expect(remove).toHaveAttribute('aria-busy', 'true')
  expect(other).toBeDisabled()
  expect(other).not.toHaveAttribute('aria-busy')
  expect(writeRequests(requests)).toEqual([
    ['/api/senders/7/references/21', 'DELETE', undefined],
  ])

  current = { ...current, references: [current.references[1]!] }
  reply.resolve(Response.json(current))
  expect(await screen.findByText('Nummer entfernt.')).toBeVisible()
  expect(numbers.queryByText('Kundennummer: KD-1')).toBeNull()
  expect(numbers.getByRole('button', { name: 'Entfernen' })).toBeEnabled()
})

it('records a transfer only once when its confirmation is clicked twice', async () => {
  const user = userEvent.setup()
  vi.spyOn(crypto, 'getRandomValues').mockReturnValue(
    new Uint8Array(16).fill(17),
  )
  const reply = Promise.withResolvers<Response>()
  const requests = mockServer((path, init) => {
    if (path === '/api/senders/7') return Response.json(sender)
    if (path === '/api/transfers' && init?.method === 'POST')
      return reply.promise
  })
  renderDirectory('/absender/7')

  await user.click(
    await screen.findByRole('button', {
      name: 'Überweisung ohne Brief eintragen',
    }),
  )
  const dialog = within(screen.getByRole('dialog'))
  await user.type(dialog.getByLabelText('Betrag'), '89,90')
  const submit = dialog.getByRole('button', { name: 'Eintragen' })
  await act(async () => {
    fireEvent.click(submit)
    fireEvent.click(submit)
  })
  expect(submit).toBeDisabled()
  expect(submit).toHaveAttribute('aria-busy', 'true')
  expect(dialog.getByRole('button', { name: 'Abbrechen' })).toBeDisabled()
  expect(dialog.getByRole('button', { name: 'Schließen' })).toBeDisabled()
  expect(writeRequests(requests)).toEqual([
    [
      '/api/transfers',
      'POST',
      '{"requestId":"11111111111111111111111111111111","senderId":7,"amountCents":8990,"currency":"EUR","paidAt":null,"note":null}',
    ],
  ])

  reply.resolve(Response.json({ id: 42 }))
  expect(await screen.findByText('Überweisung eingetragen.')).toBeVisible()
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('guards the back link while the name has changed and releases it after restoring the trimmed name', async () => {
  const user = userEvent.setup()
  mockServer((path) => {
    if (path === '/api/senders/7') return Response.json(sender)
    if (path === '/api/senders') return Response.json(directory)
  })
  renderDirectory('/absender/7')

  await user.click(await screen.findByRole('button', { name: 'Bearbeiten' }))
  const name = screen.getByRole('textbox', { name: 'Name' })
  const back = screen.getByRole('link', { name: 'Zurück zu den Absendern' })
  fireEvent.change(name, { target: { value: 'Stadtwerke Fuchstal' } })
  expect(screen.getByText('Nicht gespeichert', { exact: true })).toBeVisible()
  await user.click(back)
  const dialog = within(
    await screen.findByRole('dialog', { name: 'Ungespeicherte Eingaben' }),
  )
  await user.click(dialog.getByRole('button', { name: 'Hierbleiben' }))

  fireEvent.change(name, { target: { value: '  Fiktive Stadtwerke  ' } })
  expect(screen.queryByText('Nicht gespeichert', { exact: true })).toBeNull()
  await user.click(back)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(await screen.findByRole('heading', { name: 'Absender' })).toBeVisible()
})

it('asks before canceling changed text and discards it only after confirmation', async () => {
  const user = userEvent.setup()
  const requests = mockServer((path) => {
    if (path === '/api/senders/7') return Response.json(sender)
  })
  renderDirectory('/absender/7')

  await user.click(await screen.findByRole('button', { name: 'Bearbeiten' }))
  const name = screen.getByRole('textbox', { name: 'Name' })
  const cancel = screen.getByRole('button', { name: 'Abbrechen' })
  fireEvent.change(name, { target: { value: 'Stadtwerke Fuchstal' } })

  await user.click(cancel)
  let dialog = within(
    await screen.findByRole('dialog', { name: 'Ungespeicherte Eingaben' }),
  )
  await user.click(dialog.getByRole('button', { name: 'Hierbleiben' }))
  expect(name).toHaveValue('Stadtwerke Fuchstal')

  await user.click(cancel)
  dialog = within(
    await screen.findByRole('dialog', { name: 'Ungespeicherte Eingaben' }),
  )
  await user.click(dialog.getByRole('button', { name: 'Verwerfen und weiter' }))
  expect(screen.queryByRole('textbox', { name: 'Name' })).toBeNull()
  expect(
    screen.getByRole('heading', { name: 'Fiktive Stadtwerke' }),
  ).toBeVisible()
  expect(writeRequests(requests)).toEqual([])
})

it('blocks a kind change while the details are being saved in another box', async () => {
  const user = userEvent.setup()
  const reply = Promise.withResolvers<Response>()
  const requests = mockServer((path, init) => {
    if (path !== '/api/senders/7') return
    if (init?.method === 'PATCH') return reply.promise
    return Response.json(sender)
  })
  renderDirectory('/absender/7')

  await user.click(await screen.findByRole('button', { name: 'Bearbeiten' }))
  const form = screen.getByRole('form', { name: 'Stammdaten' })
  fireEvent.change(within(form).getByRole('textbox', { name: 'Telefon' }), {
    target: { value: '0456' },
  })
  await user.click(within(form).getByRole('button', { name: 'Speichern' }))
  const kind = screen.getByRole('combobox', { name: 'Art' })
  expect(kind).toHaveAttribute('aria-disabled', 'true')
  await act(async () => {
    fireEvent.change(kind, { target: { value: 'bank' } })
  })

  expect(kind).toHaveValue('firma')
  expect(writeRequests(requests)).toEqual([
    ['/api/senders/7', 'PATCH', '{"phone":"0456"}'],
  ])
  reply.resolve(Response.json({ ...sender, phone: '0456' }))
  expect(await screen.findByText('Absender gespeichert.')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Bearbeiten' })).toHaveFocus()
})

it('closes an open editor after merging, so it cannot save an old state', async () => {
  const user = userEvent.setup()
  let current: SenderDetail = { ...sender, notes: 'Lieferung' }
  const requests = mockServer((path, init) => {
    if (path === '/api/senders') return Response.json(directory)
    if (path === '/api/senders/7') return Response.json(current)
    if (path === '/api/senders/7/merge' && init?.method === 'POST') {
      // The server adds the other sender's notes.
      current = { ...current, notes: 'Lieferung\nNur vormittags' }
      return Response.json(current)
    }
  })
  renderDirectory('/absender/7')

  await user.click(await screen.findByRole('button', { name: 'Bearbeiten' }))
  expect(screen.getByRole('form', { name: 'Stammdaten' })).toBeVisible()
  await user.click(
    screen.getByRole('button', {
      name: 'Mit anderem Absender zusammenführen …',
    }),
  )
  const dialog = within(
    screen.getByRole('dialog', { name: 'Absender zusammenführen' }),
  )
  await dialog.findByRole('option', { name: 'Beispielbank Nord' })
  await user.selectOptions(
    dialog.getByRole('combobox', { name: 'Absender' }),
    'Beispielbank Nord',
  )
  await user.click(dialog.getByRole('button', { name: 'Weiter' }))
  await user.click(dialog.getByRole('button', { name: 'Zusammenführen' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

  expect(screen.queryByRole('form', { name: 'Stammdaten' })).toBeNull()
  expect(screen.getByText(/Nur vormittags/u)).toBeVisible()
  expect(writeRequests(requests)).toEqual([
    ['/api/senders/7/merge', 'POST', '{"sourceId":8}'],
  ])
})

it('counts a running sender write as a mutation for the update guard', async () => {
  const reply = Promise.withResolvers<Response>()
  mockServer((path, init) => {
    if (path !== '/api/senders/7') return
    if (init?.method === 'PATCH') return reply.promise
    return Response.json(sender)
  })
  const client = renderDirectory('/absender/7')

  const kind = await screen.findByRole('combobox', { name: 'Art' })
  await act(async () => {
    fireEvent.change(kind, { target: { value: 'bank' } })
  })
  await waitFor(() => expect(client.isMutating()).toBeGreaterThan(0))
  await act(async () => {
    reply.resolve(Response.json({ ...sender, kind: 'bank' }))
  })
  await waitFor(() => expect(client.isMutating()).toBe(0))
})

it('refuses to save sender details offline and never resends them', async () => {
  const requests = mockServer((path) => {
    if (path === '/api/senders/7') return Response.json(sender)
  })
  const user = userEvent.setup()
  renderDirectory('/absender/7')
  await user.click(await screen.findByRole('button', { name: 'Bearbeiten' }))
  const name = screen.getByRole('textbox', { name: 'Name' })
  await user.type(name, ' Nord')
  const save = screen.getByRole('button', { name: 'Speichern' })

  onTestFinished(() => onlineManager.setOnline(true))
  act(() => onlineManager.setOnline(false))
  await user.click(save)

  expect(
    await screen.findByText(
      'Keine Verbindung. Es wurde nichts gespeichert. Versuch es noch einmal, wenn du wieder online bist.',
    ),
  ).toBeVisible()
  expect(save).toBeEnabled()
  expect(save).not.toHaveAttribute('aria-busy')
  expect(name).toHaveValue('Fiktive Stadtwerke Nord')
  expect(writeRequests(requests)).toEqual([])
  await act(async () => onlineManager.setOnline(true))
  expect(writeRequests(requests)).toEqual([])
})

describe('English sender list', () => {
  afterEach(async () => {
    cleanup()
    await setLanguage('de')
    localStorage.clear()
  })

  it('shows translated filters, sender types and singular and plural counts', async () => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-GB'])
    await setLanguage('en')
    mockServer((path) => {
      if (path === '/api/senders')
        return Response.json({
          ...directory,
          items: [
            { ...directory.items[0], documentCount: 1 },
            {
              ...directory.items[1],
              openPaymentCount: 3,
              lastLetterDate: null,
            },
          ],
        })
    })
    renderDirectory('/absender')

    expect(screen.getByRole('heading', { name: 'Senders' })).toBeVisible()
    expect(
      screen.getByRole('searchbox', { name: 'Search senders' }),
    ).toBeVisible()
    const type = within(screen.getByRole('combobox', { name: 'Type' }))
    expect(type.getByRole('option', { name: 'All types' })).toBeInTheDocument()
    expect(type.getByRole('option', { name: 'Company' })).toHaveValue('firma')
    expect(
      await screen.findByText('PostFuchs found 1 possible duplicate.'),
    ).toBeVisible()
    const company = within(
      screen.getByRole('link', { name: /Fiktive Stadtwerke/u }),
    )
    expect(company.getByText('Company')).toBeVisible()
    expect(company.getByText('1 letter')).toBeVisible()
    expect(company.getByText('1 open payment')).toBeVisible()
    expect(company.getByText(/^Latest letter: \S/u)).toBeVisible()
    const bank = within(
      screen.getByRole('link', { name: /Beispielbank Nord/u }),
    )
    expect(bank.getByText('2 letters')).toBeVisible()
    expect(bank.getByText('3 open payments')).toBeVisible()
    expect(bank.getByText('Latest letter: –')).toBeVisible()
  })
})

describe('English sender detail', () => {
  afterEach(async () => {
    cleanup()
    await setLanguage('de')
    localStorage.clear()
  })

  it('shows translated sections, sender types, bank details and editor controls', async () => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-GB'])
    await setLanguage('en')
    mockServer((path) => {
      if (path === '/api/senders/7')
        return Response.json({
          ...sender,
          ibans: [
            sender.ibans[0],
            {
              ...sender.ibans[0],
              iban: 'DE75512108001245126199',
              letterCount: 1000,
            },
          ],
        })
    })
    const user = userEvent.setup()
    renderDirectory('/absender/7')

    expect(
      await screen.findByRole('heading', { name: 'Fiktive Stadtwerke' }),
    ).toBeVisible()
    expect(screen.getByRole('link', { name: 'Back to senders' })).toBeVisible()
    expect(
      screen.getByRole('heading', { name: 'Name spellings' }),
    ).toBeVisible()
    expect(screen.getByRole('heading', { name: 'Open payments' })).toBeVisible()
    expect(screen.getByRole('heading', { name: 'Letters' })).toBeVisible()
    expect(
      screen.getByRole('heading', { name: 'Payment history' }),
    ).toBeVisible()
    expect(
      screen.getByRole('button', {
        name: 'Record a transfer without a letter',
      }),
    ).toBeVisible()

    const type = screen.getByRole('combobox', { name: 'Type' })
    expect(type).toHaveValue('firma')
    expect(within(type).getByRole('option', { name: 'Company' })).toHaveValue(
      'firma',
    )
    expect(
      within(type).getByRole('option', { name: 'Public authority' }),
    ).toHaveValue('behoerde')
    expect(within(type).getByRole('option', { name: 'Unknown' })).toHaveValue(
      '',
    )

    const bankDetails = within(
      screen.getByRole('region', { name: 'Bank details' }),
    )
    expect(bankDetails.getByText('1 letter')).toBeVisible()
    expect(bankDetails.getByText('1000 letters')).toBeVisible()

    const details = within(
      screen.getByRole('region', { name: 'Sender details' }),
    )
    await user.click(details.getByRole('button', { name: 'Edit' }))
    const form = within(screen.getByRole('form', { name: 'Sender details' }))
    expect(form.getByRole('textbox', { name: 'Address' })).toBeVisible()
    expect(form.getByRole('textbox', { name: 'Note' })).toBeVisible()
    expect(form.getByRole('button', { name: 'Save' })).toBeVisible()
    expect(form.getByRole('button', { name: 'Cancel' })).toBeVisible()
  })

  it('names the letter types in the sender’s letter list in English', async () => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-GB'])
    await setLanguage('en')
    mockServer((path) => {
      if (path === '/api/senders/7')
        return Response.json({
          ...sender,
          documents: [
            {
              id: 81,
              letterDate: '2026-11-23',
              receivedAt: '2026-11-24 08:00:00',
              docType: 'mahnung',
              summary: null,
              caseId: null,
              letterState: null,
            },
            {
              id: 82,
              letterDate: '2026-11-03',
              receivedAt: '2026-11-04 08:00:00',
              docType: null,
              summary: null,
              caseId: null,
              letterState: null,
            },
          ],
        })
    })
    renderDirectory('/absender/7')

    expect(
      await screen.findByRole('link', { name: '23/11/2026 · Reminder' }),
    ).toHaveAttribute('href', '/ablage/81')
    expect(
      screen.getByRole('link', { name: '03/11/2026 · Letter' }),
    ).toHaveAttribute('href', '/ablage/82')
  })

  it('translates the merge suggestion and confirmation and keeps the server error wording', async () => {
    await setLanguage('en')
    mockServer((path, init) => {
      if (path === '/api/senders/7') return Response.json(sender)
      if (path === '/api/senders/7/merge' && init?.method === 'POST')
        return Response.json(
          { message: 'Der Absender kann gerade nicht zusammengeführt werden.' },
          { status: 409 },
        )
    })
    const user = userEvent.setup()
    renderDirectory('/absender/7')

    const suggestions = within(
      await screen.findByRole('region', { name: 'Suggestions' }),
    )
    const other = suggestions.getByRole('link', { name: 'Beispielbank Nord' })
    expect(other).toHaveAttribute('href', '/absender/8')
    expect(other.parentElement?.textContent).toBe(
      'Possibly the same sender as Beispielbank Nord',
    )
    await user.click(suggestions.getByRole('button', { name: 'Merge …' }))
    const dialog = within(screen.getByRole('dialog', { name: 'Merge senders' }))
    expect(
      dialog.getByText(
        'Beispielbank Nord will merge into Fiktive Stadtwerke. All letters, cases, contracts and bank details will move here. Beispielbank Nord will no longer appear as a separate entry. Continue?',
      ),
    ).toBeVisible()
    expect(dialog.getByRole('button', { name: 'Cancel' })).toBeVisible()
    await user.click(dialog.getByRole('button', { name: 'Merge' }))
    expect(
      await dialog.findByText(
        'Der Absender kann gerade nicht zusammengeführt werden.',
      ),
    ).toBeVisible()
  })
})

async function switchToEnglish() {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-GB'])
  onTestFinished(() => setLanguage('de'))
  await act(() => setLanguage('en'))
}

it('waits for a check of a typed transfer amount after the language changes and records nothing', async () => {
  const user = userEvent.setup()
  const requests = mockServer((path) => {
    if (path === '/api/senders/7') return Response.json(sender)
  })
  renderDirectory('/absender/7')
  await user.click(
    await screen.findByRole('button', {
      name: 'Überweisung ohne Brief eintragen',
    }),
  )
  const dialog = within(screen.getByRole('dialog'))
  const amount = dialog.getByLabelText('Betrag')
  // "40" is the same amount in both notations; it still waits for a check.
  await user.type(amount, '40')

  await switchToEnglish()

  expect(
    dialog.getByText('The language has changed. Please check the amount.'),
  ).toBeVisible()
  expect(dialog.getByRole('button', { name: 'Record' })).toBeDisabled()
  await user.type(amount, '{Enter}')
  // The form's own check, not only the disabled button.
  await act(async () => {
    fireEvent.submit(amount.closest('form')!)
  })
  expect(writeRequests(requests)).toEqual([])
})
