import '@testing-library/jest-dom/vitest'
import type {
  DocumentDetail,
  PaymentDetail,
  SettledPaymentRef,
} from '@postfuchs/shared'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { SaveNoticeProvider } from '@/components/save-notice'
import { setLanguage } from '@/lib/i18n'
import { documentDefaults } from '@/test-fixtures/documents'
import { paymentDefaults, paymentDetailFields } from '@/test-fixtures/payments'
import { PaymentPage } from './payment'

afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
  await setLanguage('de')
})

const earlierPayment: SettledPaymentRef = {
  paymentId: 11,
  documentId: 21,
  status: 'bezahlt',
  amountCents: 4000,
  currency: 'EUR',
  paidAt: '2026-10-12',
  settledAt: '2026-10-12 09:00:00',
  paidCents: 4000,
}

const payment: PaymentDetail = {
  ...paymentDefaults(),
  ...paymentDetailFields(),
  stamp: 'stempel-1',
  id: 18,
  status: 'offen',
  amountCents: 4000,
  payableCents: 4000,
  currency: 'EUR',
  recipient: 'Fox Hill Council',
  dueDate: '2026-12-16',
  dunningLevel: 1,
  documentId: 7,
  letterDate: '2026-11-01',
  letterDateState: 'gelesen',
  receivedAt: '2026-11-02 08:00:00',
  sender: { id: 3, name: 'Fox Hill Council' },
  caseId: 4,
  letterSenderId: 3,
  relatedPaid: [
    earlierPayment,
    { ...earlierPayment, paymentId: 12, documentId: 22 },
  ],
  origin: 'ai',
  principalCents: 3500,
  iban: null,
  referenceText: null,
  uncertain: [],
}

const letter: DocumentDetail = {
  ...documentDefaults(),
  id: 7,
  analysisRevision: 0,
  letterDate: '2026-11-01',
  letterDateState: 'gelesen',
  receivedAt: '2026-11-02 08:00:00',
  docType: 'mahnung',
  sender: { id: 3, name: 'Fox Hill Council' },
  summary: 'Payment reminder',
  originalFileName: 'example-reminder.pdf',
  source: 'scan',
  status: 'fertig',
  ocrStatus: 'complete',
  analysisStatus: 'complete',
  hasPdf: false,
  pageCount: 0,
  sentToProvider: false,
}

it('shows the payment, its status, related payments and the settlement dialog in English', async () => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-GB'])
  await setLanguage('en')
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (url) => {
      if (url === '/api/payments/18') return Response.json(payment)
      if (url === '/api/documents/7') return Response.json(letter)
      return new Response(null, { status: 404 })
    }),
  )
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  })
  const user = userEvent.setup()
  render(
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

  expect(
    await screen.findByRole('heading', { name: 'Fox Hill Council: €40.00' }),
  ).toBeVisible()
  expect(screen.getByText('Open', { exact: true })).toBeVisible()
  expect(
    screen.getByText(/2 payments of the same amount from the same sender/u),
  ).toBeVisible()

  await user.click(screen.getByRole('button', { name: 'Mark as paid …' }))
  const dialog = within(
    screen.getByRole('dialog', { name: 'Mark 1 payment as paid?' }),
  )
  expect(
    dialog.getByRole('button', { name: 'Mark 1 payment as paid' }),
  ).toBeVisible()
  expect(dialog.getByLabelText('Amount transferred (optional)')).toBeVisible()
})

it('names the letters in the case with the English letter type', async () => {
  await setLanguage('en')
  const caseLetter = {
    id: 8,
    letterDate: '2026-10-01',
    receivedAt: '2026-10-02 08:00:00',
    docType: 'rechnung' as const,
    senderName: 'Fox Hill Council',
    summary: null,
    letterState: null,
  }
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (url) => {
      if (url === '/api/payments/18') return Response.json(payment)
      if (url === '/api/documents/7')
        return Response.json({
          ...letter,
          case: {
            id: 4,
            title: 'Example case',
            status: 'offen',
            documentCount: 1,
            documents: [caseLetter],
          },
        })
      return new Response(null, { status: 404 })
    }),
  )
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  })
  render(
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

  expect(
    await screen.findByRole('link', {
      name: /Invoice, Fox Hill Council$/u,
    }),
  ).toHaveAttribute('href', '/ablage/8')
})

