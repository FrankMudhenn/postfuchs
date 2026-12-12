import '@testing-library/jest-dom/vitest'
import type { ContractDetail } from '@postfuchs/shared'
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query'
import {
  act,
  fireEvent,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { SaveNoticeProvider } from '@/components/save-notice'
import { setLanguage } from '@/lib/i18n'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { ContractPage } from './contract'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const contract: ContractDetail = {
  id: 12,
  category: 'versicherung',
  title: 'Pegelhaus',
  provider: { id: 20, name: 'Wombat Pegelwerk' },
  contractNumber: 'PG-12',
  premiumCents: 990,
  premiumInterval: 'monatlich',
  endDate: '2030-12-31',
  noticePeriod: null,
  nextPremiumChange: null,
  endedOn: null,
  documentCount: 0,
  openPaymentCount: 0,
  userFields: [],
  uncertainFields: [],
  notes: null,
  documents: [],
  openPayments: [],
}

function renderContract(
  respond?: (fields: Record<string, unknown>) => Promise<Response>,
  initial: ContractDetail = contract,
) {
  let detail = initial
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const path = String(input)
    if (path === '/api/contracts/12' && init?.method === 'GET')
      return Response.json(detail)
    if (path === '/api/contracts/12' && init?.method === 'PATCH' && respond) {
      const fields = JSON.parse(String(init.body)) as Record<string, unknown>
      const answer = await respond(fields)
      detail = (await answer.clone().json()) as ContractDetail
      return answer
    }
    if (path === '/api/documents/filters' && init?.method === 'GET')
      return Response.json({ senders: [], tags: [], years: [], cases: [] })
    throw new Error(`Unexpected request: ${init?.method} ${path}`)
  })
  vi.stubGlobal('fetch', fetchMock)
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const router = createMemoryRouter(
    [
      { path: '/vertraege/:id', element: <ContractPage /> },
      { path: '/vertraege', element: <h1>Verträge und Versicherungen</h1> },
    ],
    { initialEntries: ['/vertraege/12'] },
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
      fetchMock.mock.calls
        .filter(([, init]) => init?.method !== 'GET')
        .map(([path, init]) => [
          init?.method,
          path,
          JSON.parse(String(init?.body)) as unknown,
        ]),
  }
}

it('sends one PATCH when saving is clicked again during the write', async () => {
  const pending = Promise.withResolvers<Response>()
  const { user, writes } = renderContract(() => pending.promise)
  const end = await screen.findByRole('textbox', { name: 'Laufzeitende' })
  await user.clear(end)
  await user.type(end, '31.12.2031')
  const save = screen.getByRole('button', { name: 'Änderungen speichern' })
  await user.click(save)
  await waitFor(() =>
    expect(writes()).toEqual([
      ['PATCH', '/api/contracts/12', { endDate: '2031-12-31' }],
    ]),
  )
  await user.click(save)
  await act(async () => {
    pending.resolve(Response.json({ ...contract, endDate: '2031-12-31' }))
  })
  expect(writes()).toEqual([
    ['PATCH', '/api/contracts/12', { endDate: '2031-12-31' }],
  ])
  expect(await screen.findByText('Gespeichert.')).toBeVisible()
})

it('guards leaving with a changed term end and lets the user leave after reverting it', async () => {
  const { user, writes } = renderContract()
  const end = await screen.findByRole('textbox', { name: 'Laufzeitende' })
  expect(end).toHaveValue('31.12.2030')
  await user.clear(end)
  await user.type(end, '31.12.2031')
  const back = screen.getByRole('link', { name: 'Zurück zu den Verträgen' })
  await user.click(back)
  const guard = within(
    screen.getByRole('dialog', { name: 'Ungespeicherte Eingaben' }),
  )
  await user.click(guard.getByRole('button', { name: 'Hierbleiben' }))

  await user.clear(end)
  await user.type(end, '31.12.2030')
  await user.click(back)
  expect(
    screen.queryByRole('dialog', { name: 'Ungespeicherte Eingaben' }),
  ).not.toBeInTheDocument()
  expect(
    await screen.findByRole('heading', { name: 'Verträge und Versicherungen' }),
  ).toBeVisible()
  expect(writes()).toEqual([])
})

