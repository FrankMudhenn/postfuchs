import '@testing-library/jest-dom/vitest'
import type {
  PaymentDetail,
  PaymentListItem,
  TaskItem,
} from '@postfuchs/shared'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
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
import { afterEach, expect, it, vi } from 'vitest'
import { TaskRow } from '@/components/task-row'
import { taskDeferralFixture, taskFixture } from '@/test-fixtures/tasks'
import { SaveNoticeProvider } from '@/components/save-notice'
import { PaymentPage } from './payment'
import { deferredSummaryText, PaymentsPage } from './payments'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const oldPayment: PaymentListItem = {
  stamp: 'stempel-1',
  id: 81,
  claimOwnerId: null,
  letterSenderId: null,
  documentId: 17,
  caseId: 29,
  status: 'altbestand',
  amountCents: 8765,
  payableCents: 8765,
  currency: 'EUR',
  recipient: 'Altwerke Musterhausen',
  letterDate: '2023-04-12',
  letterDateState: 'gelesen',
  receivedAt: '2026-11-20 09:00:00',
  dueDate: null,
  dunningLevel: 0,
  overdue: false,
  occasion: null,
  sender: null,
  paidAt: null,
  settledAt: null,
  settledBy: null,
  note: null,
  letterDeletedAt: null,
  letterInTrash: false,
  reopenedAfter: null,
  duplicates: [],
  ibanWarning: null,
  iban: null,
  transfer: null,
  possibleTransfers: [],
  paidInCase: null,
  remainder: null,
  relatedPaid: [],
  caseUncertain: false,
  sameFileOpen: [],
  deferral: null,
}

it.each([
  { superseded: [], message: 'Die Zahlung ist jetzt offen.', onPage: false },
  {
    superseded: [81],
    message:
      'Die Zahlung bleibt ersetzt, weil im selben Vorgang ein neuerer Brief oder eine spätere Zahlung erfasst ist.',
    // What did not happen stays on the page instead of fading.
    onPage: true,
  },
])(
  'opens a single payment from Altbestand and says "$message"',
  async ({ superseded, message, onPage }) => {
    const user = userEvent.setup()
    const summary = {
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
    }
    let opened = false
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      if (input === '/api/payments')
        return Response.json({
          items: [],
          summary,
          senders: [],
          crossedHints: [],
          deferredTasks: [],
          deferred: [],
          tasks: [],
          agenda: [],
        })
      if (input === '/api/payments?ansicht=erledigt')
        return Response.json({
          items: opened ? [] : [oldPayment],
          summary,
          senders: [],
          crossedHints: [],
          deferredTasks: [],
          deferred: [],
          tasks: [],
          agenda: opened ? [] : [{ type: 'payment', id: oldPayment.id }],
        })
      if (input === '/api/payments/open-legacy' && init?.method === 'POST') {
        opened = true
        return Response.json({ ids: [81], superseded })
      }
      return Response.json({ message: 'Unerwartete Anfrage.' }, { status: 404 })
    })
    vi.stubGlobal('fetch', fetchMock)
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SaveNoticeProvider>
          <MemoryRouter>
            <PaymentsPage />
          </MemoryRouter>
        </SaveNoticeProvider>
      </QueryClientProvider>,
    )

    await user.click(screen.getByRole('button', { name: 'Erledigt' }))
    const list = within(screen.getByRole('region', { name: 'Zahlungen' }))
    const row = within(await list.findByRole('listitem'))
    expect(
      row.getByRole('link', { name: 'Altwerke Musterhausen' }),
    ).toBeVisible()
    expect(row.getByText('87,65 €', { exact: true })).toBeVisible()
    expect(row.getByText('Altbestand', { exact: true })).toBeVisible()
    expect(row.queryByRole('checkbox')).toBeNull()
    await user.click(row.getByRole('button', { name: 'Öffnen' }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/payments/open-legacy',
      expect.objectContaining({
        method: 'POST',
        body: '{"ids":[81]}',
      }),
    )
    expect(await screen.findByText(message, { exact: true })).toBeVisible()
    expect(
      within(screen.getByRole('main')).queryByText(message, { exact: true }),
    ).toEqual(onPage ? expect.anything() : null)
    expect(
      await list.findByText('Hier gibt es noch nichts Erledigtes.'),
    ).toBeVisible()
  },
)

/** The order of the open view when there are only payments. */
function paymentAgenda(items: PaymentListItem[]) {
  return items.map(({ id }) => ({ type: 'payment' as const, id }))
}

const emptySummary = {
  openCount: 3,
  overdueCount: 0,
  unreadLetters: 0,
  pageLimitHeldLetters: 0,
  waitingForKey: false,
  totals: [],
  taskCount: 0,
  taskOverdueCount: 0,
  taskDeferredCount: 0,
  deferredCount: 0,
  deferredTotals: [],
}

/** Open payments with a sure, an uncertain and a missing letter date. */
const datedPayments: PaymentListItem[] = [
  {
    ...oldPayment,
    id: 91,
    status: 'offen',
    recipient: 'Gaswerk Beispiel',
    letterDate: '2026-11-03',
    dueDate: '2026-12-01',
  },
  {
    ...oldPayment,
    id: 92,
    status: 'offen',
    recipient: 'Funkhaus Muster',
    letterDate: '2026-10-30',
    letterDateState: 'unsicher',
  },
  {
    ...oldPayment,
    id: 93,
    status: 'offen',
    recipient: 'Kreiskasse Beispiel',
    letterDate: null,
    letterDateState: 'eingang',
    receivedAt: '2026-11-04 07:30:00',
  },
  {
    ...oldPayment,
    id: 94,
    status: 'offen',
    recipient: 'Zweckverband Muster',
    // The analysis put in the arrival day for an unreadable date.
    letterDate: '2026-11-06',
    letterDateState: 'eingang',
    receivedAt: '2026-11-06 21:00:00',
  },
]

function renderPayments(fetchMock: typeof fetch, path = '/') {
  vi.stubGlobal('fetch', fetchMock)
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <SaveNoticeProvider>
        <MemoryRouter initialEntries={[path]}>
          <PaymentsPage />
        </MemoryRouter>
      </SaveNoticeProvider>
    </QueryClientProvider>,
  )
}

it.each([
  {
    path: '/zu-erledigen',
    message: 'Nichts zu bezahlen. Schön!',
    illustrated: true,
  },
  {
    path: '/zu-erledigen?ansicht=erledigt',
    message: 'Hier gibt es noch nichts Erledigtes.',
    illustrated: false,
  },
])(
  'shows "$message" in an empty payments view',
  async ({ path, message, illustrated }) => {
    const { container } = renderPayments(
      async () =>
        Response.json({
          items: [],
          tasks: [],
          agenda: [],
          senders: [],
          deferred: [],
          crossedHints: [],
          deferredTasks: [],
          summary: { ...emptySummary, openCount: 0 },
        }),
      path,
    )

    expect(await screen.findByText(message)).toBeVisible()
    const image = container.querySelector('img[src*="nothing-to-pay"]')
    if (illustrated) expect(image).toHaveAttribute('alt', '')
    else expect(image).toBeNull()
  },
)

