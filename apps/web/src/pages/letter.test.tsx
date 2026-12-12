import '@testing-library/jest-dom/vitest'
import type {
  AiSettings,
  ContractDetail,
  ContractSummary,
  DocumentDetail,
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
import { FilingResult } from '@/components/file-letter-dialog'
import { SaveNoticeProvider } from '@/components/save-notice'
import { setLanguage } from '@/lib/i18n'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import {
  createMemoryRouter,
  MemoryRouter,
  Route,
  RouterProvider,
  Routes,
} from 'react-router'
import { setServerTimeZone } from '@/lib/calendar'
import { contractQuery } from '@/lib/contracts'
import { documentQuery } from '@/lib/documents'
import { documentDefaults } from '@/test-fixtures/documents'
import { taskDeferralFixture, taskFixture } from '@/test-fixtures/tasks'
import { FilingPage } from './filing'
import { ContractPage } from './contract'
import { DetailsForm, LetterPage, StatusPanel, useLetterWrites } from './letter'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const pending: DocumentDetail = {
  ...documentDefaults(),
  id: 7,
  analysisRevision: 7,
  letterDate: null,
  letterDateState: 'eingang',
  receivedAt: '2026-11-22 08:00:00',
  docType: null,
  sender: null,
  summary: null,
  originalFileName: 'scan-0001.pdf',
  source: 'scan',
  status: 'in-arbeit',
  ocrStatus: 'complete',
  analysisStatus: 'pending',
  sentToProvider: false,
  hasPdf: true,
  pageCount: 1,
}

const analyzed: DocumentDetail = {
  ...pending,
  status: 'fertig',
  analysisStatus: 'complete',
  sentToProvider: true,
  letterDate: '2026-11-03',
  docType: 'rechnung',
  sender: { id: 3, name: 'Erfundene Energie AG' },
  summary: 'Jahresabrechnung Strom',
}

const protectedLetter: DocumentDetail = {
  ...pending,
  status: 'fehler',
  analysisStatus: 'error',
  analysisErrorDetails: {
    code: 'file_protected',
    automatic: true,
    sentBefore: false,
  },
  analysisError:
    'Dieses PDF ist digital unterschrieben oder gegen Änderungen geschützt. PostFuchs schickt es deshalb nicht an die KI. Text und Seiten kannst du trotzdem ansehen und durchsuchen. Trag die Angaben von Hand ein und leg den Brief mit „Ohne Analyse ablegen“ ab.',
  canRetry: true,
  canFileWithoutAnalysis: true,
}

const filedLetter: DocumentDetail = {
  ...protectedLetter,
  status: 'fertig',
  analysisStatus: 'skipped',
  analysisError: null,
  analysisErrorDetails: null,
  canRetry: false,
  canFileWithoutAnalysis: false,
  filedWithoutAnalysis: true,
}

function renderPaymentLetter(
  letter: DocumentDetail = analyzed,
  save = () => Response.json({ id: 91 }, { status: 201 }),
) {
  return renderLetterOnPage(letter, (path, init) => {
    if (path === '/api/documents/7/payment' && init?.method === 'POST')
      return save()
  })
}

function renderLetterOnPage(
  letter: DocumentDetail,
  respond?: (
    path: string,
    init?: RequestInit,
  ) => Response | Promise<Response> | undefined,
  initialEntries = ['/ablage/7'],
) {
  const fetchMock = vi.fn<typeof fetch>(async (path, init) => {
    const response = respond?.(String(path), init)
    if (response) return response
    if (path === '/api/documents/7') return Response.json(letter)
    if (path === '/api/documents/case-choices')
      return Response.json({ cases: [] })
    if (path === '/api/settings/ai') return Response.json(withKey)
    if (path === '/api/documents/filters')
      return Response.json({ senders: [], tags: [], years: [], cases: [] })
    return Response.json({ message: 'Unerwartete Anfrage.' }, { status: 404 })
  })
  vi.stubGlobal('fetch', fetchMock)
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const router = createMemoryRouter(
    [
      { path: '/ablage/:id', element: <LetterPage /> },
      { path: '/ablage', element: <h1>Ablage</h1> },
    ],
    { initialEntries },
  )
  render(
    <QueryClientProvider client={client}>
      <SaveNoticeProvider>
        <RouterProvider router={router} />
      </SaveNoticeProvider>
    </QueryClientProvider>,
  )
  return { user: userEvent.setup(), fetchMock, client, router }
}

async function expectSaveNotice(text: string) {
  const notice = await screen.findByText(text)
  expect(notice.closest('[aria-live="polite"]')).toBeVisible()
  return notice
}

async function expectSaveError(text: string) {
  const alert = (await screen.findByText(text)).closest('[role="alert"]')
  expect(alert).toBeVisible()
  expect(alert?.parentElement).toContainElement(
    screen.getByRole('button', { name: 'Meldung schließen' }),
  )
}

it('gives each letter section and the details form a unique accessible name', async () => {
  renderLetterOnPage(analyzed)
  await screen.findByRole('heading', { name: 'Angaben' })

  for (const name of [
    'Status',
    'Dokument',
    'Zahlungen',
    'Aufgaben',
    'Ordner',
    'Schlagworte',
    'Vorgang',
    'Verlauf',
    'Verträge',
  ]) {
    const regions = screen.getAllByRole('region', { name })
    expect(regions).toHaveLength(1)
    expect(
      within(regions[0]!).getByRole('heading', { name, level: 2 }),
    ).toBeVisible()
  }
  expect(screen.getAllByRole('form', { name: 'Angaben' })).toHaveLength(1)
  const tasks = within(screen.getByRole('region', { name: 'Aufgaben' }))
  expect(tasks.getByText('Noch keine Aufgaben.')).toBeVisible()
  expect(tasks.getByRole('button', { name: 'Aufgabe anlegen' })).toBeVisible()
})

it('puts payments and tasks before the document and status after it in the DOM', async () => {
  renderLetterOnPage(analyzed)
  const preview = await screen.findByRole('region', { name: 'Dokument' })
  const payments = screen.getByRole('region', { name: 'Zahlungen' })
  const tasks = screen.getByRole('region', { name: 'Aufgaben' })
  const status = screen.getByRole('region', { name: 'Status' })

  expect(payments).toAppearBefore(tasks)
  expect(tasks).toAppearBefore(preview)
  expect(preview).toAppearBefore(status)
})

it('shows a save notice when detaching the letter from a contract', async () => {
  vi.stubGlobal('innerHeight', 800)
  const { user, fetchMock } = renderLetterOnPage(
    {
      ...analyzed,
      contracts: [
        {
          id: 12,
          category: 'energie',
          title: 'Probetarif',
          providerName: 'Fiktives Pegelwerk',
          endedOn: null,
        },
      ],
    },
    (path, init) => {
      if (path === '/api/documents/7/contracts/12' && init?.method === 'DELETE')
        return Response.json(analyzed)
    },
  )
  const card = await screen.findByRole('region', { name: 'Verträge' })
  vi.spyOn(card, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 650, 400, 100),
  )
  const contracts = within(card)
  const detach = contracts.getByRole('button', {
    name: 'Vom Vertrag Probetarif lösen',
  })
  await user.click(detach)

  expect(fetchMock).toHaveBeenCalledWith(
    '/api/documents/7/contracts/12',
    expect.objectContaining({ method: 'DELETE' }),
  )
  const notice = await expectSaveNotice('Vom Vertrag gelöst.')
  expect(notice.closest('[data-position]')).toHaveAttribute(
    'data-position',
    'top',
  )
  expect(contracts.queryByText('Vom Vertrag gelöst.')).not.toBeInTheDocument()
  expect(detach).not.toBeInTheDocument()
  expect(contracts.getByText('Keinem Vertrag zugeordnet.')).toBeVisible()
})

it.each([
  ['2026-11-21', 'Erledigt am 21.11.2026'],
  [null, 'Erledigt'],
] as const)(
  'shows the completion badge on the letter for %s',
  async (doneOn, text) => {
    renderLetterOnPage({ ...analyzed, letterState: { kind: 'done', doneOn } })
    expect(await screen.findByText(text, { exact: true })).toBeVisible()
  },
)

it('shows the payment link on the letter and the task link on a related letter', async () => {
  renderLetterOnPage({
    ...analyzed,
    letterState: {
      kind: 'payment_open',
      paymentId: 19,
      deferredUntil: '2027-01-15',
    },
    case: {
      id: 2,
      title: 'Pappdrachen',
      status: 'offen',
      documentCount: 2,
      documents: [
        {
          id: 12,
          letterDate: '2026-11-01',
          receivedAt: '2026-11-02 08:00:00',
          docType: 'info',
          senderName: 'Faltstern-Büro',
          summary: null,
          letterState: {
            kind: 'task_open',
            taskId: 77,
            taskDocumentId: 12,
            deferredUntil: null,
          },
        },
      ],
    },
  })
  expect(
    await screen.findByRole('link', {
      name: 'Zahlung offen · zurückgestellt bis 15.01.2027',
    }),
  ).toHaveAttribute('href', '/zu-erledigen/19')
  const related = within(
    screen.getByRole('list', { name: 'Weitere Briefe im Vorgang' }),
  )
  expect(related.getByRole('link', { name: 'Aufgabe offen' })).toHaveAttribute(
    'href',
    '/ablage/12#aufgabe-77',
  )
})

async function addPayment(
  user: ReturnType<typeof userEvent.setup>,
  amount: string,
) {
  await user.click(
    await screen.findByRole('button', { name: 'Zahlung hinzufügen' }),
  )
  const dialog = within(
    screen.getByRole('dialog', { name: 'Zahlung hinzufügen' }),
  )
  await user.type(dialog.getByLabelText('Betrag', { exact: true }), amount)
  await user.type(
    dialog.getByLabelText('Empfänger'),
    'Stadtwerke Beispielstadt',
  )
  return dialog
}

function setWideScreen(matches: boolean) {
  vi.stubGlobal('matchMedia', () => ({
    matches,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }))
}

it.each([true, false])(
  'lets the user compare a new payment with the letter (wide screen: %s)',
  async (wide) => {
    setWideScreen(wide)
    const { user, fetchMock } = renderPaymentLetter()
    await user.click(
      await screen.findByRole('button', { name: 'Zahlung hinzufügen' }),
    )
    const dialog = within(
      screen.getByRole('dialog', { name: 'Zahlung hinzufügen' }),
    )
    const amount = dialog.getByLabelText('Betrag', { exact: true })
    expect(amount).toHaveFocus()
    expect(
      fetchMock.mock.calls.filter(([path]) => path === '/api/documents/7'),
    ).toHaveLength(1)

    if (wide) {
      expect(dialog.getByRole('img', { name: 'Seite 1' })).toBeVisible()
      expect(
        dialog.queryByTitle('PDF: Rechnung von Erfundene Energie AG'),
      ).toBeNull()
      expect(dialog.queryByRole('button', { name: 'Brief' })).toBeNull()
      return
    }

    const form = dialog.getByRole('button', { name: 'Formular' })
    expect(form).toHaveAttribute('aria-pressed', 'true')
    await user.type(amount, '123,45')
    await user.click(dialog.getByRole('button', { name: 'Brief' }))
    expect(dialog.getByRole('img', { name: 'Seite 1' })).toBeVisible()
    expect(amount).not.toBeVisible()
    await user.click(form)
    expect(amount).toBeVisible()
    expect(amount).toHaveValue('123,45')
  },
)

it('leaves the new payment form usable when the letter has no PDF', async () => {
  setWideScreen(true)
  const { user } = renderPaymentLetter({
    ...analyzed,
    hasPdf: false,
    pageCount: null,
  })
  const dialog = await addPayment(user, '123,45')
  expect(
    dialog.getByText('Zu diesem Brief gibt es keine PDF-Datei zum Anzeigen.'),
  ).toBeVisible()
  expect(dialog.getByLabelText('Betrag', { exact: true })).toHaveValue('123,45')
  expect(dialog.getByRole('button', { name: 'Speichern' })).toBeEnabled()
})

it.each([
  [1, 'Kosten der Analyse (geschätzt): 0,04 $'],
  [2, 'Kosten der Analyse (geschätzt): 0,04 $, 2 Analysen'],
])('shows the estimated cost for %i analysis runs', async (runs, text) => {
  renderPaymentLetter({
    ...analyzed,
    analysisCost: {
      knownMicroUsd: 40_000,
      unknownRuns: 0,
      runs,
      pricedRuns: 1,
    },
  })

  expect(await screen.findByText(text)).toBeVisible()
})

it.each([
  [
    { knownMicroUsd: 0, unknownRuns: 2, runs: 2, pricedRuns: 0 },
    'Kosten der Analyse (geschätzt): unbekannt (2 Analysen ohne Preis), 2 Analysen',
  ],
  [
    { knownMicroUsd: 40_000, unknownRuns: 1, runs: 2, pricedRuns: 1 },
    'Kosten der Analyse (geschätzt): mindestens 0,04 $, 1 Analyse ohne Preis, 2 Analysen',
  ],
  [
    { knownMicroUsd: 4_000, unknownRuns: 0, runs: 1, pricedRuns: 1 },
    'Kosten der Analyse (geschätzt): unter 0,01 $',
  ],
])(
  'shows an incomplete or tiny analysis cost in German',
  async (cost, text) => {
    renderPaymentLetter({ ...analyzed, analysisCost: cost })

    expect(await screen.findByText(text)).toBeVisible()
  },
)

it('shows the analysis cost and payment states in English', async () => {
  const browserLanguages = vi
    .spyOn(navigator, 'languages', 'get')
    .mockReturnValue(['en-GB'])
  onTestFinished(async () => {
    browserLanguages.mockRestore()
    await setLanguage('de')
  })
  await setLanguage('en')
  renderPaymentLetter({
    ...analyzed,
    analysisCost: {
      knownMicroUsd: 40_000,
      unknownRuns: 1,
      runs: 2,
      pricedRuns: 1,
    },
    payments: [
      {
        id: 91,
        documentId: 7,
        status: 'nicht_zu_bezahlen',
        amountCents: 4000,
        currency: 'EUR',
        recipient: 'Cloudberry Utilities',
        dueDate: null,
      },
    ],
  })

  expect(
    await screen.findByText(
      'Estimated analysis cost: at least US$0.04, 1 analysis with no known cost, 2 analyses',
    ),
  ).toBeVisible()
  expect(screen.getAllByText('No payment needed').length).toBeGreaterThan(0)
})

it('omits the cost line when the letter has no analysis cost', async () => {
  renderPaymentLetter()

  const status = within(await screen.findByRole('region', { name: 'Status' }))
  expect(status.queryByText(/^Kosten der Analyse/u)).not.toBeInTheDocument()
})

it.each([
  ['123,45', 12345],
  ['1.234,50', 123450],
])(
  'sends the amount %s in cents with a valid IBAN',
  async (amount, amountCents) => {
    const { user, fetchMock } = renderPaymentLetter()
    const dialog = await addPayment(user, amount)
    await user.type(
      dialog.getByLabelText('IBAN'),
      'DE89 3704 0044 0532 0130 00',
    )
    await user.click(dialog.getByRole('button', { name: 'Speichern' }))

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/documents/7/payment',
        expect.objectContaining({ method: 'POST' }),
      ),
    )
    const request = fetchMock.mock.calls.find(
      ([path]) => path === '/api/documents/7/payment',
    )
    expect(JSON.parse(String(request?.[1]?.body))).toEqual({
      amountCents,
      principalCents: null,
      currency: 'EUR',
      recipient: 'Stadtwerke Beispielstadt',
      iban: 'DE89 3704 0044 0532 0130 00',
      referenceText: null,
      dueDate: null,
      invoiceNumber: null,
      open: false,
    })
  },
)

it('shows an invalid IBAN immediately and does not submit the form', async () => {
  const { user, fetchMock } = renderPaymentLetter()
  const dialog = await addPayment(user, '123,45')
  await user.type(dialog.getByLabelText('IBAN'), 'DE89 3704 0044 0532 0130 01')
  expect(dialog.getByRole('alert')).toHaveTextContent(
    'Die IBAN stimmt nicht: Länge oder Prüfziffer passen nicht.',
  )
  const save = dialog.getByRole('button', { name: 'Speichern' })
  expect(save).toBeDisabled()
  await user.click(save)
  expect(
    fetchMock.mock.calls.some(([path]) => path === '/api/documents/7/payment'),
  ).toBe(false)
})

it('shows the server message when the letter already has a payment', async () => {
  const { user } = renderPaymentLetter(analyzed, () =>
    Response.json(
      {
        message:
          'Dieser Brief hat schon eine Zahlung. Korrigiere sie, statt eine zweite anzulegen.',
      },
      { status: 409 },
    ),
  )
  const dialog = await addPayment(user, '123,45')
  await user.click(dialog.getByRole('button', { name: 'Speichern' }))
  expect(await dialog.findByRole('alert')).toHaveTextContent(
    'Dieser Brief hat schon eine Zahlung. Korrigiere sie, statt eine zweite anzulegen.',
  )
})

it('offers to correct the letter’s own payment', async () => {
  renderPaymentLetter({
    ...analyzed,
    payments: [
      {
        id: 91,
        documentId: 7,
        status: 'offen',
        amountCents: 4000,
        currency: 'EUR',
        recipient: 'Stadtwerke Beispielstadt',
        dueDate: null,
      },
    ],
  })
  const panel = within(await screen.findByRole('region', { name: 'Zahlungen' }))
  expect(
    panel.queryByRole('button', { name: 'Zahlung hinzufügen' }),
  ).not.toBeInTheDocument()
  expect(panel.getByRole('link', { name: 'Korrigieren' })).toHaveAttribute(
    'href',
    '/zu-erledigen/91?korrigieren=1',
  )
})

it('explains that the user can add a payment after removing the detected one', async () => {
  renderPaymentLetter({ ...analyzed, paymentDismissed: true })
  const panel = within(await screen.findByRole('region', { name: 'Zahlungen' }))
  expect(
    panel.getByText(
      'Du hast die Zahlung dieses Briefs entfernt. PostFuchs erkennt für diesen Brief keine Zahlung mehr; du kannst selbst eine anlegen.',
    ),
  ).toBeVisible()
  expect(
    panel.getByRole('button', { name: 'Zahlung hinzufügen' }),
  ).toBeEnabled()
})

it('toggles Altbestand on a private letter and keeps drafted details', async () => {
  const letter = {
    ...analyzed,
    source: 'privat',
    analysisStatus: 'skipped',
  } as const
  const mark = Promise.withResolvers<Response>()
  const { user, fetchMock } = renderLetterOnPage(letter, (path, init) => {
    if (path === '/api/documents/7/legacy' && init?.method === 'PUT')
      return init.body === '{"legacy":true}'
        ? mark.promise
        : Response.json({ ...letter, legacy: false })
  })
  const legacy = await screen.findByRole('checkbox', { name: 'Altbestand' })
  const status = within(screen.getByRole('region', { name: 'Status' }))
  const explanation =
    'Zahlungen aus dem Altbestand gelten als erledigt, solange du sie nicht öffnest.'
  expect(legacy).toHaveAccessibleDescription(explanation)
  expect(status.getByText(explanation)).toBeVisible()

  const summary = screen.getByLabelText('Kurzfassung')
  await user.clear(summary)
  await user.type(summary, 'Neue Kurzfassung')
  await user.click(legacy)
  expect(legacy).toBeChecked()
  expect(legacy).toBeEnabled()
  expect(legacy).toHaveAttribute('aria-disabled', 'true')
  expect(legacy).toHaveAttribute('aria-busy', 'true')
  expect(legacy).toHaveFocus()
  await user.click(legacy)
  expect(legacy).toBeChecked()
  expect(letterWrites(fetchMock)).toEqual([
    ['/api/documents/7/legacy', 'PUT', '{"legacy":true}'],
  ])

  mark.resolve(Response.json({ ...letter, legacy: true }))
  await expectSaveNotice('In den Altbestand gelegt.')
  expect(
    await status.findByText('Altbestand', { selector: 'span', exact: true }),
  ).toBeVisible()
  expect(status.getByText('Privat', { exact: true })).toBeVisible()
  expect(legacy).not.toHaveAttribute('aria-disabled')
  expect(summary).toHaveValue('Neue Kurzfassung')
  expect(screen.getByText('Nicht gespeichert')).toBeVisible()

  await user.click(legacy)
  await expectSaveNotice('Aus dem Altbestand genommen.')
  expect(legacy).not.toBeChecked()
  expect(legacy).toHaveAccessibleDescription(explanation)
  expect(letterWrites(fetchMock)).toEqual([
    ['/api/documents/7/legacy', 'PUT', '{"legacy":true}'],
    ['/api/documents/7/legacy', 'PUT', '{"legacy":false}'],
  ])
})

