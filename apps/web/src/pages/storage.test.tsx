import '@testing-library/jest-dom/vitest'
import type { BackupStatus, StorageStatus } from '@postfuchs/shared'
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { SaveNoticeProvider } from '@/components/save-notice'
import { StoragePage } from './storage'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const saved = {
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
  keepDays: 30,
  warnAfterDays: 7,
  running: null,
  lastSuccess: null,
  lastRun: null,
  nextAttemptAt: null,
  damagedCopies: null,
  notice: null,
} satisfies BackupStatus

const webdavStatus = {
  ...saved,
  target: 'webdav',
  smb: null,
  webdav: {
    host: '192.0.2.27',
    port: 8443,
    encryption: 'tls',
    path: '/Sicherung',
    username: 'sicherung',
    passwordSet: true,
    allowUnencrypted: false,
    certificate: null,
    changedCertificate: null,
  },
} satisfies BackupStatus

const certificateFingerprint =
  'AA:01:02:03:04:05:06:07:08:09:10:11:12:13:14:15:16:17:18:19:20:21:22:23:24:25:26:27:28:29:30:31'

const hostKey = {
  algorithm: 'ssh-ed25519',
  fingerprint: 'SHA256:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopq',
}

const space: StorageStatus = {
  level: 'ok',
  volumes: [
    {
      roles: ['archiv'],
      freeBytes: 50_000_000_000,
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

function renderPage(
  options: {
    getBackup?: () => Response | Promise<Response>
    put?: () => Promise<Response>
    patch?: () => Promise<Response>
    run?: () => Promise<Response>
    check?: () => Promise<Response>
    confirmCertificate?: () => Promise<Response>
    confirmHostKey?: () => Promise<Response>
  } = {},
) {
  const puts: unknown[] = []
  const patches: { path: string; method: string; body: unknown }[] = []
  const runs: string[] = []
  const checks: string[] = []
  const certificateConfirmations: unknown[] = []
  const hostKeyConfirmations: unknown[] = []
  vi.stubGlobal('fetch', (async (input, init) => {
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
    if (path === '/api/backup')
      return options.getBackup?.() ?? Response.json(saved)
    if (path === '/api/backup/settings' && init?.method === 'PUT') {
      puts.push(JSON.parse(String(init.body)) as unknown)
      return options.put?.() ?? Response.json(saved)
    }
    if (path === '/api/backup/settings' && init?.method === 'PATCH') {
      patches.push({
        path,
        method: init.method,
        body: JSON.parse(String(init.body)) as unknown,
      })
      return options.patch?.() ?? Response.json(saved)
    }
    if (path === '/api/backup/check' && init?.method === 'POST') {
      checks.push(path)
      return options.check?.() ?? Response.json({ ok: true, errorKind: null })
    }
    if (path === '/api/backup/run' && init?.method === 'POST') {
      runs.push(path)
      return options.run?.() ?? Response.json(saved, { status: 202 })
    }
    if (path === '/api/backup/certificate/fetch' && init?.method === 'POST')
      return Response.json({
        fingerprint: certificateFingerprint,
        validTo: '2027-01-02T12:00:00.000Z',
        trusted: false,
        reason: 'self-signed',
      })
    if (path === '/api/backup/certificate/confirm' && init?.method === 'POST') {
      certificateConfirmations.push(JSON.parse(String(init.body)) as unknown)
      return options.confirmCertificate?.() ?? Response.json(webdavStatus)
    }
    if (path === '/api/backup/host-key/fetch' && init?.method === 'POST')
      return Response.json(hostKey)
    if (path === '/api/backup/host-key/confirm' && init?.method === 'POST') {
      hostKeyConfirmations.push(JSON.parse(String(init.body)) as unknown)
      return options.confirmHostKey?.() ?? Response.json(saved)
    }
    return Response.json({ message: 'Unbekannte Anfrage' }, { status: 404 })
  }) satisfies typeof fetch)
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  })
  const { container } = render(
    <QueryClientProvider client={client}>
      <SaveNoticeProvider>
        <StoragePage />
      </SaveNoticeProvider>
    </QueryClientProvider>,
  )
  return {
    container,
    puts,
    patches,
    runs,
    checks,
    certificateConfirmations,
    hostKeyConfirmations,
    user: userEvent.setup(),
  }
}

const successfulRun = {
  startedAt: '2026-11-23T03:00:00.000Z',
  finishedAt: '2026-11-23T03:01:00.000Z',
  trigger: 'zeitplan',
  status: 'success',
  errorKind: null,
  stand: '2026-11-23T03-00-00Z',
  files: 1,
  uploadedFiles: 1,
  uploadedBytes: 123,
  skippedFiles: 0,
  damagedCopies: 0,
  repairedCopies: 0,
} satisfies NonNullable<BackupStatus['lastRun']>

const successfulBackup: BackupStatus = {
  ...saved,
  enabled: true,
  lastSuccess: successfulRun,
  lastRun: successfulRun,
}

it('illustrates the date of a successful backup without warnings', async () => {
  renderPage({ getBackup: () => Response.json(successfulBackup) })
  const date = await screen.findByText('Letzte erfolgreiche Sicherung')
  const image = date.parentElement?.querySelector('img[src*="backup-ok"]')
  expect(image).toHaveAttribute('alt', '')
})

it.each<{ reason: string; overrides: Partial<BackupStatus> }>([
  {
    reason: 'the successful backup is too old',
    overrides: {
      notice: {
        kind: 'too-old',
        lastSuccessAt: '2026-11-23T03:01:00.000Z',
      },
    },
  },
  {
    reason: 'the latest run failed',
    overrides: {
      lastRun: {
        ...successfulRun,
        startedAt: '2026-11-24T03:00:00.000Z',
        finishedAt: '2026-11-24T03:01:00.000Z',
        status: 'failed',
        errorKind: 'timeout',
        stand: null,
      },
    },
  },
  { reason: 'daily backups are disabled', overrides: { enabled: false } },
  {
    reason: 'a damaged copy remains',
    overrides: {
      damagedCopies: {
        foundAt: '2026-11-23T03:00:50.000Z',
        remaining: 1,
        repaired: 0,
      },
    },
  },
  {
    reason: 'nothing has reached the current destination yet',
    overrides: { lastSuccess: null },
  },
  {
    reason: 'damaged copies were repaired',
    overrides: {
      damagedCopies: {
        foundAt: '2026-11-23T03:00:50.000Z',
        remaining: 0,
        repaired: 2,
      },
    },
  },
  {
    reason: 'unencrypted SMB is allowed',
    overrides: {
      smb: { ...saved.smb, allowUnencrypted: true },
    },
  },
  {
    reason: 'the WebDAV transfer is unencrypted',
    overrides: {
      target: 'webdav',
      smb: null,
      webdav: {
        ...webdavStatus.webdav,
        encryption: 'none',
        allowUnencrypted: true,
      },
    },
  },
])('omits the success illustration when $reason', async ({ overrides }) => {
  const { container } = renderPage({
    getBackup: () => Response.json({ ...successfulBackup, ...overrides }),
  })

  expect(await screen.findByText('Letzte erfolgreiche Sicherung')).toBeVisible()
  expect(container.querySelector('img[src*="backup-ok"]')).toBeNull()
})

function dailySwitch() {
  return screen.findByRole('switch', { name: 'Tägliche Sicherung' })
}

function keepDays() {
  return screen.getByRole('textbox', { name: 'Tage aufheben' })
}

it('saves only the daily switch when the number of copies has been edited', async () => {
  const { patches, user } = renderPage({
    patch: async () => Response.json({ ...saved, enabled: true }),
  })
  const daily = await dailySwitch()
  const keep = keepDays()
  await user.clear(keep)
  await user.type(keep, '99')
  await user.click(daily)

  expect(
    await screen.findByText('Gespeichert: Tägliche Sicherung ist an.'),
  ).toBeVisible()
  expect(patches).toEqual([
    { path: '/api/backup/settings', method: 'PATCH', body: { enabled: true } },
  ])
  expect(keep).toHaveValue('99')
})

it('sends only the daily switch while the WebDAV details are edited', async () => {
  const { patches, user } = renderPage({
    getBackup: () => Response.json(webdavStatus),
    patch: async () => Response.json({ ...webdavStatus, enabled: true }),
  })
  const daily = await dailySwitch()
  const username = screen.getByRole('textbox', { name: 'Benutzername' })
  await user.clear(username)
  await user.type(username, 'anderer-name')
  const password = screen.getByLabelText('Passwort', { exact: true })
  await user.type(password, 'NAS-Testpasswort-5')
  await user.click(daily)

  expect(
    await screen.findByText('Gespeichert: Tägliche Sicherung ist an.'),
  ).toBeVisible()
  expect(patches).toEqual([
    { path: '/api/backup/settings', method: 'PATCH', body: { enabled: true } },
  ])
  expect(username).toHaveValue('anderer-name')
  expect(password).toHaveValue('NAS-Testpasswort-5')
})

it('saves only the backup way from a tab with a stale schedule', async () => {
  let server = { ...saved, enabled: true }
  const { puts, user } = renderPage({
    getBackup: () => Response.json(server),
    put: async () =>
      Response.json({
        ...server,
        smb: { ...saved.smb!, username: 'anderer-name' },
      }),
  })
  const hour = await screen.findByRole('combobox', { name: /Uhrzeit/u })
  expect(hour).toHaveValue('3')

  // Another tab changes the hour and turns off backups before this tab saves.
  server = { ...server, scheduleHour: 22, enabled: false }
  expect(hour).toHaveValue('3')
  expect(await dailySwitch()).toBeChecked()
  const username = screen.getByRole('textbox', { name: 'Benutzername' })
  await user.clear(username)
  await user.type(username, 'anderer-name')
  await user.click(
    screen.getByRole('button', { name: 'Sicherungsweg speichern' }),
  )
  expect(
    await screen.findByText(
      'Gespeichert: Die nächste Sicherung nimmt diesen Weg.',
    ),
  ).toBeVisible()

  expect(puts).toEqual([
    {
      target: 'smb',
      sftp: null,
      smb: {
        host: '192.0.2.10',
        share: 'Sicherung',
        path: '',
        username: 'anderer-name',
        password: '',
        allowUnencrypted: false,
      },
    },
  ])
  expect(hour).toHaveValue('22')
  expect(await dailySwitch()).not.toBeChecked()
})

it('keeps the restore reminder after a rejected save and when the destination is still incomplete', async () => {
  const restored = {
    ...saved,
    smb: { ...saved.smb, passwordSet: false },
    notice: { kind: 'after-restore', lastSuccessAt: null },
  }
  let attempts = 0
  const { user } = renderPage({
    getBackup: () => Response.json(restored),
    patch: async () =>
      ++attempts === 1
        ? Response.json({ message: 'Nicht gespeichert.' }, { status: 409 })
        : Response.json({ ...restored, enabled: true }),
  })
  const daily = await dailySwitch()
  const disabled =
    'Nach dem Wiederherstellen ist die tägliche Sicherung ausgeschaltet. Prüfe den Sicherungsweg und schalte „Tägliche Sicherung“ wieder ein.'
  expect(screen.getByText('Sicherung wieder einrichten')).toBeVisible()
  expect(screen.getByText(disabled)).toBeVisible()
  expect(
    screen.getByText(
      'Trag das Passwort für deinen Kalender unter „Einstellungen“ → „Kalender“ neu ein.',
    ),
  ).toBeVisible()
  await user.click(daily)
  await waitFor(() => expect(daily).not.toBeChecked())
  expect(screen.getByText(disabled)).toBeVisible()
  await user.click(daily)
  expect(
    await screen.findByText(
      'Die tägliche Sicherung ist eingeschaltet, aber nach dem Wiederherstellen fehlen noch Angaben für das Ziel. Prüfe den Sicherungsweg und die Verbindung zum NAS.',
    ),
  ).toBeVisible()
  expect(screen.queryByText(disabled)).not.toBeInTheDocument()
})

it('restores the off switch when the saved folder cannot be enabled', async () => {
  const { patches, user } = renderPage({
    getBackup: () => Response.json({ ...saved, target: 'ordner', smb: null }),
    patch: async () =>
      Response.json(
        {
          message:
            'Für „Ordner auf dem Server“ ist kein Sicherungsordner eingerichtet (POSTFUCHS_BACKUP_DIR).',
        },
        { status: 409 },
      ),
  })
  const daily = await dailySwitch()
  await user.click(daily)
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Nicht gespeichert: Für „Ordner auf dem Server“ ist kein Sicherungsordner eingerichtet (POSTFUCHS_BACKUP_DIR). Die tägliche Sicherung ist weiterhin aus.',
  )
  expect(daily).not.toBeChecked()
  expect(patches).toEqual([
    { path: '/api/backup/settings', method: 'PATCH', body: { enabled: true } },
  ])
})