it('gives separate instructions for held letters and letters waiting for manual analysis', async () => {
  const provider = {
    keySource: null,
    environmentFallback: false,
    keyHint: null,
    keyChanged: null,
    keyRevision: 0,
  }
  renderPayments(async (path) => {
    if (path === '/api/payments')
      return Response.json({
        items: [],
        summary: {
          ...emptySummary,
          openCount: 0,
          unreadLetters: 5,
          pageLimitHeldLetters: 3,
        },
        senders: [],
        crossedHints: [],
        deferredTasks: [],
        deferred: [],
        tasks: [],
        agenda: [],
      })
    return Response.json({
      revision: 0,
      served: { boot: 'b1', seq: 1 },
      activeProvider: 'anthropic',
      analysis: { automatic: false, delayMinutes: 45 },
      analysisReady: true,
      waitingDocuments: 2,
      keyProblem: null,
      analysisHold: null,
      changed: null,
      providers: {
        anthropic: {
          ...provider,
          model: 'claude-opus-5-5',
          defaultModel: 'claude-opus-5-5',
        },
        openai: {
          ...provider,
          model: 'gpt-6.2-sol',
          defaultModel: 'gpt-6.2-sol',
        },
      },
    })
  })
  expect(
    await screen.findByText(
      '2 Briefe wurden noch nicht ausgewertet. Bei Briefen, die noch auf die Auswertung warten, klickst du auf „Analysieren“. Ihre Zahlungen erscheinen hier nach der Analyse.',
    ),
  ).toBeVisible()
  expect(
    screen.getByText(
      '3 Briefe sind wegen vieler Seiten angehalten. Diese Zahlungen fehlen hier noch. Wähle am jeweiligen Brief „Trotzdem verarbeiten“.',
    ),
  ).toBeVisible()
})

it('shows only the release instruction when the sole unread letter is held', async () => {
  renderPayments(async (path) => {
    if (path !== '/api/payments') return new Response(null, { status: 404 })
    return Response.json({
      items: [],
      summary: {
        ...emptySummary,
        openCount: 0,
        unreadLetters: 1,
        pageLimitHeldLetters: 1,
      },
      senders: [],
      crossedHints: [],
      deferredTasks: [],
      deferred: [],
      tasks: [],
      agenda: [],
    })
  })
  expect(
    await screen.findByText(
      '1 Brief ist wegen vieler Seiten angehalten. Diese Zahlungen fehlen hier noch. Wähle am jeweiligen Brief „Trotzdem verarbeiten“.',
    ),
  ).toBeVisible()
  expect(
    screen.queryByText(/noch nicht (gelesen|fertig gelesen|ausgewertet)/),
  ).not.toBeInTheDocument()
  expect(
    screen.queryByText(/„Analysieren“|kein KI-Schlüssel/),
  ).not.toBeInTheDocument()
  expect(
    screen.queryByRole('link', { name: 'Schlüssel einrichten' }),
  ).not.toBeInTheDocument()
})

it.each([false, true])(
  'shows the suggested remainder and checks the warning with invoiceNumberMatches=%s',
  async (invoiceNumberMatches) => {
    localStorage.clear()
    const reminder: PaymentListItem = {
      ...oldPayment,
      id: 95,
      status: 'offen',
      recipient: 'Musterbrunnen Versand',
      letterDate: '2026-10-20',
      amountCents: 12500,
      payableCents: 12500,
      dunningLevel: 1,
      paidInCase: {
        paidCents: 12000,
        suggestedRemainderCents: 500,
        invoiceNumberMatches,
        payments: [
          {
            paymentId: 96,
            documentId: 18,
            status: 'bezahlt',
            amountCents: 12000,
            paidCents: 12000,
            currency: 'EUR',
            paidAt: '2026-10-10',
            settledAt: '2026-10-10 18:00:00',
          },
        ],
      },
    }
    renderPayments(
      vi.fn<typeof fetch>(async () =>
        Response.json({
          items: [reminder],
          summary: { ...emptySummary, openCount: 1 },
          senders: [],
          crossedHints: [],
          deferred: [],
          deferredTasks: [],
          tasks: [],
          agenda: paymentAgenda([reminder]),
        }),
      ),
    )

    const list = within(screen.getByRole('region', { name: 'Zahlungen' }))
    const row = await list.findByRole('listitem')
    expect(
      within(row).getByText('Vermutlich noch offen: 5,00 €.'),
    ).toBeVisible()
    const warning =
      'Die Mahnung nennt nicht die Rechnungsnummer der bezahlten Zahlung; prüf, ob sie dazu gehört.'
    if (invoiceNumberMatches) expect(row).not.toHaveTextContent(warning)
    else expect(within(row).getByText(warning, { exact: false })).toBeVisible()
  },
)

it('shows the letter date of each payment, marks uncertain ones, and falls back to the arrival', async () => {
  localStorage.clear()
  renderPayments(
    vi.fn<typeof fetch>(async () =>
      Response.json({
        items: datedPayments,
        summary: emptySummary,
        senders: [],
        crossedHints: [],
        deferredTasks: [],
        deferred: [],
        tasks: [],
        agenda: paymentAgenda(datedPayments),
      }),
    ),
  )
  const list = within(screen.getByRole('region', { name: 'Zahlungen' }))
  const rows = await list.findAllByRole('listitem')
  // 03.11.2026 is a Tuesday.
  expect(rows[0]).toHaveTextContent('Briefdatum:Di., 03.11.2026')
  expect(rows[0]).not.toHaveTextContent('unsicher')
  expect(rows[0]).toHaveTextContent('Frist:01.12.2026')
  expect(rows[1]).toHaveTextContent('Briefdatum:Fr., 30.10.2026unsicher')
  expect(rows[2]).toHaveTextContent(
    'Briefdatum:Eingang am 04.11.2026 (kein Briefdatum erkannt)',
  )
  expect(rows[2]).toHaveTextContent('Frist:keine erkannt')
  expect(rows[3]).toHaveTextContent(
    'Briefdatum:Eingang am 06.11.2026 (kein Briefdatum erkannt)',
  )
  expect(rows[3]).not.toHaveTextContent('unsicher')
})

it('remembers the chosen order on this device and asks the server for it', async () => {
  const user = userEvent.setup()
  localStorage.clear()
  localStorage.setItem('postfuchs.zu-erledigen.sortierung', 'briefdatum-ab')
  const fetchMock = vi.fn<typeof fetch>(async () =>
    Response.json({
      items: datedPayments,
      summary: emptySummary,
      senders: [],
      crossedHints: [],
      deferredTasks: [],
      deferred: [],
      tasks: [],
      agenda: paymentAgenda(datedPayments),
    }),
  )
  renderPayments(fetchMock)

  const sort = screen.getByRole('combobox', { name: 'Sortierung' })
  expect(sort).toHaveDisplayValue('Briefdatum, neueste zuerst')
  await screen.findAllByRole('listitem')
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/payments?sortierung=briefdatum-ab',
    expect.anything(),
  )

  await user.selectOptions(sort, 'Frist, späteste zuerst')
  expect(localStorage.getItem('postfuchs.zu-erledigen.sortierung')).toBe(
    'frist-ab',
  )
  await vi.waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/payments?sortierung=frist-ab',
      expect.anything(),
    ),
  )
  expect(
    within(sort)
      .getAllByRole('option')
      .map((option) => option.textContent),
  ).toEqual([
    'Frist, früheste zuerst',
    'Frist, späteste zuerst',
    'Briefdatum, älteste zuerst',
    'Briefdatum, neueste zuerst',
  ])
})

it('falls back to the order by due date when nothing usable is stored', async () => {
  localStorage.clear()
  localStorage.setItem('postfuchs.zu-erledigen.sortierung', 'betrag')
  const fetchMock = vi.fn<typeof fetch>(async () =>
    Response.json({
      items: datedPayments,
      summary: emptySummary,
      senders: [],
      crossedHints: [],
      deferredTasks: [],
      deferred: [],
      tasks: [],
      agenda: paymentAgenda(datedPayments),
    }),
  )
  renderPayments(fetchMock)
  expect(
    screen.getByRole('combobox', { name: 'Sortierung' }),
  ).toHaveDisplayValue('Frist, früheste zuerst')
  await screen.findAllByRole('listitem')
  expect(fetchMock).toHaveBeenCalledWith('/api/payments', expect.anything())
})

