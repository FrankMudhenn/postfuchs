import '@testing-library/jest-dom/vitest'
import type { SessionResponse, StatusResponse } from '@postfuchs/shared'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { sessionOptions } from '@/lib/api'
import { setLanguage } from '@/lib/i18n'
import { statusOptions } from '@/lib/status'
import { AboutPage } from './about'

afterEach(async () => {
  cleanup()
  localStorage.clear()
  await setLanguage('de')
})

it('shows the About page and its external links in English', async () => {
  await setLanguage('en')
  const client = new QueryClient({
    defaultOptions: { queries: { enabled: false, gcTime: 0 } },
  })
  client.setQueryData<StatusResponse>(statusOptions(client).queryKey, {
    status: 'ok',
    version: '9.8.7',
    sourceUrl: 'https://example.org/postfuchs',
    database: { ok: true, migrationsApplied: 2, fts5: true },
    analysisConfigured: false,
    ingestionWorking: true,
    untrustedForwarding: 0,
  })
  client.setQueryData<SessionResponse>(sessionOptions(client).queryKey, {
    account: null,
    setupRequired: false,
    csrfToken: 'test-token',
    timeZone: 'Europe/Berlin',
    sourceUrl: 'https://example.org/postfuchs',
  })
  render(
    <QueryClientProvider client={client}>
      <AboutPage />
    </QueryClientProvider>,
  )

  expect(screen.getByRole('heading', { name: 'About PostFuchs' })).toBeVisible()
  expect(screen.getByText('Version 9.8.7')).toBeVisible()
  expect(
    screen.getByText(
      'PostFuchs comes without any warranty, to the extent allowed by law.',
    ),
  ).toBeVisible()
  expect(
    screen.getByRole('link', { name: 'Source code (opens in a new tab)' }),
  ).toHaveAttribute('href', 'https://example.org/postfuchs')
  expect(
    screen.getByRole('link', {
      name: 'Help pay for AI tools (opens in a new tab)',
    }),
  ).toHaveAttribute('href', 'https://liberapay.com/Frank')
})