it('keeps the daily switch off when no backup way is set up', async () => {
  const { patches, user } = renderPage({
    getBackup: () => Response.json({ ...saved, target: null, smb: null }),
    patch: async () =>
      Response.json(
        { message: 'Richte zuerst einen Sicherungsweg ein.' },
        { status: 409 },
      ),
  })
  const daily = await dailySwitch()
  await user.click(daily)
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Nicht gespeichert: Richte zuerst einen Sicherungsweg ein. Die tägliche Sicherung ist weiterhin aus.',
  )
  expect(daily).not.toBeChecked()
  expect(patches).toEqual([
    { path: '/api/backup/settings', method: 'PATCH', body: { enabled: true } },
  ])
})

it('sends FTP consent in one PUT when saving the way', async () => {
  const ftp = {
    host: '192.0.2.28',
    port: 21,
    encryption: 'none',
    path: '',
    username: 'sicherung',
    passwordSet: true,
    allowUnencrypted: false,
    certificate: null,
    changedCertificate: null,
  } as const
  const ftpStatus = {
    ...saved,
    target: 'ftp',
    smb: null,
    ftp,
  } satisfies BackupStatus
  const { puts, user } = renderPage({
    getBackup: () => Response.json(ftpStatus),
    put: async () =>
      Response.json({ ...ftpStatus, ftp: { ...ftp, allowUnencrypted: true } }),
  })
  const consent = await screen.findByRole('checkbox', {
    name: 'Ich habe das gelesen und erlaube PostFuchs, ohne Verschlüsselung an dieses NAS zu senden.',
  })
  expect(consent).not.toBeChecked()
  await user.click(consent)
  expect(puts).toHaveLength(0)
  await user.click(
    screen.getByRole('button', { name: 'Sicherungsweg speichern' }),
  )

  expect(
    await screen.findByText(
      'Gespeichert: Die nächste Sicherung nimmt diesen Weg.',
    ),
  ).toBeVisible()
  expect(puts).toEqual([
    expect.objectContaining({
      target: 'ftp',
      ftp: expect.objectContaining({ allowUnencrypted: true }),
    }),
  ])
})

