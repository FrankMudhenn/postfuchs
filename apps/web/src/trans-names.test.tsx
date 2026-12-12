import '@testing-library/jest-dom/vitest'
import type {
  DocumentDetail,
  HistoryResponse,
  PaymentDetail,
  SenderDetail,
} from '@postfuchs/shared'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { HistoryPanel } from '@/components/history-panel'
import { SaveNoticeProvider } from '@/components/save-notice'
import { SettleDialog } from '@/components/settle-dialog'
import { setLanguage } from '@/lib/i18n'
import { LetterPage } from '@/pages/letter'
import { PaymentPage } from '@/pages/payment'
import { SenderPage } from '@/pages/sender'

afterEach(async () => {
  cleanup()
  vi.unstubAllGlobals()
  localStorage.clear()
  await setLanguage('de')
})

const name = 'Firma <info@firma.example>'

const letter: DocumentDetail = {
  id: 7,
  analysisRevision: 0,
  letterDate: '2026-11-01',
  letterDateState: 'gelesen',
  receivedAt: '2026-11-02 08:00:00',
  docType: 'rechnung',
  sender: { id: 3, name },
  summary: null,
  originalFileName: 'musterrechnung.pdf',
  source: 'scan',
  legacy: false,
  status: 'fertig',
  ocrStatus: 'complete',
  analysisStatus: 'complete',
  processingError: null,
  processingErrorCode: null,
  qualityWarning: null,
  analysisError: null,
  analysisErrorDetails: null,
  canRetry: false,
  canFileWithoutAnalysis: false,
  filedWithoutAnalysis: false,
  hasPdf: false,
  pageCount: 0,
  heldPageCount: null,
  userFields: [],
  paymentDismissed: false,
  crossedHint: null,
  crossedOpened: false,
  analysisCost: null,
  analysisWaitsUntil: null,
  letterState: null,
  sentToProvider: false,
  tags: [],
  folders: [],
  removedFolders: [],
  case: null,
  contracts: [],
  onBehalf: null,
  payments: [],
  tasks: [],
}

const payment: PaymentDetail = {
  stamp: 'stempel-1',
  id: 18,
  status: 'offen',
  amountCents: 4000,
  payableCents: 4000,
  currency: 'EUR',
  recipient: name,
  dueDate: null,
  dunningLevel: 0,
  overdue: false,
  occasion: null,
  documentId: 7,
  letterDate: '2026-11-01',
  letterDateState: 'gelesen',
  receivedAt: '2026-11-02 08:00:00',
  sender: { id: 3, name },
  caseId: 4,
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
  claimOwnerId: null,
  letterSenderId: 3,
  paidInCase: null,
  remainder: null,
  relatedPaid: [],
  caseUncertain: false,
  sameFileOpen: [],
  deferral: null,
  origin: 'ai',
  userFields: [],
  letterInvoiceNumber: null,
  crossedHint: null,
  crossedOpened: false,
  principalCents: null,
  iban: 'DE89370400440532013000',
  invalidIban: null,
  referenceText: null,
  uncertain: [],
  creditor: null,
}

function mockApi(responses: Record<string, unknown>) {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (url) =>
      typeof url === 'string' && Object.hasOwn(responses, url)
        ? Response.json(responses[url])
        : new Response(null, { status: 404 }),
    ),
  )
}

function renderView(element: ReactNode, path = '/', route = path) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  })
  render(
    <QueryClientProvider client={client}>
      <SaveNoticeProvider>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path={route} element={element} />
          </Routes>
        </MemoryRouter>
      </SaveNoticeProvider>
    </QueryClientProvider>,
  )
}

function renderSettleDialog(detail: PaymentDetail) {
  renderView(
    <SettleDialog
      request={{ status: 'bezahlt', payments: [detail] }}
      onClose={vi.fn()}
      onConflict={vi.fn()}
      onSettled={vi.fn()}
    />,
  )
  return within(
    screen.getByRole('dialog', { name: '1 Zahlung als bezahlt markieren?' }),
  )
}

it('zeigt den Empfängernamen und den Link zur früheren Zahlung im Bezahlt-Dialog', () => {
  const dialog = renderSettleDialog({
    ...payment,
    relatedPaid: [
      {
        paymentId: 11,
        documentId: null,
        status: 'bezahlt',
        amountCents: 4000,
        currency: 'EUR',
        paidAt: '2026-10-12',
        settledAt: '2026-10-12 09:00:00',
        paidCents: 4000,
      },
    ],
  })

  const item = dialog.getByRole('listitem')
  expect(item).toBeVisible()
  expect(item).toHaveTextContent(
    /^Firma <info@firma\.example>: eine Zahlung über/u,
  )
  expect(
    within(item).getByRole('link', { name: 'Frühere Zahlung' }),
  ).toHaveAttribute('href', '/zu-erledigen/11')
})