async function submitTwice(button: HTMLElement) {
  expect(button).toBeEnabled()
  const form = button.closest('form')!
  await act(async () => {
    fireEvent.submit(form)
    fireEvent.submit(form)
  })
}

function letterWrites(requests: ReturnType<typeof vi.fn<typeof fetch>>) {
  return requests.mock.calls
    .filter(([, init]) => init?.method && init.method !== 'GET')
    .map(([path, init]) => [path, init?.method, init?.body])
}

it('saves only the selected type and keeps focus while the next selection is blocked', async () => {
  const unknown = { ...analyzed, docType: null }
  const reply = Promise.withResolvers<Response>()
  const { user, fetchMock } = renderLetterOnPage(unknown, (path, init) => {
    if (path === '/api/documents/7' && init?.method === 'PATCH')
      return init.body === '{"docType":null}'
        ? Response.json(unknown)
        : reply.promise
  })
  const type = await screen.findByRole('combobox', { name: 'Typ' })
  const form = screen.getByRole('form', { name: 'Angaben' })
  expect(form).not.toContainElement(type)
  expect(type).toHaveValue('')
  type.focus()
  await user.selectOptions(type, 'Rechnung')
  expect(type).toHaveValue('rechnung')
  expect(type).toHaveFocus()
  expect(type).toBeEnabled()
  expect(type).toHaveAttribute('aria-disabled', 'true')
  expect(type).toHaveAttribute('aria-busy', 'true')

  await user.selectOptions(type, 'Mahnung')
  expect(type).toHaveValue('rechnung')
  expect(type).toHaveFocus()
  expect(letterWrites(fetchMock)).toEqual([
    ['/api/documents/7', 'PATCH', '{"docType":"rechnung"}'],
  ])
  reply.resolve(Response.json({ ...analyzed, userFields: ['doc_type'] }))
  await expectSaveNotice('Typ gespeichert.')
  expect(type).toHaveFocus()
  expect(type).not.toHaveAttribute('aria-disabled')
  expect(screen.getByText('von Hand')).toBeVisible()

  await user.selectOptions(type, 'Unbekannt')
  await waitFor(() => expect(type).not.toHaveAttribute('aria-busy'))
  expect(type).toHaveValue('')
  expect(letterWrites(fetchMock)).toEqual([
    ['/api/documents/7', 'PATCH', '{"docType":"rechnung"}'],
    ['/api/documents/7', 'PATCH', '{"docType":null}'],
  ])
})

it('preserves a draft when the type changes and sends only the edited summary', async () => {
  const { user, fetchMock } = renderLetterOnPage(analyzed, (path, init) => {
    if (path === '/api/documents/7' && init?.method === 'PATCH') {
      return init.body === '{"docType":"mahnung"}'
        ? Response.json({ ...analyzed, docType: 'mahnung' })
        : Response.json({
            ...analyzed,
            docType: 'mahnung',
            summary: 'Neue Kurzfassung',
          })
    }
  })
  const summary = await screen.findByLabelText('Kurzfassung')
  await user.clear(summary)
  await user.type(summary, 'Neue Kurzfassung')
  const type = screen.getByRole('combobox', { name: 'Typ' })
  await user.selectOptions(type, 'Mahnung')
  await expectSaveNotice('Typ gespeichert.')
  expect(type).toHaveValue('mahnung')
  expect(summary).toHaveValue('Neue Kurzfassung')
  expect(screen.getByText('Nicht gespeichert')).toHaveTextContent(
    '✎ Nicht gespeichert',
  )

  const save = screen.getByRole('button', { name: 'Speichern' })
  await user.click(save)
  await expectSaveNotice('Angaben gespeichert.')
  expect(save).toBeDisabled()
  expect(screen.queryByText('Nicht gespeichert')).not.toBeInTheDocument()
  expect(letterWrites(fetchMock)).toEqual([
    ['/api/documents/7', 'PATCH', '{"docType":"mahnung"}'],
    ['/api/documents/7', 'PATCH', '{"summary":"Neue Kurzfassung"}'],
  ])
})

it('submits details just once and preserves the draft when the server refuses', async () => {
  const reply = Promise.withResolvers<Response>()
  const { user, fetchMock } = renderLetterOnPage(analyzed, (path, init) => {
    if (path === '/api/documents/7' && init?.method === 'PATCH')
      return reply.promise
  })
  const form = await screen.findByRole('form', { name: 'Angaben' })
  const summary = within(form).getByLabelText('Kurzfassung')
  await user.clear(summary)
  await user.type(summary, 'Neue Kurzfassung')
  const date = within(form).getByLabelText('Datum')
  await user.clear(date)
  await user.type(date, '10.11.2026')
  const save = within(form).getByRole('button', { name: 'Speichern' })
  await user.dblClick(save)
  fireEvent.submit(form)
  expect(save).toBeDisabled()
  expect(save).toHaveAttribute('aria-busy', 'true')
  expect(within(form).getByText('Wird gespeichert …')).toBeInTheDocument()
  expect(summary).toBeDisabled()
  expect(letterWrites(fetchMock)).toEqual([
    [
      '/api/documents/7',
      'PATCH',
      '{"letterDate":"2026-11-10","summary":"Neue Kurzfassung"}',
    ],
  ])

  reply.resolve(
    Response.json({ message: 'Angaben wurden abgelehnt.' }, { status: 409 }),
  )
  await expectSaveError('Angaben wurden abgelehnt.')
  await waitFor(() => expect(save).toBeEnabled())
  expect(summary).toHaveValue('Neue Kurzfassung')
  expect(summary).toBeEnabled()
  expect(within(form).getByLabelText('Datum')).toHaveValue('10.11.2026')
  expect(save).toBeEnabled()
  expect(screen.getByText('Nicht gespeichert')).toBeVisible()
})

it('adds a long suggestion by its exact ID while keeping the limit for new tags', async () => {
  const name = 'W'.repeat(350)
  const { user, fetchMock } = renderLetterOnPage(analyzed, (path, init) => {
    if (path === '/api/documents/filters')
      return Response.json({
        senders: [],
        years: [],
        cases: [],
        tags: [
          { id: 21, name: 'w'.repeat(350) },
          { id: 22, name },
        ],
      })
    if (path === '/api/documents/7/tags' && init?.method === 'POST')
      return Response.json({
        ...analyzed,
        tags: [{ id: 22, name, origin: 'user' }],
      })
  })
  const field = await screen.findByLabelText('Neues Schlagwort')
  const add = screen.getByRole('button', { name: 'Hinzufügen' })
  await user.click(field)
  await user.paste('A'.repeat(101))
  expect(add).toBeDisabled()
  expect(
    screen.getByText('Neue Schlagworte dürfen höchstens 100 Zeichen haben.'),
  ).toBeVisible()
  await user.clear(field)
  await user.paste(name)
  expect(field).toHaveValue(name)
  await user.click(add)
  await expectSaveNotice('Schlagwort hinzugefügt.')
  expect(letterWrites(fetchMock)).toEqual([
    ['/api/documents/7/tags', 'POST', '{"tagId":22}'],
  ])
})

const linkedLetter: DocumentDetail = {
  ...analyzed,
  tags: [{ id: 21, name: 'Probetag', origin: 'user' }],
  folders: [
    { id: 11, name: 'Haus', color: 'blau', filedBy: 'user', rule: null },
  ],
  contracts: [
    {
      id: 12,
      category: 'energie',
      title: 'Probetarif',
      providerName: 'Fiktives Pegelwerk',
      endedOn: null,
    },
  ],
}

it('shows a conflict when the chosen tag has become a folder', async () => {
  const { user, fetchMock } = renderLetterOnPage(
    linkedLetter,
    (_path, init) => {
      if (init?.method === 'DELETE')
        return Response.json({ code: 'tag-unavailable' }, { status: 409 })
    },
  )
  const remove = await screen.findByRole('button', {
    name: 'Schlagwort Probetag entfernen',
  })
  await user.click(remove)
  await expectSaveError(
    'Dieses Schlagwort ist nicht mehr verfügbar. Wähle die Zuordnung erneut.',
  )
  expect(screen.queryByText('Schlagwort entfernt.')).toBeNull()
  expect(letterWrites(fetchMock)).toEqual([
    ['/api/documents/7/tags/21?ifKind=tag', 'DELETE', undefined],
  ])
})

it('blocks other writes while saving type and releases the shared lock after a refusal', async () => {
  const reply = Promise.withResolvers<Response>()
  const { user, fetchMock, client } = renderLetterOnPage(
    { ...linkedLetter, tasks: [taskFixture] },
    (path, init) => {
      if (path === '/api/documents/7' && init?.method === 'PATCH')
        return reply.promise
      if (path === '/api/documents/7/tags' && init?.method === 'POST')
        return Response.json(linkedLetter)
      if (path === '/api/documents/7/history')
        return Response.json({ entries: [], letters: [], defaultDocumentId: 7 })
    },
  )
  const type = await screen.findByRole('combobox', { name: 'Typ' })
  const letterHeader = within(
    screen.getByRole('heading', { level: 1 }).closest('section')!,
  )
  const addHistoryEntry = await screen.findByRole('button', {
    name: 'Eintrag hinzufügen',
  })
  await user.type(screen.getByLabelText('Neues Schlagwort'), 'Prüfung')
  await user.selectOptions(type, 'Mahnung')
  await waitFor(() => expect(client.isMutating()).toBeGreaterThan(0))

  const add = screen.getByRole('button', { name: 'Hinzufügen' })
  const remove = screen.getByRole('button', { name: 'Aus „Haus“ herausnehmen' })
  const detach = screen.getByRole('button', {
    name: 'Vom Vertrag Probetarif lösen',
  })
  const blockedOpeners = [
    screen.getByRole('button', { name: 'Absender zuordnen …' }),
    screen.getByRole('button', { name: 'Vorgang zuordnen …' }),
    screen.getByRole('button', { name: 'Vertrag zuordnen …' }),
    letterHeader.getByRole('button', { name: 'Löschen' }),
  ]
  for (const button of [add, remove, detach, ...blockedOpeners]) {
    expect(button).toBeDisabled()
    expect(button).not.toHaveAttribute('aria-busy')
    await user.click(button)
  }
  for (const name of [
    'Zurückstellen: Widerspruch einlegen',
    'Aufgabe anlegen',
    'Zahlung hinzufügen',
    'In Ordner legen …',
  ]) {
    expect(screen.getByRole('button', { name })).toBeEnabled()
  }
  expect(addHistoryEntry).toBeEnabled()
  const legacy = screen.getByRole('checkbox', { name: 'Altbestand' })
  expect(legacy).toBeEnabled()
  expect(legacy).toHaveAttribute('aria-disabled', 'true')
  await user.click(legacy)
  expect(legacy).not.toBeChecked()
  expect(letterWrites(fetchMock)).toEqual([
    ['/api/documents/7', 'PATCH', '{"docType":"mahnung"}'],
  ])

  reply.resolve(
    Response.json(
      { message: 'Dieser Typ ist nicht möglich.' },
      { status: 409 },
    ),
  )
  const error =
    'Nicht gespeichert: Dieser Typ ist nicht möglich. Angezeigt bleibt „Rechnung“.'
  await expectSaveError(error)
  await waitFor(() => expect(client.isMutating()).toBe(0))
  expect(type).toHaveValue('rechnung')
  expect(type).not.toHaveAttribute('aria-disabled')
  expect(remove).toBeEnabled()
  expect(detach).toBeEnabled()
  for (const button of blockedOpeners) expect(button).toBeEnabled()
  expect(legacy).not.toHaveAttribute('aria-disabled')

  await user.click(add)
  await expectSaveNotice('Schlagwort hinzugefügt.')
  expect(screen.getByLabelText('Neues Schlagwort')).toHaveValue('')
  expect(letterWrites(fetchMock)).toEqual([
    ['/api/documents/7', 'PATCH', '{"docType":"mahnung"}'],
    ['/api/documents/7/tags', 'POST', '{"newName":"Prüfung"}'],
  ])
})

it('keeps a contract detachment locked when leaving and reopening the same letter', async () => {
  const reply = Promise.withResolvers<Response>()
  const { user, client, fetchMock, router } = renderLetterOnPage(
    linkedLetter,
    (path, init) => {
      if (path === '/api/documents/7/contracts/12' && init?.method === 'DELETE')
        return reply.promise
      if (path === '/api/documents/8')
        return Response.json({
          ...linkedLetter,
          id: 8,
          sender: { id: 4, name: 'Fiktives Wasserwerk' },
        })
    },
    ['/ablage/8', '/ablage/7'],
  )
  const name = 'Vom Vertrag Probetarif lösen'
  const detach = await screen.findByRole('button', { name })
  await user.click(detach)
  expect(detach).toHaveAttribute('aria-busy', 'true')

  await act(() => router.navigate(-1))
  expect(
    await screen.findByRole('heading', {
      name: 'Rechnung von Fiktives Wasserwerk',
    }),
  ).toBeVisible()
  expect(screen.getByRole('button', { name })).toBeEnabled()

  await act(() => router.navigate(1))
  expect(
    await screen.findByRole('heading', {
      name: 'Rechnung von Erfundene Energie AG',
    }),
  ).toBeVisible()
  const reopened = screen.getByRole('button', { name })
  expect(reopened).toBeDisabled()
  expect(reopened).not.toHaveAttribute('aria-busy')
  await user.click(reopened)
  expect(letterWrites(fetchMock)).toEqual([
    ['/api/documents/7/contracts/12', 'DELETE', undefined],
  ])

  reply.resolve(Response.json({ ...linkedLetter, contracts: [] }))
  await waitFor(() => expect(client.isMutating()).toBe(0))
  expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
  expect(
    screen.getByRole('button', { name: 'Vertrag zuordnen …' }),
  ).toBeEnabled()
})

it.each([
  {
    button: 'Hinzufügen',
    path: '/api/documents/7/tags',
    method: 'POST',
    body: '{"newName":"Prüfung"}',
    notice: 'Schlagwort hinzugefügt.',
    detail: linkedLetter,
  },
  {
    button: 'Schlagwort Probetag entfernen',
    path: '/api/documents/7/tags/21?ifKind=tag',
    method: 'DELETE',
    body: undefined,
    notice: 'Schlagwort entfernt.',
    detail: { ...linkedLetter, tags: [] },
  },
  {
    button: 'Vom Vertrag Probetarif lösen',
    path: '/api/documents/7/contracts/12',
    method: 'DELETE',
    body: undefined,
    notice: 'Vom Vertrag gelöst.',
    detail: { ...linkedLetter, contracts: [] },
  },
  {
    button: 'Aus „Haus“ herausnehmen',
    path: '/api/documents/7/folders/11',
    method: 'DELETE',
    body: undefined,
    notice: 'Aus dem Ordner herausgenommen.',
    detail: { ...linkedLetter, folders: [] },
  },
])(
  'makes one request and shows the busy button for $button',
  async ({ button, path, method, body, notice, detail }) => {
    let current = linkedLetter
    const reply = Promise.withResolvers<Response>()
    const { user, fetchMock } = renderLetterOnPage(
      linkedLetter,
      (url, init) => {
        if (url === path && init?.method === method) return reply.promise
        if (url === '/api/documents/7') return Response.json(current)
      },
    )
    const trigger = await screen.findByRole('button', { name: button })
    const tag = screen.getByLabelText('Neues Schlagwort')
    if (method === 'POST') await user.type(tag, 'Prüfung')
    await user.dblClick(trigger)
    expect(trigger).toBeDisabled()
    expect(trigger).toHaveAttribute('aria-busy', 'true')
    expect(letterWrites(fetchMock)).toEqual([[path, method, body]])

    current = detail
    reply.resolve(
      path === '/api/documents/7/folders/11'
        ? new Response(null, { status: 204 })
        : Response.json(current),
    )
    await expectSaveNotice(notice)
    expect(letterWrites(fetchMock)).toEqual([[path, method, body]])
    if (method === 'POST') expect(tag).toHaveValue('')
    else expect(trigger).not.toBeInTheDocument()
    if (path === '/api/documents/7/tags/21?ifKind=tag')
      expect(tag).toHaveFocus()
    if (path === '/api/documents/7/contracts/12')
      expect(
        screen.getByRole('button', { name: 'Vertrag zuordnen …' }),
      ).toHaveFocus()
  },
)

it.each([
  {
    button: 'Schlagwort Probetag entfernen',
    path: '/api/documents/7/tags/21?ifKind=tag',
    notice: 'Schlagwort entfernt.',
    detail: { ...linkedLetter, tags: [] },
  },
  {
    button: 'Vom Vertrag Probetarif lösen',
    path: '/api/documents/7/contracts/12',
    notice: 'Vom Vertrag gelöst.',
    detail: { ...linkedLetter, contracts: [] },
  },
])(
  'keeps focus in the summary after $button',
  async ({ button, path, notice, detail }) => {
    const reply = Promise.withResolvers<Response>()
    const { user } = renderLetterOnPage(linkedLetter, (url, init) => {
      if (url === path && init?.method === 'DELETE') return reply.promise
    })
    const trigger = await screen.findByRole('button', { name: button })
    const summary = screen.getByLabelText('Kurzfassung')
    const assign = screen.getByRole('button', { name: 'Vertrag zuordnen …' })
    await user.click(trigger)
    expect(trigger).toHaveAttribute('aria-busy', 'true')
    await user.click(summary)
    expect(summary).toHaveFocus()

    reply.resolve(Response.json(detail))
    await expectSaveNotice(notice)
    await waitFor(() => expect(assign).toBeEnabled())
    expect(trigger).not.toBeInTheDocument()
    expect(summary).toHaveFocus()
  },
)

it('keeps removing a letter from its folder locked until the detail reloads', async () => {
  const reply = Promise.withResolvers<Response>()
  const reload = Promise.withResolvers<Response>()
  let reads = 0
  const { user, fetchMock } = renderLetterOnPage(linkedLetter, (path, init) => {
    if (path === '/api/documents/7' && init?.method === 'GET' && ++reads > 1)
      return reload.promise
    if (path === '/api/documents/7/folders/11' && init?.method === 'DELETE')
      return reply.promise
  })
  const remove = await screen.findByRole('button', {
    name: 'Aus „Haus“ herausnehmen',
  })
  await user.click(remove)
  expect(remove).toBeDisabled()
  expect(remove).toHaveAttribute('aria-busy', 'true')

  reply.resolve(new Response(null, { status: 204 }))
  await waitFor(() => expect(reads).toBe(2))
  // The server answers 204 for a second removal too: a second click before
  // the letter shows the change would report success twice.
  expect(remove).toBeDisabled()
  expect(remove).toHaveAttribute('aria-busy', 'true')
  await user.click(remove)
  expect(letterWrites(fetchMock)).toEqual([
    ['/api/documents/7/folders/11', 'DELETE', undefined],
  ])

  reload.resolve(Response.json(linkedLetter))
  await expectSaveNotice('Aus dem Ordner herausgenommen.')
  await waitFor(() => expect(remove).toBeEnabled())
  expect(remove).not.toHaveAttribute('aria-busy')
  expect(letterWrites(fetchMock)).toEqual([
    ['/api/documents/7/folders/11', 'DELETE', undefined],
  ])
})