it('keeps a paid payment in the list and detail without the deleted letter or a reopen action', async () => {
  const user = userEvent.setup()
  const removedLetter = {
    ...oldPayment,
    documentId: null,
    letterDeletedAt: '2026-11-22T12:00:00.000Z',
    letterInTrash: false,
    status: 'bezahlt',
    paidAt: '2026-11-19',
  }
  const earlier = {
    paymentId: 50,
    documentId: null,
    status: 'bezahlt',
    amountCents: 5000,
    paidCents: 5000,
    currency: 'EUR',
    paidAt: '2026-10-04',
    settledAt: null,
  }
  const fetchMock = vi.fn<typeof fetch>(async (input) => {
    if (input === '/api/payments?ansicht=erledigt')
      return Response.json({
        items: [removedLetter],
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
        senders: [],
        crossedHints: [],
        deferredTasks: [],
        deferred: [],
        tasks: [],
        agenda: [],
      })
    if (input === '/api/payments/81')
      return Response.json({
        ...removedLetter,
        origin: 'ai',
        userFields: [],
        letterInvoiceNumber: null,
        crossedHint: null,
        crossedOpened: false,
        principalCents: null,
        iban: null,
        invalidIban: null,
        referenceText: null,
        uncertain: [],
        creditor: null,
        reopenedAfter: earlier,
        duplicates: [{ ...earlier, paymentId: 51 }],
      })
    // The history stays with a paid payment whose letter is gone (#87).
    if (input === '/api/payments/81/history')
      return Response.json({
        entries: [],
        letters: [],
        defaultDocumentId: null,
      })
    return Response.json({ message: 'Unerwartete Anfrage.' }, { status: 404 })
  })
  vi.stubGlobal('fetch', fetchMock)
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SaveNoticeProvider>
        <MemoryRouter initialEntries={['/zu-erledigen?ansicht=erledigt']}>
          <Routes>
            <Route path="/zu-erledigen" element={<PaymentsPage />} />
            <Route path="/zu-erledigen/:id" element={<PaymentPage />} />
          </Routes>
        </MemoryRouter>
      </SaveNoticeProvider>
    </QueryClientProvider>,
  )

  const row = within(
    await within(screen.getByRole('region', { name: 'Zahlungen' })).findByRole(
      'listitem',
    ),
  )
  expect(row.getByText('Brief gelöscht am 22.11.2026')).toBeVisible()
  expect(
    row.queryByRole('button', { name: 'Wieder öffnen' }),
  ).not.toBeInTheDocument()
  expect(row.getAllByRole('link')).toHaveLength(1)
  await user.click(row.getByRole('link', { name: 'Altwerke Musterhausen' }))
  const letter = within(await screen.findByRole('region', { name: 'Brief' }))
  expect(letter.getByText('Brief gelöscht am 22.11.2026')).toBeVisible()
  expect(letter.queryByRole('link')).not.toBeInTheDocument()
  expect(letter.queryByRole('img')).not.toBeInTheDocument()
  expect(
    screen.queryByRole('button', { name: 'Wieder öffnen' }),
  ).not.toBeInTheDocument()
  expect(
    screen.queryByRole('link', { name: 'Brief dazu' }),
  ).not.toBeInTheDocument()
  expect(screen.getAllByRole('link', { name: 'Frühere Zahlung' })).toHaveLength(
    2,
  )
  expect(fetchMock.mock.calls.map(([path]) => path)).toEqual([
    '/api/payments?ansicht=erledigt',
    '/api/payments/81',
    '/api/payments/81/history',
  ])
})

it('shows the server conflict when a letter was deleted before reopening', async () => {
  const user = userEvent.setup()
  const fetchMock = vi.fn<typeof fetch>(async (input) => {
    if (input === '/api/payments/81')
      return Response.json({
        ...oldPayment,
        status: 'bezahlt',
        settledAt: '2026-11-21 12:00:00',
        origin: 'ai',
        userFields: [],
        letterInvoiceNumber: null,
        crossedHint: null,
        crossedOpened: false,
        principalCents: null,
        iban: null,
        invalidIban: null,
        referenceText: null,
        uncertain: [],
        creditor: null,
      })
    if (input === '/api/payments/reopen')
      return Response.json(
        { message: 'Der zugehörige Brief wurde gelöscht.' },
        { status: 409 },
      )
    return Response.json({ message: 'Brief fehlt.' }, { status: 404 })
  })
  vi.stubGlobal('fetch', fetchMock)
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <SaveNoticeProvider>
        <MemoryRouter initialEntries={['/zu-erledigen/81']}>
          <Routes>
            <Route path="/zu-erledigen/:id" element={<PaymentPage />} />
          </Routes>
        </MemoryRouter>
      </SaveNoticeProvider>
    </QueryClientProvider>,
  )
  await user.click(await screen.findByRole('button', { name: 'Wieder öffnen' }))
  expect(
    await screen.findByText('Der zugehörige Brief wurde gelöscht.'),
  ).toBeVisible()
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/payments/reopen',
    expect.objectContaining({
      method: 'POST',
      body: '{"ids":[81],"settledAt":"2026-11-21 12:00:00"}',
    }),
  )
})

it('says the letter of a paid payment lies in the trash while it can be restored', async () => {
  const inTrash = {
    ...oldPayment,
    documentId: null,
    letterDeletedAt: '2026-11-22T12:00:00.000Z',
    letterInTrash: true,
    status: 'bezahlt' as const,
    paidAt: '2026-11-19',
  }
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async () =>
      Response.json({
        items: [inTrash],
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
        senders: [],
        crossedHints: [],
        deferredTasks: [],
        deferred: [],
        tasks: [],
        agenda: [],
      }),
    ),
  )
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SaveNoticeProvider>
        <MemoryRouter initialEntries={['/zu-erledigen?ansicht=erledigt']}>
          <Routes>
            <Route path="/zu-erledigen" element={<PaymentsPage />} />
          </Routes>
        </MemoryRouter>
      </SaveNoticeProvider>
    </QueryClientProvider>,
  )
  const row = within(
    await within(screen.getByRole('region', { name: 'Zahlungen' })).findByRole(
      'listitem',
    ),
  )
  expect(row.getByText('Brief im Papierkorb seit 22.11.2026')).toBeVisible()
  expect(row.queryByText(/Brief gelöscht/u)).not.toBeInTheDocument()
})

const task: TaskItem = {
  id: 7,
  version: '7:',
  source: 'ki',
  kind: 'frist',
  title: 'Widerspruch einlegen',
  dueOn: '2026-11-21',
  dueTime: null,
  place: null,
  dueUncertain: true,
  state: 'offen',
  overdue: true,
  listed: true,
  deferral: null,
  doneAt: null,
  doneBy: null,
  note: null,
  changedByUser: false,
  alsoIn: [],
  doneBefore: null,
  standsBehind: null,
  maybeSame: [],
  documentId: 12,
  letterPrivate: false,
  caseId: 3,
  caseTitle: 'Rückruf Versicherung',
  letterDate: '2026-11-02',
  letterDateState: 'gelesen',
  receivedAt: '2026-11-02 08:00:00',
  occasion: 'Schadensmeldung',
  sender: { id: 4, name: 'Versicherung Beispiel' },
}

function renderTaskRow(overrides: Partial<TaskItem> = {}) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <ul>
          <TaskRow
            task={{ ...task, ...overrides }}
            onLetter
            onConflict={vi.fn()}
          />
        </ul>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