it('posts one certificate confirmation for two rapid clicks and reloads the status', async () => {
  const reply = Promise.withResolvers<Response>()
  const getBackup = vi
    .fn()
    .mockReturnValueOnce(Response.json(webdavStatus))
    .mockReturnValueOnce(
      Response.json({
        ...webdavStatus,
        webdav: {
          ...webdavStatus.webdav,
          certificate: {
            fingerprint: certificateFingerprint,
            confirmedAt: '2026-11-23T12:00:00.000Z',
          },
        },
      }),
    )
  const { certificateConfirmations, user } = renderPage({
    getBackup,
    confirmCertificate: () => reply.promise,
  })
  await user.click(
    await screen.findByRole('button', { name: 'Zertifikat vom NAS abrufen' }),
  )
  const confirm = await screen.findByRole('button', {
    name: 'Zertifikat bestätigen',
  })

  // Both clicks reach the control before React renders the pending state.
  act(() => {
    confirm.click()
    confirm.click()
  })
  await waitFor(() =>
    expect(certificateConfirmations).toEqual([
      {
        target: 'webdav',
        fingerprint:
          'AA:01:02:03:04:05:06:07:08:09:10:11:12:13:14:15:16:17:18:19:20:21:22:23:24:25:26:27:28:29:30:31',
      },
    ]),
  )
  expect(confirm).toBeDisabled()
  expect(confirm).toHaveAttribute('aria-busy', 'true')

  reply.resolve(Response.json(webdavStatus))
  expect(await screen.findByText('Bestätigtes Zertifikat')).toBeVisible()
  expect(getBackup).toHaveBeenCalledTimes(2)
  expect(certificateConfirmations).toHaveLength(1)
})