it('unlocks other writes when marking private is cancelled or refused', async () => {
  const reply = Promise.withResolvers<Response>()
  const { user, fetchMock, client } = renderLetterOnPage(
    analyzed,
    (path, init) => {
      if (path === '/api/documents/7/private' && init?.method === 'POST')
        return reply.promise
      if (path === '/api/documents/7/legacy' && init?.method === 'PUT')
        return Response.json({ ...analyzed, legacy: true })
    },
  )
  const opener = await screen.findByRole('button', { name: 'Doch privat' })
  const type = screen.getByRole('combobox', { name: 'Typ' })
  await user.click(opener)
  let dialog = within(
    screen.getByRole('dialog', { name: 'Brief als privat markieren?' }),
  )
  await user.click(dialog.getByRole('button', { name: 'Abbrechen' }))
  expect(type).not.toHaveAttribute('aria-disabled')
  expect(letterWrites(fetchMock)).toEqual([])

  await user.click(opener)
  dialog = within(
    screen.getByRole('dialog', { name: 'Brief als privat markieren?' }),
  )
  const confirm = dialog.getByRole('button', { name: 'Als privat markieren' })
  await user.dblClick(confirm)
  expect(confirm).toBeDisabled()
  expect(confirm).toHaveAttribute('aria-busy', 'true')
  expect(confirm).toBeVisible()
  expect(type).toHaveAttribute('aria-disabled', 'true')
  await user.keyboard('{Escape}')
  expect(screen.getByRole('dialog')).toBeVisible()
  expect(client.isMutating()).toBeGreaterThan(0)
  expect(letterWrites(fetchMock)).toEqual([
    ['/api/documents/7/private', 'POST', undefined],
  ])

  reply.resolve(
    Response.json(
      { message: 'Der Brief konnte nicht privat werden.' },
      { status: 409 },
    ),
  )
  expect(await dialog.findByRole('alert')).toHaveTextContent(
    'Der Brief konnte nicht privat werden.',
  )
  await waitFor(() => expect(confirm).toBeEnabled())
  expect(type).not.toHaveAttribute('aria-disabled')
  await user.click(dialog.getByRole('button', { name: 'Schließen' }))
  await user.click(screen.getByRole('checkbox', { name: 'Altbestand' }))
  await expectSaveNotice('In den Altbestand gelegt.')
  expect(letterWrites(fetchMock)).toEqual([
    ['/api/documents/7/private', 'POST', undefined],
    ['/api/documents/7/legacy', 'PUT', '{"legacy":true}'],
  ])
})

function letterReads(requests: ReturnType<typeof vi.fn<typeof fetch>>) {
  return requests.mock.calls.filter(
    ([path, init]) =>
      path === '/api/documents/7' && (!init?.method || init.method === 'GET'),
  ).length
}

it('marks a letter private at once while saving the type is still running', async () => {
  const typeReply = Promise.withResolvers<Response>()
  const privateLetter: DocumentDetail = { ...analyzed, source: 'privat' }
  let current = analyzed
  const { user, fetchMock } = renderLetterOnPage(analyzed, (path, init) => {
    if (path !== '/api/documents/7/private' && path !== '/api/documents/7')
      return undefined
    if (init?.method === 'PATCH') return typeReply.promise
    if (init?.method === 'POST') {
      current = privateLetter
      return Response.json(privateLetter)
    }
    return Response.json(current)
  })
  const type = await screen.findByRole('combobox', { name: 'Typ' })
  await user.selectOptions(type, 'Mahnung')
  expect(type).toHaveAttribute('aria-busy', 'true')

  await user.click(screen.getByRole('button', { name: 'Doch privat' }))
  const dialog = within(
    screen.getByRole('dialog', { name: 'Brief als privat markieren?' }),
  )
  const confirm = dialog.getByRole('button', { name: 'Als privat markieren' })
  expect(confirm).toBeEnabled()
  await user.click(confirm)
  await expectSaveNotice('Brief als privat markiert.')
  expect(letterWrites(fetchMock)).toEqual([
    ['/api/documents/7', 'PATCH', '{"docType":"mahnung"}'],
    ['/api/documents/7/private', 'POST', undefined],
  ])
  expect(screen.getByText('Privat', { exact: true })).toBeVisible()

  // The type answer shows the letter as it was before it became private;
  // the letter is read again afterwards.
  const reads = letterReads(fetchMock)
  typeReply.resolve(Response.json({ ...analyzed, docType: 'mahnung' }))
  await expectSaveNotice('Typ gespeichert.')
  await waitFor(() => expect(letterReads(fetchMock)).toBeGreaterThan(reads))
  expect(await screen.findByText('Privat', { exact: true })).toBeVisible()
})

it('reads the letter again when marking private answers after saving the type', async () => {
  const typeReply = Promise.withResolvers<Response>()
  const privateReply = Promise.withResolvers<Response>()
  const privateLetter: DocumentDetail = { ...analyzed, source: 'privat' }
  let current = analyzed
  const { user, fetchMock } = renderLetterOnPage(analyzed, (path, init) => {
    if (path === '/api/documents/7' && init?.method === 'PATCH')
      return typeReply.promise
    if (path === '/api/documents/7/private') return privateReply.promise
    if (path === '/api/documents/7') return Response.json(current)
  })
  const type = await screen.findByRole('combobox', { name: 'Typ' })
  await user.selectOptions(type, 'Mahnung')
  await user.click(screen.getByRole('button', { name: 'Doch privat' }))
  const dialog = within(
    screen.getByRole('dialog', { name: 'Brief als privat markieren?' }),
  )
  await user.click(dialog.getByRole('button', { name: 'Als privat markieren' }))

  typeReply.resolve(Response.json({ ...analyzed, docType: 'mahnung' }))
  await expectSaveNotice('Typ gespeichert.')
  const reads = letterReads(fetchMock)
  // The server handled the private mark first; its answer lacks the new type.
  current = { ...privateLetter, docType: 'mahnung' }
  privateReply.resolve(Response.json(privateLetter))
  await expectSaveNotice('Brief als privat markiert.')
  await waitFor(() => expect(letterReads(fetchMock)).toBeGreaterThan(reads))
  await waitFor(() => expect(type).toHaveValue('mahnung'))
})

const otherLetter = {
  ...linkedLetter,
  id: 8,
  sender: { id: 4, name: 'Fiktives Wasserwerk' },
}

it('names the letter when marking private answers after going on to another letter', async () => {
  const reply = Promise.withResolvers<Response>()
  const { user, router } = renderLetterOnPage(
    linkedLetter,
    (path) => {
      if (path === '/api/documents/7/private') return reply.promise
      if (path === '/api/documents/8') return Response.json(otherLetter)
    },
    ['/ablage/8', '/ablage/7'],
  )
  await user.click(await screen.findByRole('button', { name: 'Doch privat' }))
  await user.click(
    within(
      screen.getByRole('dialog', { name: 'Brief als privat markieren?' }),
    ).getByRole('button', { name: 'Als privat markieren' }),
  )
  await act(() => router.navigate(-1))
  expect(
    await screen.findByRole('heading', {
      name: 'Rechnung von Fiktives Wasserwerk',
    }),
  ).toBeVisible()

  reply.resolve(Response.json({ ...linkedLetter, source: 'privat' }))
  await expectSaveNotice(
    '„Rechnung von Erfundene Energie AG“: Brief als privat markiert.',
  )
})

it('keeps a reopened letter private when an older answer arrives last', async () => {
  const legacyReply = Promise.withResolvers<Response>()
  let current: DocumentDetail = linkedLetter
  const { user, router, client } = renderLetterOnPage(
    linkedLetter,
    (path, init) => {
      if (path === '/api/documents/7/legacy' && init?.method === 'PUT')
        return legacyReply.promise
      if (path === '/api/documents/7/private' && init?.method === 'POST') {
        current = { ...linkedLetter, source: 'privat', legacy: true }
        return Response.json({ ...linkedLetter, source: 'privat' })
      }
      if (path === '/api/documents/7') return Response.json(current)
      if (path === '/api/documents/8') return Response.json(otherLetter)
    },
    ['/ablage/8', '/ablage/7'],
  )
  const stored: (DocumentDetail | undefined)[] = []
  onTestFinished(
    client.getQueryCache().subscribe(() => {
      stored.push(client.getQueryData(['documents', 'detail', 7]))
    }),
  )
  await user.click(await screen.findByRole('checkbox', { name: 'Altbestand' }))
  await act(() => router.navigate(-1))
  await screen.findByRole('heading', {
    name: 'Rechnung von Fiktives Wasserwerk',
  })
  await act(() => router.navigate(1))
  await screen.findByRole('heading', {
    name: 'Rechnung von Erfundene Energie AG',
  })
  await user.click(screen.getByRole('button', { name: 'Doch privat' }))
  await user.click(
    within(
      screen.getByRole('dialog', { name: 'Brief als privat markieren?' }),
    ).getByRole('button', { name: 'Als privat markieren' }),
  )
  await expectSaveNotice('Brief als privat markiert.')

  // Sent before the private mark: still shows the scanned letter.
  legacyReply.resolve(Response.json({ ...linkedLetter, legacy: true }))
  await waitFor(() => expect(client.isMutating()).toBe(0))
  await waitFor(() => expect(client.isFetching()).toBe(0))
  expect(screen.getByText('Privat', { exact: true })).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Doch privat' })).toBeNull()
  expect(
    stored.filter((detail) => detail?.source === 'scan' && detail.legacy),
  ).toEqual([])
})

it('lets the user mark a letter private while filing it without analysis is running', async () => {
  const fileReply = Promise.withResolvers<Response>()
  const { user, fetchMock } = renderLetterOnPage(
    protectedLetter,
    (path, init) => {
      if (path === '/api/documents/7/without-analysis') return fileReply.promise
      if (path === '/api/documents/7/private' && init?.method === 'POST')
        return Response.json({ ...protectedLetter, source: 'privat' })
    },
  )
  const file = await screen.findByRole('button', {
    name: 'Ohne Analyse ablegen',
  })
  await user.click(file)
  expect(file).toHaveAttribute('aria-busy', 'true')

  await user.click(screen.getByRole('button', { name: 'Doch privat' }))
  const confirm = within(
    screen.getByRole('dialog', { name: 'Brief als privat markieren?' }),
  ).getByRole('button', { name: 'Als privat markieren' })
  expect(confirm).toBeEnabled()
  await user.click(confirm)
  await expectSaveNotice('Brief als privat markiert.')
  expect(file).toHaveAttribute('aria-busy', 'true')
  expect(letterWrites(fetchMock)).toEqual([
    ['/api/documents/7/without-analysis', 'POST', undefined],
    ['/api/documents/7/private', 'POST', undefined],
  ])

  fileReply.resolve(Response.json({ ...filedLetter, id: 7 }))
  await expectSaveNotice('Brief ohne Analyse abgelegt.')
})

const offlineText =
  'Keine Verbindung. Es wurde nichts gespeichert. Versuch es noch einmal, wenn du wieder online bist.'

it('says at once that the letter was not marked private while offline', async () => {
  const { user, fetchMock } = renderLetterOnPage(analyzed)
  await user.click(await screen.findByRole('button', { name: 'Doch privat' }))
  const element = screen.getByRole('dialog', {
    name: 'Brief als privat markieren?',
  })
  const dialog = within(element)
  onlineManager.setOnline(false)
  onTestFinished(() => onlineManager.setOnline(true))
  await user.click(dialog.getByRole('button', { name: 'Als privat markieren' }))

  expect(await dialog.findByRole('alert')).toHaveTextContent(offlineText)
  expect(letterWrites(fetchMock)).toEqual([])
  expect(
    dialog.getByRole('button', { name: 'Als privat markieren' }),
  ).toBeEnabled()
  expect(screen.queryByText('Brief als privat markiert.')).toBeNull()
  await user.click(dialog.getByRole('button', { name: 'Abbrechen' }))
  expect(element).not.toBeInTheDocument()
})

it('says at once that the letter was not filed without analysis while offline', async () => {
  const { user, fetchMock } = renderLetterOnPage(protectedLetter)
  const file = await screen.findByRole('button', {
    name: 'Ohne Analyse ablegen',
  })
  onlineManager.setOnline(false)
  onTestFinished(() => onlineManager.setOnline(true))
  await user.click(file)

  await expectSaveError(offlineText)
  expect(letterWrites(fetchMock)).toEqual([])
  expect(file).toBeEnabled()
})

it('files a letter without analysis at once while saving the type is still running', async () => {
  const typeReply = Promise.withResolvers<Response>()
  const { user, fetchMock } = renderLetterOnPage(
    protectedLetter,
    (path, init) => {
      if (path === '/api/documents/7' && init?.method === 'PATCH')
        return typeReply.promise
      if (path === '/api/documents/7/without-analysis')
        return Response.json({ ...filedLetter, id: 7 })
    },
  )
  const type = await screen.findByRole('combobox', { name: 'Typ' })
  await user.selectOptions(type, 'Mahnung')
  expect(type).toHaveAttribute('aria-busy', 'true')
  expect(
    screen.getByRole('button', { name: 'Erneut versuchen' }),
  ).toBeDisabled()

  const file = screen.getByRole('button', { name: 'Ohne Analyse ablegen' })
  expect(file).toBeEnabled()
  await user.click(file)
  await expectSaveNotice('Brief ohne Analyse abgelegt.')
  expect(letterWrites(fetchMock)).toEqual([
    ['/api/documents/7', 'PATCH', '{"docType":"mahnung"}'],
    ['/api/documents/7/without-analysis', 'POST', undefined],
  ])
  typeReply.resolve(Response.json({ ...protectedLetter, docType: 'mahnung' }))
  await expectSaveNotice('Typ gespeichert.')
})

it.each(['Kurzfassung', 'Neues Schlagwort'])(
  'asks before leaving a draft in %s',
  async (label) => {
    const { user } = renderLetterOnPage(analyzed)
    const field = await screen.findByLabelText(label)
    await user.type(field, ' Entwurf')
    await user.click(screen.getByRole('link', { name: 'Zurück zur Ablage' }))
    const dialog = within(
      screen.getByRole('dialog', { name: 'Ungespeicherte Eingaben' }),
    )
    await user.click(dialog.getByRole('button', { name: 'Hierbleiben' }))
    expect(field).toBeVisible()
    await user.click(screen.getByRole('link', { name: 'Zurück zur Ablage' }))
    await user.click(
      screen.getByRole('button', { name: 'Verwerfen und weiter' }),
    )
    expect(await screen.findByRole('heading', { name: 'Ablage' })).toBeVisible()
  },
)

it('leaves without asking after the saved text is restored', async () => {
  const { user } = renderLetterOnPage(analyzed)
  const summary = await screen.findByLabelText('Kurzfassung')
  await user.type(summary, ' geändert')
  expect(screen.getByText('Nicht gespeichert')).toBeVisible()
  await user.clear(summary)
  await user.type(summary, 'Jahresabrechnung Strom')
  expect(screen.getByRole('button', { name: 'Speichern' })).toBeDisabled()
  await user.click(screen.getByRole('link', { name: 'Zurück zur Ablage' }))
  expect(await screen.findByRole('heading', { name: 'Ablage' })).toBeVisible()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

it('continues to filing when the summary is saved while the leave warning is open', async () => {
  const reply = Promise.withResolvers<Response>()
  const { user, fetchMock, router } = renderLetterOnPage(
    analyzed,
    (path, init) => {
      if (path === '/api/documents/7' && init?.method === 'PATCH')
        return reply.promise
    },
  )
  const summary = await screen.findByLabelText('Kurzfassung')
  await user.clear(summary)
  await user.type(summary, 'Abrechnung für November')
  await user.click(screen.getByRole('button', { name: 'Speichern' }))
  await user.click(screen.getByRole('link', { name: 'Zurück zur Ablage' }))
  const warning = screen.getByRole('dialog', {
    name: 'Ungespeicherte Eingaben',
  })
  expect(
    within(warning).getByRole('button', { name: 'Verwerfen und weiter' }),
  ).toBeVisible()
  expect(router.state.location.pathname).toBe('/ablage/7')
  expect(letterWrites(fetchMock)).toEqual([
    ['/api/documents/7', 'PATCH', '{"summary":"Abrechnung für November"}'],
  ])

  reply.resolve(
    Response.json({ ...analyzed, summary: 'Abrechnung für November' }),
  )
  expect(await screen.findByRole('heading', { name: 'Ablage' })).toBeVisible()
  expect(warning).not.toBeInTheDocument()
  expect(router.state.location.pathname).toBe('/ablage')
})

it('leaves without asking when the new tag contains only spaces', async () => {
  const { user } = renderLetterOnPage(analyzed)
  const tag = await screen.findByLabelText('Neues Schlagwort')
  await user.type(tag, '   ')
  expect(tag).toHaveValue('   ')
  await user.click(screen.getByRole('link', { name: 'Zurück zur Ablage' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(await screen.findByRole('heading', { name: 'Ablage' })).toBeVisible()
})

it('returns to filing after a confirmed move to trash with a draft', async () => {
  const { user, fetchMock } = renderLetterOnPage(analyzed, (path, init) => {
    if (path === '/api/trash/preview' && init?.method === 'POST')
      return Response.json({ count: 1, openPayments: 0, paidPayments: 0 })
    if (path === '/api/trash' && init?.method === 'POST')
      return Response.json({ count: 1 })
  })
  const summary = await screen.findByLabelText('Kurzfassung')
  await user.type(summary, ' Entwurf')
  expect(screen.getByText('Nicht gespeichert')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Löschen' }))
  const confirm = screen.getByRole('button', { name: 'In den Papierkorb' })
  await waitFor(() => expect(confirm).toBeEnabled())
  await user.click(confirm)
  expect(await screen.findByRole('heading', { name: 'Ablage' })).toBeVisible()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/trash',
    expect.objectContaining({ method: 'POST', body: '{"ids":[7]}' }),
  )
})

it('keeps the previous letter on screen when the confirmed trash move answers after going back', async () => {
  const reply = Promise.withResolvers<Response>()
  const { user, client, fetchMock, router } = renderLetterOnPage(
    analyzed,
    (path, init) => {
      if (path === '/api/trash/preview' && init?.method === 'POST')
        return Response.json({ count: 1, openPayments: 0, paidPayments: 0 })
      if (path === '/api/trash' && init?.method === 'POST') return reply.promise
      if (path === '/api/documents/8')
        return Response.json({
          ...analyzed,
          id: 8,
          sender: { id: 4, name: 'Fiktives Wasserwerk' },
        })
    },
    ['/ablage/8', '/ablage/7'],
  )
  await user.click(await screen.findByRole('button', { name: 'Löschen' }))
  const confirm = screen.getByRole('button', { name: 'In den Papierkorb' })
  await waitFor(() => expect(confirm).toBeEnabled())
  await user.click(confirm)
  expect(client.isMutating()).toBe(1)
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/trash',
    expect.objectContaining({ method: 'POST', body: '{"ids":[7]}' }),
  )

  await act(() => router.navigate(-1))
  const heading = await screen.findByRole('heading', {
    name: 'Rechnung von Fiktives Wasserwerk',
  })
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  await act(async () => {
    reply.resolve(Response.json({ count: 1 }))
  })
  await waitFor(() => expect(client.isMutating()).toBe(0))
  expect(router.state.location.pathname).toBe('/ablage/8')
  expect(heading).toBeVisible()
})

function DetailsWithWrites({ letter }: { letter: DocumentDetail }) {
  return (
    <SaveNoticeProvider>
      <DetailsWithNotice letter={letter} />
    </SaveNoticeProvider>
  )
}

function DetailsWithNotice({ letter }: { letter: DocumentDetail }) {
  const writes = useLetterWrites(letter.id)
  return (
    <DetailsForm letter={letter} writes={writes} onDirtyChange={() => {}} />
  )
}

function StatusWithWrites({ letter }: { letter: DocumentDetail }) {
  return (
    <SaveNoticeProvider>
      <StatusWithNotice letter={letter} />
    </SaveNoticeProvider>
  )
}

function StatusWithNotice({ letter }: { letter: DocumentDetail }) {
  const writes = useLetterWrites(letter.id)
  return <StatusPanel letter={letter} writes={writes} />
}

function wrapper(children: ReactNode) {
  // The filter options query is not needed for these checks.
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Promise<Response>(() => undefined)),
  )
  return (
    <QueryClientProvider client={new QueryClient()}>
      {children}
    </QueryClientProvider>
  )
}

it('takes over a finished analysis while nothing was typed', () => {
  const { rerender } = render(wrapper(<DetailsWithWrites letter={pending} />))
  rerender(wrapper(<DetailsWithWrites letter={analyzed} />))

  expect(screen.getByLabelText('Absender')).toHaveValue('Erfundene Energie AG')
  expect(screen.getByLabelText('Datum')).toHaveValue('03.11.2026')
  expect(screen.getByLabelText('Typ')).toHaveValue('rechnung')
  expect(screen.getByLabelText('Kurzfassung')).toHaveValue(
    'Jahresabrechnung Strom',
  )
  // Nothing to save, so the empty fields can never overwrite the analysis.
  expect(screen.getByRole('button', { name: 'Speichern' })).toBeDisabled()
})

it('keeps what the user typed when new values arrive', async () => {
  const user = userEvent.setup()
  const { rerender } = render(wrapper(<DetailsWithWrites letter={pending} />))
  await user.type(screen.getByLabelText('Kurzfassung'), 'Meine Notiz')
  rerender(wrapper(<DetailsWithWrites letter={analyzed} />))

  expect(screen.getByLabelText('Kurzfassung')).toHaveValue('Meine Notiz')
  expect(screen.getByRole('button', { name: 'Speichern' })).toBeEnabled()
})

it('does not count spaces the analysis left at the end as a change', () => {
  render(
    wrapper(
      <DetailsWithWrites
        letter={{ ...analyzed, summary: 'Jahresabrechnung Strom\n' }}
      />,
    ),
  )
  // Saving now would mark the summary as typed by hand.
  expect(screen.getByRole('button', { name: 'Speichern' })).toBeDisabled()
})

it('locks the fields while a correction is being saved', async () => {
  const user = userEvent.setup()
  render(wrapper(<DetailsWithWrites letter={analyzed} />))
  await user.clear(screen.getByLabelText('Kurzfassung'))
  await user.type(screen.getByLabelText('Kurzfassung'), 'Neu')
  await user.click(screen.getByRole('button', { name: 'Speichern' }))
  // The request never answers here; typing now would be lost on success.
  expect(screen.getByLabelText('Kurzfassung')).toBeDisabled()
  expect(screen.getByLabelText('Absender')).toBeDisabled()
})

it.each([
  {
    analysis: { automatic: true, delayMinutes: 0 },
    notice:
      'Dieser Brief wird ausgewertet, sobald ein KI-Schlüssel hinterlegt ist; das passiert dann von selbst.',
  },
  {
    analysis: { automatic: true, delayMinutes: 20 },
    notice:
      'Dieser Brief wird ausgewertet, sobald ein KI-Schlüssel hinterlegt ist, frühestens 20 Minuten nach dem Eingang; das passiert dann von selbst.',
  },
  {
    analysis: { automatic: false, delayMinutes: 20 },
    notice:
      'Für die Analyse dieses Briefs fehlt ein KI-Schlüssel. Danach startest du sie mit „Analysieren“.',
  },
])(
  'explains what happens after adding a key with policy $analysis and links to settings',
  async ({ analysis, notice }) => {
    const { ui } = withServer(
      <StatusWithWrites
        letter={{ ...pending, status: 'wartet-auf-schluessel' }}
      />,
      { ...withKey, analysis, analysisReady: false },
    )
    render(ui)

    expect(await screen.findByText(notice)).toBeVisible()
    expect(screen.getByText('Wartet auf KI-Schlüssel')).toBeVisible()
    expect(
      screen.getByRole('link', { name: 'Zu den Einstellungen' }),
    ).toHaveAttribute('href', '/einstellungen/ki')
    expect(
      screen.queryByRole('button', { name: 'Erneut versuchen' }),
    ).not.toBeInTheDocument()
  },
)

it.each([
  ['2026-11-28T09:30:00Z', 'Geht um 10:30 an die KI.'],
  ['2026-11-29T09:30:00Z', 'Geht am 29.11. um 10:30 an die KI.'],
])(
  'shows the local deadline %s and starts the analysis immediately',
  async (until, notice) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-28T08:00:00Z'))
    setServerTimeZone('Europe/Berlin')
    try {
      const { user, fetchMock } = renderLetterOnPage(
        { ...pending, status: 'wartet', analysisWaitsUntil: until },
        (path, init) => {
          if (path === '/api/documents/7/analyze' && init?.method === 'POST')
            return Response.json({ ...pending, analysisStatus: 'running' })
        },
      )
      expect(await screen.findByText(notice)).toBeVisible()
      expect(screen.getByText('Wartet vor der Analyse')).toBeVisible()
      await user.click(
        screen.getByRole('button', { name: 'Jetzt analysieren' }),
      )

      expect(await screen.findByText('Wird verarbeitet')).toBeVisible()
      expect(screen.queryByText(notice)).not.toBeInTheDocument()
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/documents/7/analyze',
        expect.objectContaining({ method: 'POST' }),
      )
    } finally {
      setServerTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone)
    }
  },
)