it('links a dated open task to its calendar download', () => {
  renderTaskRow()
  const link = screen.getByRole('link', {
    name: 'In Kalender übernehmen: Widerspruch einlegen',
  })
  expect(link).toHaveTextContent('In Kalender übernehmen')
  expect(link).toHaveAttribute('href', '/api/tasks/7/calendar.ics')
  expect(link).toHaveAttribute('download', 'postfuchs-aufgabe-7.ics')
})

it('notes at the calendar link that a private letter is private, and still links it (#151)', () => {
  renderTaskRow({ letterPrivate: true })
  expect(
    screen.getByText(
      'Dieser Brief ist privat. Wenn du die Aufgabe in einen Kalender im Internet übernimmst, liegen dort nur ihre Art, ihr Titel und wann sie fällig ist, ohne Absender, Briefdatum und Ort.',
    ),
  ).toBeVisible()
  expect(
    screen.getByRole('link', {
      name: 'In Kalender übernehmen: Widerspruch einlegen',
    }),
  ).toHaveAttribute('href', '/api/tasks/7/calendar.ics')
})

it.each([
  { letterPrivate: false, dueOn: '2026-12-10' },
  { letterPrivate: true, dueOn: null },
] satisfies Partial<TaskItem>[])(
  'shows no private hint with private $letterPrivate and date $dueOn (#151)',
  (overrides) => {
    renderTaskRow(overrides)
    expect(screen.queryByText(/Dieser Brief ist privat/u)).toBeNull()
  },
)

it('links a dated open deferred task to its calendar download', () => {
  renderTaskRow({
    ...taskFixture,
    listed: false,
    deferral: taskDeferralFixture,
  })
  expect(
    screen.getByRole('link', {
      name: 'In Kalender übernehmen: Widerspruch einlegen',
    }),
  ).toHaveAttribute('href', '/api/tasks/31/calendar.ics')
})

it.each([
  { state: 'offen', dueOn: null },
  { state: 'erledigt', dueOn: '2026-11-21' },
  { state: 'nicht_noetig', dueOn: '2026-11-21' },
  { state: 'altbestand', dueOn: '2026-11-21' },
] satisfies Partial<TaskItem>[])(
  'hides the calendar link for $state with date $dueOn',
  (overrides) => {
    renderTaskRow(overrides)
    expect(
      screen.queryByRole('link', { name: /In Kalender übernehmen/u }),
    ).toBeNull()
  },
)

it('links a dated open follow-up using its note label', () => {
  renderTaskRow({
    source: 'nutzer',
    kind: 'wiedervorlage',
    title: 'Rückruf abwarten',
    note: { id: 17, kind: 'telefonat', contactName: null },
  })
  expect(
    screen.getByRole('link', {
      name: 'In Kalender übernehmen: Wiedervorlage Telefonat vom 21.11.2026',
    }),
  ).toHaveAttribute('href', '/api/tasks/7/calendar.ics')
})

it('shows due follow-ups between the payments, with their letter and its case', async () => {
  const followUp = {
    ...task,
    source: 'nutzer' as const,
    kind: 'wiedervorlage' as const,
    dueUncertain: false,
    overdue: false,
  }
  renderPayments(
    vi.fn<typeof fetch>(async () =>
      Response.json({
        items: datedPayments,
        summary: { ...emptySummary, taskCount: 2, taskOverdueCount: 1 },
        senders: [],
        crossedHints: [],
        deferredTasks: [],
        deferred: [],
        tasks: [
          {
            ...followUp,
            id: 7,
            note: { id: 17, kind: 'telefonat', contactName: 'Frau Beispiel' },
            title: 'Rückruf abwarten.',
            dueOn: '2026-11-22',
            caseId: 3,
            caseTitle: 'Rückruf Versicherung',
            documentId: 12,
            letterDate: '2026-11-02',
            receivedAt: '2026-11-02 08:00:00',
            occasion: 'Schadensmeldung',
          },
          {
            ...followUp,
            id: 8,
            note: { id: 18, kind: 'telefonat', contactName: 'Frau Beispiel' },
            title: 'Quittung nachreichen.',
            dueOn: '2026-11-20',
            overdue: true,
            caseId: null,
            caseTitle: null,
            documentId: 14,
            letterDate: null,
            receivedAt: '2026-11-05 09:00:00',
            occasion: null,
          },
        ],
        agenda: [
          { type: 'task', id: 8 },
          ...paymentAgenda(datedPayments),
          { type: 'task', id: 7 },
        ],
      }),
    ),
  )
  const list = within(screen.getByRole('region', { name: 'Zahlungen' }))
  const rows = await list.findAllByRole('listitem')
  // Four payments and two follow-ups.
  expect(rows).toHaveLength(6)
  expect(
    within(screen.getByRole('region', { name: 'Übersicht' })).getByText(
      'Aufgaben: 2',
    ),
  ).toBeVisible()

  const loose = within(rows[0]!)
  expect(loose.getByText('Quittung nachreichen.')).toBeVisible()
  expect(loose.getByText('Überfällig seit 20.11.2026')).toBeVisible()
  expect(loose.getByRole('link', { name: 'Brief öffnen' })).toHaveAttribute(
    'href',
    '/ablage/14',
  )
  expect(loose.queryByText('Vorgang:')).toBeNull()
  expect(loose.queryByRole('checkbox')).toBeNull()

  const due = within(rows[rows.length - 1]!)
  expect(due.getByText('Rückruf abwarten.')).toBeVisible()
  expect(due.getByText('Heute fällig')).toBeVisible()
  expect(
    due.getByRole('link', { name: 'Rückruf Versicherung' }),
  ).toHaveAttribute('href', '/ablage?vorgang=3')
  expect(
    due.getByRole('link', { name: '02.11.2026 – Schadensmeldung' }),
  ).toHaveAttribute('href', '/ablage/12')
  expect(due.queryByRole('checkbox')).toBeNull()
})

it('shows the deadline, its flags and links to the related letters, and focuses its anchor', async () => {
  const markedTask: TaskItem = {
    ...task,
    alsoIn: [
      {
        taskId: 8,
        documentId: 14,
        letterDate: '2026-11-04',
        receivedAt: '2026-11-05 09:00:00',
      },
      {
        taskId: 9,
        documentId: 15,
        letterDate: '2026-11-05',
        receivedAt: '2026-11-06 09:00:00',
      },
    ],
    doneBefore: {
      task: {
        taskId: 4,
        documentId: 6,
        letterDate: '2026-11-01',
        receivedAt: '2026-11-01 09:00:00',
      },
      doneOn: '2026-11-02',
    },
    maybeSame: [
      {
        taskId: 10,
        documentId: 17,
        letterDate: '2026-11-06',
        receivedAt: '2026-11-07 09:00:00',
      },
    ],
  }
  const response = Response.json({
    items: [],
    summary: {
      ...emptySummary,
      openCount: 0,
      deferredCount: 0,
      deferredTotals: [],
      taskCount: 1,
      taskOverdueCount: 1,
      taskDeferredCount: 0,
    },
    senders: [],
    crossedHints: [],
    deferredTasks: [],
    deferred: [],
    tasks: [markedTask],
    agenda: [{ type: 'task', id: 7 }],
  })
  renderPayments(
    vi.fn<typeof fetch>(async () => response.clone()),
    '/zu-erledigen#aufgabe-7',
  )
  const item = await screen.findByRole('listitem', {
    name: 'Widerspruch einlegen',
  })
  expect(item).toHaveAttribute('id', 'aufgabe-7')
  expect(item).toHaveFocus()

  const row = within(item)
  for (const text of [
    'Frist',
    'Widerspruch einlegen',
    'von PostFuchs erkannt',
    'Datum unsicher',
    'überfällig',
    '21.11.2026',
    'Sa.,',
    'Versicherung Beispiel',
    'Der Absender erinnert erneut.',
  ]) {
    expect(row.getByText(text, { exact: true })).toBeVisible()
  }
  for (const [name, href] of [
    ['Auch im Brief vom 04.11.2026', '/ablage/14#aufgabe-8'],
    ['Auch im Brief vom 05.11.2026', '/ablage/15#aufgabe-9'],
    ['Schon erledigt am 02.11.2026?', '/ablage/6#aufgabe-4'],
    [
      'Vielleicht dieselbe Sache wie im Brief vom 06.11.2026',
      '/ablage/17#aufgabe-10',
    ],
  ]) {
    expect(row.getByRole('link', { name })).toHaveAttribute('href', href)
  }
  const summary = within(screen.getByRole('region', { name: 'Übersicht' }))
  expect(summary.getByText('Aufgaben: 1')).toBeVisible()
  expect(summary.getByText('davon 1 überfällig')).toBeVisible()
})