it('shows the confirmed NAS key while the backup status reloads', async () => {
  const sftp = {
    host: '192.0.2.10',
    port: 22,
    username: 'sicherung',
    path: '/Sicherung',
    passwordSet: true,
    hostKey: null,
    changedHostKey: { ...hostKey, seenAt: '2026-11-23T12:00:00.000Z' },
  }
  const status = {
    ...saved,
    target: 'sftp',
    smb: null,
    sftp,
  } satisfies BackupStatus
  const reply = Promise.withResolvers<Response>()
  const reload = Promise.withResolvers<Response>()
  const getBackup = vi
    .fn(() => reload.promise)
    .mockReturnValueOnce(Promise.resolve(Response.json(status)))
  const { hostKeyConfirmations, user } = renderPage({
    getBackup,
    confirmHostKey: () => reply.promise,
  })
  const fetchKey = await screen.findByRole('button', {
    name: 'Schlüssel vom NAS abrufen',
  })
  expect(
    screen.getByText(
      'Bestätige ihn nur, wenn du weißt, warum er sich geändert hat (zum Beispiel weil das NAS zurückgesetzt wurde).',
    ),
  ).toBeVisible()
  await user.click(fetchKey)
  expect(
    screen.getByText(
      'Wenn du kannst, vergleiche ihn mit dem Fingerabdruck, den dein Rechner beim ersten Anmelden per SSH am NAS anzeigt.',
    ),
  ).toBeVisible()
  const confirm = screen.getByRole('button', {
    name: 'Diesen Schlüssel bestätigen',
  })
  await user.click(confirm)
  expect(confirm).toBeDisabled()
  expect(confirm).toHaveAttribute('aria-busy', 'true')

  reply.resolve(
    Response.json({
      ...status,
      sftp: {
        ...sftp,
        hostKey: { ...hostKey, confirmedAt: '2026-11-23T12:01:00.000Z' },
        changedHostKey: null,
      },
    }),
  )
  expect(await screen.findByText('Bestätigter Schlüssel')).toBeVisible()
  await waitFor(() => expect(confirm).not.toBeInTheDocument())
  expect(fetchKey).toBeEnabled()
  expect(fetchKey).not.toHaveAttribute('aria-busy')
  expect(getBackup).toHaveBeenCalledTimes(2)
  expect(hostKeyConfirmations).toEqual([
    { fingerprint: 'SHA256:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopq' },
  ])
})