it('saves just the selected payment interval and keeps a typed term end as a draft', async () => {
  const { user, writes } = renderContract(async (fields) =>
    Response.json({ ...contract, ...fields }),
  )
  const end = await screen.findByRole('textbox', { name: 'Laufzeitende' })
  await user.clear(end)
  await user.type(end, '31.12.2031')
  await user.selectOptions(
    screen.getByRole('combobox', { name: 'Zahlweise' }),
    'jährlich',
  )
  expect(await screen.findByText('Zahlweise gespeichert.')).toBeVisible()
  expect(writes()).toEqual([
    ['PATCH', '/api/contracts/12', { premiumInterval: 'jährlich' }],
  ])
  expect(end).toHaveValue('31.12.2031')
  expect(
    screen.getByRole('button', { name: 'Änderungen speichern' }),
  ).toBeEnabled()
})

it('keeps the focus on the kind while it saves and ignores a second choice', async () => {
  const pending = Promise.withResolvers<Response>()
  const { user, writes } = renderContract(() => pending.promise)
  const kind = await screen.findByRole('combobox', { name: 'Art' })
  kind.focus()
  await user.selectOptions(kind, 'Bank')
  await waitFor(() =>
    expect(writes()).toEqual([
      ['PATCH', '/api/contracts/12', { category: 'bank' }],
    ]),
  )
  // A disabled control would lose the focus in the browser; jsdom keeps it.
  expect(kind).toBeEnabled()
  expect(kind).toHaveAttribute('aria-disabled', 'true')
  expect(kind).toHaveFocus()
  expect(kind).toHaveAttribute('aria-busy', 'true')
  await user.selectOptions(kind, 'Miete')
  await act(async () => {
    pending.resolve(Response.json({ ...contract, category: 'bank' }))
  })
  expect(writes()).toEqual([
    ['PATCH', '/api/contracts/12', { category: 'bank' }],
  ])
  expect(kind).toHaveFocus()
  expect(kind).toHaveValue('bank')
})

it('sends one PATCH when the form is submitted twice during the write', async () => {
  const pending = Promise.withResolvers<Response>()
  const { user, writes } = renderContract(() => pending.promise)
  const notes = await screen.findByRole('textbox', { name: 'Notizen' })
  await user.type(notes, 'Ruft im Mai an')
  const form = screen.getByRole('form', { name: 'Stammdaten' })
  fireEvent.submit(form)
  fireEvent.submit(form)
  await act(async () => {
    pending.resolve(Response.json({ ...contract, notes: 'Ruft im Mai an' }))
  })
  expect(writes()).toEqual([
    ['PATCH', '/api/contracts/12', { notes: 'Ruft im Mai an' }],
  ])
})

it('takes a new saved premium when the typed one means the same amount', async () => {
  const { user, writes } = renderContract(async () =>
    // Another tab changed the premium meanwhile.
    Response.json({ ...contract, category: 'bank', premiumCents: 1200 }),
  )
  const premium = await screen.findByRole('textbox', { name: 'Beitrag in €' })
  expect(premium).toHaveValue('9,90')
  await user.clear(premium)
  await user.type(premium, '9,9')
  await user.selectOptions(
    screen.getByRole('combobox', { name: 'Art' }),
    'Bank',
  )

  await waitFor(() => expect(premium).toHaveValue('12,00'))
  expect(screen.queryByText('Nicht gespeichert')).not.toBeInTheDocument()
  expect(
    screen.getByRole('button', { name: 'Änderungen speichern' }),
  ).toBeDisabled()
  expect(writes()).toEqual([
    ['PATCH', '/api/contracts/12', { category: 'bank' }],
  ])
})