it('sends Erledigt with the displayed task version and reloads the agenda', async () => {
  const user = userEvent.setup()
  let done = false
  const fetchMock = vi.fn<typeof fetch>(async (path, init) => {
    if (path === '/api/tasks/7/status' && init?.method === 'PUT') {
      done = true
      return Response.json({ id: 7 })
    }
    if (path === '/api/payments') {
      return Response.json({
        items: [],
        summary: {
          ...emptySummary,
          openCount: 0,
          deferredCount: 0,
          deferredTotals: [],
          taskCount: done ? 0 : 1,
          taskOverdueCount: done ? 0 : 1,
          taskDeferredCount: 0,
        },
        senders: [],
        crossedHints: [],
        deferredTasks: [],
        deferred: [],
        tasks: done ? [] : [task],
        agenda: done ? [] : [{ type: 'task', id: 7 }],
      })
    }
    return Response.json({ message: 'Unerwartete Anfrage.' }, { status: 404 })
  })
  renderPayments(fetchMock)
  const row = await screen.findByRole('listitem', {
    name: 'Widerspruch einlegen',
  })
  await user.click(
    within(row).getByRole('button', { name: 'Erledigt: Widerspruch einlegen' }),
  )
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/tasks/7/status',
    expect.objectContaining({
      method: 'PUT',
      body: '{"status":"erledigt","seen":{"version":"7:"}}',
    }),
  )
  await waitFor(() => expect(row).not.toBeInTheDocument())
  expect(screen.getByText('Aufgaben: 0')).toBeVisible()
  expect(screen.queryByText('davon 1 überfällig')).not.toBeInTheDocument()
  expect(screen.getByText('Aufgabe erledigt.', { exact: true })).toBeVisible()
})

it('shows a changed task as a conflict on the page, not as a save error', async () => {
  const user = userEvent.setup()
  const message = 'Die Aufgabe wurde inzwischen geändert. Bitte prüfe sie.'
  const fetchMock = vi.fn<typeof fetch>(async (path, init) => {
    if (path === '/api/tasks/7/status' && init?.method === 'PUT')
      return Response.json({ code: 'seen-changed', message }, { status: 409 })
    if (path === '/api/payments')
      return Response.json({
        items: [],
        summary: {
          ...emptySummary,
          openCount: 0,
          deferredCount: 0,
          deferredTotals: [],
          taskCount: 1,
          taskOverdueCount: 1,
          taskDeferredCount: 0,
        },
        senders: [],
        crossedHints: [],
        deferredTasks: [],
        deferred: [],
        tasks: [task],
        agenda: [{ type: 'task', id: 7 }],
      })
    return Response.json({ message: 'Unerwartete Anfrage.' }, { status: 404 })
  })
  renderPayments(fetchMock)
  const row = await screen.findByRole('listitem', {
    name: 'Widerspruch einlegen',
  })
  await user.click(
    within(row).getByRole('button', { name: 'Erledigt: Widerspruch einlegen' }),
  )
  expect(await screen.findByText(message)).toBeVisible()
  expect(
    screen.getByRole('button', { name: 'Hinweis schließen' }),
  ).toBeVisible()
  expect(
    screen.queryByRole('button', { name: 'Meldung schließen' }),
  ).not.toBeInTheDocument()
  expect(screen.queryByText('Aufgabe erledigt.')).not.toBeInTheDocument()
})

const deferChoices = {
  today: '2026-11-22',
  tomorrow: '2026-11-23',
  inAWeek: '2026-11-29',
  inAMonth: '2026-12-22',
  latest: '2029-11-24',
  daysBeforeDeadline: 3,
}

const deferredPayment: PaymentListItem = {
  ...oldPayment,
  id: 101,
  status: 'offen',
  recipient: 'Stadtwerke Beispiel',
  amountCents: 7770,
  payableCents: 7770,
  deferral: {
    paymentId: 101,
    state: 'zurueckgestellt',
    until: '2026-12-01',
    returnsOn: '2026-12-01',
    deferredAt: '2026-11-22 10:15:00.000',
    deadlineCleared: true,
    deferredBy: 'Konto Muster',
    newLetter: null,
  },
}

const secondDeferredPayment: PaymentListItem = {
  ...deferredPayment,
  id: 102,
  recipient: 'Wasserverband Muster',
  payableCents: 7280,
  amountCents: 7280,
  deferral: { ...deferredPayment.deferral!, paymentId: 102 },
}

it.each([
  [
    [deferredPayment, secondDeferredPayment],
    0,
    '2 Zahlungen, zusammen 150,50 €',
  ],
  [[], 1, '1 Aufgabe'],
  [
    [deferredPayment, secondDeferredPayment],
    1,
    '2 Zahlungen, zusammen 150,50 €, und 1 Aufgabe',
  ],
] as const)(
  'formats the deferred list summary (case %#)',
  (items, count, expected) => {
    expect(
      deferredSummaryText([...items], count).replaceAll('\u00a0', ' '),
    ).toBe(expected)
  },
)

it('orders deferred rows by return day, then puts payments first and preserves ties', async () => {
  localStorage.clear()
  const deferredTasks: TaskItem[] = [
    {
      ...taskFixture,
      title: 'Gutachten abwarten',
      dueOn: '2026-12-03',
      listed: false,
      deferral: { ...taskDeferralFixture, returnsOn: '2026-11-30' },
    },
    {
      ...taskFixture,
      id: 33,
      title: 'Unterlagen sortieren',
      listed: false,
      deferral: {
        ...taskDeferralFixture,
        taskId: 33,
        returnsOn: '2026-12-01',
        until: '2026-12-01',
      },
    },
    {
      ...taskFixture,
      id: 32,
      title: 'Nachweis abgeben',
      listed: false,
      deferral: {
        ...taskDeferralFixture,
        taskId: 32,
        returnsOn: '2026-12-01',
        until: '2026-12-01',
      },
    },
  ]
  renderPayments(
    vi.fn<typeof fetch>(async (path) =>
      path === '/api/payments/defer-choices'
        ? Response.json(deferChoices)
        : Response.json({
            items: [],
            tasks: [],
            agenda: [],
            senders: [],
            deferred: [secondDeferredPayment, deferredPayment],
            deferredTasks,
            crossedHints: [],
            summary: {
              ...emptySummary,
              openCount: 0,
              deferredCount: 2,
              deferredTotals: [{ currency: 'EUR', amountCents: 15050 }],
              taskDeferredCount: 3,
            },
          }),
    ),
  )
  const section = within(
    await screen.findByRole('region', { name: 'Zurückgestellt' }),
  )
  expect(
    section.getByText('2 Zahlungen, zusammen 150,50 €, und 3 Aufgaben'),
  ).toBeVisible()
  const rows = section.getAllByRole('listitem')
  expect(rows).toHaveLength(5)
  expect(rows[0]).toHaveAccessibleName('Gutachten abwarten')
  expect(
    within(rows[1]!).getByRole('link', { name: 'Wasserverband Muster' }),
  ).toBeVisible()
  expect(
    within(rows[2]!).getByRole('link', { name: 'Stadtwerke Beispiel' }),
  ).toBeVisible()
  expect(rows[3]).toHaveAccessibleName('Unterlagen sortieren')
  expect(rows[4]).toHaveAccessibleName('Nachweis abgeben')
  expect(section.queryByRole('checkbox')).not.toBeInTheDocument()
  const summary = within(screen.getByRole('region', { name: 'Übersicht' }))
  expect(summary.getByText('150,50 €')).toBeVisible()
  expect(summary.getByText('2 Zahlungen')).toBeVisible()
  expect(summary.getByText('3 Aufgaben')).toBeVisible()
})

