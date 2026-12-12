import '@testing-library/jest-dom/vitest'
import type { StatusResponse } from '@postfuchs/shared'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AboutPage } from './about'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function renderPage(status?: StatusResponse, sessionPending = false) {
  vi.stubGlobal('fetch', (async (input) => {
    const path = String(input)
    if (path === '/api/status') {
      return status
        ? Response.json(status)
        : Response.json({ message: 'Status nicht erreichbar' }, { status: 500 })
    }
    if (path === '/api/auth/session') {
      if (sessionPending) return new Promise<Response>(() => undefined)
      return Response.json({
        account: { id: 1, username: 'zora.test', displayName: 'Zora.Test' },
        setupRequired: false,
        csrfToken: 'test-token',
        timeZone: 'Europe/Berlin',
        sourceUrl: 'https://example.org/mein-fork',
      })
    }
    throw new Error(`Unexpected request: ${path}`)
  }) satisfies typeof fetch)
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  })
  render(
    <QueryClientProvider client={client}>
      <AboutPage />
    </QueryClientProvider>,
  )
  return client
}

it('shows the license notice, source link from the session and version from status', async () => {
  renderPage({
    status: 'ok',
    version: '1.0.0',
    sourceUrl: 'https://github.com/FrankMudhenn/postfuchs',
    database: { ok: true, migrationsApplied: 2, fts5: true },
    analysisConfigured: false,
    ingestionWorking: true,
    untrustedForwarding: 0,
  })

  expect(screen.getByRole('heading', { name: 'Über PostFuchs' })).toBeVisible()
  expect(await screen.findByText('Version 1.0.0')).toBeVisible()
  expect(screen.getByText('Copyright (C) 2026 FrankMudhenn.')).toBeVisible()
  expect(
    screen.getByText(
      'PostFuchs wird ohne jede Gewährleistung bereitgestellt, soweit das Gesetz es zulässt.',
    ),
  ).toBeVisible()
  expect(
    screen.getByRole('link', { name: /^Lizenztext \(AGPL-3\.0\)/u }),
  ).toHaveAttribute('href', 'https://www.gnu.org/licenses/agpl-3.0.html')
  const source = await screen.findByRole('link', { name: /^Quelltext/u })
  expect(source).toHaveAttribute('href', 'https://example.org/mein-fork')
  expect(source).toHaveAttribute('target', '_blank')
  expect(source).toHaveAttribute('rel', 'noopener noreferrer')
  expect(
    screen.getByRole('link', { name: /^Spendier mir ein paar Token/u }),
  ).toHaveAttribute('href', 'https://liberapay.com/Frank')
})

it('hides the source link while the session is loading', async () => {
  const client = renderPage(undefined, true)

  expect(screen.getByRole('heading', { name: 'Über PostFuchs' })).toBeVisible()
  expect(await screen.findByText('Version nicht verfügbar')).toBeVisible()
  expect(client.getQueryState(['session'])?.fetchStatus).toBe('fetching')
  expect(screen.queryByRole('link', { name: /^Quelltext/u })).toBeNull()
})