it('ignores a second click on the daily switch while it saves', async () => {
  const reply = Promise.withResolvers<Response>()
  const { patches, user } = renderPage({ patch: () => reply.promise })
  const daily = await dailySwitch()

  await user.click(daily)
  await waitFor(() => expect(patches).toHaveLength(1))
  expect(daily).toBeChecked()
  expect(daily).toHaveAttribute('aria-busy', 'true')
  await user.click(daily)
  expect(daily).toBeChecked()
  expect(patches).toHaveLength(1)

  reply.resolve(Response.json({ ...saved, enabled: true }))
  expect(
    await screen.findByText('Gespeichert: Tägliche Sicherung ist an.'),
  ).toBeVisible()
  expect(patches).toHaveLength(1)
})

it('restores the saved switch position and explains the failed save', async () => {
  const reply = Promise.withResolvers<Response>()
  const { patches, user } = renderPage({ patch: () => reply.promise })
  const daily = await dailySwitch()
  await user.click(daily)
  await waitFor(() => expect(patches).toHaveLength(1))
  expect(daily).toBeChecked()

  reply.resolve(
    Response.json(
      { message: 'Die Sicherungseinstellungen sind gerade nicht verfügbar.' },
      { status: 409 },
    ),
  )

  expect(await screen.findByRole('alert')).toHaveTextContent(
    /^Nicht gespeichert: Die Sicherungseinstellungen sind gerade nicht verfügbar\. Die tägliche Sicherung ist weiterhin aus\.$/u,
  )
  expect(daily).not.toBeChecked()
})

it('marks a different way as unsaved without sending a PUT', async () => {
  const { puts, user } = renderPage()
  const sftp = await screen.findByRole('radio', {
    name: 'Direkt zum NAS per SFTP (verschlüsselt)',
  })
  await user.click(sftp)

  expect(sftp).toBeChecked()
  expect(screen.getByText('Nicht gespeichert', { exact: true })).toBeVisible()
  expect(puts).toHaveLength(0)
})

it('saves only the edited retention field and leaves the username draft intact', async () => {
  const { patches, puts, user } = renderPage({
    patch: async () => Response.json({ ...saved, keepDays: 40 }),
  })
  const username = await screen.findByRole('textbox', { name: 'Benutzername' })
  await user.clear(username)
  await user.type(username, 'neu')
  const keep = keepDays()
  await user.clear(keep)
  await user.type(keep, '40')
  await user.click(screen.getByRole('button', { name: 'Speichern' }))

  expect(
    await screen.findByText('Gespeichert: Aufheben und warnen.'),
  ).toBeVisible()
  expect(patches).toEqual([
    { path: '/api/backup/settings', method: 'PATCH', body: { keepDays: 40 } },
  ])
  // The way with the edited username is not part of this group.
  expect(puts).toEqual([])
  expect(username).toHaveValue('neu')
  expect(keep).toHaveValue('40')
  expect(screen.getByText('Nicht gespeichert', { exact: true })).toBeVisible()
})

it('starts only one backup while the first POST is pending', async () => {
  const reply = Promise.withResolvers<Response>()
  const { runs, user } = renderPage({ run: () => reply.promise })
  const run = await screen.findByRole('button', { name: 'Jetzt sichern' })
  await user.click(run)
  await waitFor(() => expect(runs).toEqual(['/api/backup/run']))
  expect(run).toBeDisabled()
  expect(run).toHaveAttribute('aria-busy', 'true')
  await user.click(run)
  expect(runs).toEqual(['/api/backup/run'])

  reply.resolve(Response.json(saved, { status: 202 }))
  await waitFor(() => expect(run).toBeEnabled())
  expect(runs).toEqual(['/api/backup/run'])
})

