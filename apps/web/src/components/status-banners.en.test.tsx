import '@testing-library/jest-dom/vitest'
import type { IngestionStatus } from '@postfuchs/shared'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { setLanguage } from '@/lib/i18n'
import { StatusBanners } from './status-banners'

afterEach(async () => {
  cleanup()
  vi.unstubAllGlobals()
  localStorage.clear()
  await setLanguage('de')
})

it.each([
  [1, 'One scanned letter is already in the bin. It was not filed twice.'],
  [2, '2 scanned letters are already in the bin. They were not filed twice.'],
])(
  'shows the notice for %i rescanned letters in English',
  async (count, message) => {
    await setLanguage('en')
    vi.stubGlobal('fetch', (async (input) =>
      input === '/api/ingestion'
        ? Response.json({
            working: true,
            lastIngestedAt: null,
            problems: [],
            moreProblems: 0,
            rescannedInTrash: count,
            legacyFolder: false,
          } satisfies IngestionStatus)
        : new Response(null, { status: 404 })) satisfies typeof fetch)
    const client = new QueryClient({
      defaultOptions: { queries: { gcTime: 0 } },
    })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <StatusBanners />
        </MemoryRouter>
      </QueryClientProvider>,
    )

    const notice = within(
      await screen.findByRole('region', { name: 'Rescanned letters' }),
    )
    expect(notice.getByText(message)).toBeVisible()
    expect(notice.getByRole('link', { name: 'Go to the bin' })).toHaveAttribute(
      'href',
      '/papierkorb',
    )
  },
)
