import '@testing-library/jest-dom/vitest'
import type { ScannerSettings } from '@postfuchs/shared'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { SaveNoticeProvider } from '@/components/save-notice'
import { setLanguage } from '@/lib/i18n'
import { scannerOptions } from '@/lib/scanner'
import { ScannerPage } from './scanner'

afterEach(async () => {
  cleanup()
  localStorage.clear()
  await setLanguage('de')
})

it('shows scanner setup and connection diagnostics in English', async () => {
  await setLanguage('en')
  const client = new QueryClient({
    defaultOptions: { queries: { enabled: false, gcTime: 0 } },
  })
  client.setQueryData<ScannerSettings>(scannerOptions(client).queryKey, {
    running: true,
    port: 2222,
    folders: ['post', 'privat', 'altbestand'],
    hostKeys: [],
    legacyAlgorithms: false,
    legacyAvailable: true,
    accounts: [
      {
        id: 1,
        username: 'testscanner',
        disabled: false,
        createdAt: '2026-11-22T23:05:00Z',
        lastFile: null,
        lastAttempt: {
          at: '2026-11-22T23:05:00Z',
          result: 'wrong-password',
          refused: [{ operation: 'RENAME', folder: 'post' }],
        },
      },
    ],
    lastHandshake: {
      at: '2026-11-22T23:05:00Z',
      failedStage: 'kex',
      client: null,
      offered: { kex: [], hostKey: [], cipher: [], mac: [] },
      agreed: null,
      legacy: false,
    },
  })
  render(
    <QueryClientProvider client={client}>
      <SaveNoticeProvider>
        <ScannerPage />
      </SaveNoticeProvider>
    </QueryClientProvider>,
  )

  expect(
    screen.getByRole('heading', { name: 'Scanner', level: 1 }),
  ).toBeVisible()
  expect(screen.getByText('Connection details for the scanner')).toBeVisible()
  expect(
    screen.getByRole('button', { name: 'Create scanner account' }),
  ).toBeVisible()
  expect(
    screen.getByRole('checkbox', { name: 'Allow older scanners' }),
  ).toBeVisible()
  expect(screen.getByText('2222')).toBeVisible()
  expect(
    screen.getByText(/Enter the destination folder without a slash/),
  ).toHaveTextContent('“post” (or “privat” or “altbestand”).')
  expect(
    screen.getByRole('link', { name: /Scanner setup guide on GitHub/ }),
  ).toHaveAttribute(
    'href',
    'https://github.com/FrankMudhenn/postfuchs/blob/main/docs/scanner-einrichten.md',
  )
  expect(screen.getByText(/: wrong password$/)).toBeVisible()
  expect(screen.getByText('Rename (RENAME) in “post”')).toBeVisible()
  expect(screen.getByText('failed during key exchange')).toBeVisible()
})