it('keeps „Jetzt sichern“ locked after the start until the status shows the run', async () => {
  const reloaded = Promise.withResolvers<Response>()
  let reads = 0
  const { runs, user } = renderPage({
    getBackup: () => (++reads === 1 ? Response.json(saved) : reloaded.promise),
  })
  const run = await screen.findByRole('button', { name: 'Jetzt sichern' })
  await user.click(run)
  await waitFor(() => expect(runs).toEqual(['/api/backup/run']))
  await waitFor(() => expect(reads).toBe(2))

  // The start has answered, the status does not know the run yet.
  expect(run).toBeDisabled()
  expect(run).toHaveAttribute('aria-busy', 'true')
  await user.click(run)
  expect(runs).toEqual(['/api/backup/run'])

  reloaded.resolve(
    Response.json({
      ...saved,
      running: {
        startedAt: '2026-11-30T08:00:00.000Z',
        trigger: 'hand',
        done: 0,
        total: 3,
      },
    }),
  )
  // Now the status itself keeps it locked while the run lasts.
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(run).toBeDisabled()
  expect(run).toHaveAttribute('aria-busy', 'true')
  expect(runs).toEqual(['/api/backup/run'])
})

it('keeps the daily backup off when a late backup start still reports it on', async () => {
  const started = Promise.withResolvers<Response>()
  const getBackup = vi
    .fn()
    .mockReturnValueOnce(Response.json({ ...saved, enabled: true }))
    .mockReturnValueOnce(Response.json({ ...saved, enabled: false }))
  const { patches, runs, user } = renderPage({
    getBackup,
    run: () => started.promise,
    patch: async () => Response.json({ ...saved, enabled: false }),
  })
  const daily = await dailySwitch()
  const run = screen.getByRole('button', { name: 'Jetzt sichern' })
  expect(daily).toBeChecked()
  await user.click(run)
  await waitFor(() => expect(runs).toEqual(['/api/backup/run']))
  await user.click(daily)
  expect(
    await screen.findByText('Gespeichert: Tägliche Sicherung ist aus.'),
  ).toBeVisible()
  expect(patches).toEqual([
    { path: '/api/backup/settings', method: 'PATCH', body: { enabled: false } },
  ])
  expect(daily).not.toBeChecked()

  started.resolve(Response.json({ ...saved, enabled: true }, { status: 202 }))
  await waitFor(() => expect(run).toBeEnabled())
  expect(daily).not.toBeChecked()
  expect(getBackup).toHaveBeenCalledTimes(2)
})

it('checks the backup status after a connection loss while saving the switch', async () => {
  const reloaded = Promise.withResolvers<Response>()
  const getBackup = vi
    .fn()
    .mockReturnValueOnce(Response.json({ ...saved, enabled: false }))
    .mockReturnValueOnce(reloaded.promise)
  const { patches, user } = renderPage({
    getBackup,
    patch: async () => {
      throw new TypeError('Failed to fetch')
    },
  })
  const daily = await dailySwitch()
  expect(daily).not.toBeChecked()
  await user.click(daily)
  expect(await screen.findByText('Speicherstand wird geprüft …')).toHaveRole(
    'status',
  )
  expect(daily).toHaveAttribute('aria-disabled', 'true')
  expect(daily).toHaveAttribute('aria-busy', 'true')
  await user.click(daily)
  expect(patches).toHaveLength(1)

  reloaded.resolve(Response.json({ ...saved, enabled: true }))
  expect(
    await screen.findByText(
      'Unklar, ob das gespeichert wurde. Angezeigt ist jetzt der Stand von PostFuchs.',
    ),
  ).toBeVisible()
  expect(daily).toBeChecked()
  expect(daily).not.toHaveAttribute('aria-disabled')
  expect(getBackup).toHaveBeenCalledTimes(2)
})

it('sends one PATCH when the retention save is clicked twice while pending', async () => {
  const reply = Promise.withResolvers<Response>()
  const { patches, user } = renderPage({ patch: () => reply.promise })
  await dailySwitch()
  const keep = keepDays()
  await user.clear(keep)
  await user.type(keep, '40')
  const save = screen.getByRole('button', { name: 'Speichern' })
  await user.click(save)
  await waitFor(() => expect(patches).toHaveLength(1))
  expect(save).toBeDisabled()
  expect(save).toHaveAttribute('aria-busy', 'true')
  await user.click(save)
  expect(patches).toHaveLength(1)

  reply.resolve(Response.json({ ...saved, keepDays: 40 }))
  expect(
    await screen.findByText('Gespeichert: Aufheben und warnen.'),
  ).toBeVisible()
  expect(patches).toHaveLength(1)
})

