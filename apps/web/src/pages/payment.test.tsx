import '@testing-library/jest-dom/vitest'
import type { DocumentDetail, PaymentDetail } from '@postfuchs/shared'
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
import { afterEach, expect, it, onTestFinished, vi, type Mock } from 'vitest'
import { SaveNoticeProvider } from '@/components/save-notice'
import { setLanguage } from '@/lib/i18n'
import { documentDefaults } from '@/test-fixtures/documents'
import { paymentDefaults, paymentDetailFields } from '@/test-fixtures/payments'
import { PaymentPage } from './payment'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const payment: PaymentDetail = {
  ...paymentDefaults(),
  ...paymentDetailFields(),
  stamp: 'stempel-1',
  id: 18,
  status: 'offen',
  amountCents: 4000,
  payableCents: 4000,
  currency: 'EUR',
  recipient: 'Stadtwerke Beispielstadt',
  dueDate: '2026-12-16',
  dunningLevel: 0,
  documentId: 7,
  letterDate: '2026-11-01',
  letterDateState: 'gelesen',
  receivedAt: '2026-11-02 08:00:00',
  sender: { id: 3, name: 'Erfundene Energie AG' },
  caseId: 4,
  letterSenderId: 3,
  origin: 'ai',
  letterInvoiceNumber: 'RE-81',
  principalCents: 3500,
  iban: 'DE89370400440532013000',
  referenceText: 'Kd 4711',
  uncertain: [],
}

const letter: DocumentDetail = {
  ...documentDefaults(),
  id: 7,
  analysisRevision: 0,
  letterDate: '2026-11-01',
  letterDateState: 'gelesen',
  receivedAt: '2026-11-02 08:00:00',
  docType: 'rechnung',
  sender: { id: 3, name: 'Erfundene Energie AG' },
  summary: 'Jahresabrechnung Strom',
  originalFileName: 'musterrechnung.pdf',
  source: 'scan',
  status: 'fertig',
  ocrStatus: 'complete',
  analysisStatus: 'complete',
  hasPdf: true,
  pageCount: 2,
  sentToProvider: false,
}

function renderPayment(
  detail: PaymentDetail,
  search = '',
  loadLetter = (): Response | Promise<Response> => Response.json(letter),
  respond?: (
    path: string,
    init?: RequestInit,
  ) => Response | Promise<Response> | undefined,
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const fetchMock = vi.fn<typeof fetch>(async (path, init) => {
    const response = respond?.(String(path), init)
    if (response) return response
    if (path === '/api/payments/18') {
      if (init?.method === 'PUT') return new Response(null, { status: 204 })
      return Response.json(detail)
    }
    if (path === '/api/documents/7') return loadLetter()
    return Response.json({ message: 'Unerwartete Anfrage.' }, { status: 404 })
  })
  vi.stubGlobal('fetch', fetchMock)
  mountPayment(client, search)
  return { user: userEvent.setup(), fetchMock, client }
}

function mountPayment(client: QueryClient, search = '') {
  render(
    <QueryClientProvider client={client}>
      <SaveNoticeProvider>
        <MemoryRouter initialEntries={[`/zu-erledigen/18${search}`]}>
          <Routes>
            <Route path="/zu-erledigen/:id" element={<PaymentPage />} />
          </Routes>
        </MemoryRouter>
      </SaveNoticeProvider>
    </QueryClientProvider>,
  )
}

const harborCase = {
  id: 64,
  title: 'Hafenbeleuchtung Nord',
  status: 'offen',
  documentCount: 1,
  documents: [],
} as const

it('shows the letter’s case with a link and a button to change it', async () => {
  const { user } = renderPayment(payment, '', () =>
    Response.json({ ...letter, case: harborCase }),
  )
  const card = within(await screen.findByRole('region', { name: 'Vorgang' }))
  expect(card.getByRole('heading', { name: 'Vorgang' })).toBeVisible()
  expect(
    card.getByRole('link', { name: 'Hafenbeleuchtung Nord' }),
  ).toHaveAttribute('href', '/ablage?vorgang=64')
  expect(card.getByRole('button', { name: 'Vorgang ändern' })).toHaveAttribute(
    'aria-haspopup',
    'dialog',
  )

  // Detaching stays on the letter page: here the payment would keep its case.
  await user.click(card.getByRole('button', { name: 'Vorgang ändern' }))
  const dialog = within(
    screen.getByRole('dialog', { name: 'Vorgang zuordnen' }),
  )
  expect(
    dialog.getByRole('radio', { name: 'Neuen Vorgang anlegen' }),
  ).toBeVisible()
  expect(
    dialog.queryByRole('radio', { name: 'Keinem Vorgang zuordnen' }),
  ).toBeNull()
})