it('offers manual analysis and shows the conflict from the server', async () => {
  let refused = false
  const { user, fetchMock } = renderLetterOnPage(
    { ...pending, status: 'nicht-analysiert' },
    (path, init) => {
      if (path === '/api/documents/7' && refused) return Response.json(pending)
      if (path === '/api/documents/7/analyze' && init?.method === 'POST') {
        refused = true
        return Response.json(
          { message: 'Dieser Brief wartet gerade nicht auf die Auswertung.' },
          { status: 409 },
        )
      }
    },
  )
  expect(
    await screen.findByText(
      'Noch nicht analysiert. Die automatische Analyse ist ausgeschaltet.',
    ),
  ).toBeVisible()
  expect(screen.getByText('Noch nicht analysiert')).toHaveClass('bg-secondary')
  expect(screen.getByRole('button', { name: 'Doch privat' })).toBeEnabled()
  const analyse = screen.getByRole('button', { name: /^Analysieren$/u })
  expect(analyse).toHaveAccessibleDescription(
    'PostFuchs sendet an den KI-Anbieter, den dein Haushalt beim Versand ausgewählt hat.',
  )
  await user.click(analyse)

  expect(await screen.findByText('Wird verarbeitet')).toBeVisible()
  expect(
    await screen.findByText(
      'Dieser Brief wartet gerade nicht auf die Auswertung.',
    ),
  ).toBeVisible()
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/documents/7/analyze',
    expect.objectContaining({ method: 'POST' }),
  )
})

it('shows the page-limit hold after retrying failed text recognition', async () => {
  const letter: DocumentDetail = {
    ...pending,
    status: 'fehler',
    ocrStatus: 'error',
    pageCount: null,
    canRetry: true,
    processingError:
      'Das Original im Archiv wurde verändert und wird nicht verarbeitet.',
  }
  const { user } = renderLetterOnPage(letter, (path, init) => {
    if (path === '/api/documents/7/retry' && init?.method === 'POST')
      return Response.json({
        ...letter,
        status: 'zu-viele-seiten',
        ocrStatus: 'pending',
        heldPageCount: 51,
        canRetry: false,
        processingError: null,
      })
  })
  const retry = await screen.findByRole('button', { name: 'Erneut versuchen' })
  expect(screen.getByText('Fehlgeschlagen')).toBeVisible()
  expect(
    screen.queryByRole('button', { name: 'Ohne Analyse ablegen' }),
  ).not.toBeInTheDocument()
  await user.click(retry)
  expect(await screen.findByText('Angehalten: viele Seiten')).toBeVisible()
  expect(
    screen.getByText(/^Angehalten: Dieser Brief hat 51 Seiten\./u),
  ).toBeVisible()
  expect(
    screen.getByRole('button', { name: 'Trotzdem verarbeiten' }),
  ).toBeEnabled()
  expect(retry).not.toBeInTheDocument()
  expect(screen.queryByText('Fehlgeschlagen')).not.toBeInTheDocument()
})

it('files a letter without analysis and restores its failed status on undo', async () => {
  const filing = Promise.withResolvers<Response>()
  const undoing = Promise.withResolvers<Response>()
  const { user, fetchMock } = renderLetterOnPage(
    protectedLetter,
    (path, init) => {
      if (init?.method !== 'POST') return
      if (path === '/api/documents/7/without-analysis') return filing.promise
      if (path === '/api/documents/7/without-analysis/undo')
        return undoing.promise
    },
  )

  const file = await screen.findByRole('button', {
    name: 'Ohne Analyse ablegen',
  })
  expect(
    screen.queryByRole('button', { name: 'Rückgängig' }),
  ).not.toBeInTheDocument()
  await user.click(file)
  await waitFor(() => expect(file).toBeDisabled())
  expect(file).toHaveAttribute('aria-busy', 'true')
  expect(
    screen.getByRole('button', { name: 'Erneut versuchen' }),
  ).toBeDisabled()
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/documents/7/without-analysis',
    expect.objectContaining({ method: 'POST' }),
  )

  filing.resolve(Response.json(filedLetter))
  const notice = await screen.findByText(
    'Ohne Analyse abgelegt. Dieser Brief geht nicht an die KI.',
  )
  expect(notice).toBeVisible()
  expect(screen.getByText('Fertig', { exact: true })).toBeVisible()
  expect(file).not.toBeInTheDocument()
  const undo = within(notice.closest('[role="alert"]')!).getByRole('button', {
    name: 'Rückgängig',
  })
  await waitFor(() => expect(undo).toBeEnabled())
  await user.click(undo)
  await waitFor(() => expect(undo).toBeDisabled())
  expect(undo).toHaveAttribute('aria-busy', 'true')
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/documents/7/without-analysis/undo',
    expect.objectContaining({ method: 'POST' }),
  )

  undoing.resolve(Response.json(protectedLetter))
  expect(
    await screen.findByText('Fehlgeschlagen', { exact: true }),
  ).toBeVisible()
  expect(notice).not.toBeInTheDocument()
  expect(
    screen.getByText(
      'Dieses PDF ist digital unterschrieben oder gegen Änderungen geschützt. PostFuchs schickt es deshalb nicht an die KI. Text und Seiten kannst du trotzdem ansehen und durchsuchen. Trag die Angaben von Hand ein und leg den Brief mit „Ohne Analyse ablegen“ ab.',
    ),
  ).toBeVisible()
})

it('says that an earlier version went to the AI when a filed letter was sent before', async () => {
  renderLetterOnPage({ ...filedLetter, sentToProvider: true })
  expect(
    await screen.findByText(
      'Ohne Analyse abgelegt. PostFuchs hatte eine frühere Fassung schon an die KI geschickt; ab jetzt geht dieser Brief nicht mehr an die KI.',
    ),
  ).toBeVisible()
  expect(
    screen.queryByText(
      'Ohne Analyse abgelegt. Dieser Brief geht nicht an die KI.',
    ),
  ).not.toBeInTheDocument()
})

it.each([
  {
    letter: protectedLetter,
    // Another tab filed it meanwhile.
    reloaded: filedLetter,
    button: 'Ohne Analyse ablegen',
    route: '/api/documents/7/without-analysis',
    response: {
      message: 'Dieser Brief kann nicht ohne Analyse abgelegt werden.',
    },
    message: 'Dieser Brief kann nicht ohne Analyse abgelegt werden.',
    after: 'Rückgängig',
  },
  {
    letter: filedLetter,
    // Another tab took it back meanwhile.
    reloaded: protectedLetter,
    button: 'Rückgängig',
    route: '/api/documents/7/without-analysis/undo',
    response: { message: 'Dieser Brief ist nicht ohne Analyse abgelegt.' },
    message: 'Dieser Brief ist nicht ohne Analyse abgelegt.',
    after: 'Ohne Analyse ablegen',
  },
])(
  'shows a server refusal for „$button“',
  async ({ letter, reloaded, button, route, response, message, after }) => {
    let refused = false
    const { user } = renderLetterOnPage(letter, (path, init) => {
      if (path === route && init?.method === 'POST') {
        refused = true
        return Response.json(response, { status: 409 })
      }
      if (
        refused &&
        path === '/api/documents/7' &&
        (init?.method ?? 'GET') === 'GET'
      )
        return Response.json(reloaded)
    })
    const action = await screen.findByRole('button', { name: button })
    await user.click(action)
    expect(await screen.findByText(message)).toBeVisible()
    // The refusal reloads the letter and shows how it is now.
    expect(await screen.findByRole('button', { name: after })).toBeEnabled()
    expect(action).not.toBeInTheDocument()
  },
)

it('offers processing for a held private letter, shows a refusal and clears the notice after release', async () => {
  const letter: DocumentDetail = {
    ...pending,
    source: 'privat',
    status: 'zu-viele-seiten',
    ocrStatus: 'pending',
    analysisStatus: 'skipped',
    hasPdf: true,
    pageCount: null,
    heldPageCount: 312,
  }
  let mayRelease = false
  const { user, fetchMock } = renderLetterOnPage(letter, (path, init) => {
    if (path !== '/api/documents/7/process' || init?.method !== 'POST') return
    return mayRelease
      ? Response.json({ ...letter, status: 'in-arbeit', heldPageCount: null })
      : Response.json(
          {
            message:
              'Dieser Brief ist gerade nicht wegen seiner Seitenzahl angehalten.',
          },
          { status: 409 },
        )
  })
  const notice =
    'Angehalten: Dieser Brief hat 312 Seiten. PostFuchs verarbeitet Briefe mit mehr als 50 Seiten erst auf deinen Wunsch. So bleibt Platz für andere Briefe.'
  expect(await screen.findByText(notice)).toBeVisible()
  expect(screen.getByText('Angehalten: viele Seiten')).toBeVisible()
  expect(
    screen.queryByRole('button', { name: 'Analysieren' }),
  ).not.toBeInTheDocument()
  const button = screen.getByRole('button', { name: 'Trotzdem verarbeiten' })
  await user.click(button)
  expect(
    await screen.findByText(
      'Dieser Brief ist gerade nicht wegen seiner Seitenzahl angehalten.',
    ),
  ).toBeVisible()
  expect(screen.getByText(notice)).toBeVisible()

  mayRelease = true
  await user.click(button)
  expect(await screen.findByText('Wird verarbeitet')).toBeVisible()
  expect(screen.queryByText(notice)).not.toBeInTheDocument()
  expect(
    screen.queryByRole('button', { name: 'Trotzdem verarbeiten' }),
  ).not.toBeInTheDocument()
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/documents/7/process',
    expect.objectContaining({ method: 'POST' }),
  )
})

it.each([
  {
    letter: { ...pending, status: 'nicht-analysiert' } satisfies DocumentDetail,
    warning:
      'Der Brief geht dann nie an die KI. Das lässt sich nicht rückgängig machen.',
    notice:
      'Dieser Brief ist privat. Er geht nie an die KI. Angaben und Schlagworte trägst du hier von Hand ein.',
  },
  {
    letter: analyzed,
    warning:
      'PostFuchs hat den Inhalt schon an die KI geschickt. Das lässt sich nicht zurückholen. Ab jetzt geht der Brief nie mehr an die KI. Das lässt sich nicht rückgängig machen.',
    notice:
      'Dieser Brief ist privat. PostFuchs hatte seinen Inhalt schon an die KI geschickt; das lässt sich nicht zurückholen. Ab jetzt geht er nie mehr an die KI.',
  },
])(
  'asks before marking a letter private (already sent: $letter.sentToProvider)',
  async ({ letter, warning, notice }) => {
    const { user, fetchMock } = renderLetterOnPage(letter, (path, init) => {
      if (path === '/api/documents/7/private' && init?.method === 'POST')
        return Response.json({
          ...letter,
          source: 'privat',
          status: 'fertig',
          analysisStatus: 'skipped',
        })
    })
    const button = await screen.findByRole('button', { name: 'Doch privat' })
    await user.click(button)
    const dialog = within(
      screen.getByRole('dialog', { name: 'Brief als privat markieren?' }),
    )
    expect(dialog.getByText(warning, { exact: true })).toBeVisible()
    await user.click(dialog.getByRole('button', { name: 'Abbrechen' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(
      fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST'),
    ).toEqual([])

    await user.click(button)
    await user.click(
      screen.getByRole('button', { name: 'Als privat markieren' }),
    )

    expect(await screen.findByText(notice)).toBeVisible()
    expect(screen.getByText('Privat', { exact: true })).toBeVisible()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Doch privat' }),
    ).not.toBeInTheDocument()
    expect(
      fetchMock.mock.calls
        .filter(([, init]) => init?.method === 'POST')
        .map(([path]) => path),
    ).toEqual(['/api/documents/7/private'])
  },
)

it('shows why the analysis failed', () => {
  render(
    wrapper(
      <MemoryRouter>
        <StatusWithWrites
          letter={{
            ...pending,
            status: 'fehler',
            analysisStatus: 'error',
            analysisError: 'Erfundene Erklärung des Fehlers.',
          }}
        />
      </MemoryRouter>,
    ),
  )
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Erfundene Erklärung des Fehlers.',
  )
})

it('marks a photo letter whose photos are blurred as uncertain', () => {
  render(
    wrapper(
      <MemoryRouter>
        <StatusWithWrites letter={{ ...analyzed, qualityWarning: 'blurry' }} />
      </MemoryRouter>,
    ),
  )
  expect(screen.getByText('Qualität unsicher')).toBeVisible()
  expect(
    screen.getByText(
      /^Die Fotos sind unscharf\. Die erkannte Schrift kann Fehler enthalten\./u,
    ),
  ).toBeVisible()
})

it('shows no quality warning for a letter without one', () => {
  render(
    wrapper(
      <MemoryRouter>
        <StatusWithWrites letter={analyzed} />
      </MemoryRouter>,
    ),
  )
  expect(screen.queryByText('Qualität unsicher')).toBeNull()
})

const providerPresets = {
  anthropic: {
    model: 'claude-opus-5-5',
    defaultModel: 'claude-opus-5-5',
    keySource: 'settings',
    environmentFallback: false,
    keyHint: 'K9L8',
    keyRevision: 1,
    keyChanged: null,
  },
  openai: {
    model: 'gpt-6.2-astra',
    defaultModel: 'gpt-6.2-astra',
    keySource: null,
    environmentFallback: false,
    keyHint: null,
    keyRevision: 0,
    keyChanged: null,
  },
} as const

const withKey: AiSettings = {
  revision: 1,
  served: { boot: 'b1', seq: 1 },
  activeProvider: 'anthropic',
  analysis: { automatic: true, delayMinutes: 0 },
  analysisReady: true,
  waitingDocuments: 0,
  keyProblem: null,
  analysisHold: null,
  changed: null,
  providers: providerPresets,
}

/** A stand-in for the server: the settings and the reanalysis route. */
function withServer(children: ReactNode, settings: AiSettings) {
  const reanalyzed: string[] = []
  let answer: () => void = () => undefined
  const answered = new Promise<void>((resolve) => {
    answer = resolve
  })
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input)
    if (path === '/api/settings/ai')
      return Promise.resolve(Response.json(settings))
    if (path === '/api/documents/7/reanalyze' && init?.method === 'POST') {
      reanalyzed.push(path)
      // Answers only when the test says so, like a slow server.
      return answered.then(() =>
        Response.json({
          ...analyzed,
          analysisStatus: 'pending',
          status: 'in-arbeit',
        }),
      )
    }
    return new Promise<Response>(() => undefined)
  })
  vi.stubGlobal('fetch', fetchMock)
  return {
    reanalyzed,
    fetchMock,
    answer,
    ui: (
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>{children}</MemoryRouter>
      </QueryClientProvider>
    ),
  }
}