it('queues the hour change after the switch and sends only the hour', async () => {
  const reply = Promise.withResolvers<Response>()
  const patch = vi
    .fn<() => Promise<Response>>()
    .mockReturnValueOnce(reply.promise)
    .mockResolvedValueOnce(
      Response.json({ ...saved, enabled: true, scheduleHour: 5 }),
    )
  const { patches, user } = renderPage({ patch })
  const daily = await dailySwitch()
  await user.click(daily)
  await waitFor(() => expect(patches).toHaveLength(1))
  const hour = screen.getByRole('combobox', { name: 'Uhrzeit' })
  await user.selectOptions(hour, '05:00 Uhr')
  expect(patches).toHaveLength(1)
  expect(hour).toHaveAttribute('aria-busy', 'true')

  reply.resolve(Response.json({ ...saved, enabled: true }))
  expect(
    await screen.findByText('Gespeichert: Sicherung um 05:00 Uhr.'),
  ).toBeVisible()
  expect(patches).toEqual([
    { path: '/api/backup/settings', method: 'PATCH', body: { enabled: true } },
    {
      path: '/api/backup/settings',
      method: 'PATCH',
      body: { scheduleHour: 5 },
    },
  ])
  expect(daily).toBeChecked()
  expect(hour).toHaveValue('5')
})

it.each([
  {
    tiers: { keepDays: 7, keepWeeks: 4, keepMonths: 12, keepYears: 3 },
    description:
      '1 bis 365. Jeder Lauf ist ein „Stand“. Von den letzten 7 Tagen bleiben alle Stände. Zusätzlich behält PostFuchs den letzten Stand von 4 Wochen, 12 Monaten und 3 Jahren. Ein Brief, den du endgültig löschst, bleibt in der Sicherung, bis der letzte Stand wegfällt, der ihn noch enthält.',
  },
  {
    tiers: { keepDays: 1, keepWeeks: 1, keepMonths: 0, keepYears: 1 },
    description:
      '1 bis 365. Jeder Lauf ist ein „Stand“. Vom letzten Tag bleiben alle Stände. Zusätzlich behält PostFuchs den letzten Stand von 1 Woche und 1 Jahr. Ein Brief, den du endgültig löschst, bleibt in der Sicherung, bis der letzte Stand wegfällt, der ihn noch enthält.',
  },
  {
    tiers: { keepDays: 14, keepWeeks: 0, keepMonths: 0, keepYears: 0 },
    description:
      '1 bis 365. Jeder Lauf ist ein „Stand“. Von den letzten 14 Tagen bleiben alle Stände. Ein Brief, den du endgültig löschst, bleibt in der Sicherung, bis der letzte Stand wegfällt, der ihn noch enthält.',
  },
])(
  'describes the retention tiers for $tiers under the day field',
  async ({ tiers, description }) => {
    renderPage({ getBackup: () => Response.json({ ...saved, ...tiers }) })
    await dailySwitch()
    expect(keepDays()).toHaveAccessibleDescription(description)
  },
)

function field(name: string) {
  return screen.getByRole('textbox', { name })
}

it('saves only the changed retention tiers, with 0 switching a tier off', async () => {
  const { patches, user } = renderPage({
    patch: async () =>
      Response.json({ ...saved, keepWeeks: 8, keepMonths: 12, keepYears: 0 }),
  })
  await dailySwitch()
  const weeks = field('Wochen aufheben')
  const years = field('Jahre aufheben')
  expect(weeks).toHaveValue('4')
  expect(field('Monate aufheben')).toHaveValue('12')
  expect(years).toHaveValue('3')
  await user.clear(weeks)
  await user.type(weeks, '8')
  await user.clear(years)
  await user.type(years, '0')
  await user.click(screen.getByRole('button', { name: 'Speichern' }))

  expect(
    await screen.findByText('Gespeichert: Aufheben und warnen.'),
  ).toBeVisible()
  expect(patches).toEqual([
    {
      path: '/api/backup/settings',
      method: 'PATCH',
      body: { keepWeeks: 8, keepYears: 0 },
    },
  ])
})

it.each([
  [
    'Wochen aufheben',
    '',
    'Gib für „Wochen aufheben“ eine ganze Zahl von 0 bis 52 ein.',
  ],
  [
    'Wochen aufheben',
    '53',
    'Gib für „Wochen aufheben“ eine ganze Zahl von 0 bis 52 ein.',
  ],
  [
    'Monate aufheben',
    '1.5',
    'Gib für „Monate aufheben“ eine ganze Zahl von 0 bis 60 ein.',
  ],
  [
    'Monate aufheben',
    '61',
    'Gib für „Monate aufheben“ eine ganze Zahl von 0 bis 60 ein.',
  ],
  [
    'Jahre aufheben',
    '21',
    'Gib für „Jahre aufheben“ eine ganze Zahl von 0 bis 20 ein.',
  ],
  [
    'Jahre aufheben',
    '-1',
    'Gib für „Jahre aufheben“ eine ganze Zahl von 0 bis 20 ein.',
  ],
])(
  'rejects %s = "%s" without sending anything',
  async (name, text, message) => {
    const { patches, user } = renderPage()
    await dailySwitch()
    const input = field(name)
    await user.clear(input)
    if (text) await user.type(input, text)
    await user.click(screen.getByRole('button', { name: 'Speichern' }))

    expect(await screen.findByText(message)).toBeVisible()
    expect(patches).toEqual([])
  },
)