it('zeigt den Empfängernamen und den Link zur möglichen Überweisung im Bezahlt-Dialog', () => {
  const dialog = renderSettleDialog({
    ...payment,
    possibleTransfers: [
      {
        id: 12,
        amountCents: 4000,
        currency: 'EUR',
        paidAt: null,
        note: null,
        assignedCents: 0,
        unassignedCents: 4000,
        paymentCount: 0,
      },
    ],
  })

  const item = dialog.getByRole('listitem')
  expect(item).toBeVisible()
  expect(item).toHaveTextContent('Firma <info@firma.example>:')
  expect(
    within(item).getByRole('link', { name: 'Überweisung' }),
  ).toHaveAttribute('href', '/ueberweisungen/12')
})

it('zeigt den vollständigen Absendernamen in der Warnung zur neuen Bankverbindung', async () => {
  const detail: PaymentDetail = {
    ...payment,
    ibanWarning: { senderId: 3, trustedIbans: [], enteredByHand: false },
  }
  mockApi({ '/api/payments/18': detail, '/api/documents/7': letter })
  renderView(<PaymentPage />, '/zu-erledigen/18', '/zu-erledigen/:id')

  const warning = await screen.findByRole('alert', {
    name: 'Neue Bankverbindung',
  })
  expect(warning).toBeVisible()
  expect(warning).toHaveTextContent(
    'Firma <info@firma.example> nennt hier die IBAN DE89 3704 0044 0532 0130 00.',
  )
})

it('verlinkt den vollständigen Absendernamen in der Briefüberschrift', async () => {
  mockApi({ '/api/documents/7': letter })
  renderView(<LetterPage />, '/ablage/7', '/ablage/:id')

  const heading = await screen.findByRole('heading', {
    level: 1,
    name: 'Rechnung von Firma <info@firma.example>',
  })
  expect(
    within(heading).getByRole('link', { name: 'Firma <info@firma.example>' }),
  ).toHaveAttribute('href', '/absender/3')
})

it('verlinkt den vollständigen Namen im Hinweis zum Auftraggeber', async () => {
  const detail: DocumentDetail = {
    ...letter,
    sender: null,
    onBehalf: { creditor: { id: 19, name }, creditorCaseFound: true },
  }
  mockApi({ '/api/documents/7': detail })
  renderView(<LetterPage />, '/ablage/7', '/ablage/:id')

  const link = await screen.findByRole('link', {
    name: 'Firma <info@firma.example>',
  })
  expect(link).toHaveAttribute('href', '/absender/19')
  expect(link.closest('p')).toHaveTextContent(
    'Schreibt im Auftrag von Firma <info@firma.example>.',
  )
})

it('verlinkt im Verlauf den Brief mit seinem vollständigen Dateinamen', async () => {
  const invoice = {
    id: 12,
    docType: 'rechnung',
    letterDate: '2026-11-01',
    receivedAt: '2026-11-02 08:00:00',
    fileName: 'a<b>.pdf',
    phone: null,
  }
  const history: HistoryResponse = {
    letters: [invoice, { ...invoice, id: 13, fileName: 'rechnung.pdf' }],
    defaultDocumentId: 13,
    entries: [
      {
        id: 7,
        letter: invoice,
        kind: 'notiz',
        text: 'Unterlagen geprüft.',
        event: null,
        contactName: null,
        contactPhone: null,
        occurredAt: '2026-11-20T09:00:00.000Z',
        createdBy: null,
        updatedAt: null,
        updatedBy: null,
        followUp: null,
        relatedNoteId: null,
        relatedTaskId: null,
      },
    ],
  }
  mockApi({ '/api/documents/13/history': history })
  renderView(<HistoryPanel scope={{ documentId: 13 }} />)

  expect(
    await screen.findByRole('link', { name: /a<b>\.pdf/u }),
  ).toHaveAttribute('href', '/ablage/12')
})

it('verlinkt den vollständigen Namen im Vorschlag für denselben Absender', async () => {
  const sender: SenderDetail = {
    id: 7,
    name: 'Testabsender',
    kind: 'firma',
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
    history: { transfers: [], entries: [], yearTotals: [] },
    onBehalfLetters: [],
    suggestions: [{ other: { id: 8, name }, reasons: ['iban'] }],
  }
  mockApi({ '/api/senders/7': sender })
  renderView(<SenderPage />, '/absender/7', '/absender/:id')

  const suggestions = within(
    await screen.findByRole('region', { name: 'Vorschläge' }),
  )
  const link = suggestions.getByRole('link', {
    name: 'Firma <info@firma.example>',
  })
  expect(link).toHaveAttribute('href', '/absender/8')
  expect(link.closest('p')).toHaveTextContent(
    /^Vielleicht derselbe wie Firma <info@firma\.example>$/u,
  )
})
