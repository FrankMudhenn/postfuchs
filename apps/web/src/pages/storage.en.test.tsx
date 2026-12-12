import '@testing-library/jest-dom/vitest'
import type { BackupStatus, StorageStatus } from '@postfuchs/shared'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { SaveNoticeProvider } from '@/components/save-notice'
import { setLanguage } from '@/lib/i18n'
import { StoragePage } from './storage'

afterEach(async () => {
  cleanup()
  vi.unstubAllGlobals()
  localStorage.clear()
  await setLanguage('de')
})

function renderPage(keepDays: number) {
  const saved: BackupStatus = {
    enabled: false,
    target: 'smb',
    folderAvailable: false,
    sftp: null,
    smb: {
      host: '192.0.2.10',
      share: 'Sicherung',
      path: '',
      username: 'postfuchs',
      passwordSet: true,
      allowUnencrypted: false,
    },
    webdav: null,
    ftp: null,
    scheduleHour: 3,
    keepDays,
    keepWeeks: 1,
    keepMonths: 2,
    keepYears: 0,
    warnAfterDays: 7,
    running: null,
    lastSuccess: null,
    lastRun: null,
    nextAttemptAt: null,
    damagedCopies: null,
    notice: null,
  }
  const space: StorageStatus = {
    level: 'ok',
    volumes: [
      {
        roles: ['archiv'],
        freeBytes: 50_500_000_000,
        totalBytes: 100_000_000_000,
        level: 'ok',
      },
    ],
    archiveBytes: 0,
    archiveMeasureFailed: false,
    databaseBytes: 0,
    months: [],
    averageMonthlyBytes: null,
    measuredAt: '2026-11-23T03:00:00.000Z',
    warnBytes: 5_000_000_000,
    reserveBytes: 1_000_000_000,
  }
  vi.stubGlobal('fetch', (async (input) => {
    const path = String(input)
    if (path === '/api/auth/session')
      return Response.json({
        account: { id: 1, username: 'testkonto', displayName: 'Testkonto' },
        setupRequired: false,
        csrfToken: 'test-token',
        timeZone: 'Europe/Vienna',
        sourceUrl: 'https://example.org/postfuchs',
      })
    if (path === '/api/storage') return Response.json(space)
    if (path === '/api/backup') return Response.json(saved)
    return Response.json({ message: 'Unknown request' }, { status: 404 })
  }) satisfies typeof fetch)
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  })
  render(
    <QueryClientProvider client={client}>
      <SaveNoticeProvider>
        <StoragePage />
      </SaveNoticeProvider>
    </QueryClientProvider>,
  )
}

it.each([
  [1, 'All snapshots from the last day are kept.'],
  [30, 'All snapshots from the last 30 days are kept.'],
])(
  'shows storage and backup in English when keepDays is %i',
  async (keepDays, description) => {
    await setLanguage('en')
    renderPage(keepDays)

    expect(
      screen.getByRole('heading', { name: 'Storage and backup' }),
    ).toBeVisible()
    expect(
      await screen.findByRole('button', { name: 'Back up now' }),
    ).toBeVisible()
    expect(
      await screen.findByRole('heading', { name: 'Restore' }),
    ).toBeVisible()
    expect(
      screen.getByText(
        'Enter your calendar password again under “Settings” → “Calendar”.',
      ),
    ).toBeVisible()
    expect(await screen.findByText('50.5 GB free out of 100 GB')).toBeVisible()
    expect(
      screen.getByRole('textbox', { name: 'Days to keep' }),
    ).toHaveAccessibleDescription(
      `1 to 365. Each backup creates a snapshot. ${description} PostFuchs also keeps the latest snapshot of each period, covering 1 week and 2 months. A letter you delete permanently stays in the backup until the last snapshot containing it is removed.`,
    )
  },
)

it('shows English example folder names for SMB and SFTP', async () => {
  const user = userEvent.setup()
  await setLanguage('en')
  renderPage(30)

  expect(
    await screen.findByRole('textbox', { name: 'Network share name' }),
  ).toHaveAccessibleDescription('For example, Backup.')

  await user.click(
    screen.getByRole('radio', {
      name: /^Direct to the NAS using SFTP \(encrypted\)/u,
    }),
  )
  expect(
    screen.getByRole('textbox', { name: 'Folder on the NAS' }),
  ).toHaveAccessibleDescription(
    'For example, /shares/Backup. The folder already exists on the NAS. PostFuchs creates a folder called “postfuchs-sicherung” inside it.',
  )
})
