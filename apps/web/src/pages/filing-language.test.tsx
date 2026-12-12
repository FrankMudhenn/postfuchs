import '@testing-library/jest-dom/vitest'
import type { DocumentListItem } from '@postfuchs/shared'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { IngestionBanner } from '@/components/ingestion-banner'
import { SaveNoticeProvider } from '@/components/save-notice'
import { setServerTimeZone } from '@/lib/calendar'
import { setLanguage } from '@/lib/i18n'
import { FilingPage } from './filing'

afterEach(async () => {
  cleanup()
  await setLanguage('de')
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  setServerTimeZone('')
})

const letter: DocumentListItem = {
  id: 21,
  letterDate: '2026-11-18',
  receivedAt: '2026-11-19 08:00:00',
  summary: null,
  docType: 'bescheid',
  sender: null,
  originalFileName: 'otter-pond.pdf',
  source: 'scan',
  legacy: false,
  status: 'fertig',
  qualityWarning: null,
  caseId: null,
  openPaymentId: null,
  openTaskId: null,
  openTaskDocumentId: null,
  letterState: null,
  tags: [],
  folders: [],
}

it('shows the archive, letter count and a letter date in English', async () => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-GB'])
  await setLanguage('en')
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input) => {
      const url = String(input).split('?')[0]
      switch (url) {
        case '/api/documents':
          return Response.json({
            items: [
              letter,
              { ...letter, id: 22, originalFileName: 'wombat-park.pdf' },
            ],
            total: 26,
            pageSize: 20,
            page: 1,
            pageCount: 2,
            refresh: null,
          })
        case '/api/documents/filters':
          return Response.json({ senders: [], tags: [], years: [], cases: [] })
        case '/api/folders':
          return Response.json({
            setUp: true,
            folders: [],
            all: { letterCount: 26, years: [] },
            unfiled: { letterCount: 2, years: [] },
          })
        case '/api/ingestion':
          return Response.json({
            working: true,
            legacyFolder: false,
            lastIngestedAt: null,
            problems: [],
            moreProblems: 0,
            rescannedInTrash: 0,
          })
      }
      throw new Error(`Unexpected request: ${url}`)
    }),
  )
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/ablage?ordner=alle&groesse=20']}>
        <SaveNoticeProvider>
          <FilingPage />
        </SaveNoticeProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )

  expect(
    screen.getByRole('heading', { name: 'Archive', level: 1 }),
  ).toBeVisible()
  const letters = within(screen.getByRole('region', { name: 'Letters' }))
  expect(await letters.findByText('26 letters')).toBeVisible()
  const pager = screen.getByRole('navigation', {
    name: 'Pagination at the top',
  })
  expect(within(pager).getByText('Page 1 of 2 · 26 letters')).toBeVisible()
  const row = screen
    .getByRole('link', { name: 'otter-pond.pdf' })
    .closest('li')!
  expect(within(row).getByText('18/11/2026')).toBeVisible()
  expect(within(row).getByText('Official notice')).toBeVisible()
})

it('shows inbox problems, their date and the additional problem count in English', async () => {
  setServerTimeZone('UTC')
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-GB'])
  await setLanguage('en')
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input) => {
      if (String(input) !== '/api/ingestion')
        throw new Error(`Unexpected request: ${String(input)}`)
      return Response.json({
        working: false,
        legacyFolder: false,
        lastIngestedAt: null,
        problems: [
          {
            kind: 'unreadable',
            folder: 'scan',
            fileName: 'otter-pond.pdf',
            since: '2026-11-18T10:15:00Z',
            count: null,
          },
        ],
        moreProblems: 2,
        rescannedInTrash: 0,
      })
    }),
  )
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <IngestionBanner />
      </MemoryRouter>
    </QueryClientProvider>,
  )

  const inbox = await screen.findByRole('region', { name: 'Inbox problems' })
  expect(within(inbox).getByText('Cannot read file')).toBeVisible()
  expect(
    within(inbox).getByText('“otter-pond.pdf” in scan folder'),
  ).toBeVisible()
  expect(within(inbox).getByText('Since 18 Nov 2026, 10:15')).toBeVisible()
  expect(within(inbox).getByText('There are 2 more problems.')).toBeVisible()
})