it.each([
  {
    button: 'Analysieren',
    route: '/api/documents/7/analyze',
    letter: { ...pending, status: 'nicht-analysiert' },
  },
  {
    button: 'Jetzt analysieren',
    route: '/api/documents/7/analyze',
    letter: { ...pending, status: 'wartet' },
  },
  {
    button: 'Neu analysieren',
    route: '/api/documents/7/reanalyze',
    letter: analyzed,
  },
  {
    button: 'Erneut versuchen',
    route: '/api/documents/7/retry',
    letter: protectedLetter,
  },
  {
    button: 'Trotzdem verarbeiten',
    route: '/api/documents/7/process',
    letter: { ...pending, status: 'zu-viele-seiten', heldPageCount: 51 },
  },
] satisfies { button: string; route: string; letter: DocumentDetail }[])(
  'sends the displayed revision for "$button" and reloads after a conflict',
  async ({ button, route, letter }) => {
    const message =
      'Der Brief wurde inzwischen geändert. Sieh ihn dir noch einmal an.'
    let refused = false
    const { user, fetchMock } = renderLetterOnPage(letter, (path, init) => {
      if (path === route && init?.method === 'POST') {
        refused = true
        return Response.json({ message }, { status: 409 })
      }
      if (refused && path === '/api/documents/7' && init?.method === 'GET')
        return Response.json({ ...pending, analysisRevision: 8 })
    })
    const action = await screen.findByRole('button', { name: button })
    const status = within(screen.getByRole('region', { name: 'Status' }))
    await waitFor(() => expect(action).toBeEnabled())
    await user.click(action)
    if (button === 'Neu analysieren')
      await user.click(
        screen.getByRole('button', { name: 'Ja, neu analysieren' }),
      )

    expect(await screen.findByText(message, { exact: true })).toBeVisible()
    expect(
      fetchMock.mock.calls
        .filter(([path, init]) => path === route && init?.method === 'POST')
        .map(([, init]) => JSON.parse(String(init?.body)) as unknown),
    ).toEqual([
      button === 'Neu analysieren'
        ? {
            revision: 7,
            settings: { boot: 'b1', revision: 1, activeProvider: 'anthropic' },
          }
        : { revision: 7 },
    ])
    expect(
      await status.findByText('Wird verarbeitet', { exact: true }),
    ).toBeInTheDocument()
    expect(
      fetchMock.mock.calls.filter(
        ([path, init]) => path === '/api/documents/7' && init?.method === 'GET',
      ),
    ).toHaveLength(2)
    if (button === 'Neu analysieren') {
      const cancel = screen.getByRole('button', { name: 'Abbrechen' })
      await waitFor(() => expect(cancel).toBeEnabled())
      expect(screen.getByRole('alert')).toHaveTextContent(message)
      expect(
        screen.getByRole('button', { name: 'Ja, neu analysieren' }),
      ).toBeDisabled()
      await user.click(cancel)
    } else {
      await expectSaveError(message)
      await user.click(
        screen.getByRole('button', { name: 'Meldung schließen' }),
      )
    }
    expect(screen.queryByText(message, { exact: true })).not.toBeInTheDocument()
  },
)

it('sends the revision at the click when the letter changes before sending', async () => {
  const letter = { ...pending, status: 'wartet' } satisfies DocumentDetail
  const { user, client, fetchMock } = renderLetterOnPage(
    letter,
    (path, init) => {
      if (path === '/api/documents/7/analyze' && init?.method === 'POST')
        return Response.json(pending)
    },
  )
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  onTestFinished(() => release.resolve())
  client.getMutationCache().config.onMutate = async (_variables, mutation) => {
    if (mutation.options.mutationKey?.[1] !== 'analyze') return
    started.resolve()
    await release.promise
  }
  const posts = () =>
    fetchMock.mock.calls.filter(
      ([path, init]) =>
        path === '/api/documents/7/analyze' && init?.method === 'POST',
    )

  await user.click(
    await screen.findByRole('button', { name: 'Jetzt analysieren' }),
  )
  await started.promise
  await act(async () => {
    client.setQueryData(['documents', 'detail', 7], {
      ...letter,
      analysisRevision: 8,
    })
  })
  expect(posts()).toHaveLength(0)
  release.resolve()

  expect(await screen.findByText('Analyse gestartet.')).toBeVisible()
  expect(
    posts().map(([, init]) => JSON.parse(String(init?.body)) as unknown),
  ).toEqual([{ revision: 7 }])
})

const switchedProvider: AiSettings = {
  ...withKey,
  activeProvider: 'openai',
  revision: 2,
  served: { boot: 'b1', seq: 3 },
  providers: {
    ...providerPresets,
    openai: {
      ...providerPresets.openai,
      keySource: 'settings',
      keyHint: 'K4L5',
      keyRevision: 1,
    },
  },
}

it('hides a cached provider until the dialog read succeeds, including after a failure', async () => {
  let reads = 0
  const read = Promise.withResolvers<Response>()
  const posts: unknown[] = []
  const { user } = renderLetterOnPage(analyzed, (path, init) => {
    if (path === '/api/settings/ai') {
      reads++
      if (reads === 1) return Response.json(withKey)
      if (reads === 2) return read.promise
      return Response.json(switchedProvider)
    }
    if (path === '/api/documents/7/reanalyze') {
      posts.push(JSON.parse(String(init?.body)) as unknown)
      return Response.json(pending)
    }
  })
  const trigger = await screen.findByRole('button', { name: 'Neu analysieren' })
  await waitFor(() => expect(trigger).toBeEnabled())
  await user.click(trigger)
  const dialog = screen.getByRole('dialog')
  const confirm = within(dialog).getByRole('button', {
    name: 'Ja, neu analysieren',
  })
  expect(confirm).toBeDisabled()
  expect(dialog).not.toHaveTextContent('Anthropic')
  read.resolve(Response.json({}, { status: 500 }))
  expect(
    await within(dialog).findByText(
      'PostFuchs konnte die aktuelle Auswahl nicht bestätigen.',
    ),
  ).toBeVisible()
  expect(confirm).toBeDisabled()
  expect(dialog).not.toHaveTextContent('Anthropic')
  expect(
    within(dialog).getByRole('button', { name: 'Abbrechen' }),
  ).toBeEnabled()
  await user.click(within(dialog).getByRole('button', { name: 'Erneut laden' }))
  await waitFor(() => expect(confirm).toBeEnabled())
  expect(dialog).toHaveTextContent('OpenAI (ChatGPT)')
  expect(posts).toEqual([])
  await user.click(confirm)
  await waitFor(() =>
    expect(posts).toEqual([
      {
        revision: 7,
        settings: { boot: 'b1', revision: 2, activeProvider: 'openai' },
      },
    ]),
  )
})

it('requires a new confirmation after the server reports a provider change in another tab', async () => {
  onTestFinished(async () => {
    await setLanguage('de')
  })
  await setLanguage('en')
  const clicks: unknown[] = []
  const { user } = renderLetterOnPage(analyzed, (path, init) => {
    if (path === '/api/settings/ai' && clicks.length > 0)
      return Response.json(switchedProvider)
    if (path === '/api/documents/7/reanalyze') {
      clicks.push(JSON.parse(String(init?.body)) as unknown)
      if (clicks.length === 1)
        return Response.json(
          { code: 'analysis-settings-changed' },
          { status: 409 },
        )
      return Response.json(pending)
    }
  })
  const trigger = await screen.findByRole('button', { name: 'Analyse again' })
  await waitFor(() => expect(trigger).toBeEnabled())
  await user.click(trigger)
  const dialog = screen.getByRole('dialog')
  const confirm = within(dialog).getByRole('button', {
    name: 'Yes, analyse again',
  })
  await waitFor(() => expect(confirm).toBeEnabled())
  expect(dialog).toHaveTextContent(
    'Your household currently uses Anthropic (Claude). If someone switches AI providers after you confirm and before the letter is sent, the new provider receives it.',
  )
  await user.click(confirm)
  expect(await within(dialog).findByRole('alert')).toHaveTextContent(
    'The AI settings changed or PostFuchs restarted. Reload the settings and confirm again.',
  )
  expect(confirm).toBeDisabled()
  expect(dialog).not.toHaveTextContent('Anthropic')
  const reload = within(dialog).getByRole('button', { name: 'Reload' })
  await waitFor(() => expect(reload).toBeEnabled())
  await user.click(reload)
  await waitFor(() => expect(confirm).toBeEnabled())
  expect(dialog).toHaveTextContent(
    'Your household currently uses OpenAI (ChatGPT).',
  )
  expect(clicks).toEqual([
    {
      revision: 7,
      settings: { boot: 'b1', revision: 1, activeProvider: 'anthropic' },
    },
  ])
  await user.click(confirm)
  await waitFor(() =>
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
  )
  expect(clicks).toHaveLength(2)
  expect(clicks[1]).toEqual({
    revision: 7,
    settings: { boot: 'b1', revision: 2, activeProvider: 'openai' },
  })
})

it('blocks confirmation when a background read reports a different provider', async () => {
  let changed = false
  const { user, client, fetchMock } = renderLetterOnPage(analyzed, (path) => {
    if (changed && path === '/api/settings/ai')
      return Response.json(switchedProvider)
  })
  const trigger = await screen.findByRole('button', { name: 'Neu analysieren' })
  await waitFor(() => expect(trigger).toBeEnabled())
  await user.click(trigger)
  const dialog = screen.getByRole('dialog')
  const confirm = within(dialog).getByRole('button', {
    name: 'Ja, neu analysieren',
  })
  await waitFor(() => expect(confirm).toBeEnabled())
  changed = true
  await act(async () => client.invalidateQueries({ queryKey: ['ai-settings'] }))
  await waitFor(() => expect(confirm).toBeDisabled())
  expect(dialog).not.toHaveTextContent(/Anthropic|OpenAI/u)
  await user.click(within(dialog).getByRole('button', { name: 'Abbrechen' }))
  expect(
    fetchMock.mock.calls.some(
      ([path]) => path === '/api/documents/7/reanalyze',
    ),
  ).toBe(false)
})

it('asks before sending a letter to the AI again and sends it once', async () => {
  const user = userEvent.setup()
  const server = withServer(<StatusWithWrites letter={analyzed} />, withKey)
  render(server.ui)
  const button = screen.getByRole('button', { name: 'Neu analysieren' })
  await waitFor(() => expect(button).toBeEnabled())

  await user.click(button)
  expect(screen.getByRole('dialog')).toHaveTextContent(
    'Für deinen Haushalt ist gerade Anthropic (Claude) ausgewählt. Wechselt jemand nach deiner Bestätigung und vor dem Versand den KI-Anbieter, bekommt der neue Anbieter den Brief. Die neue Analyse kostet meist ein paar Cent. Was du von Hand geändert hast, bleibt erhalten.',
  )
  expect(
    screen.queryByText(/schon von Hand korrigiert/u),
  ).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Abbrechen' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  // Keyboard users land on the button again.
  expect(screen.getByRole('button', { name: 'Neu analysieren' })).toHaveFocus()
  expect(server.reanalyzed).toEqual([])

  await user.click(screen.getByRole('button', { name: 'Neu analysieren' }))
  await user.dblClick(
    screen.getByRole('button', { name: 'Ja, neu analysieren' }),
  )
  // The second click comes while the first request is still under way.
  expect(server.reanalyzed).toEqual(['/api/documents/7/reanalyze'])
  server.answer()
  await waitFor(() =>
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
  )
  expect(server.reanalyzed).toEqual(['/api/documents/7/reanalyze'])
})

it('locks the button without a key and leads to the settings', async () => {
  const server = withServer(<StatusWithWrites letter={analyzed} />, {
    ...withKey,
    revision: 0,
    analysisReady: false,
    providers: {
      ...providerPresets,
      anthropic: {
        ...providerPresets.anthropic,
        keySource: null,
        keyHint: null,
        keyRevision: 0,
      },
    },
  })
  render(server.ui)
  expect(
    await screen.findByText(
      'Um den Brief neu zu analysieren, braucht PostFuchs einen KI-Schlüssel.',
    ),
  ).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Neu analysieren' })).toBeDisabled()
  expect(
    screen.getByRole('link', { name: 'Zu den Einstellungen' }),
  ).toHaveAttribute('href', '/einstellungen/ki')
})

it('never offers a new analysis for a letter from "privat"', async () => {
  const server = withServer(
    <StatusWithWrites
      // The folder alone decides, even if the status ever said otherwise.
      letter={{ ...analyzed, source: 'privat' }}
    />,
    withKey,
  )
  render(server.ui)
  expect(screen.getByText('Privat')).toBeInTheDocument()
  // Nothing to offer, so the page does not even ask for the AI settings.
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(server.fetchMock).not.toHaveBeenCalled()
  expect(
    screen.queryByRole('button', { name: 'Neu analysieren' }),
  ).not.toBeInTheDocument()
})

it('says in the question when the details were corrected by hand', async () => {
  const user = userEvent.setup()
  const server = withServer(
    <StatusWithWrites letter={{ ...analyzed, userFields: ['summary'] }} />,
    withKey,
  )
  render(server.ui)
  const button = screen.getByRole('button', { name: 'Neu analysieren' })
  await waitFor(() => expect(button).toBeEnabled())
  await user.click(button)
  expect(screen.getByRole('dialog')).toHaveTextContent(
    'Du hast Angaben zu diesem Brief schon von Hand korrigiert. Deshalb ändert sich durch die neue Auswertung womöglich wenig.',
  )
})

it('says so when the settings cannot be loaded, without blaming the key', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) =>
      String(input) === '/api/settings/ai'
        ? Promise.resolve(
            Response.json(
              { message: 'Interner Serverfehler.' },
              { status: 500 },
            ),
          )
        : new Promise<Response>(() => undefined),
    ),
  )
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <StatusWithWrites letter={analyzed} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  expect(
    await screen.findByText(
      'Die KI-Einstellungen konnten gerade nicht geladen werden. Bitte lade die Seite später neu.',
    ),
  ).toBeInTheDocument()
  expect(screen.queryByText(/braucht PostFuchs einen KI-Schlüssel/u)).toBeNull()
  expect(screen.getByRole('button', { name: 'Neu analysieren' })).toBeDisabled()
})

it('reloads the letter when the server refuses, e.g. after another tab', async () => {
  const user = userEvent.setup()
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input)
    if (path === '/api/settings/ai')
      return Promise.resolve(Response.json(withKey))
    if (path === '/api/documents/7/reanalyze' && init?.method === 'POST')
      return Promise.resolve(
        Response.json(
          { message: 'Der Brief wird gerade ausgewertet.' },
          { status: 409 },
        ),
      )
    return new Promise<Response>(() => undefined)
  })
  vi.stubGlobal('fetch', fetchMock)
  const client = new QueryClient()
  // The letter page has loaded this letter before.
  client.setQueryData(['documents', 'detail', 7], analyzed)
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <StatusWithWrites letter={analyzed} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  const button = screen.getByRole('button', { name: 'Neu analysieren' })
  await waitFor(() => expect(button).toBeEnabled())
  await user.click(button)
  await user.click(screen.getByRole('button', { name: 'Ja, neu analysieren' }))

  expect(
    await screen.findByText('Der Brief wird gerade ausgewertet.'),
  ).toBeInTheDocument()
  expect(client.getQueryState(['documents', 'detail', 7])?.isInvalidated).toBe(
    true,
  )
})