it('shows one state badge per letter of the contract (#272)', async () => {
  const letter = {
    letterDate: null,
    receivedAt: '2026-03-02 09:00:00',
    docType: 'rechnung',
    senderName: 'Wombat Pegelwerk',
    summary: null,
  } as const
  renderContract(undefined, {
    ...contract,
    documents: [
      {
        ...letter,
        id: 31,
        letterDate: '2026-03-04',
        letterState: {
          kind: 'payment_open',
          paymentId: 7,
          deferredUntil: '2026-04-15',
        },
      },
      {
        ...letter,
        id: 32,
        letterDate: '2026-03-03',
        letterState: { kind: 'replaced', caseOpen: false },
      },
      {
        ...letter,
        id: 33,
        letterDate: '2026-03-02',
        letterState: { kind: 'done', doneOn: '2026-03-20' },
      },
      { ...letter, id: 34, letterDate: '2026-03-01', letterState: null },
    ],
  })
  const region = await screen.findByRole('region', {
    name: 'Briefe zum Vertrag',
  })
  const items = within(region).getAllByRole('listitem')
  expect(items).toHaveLength(4)
  const badges = (item: HTMLElement) =>
    within(item)
      .queryAllByText(/^(Zahlung offen|Aufgabe offen|Ersetzt|Erledigt)/u)
      .map((badge) => badge.textContent)

  expect(badges(items[0]!)).toEqual([
    'Zahlung offen · zurückgestellt bis 15.04.2026',
  ])
  expect(
    within(items[0]!).getByRole('link', {
      name: 'Zahlung offen · zurückgestellt bis 15.04.2026: 04.03.2026 – Rechnung, Wombat Pegelwerk',
    }),
  ).toHaveAttribute('href', '/zu-erledigen/7')
  expect(badges(items[1]!)).toEqual(['Ersetzt · erledigt'])
  // Only the letter itself shows the day; the lists say just "Erledigt".
  expect(badges(items[2]!)).toEqual(['Erledigt'])
  expect(badges(items[3]!)).toEqual([])
})

it('refuses to save contract details offline and never resends them', async () => {
  const { user, writes } = renderContract()
  const title = await screen.findByRole('textbox', { name: 'Bezeichnung' })
  await user.type(title, ' neu')
  const save = screen.getByRole('button', { name: 'Änderungen speichern' })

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
  expect(title).toHaveValue('Pegelhaus neu')
  expect(writes()).toEqual([])
  await act(async () => onlineManager.setOnline(true))
  expect(writes()).toEqual([])
})

it.each(['Laufzeitende', 'Nächste Beitragsanpassung'])(
  'blocks saving an unreadable contract date in %s and guards leaving',
  async (label) => {
    const { user, writes } = renderContract()
    const date = await screen.findByRole('textbox', { name: label })
    const save = screen.getByRole('button', { name: 'Änderungen speichern' })
    // Replace the entire field in one input event, just as selecting and typing does.
    fireEvent.change(date, { target: { value: '1' } })
    expect(date).toHaveValue('1')
    expect(save).toBeDisabled()
    expect(date).toHaveAccessibleDescription(
      'Bitte gib das Datum als TT.MM.JJJJ ein, zum Beispiel 23.11.2026.',
    )
    expect(
      screen.getByText(
        'Bitte gib das Datum als TT.MM.JJJJ ein, zum Beispiel 23.11.2026.',
      ),
    ).toBeVisible()
    await user.click(save)
    expect(writes()).toEqual([])
    expect(screen.getByText('Nicht gespeichert')).toHaveTextContent(
      '✎ Nicht gespeichert',
    )
    await user.click(
      screen.getByRole('link', { name: 'Zurück zu den Verträgen' }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Ungespeicherte Eingaben',
    })
    expect(dialog).toBeVisible()
    await user.click(
      within(dialog).getByRole('button', { name: 'Hierbleiben' }),
    )
    await user.click(date)
    await user.type(date, '5.12.2031')
    expect(date).toHaveValue('15.12.2031')
    expect(date).not.toHaveAttribute('aria-describedby')
    expect(save).toBeEnabled()
    expect(writes()).toEqual([])
  },
)