it('shows the empty agenda and a deferred task at its anchor, with a count-only tile', async () => {
  localStorage.clear()
  const { container } = renderPayments(
    vi.fn<typeof fetch>(async () =>
      Response.json({
        items: [],
        tasks: [],
        agenda: [],
        senders: [],
        deferred: [],
        crossedHints: [],
        deferredTasks: [
          { ...taskFixture, listed: false, deferral: taskDeferralFixture },
        ],
        summary: { ...emptySummary, openCount: 0, taskDeferredCount: 1 },
      }),
    ),
    '/zu-erledigen#aufgabe-31',
  )
  expect(
    await screen.findByText(
      'Nichts zu bezahlen, außer dem Zurückgestellten unten.',
    ),
  ).toBeVisible()
  expect(container.querySelector('img[src*="nothing-to-pay"]')).toBeNull()
  const section = within(screen.getByRole('region', { name: 'Zurückgestellt' }))
  expect(section.getByText('1 Aufgabe')).toBeVisible()
  expect(
    section.getByRole('listitem', { name: 'Widerspruch einlegen' }),
  ).toHaveFocus()
  const summary = within(screen.getByRole('region', { name: 'Übersicht' }))
  const tile = summary.getByText('Zurückgestellt').parentElement
  expect(tile).toHaveTextContent(/^Zurückgestellt1 Aufgabe$/u)
  // Without payments put off, the count of tasks is the tile's main value.
  expect(summary.getByText('1 Aufgabe').tagName).toBe('STRONG')
  expect(summary.getByText('Aufgaben: 0')).toBeVisible()
})

it.each([
  [
    'frist',
    'Aufgabe bis 29.11.2026 zurückgestellt. 1 Aufgabe kommt wegen der Frist schon 3 Tage vor Fristende wieder.',
    'Kommt zurück am 24.11.2026 (3 Tage vor der Frist; gewählt war 29.11.2026)',
  ],
  [
    'termin',
    'Aufgabe bis 29.11.2026 zurückgestellt. 1 Aufgabe kommt wegen des Termins schon 3 Tage vor dem Termin wieder.',
    'Kommt zurück am 24.11.2026 (3 Tage vor dem Termin; gewählt war 29.11.2026)',
  ],
] as const)(
  'shows the %s return message and undoes the task deferral',
  async (kind, message, returnDate) => {
    localStorage.clear()
    const user = userEvent.setup()
    const open = { ...taskFixture, kind, dueOn: '2026-11-27' }
    let isDeferred = false
    const fetchMock = vi.fn<typeof fetch>(async (path, init) => {
      if (path === '/api/payments/defer-choices')
        return Response.json(deferChoices)
      if (path === '/api/tasks/defer' && init?.method === 'POST') {
        isDeferred = true
        return Response.json({
          ids: [31],
          deferredAt: '2026-11-22 11:00:00.000',
          backBeforeDeadline: [31],
        })
      }
      if (path === '/api/tasks/undefer' && init?.method === 'POST') {
        isDeferred = false
        return Response.json({ ids: [31] })
      }
      if (path === '/api/payments')
        return Response.json({
          items: [],
          deferred: [],
          tasks: isDeferred ? [] : [open],
          agenda: isDeferred ? [] : [{ type: 'task', id: 31 }],
          crossedHints: [],
          deferredTasks: isDeferred
            ? [
                {
                  ...open,
                  listed: false,
                  deferral: {
                    ...taskDeferralFixture,
                    until: '2026-11-29',
                    returnsOn: '2026-11-24',
                    deferredAt: '2026-11-22 11:00:00.000',
                  },
                },
              ]
            : [],
          senders: [],
          summary: {
            ...emptySummary,
            openCount: 0,
            taskCount: isDeferred ? 0 : 1,
            taskDeferredCount: isDeferred ? 1 : 0,
          },
        })
      return Response.json({ message: 'Unerwartete Anfrage.' }, { status: 404 })
    })
    renderPayments(fetchMock)
    const agenda = within(screen.getByRole('region', { name: 'Zahlungen' }))
    const row = { name: 'Widerspruch einlegen' }
    await user.click(
      await agenda.findByRole('button', {
        name: 'Zurückstellen: Widerspruch einlegen',
      }),
    )
    const dialog = within(
      screen.getByRole('dialog', { name: 'Aufgabe zurückstellen' }),
    )
    await dialog.findByRole('radio', { name: 'Eine Woche (bis 29.11.2026)' })
    await user.click(dialog.getByRole('button', { name: 'Zurückstellen' }))
    expect(await screen.findByText(message)).toBeVisible()
    expect(agenda.queryByRole('listitem', row)).not.toBeInTheDocument()
    const section = within(
      screen.getByRole('region', { name: 'Zurückgestellt' }),
    )
    expect(section.getByRole('listitem', row)).toBeVisible()
    expect(await section.findByText(returnDate)).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Rückgängig' }))
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/tasks/undefer',
      expect.objectContaining({
        method: 'POST',
        body: '{"ids":[31],"deferredAt":"2026-11-22 11:00:00.000","undo":true}',
      }),
    )
    expect(
      await screen.findByText('Das Zurückstellen ist rückgängig gemacht.'),
    ).toBeVisible()
    expect(agenda.getByRole('listitem', row)).toBeVisible()
    expect(
      screen.queryByRole('region', { name: 'Zurückgestellt' }),
    ).not.toBeInTheDocument()
  },
)

