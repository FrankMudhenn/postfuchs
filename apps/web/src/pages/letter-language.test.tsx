import '@testing-library/jest-dom/vitest'
import type { DocumentDetail } from '@postfuchs/shared'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { SaveNoticeProvider } from '@/components/save-notice'
import { setLanguage } from '@/lib/i18n'
import { LetterPage } from './letter'

afterEach(async () => {
  cleanup()
  await setLanguage('de')
  localStorage.clear()
  vi.unstubAllGlobals()
})

it('shows a letter on hold in English with its date and page count', async () => {
  const browserLanguages = vi
    .spyOn(navigator, 'languages', 'get')
    .mockReturnValue(['en-GB'])
  onTestFinished(() => browserLanguages.mockRestore())
  await setLanguage('en')
  const letter: DocumentDetail = {
    id: 7,
    analysisRevision: 7,
    letterDate: '2026-11-23',
    letterDateState: 'gelesen',
    receivedAt: '2026-11-24 08:00:00',
    docType: 'bescheid',
    sender: { id: 3, name: 'Cloudberry Council' },
    summary: null,
    originalFileName: 'example.pdf',
    source: 'scan',
    legacy: false,
    status: 'zu-viele-seiten',
    ocrStatus: 'pending',
    analysisStatus: 'pending',
    analysisCost: null,
    analysisWaitsUntil: null,
    letterState: null,
    sentToProvider: false,
    processingError: null,
    processingErrorCode: null,
    qualityWarning: null,
    analysisError: null,
    analysisErrorDetails: null,
    canRetry: false,
    canFileWithoutAnalysis: false,
    filedWithoutAnalysis: false,
    hasPdf: true,
    pageCount: 52,
    heldPageCount: 52,
    userFields: [],
    paymentDismissed: false,
    crossedHint: null,
    crossedOpened: false,
    tags: [],
    folders: [],
    removedFolders: [],
    case: null,
    contracts: [],
    onBehalf: null,
    payments: [],
    tasks: [],
  }
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (path) =>
      path === '/api/documents/7'
        ? Response.json(letter)
        : new Response(null, { status: 404 }),
    ),
  )
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })

  render(
    <QueryClientProvider client={client}>
      <SaveNoticeProvider>
        <MemoryRouter initialEntries={['/ablage/7']}>
          <Routes>
            <Route path="/ablage/:id" element={<LetterPage />} />
          </Routes>
        </MemoryRouter>
      </SaveNoticeProvider>
    </QueryClientProvider>,
  )

  expect(
    await screen.findByRole('heading', {
      name: 'Official notice from Cloudberry Council',
    }),
  ).toBeVisible()
  expect(screen.getAllByText('23/11/2026').length).toBeGreaterThan(0)
  expect(
    screen.getByText(
      'On hold: this letter has 52 pages. PostFuchs waits for you to start processing letters with more than 50 pages so it can process other letters.',
    ),
  ).toBeVisible()
  expect(screen.getByRole('button', { name: 'Process anyway' })).toBeVisible()
})