it('locks „Als beendet markieren“ while the end date is unreadable and shows why at once', async () => {
  const { user, writes } = renderContract(async (fields) =>
    Response.json({ ...contract, ...fields }),
  )
  const ended = await screen.findByRole('textbox', { name: 'Beendet am' })
  const markEnded = screen.getByRole('button', {
    name: 'Als beendet markieren',
  })
  expect(markEnded).toBeEnabled()
  fireEvent.change(ended, { target: { value: '1' } })

  expect(markEnded).toBeDisabled()
  expect(ended).toHaveAccessibleDescription(
    'Bitte gib das Datum als TT.MM.JJJJ ein, zum Beispiel 23.11.2026.',
  )
  await user.click(markEnded)
  expect(writes()).toEqual([])

  await user.clear(ended)
  await user.type(ended, '30.11.2026')
  expect(markEnded).toBeEnabled()
  await user.click(markEnded)
  expect(
    await screen.findByText('Als beendet zum 30.11.2026 markiert.'),
  ).toBeVisible()
  expect(writes()).toEqual([
    ['PATCH', '/api/contracts/12', { endedOn: '2026-11-30' }],
  ])
})

async function switchToEnglish() {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-GB'])
  onTestFinished(() => setLanguage('de'))
  await act(() => setLanguage('en'))
}

it('waits for a check of a typed premium after the language changes and sends nothing', async () => {
  const { user, writes } = renderContract(async () => Response.json(contract))
  const premium = await screen.findByRole('textbox', { name: 'Beitrag in €' })
  await user.clear(premium)
  await user.type(premium, '12,5')

  await switchToEnglish()

  expect(premium).toHaveValue('12,5')
  expect(
    screen.getByText('The language has changed. Please check the amount.'),
  ).toBeVisible()
  expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled()
  await user.type(premium, '{Enter}')
  expect(writes()).toEqual([])

  await user.click(
    screen.getByRole('button', { name: 'The amount is correct' }),
  )
  expect(
    screen.queryByText('The language has changed. Please check the amount.'),
  ).not.toBeInTheDocument()
  // Read in English now, "12,5" is no amount: refused, never 125.00 €.
  await user.click(screen.getByRole('button', { name: 'Save changes' }))
  expect(
    await screen.findByText(
      'Enter the premium amount, for example 9.90 (dot before the cents).',
    ),
  ).toBeVisible()
  expect(writes()).toEqual([])
})

it('needs no check after the typed premium was saved or emptied', async () => {
  const { user, writes } = renderContract(async (fields) =>
    Response.json({ ...contract, ...fields }),
  )
  const premium = await screen.findByRole('textbox', { name: 'Beitrag in €' })
  await user.clear(premium)
  await user.type(premium, '12,5')
  await user.click(screen.getByRole('button', { name: 'Änderungen speichern' }))
  expect(await screen.findByText('Gespeichert.')).toBeVisible()
  expect(writes()).toEqual([
    ['PATCH', '/api/contracts/12', { premiumCents: 1250 }],
  ])

  await switchToEnglish()

  expect(premium).toHaveValue('12.50')
  expect(
    screen.queryByText('The language has changed. Please check the amount.'),
  ).not.toBeInTheDocument()
  await user.type(screen.getByRole('textbox', { name: 'Notes' }), 'Mai')
  await user.click(screen.getByRole('button', { name: 'Save changes' }))
  await waitFor(() =>
    expect(writes()).toEqual([
      ['PATCH', '/api/contracts/12', { premiumCents: 1250 }],
      ['PATCH', '/api/contracts/12', { notes: 'Mai' }],
    ]),
  )
  // Typed and emptied again: an empty field is no draft to check.
  await user.type(premium, '7')
  await user.clear(premium)
  await act(() => setLanguage('de'))
  expect(
    screen.queryByText('Die Sprache hat sich geändert. Bitte prüf den Betrag.'),
  ).not.toBeInTheDocument()
})