it('shows deferred payments in server order without checkboxes and lets you lift a deferral', async () => {
  localStorage.clear()
  const user = userEvent.setup()
  const earlyReturn: PaymentListItem = {
    ...deferredPayment,
    id: 102,
    recipient: 'Wasserverband Muster',
    amountCents: 25000,
    payableCents: 25000,
    dueDate: '2026-12-10',
    deferral: {
      paymentId: 102,
      state: 'zurueckgestellt',
      until: '2027-01-15',
      returnsOn: '2026-12-07',
      deferredAt: '2026-11-22 10:30:00.000',
      deadlineCleared: false,
      deferredBy: null,
      newLetter: null,
    },
  }
  let removed = false
  const fetchMock = vi.fn<typeof fetch>(async (path, init) => {
    if (path === '/api/payments/defer-choices')
      return Response.json(deferChoices)
    if (path === '/api/payments/undefer' && init?.method === 'POST') {
      removed = true
      return Response.json({ ids: [101] })
    }
    if (path === '/api/payments' || path === '/api/payments?ansicht=erledigt') {
      const open = removed ? [{ ...deferredPayment, deferral: null }] : []
      const settled = path === '/api/payments?ansicht=erledigt'
      return Response.json({
        items: settled ? [] : open,
        crossedHints: [],
        deferredTasks: [],
        deferred: settled
          ? []
          : removed
            ? [earlyReturn]
            : [deferredPayment, earlyReturn],
        summary: {
          ...emptySummary,
          openCount: removed ? 1 : 0,
          deferredCount: removed ? 1 : 2,
          deferredTotals: [
            { currency: 'EUR', amountCents: removed ? 25000 : 32770 },
          ],
        },
        senders: [],
        tasks: [],
        agenda: settled ? [] : paymentAgenda(open),
      })
    }
    return Response.json({ message: 'Unerwartete Anfrage.' }, { status: 404 })
  })
  renderPayments(fetchMock)

  const section = within(
    await screen.findByRole('region', { name: 'Zurückgestellt' }),
  )
  expect(section.getByRole('heading', { name: 'Zurückgestellt' })).toBeVisible()
  expect(section.getByText('2 Zahlungen, zusammen 327,70 €')).toBeVisible()
  expect(
    screen.getByText('Nichts zu bezahlen, außer dem Zurückgestellten unten.'),
  ).toBeVisible()
  const summary = within(screen.getByRole('region', { name: 'Übersicht' }))
  expect(summary.getByText('Zurückgestellt')).toBeVisible()
  expect(summary.getByText('327,70 €')).toBeVisible()
  expect(summary.getByText('2 Zahlungen')).toBeVisible()
  expect(section.queryByRole('checkbox')).not.toBeInTheDocument()
  const [first, second] = section
    .getAllByRole('listitem')
    .map((row) => within(row))
  expect(first!.getByText('Kommt zurück am 01.12.2026')).toBeVisible()
  expect(first!.getByText('Frist ist geklärt')).toBeVisible()
  expect(
    await second!.findByText(
      'Kommt zurück am 07.12.2026 (3 Tage vor der Frist; gewählt war 15.01.2027)',
    ),
  ).toBeVisible()
  await user.click(
    first!.getByRole('button', { name: 'Zurückstellen aufheben' }),
  )

  expect(fetchMock).toHaveBeenCalledWith(
    '/api/payments/undefer',
    expect.objectContaining({
      method: 'POST',
      body: '{"ids":[101],"deferredAt":"2026-11-22 10:15:00.000","undo":false}',
    }),
  )
  expect(
    await screen.findByText('Die Zahlung ist wieder in der Liste.'),
  ).toBeVisible()
  expect(
    screen.queryByRole('group', { name: 'Ausgewählte Zahlungen' }),
  ).not.toBeInTheDocument()
  await user.click(
    await screen.findByRole('checkbox', { name: 'Alle sichtbaren auswählen' }),
  )
  expect(
    within(screen.getByRole('group', { name: 'Auswahl' })).getByText(
      '1 Zahlung ausgewählt, 77,70 €',
    ),
  ).toBeVisible()
  const bottom = within(
    screen.getByRole('group', { name: 'Ausgewählte Zahlungen' }),
  )
  expect(bottom.getByRole('button', { name: 'Bezahlt …' })).toBeEnabled()
  expect(
    bottom.getByRole('button', { name: 'Nicht zu bezahlen …' }),
  ).toBeEnabled()
  expect(bottom.getByRole('button', { name: 'Zurückstellen …' })).toBeEnabled()
  await user.click(screen.getByRole('button', { name: 'Erledigt' }))
  expect(
    screen.queryByRole('region', { name: 'Zurückgestellt' }),
  ).not.toBeInTheDocument()
})

it.each([
  {
    backBeforeDeadline: [],
    message: '5 Zahlungen bis 29.11.2026 zurückgestellt.',
  },
  {
    backBeforeDeadline: [1],
    message:
      '5 Zahlungen bis 29.11.2026 zurückgestellt. 1 Zahlung kommt wegen der Frist schon 3 Tage vor Fristende wieder.',
  },
  {
    backBeforeDeadline: [1, 2],
    message:
      '5 Zahlungen bis 29.11.2026 zurückgestellt. 2 Zahlungen kommen wegen der Frist schon 3 Tage vor Fristende wieder.',
  },
])(
  'can undo a batch after showing "$message"',
  async ({ backBeforeDeadline, message }) => {
    localStorage.clear()
    const user = userEvent.setup()
    const payments = [1000, 2000, 3000, 4000, 5050].map(
      (amountCents, index): PaymentListItem => ({
        ...oldPayment,
        id: index + 1,
        status: 'offen',
        amountCents,
        payableCents: amountCents,
        recipient: `Empfänger ${index + 1}`,
        dueDate:
          index < backBeforeDeadline.length ? '2026-11-27' : '2027-03-01',
      }),
    )
    let deferred = false
    const fetchMock = vi.fn<typeof fetch>(async (path, init) => {
      if (path === '/api/payments/defer-choices')
        return Response.json(deferChoices)
      if (path === '/api/payments/defer' && init?.method === 'POST') {
        deferred = true
        return Response.json({
          ids: [1, 2, 3, 4, 5],
          deferredAt: '2026-11-22 11:00:00.000',
          backBeforeDeadline,
        })
      }
      if (path === '/api/payments/undefer' && init?.method === 'POST') {
        deferred = false
        return Response.json({ ids: [1, 2, 3, 4, 5] })
      }
      if (path === '/api/payments') {
        const items = deferred ? [] : payments
        return Response.json({
          items,
          crossedHints: [],
          deferredTasks: [],
          deferred: deferred
            ? payments.map((payment) => ({
                ...payment,
                deferral: {
                  paymentId: payment.id,
                  state: 'zurueckgestellt',
                  returnsOn: backBeforeDeadline.includes(payment.id)
                    ? '2026-11-24'
                    : '2026-11-29',
                  until: '2026-11-29',
                  deferredAt: '2026-11-22 11:00:00.000',
                  deadlineCleared: false,
                  deferredBy: null,
                  newLetter: null,
                },
              }))
            : [],
          summary: {
            ...emptySummary,
            openCount: items.length,
            deferredCount: deferred ? 5 : 0,
            deferredTotals: deferred
              ? [{ currency: 'EUR', amountCents: 15050 }]
              : [],
          },
          senders: [],
          tasks: [],
          agenda: paymentAgenda(items),
        })
      }
      return Response.json({ message: 'Unerwartete Anfrage.' }, { status: 404 })
    })
    renderPayments(fetchMock)

    const all = await screen.findByRole('checkbox', {
      name: 'Alle sichtbaren auswählen',
    })
    const defer = within(
      screen.getByRole('group', { name: 'Auswahl' }),
    ).getByRole('button', { name: 'Zurückstellen …' })
    expect(defer).toBeDisabled()
    await user.click(all)
    await user.click(defer)
    const dialog = within(
      screen.getByRole('dialog', { name: '5 Zahlungen zurückstellen' }),
    )
    await dialog.findByRole('radio', { name: 'Eine Woche (bis 29.11.2026)' })
    await user.click(dialog.getByRole('button', { name: 'Zurückstellen' }))
    expect(await screen.findByText(message)).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Rückgängig' }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/payments/undefer',
      expect.objectContaining({
        method: 'POST',
        body: '{"ids":[1,2,3,4,5],"deferredAt":"2026-11-22 11:00:00.000","undo":true}',
      }),
    )
    expect(
      await screen.findByText('5 Zahlungen sind wieder in der Liste.'),
    ).toBeVisible()
    expect(
      await screen.findByRole('checkbox', {
        name: 'Alle sichtbaren auswählen',
      }),
    ).not.toBeChecked()
  },
)