function renderPaymentWithIban(overrides: Partial<PaymentDetail>) {
  const sender = { id: 3, name: 'Firma <info@firma.example>' }
  const detail: PaymentDetail = {
    ...payment,
    recipient: sender.name,
    sender,
    iban: 'DE89370400440532013000',
    relatedPaid: [],
    ...overrides,
  }
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (url) => {
      if (url === '/api/payments/18') return Response.json(detail)
      if (url === '/api/documents/7')
        return Response.json({ ...letter, sender })
      return new Response(null, { status: 404 })
    }),
  )
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  })
  render(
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

it('shows the full sender name and fraud guidance in the English new bank details warning', async () => {
  await setLanguage('en')
  renderPaymentWithIban({
    ibanWarning: { senderId: 3, trustedIbans: [], enteredByHand: false },
  })

  const warning = await screen.findByRole('alert', { name: 'New bank details' })
  expect(warning).toHaveTextContent(
    'Firma <info@firma.example> gives the IBAN DE89 3704 0044 0532 0130 00 here.',
  )
  expect(warning).toHaveTextContent(
    'You have yet to confirm an IBAN for this sender.',
  )
  expect(
    within(warning).getByText(
      'A change of bank details may be genuine, but it is also a common sign of invoice fraud. Check the new bank details, for example by calling a number you already know. Do not use the number in the letter. The GiroCode is only available once you have confirmed the new bank details.',
    ),
  ).toBeVisible()
})

it('explains why a payment without a sender needs a separate IBAN check', async () => {
  await setLanguage('en')
  const user = userEvent.setup()
  renderPaymentWithIban({
    sender: null,
    letterSenderId: null,
    uncertain: ['iban', 'amount'],
  })
  const warning = await screen.findByRole('alert', {
    name: 'IBAN without a sender',
  })
  expect(warning).toHaveTextContent(
    'This check applies only to this payment while you have it open.',
  )
  expect(screen.queryByRole('button', { name: 'Copy IBAN' })).toBeNull()
  await user.click(
    within(warning).getByRole('button', {
      name: 'I checked the IBAN for this payment',
    }),
  )
  expect(screen.getByRole('button', { name: 'Copy IBAN' })).toBeVisible()
  const code = within(screen.getByRole('region', { name: 'GiroCode' }))
  expect(code.queryByRole('img')).toBeNull()
  expect(
    code.getByText(
      'Uncertain details: Amount. Compare the details with the letter before scanning the GiroCode.',
    ),
  ).toBeVisible()
})

it('hides the GiroCode and asks to check the details again after switching to English', async () => {
  const user = userEvent.setup()
  renderPaymentWithIban({ uncertain: ['amount'] })
  const giroCode = within(
    await screen.findByRole('region', { name: 'GiroCode' }),
  )
  const confirm = await giroCode.findByRole('button', {
    name: 'Geprüft, GiroCode zeigen',
  })
  expect(giroCode.queryByRole('img')).not.toBeInTheDocument()
  await user.click(confirm)
  expect(
    await giroCode.findByRole('img', { name: 'GiroCode für die Banking-App' }),
  ).toBeVisible()

  await act(() => setLanguage('en'))

  expect(giroCode.queryByRole('img')).not.toBeInTheDocument()
  expect(
    giroCode.getByText(
      'Uncertain details: Amount. Compare the details with the letter before scanning the GiroCode.',
    ),
  ).toBeVisible()
  expect(
    giroCode.getByRole('button', { name: 'Checked, show GiroCode' }),
  ).toBeVisible()
})

it('reads the transferred amount in English notation and rejects the German one', async () => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US'])
  await setLanguage('en')
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (url) => {
      if (url === '/api/payments/18') return Response.json(payment)
      if (url === '/api/documents/7') return Response.json(letter)
      return new Response(null, { status: 404 })
    }),
  )
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  })
  const user = userEvent.setup()
  render(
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

  await user.click(
    await screen.findByRole('button', { name: 'Mark as paid …' }),
  )
  const dialog = within(
    screen.getByRole('dialog', { name: 'Mark 1 payment as paid?' }),
  )
  const field = dialog.getByLabelText('Amount transferred (optional)')

  await user.type(field, '40,00')
  expect(
    dialog.getByText('Enter an amount like 700.00 (dot before the cents).'),
  ).toBeVisible()
  expect(field).toHaveAttribute('aria-invalid', 'true')
  await user.clear(field)
  await user.type(field, '1,234')
  expect(
    dialog.getByText('Enter an amount like 700.00 (dot before the cents).'),
  ).toBeVisible()
  expect(field).toHaveAttribute('aria-invalid', 'true')
  await user.clear(field)
  await user.type(field, '40.00')
  expect(
    dialog.queryByText('Enter an amount like 700.00 (dot before the cents).'),
  ).not.toBeInTheDocument()
  expect(field).not.toHaveAttribute('aria-invalid')
})

async function openSettleDialogInEnglish() {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-GB'])
  await setLanguage('en')
  const requests: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (url, init) => {
      if (init?.method && init.method !== 'GET')
        requests.push(`${init.method} ${String(url)}`)
      if (url === '/api/payments/18') return Response.json(payment)
      if (url === '/api/documents/7') return Response.json(letter)
      return new Response(null, { status: 404 })
    }),
  )
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  })
  const user = userEvent.setup()
  render(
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
  await user.click(
    await screen.findByRole('button', { name: 'Mark as paid …' }),
  )
  const dialog = screen.getByRole('dialog', { name: 'Mark 1 payment as paid?' })
  return { user, dialog: within(dialog), requests }
}

it('blocks an amount typed in English after the language changes to German', async () => {
  const { user, dialog, requests } = await openSettleDialogInEnglish()
  await user.type(
    dialog.getByLabelText('Amount transferred (optional)'),
    '1.234',
  )

  await act(() => setLanguage('de'))

  expect(
    dialog.getByText('Die Sprache hat sich geändert. Bitte prüf den Betrag.'),
  ).toBeVisible()
  const submit = dialog.getByRole('button', {
    name: '1 Zahlung als bezahlt markieren',
  })
  expect(submit).toBeDisabled()
  await user.click(submit)
  expect(requests).toEqual([])
})

it('blocks a valid draft after the language changes until it is checked', async () => {
  const { user, dialog, requests } = await openSettleDialogInEnglish()
  // "40" is the same amount in both notations; it still waits for a check.
  await user.type(dialog.getByLabelText('Amount transferred (optional)'), '40')
  expect(
    dialog.getByRole('button', { name: 'Mark 1 payment as paid' }),
  ).toBeEnabled()

  await act(() => setLanguage('de'))

  const submit = dialog.getByRole('button', {
    name: '1 Zahlung als bezahlt markieren',
  })
  expect(submit).toBeDisabled()
  await user.click(submit)
  expect(requests).toEqual([])
  await user.click(dialog.getByRole('button', { name: 'Betrag stimmt' }))
  expect(
    dialog.queryByText('Die Sprache hat sich geändert. Bitte prüf den Betrag.'),
  ).not.toBeInTheDocument()
  expect(submit).toBeEnabled()
})