it('does not ask again by itself after the letter was analysed elsewhere', async () => {
  const user = userEvent.setup()
  const server = withServer(<StatusWithWrites letter={analyzed} />, withKey)
  const { rerender } = render(server.ui)
  const button = screen.getByRole('button', { name: 'Neu analysieren' })
  await waitFor(() => expect(button).toBeEnabled())
  await user.click(button)
  expect(screen.getByRole('dialog')).toBeInTheDocument()

  // Another tab started the analysis; later the letter is finished again.
  const inProgress = withServer(
    <StatusWithWrites
      letter={{ ...analyzed, analysisStatus: 'running', status: 'in-arbeit' }}
    />,
    withKey,
  )
  rerender(inProgress.ui)
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  rerender(server.ui)
  expect(
    await screen.findByRole('button', { name: 'Neu analysieren' }),
  ).toBeInTheDocument()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

it('keeps the question open while the confirmed request is under way', async () => {
  const user = userEvent.setup()
  const server = withServer(<StatusWithWrites letter={analyzed} />, withKey)
  render(server.ui)
  const button = screen.getByRole('button', { name: 'Neu analysieren' })
  await waitFor(() => expect(button).toBeEnabled())
  await user.click(button)
  await user.click(screen.getByRole('button', { name: 'Ja, neu analysieren' }))
  expect(screen.getByRole('button', { name: 'Abbrechen' })).toBeDisabled()
  await user.keyboard('{Escape}')
  expect(screen.getByRole('dialog')).toBeInTheDocument()
  server.answer()
  await waitFor(() =>
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
  )
})

it.each([
  {
    sentToProvider: false,
    message:
      'Dieser Brief ist privat. Er geht nie an die KI. Angaben und Schlagworte trägst du hier von Hand ein.',
  },
  {
    sentToProvider: true,
    message:
      'Dieser Brief ist privat. PostFuchs hatte seinen Inhalt schon an die KI geschickt; das lässt sich nicht zurückholen. Ab jetzt geht er nie mehr an die KI.',
  },
])(
  'shows the private status with sentToProvider set to $sentToProvider',
  ({ sentToProvider, message }) => {
    const { container } = render(
      wrapper(
        <MemoryRouter>
          <StatusWithWrites
            letter={{ ...pending, source: 'privat', sentToProvider }}
          />
        </MemoryRouter>,
      ),
    )

    expect(screen.getByText(message)).toBeVisible()
    const image = container.querySelector('img[src*="private-letter"]')
    if (sentToProvider) expect(image).toBeNull()
    else expect(image).toHaveAttribute('alt', '')
  },
)

it('shows the held status and explains why the letter is waiting', () => {
  const { container } = render(
    wrapper(
      <MemoryRouter>
        <StatusWithWrites
          letter={{ ...pending, status: 'analyse-angehalten' }}
        />
      </MemoryRouter>,
    ),
  )

  expect(screen.getByText('Wartet, Analyse angehalten')).toBeVisible()
  expect(screen.getByText(/Die Analyse ist gerade angehalten/u)).toBeVisible()
  expect(container.querySelector('img[src*="private-letter"]')).toBeNull()
})

function renderLetter(
  letter: DocumentDetail,
  respond?: (
    path: string,
    init: RequestInit | undefined,
  ) => Response | Promise<Response> | undefined,
) {
  const id = letter.id
  const requests = vi.fn<typeof fetch>(async (input, init) => {
    const response = respond?.(String(input), init)
    if (response) return response
    if (input === `/api/documents/${id}`) {
      if (init?.method === 'PATCH') {
        letter = {
          ...letter,
          sender: { id: 7, name: 'Fiktive Stadtwerke' },
          userFields: ['sender'],
        }
      }
      return Response.json(letter)
    }
    if (input === '/api/documents/filters')
      return Response.json({ senders: [], tags: [], years: [], cases: [] })
    if (input === '/api/settings/ai') return Response.json(withKey)
    if (input === '/api/senders' || input === '/api/senders?q=Fiktive') {
      return Response.json({
        suggestionCount: 0,
        items: [
          {
            id: 7,
            name: 'Fiktive Stadtwerke',
            kind: null,
            aliases: [],
            documentCount: 1,
            openPaymentCount: 0,
            lastLetterDate: null,
            suggestionCount: 0,
          },
        ],
      })
    }
    return Response.json({ message: 'Unerwartete Anfrage.' }, { status: 404 })
  })
  vi.stubGlobal('fetch', requests)
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <SaveNoticeProvider>
        <MemoryRouter initialEntries={[`/ablage/${id}`]}>
          <Routes>
            <Route path="/ablage/:id" element={<LetterPage />} />
          </Routes>
        </MemoryRouter>
      </SaveNoticeProvider>
    </QueryClientProvider>,
  )
  return requests
}

it('keeps the filing dialog open during the request and allows cancellation after a failure', async () => {
  const reply = Promise.withResolvers<Response>()
  const { user } = renderLetterOnPage(analyzed, (path, init) => {
    if (path === '/api/folders')
      return Response.json({
        setUp: true,
        folders: [
          {
            id: 11,
            name: 'Haus',
            color: 'blau',
            position: 1,
            aiFiling: false,
            letterCount: 0,
            years: [],
          },
        ],
        unfiled: { letterCount: 1, years: [] },
        all: { letterCount: 1, years: [] },
      })
    if (path === '/api/documents/7/folders' && init?.method === 'POST')
      return reply.promise
  })

  await user.click(
    await screen.findByRole('button', { name: 'In Ordner legen …' }),
  )
  const element = screen.getByRole('dialog', { name: 'In Ordner legen' })
  const dialog = within(element)
  await user.click(await dialog.findByRole('checkbox', { name: 'Haus' }))
  await user.click(dialog.getByRole('button', { name: 'Ablegen' }))
  await dialog.findByText('Wird abgelegt …')

  await user.keyboard('{Escape}')
  expect(element).toBeVisible()
  const cancel = dialog.getByRole('button', { name: 'Abbrechen' })
  expect(cancel).toBeDisabled()
  expect(dialog.getByRole('button', { name: 'Schließen' })).toBeDisabled()
  await user.click(cancel)
  expect(element).toBeVisible()

  reply.resolve(
    Response.json({ message: 'Ablegen fehlgeschlagen.' }, { status: 500 }),
  )
  expect(await dialog.findByRole('alert')).toHaveTextContent(
    'Ablegen fehlgeschlagen.',
  )
  expect(cancel).toBeEnabled()
  expect(dialog.getByRole('button', { name: 'Schließen' })).toBeEnabled()
  await user.click(cancel)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('names the rule behind a folder in English from its kind and value', async () => {
  const browserLanguages = vi
    .spyOn(navigator, 'languages', 'get')
    .mockReturnValue(['en-GB'])
  onTestFinished(async () => {
    browserLanguages.mockRestore()
    await setLanguage('de')
  })
  await setLanguage('en')
  renderLetter({
    ...analyzed,
    folders: [
      {
        id: 13,
        name: 'Tarife',
        color: 'gelb',
        filedBy: 'rule',
        rule: {
          id: 2,
          label: 'Absender: Otter Pegelwerk',
          kind: 'sender',
          value: 'Otter Pegelwerk',
        },
      },
      {
        id: 16,
        name: 'Rechnungen',
        color: 'rot',
        filedBy: 'rule',
        rule: {
          id: 3,
          label: 'Briefart: Rechnung',
          kind: 'documentType',
          value: 'rechnung',
        },
      },
    ],
  })

  const folders = within(await screen.findByRole('region', { name: 'Folders' }))
  expect(
    folders.getByText('By PostFuchs · Rule: Sender: Otter Pegelwerk'),
  ).toBeVisible()
  expect(
    folders.getByText('By PostFuchs · Rule: Letter type: Invoice'),
  ).toBeVisible()
})

it('shows who filed each folder and lets you take it out and allow it again', async () => {
  const user = userEvent.setup()
  const letter: DocumentDetail = {
    ...analyzed,
    folders: [
      { id: 11, name: 'Haus', color: 'blau', filedBy: 'user', rule: null },
      { id: 12, name: 'Wasser', color: 'tuerkis', filedBy: 'case', rule: null },
      {
        id: 13,
        name: 'Tarife',
        color: 'gelb',
        filedBy: 'rule',
        rule: {
          id: 2,
          label: 'Absender: Otter Pegelwerk',
          kind: 'sender',
          value: 'Otter Pegelwerk',
        },
      },
      { id: 14, name: 'Briefe', color: 'lila', filedBy: 'ai', rule: null },
    ],
    removedFolders: [{ id: 15, name: 'Papier' }],
  }
  const requests = renderLetter(letter, (path, init) => {
    if (path === '/api/documents/7/folders/11' && init?.method === 'DELETE') {
      letter.folders = letter.folders.slice(1)
      letter.removedFolders.push({ id: 11, name: 'Haus' })
      return new Response(null, { status: 204 })
    }
    if (
      path === '/api/documents/7/folders/11/allow' &&
      init?.method === 'POST'
    ) {
      letter.removedFolders = letter.removedFolders.filter(
        ({ id }) => id !== 11,
      )
      return new Response(null, { status: 204 })
    }
  })

  const folders = within(await screen.findByRole('region', { name: 'Ordner' }))
  expect(folders.getByText('Haus', { exact: true })).toHaveAttribute(
    'data-color',
    'blau',
  )
  expect(folders.getByText('von dir', { exact: true })).toBeVisible()
  expect(folders.getByText('von PostFuchs · wie der Vorgang')).toBeVisible()
  expect(
    folders.getByText('von PostFuchs · Regel: Absender: Otter Pegelwerk'),
  ).toBeVisible()
  expect(folders.getByText('Vorschlag von PostFuchs')).toBeVisible()
  expect(folders.getByText('Von dir herausgenommen: Papier')).toBeVisible()
  await user.click(
    folders.getByRole('button', { name: 'Aus „Haus“ herausnehmen' }),
  )
  expect(await folders.findByText('Von dir herausgenommen: Haus')).toBeVisible()
  expect(
    folders.queryByRole('button', { name: 'Aus „Haus“ herausnehmen' }),
  ).toBeNull()
  await user.click(
    folders.getByRole('button', { name: '„Haus“ wieder zulassen' }),
  )
  await waitFor(() =>
    expect(folders.queryByText('Von dir herausgenommen: Haus')).toBeNull(),
  )
  expect(requests).toHaveBeenCalledWith(
    '/api/documents/7/folders/11',
    expect.objectContaining({ method: 'DELETE' }),
  )
  expect(requests).toHaveBeenCalledWith(
    '/api/documents/7/folders/11/allow',
    expect.objectContaining({ method: 'POST' }),
  )
})

it.each([
  {
    answer: 'Ja, immer',
    endpoint: '/api/filing-rules',
    body: '{"condition":{"senderId":3},"folderId":12}',
    message: 'Briefe von Erfundene Energie AG kommen künftig in „Wasser“.',
    response: () => Response.json({ id: 24 }, { status: 201 }),
  },
  {
    answer: 'Nein',
    endpoint: '/api/senders/3/folder-rule-declined',
    body: undefined,
    message: 'Für Erfundene Energie AG fragen wir dich künftig nicht mehr.',
    response: () => new Response(null, { status: 204 }),
  },
])(
  'files multiple folders and answers the sender offer with $answer',
  async ({ answer, endpoint, body, message, response }) => {
    const user = userEvent.setup()
    const letter: DocumentDetail = {
      ...analyzed,
      folders: [
        { id: 11, name: 'Haus', color: 'blau', filedBy: 'user', rule: null },
      ],
    }
    const filed = Promise.withResolvers<void>()
    const answered = Promise.withResolvers<Response>()
    const requests = renderLetter(letter, (path, init) => {
      if (path === '/api/folders')
        return Response.json({
          setUp: true,
          folders: [
            {
              id: 11,
              name: 'Haus',
              color: 'blau',
              position: 1,
              aiFiling: false,
              letterCount: 1,
              years: [{ year: '2026', letterCount: 1 }],
            },
            {
              id: 12,
              name: 'Wasser',
              color: 'tuerkis',
              position: 2,
              aiFiling: false,
              letterCount: 0,
              years: [],
            },
            {
              id: 13,
              name: 'Briefpapier',
              color: 'gelb',
              position: 3,
              aiFiling: true,
              letterCount: 0,
              years: [],
            },
          ],
          unfiled: { letterCount: 0, years: [] },
          all: { letterCount: 1, years: [{ year: '2026', letterCount: 1 }] },
        })
      if (path === '/api/documents/7/folders' && init?.method === 'POST') {
        return filed.promise.then(() => {
          letter.folders.push(
            {
              id: 12,
              name: 'Wasser',
              color: 'tuerkis',
              filedBy: 'user',
              rule: null,
            },
            {
              id: 13,
              name: 'Briefpapier',
              color: 'gelb',
              filedBy: 'user',
              rule: null,
            },
          )
          return Response.json({
            ruleOffer: {
              senderId: 3,
              senderName: 'Erfundene Energie AG',
              folderId: 12,
              folderName: 'Wasser',
            },
          })
        })
      }
      if (path === '/api/filing-rules/preview' && init?.method === 'POST')
        return Response.json({ letters: 14, newlyFiled: 12, nowUnfiled: 0 })
      if (path === '/api/filing-rules/24' && init?.method === 'DELETE')
        return new Response(null, { status: 204 })
      if (path === endpoint && init?.method === 'POST') return answered.promise
    })

    const folders = within(
      await screen.findByRole('region', { name: 'Ordner' }),
    )
    await user.click(folders.getByRole('button', { name: 'In Ordner legen …' }))
    const dialog = within(
      screen.getByRole('dialog', { name: 'In Ordner legen' }),
    )
    const occupied = await dialog.findByRole('checkbox', { name: 'Haus' })
    expect(occupied).toBeChecked()
    expect(occupied).toBeDisabled()
    const submit = dialog.getByRole('button', { name: 'Ablegen' })
    expect(submit).toBeDisabled()
    await user.click(dialog.getByRole('checkbox', { name: 'Wasser' }))
    await user.click(dialog.getByRole('checkbox', { name: 'Briefpapier' }))
    await submitTwice(submit)
    await waitFor(() => expect(submit).toBeDisabled())
    expect(submit).toHaveAttribute('aria-busy', 'true')
    expect(dialog.getByText('Wird abgelegt …')).toBeInTheDocument()
    expect(letterWrites(requests)).toEqual([
      ['/api/documents/7/folders', 'POST', '{"folderIds":[12,13]}'],
    ])
    filed.resolve()
    const question =
      'Sollen Briefe von Erfundene Energie AG künftig immer in „Wasser“?'
    expect(await folders.findByText(question)).toBeVisible()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(
      await folders.findByRole('button', {
        name: 'Aus „Briefpapier“ herausnehmen',
      }),
    ).toBeVisible()
    expect(requests).toHaveBeenCalledWith(
      '/api/documents/7/folders',
      expect.objectContaining({
        method: 'POST',
        body: '{"folderIds":[12,13]}',
      }),
    )
    await user.click(folders.getByRole('button', { name: answer }))
    if (answer === 'Ja, immer') {
      expect(
        await folders.findByText(
          'Dadurch kommen 12 weitere Briefe in „Wasser“.',
        ),
      ).toBeVisible()
      expect(
        folders.getByText('Die Ablage ändert sich bei 2 weiteren Briefen.'),
      ).toBeVisible()
      expect(requests).toHaveBeenCalledWith(
        '/api/filing-rules/preview',
        expect.objectContaining({
          method: 'POST',
          body: '{"create":{"condition":{"senderId":3},"folderId":12}}',
        }),
      )
      expect(requests).not.toHaveBeenCalledWith(
        '/api/filing-rules',
        expect.objectContaining({ method: 'POST' }),
      )
      await user.click(folders.getByRole('button', { name: 'Regel anlegen' }))
    }
    expect(
      await folders.findByText(
        answer === 'Ja, immer' ? 'Regel wird angelegt …' : 'Wird gespeichert …',
      ),
    ).toBeVisible()
    expect(
      folders.queryByRole('button', { name: 'Rückgängig' }),
    ).not.toBeInTheDocument()
    answered.resolve(response())
    expect(await folders.findByText(message)).toBeVisible()
    expect(requests).toHaveBeenCalledWith(
      endpoint,
      expect.objectContaining({ method: 'POST', body }),
    )
    expect(folders.queryByText(question)).toBeNull()
    if (answer === 'Ja, immer') {
      await user.click(folders.getByRole('button', { name: 'Rückgängig' }))
      expect(
        await folders.findByText('Änderung rückgängig gemacht.'),
      ).toBeVisible()
      expect(requests).toHaveBeenCalledWith(
        '/api/filing-rules/24',
        expect.objectContaining({ method: 'DELETE' }),
      )
      expect(folders.queryByRole('button', { name: 'Rückgängig' })).toBeNull()
      expect(
        folders.getByRole('button', { name: 'Aus „Wasser“ herausnehmen' }),
      ).toBeVisible()
    } else {
      expect(requests).not.toHaveBeenCalledWith(
        '/api/filing-rules/preview',
        expect.anything(),
      )
      expect(folders.queryByRole('button', { name: 'Rückgängig' })).toBeNull()
    }
  },
)

it('disables undo for the previous filing result while a rule preview is pending', async () => {
  const user = userEvent.setup()
  const preview = Promise.withResolvers<Response>()
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (path, init) => {
      if (path === '/api/filing-rules/preview' && init?.method === 'POST') {
        return init.body ===
          '{"create":{"condition":{"senderId":3},"folderId":12}}'
          ? Response.json({ letters: 0, newlyFiled: 0, nowUnfiled: 0 })
          : preview.promise
      }
      if (path === '/api/filing-rules' && init?.method === 'POST')
        return Response.json({ id: 24 }, { status: 201 })
      return Response.json({ message: 'Unerwartete Anfrage.' }, { status: 404 })
    }),
  )
  const first = {
    message: 'In „Wasser“ gelegt.',
    ruleOffer: {
      senderId: 3,
      senderName: 'Erfundene Energie AG',
      folderId: 12,
      folderName: 'Wasser',
    },
  }
  const second = {
    message: 'In „Haus“ gelegt.',
    ruleOffer: {
      senderId: 4,
      senderName: 'Fiktive Stadtwerke',
      folderId: 11,
      folderName: 'Haus',
    },
  }
  const client = new QueryClient()
  const result = (feedback: typeof first) => (
    <QueryClientProvider client={client}>
      <FilingResult feedback={feedback} />
    </QueryClientProvider>
  )
  const { rerender } = render(result(first))
  await user.click(screen.getByRole('button', { name: 'Ja, immer' }))
  await user.click(await screen.findByRole('button', { name: 'Regel anlegen' }))
  expect(
    await screen.findByRole('button', { name: 'Rückgängig' }),
  ).toBeEnabled()

  rerender(result(second))
  await user.click(screen.getByRole('button', { name: 'Ja, immer' }))
  expect(await screen.findByText('Vorschau wird geladen …')).toBeVisible()
  rerender(result(first))
  const undo = screen.getByRole('button', { name: 'Rückgängig' })
  expect(undo).toBeDisabled()
  preview.resolve(Response.json({ letters: 0, newlyFiled: 0, nowUnfiled: 0 }))
  await waitFor(() => expect(undo).toBeEnabled())
})

it('links the sender and the creditor when a matching case was found', async () => {
  renderLetter({
    ...analyzed,
    onBehalf: {
      creditor: { id: 19, name: 'Musterkasse Süd' },
      creditorCaseFound: true,
    },
  })
  const creditor = await screen.findByRole('link', { name: 'Musterkasse Süd' })
  expect(creditor).toHaveAttribute('href', '/absender/19')
  expect(creditor.closest('p')).toHaveTextContent(
    'Schreibt im Auftrag von Musterkasse Süd.',
  )
  expect(
    screen.getByRole('link', { name: 'Erfundene Energie AG' }),
  ).toHaveAttribute('href', '/absender/3')
})

it('shows how to assign a case when the creditor has no matching case', async () => {
  renderLetter({
    ...analyzed,
    onBehalf: {
      creditor: { id: 19, name: 'Musterkasse Süd' },
      creditorCaseFound: false,
    },
  })
  const warning = await screen.findByText(
    'Schreibt im Auftrag von Musterkasse Süd. PostFuchs hat keinen passenden Vorgang von Musterkasse Süd gefunden. Ordne den Brief über „Vorgang zuordnen“ dem richtigen Vorgang zu.',
  )
  expect(warning.closest('[role="alert"]')).toBeVisible()
  expect(screen.queryByRole('link', { name: 'Musterkasse Süd' })).toBeNull()
})

it('assigns and removes an existing case on the letter page', async () => {
  const assignedCase = {
    id: 24,
    title: 'Pegelprobe Nord',
    status: 'offen',
    documentCount: 1,
    documents: [],
  }
  const { user, fetchMock } = renderLetterOnPage(analyzed, (path, init) => {
    if (path === '/api/documents/case-choices') {
      return Response.json({
        cases: [
          {
            id: 24,
            title: 'Pegelprobe Nord',
            status: 'offen',
            documentCount: 1,
            sender: null,
            lastLetter: null,
            state: null,
          },
        ],
      })
    }
    if (path === '/api/documents/7/case' && init?.method === 'PUT') {
      return Response.json({
        ...analyzed,
        case: init.body === '{"caseId":24}' ? assignedCase : null,
      })
    }
  })
  const card = within(await screen.findByRole('region', { name: 'Vorgang' }))
  const open = card.getByRole('button', { name: 'Vorgang zuordnen …' })
  await user.click(open)
  let dialog = within(screen.getByRole('dialog', { name: 'Vorgang zuordnen' }))
  await user.click(
    await dialog.findByRole('radio', { name: 'Pegelprobe Nord' }),
  )
  await user.click(dialog.getByRole('button', { name: 'Zuordnen' }))
  expect(
    await card.findByRole('link', { name: 'Pegelprobe Nord' }),
  ).toHaveAttribute('href', '/ablage?vorgang=24')
  await expectSaveNotice('Vorgang „Pegelprobe Nord“ zugeordnet.')
  await user.click(open)
  dialog = within(screen.getByRole('dialog', { name: 'Vorgang zuordnen' }))
  expect(
    await dialog.findByRole('radio', { name: 'Pegelprobe Nord' }),
  ).toBeChecked()
  await user.click(
    dialog.getByRole('radio', { name: 'Keinem Vorgang zuordnen' }),
  )
  await user.click(dialog.getByRole('button', { name: 'Zuordnen' }))
  expect(await card.findByText('Keinem Vorgang zugeordnet.')).toBeVisible()
  await expectSaveNotice('Zuordnung zum Vorgang entfernt.')
  const bodies = fetchMock.mock.calls
    .filter(
      ([path, init]) =>
        path === '/api/documents/7/case' && init?.method === 'PUT',
    )
    .map(([, init]) => JSON.parse(String(init?.body)) as unknown)
  expect(bodies).toEqual([{ caseId: 24 }, { caseId: null }])
})

it('reuses the case request ID after a network error until the case is renamed', async () => {
  const bodies: { title: string; requestId: string }[] = []
  const { user } = renderLetterOnPage(analyzed, (path, init) => {
    if (path !== '/api/documents/7/case' || init?.method !== 'PUT') return
    bodies.push(JSON.parse(String(init.body)) as (typeof bodies)[number])
    if (bodies.length < 3) throw new TypeError('Network error')
    return Response.json({
      ...analyzed,
      case: {
        id: 24,
        title: 'Pegelbericht',
        status: 'offen',
        documentCount: 1,
        documents: [],
      },
    } satisfies DocumentDetail)
  })
  await user.click(
    await screen.findByRole('button', { name: 'Vorgang zuordnen …' }),
  )
  const dialog = within(
    screen.getByRole('dialog', { name: 'Vorgang zuordnen' }),
  )
  await user.click(dialog.getByRole('radio', { name: 'Neuen Vorgang anlegen' }))
  const name = dialog.getByRole('textbox', { name: 'Name des neuen Vorgangs' })
  const submit = dialog.getByRole('button', { name: 'Zuordnen' })
  await user.type(name, 'Pegelprobe')
  await user.click(submit)
  expect(await dialog.findByRole('alert')).toHaveTextContent(
    'Die Anfrage konnte nicht verarbeitet werden.',
  )
  await user.type(name, ' ')
  expect(name).toHaveValue('Pegelprobe ')
  await user.click(submit)
  await waitFor(() => {
    expect(bodies).toHaveLength(2)
    expect(submit).toBeEnabled()
  })
  await user.clear(name)
  await user.type(name, 'Pegelbericht')
  await user.click(submit)
  await expectSaveNotice(
    'Neuer Vorgang „Pegelbericht“ angelegt und zugeordnet.',
  )

  const requestId = expect.stringMatching(/^[a-f0-9]{32}$/u)
  expect(bodies).toEqual([
    { title: 'Pegelprobe', requestId },
    { title: 'Pegelprobe', requestId },
    { title: 'Pegelbericht', requestId },
  ])
  const [first, repeated, renamed] = bodies.map(({ requestId }) => requestId)
  expect(repeated).toBe(first)
  expect(renamed).not.toBe(first)
})

it('warns when no creditor could be identified', async () => {
  renderLetter({
    ...analyzed,
    onBehalf: { creditor: null, creditorCaseFound: false },
  })
  const warning = await screen.findByText(
    'Inkasso- oder Anwaltsschreiben: Für wen hier geschrieben wird, war nicht eindeutig zu erkennen. Bitte prüfe den Vorgang.',
  )
  expect(warning.closest('[role="alert"]')).toBeVisible()
})

it('assigns the sender selected in the search dialog to the letter', async () => {
  vi.stubGlobal('innerHeight', 800)
  const user = userEvent.setup()
  const reply = Promise.withResolvers<Response>()
  const requests = renderLetter(analyzed, (path, init) => {
    if (path === '/api/documents/7' && init?.method === 'PATCH')
      return reply.promise
  })
  const assign = await screen.findByRole('button', {
    name: 'Absender zuordnen …',
  })
  vi.spyOn(assign, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 650, 200, 30),
  )
  await user.click(assign)
  const dialog = within(
    screen.getByRole('dialog', { name: 'Absender zuordnen' }),
  )
  await user.type(
    dialog.getByRole('searchbox', { name: 'Absender suchen' }),
    'Fiktive',
  )
  await dialog.findByRole('option', { name: 'Fiktive Stadtwerke' })
  await user.selectOptions(
    dialog.getByRole('combobox', { name: 'Absender' }),
    'Fiktive Stadtwerke',
  )
  const submit = dialog.getByRole('button', { name: 'Zuordnen' })
  await submitTwice(submit)
  await waitFor(() => expect(submit).toBeDisabled())
  expect(submit).toHaveAttribute('aria-busy', 'true')
  expect(dialog.getByText('Wird zugeordnet …')).toBeInTheDocument()
  expect(letterWrites(requests)).toEqual([
    ['/api/documents/7', 'PATCH', '{"senderId":7}'],
  ])
  await user.keyboard('{Escape}')
  expect(
    screen.getByRole('dialog', { name: 'Absender zuordnen' }),
  ).toBeVisible()
  expect(dialog.getByRole('button', { name: 'Schließen' })).toBeDisabled()
  reply.resolve(
    Response.json({
      ...analyzed,
      sender: { id: 7, name: 'Fiktive Stadtwerke' },
      userFields: ['sender'],
    }),
  )

  expect(requests).toHaveBeenCalledWith(
    '/api/senders?q=Fiktive',
    expect.objectContaining({ method: 'GET' }),
  )
  expect(requests).toHaveBeenCalledWith(
    '/api/documents/7',
    expect.objectContaining({ method: 'PATCH', body: '{"senderId":7}' }),
  )
  expect(
    await screen.findByRole('link', { name: 'Fiktive Stadtwerke' }),
  ).toHaveAttribute('href', '/absender/7')
  const notice = await expectSaveNotice(
    'Absender „Fiktive Stadtwerke“ zugeordnet.',
  )
  expect(notice.closest('[data-position]')).toHaveAttribute(
    'data-position',
    'top',
  )
})