it('explains why deferrals ended and links to the new letter of an earlier payment', async () => {
  localStorage.clear()
  const items: PaymentListItem[] = [
    {
      ...datedPayments[0]!,
      deferral: {
        paymentId: 80,
        state: 'neuer-brief',
        until: '2027-01-15',
        returnsOn: '2027-01-15',
        deferredAt: '2026-11-22 11:00:00.000',
        deadlineCleared: false,
        deferredBy: null,
        newLetter: { documentId: 42, arrivedAt: '2026-11-24T08:00:00.000Z' },
      },
    },
    ...['2026-12-10', null].map((dueDate, index): PaymentListItem => ({
      ...datedPayments[1]!,
      id: 92 + index,
      dueDate,
      deferral: {
        paymentId: 92 + index,
        state: 'frist',
        until: '2027-01-15',
        returnsOn: '2026-12-07',
        deferredAt: '2026-11-22 11:00:00.000',
        deadlineCleared: false,
        deferredBy: null,
        newLetter: null,
      },
    })),
  ]
  renderPayments(
    vi.fn<typeof fetch>(async () =>
      Response.json({
        items,
        crossedHints: [],
        deferredTasks: [],
        deferred: [],
        summary: emptySummary,
        senders: [],
        tasks: [],
        agenda: paymentAgenda(items),
      }),
    ),
  )

  expect(
    await screen.findByText(
      'War bis 15.01.2027 zurückgestellt. Am 24.11.2026 kam ein neuer Brief im Vorgang.',
    ),
  ).toBeVisible()
  expect(screen.getByRole('link', { name: 'Brief ansehen' })).toHaveAttribute(
    'href',
    '/ablage/42',
  )
  expect(
    screen.getByText(
      'War bis 15.01.2027 zurückgestellt. Wegen der Frist am 10.12.2026 ist sie wieder da.',
    ),
  ).toBeVisible()
  expect(
    screen.getByText(
      'War bis 15.01.2027 zurückgestellt. Wegen der Frist ist sie wieder da.',
    ),
  ).toBeVisible()
})

it('lifts and undoes a deferral in the payment detail while keeping the GiroCode available', async () => {
  const user = userEvent.setup()
  const payment: PaymentDetail = {
    ...deferredPayment,
    principalCents: null,
    iban: 'DE36000000000000000000',
    invalidIban: null,
    referenceText: 'RE-12',
    uncertain: [],
    origin: 'ai',
    userFields: [],
    letterInvoiceNumber: null,
    crossedHint: null,
    crossedOpened: false,
    creditor: null,
  }
  let deferral = payment.deferral
  const fetchMock = vi.fn<typeof fetch>(async (path, init) => {
    if (path === '/api/payments/101')
      return Response.json({ ...payment, deferral })
    if (path === '/api/payments/101/history')
      return Response.json({
        entries: [],
        letters: [],
        defaultDocumentId: null,
      })
    if (path === '/api/payments/defer-choices')
      return Response.json(deferChoices)
    if (path === '/api/payments/defer' && init?.method === 'POST') {
      deferral = {
        ...payment.deferral!,
        until: '2026-11-29',
        returnsOn: '2026-11-29',
        deferredAt: '2026-11-22 11:00:00.000',
        deadlineCleared: false,
      }
      return Response.json({
        ids: [101],
        deferredAt: '2026-11-22 11:00:00.000',
        backBeforeDeadline: [],
      })
    }
    if (path === '/api/payments/undefer' && init?.method === 'POST') {
      deferral = null
      return Response.json({ ids: [101] })
    }
    return Response.json({ message: 'Unerwartete Anfrage.' }, { status: 404 })
  })
  vi.stubGlobal('fetch', fetchMock)
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <SaveNoticeProvider>
        <MemoryRouter initialEntries={['/zu-erledigen/101']}>
          <Routes>
            <Route path="/zu-erledigen/:id" element={<PaymentPage />} />
          </Routes>
        </MemoryRouter>
      </SaveNoticeProvider>
    </QueryClientProvider>,
  )

  expect(await screen.findByText('Zurückgestellt bis 01.12.2026')).toBeVisible()
  expect(screen.getByText('von Konto Muster')).toBeVisible()
  expect(
    screen.getByRole('button', { name: 'Zurückstellen ändern …' }),
  ).toBeEnabled()
  const giroCode = within(screen.getByRole('region', { name: 'GiroCode' }))
  expect(
    giroCode.getByRole('img', { name: 'GiroCode für die Banking-App' }),
  ).toBeVisible()
  await user.click(
    screen.getByRole('button', { name: 'Zurückstellen aufheben' }),
  )
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/payments/undefer',
    expect.objectContaining({
      method: 'POST',
      body: '{"ids":[101],"deferredAt":"2026-11-22 10:15:00.000","undo":false}',
    }),
  )
  expect(
    await screen.findByText('Die Zahlung ist wieder in der Liste.'),
  ).toBeVisible()
  await user.click(
    await screen.findByRole('button', { name: 'Zurückstellen …' }),
  )
  await screen.findByRole('radio', { name: 'Eine Woche (bis 29.11.2026)' })
  await user.click(screen.getByRole('button', { name: 'Zurückstellen' }))
  expect(
    await screen.findByText('Zahlung bis 29.11.2026 zurückgestellt.'),
  ).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Rückgängig' }))
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/payments/undefer',
    expect.objectContaining({
      method: 'POST',
      body: '{"ids":[101],"deferredAt":"2026-11-22 11:00:00.000","undo":true}',
    }),
  )
  expect(
    await screen.findByRole('button', { name: 'Zurückstellen …' }),
  ).toBeVisible()
})

it('only lifts one deferral when clicked twice and shows the success in the save notice', async () => {
  localStorage.clear()
  const response = Promise.withResolvers<Response>()
  const user = userEvent.setup()
  const fetchMock = vi.fn<typeof fetch>(async (path, init) => {
    if (path === '/api/payments/undefer' && init?.method === 'POST')
      return response.promise
    return Response.json({
      items: [],
      summary: { ...emptySummary, deferredCount: 2 },
      senders: [],
      crossedHints: [],
      deferred: [deferredPayment, { ...deferredPayment, id: 102 }],
      deferredTasks: [],
      tasks: [],
      agenda: [],
    })
  })
  renderPayments(fetchMock)
  const deferred = within(
    await screen.findByRole('region', { name: 'Zurückgestellt' }),
  )
  const [first, second] = deferred.getAllByRole('button', {
    name: 'Zurückstellen aufheben',
  })
  act(() => {
    fireEvent.click(first!)
    fireEvent.click(first!)
  })

  await waitFor(() => expect(first).toHaveAttribute('aria-busy', 'true'))
  expect(first).toBeDisabled()
  expect(second).toBeDisabled()
  expect(second).not.toHaveAttribute('aria-busy')
  expect(deferred.getByText('Wird aufgehoben …')).toHaveAttribute(
    'aria-live',
    'polite',
  )
  await user.click(first!)
  await user.click(second!)
  const requests = fetchMock.mock.calls.filter(
    ([path]) => path === '/api/payments/undefer',
  )
  expect(requests).toEqual([
    [
      '/api/payments/undefer',
      expect.objectContaining({
        method: 'POST',
        body: '{"ids":[101],"deferredAt":"2026-11-22 10:15:00.000","undo":false}',
      }),
    ],
  ])

  response.resolve(Response.json({ ids: [101] }))
  const notice = await screen.findByText(
    'Die Zahlung ist wieder in der Liste.',
    { exact: true },
  )
  expect(notice).toBeVisible()
  expect(notice.closest('[aria-live="polite"]')).not.toBeNull()
  expect(screen.getByRole('main')).not.toContainElement(notice)
})