it('describes the typed tiers before they are saved', async () => {
  const { user } = renderPage()
  await dailySwitch()
  const weeks = field('Wochen aufheben')
  const days = keepDays()
  await user.clear(weeks)
  await user.type(weeks, '0')
  await user.clear(days)
  await user.type(days, '1')

  expect(days).toHaveAccessibleDescription(
    '1 bis 365. Jeder Lauf ist ein „Stand“. Vom letzten Tag bleiben alle Stände. Zusätzlich behält PostFuchs den letzten Stand von 12 Monaten und 3 Jahren. Ein Brief, den du endgültig löschst, bleibt in der Sicherung, bis der letzte Stand wegfällt, der ihn noch enthält.',
  )
  expect(weeks).toHaveAccessibleDescription(
    '0 bis 52. Von so vielen Wochen behält PostFuchs jeweils den letzten Stand. 0 schaltet diese Stufe aus.',
  )
})

it('keeps the saved tier in the description while the typed one is out of bounds', async () => {
  const { user } = renderPage()
  await dailySwitch()
  const weeks = field('Wochen aufheben')
  const days = keepDays()
  await user.clear(weeks)
  await user.type(weeks, '53')

  expect(days).toHaveAccessibleDescription(
    '1 bis 365. Jeder Lauf ist ein „Stand“. Von den letzten 30 Tagen bleiben alle Stände. Zusätzlich behält PostFuchs den letzten Stand von 4 Wochen, 12 Monaten und 3 Jahren. Ein Brief, den du endgültig löschst, bleibt in der Sicherung, bis der letzte Stand wegfällt, der ihn noch enthält.',
  )
})

it('refuses the backup connection check offline and never resends it', async () => {
  const { user, checks } = renderPage()
  const check = await screen.findByRole('button', { name: 'Verbindung prüfen' })

  onTestFinished(() => onlineManager.setOnline(true))
  act(() => onlineManager.setOnline(false))
  await user.click(check)

  expect(
    await screen.findByText(
      'Keine Verbindung. Es wurde nichts gespeichert. Versuch es noch einmal, wenn du wieder online bist.',
    ),
  ).toBeVisible()
  expect(check).toBeEnabled()
  expect(check).not.toHaveAttribute('aria-busy')
  expect(checks).toEqual([])
  await act(async () => onlineManager.setOnline(true))
  expect(checks).toEqual([])
})

it('frees the connection check with its answer while the status still reloads', async () => {
  let reads = 0
  const { user, checks } = renderPage({
    getBackup: () =>
      ++reads === 1 ? Response.json(saved) : new Promise<Response>(() => {}),
  })
  const check = await screen.findByRole('button', { name: 'Verbindung prüfen' })
  await user.click(check)

  expect(
    await screen.findByText(/^Verbindung klappt: PostFuchs kann/u),
  ).toBeVisible()
  expect(check).toBeEnabled()
  expect(check).not.toHaveAttribute('aria-busy')
  expect(reads).toBe(2)
  expect(checks).toEqual(['/api/backup/check'])
})

it('keeps a backup connection check running while the destination is saved and discards its old result', async () => {
  const reply = Promise.withResolvers<Response>()
  let server = saved
  const { user, checks } = renderPage({
    check: () => reply.promise,
    getBackup: () => Response.json(server),
    put: async () => {
      server = { ...server, smb: { ...saved.smb!, username: 'anderer-name' } }
      return Response.json(server)
    },
  })
  const check = await screen.findByRole('button', { name: 'Verbindung prüfen' })
  await user.click(check)
  await waitFor(() => expect(checks).toEqual(['/api/backup/check']))
  const username = screen.getByRole('textbox', { name: 'Benutzername' })
  await user.clear(username)
  await user.type(username, 'anderer-name')
  await user.click(
    screen.getByRole('button', { name: 'Sicherungsweg speichern' }),
  )

  expect(
    await screen.findByText(
      'Gespeichert: Die nächste Sicherung nimmt diesen Weg.',
    ),
  ).toBeVisible()
  expect(check).toHaveAttribute('aria-busy', 'true')
  reply.resolve(Response.json({ ok: true, errorKind: null }))
  await waitFor(() => expect(check).toBeEnabled())
  expect(check).not.toHaveAttribute('aria-busy')
  expect(
    screen.queryByText(
      'Verbindung klappt: PostFuchs kann in den Sicherungsordner schreiben.',
    ),
  ).not.toBeInTheDocument()
})