it('shows where to find a letter that is in the trash', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async () =>
      Response.json(
        { message: 'Dieser Brief liegt im Papierkorb.', code: 'in-trash' },
        { status: 404 },
      ),
    ),
  )
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <MemoryRouter initialEntries={['/ablage/7']}>
        <Routes>
          <Route path="/ablage/:id" element={<LetterPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  expect(
    await screen.findByText('Dieser Brief liegt im Papierkorb.'),
  ).toBeVisible()
  expect(screen.getByRole('link', { name: 'Zum Papierkorb' })).toHaveAttribute(
    'href',
    '/papierkorb',
  )
  expect(
    screen.queryByRole('button', { name: 'Löschen' }),
  ).not.toBeInTheDocument()
})

it('says at once that a letter is gone, without asking again', async () => {
  const fetchMock = vi.fn<typeof fetch>(async () =>
    Response.json(
      { message: 'Der Brief wurde nicht gefunden.' },
      { status: 404 },
    ),
  )
  vi.stubGlobal('fetch', fetchMock)
  // The app's own default: failed queries are retried, but not this one.
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/ablage/7']}>
        <Routes>
          <Route path="/ablage/:id" element={<LetterPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  expect(
    await screen.findByText('Der Brief wurde nicht gefunden.', undefined, {
      timeout: 500,
    }),
  ).toBeVisible()
  expect(
    fetchMock.mock.calls.filter(([path]) => path === '/api/documents/7'),
  ).toHaveLength(1)
})

const contractSummary: ContractSummary = {
  id: 7,
  category: 'energie',
  title: 'Musterstrom',
  provider: { id: 3, name: 'Erfundene Energie AG' },
  contractNumber: null,
  premiumCents: 6500,
  premiumInterval: null,
  endDate: null,
  noticePeriod: null,
  nextPremiumChange: null,
  endedOn: null,
  documentCount: 0,
  openPaymentCount: 0,
  userFields: [],
  uncertainFields: [],
}

const contract: ContractDetail = {
  ...contractSummary,
  notes: null,
  documents: [],
  openPayments: [],
}

it.each([
  {
    opener: 'Vertrag zuordnen …',
    dialogName: 'Vertrag zuordnen',
    path: '/api/documents/7/contracts/7',
    method: 'PUT',
    body: undefined,
    choose: async (
      user: ReturnType<typeof userEvent.setup>,
      dialog: ReturnType<typeof within>,
    ) => {
      await dialog.findByRole('option', {
        name: 'Musterstrom – Erfundene Energie AG',
      })
      await user.selectOptions(dialog.getByLabelText('Vertrag'), '7')
    },
  },
  {
    opener: 'Vorgang zuordnen …',
    dialogName: 'Vorgang zuordnen',
    path: '/api/documents/7/case',
    method: 'PUT',
    body: '{"caseId":24}',
    choose: async (
      user: ReturnType<typeof userEvent.setup>,
      dialog: ReturnType<typeof within>,
    ) => {
      await user.click(
        await dialog.findByRole('radio', { name: 'Pegelprobe Nord' }),
      )
    },
  },
])(
  'keeps the letter locked after leaving and reopening it during „$opener“',
  async ({ opener, dialogName, path, method, body, choose }) => {
    const reply = Promise.withResolvers<Response>()
    const { user, client, fetchMock, router } = renderLetterOnPage(
      linkedLetter,
      (requested, init) => {
        if (requested === '/api/contracts')
          return Response.json([contractSummary])
        if (requested === '/api/documents/case-choices')
          return Response.json({
            cases: [
              {
                id: 24,
                title: 'Pegelprobe Nord',
                status: 'offen',
                documentCount: 1,
                sender: null,
                lastLetter: null,
                state: null,
              },
            ],
          })
        if (requested === path && init?.method === method) return reply.promise
        if (requested === '/api/documents/8')
          return Response.json({
            ...linkedLetter,
            id: 8,
            sender: { id: 4, name: 'Fiktives Wasserwerk' },
          })
      },
      ['/ablage/8', '/ablage/7'],
    )
    await user.click(await screen.findByRole('button', { name: opener }))
    const dialog = within(screen.getByRole('dialog', { name: dialogName }))
    await choose(user, dialog)
    await user.click(dialog.getByRole('button', { name: 'Zuordnen' }))
    expect(await dialog.findByText('Wird zugeordnet …')).toBeVisible()

    await act(() => router.navigate(-1))
    expect(
      await screen.findByRole('heading', {
        name: 'Rechnung von Fiktives Wasserwerk',
      }),
    ).toBeVisible()
    await act(() => router.navigate(1))
    expect(
      await screen.findByRole('heading', {
        name: 'Rechnung von Erfundene Energie AG',
      }),
    ).toBeVisible()
    const detach = screen.getByRole('button', {
      name: 'Vom Vertrag Probetarif lösen',
    })
    expect(detach).toBeDisabled()
    await user.click(detach)
    expect(letterWrites(fetchMock)).toEqual([[path, method, body]])

    reply.resolve(Response.json(linkedLetter))
    await waitFor(() => expect(client.isMutating()).toBe(0))
    expect(
      screen.getByRole('button', { name: 'Vom Vertrag Probetarif lösen' }),
    ).toBeEnabled()
  },
)

it.each([200, 500])(
  'keeps the contract assignment open while saving, then handles status %s',
  async (status) => {
    const reply = Promise.withResolvers<Response>()
    const { user } = renderLetterOnPage(analyzed, (path, init) => {
      if (path === '/api/contracts') return Response.json([contractSummary])
      if (path === '/api/documents/7/contracts/7' && init?.method === 'PUT')
        return reply.promise
    })
    await user.click(
      await screen.findByRole('button', { name: 'Vertrag zuordnen …' }),
    )
    const element = screen.getByRole('dialog', { name: 'Vertrag zuordnen' })
    const dialog = within(element)
    await dialog.findByRole('option', {
      name: 'Musterstrom – Erfundene Energie AG',
    })
    await user.selectOptions(dialog.getByLabelText('Vertrag'), '7')
    await user.click(dialog.getByRole('button', { name: 'Zuordnen' }))
    expect(await dialog.findByText('Wird zugeordnet …')).toBeVisible()
    await user.keyboard('{Escape}')
    expect(element).toBeVisible()
    const close = dialog.getByRole('button', { name: 'Schließen' })
    expect(close).toBeDisabled()

    if (status === 200) {
      reply.resolve(Response.json(analyzed))
      await expectSaveNotice('Vertrag „Musterstrom“ zugeordnet.')
    } else {
      reply.resolve(
        Response.json({ message: 'Zuordnen fehlgeschlagen.' }, { status }),
      )
      expect(await dialog.findByRole('alert')).toHaveTextContent(
        'Zuordnen fehlgeschlagen.',
      )
      expect(close).toBeEnabled()
      await user.keyboard('{Escape}')
    }
    expect(element).not.toBeInTheDocument()
  },
)

it.each([
  {
    path: '/ablage',
    endpoint: '/api/documents/7',
    Page: LetterPage,
    refresh: (client: QueryClient) =>
      client.fetchQuery({ ...documentQuery(client, 7), retry: false }),
    original: analyzed,
    restored: { ...analyzed, summary: 'Neuer Abschlag' },
    field: 'Kurzfassung',
    shownValue: 'Jahresabrechnung Strom',
    restoredValue: 'Neuer Abschlag',
    missing: { message: 'Dieser Brief liegt im Papierkorb.', code: 'in-trash' },
    notice: 'Dieser Brief liegt im Papierkorb.',
  },
  {
    path: '/vertraege',
    endpoint: '/api/contracts/7',
    Page: ContractPage,
    refresh: (client: QueryClient) =>
      client.fetchQuery({ ...contractQuery(client, 7), retry: false }),
    original: contract,
    restored: { ...contract, premiumCents: 7200 },
    field: 'Beitrag in €',
    shownValue: '65,00',
    restoredValue: '72,00',
    missing: { message: 'Der Vertrag wurde nicht gefunden.' },
    notice: 'Der Vertrag wurde nicht gefunden.',
  },
])(
  'keeps the confirmed 404 on $path through a 503 until a successful fetch',
  async ({
    path,
    endpoint,
    Page,
    refresh,
    original,
    restored,
    field,
    shownValue,
    restoredValue,
    missing,
    notice,
  }) => {
    let answer = Response.json(original)
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) => {
        if (input === endpoint) return answer
        return Response.json(
          { message: 'Unerwartete Anfrage.' },
          { status: 404 },
        )
      }),
    )
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    render(
      <QueryClientProvider client={client}>
        <SaveNoticeProvider>
          <MemoryRouter initialEntries={[`${path}/7`]}>
            <Routes>
              <Route path={`${path}/:id`} element={<Page />} />
            </Routes>
          </MemoryRouter>
        </SaveNoticeProvider>
      </QueryClientProvider>,
    )
    expect(await screen.findByRole('textbox', { name: field })).toHaveValue(
      shownValue,
    )

    answer = Response.json(missing, { status: 404 })
    await act(async () => {
      await refresh(client).catch(() => {})
    })
    expect(await screen.findByText(notice)).toBeVisible()
    expect(
      screen.queryByRole('textbox', { name: field }),
    ).not.toBeInTheDocument()

    answer = Response.json(
      { message: 'Vorübergehend nicht erreichbar.' },
      { status: 503 },
    )
    await act(async () => {
      await expect(refresh(client)).rejects.toMatchObject({
        status: 404,
        message: notice,
      })
    })
    await waitFor(() => {
      expect(screen.getByText(notice)).toBeVisible()
      expect(
        screen.queryByRole('textbox', { name: field }),
      ).not.toBeInTheDocument()
    })

    answer = Response.json(restored)
    await act(async () => {
      await refresh(client)
    })
    expect(await screen.findByRole('textbox', { name: field })).toHaveValue(
      restoredValue,
    )
    expect(screen.queryByText(notice)).not.toBeInTheDocument()
  },
)

it('returns to the same filing view after deleting one letter and offers to undo it', async () => {
  const user = userEvent.setup()
  let moved = false
  const fetchMock = vi.fn<typeof fetch>(async (input) => {
    switch (input) {
      case '/api/documents/7':
        return moved
          ? Response.json(
              {
                message: 'Dieser Brief liegt im Papierkorb.',
                code: 'in-trash',
              },
              { status: 404 },
            )
          : Response.json(analyzed)
      case '/api/trash/preview':
        return Response.json({ count: 1, openPayments: 0, paidPayments: 0 })
      case '/api/trash':
        moved = true
        return Response.json({ count: 1 })
      case '/api/trash/restore':
        moved = false
        return Response.json({ count: 1 })
      case '/api/documents?q=Energie&seite=1&groesse=50':
        return Response.json({
          items: [],
          total: 0,
          page: 1,
          pageSize: 50,
          pageCount: 1,
          refresh: null,
        })
      case '/api/documents/filters':
        return Response.json({ tags: [], senders: [], cases: [], years: [] })
      case '/api/contracts':
        return Response.json({ items: [] })
      case '/api/ingestion':
        return Response.json({
          legacyFolder: false,
          working: true,
          lastIngestedAt: null,
          problems: [],
          moreProblems: 0,
          rescannedInTrash: 0,
        })
      default:
        return Response.json(
          { message: 'Unerwartete Anfrage.' },
          { status: 404 },
        )
    }
  })
  vi.stubGlobal('fetch', fetchMock)
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <SaveNoticeProvider>
        <MemoryRouter
          initialEntries={[
            { pathname: '/ablage/7', state: { returnTo: 'q=Energie' } },
          ]}
        >
          <Routes>
            <Route path="/ablage/:id" element={<LetterPage />} />
            <Route path="/ablage" element={<FilingPage />} />
          </Routes>
        </MemoryRouter>
      </SaveNoticeProvider>
    </QueryClientProvider>,
  )
  await user.click(await screen.findByRole('button', { name: 'Löschen' }))
  const dialog = within(
    screen.getByRole('dialog', { name: '1 Brief in den Papierkorb legen?' }),
  )
  await waitFor(() =>
    expect(
      dialog.getByRole('button', { name: 'In den Papierkorb' }),
    ).toBeEnabled(),
  )
  await user.click(dialog.getByRole('button', { name: 'In den Papierkorb' }))
  expect(await screen.findByText('1 Brief liegt im Papierkorb.')).toBeVisible()
  expect(screen.getByRole('heading', { name: 'Ablage' })).toBeVisible()
  expect(screen.getByLabelText('Suche im Brieftext')).toHaveValue('Energie')
  expect(
    fetchMock.mock.calls.filter(([path]) => path === '/api/documents/7'),
  ).toHaveLength(1)
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/trash',
    expect.objectContaining({ method: 'POST', body: '{"ids":[7]}' }),
  )
  await user.click(screen.getByRole('button', { name: 'Rückgängig' }))
  expect(await screen.findByText('1 Brief wiederhergestellt.')).toBeVisible()
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/trash/restore',
    expect.objectContaining({ method: 'POST', body: '{"ids":[7]}' }),
  )
})

it('creates an appointment from the letter with the fields entered by hand', async () => {
  const user = userEvent.setup()
  const reply = Promise.withResolvers<Response>()
  const requests = renderLetter({ ...analyzed, id: 3 }, (path, init) => {
    if (path === '/api/tasks' && init?.method === 'POST') return reply.promise
  })
  const tasks = within(await screen.findByRole('region', { name: 'Aufgaben' }))
  expect(tasks.queryByRole('listitem')).not.toBeInTheDocument()
  await user.click(tasks.getByRole('button', { name: 'Aufgabe anlegen' }))

  const dialogElement = screen.getByRole('dialog', { name: 'Aufgabe anlegen' })
  const dialog = within(dialogElement)
  const kind = dialog.getByRole('combobox', { name: 'Art' })
  expect(
    dialog.getAllByRole('option').map((option) => option.textContent),
  ).toEqual([
    'Termin',
    'Frist',
    'Einreichen',
    'Entscheiden',
    'Sonstiges',
    'Wiedervorlage',
  ])
  const title = dialog.getByLabelText('Titel')
  const date = dialog.getByLabelText('Datum')
  expect(title).toBeRequired()
  await user.selectOptions(kind, 'Wiedervorlage')
  expect(date).toBeRequired()
  expect(dialog.queryByLabelText('Uhrzeit')).not.toBeInTheDocument()
  expect(dialog.queryByLabelText('Ort')).not.toBeInTheDocument()
  await user.selectOptions(kind, 'Termin')
  expect(date).not.toBeRequired()
  await user.type(title, 'Zahnarzt')
  fireEvent.change(date, { target: { value: '2026-12-03' } })
  fireEvent.change(dialog.getByLabelText('Uhrzeit'), {
    target: { value: '09:30' },
  })
  await user.type(dialog.getByLabelText('Ort'), 'Praxis Muster')
  await user.selectOptions(kind, 'Frist')
  expect(dialog.queryByLabelText('Uhrzeit')).not.toBeInTheDocument()
  expect(dialog.queryByLabelText('Ort')).not.toBeInTheDocument()
  await user.selectOptions(kind, 'Termin')
  const submit = dialog.getByRole('button', { name: 'Aufgabe anlegen' })
  await submitTwice(submit)
  await waitFor(() => expect(submit).toBeDisabled())
  expect(submit).toHaveAttribute('aria-busy', 'true')
  expect(dialog.getByText('Wird gespeichert …')).toBeInTheDocument()
  expect(letterWrites(requests)).toEqual([
    [
      '/api/tasks',
      'POST',
      '{"documentId":3,"kind":"termin","title":"Zahnarzt","dueOn":"2026-12-03","dueTime":"09:30","place":"Praxis Muster"}',
    ],
  ])
  reply.resolve(Response.json({ id: 22 }, { status: 201 }))

  expect(requests).toHaveBeenCalledWith(
    '/api/tasks',
    expect.objectContaining({
      method: 'POST',
      body: '{"documentId":3,"kind":"termin","title":"Zahnarzt","dueOn":"2026-12-03","dueTime":"09:30","place":"Praxis Muster"}',
    }),
  )
  await waitFor(() => expect(dialogElement).not.toBeInTheDocument())
})

it('links a task that stands behind the same deadline on an earlier letter', async () => {
  renderLetter({
    ...analyzed,
    tasks: [
      {
        id: 11,
        version: '11:',
        source: 'ki',
        kind: 'frist',
        title: 'Nachweis einreichen',
        dueOn: '2026-11-27',
        dueTime: null,
        place: null,
        dueUncertain: false,
        state: 'offen',
        overdue: false,
        listed: false,
        deferral: null,
        doneAt: null,
        doneBy: null,
        note: null,
        changedByUser: false,
        alsoIn: [],
        doneBefore: null,
        standsBehind: {
          taskId: 7,
          documentId: 5,
          letterDate: '2026-11-01',
          receivedAt: '2026-11-01 09:00:00',
        },
        maybeSame: [],
        documentId: 7,
        letterPrivate: false,
        caseId: 15,
        caseTitle: 'Musterfrist',
        letterDate: '2026-11-03',
        letterDateState: 'gelesen',
        receivedAt: '2026-11-22 08:00:00',
        occasion: null,
        sender: null,
      },
    ],
  })
  const row = within(
    await screen.findByRole('listitem', { name: 'Nachweis einreichen' }),
  )
  expect(row.getByText('Offen', { exact: true })).toBeVisible()
  expect(
    row.getByRole('link', {
      name: 'Steht schon als Aufgabe am Brief vom 01.11.2026',
    }),
  ).toHaveAttribute('href', '/ablage/5#aufgabe-7')
  expect(
    row.queryByRole('link', { name: 'In „Zu erledigen“ zeigen' }),
  ).not.toBeInTheDocument()
})