it('assigns the case of the payment’s letter through the shared dialog', async () => {
  const { user, fetchMock } = renderPayment(
    { ...payment, caseUncertain: true },
    '',
    undefined,
    (path, init) => {
      if (path === '/api/documents/case-choices') {
        return Response.json({
          cases: [
            {
              id: 64,
              title: 'Hafenbeleuchtung Nord',
              status: 'offen',
              documentCount: 1,
              sender: letter.sender,
              lastLetter: null,
              state: null,
            },
          ],
        })
      }
      if (path === '/api/documents/7/case' && init?.method === 'PUT') {
        return Response.json({ ...letter, case: harborCase })
      }
    },
  )
  const card = within(await screen.findByRole('region', { name: 'Vorgang' }))
  expect(
    card.getByText('Der Brief ist keinem Vorgang zugeordnet.'),
  ).toBeVisible()
  expect(
    screen.getByText(/Zuordnen kannst du ihn unten unter „Vorgang“\./u),
  ).toBeVisible()
  await user.click(card.getByRole('button', { name: 'Vorgang zuordnen' }))
  const dialog = within(
    screen.getByRole('dialog', { name: 'Vorgang zuordnen' }),
  )
  expect(dialog.getByText('Stadtwerke Beispielstadt · 40,00 €')).toBeVisible()
  const cases = within(
    await dialog.findByRole('region', {
      name: 'Vorgänge von Erfundene Energie AG',
    }),
  )
  await user.click(cases.getByRole('radio', { name: /Hafenbeleuchtung Nord/u }))
  await user.click(dialog.getByRole('button', { name: 'Zuordnen' }))
  expect(
    await card.findByRole('link', { name: 'Hafenbeleuchtung Nord' }),
  ).toHaveAttribute('href', '/ablage?vorgang=64')
  expect(card.getByRole('status')).toHaveTextContent(
    'Vorgang „Hafenbeleuchtung Nord“ zugeordnet.',
  )
  expect(screen.queryByRole('dialog', { name: 'Vorgang zuordnen' })).toBeNull()
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/documents/7/case',
    expect.objectContaining({ method: 'PUT', body: '{"caseId":64}' }),
  )
})

it('shows a message in the case card when the payment’s letter is gone', async () => {
  renderPayment({
    ...payment,
    status: 'bezahlt',
    documentId: null,
    letterDeletedAt: '2026-11-18 10:00:00',
  })
  const card = within(await screen.findByRole('region', { name: 'Vorgang' }))
  expect(
    card.getByText(
      'Der Brief zu dieser Zahlung ist gelöscht. Den Vorgang kannst du hier nicht mehr ändern.',
    ),
  ).toBeVisible()
  expect(card.queryByRole('button')).toBeNull()
  expect(card.queryByRole('link')).toBeNull()
})

it('says the letter is in the trash when it can still be restored', async () => {
  renderPayment({
    ...payment,
    status: 'bezahlt',
    documentId: null,
    letterDeletedAt: '2026-11-18 10:00:00',
    letterInTrash: true,
  })
  const card = within(await screen.findByRole('region', { name: 'Vorgang' }))
  expect(
    card.getByText(
      'Der Brief zu dieser Zahlung liegt im Papierkorb. Den Vorgang kannst du hier nicht ändern.',
    ),
  ).toBeVisible()
  expect(card.queryByRole('button')).toBeNull()
})

async function submittedPayment(fetchMock: Mock<typeof fetch>) {
  const request = await waitFor(() => {
    const put = fetchMock.mock.calls.find(
      ([path, init]) => path === '/api/payments/18' && init?.method === 'PUT',
    )
    expect(put).toBeDefined()
    return put
  })
  return JSON.parse(String(request?.[1]?.body)) as unknown
}

it('shows the expired remainder confirmation on an opened crossed reminder', async () => {
  renderPayment({
    ...payment,
    amountCents: 13000,
    payableCents: 13000,
    principalCents: 12000,
    dunningLevel: 1,
    crossedOpened: true,
    remainder: {
      remainderCents: 500,
      basisCents: 12500,
      confirmedAt: '2026-11-22 11:00:00.000',
      confirmedBy: null,
      current: false,
    },
  })

  expect(
    await screen.findByText('Bestätigung passt nicht mehr', { exact: true }),
  ).toBeVisible()
  expect(screen.getByText(/Es zählt wieder der volle Betrag\./u)).toBeVisible()
  expect(
    screen.getByRole('button', { name: 'Bestätigung zurücknehmen' }),
  ).toBeVisible()
})

it.each([
  [true, 'Von dir eingetragene Bankverbindung – bitte prüfen'],
  [false, 'Neue Bankverbindung – bitte prüfen'],
])(
  'shows the warning for an IBAN entered by hand: %s',
  async (enteredByHand, title) => {
    renderPayment({
      ...payment,
      ibanWarning: { senderId: 3, trustedIbans: [], enteredByHand },
    })
    const warning = within(
      await screen.findByRole('alert', { name: 'Neue Bankverbindung' }),
    )
    expect(warning.getByText(title, { exact: true })).toBeVisible()
    const giroCode = within(screen.getByRole('region', { name: 'GiroCode' }))
    expect(
      giroCode.queryByRole('img', { name: 'GiroCode für die Banking-App' }),
    ).not.toBeInTheDocument()
  },
)

it.each(['bezahlt', 'nicht_zu_bezahlen'] as const)(
  'only allows the invoice number to change when the payment is %s',
  async (status) => {
    const { user, fetchMock } = renderPayment({
      ...payment,
      status,
      settledAt: '2026-11-20 08:00:00',
    })
    await user.click(await screen.findByRole('button', { name: 'Korrigieren' }))
    const dialog = within(
      await screen.findByRole('dialog', { name: 'Zahlung korrigieren' }),
    )
    expect(dialog.getByLabelText('Betrag', { exact: true })).toBeDisabled()
    expect(dialog.getByLabelText('IBAN')).toBeDisabled()
    expect(dialog.getByLabelText('Rechnungsnummer')).toBeEnabled()
    expect(dialog.getByLabelText('Rechnungsnummer')).toHaveValue('RE-81')
    await user.clear(dialog.getByLabelText('Rechnungsnummer'))
    await user.type(dialog.getByLabelText('Rechnungsnummer'), 'RE-82')
    await user.click(dialog.getByRole('button', { name: 'Speichern' }))
    expect(await submittedPayment(fetchMock)).toEqual({
      amountCents: 4000,
      principalCents: 3500,
      currency: 'EUR',
      recipient: 'Stadtwerke Beispielstadt',
      iban: 'DE89370400440532013000',
      referenceText: 'Kd 4711',
      dueDate: '2026-12-16',
      invoiceNumber: 'RE-82',
      confirmed: [],
      stamp: 'stempel-1',
    })
  },
)

it('opens the correction form directly from the link on the letter', async () => {
  renderPayment(payment, '?korrigieren=1')
  const dialog = within(
    await screen.findByRole('dialog', { name: 'Zahlung korrigieren' }),
  )
  expect(dialog.getByLabelText('Betrag', { exact: true })).toHaveValue('40,00')
  expect(dialog.getByLabelText('Fälligkeit')).toHaveValue('16.12.2026')
})

function setWideScreen(matches: boolean) {
  vi.stubGlobal('matchMedia', () => ({
    matches,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }))
}

it.each([false, true])(
  'keeps an open preview but waits for a connection when reopening offline (wide: %s)',
  async (wide) => {
    setWideScreen(wide)
    const { client, user } = renderPayment(payment, '', undefined, (path) =>
      path === '/api/documents/7/text'
        ? Response.json({ pages: ['Erfundener Brieftext'] })
        : undefined,
    )
    const preview = () =>
      wide
        ? screen.queryByTitle('PDF: Rechnung von Erfundene Energie AG')
        : screen.queryByRole('img', { name: 'Seite 1' })
    await waitFor(() => expect(preview()).toBeVisible())
    const readText = async () => {
      await user.click(screen.getByRole('button', { name: 'Text' }))
      expect(await screen.findByText('Erfundener Brieftext')).toBeVisible()
      await user.click(screen.getByRole('button', { name: 'Bild' }))
    }
    await readText()
    const original = preview()
    onTestFinished(() => onlineManager.setOnline(true))
    act(() => {
      onlineManager.setOnline(false)
      // A paused background refresh must keep the already displayed letter.
      void client.invalidateQueries()
    })
    expect(preview()).toBe(original)

    cleanup()
    mountPayment(client)
    expect(preview()).not.toBeInTheDocument()
    const offline = 'Die Briefvorschau erscheint, sobald du wieder online bist.'
    expect(screen.getByText(offline)).toBeVisible()
    await readText()

    await user.click(screen.getByRole('button', { name: 'Korrigieren' }))
    const dialog = within(
      await screen.findByRole('dialog', { name: 'Zahlung korrigieren' }),
    )
    if (!wide) await user.click(dialog.getByRole('button', { name: 'Brief' }))
    expect(dialog.queryByRole('img', { name: 'Seite 1' })).toBeNull()
    expect(dialog.getByText(offline)).toBeVisible()

    await act(async () => onlineManager.setOnline(true))
    expect(await dialog.findByRole('img', { name: 'Seite 1' })).toBeVisible()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(preview()).toBeVisible())
  },
)