it('shows which task is being taken back and confirms a done task as a page notice', async () => {
  const user = userEvent.setup()
  const undo = Promise.withResolvers<Response>()
  const deferredTask = {
    ...taskFixture,
    listed: false,
    deferral: {
      ...taskDeferralFixture,
      until: '2026-11-29',
      returnsOn: '2026-11-29',
      deferredAt: '2026-11-22 11:00:00.000',
    },
  }
  // Also deferred: it must not show the other task's running undo.
  const openTask = {
    ...deferredTask,
    id: 32,
    title: 'Zählerstand melden',
  }
  const requests = renderLetter(
    { ...analyzed, tasks: [deferredTask, openTask] },
    (path, init) => {
      if (path === '/api/tasks/undefer' && init?.method === 'POST')
        return undo.promise
      if (path === '/api/tasks/32/status' && init?.method === 'PUT')
        return new Response(null, { status: 204 })
    },
  )
  const deferred = within(
    await screen.findByRole('listitem', { name: 'Widerspruch einlegen' }),
  )
  const open = within(
    screen.getByRole('listitem', { name: 'Zählerstand melden' }),
  )
  const takeBack = deferred.getByRole('button', {
    name: 'Zurückstellen aufheben',
  })
  await user.click(takeBack)
  expect(takeBack).toHaveAttribute('aria-busy', 'true')
  expect(deferred.getByText('Wird aufgehoben …')).toBeInTheDocument()
  expect(open.queryByText('Wird aufgehoben …')).toBeNull()
  expect(
    open.getByRole('button', { name: 'Zurückstellen aufheben' }),
  ).not.toHaveAttribute('aria-busy')

  undo.resolve(Response.json({ ids: [31] }))
  await expectSaveNotice('Die Aufgabe ist wieder in der Liste.')
  await user.click(
    open.getByRole('button', { name: 'Erledigt: Zählerstand melden' }),
  )
  await expectSaveNotice('Aufgabe erledigt.')
  expect(
    letterWrites(requests).filter(([url]) => url === '/api/tasks/32/status'),
  ).toEqual([
    [
      '/api/tasks/32/status',
      'PUT',
      '{"status":"erledigt","seen":{"version":"31:"}}',
    ],
  ])
})

it.each([
  {
    button: 'Wirklich löschen',
    path: '/api/tasks/31',
    method: 'DELETE',
    body: undefined,
    notice: 'Aufgabe gelöscht.',
  },
  {
    button: 'Erledigt: Widerspruch einlegen',
    path: '/api/tasks/31/status',
    method: 'PUT',
    body: '{"status":"erledigt","seen":{"version":"31:"}}',
    notice: 'Aufgabe erledigt.',
  },
])(
  'ends the lock of $button with the answer while the letter reloads',
  async ({ button, path, method, body, notice }) => {
    const reply = Promise.withResolvers<Response>()
    const reload = Promise.withResolvers<Response>()
    let reads = 0
    const { user, fetchMock } = renderLetterOnPage(
      { ...analyzed, tasks: [taskFixture] },
      (url, init) => {
        if (url === '/api/documents/7' && init?.method === 'GET' && ++reads > 1)
          return reload.promise
        if (url === path && init?.method === method) return reply.promise
      },
    )
    const row = within(
      await screen.findByRole('listitem', { name: 'Widerspruch einlegen' }),
    )
    if (method === 'DELETE') {
      await user.click(row.getByRole('button', { name: 'Löschen' }))
      expect(row.getByRole('button', { name: 'Behalten' })).toBeVisible()
      expect(letterWrites(fetchMock)).toEqual([])
    }
    const action = row.getByRole('button', { name: button })
    await user.click(action)
    expect(action).toBeDisabled()
    expect(action).toHaveAttribute('aria-busy', 'true')

    reply.resolve(new Response(null, { status: 204 }))
    await expectSaveNotice(notice)
    if (method === 'DELETE') {
      // The confirmation closes: a second delete needs a new one.
      await waitFor(() => expect(action).not.toBeInTheDocument())
      expect(row.getByRole('button', { name: 'Löschen' })).toBeEnabled()
    } else {
      await waitFor(() => expect(action).toBeEnabled())
      expect(action).not.toHaveAttribute('aria-busy')
    }
    expect(reads).toBe(2)
    expect(letterWrites(fetchMock)).toEqual([[path, method, body]])
  },
)

it('unlocks undoing a deferral while the letter still reloads', async () => {
  const user = userEvent.setup()
  let deferred = true
  const reload = Promise.withResolvers<void>()
  const letterWithTask = () =>
    Response.json({
      ...analyzed,
      tasks: [
        {
          ...taskFixture,
          listed: !deferred,
          deferral: deferred
            ? {
                ...taskDeferralFixture,
                until: '2026-11-29',
                returnsOn: '2026-11-29',
                deferredAt: '2026-11-22 11:00:00.000',
              }
            : null,
        },
      ],
    })
  const requests = renderLetter(analyzed, (path, init) => {
    if (path === '/api/documents/7')
      return deferred ? letterWithTask() : reload.promise.then(letterWithTask)
    if (path === '/api/tasks/undefer' && init?.method === 'POST') {
      deferred = false
      return Response.json({ ids: [31] })
    }
  })
  const row = within(
    await screen.findByRole('listitem', { name: 'Widerspruch einlegen' }),
  )
  const undo = row.getByRole('button', { name: 'Zurückstellen aufheben' })
  await user.click(undo)
  // The undo is answered; reading the letter again is still under way.
  await waitFor(() =>
    expect(
      requests.mock.calls.filter(
        ([path, init]) =>
          path === '/api/documents/7' && (init?.method ?? 'GET') === 'GET',
      ).length,
    ).toBeGreaterThan(1),
  )
  await expectSaveNotice('Die Aufgabe ist wieder in der Liste.')
  await waitFor(() => expect(undo).toBeEnabled())
  expect(undo).not.toHaveAttribute('aria-busy')
  expect(
    letterWrites(requests).filter(([url]) => url === '/api/tasks/undefer'),
  ).toEqual([
    [
      '/api/tasks/undefer',
      'POST',
      '{"ids":[31],"deferredAt":"2026-11-22 11:00:00.000","undo":false}',
    ],
  ])

  reload.resolve()
  expect(await row.findByText('Offen', { exact: true })).toBeVisible()
})

it.each([
  {
    action: 'Rückgängig',
    body: '{"ids":[31],"deferredAt":"2026-11-22 11:00:00.000","undo":true}',
    message: 'Das Zurückstellen ist rückgängig gemacht.',
  },
  {
    action: 'Zurückstellen aufheben',
    body: '{"ids":[31],"deferredAt":"2026-11-22 11:00:00.000","undo":false}',
    message: 'Die Aufgabe ist wieder in der Liste.',
  },
])(
  'shows a deferred task badge and confirms $action in a save notice',
  async ({ action, body, message }) => {
    vi.stubGlobal('innerHeight', 800)
    const user = userEvent.setup()
    let deferred = false
    const reply = Promise.withResolvers<Response>()
    const requests = renderLetter(analyzed, (path, init) => {
      if (path === '/api/documents/7')
        return Response.json({
          ...analyzed,
          tasks: [
            {
              ...taskFixture,
              listed: !deferred,
              deferral: deferred
                ? {
                    ...taskDeferralFixture,
                    until: '2026-11-29',
                    returnsOn: '2026-11-29',
                    deferredAt: '2026-11-22 11:00:00.000',
                  }
                : null,
            },
          ],
        })
      if (path === '/api/payments/defer-choices')
        return Response.json({
          today: '2026-11-22',
          tomorrow: '2026-11-23',
          inAWeek: '2026-11-29',
          inAMonth: '2026-12-22',
          latest: '2029-11-24',
          daysBeforeDeadline: 3,
        })
      if (path === '/api/tasks/defer' && init?.method === 'POST') {
        deferred = true
        return Response.json({
          ids: [31],
          deferredAt: '2026-11-22 11:00:00.000',
          backBeforeDeadline: [],
        })
      }
      if (path === '/api/tasks/undefer' && init?.method === 'POST')
        return reply.promise
    })
    const card = await screen.findByRole('region', { name: 'Aufgaben' })
    vi.spyOn(card, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 650, 400, 100),
    )
    const tasks = within(card)
    await user.click(
      tasks.getByRole('button', {
        name: 'Zurückstellen: Widerspruch einlegen',
      }),
    )
    const dialog = within(
      screen.getByRole('dialog', { name: 'Aufgabe zurückstellen' }),
    )
    await dialog.findByRole('radio', { name: 'Eine Woche (bis 29.11.2026)' })
    await user.click(dialog.getByRole('button', { name: 'Zurückstellen' }))

    const row = within(
      await tasks.findByRole('listitem', { name: 'Widerspruch einlegen' }),
    )
    expect(
      await row.findByText('Zurückgestellt', { exact: true }),
    ).toBeVisible()
    expect(row.getByText('Kommt zurück am 29.11.2026')).toBeVisible()
    expect(
      row.getByRole('button', { name: 'Zurückstellen aufheben' }),
    ).toBeEnabled()
    expect(
      row.getByRole('link', { name: 'In „Zu erledigen“ zeigen' }),
    ).toHaveAttribute('href', '/zu-erledigen#aufgabe-31')
    expect(
      tasks.getByText('Aufgabe bis 29.11.2026 zurückgestellt.'),
    ).toBeVisible()
    const trigger = tasks.getByRole('button', { name: action })
    if (action === 'Rückgängig') await user.dblClick(trigger)
    else await user.click(trigger)
    expect(trigger).toBeDisabled()
    if (action === 'Rückgängig') {
      expect(trigger).toHaveAttribute('aria-busy', 'true')
      expect(tasks.getByText('Wird rückgängig gemacht …')).toBeInTheDocument()
    }
    expect(
      letterWrites(requests).filter(([url]) => url === '/api/tasks/undefer'),
    ).toEqual([['/api/tasks/undefer', 'POST', body]])
    deferred = false
    reply.resolve(Response.json({ ids: [31] }))
    expect(requests).toHaveBeenCalledWith(
      '/api/tasks/undefer',
      expect.objectContaining({
        method: 'POST',
        body,
      }),
    )
    const notice = await expectSaveNotice(message)
    expect(notice.closest('[data-position]')).toHaveAttribute(
      'data-position',
      'top',
    )
    expect(tasks.queryByText(message)).not.toBeInTheDocument()
    expect(row.getByText('Offen', { exact: true })).toBeVisible()
  },
)

function headSummary() {
  return screen.getByText('Kurzfassung:').nextElementSibling
}

it('shows the saved summary in the head and the new one right after saving', async () => {
  const { user } = renderLetterOnPage(analyzed, (path, init) => {
    if (path === '/api/documents/7' && init?.method === 'PATCH')
      return Response.json({
        ...analyzed,
        summary: 'Abschlag für Dezember\nZahlbar bis Monatsende',
        userFields: ['summary'],
      })
  })
  const form = await screen.findByRole('form', { name: 'Angaben' })
  expect(headSummary()).toHaveTextContent('Jahresabrechnung Strom')

  const summary = within(form).getByLabelText('Kurzfassung')
  await user.clear(summary)
  await user.type(summary, 'Abschlag für Dezember')
  // The head shows what is saved, not the draft.
  expect(headSummary()).toHaveTextContent('Jahresabrechnung Strom')
  await user.click(within(form).getByRole('button', { name: 'Speichern' }))
  await expectSaveNotice('Angaben gespeichert.')
  expect(headSummary()?.textContent).toBe(
    'Abschlag für Dezember\nZahlbar bis Monatsende',
  )
})

it.each([null, '   '])(
  'shows no summary in the head when there is none (%j)',
  async (summary) => {
    renderLetterOnPage({ ...analyzed, summary })
    await screen.findByRole('form', { name: 'Angaben' })
    expect(screen.queryByText('Kurzfassung:')).not.toBeInTheDocument()
  },
)

const headPayment = {
  id: 91,
  documentId: 7,
  status: 'bezahlt',
  amountCents: 4000,
  currency: 'EUR',
  recipient: 'Stadtwerke Beispielstadt',
  dueDate: null,
} as const

it('shows paid and open payments in the head as links without buttons', async () => {
  renderLetterOnPage({
    ...analyzed,
    payments: [
      headPayment,
      {
        id: 92,
        documentId: 8,
        status: 'offen',
        amountCents: 12550,
        currency: 'EUR',
        recipient: 'Erfundene Versicherung AG',
        dueDate: '2026-12-15',
      },
    ],
  })
  const head = within(
    await screen.findByRole('list', { name: 'Zahlungen zu Brief und Vorgang' }),
  )
  const links = head.getAllByRole('link')
  expect(links.map((link) => link.getAttribute('href'))).toEqual([
    '/zu-erledigen/91',
    '/zu-erledigen/92',
  ])
  expect(links.map((link) => link.textContent)).toEqual([
    '40,00 €an Stadtwerke BeispielstadtBezahlt',
    '125,50 €an Erfundene Versicherung AGOffenfällig 15.12.2026 · aus einem anderen Brief des Vorgangs',
  ])
  expect(head.queryByRole('button')).not.toBeInTheDocument()
  expect(
    screen.queryByRole('button', { name: /weitere Zahlungen/ }),
  ).not.toBeInTheDocument()
})

it('shows nothing about payments in the head when the letter has none', async () => {
  renderLetterOnPage(analyzed)
  await screen.findByRole('region', { name: 'Zahlungen' })
  expect(
    screen.queryByRole('list', { name: 'Zahlungen zu Brief und Vorgang' }),
  ).not.toBeInTheDocument()
})

it('shows three payments in the head and leads to the card for the others', async () => {
  const { user } = renderLetterOnPage({
    ...analyzed,
    payments: [1, 2, 3, 4, 5].map((n) => ({
      ...headPayment,
      id: 90 + n,
      documentId: 7 + n,
      recipient: `Empfänger ${n}`,
    })),
  })
  const head = within(
    await screen.findByRole('list', { name: 'Zahlungen zu Brief und Vorgang' }),
  )
  expect(head.getAllByRole('link').map((link) => link.textContent)).toEqual([
    '40,00 €an Empfänger 1Bezahltaus einem anderen Brief des Vorgangs',
    '40,00 €an Empfänger 2Bezahltaus einem anderen Brief des Vorgangs',
    '40,00 €an Empfänger 3Bezahltaus einem anderen Brief des Vorgangs',
  ])
  await user.click(
    screen.getByRole('button', { name: '+ 2 weitere Zahlungen' }),
  )
  expect(screen.getByRole('region', { name: 'Zahlungen' })).toHaveFocus()
})

it('refuses to save letter details offline and never resends them', async () => {
  const { user, fetchMock } = renderLetterOnPage(analyzed)
  const summary = await screen.findByLabelText('Kurzfassung')
  await user.clear(summary)
  await user.type(summary, 'Erfundene neue Kurzfassung')
  const save = screen.getByRole('button', { name: 'Speichern' })

  onTestFinished(() => onlineManager.setOnline(true))
  act(() => onlineManager.setOnline(false))
  await user.click(save)

  await expectSaveError(
    'Keine Verbindung. Es wurde nichts gespeichert. Versuch es noch einmal, wenn du wieder online bist.',
  )
  expect(save).toBeEnabled()
  expect(save).not.toHaveAttribute('aria-busy')
  expect(summary).toHaveValue('Erfundene neue Kurzfassung')
  expect(letterWrites(fetchMock)).toEqual([])
  await act(async () => onlineManager.setOnline(true))
  expect(letterWrites(fetchMock)).toEqual([])
})

it('blocks saving an unreadable letter date and guards leaving', async () => {
  const { user, fetchMock } = renderLetterOnPage(analyzed)
  const date = await screen.findByRole('textbox', { name: 'Datum' })
  const save = within(screen.getByRole('form', { name: 'Angaben' })).getByRole(
    'button',
    { name: 'Speichern' },
  )
  // Another change alone would allow saving; the unreadable date must not.
  await user.type(screen.getByLabelText('Kurzfassung'), ' ergänzt')
  expect(save).toBeEnabled()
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
  expect(letterWrites(fetchMock)).toEqual([])
  expect(screen.getByText('Nicht gespeichert')).toHaveTextContent(
    '✎ Nicht gespeichert',
  )
  await user.click(screen.getByRole('link', { name: 'Zurück zur Ablage' }))
  const dialog = await screen.findByRole('dialog', {
    name: 'Ungespeicherte Eingaben',
  })
  expect(dialog).toBeVisible()
  await user.click(within(dialog).getByRole('button', { name: 'Hierbleiben' }))
  await user.click(date)
  await user.type(date, '5.12.2026')
  expect(date).toHaveValue('15.12.2026')
  expect(date).not.toHaveAttribute('aria-describedby')
  expect(save).toBeEnabled()
  expect(letterWrites(fetchMock)).toEqual([])
})

it('does not wait with trash while "Analysieren" from the filing is on its way for this letter', async () => {
  const { client } = renderLetterOnPage(analyzed)
  const header = await screen.findByRole('heading', { level: 1 })
  expect(header).toBeVisible()
  expect(screen.getByRole('button', { name: 'Löschen' })).toBeEnabled()
  // Started in the filing for letters 3 and 7; the filing was left since.
  const reply = Promise.withResolvers<void>()
  let bulk!: Promise<unknown>
  act(() => {
    bulk = client
      .getMutationCache()
      .build(client, {
        mutationKey: ['documents', 'analyze'],
        mutationFn: () => reply.promise,
      })
      .execute([
        { id: 3, revision: 1 },
        { id: 7, revision: 7 },
      ])
  })
  // A request that arrives after the trash carries the old revision and
  // is refused by the server (#293).
  const trash = screen.getByRole('button', { name: 'Löschen' })
  expect(trash).toBeEnabled()
  expect(trash).not.toHaveAttribute('aria-busy')
  await userEvent.setup().click(trash)
  expect(
    await screen.findByRole('dialog', { name: /in den Papierkorb legen\?$/u }),
  ).toBeVisible()

  await act(async () => {
    reply.resolve()
    await bulk
  })
})

it('does not wait with trash for "Analysieren" of other letters', async () => {
  const { client } = renderLetterOnPage(analyzed)
  await screen.findByRole('heading', { level: 1 })
  const reply = Promise.withResolvers<void>()
  act(() => {
    void client
      .getMutationCache()
      .build(client, {
        mutationKey: ['documents', 'analyze'],
        mutationFn: () => reply.promise,
      })
      .execute([
        { id: 3, revision: 1 },
        { id: 8, revision: 7 },
      ])
  })
  expect(await screen.findByRole('button', { name: 'Löschen' })).toBeEnabled()
  reply.resolve()
})

it('runs "Jetzt analysieren" under the analysis key the filing waits for', async () => {
  const reply = Promise.withResolvers<Response>()
  const { user, client } = renderLetterOnPage(
    { ...pending, status: 'wartet', analysisWaitsUntil: null },
    (path, init) => {
      if (path === '/api/documents/7/analyze' && init?.method === 'POST')
        return reply.promise
    },
  )
  await user.click(
    await screen.findByRole('button', { name: 'Jetzt analysieren' }),
  )
  await waitFor(() =>
    expect(
      client.isMutating({ mutationKey: ['documents', 'analyze', 7] }),
    ).toBe(1),
  )
  reply.resolve(Response.json({ ...pending, analysisStatus: 'running' }))
  await waitFor(() =>
    expect(
      client.isMutating({ mutationKey: ['documents', 'analyze', 7] }),
    ).toBe(0),
  )
})