it('shows the letter next to the correction form using the loaded letter', async () => {
  setWideScreen(true)
  const { user, fetchMock } = renderPayment(payment)
  await screen.findByTitle('PDF: Rechnung von Erfundene Energie AG')
  const trigger = screen.getByRole('button', { name: 'Korrigieren' })
  await user.click(trigger)
  const dialog = screen.getByRole('dialog', { name: 'Zahlung korrigieren' })
  const amount = within(dialog).getByLabelText('Betrag', { exact: true })
  // Page images, not the embedded PDF: it would keep the keyboard.
  const pdf = within(dialog).getByRole('img', { name: 'Seite 1' })
  expect(amount).toHaveFocus()
  expect(pdf).toBeVisible()
  expect(pdf).toHaveAttribute('src', '/api/documents/7/pages/1')
  expect(
    within(dialog).queryByTitle('PDF: Rechnung von Erfundene Energie AG'),
  ).toBeNull()
  expect(
    amount.compareDocumentPosition(pdf) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy()
  expect(
    fetchMock.mock.calls.filter(([path]) => path === '/api/documents/7'),
  ).toHaveLength(1)
  await user.keyboard('{Escape}')
  expect(dialog).not.toBeInTheDocument()
  expect(trigger).toHaveFocus()
})

it('switches between the mobile correction form and page images without losing the amount', async () => {
  setWideScreen(false)
  const { user } = renderPayment(payment)
  await user.click(await screen.findByRole('button', { name: 'Korrigieren' }))
  const dialog = within(
    screen.getByRole('dialog', { name: 'Zahlung korrigieren' }),
  )
  const amount = dialog.getByLabelText('Betrag', { exact: true })
  const form = dialog.getByRole('button', { name: 'Formular' })
  const preview = dialog.getByRole('button', { name: 'Brief' })
  expect(amount).toHaveFocus()
  expect(form).toHaveAttribute('aria-pressed', 'true')
  await user.clear(amount)
  await user.type(amount, '45,50')
  await user.click(preview)
  expect(preview).toHaveAttribute('aria-pressed', 'true')
  expect(amount).toBeInTheDocument()
  expect(amount).not.toBeVisible()
  expect(await dialog.findByRole('img', { name: 'Seite 1' })).toHaveAttribute(
    'src',
    '/api/documents/7/pages/1',
  )
  expect(dialog.getByRole('img', { name: 'Seite 2' })).toBeVisible()
  await user.click(form)
  expect(amount).toBeVisible()
  expect(amount).toHaveValue('45,50')
})

it('keeps the correction form usable while the letter loads and when it cannot be loaded', async () => {
  setWideScreen(true)
  const response = Promise.withResolvers<Response>()
  const { user } = renderPayment(
    payment,
    '?korrigieren=1',
    () => response.promise,
  )
  const dialog = within(
    await screen.findByRole('dialog', { name: 'Zahlung korrigieren' }),
  )
  const amount = dialog.getByLabelText('Betrag', { exact: true })
  expect(dialog.getByRole('status')).toHaveTextContent('Brief wird geladen …')
  await user.clear(amount)
  await user.type(amount, '62,00')
  response.resolve(Response.json({ message: 'Brief fehlt.' }, { status: 404 }))
  expect(
    await dialog.findByText('Der Brief lässt sich gerade nicht anzeigen.'),
  ).toBeVisible()
  expect(amount).toHaveValue('62,00')
  expect(dialog.getByRole('button', { name: 'Speichern' })).toBeEnabled()
})

it.each([
  { checked: true, confirmed: ['amount'] },
  { checked: false, confirmed: [] },
])(
  'sends only the fields checked as reviewed (amount checked: $checked)',
  async ({ checked, confirmed }) => {
    const { user, fetchMock } = renderPayment(
      {
        ...payment,
        uncertain: ['amount'],
        referenceText: 'Rechnung 123\nKunde 456',
        letterInvoiceNumber: 'RE-81 ',
      },
      '?korrigieren=1',
    )
    const dialog = within(
      await screen.findByRole('dialog', { name: 'Zahlung korrigieren' }),
    )
    const checkbox = dialog.getByRole('checkbox', { name: 'Betrag geprüft' })
    expect(checkbox).not.toBeChecked()
    if (checked) await user.click(checkbox)
    await user.click(dialog.getByRole('button', { name: 'Speichern' }))

    expect(await submittedPayment(fetchMock)).toMatchObject({
      confirmed,
      stamp: 'stempel-1',
    })
  },
)

it('keeps the opening values in the correction form when the detail changes', async () => {
  const { user, fetchMock, client } = renderPayment(payment, '?korrigieren=1')
  const dialog = within(
    await screen.findByRole('dialog', { name: 'Zahlung korrigieren' }),
  )
  const original = fetchMock.getMockImplementation()!
  fetchMock.mockImplementation(async (path, init) =>
    path === '/api/payments/18' && init?.method === 'GET'
      ? Response.json({
          ...payment,
          stamp: 'stempel-2',
          amountCents: 4200,
          payableCents: 4200,
        })
      : original(path, init),
  )
  await act(() =>
    client.invalidateQueries({ queryKey: ['payments', 'detail', 18] }),
  )

  expect(dialog.getByLabelText('Betrag')).toHaveValue('40,00')
  await user.click(dialog.getByRole('button', { name: 'Speichern' }))
  expect(await submittedPayment(fetchMock)).toMatchObject({
    amountCents: 4000,
    stamp: 'stempel-1',
  })
  expect(
    await screen.findByText('Stadtwerke Beispielstadt: 42,00 €'),
  ).toBeVisible()
})

it('keeps the edited amount and opening stamp after the payment reloads', async () => {
  const { user, fetchMock, client } = renderPayment(payment, '?korrigieren=1')
  const dialog = within(
    await screen.findByRole('dialog', { name: 'Zahlung korrigieren' }),
  )
  const amount = dialog.getByLabelText('Betrag')
  await user.clear(amount)
  await user.type(amount, '99,00')

  const original = fetchMock.getMockImplementation()!
  fetchMock.mockImplementation(async (path, init) => {
    if (path === '/api/payments/18' && init?.method === 'PUT')
      return Response.json(
        { message: 'Die Zahlung wurde inzwischen geändert.' },
        { status: 409 },
      )
    if (path === '/api/payments/18')
      return Response.json({
        ...payment,
        stamp: 'stempel-2',
        amountCents: 4200,
        payableCents: 4200,
      })
    return original(path, init)
  })
  const queryKey = ['payments', 'detail', 18]
  await act(() => client.invalidateQueries({ queryKey }))
  expect(client.getQueryData(queryKey)).toMatchObject({ stamp: 'stempel-2' })
  expect(amount).toHaveValue('99,00')

  await user.click(dialog.getByRole('button', { name: 'Speichern' }))
  expect(await submittedPayment(fetchMock)).toMatchObject({
    amountCents: 9900,
    stamp: 'stempel-1',
  })
  expect(await dialog.findByRole('alert')).toHaveTextContent(
    'Die Zahlung wurde inzwischen geändert.',
  )
  expect(amount).toHaveValue('99,00')
  await user.click(dialog.getByRole('button', { name: 'Abbrechen' }))
  expect(
    await screen.findByText('Stadtwerke Beispielstadt: 42,00 €'),
  ).toBeVisible()
})

it('asks the user to enter the recipient when no name was read', async () => {
  renderPayment(
    { ...payment, recipient: 'Unbekannt', uncertain: ['recipient'] },
    '?korrigieren=1',
  )
  const dialog = within(
    await screen.findByRole('dialog', { name: 'Zahlung korrigieren' }),
  )
  expect(
    dialog.queryByRole('checkbox', { name: 'Empfänger geprüft' }),
  ).not.toBeInTheDocument()
  expect(
    dialog.getByText('Bitte trag den Empfänger aus dem Brief ein.'),
  ).toBeVisible()
})

it('saves a new due date with the stored zero amounts', async () => {
  const { user, fetchMock } = renderPayment(
    { ...payment, principalCents: 0, amountCents: 0, payableCents: 0 },
    '?korrigieren=1',
  )
  const dialog = within(
    await screen.findByRole('dialog', { name: 'Zahlung korrigieren' }),
  )
  const dueDate = dialog.getByLabelText('Fälligkeit')
  await user.clear(dueDate)
  await user.type(dueDate, '24.12.2026')
  await user.click(dialog.getByRole('button', { name: 'Speichern' }))

  expect(await submittedPayment(fetchMock)).toMatchObject({
    amountCents: 0,
    principalCents: 0,
    dueDate: '2026-12-24',
  })
  expect(dialog.queryByRole('alert')).not.toBeInTheDocument()
})

it('shows the confirmation badge next to the amount of a detected payment', async () => {
  renderPayment({ ...payment, origin: 'ai', userFields: ['amount'] })

  const amount = within(await screen.findByText('Betrag', { exact: true }))
  expect(amount.getByText('von dir bestätigt', { exact: true })).toBeVisible()
})

it('labels a manual payment without showing a field confirmation badge', async () => {
  renderPayment({ ...payment, origin: 'user', userFields: ['amount'] })

  expect(
    await screen.findByText('Von dir angelegt', { exact: true }),
  ).toBeVisible()
  expect(
    screen.queryByText('von dir bestätigt', { exact: true }),
  ).not.toBeInTheDocument()
})

it('shows a multiline payment reference on one line in the correction form', async () => {
  const { user } = renderPayment({
    ...payment,
    referenceText: 'Rechnung 123\nKunde 456',
  })

  await user.click(await screen.findByRole('button', { name: 'Korrigieren' }))
  const dialog = within(
    await screen.findByRole('dialog', { name: 'Zahlung korrigieren' }),
  )
  expect(dialog.getByLabelText('Verwendungszweck')).toHaveValue(
    'Rechnung 123 Kunde 456',
  )
})

it('withdraws the GiroCode when a refreshed payment has an uncertain amount', async () => {
  const { client, fetchMock } = renderPayment(payment)
  const giroCode = () =>
    screen.queryByRole('img', { name: 'GiroCode für die Banking-App' })
  await waitFor(() => expect(giroCode()).toBeVisible())

  fetchMock.mockImplementation(async (path) => {
    if (path === '/api/payments/18')
      return Response.json({
        ...payment,
        amountCents: 90000,
        payableCents: 90000,
        uncertain: ['amount'],
      })
    return Response.json(letter)
  })
  await client.invalidateQueries({ queryKey: ['payments', 'detail', 18] })

  const region = await screen.findByRole('region', { name: 'GiroCode' })
  expect(
    await within(region).findByText(/Unsicher erkannt: Betrag/u),
  ).toBeVisible()
  expect(giroCode()).not.toBeInTheDocument()
})

it('closes a stale removal dialog and reloads without substituting refetched values', async () => {
  const { user, fetchMock, client } = renderPayment(payment)
  await user.click(await screen.findByRole('button', { name: 'Entfernen' }))
  const dialog = screen.getByRole('dialog', { name: 'Zahlung entfernen?' })
  const original = fetchMock.getMockImplementation()!
  const changed = {
    ...payment,
    stamp: 'stempel-2',
    status: 'ersetzt',
    amountCents: 8800,
    payableCents: 8800,
  }
  const message =
    'Die Zahlung wurde inzwischen geändert. Bitte lade die Seite neu.'
  const submitted: unknown[] = []
  let conflicted = false
  let readsAfterConflict = 0
  fetchMock.mockImplementation(async (url, init) => {
    if (url === '/api/payments/18') {
      if (init?.method === 'DELETE') {
        submitted.push(JSON.parse(String(init.body)) as unknown)
        conflicted = true
        return Response.json({ code: 'seen-changed', message }, { status: 409 })
      }
      if (init?.method === 'GET') {
        if (!conflicted) return Response.json(changed)
        readsAfterConflict += 1
        return Response.json({
          ...changed,
          stamp: 'stempel-3',
          amountCents: 7700,
          payableCents: 7700,
        })
      }
    }
    return original(url, init)
  })
  client.setQueryData(['payments', 'detail', 18], changed)
  await user.click(within(dialog).getByRole('button', { name: 'Entfernen' }))
  await waitFor(() => expect(dialog).not.toBeInTheDocument())
  expect(await screen.findByText(message)).toBeVisible()
  expect(await screen.findByRole('heading', { name: /77,00/u })).toBeVisible()
  expect(readsAfterConflict).toBeGreaterThan(0)
  expect(submitted).toEqual([{ stamp: 'stempel-1' }])
})

it('confirms a remainder and withdraws the confirmation with save notices', async () => {
  const paidInCase = {
    paidCents: 3500,
    suggestedRemainderCents: 500,
    invoiceNumberMatches: true,
    payments: [
      {
        paymentId: 96,
        documentId: 19,
        status: 'bezahlt' as const,
        amountCents: 3500,
        paidCents: 3500,
        currency: 'EUR',
        paidAt: '2026-10-10',
        settledAt: '2026-10-10 18:00:00',
      },
    ],
  }
  let confirmed = false
  const { user } = renderPayment(
    { ...payment, paidInCase },
    '',
    undefined,
    (path, init) => {
      if (path === '/api/payments/18' && (init?.method ?? 'GET') === 'GET')
        return Response.json({
          ...payment,
          paidInCase,
          payableCents: confirmed ? 500 : 4000,
          remainder: confirmed
            ? {
                confirmedAt: '2026-11-22 11:00:00.000',
                remainderCents: 500,
                basisCents: 4000,
                current: true,
                confirmedBy: null,
              }
            : null,
        })
      if (path === '/api/payments/18/remainder' && init?.method === 'POST') {
        confirmed = true
        return Response.json({ ok: true })
      }
      if (path === '/api/payments/18/remainder' && init?.method === 'DELETE') {
        confirmed = false
        return Response.json({ ok: true })
      }
    },
  )
  await user.click(
    await screen.findByRole('button', {
      name: /^Noch offen: 5,00\s€ bestätigen$/u,
    }),
  )
  expect(
    await screen.findByText('Restbetrag bestätigt.', { exact: true }),
  ).toBeVisible()
  await user.click(
    await screen.findByRole('button', { name: 'Bestätigung zurücknehmen' }),
  )
  const dialog = screen.getByRole('dialog', {
    name: 'Bestätigung zurücknehmen?',
  })
  await user.click(
    within(dialog).getByRole('button', { name: 'Bestätigung zurücknehmen' }),
  )
  await waitFor(() => expect(dialog).not.toBeInTheDocument())
  expect(
    await screen.findByText('Bestätigung zurückgenommen.', { exact: true }),
  ).toBeVisible()
})

it('preserves the seen remainder when it changes while the withdrawal dialog is open', async () => {
  const remainder = {
    confirmedAt: '2026-11-22 11:00:00.000',
    remainderCents: 500,
    basisCents: 4000,
    current: true,
    confirmedBy: null,
  }
  const { user, fetchMock, client } = renderPayment({
    ...payment,
    payableCents: 500,
    remainder,
  })
  await user.click(
    await screen.findByRole('button', { name: 'Bestätigung zurücknehmen' }),
  )
  const dialog = screen.getByRole('dialog', {
    name: 'Bestätigung zurücknehmen?',
  })
  const changed = {
    ...payment,
    payableCents: 600,
    stamp: 'stempel-2',
    remainder: {
      ...remainder,
      remainderCents: 600,
      confirmedAt: '2026-11-22 12:00:00.000',
    },
  }
  const original = fetchMock.getMockImplementation()!
  const message =
    'Die Angaben haben sich inzwischen geändert. Bitte prüfe den Restbetrag.'
  const submitted: unknown[] = []
  fetchMock.mockImplementation(async (url, init) => {
    if (url === '/api/payments/18') return Response.json(changed)
    if (url === '/api/payments/18/remainder' && init?.method === 'DELETE') {
      submitted.push(JSON.parse(String(init.body)) as unknown)
      return Response.json({ code: 'seen-changed', message }, { status: 409 })
    }
    return original(url, init)
  })
  client.setQueryData(['payments', 'detail', 18], changed)
  await user.click(
    within(dialog).getByRole('button', { name: 'Bestätigung zurücknehmen' }),
  )
  await waitFor(() => expect(dialog).not.toBeInTheDocument())
  expect(await screen.findByText(message)).toBeVisible()
  expect(await screen.findByText(/^Noch offen: 6,00/u)).toBeVisible()
  expect(submitted).toEqual([{ stamp: 'stempel-1' }])
})

it('closes a stale settle dialog, preserves what it showed and reloads the changed currency', async () => {
  const { user, fetchMock, client } = renderPayment({
    ...payment,
    currency: 'USD',
  })
  await user.click(
    await screen.findByRole('button', { name: 'Als bezahlt markieren …' }),
  )
  const dialog = screen.getByRole('dialog', {
    name: '1 Zahlung als bezahlt markieren?',
  })
  await user.type(
    within(dialog).getByLabelText('Überwiesener Betrag (freiwillig)'),
    '40,00',
  )
  const original = fetchMock.getMockImplementation()!
  const changed = { ...payment, currency: 'CHF', stamp: 'stempel-2' }
  const message =
    'Die Zahlung wurde inzwischen geändert. Bitte prüfe die Währung.'
  const submitted: unknown[] = []
  fetchMock.mockImplementation(async (url, init) => {
    if (url === '/api/payments/18') return Response.json(changed)
    if (url === '/api/payments/settle' && init?.method === 'POST') {
      submitted.push(JSON.parse(String(init.body)) as unknown)
      return Response.json({ code: 'seen-changed', message }, { status: 409 })
    }
    return original(url, init)
  })
  const countReads = () =>
    fetchMock.mock.calls.filter(
      ([path, init]) => path === '/api/payments/18' && init?.method === 'GET',
    ).length
  await act(() =>
    client.invalidateQueries({ queryKey: ['payments', 'detail', 18] }),
  )
  expect(
    await screen.findByText(/Stadtwerke Beispielstadt: 40,00\s*CHF/u),
  ).toBeVisible()
  expect(dialog).toHaveAccessibleDescription(/40,00\s*\$/u)
  const readsBefore = countReads()
  await user.click(
    within(dialog).getByRole('button', {
      name: '1 Zahlung als bezahlt markieren',
    }),
  )
  await waitFor(() => expect(dialog).not.toBeInTheDocument())
  expect(await screen.findByText(message)).toBeVisible()
  await waitFor(() => expect(countReads()).toBeGreaterThan(readsBefore))
  expect(await screen.findByRole('heading', { name: /CHF/u })).toBeVisible()
  await user.click(
    screen.getByRole('button', { name: 'Als bezahlt markieren …' }),
  )
  const refreshedDialog = screen.getByRole('dialog', {
    name: '1 Zahlung als bezahlt markieren?',
  })
  expect(within(refreshedDialog).getByText(/40,00\s*CHF/u)).toBeVisible()
  expect(submitted).toEqual([
    {
      ids: [18],
      status: 'bezahlt',
      paidAt: null,
      note: '',
      expected: [{ id: 18, stamp: 'stempel-1' }],
      transfer: { amountCents: 4000, iban: 'DE89370400440532013000' },
    },
  ])
})

it('closes the settle dialog and reloads the detail when the payment is gone', async () => {
  const { user, fetchMock } = renderPayment(payment)
  await user.click(
    await screen.findByRole('button', { name: 'Als bezahlt markieren …' }),
  )
  const dialog = screen.getByRole('dialog', {
    name: '1 Zahlung als bezahlt markieren?',
  })
  const original = fetchMock.getMockImplementation()!
  const message = 'Die Zahlung wurde nicht gefunden.'
  let gone = false
  fetchMock.mockImplementation(async (path, init) => {
    if (path === '/api/payments/settle' && init?.method === 'POST') {
      gone = true
      return Response.json({ message }, { status: 404 })
    }
    if (path === '/api/payments/18' && gone)
      return Response.json(
        { message: 'Diese Zahlung gibt es nicht mehr.' },
        { status: 404 },
      )
    return original(path, init)
  })

  await user.click(
    within(dialog).getByRole('button', {
      name: '1 Zahlung als bezahlt markieren',
    }),
  )
  await waitFor(() => expect(dialog).not.toBeInTheDocument())
  expect(await screen.findByText(message)).toBeVisible()
  await waitFor(() =>
    expect(
      screen.queryByRole('heading', { name: /Stadtwerke Beispielstadt/u }),
    ).toBeNull(),
  )
})

it('asks to check an uncertain IBAN before showing a GiroCode', async () => {
  renderPayment({
    ...payment,
    uncertain: ['iban'],
  })
  const region = within(await screen.findByRole('region', { name: 'GiroCode' }))
  expect(
    await region.findByRole('button', { name: 'Geprüft, GiroCode zeigen' }),
  ).toBeVisible()
  expect(
    region.queryByRole('img', { name: 'GiroCode für die Banking-App' }),
  ).toBeNull()
})

it.each(['ai', 'user'] as const)(
  'limits an IBAN check without a letter sender to this open payment and revision (%s)',
  async (origin) => {
    // The case has a sender. It cannot vouch for the letter's bank details.
    const detail: PaymentDetail = {
      ...payment,
      letterSenderId: null,
      origin,
      uncertain: origin === 'ai' ? ['iban'] : [],
    }
    const { user, client, fetchMock } = renderPayment(detail, '', () =>
      Response.json({ ...letter, sender: null }),
    )
    const copy = () => screen.queryByRole('button', { name: 'IBAN kopieren' })
    const code = () =>
      screen.queryByRole('img', { name: 'GiroCode für die Banking-App' })
    const check = { name: 'IBAN für diese Zahlung geprüft' }
    await screen.findByRole('region', { name: 'GiroCode' })
    expect(copy()).toBeNull()
    expect(code()).toBeNull()
    const warning = await screen.findByRole('alert', {
      name: 'IBAN ohne Absender',
    })
    expect(warning).toHaveTextContent('DE89 3704 0044 0532 0130 00')
    await user.click(within(warning).getByRole('button', check))
    expect(copy()).toBeVisible()
    expect(code()).toBeVisible()
    expect(
      fetchMock.mock.calls.some(([, init]) => init?.method === 'POST'),
    ).toBe(false)

    const key = ['payments', 'detail', 18]
    for (const change of [
      { stamp: 'stempel-2', payableCents: 3200 },
      { stamp: 'stempel-3', iban: 'DE02120300000000202051' },
      { stamp: 'stempel-1' },
      { id: 19, stamp: 'stempel-4' },
    ]) {
      act(() => {
        client.setQueryData(key, { ...detail, ...change })
      })
      const button = await screen.findByRole('button', check)
      expect(copy()).toBeNull()
      expect(code()).toBeNull()
      await user.click(button)
      expect(code()).toBeVisible()
    }
  },
)

it.each([
  { status: 'bezahlt', iban: 'DE89370400440532013000' },
  { status: 'offen', iban: null },
] as const)(
  'skips the sender check for $status with IBAN $iban',
  async ({ status, iban }) => {
    renderPayment({
      ...payment,
      status,
      iban,
      sender: null,
      letterSenderId: null,
    })
    await screen.findByRole('region', { name: 'Zahlungsdetails' })
    expect(
      screen.queryByRole('alert', { name: 'IBAN ohne Absender' }),
    ).toBeNull()
    expect(
      screen.queryByRole('img', { name: 'GiroCode für die Banking-App' }),
    ).toBeNull()
  },
)

it('confirms the bank account once and keeps a failure in the save notice until dismissed', async () => {
  const response = Promise.withResolvers<Response>()
  const { user, fetchMock } = renderPayment(
    {
      ...payment,
      ibanWarning: { senderId: 3, trustedIbans: [], enteredByHand: false },
    },
    '',
    undefined,
    (path, init) =>
      path === '/api/senders/3/ibans' && init?.method === 'POST'
        ? response.promise
        : undefined,
  )
  const warning = within(
    await screen.findByRole('alert', { name: 'Neue Bankverbindung' }),
  )
  await user.click(
    warning.getByRole('button', { name: 'Bankverbindung bestätigen …' }),
  )
  const confirm = warning.getByRole('button', {
    name: 'Ja, geprüft – Bankverbindung stimmt',
  })
  const cancel = warning.getByRole('button', { name: 'Abbrechen' })
  act(() => {
    fireEvent.click(confirm)
    fireEvent.click(confirm)
  })

  await waitFor(() => expect(confirm).toHaveAttribute('aria-busy', 'true'))
  expect(confirm).toBeDisabled()
  expect(cancel).toBeDisabled()
  expect(warning.getByText('Wird bestätigt …')).toHaveAttribute(
    'aria-live',
    'polite',
  )
  expect(document.querySelectorAll('button[aria-busy="true"]')).toHaveLength(1)
  await user.click(confirm)
  expect(
    fetchMock.mock.calls.filter(([path]) => path === '/api/senders/3/ibans'),
  ).toEqual([
    [
      '/api/senders/3/ibans',
      expect.objectContaining({
        method: 'POST',
        body: '{"iban":"DE89370400440532013000"}',
      }),
    ],
  ])

  response.resolve(
    Response.json(
      { message: 'Die Bankverbindung konnte nicht bestätigt werden.' },
      { status: 500 },
    ),
  )
  const error = await screen.findByText(
    'Die Bankverbindung konnte nicht bestätigt werden.',
    { exact: true },
  )
  expect(error).toHaveAttribute('role', 'alert')
  expect(screen.getByRole('main')).not.toContainElement(error)
  await user.click(cancel)
  expect(error).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Meldung schließen' }))
  expect(error).not.toBeInTheDocument()
})

it('only removes a payment once and keeps the confirmation open while the request runs', async () => {
  const response = Promise.withResolvers<Response>()
  const { user, fetchMock } = renderPayment(
    payment,
    '',
    undefined,
    (path, init) =>
      path === '/api/payments/18' && init?.method === 'DELETE'
        ? response.promise
        : undefined,
  )
  await user.click(await screen.findByRole('button', { name: 'Entfernen' }))
  const dialog = screen.getByRole('dialog', { name: 'Zahlung entfernen?' })
  const confirm = within(dialog).getByRole('button', { name: 'Entfernen' })
  const cancel = within(dialog).getByRole('button', { name: 'Abbrechen' })
  const close = within(dialog).getByRole('button', { name: 'Schließen' })
  act(() => {
    fireEvent.click(confirm)
    fireEvent.click(confirm)
  })

  await waitFor(() => expect(confirm).toHaveAttribute('aria-busy', 'true'))
  expect(confirm).toBeDisabled()
  expect(cancel).toBeDisabled()
  expect(close).toBeDisabled()
  expect(within(dialog).getByText('Wird entfernt …')).toHaveAttribute(
    'aria-live',
    'polite',
  )
  expect(document.querySelectorAll('button[aria-busy="true"]')).toHaveLength(1)
  await user.click(confirm)
  await user.click(cancel)
  await user.click(close)
  await user.keyboard('{Escape}')
  expect(dialog).toBeVisible()
  expect(
    fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE'),
  ).toEqual([
    [
      '/api/payments/18',
      expect.objectContaining({
        method: 'DELETE',
        body: '{"stamp":"stempel-1"}',
      }),
    ],
  ])

  response.resolve(
    Response.json(
      { message: 'Die Zahlung konnte nicht entfernt werden.' },
      { status: 500 },
    ),
  )
  expect(await within(dialog).findByRole('alert')).toHaveTextContent(
    'Die Zahlung konnte nicht entfernt werden.',
  )
  await user.click(cancel)
  expect(dialog).not.toBeInTheDocument()
})

it('only submits a correction once and prevents closing the payment form while saving', async () => {
  const response = Promise.withResolvers<Response>()
  const { user, fetchMock } = renderPayment(
    payment,
    '?korrigieren=1',
    undefined,
    (path, init) =>
      path === '/api/payments/18' && init?.method === 'PUT'
        ? response.promise
        : undefined,
  )
  const dialog = await screen.findByRole('dialog', {
    name: 'Zahlung korrigieren',
  })
  const submit = within(dialog).getByRole<HTMLButtonElement>('button', {
    name: 'Speichern',
  })
  const close = within(dialog).getByRole('button', { name: 'Schließen' })
  const cancel = within(dialog).getByRole('button', { name: 'Abbrechen' })
  act(() => {
    fireEvent.submit(submit.form!)
    fireEvent.submit(submit.form!)
  })

  await waitFor(() => expect(submit).toHaveAttribute('aria-busy', 'true'))
  expect(submit).toBeDisabled()
  expect(close).toBeDisabled()
  expect(cancel).toBeDisabled()
  expect(within(dialog).getByText('Wird gespeichert …')).toHaveAttribute(
    'aria-live',
    'polite',
  )
  expect(document.querySelectorAll('button[aria-busy="true"]')).toHaveLength(1)
  await user.click(submit)
  await user.click(cancel)
  await user.click(close)
  await user.keyboard('{Escape}')
  expect(dialog).toBeVisible()
  expect(
    fetchMock.mock.calls.filter(([, init]) => init?.method === 'PUT'),
  ).toHaveLength(1)

  response.resolve(new Response(null, { status: 204 }))
  await waitFor(() => expect(dialog).not.toBeInTheDocument())
})

it('refuses to reopen a payment offline and never resends it', async () => {
  const { user, fetchMock } = renderPayment({
    ...payment,
    status: 'bezahlt',
    paidAt: '2026-11-20',
    settledAt: '2026-11-20 08:00:00',
  })
  const reopen = await screen.findByRole('button', { name: 'Wieder öffnen' })
  const requests = () =>
    fetchMock.mock.calls.filter(([path]) => path === '/api/payments/reopen')

  onTestFinished(() => onlineManager.setOnline(true))
  act(() => onlineManager.setOnline(false))
  await user.click(reopen)

  expect(
    await screen.findByText(
      'Keine Verbindung. Es wurde nichts gespeichert. Versuch es noch einmal, wenn du wieder online bist.',
    ),
  ).toBeVisible()
  expect(reopen).toBeEnabled()
  expect(reopen).not.toHaveAttribute('aria-busy')
  expect(requests()).toHaveLength(0)
  await act(async () => onlineManager.setOnline(true))
  expect(requests()).toHaveLength(0)
  expect(reopen).toBeVisible()
})

async function switchToEnglish() {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-GB'])
  onTestFinished(() => setLanguage('de'))
  await act(() => setLanguage('en'))
}

it.each([
  ['Betrag', '1.234'],
  ['Hauptforderung', '35,5'],
])(
  'waits for a check of the typed %s after the language changes and sends nothing',
  async (label, typed) => {
    const { user, fetchMock } = renderPayment(payment, '?korrigieren=1')
    const dialog = within(
      await screen.findByRole('dialog', { name: 'Zahlung korrigieren' }),
    )
    const field = dialog.getByLabelText(label, { exact: true })
    await user.clear(field)
    await user.type(field, typed)
    expect(field).not.toHaveAttribute('aria-describedby')

    await switchToEnglish()

    expect(field).toHaveValue(typed)
    expect(field).toHaveAccessibleDescription(
      'The language has changed. Please check the amount. The amount is correct',
    )
    expect(
      dialog.getByText('The language has changed. Please check the amount.'),
    ).toBeVisible()
    expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled()
    await user.type(field, '{Enter}')
    expect(
      fetchMock.mock.calls.filter(([, init]) => init?.method === 'PUT'),
    ).toEqual([])
  },
)
