import { createHash } from 'node:crypto'
import type { Page } from '@playwright/test'
import type { BackupStatus } from '@postfuchs/shared'
import ssh2 from 'ssh2'
import { testAccounts, testPassword } from '../seed/konten.mjs'
import { expect, test } from '../support/fixtures'
import { fact } from '../support/locators'
import { expectNoHorizontalOverflow, signIn } from '../support/session'

const { Server, utils } = ssh2

const emptyBackup: BackupStatus = {
  enabled: false,
  target: null,
  folderAvailable: false,
  sftp: null,
  smb: null,
  webdav: null,
  ftp: null,
  scheduleHour: 3,
  keepDays: 14,
  warnAfterDays: 3,
  running: null,
  lastSuccess: null,
  lastRun: null,
  damagedCopies: null,
  nextAttemptAt: null,
  notice: null,
}

async function openPage(page: Page) {
  await signIn(page, testAccounts.speicher)
  await page.goto('/einstellungen/speicher')
  await expect(
    page.getByRole('heading', { name: 'Speicher und Sicherung', level: 1 }),
  ).toBeVisible()
}

function dailySwitch(page: Page) {
  return page.getByRole('switch', { name: 'Tägliche Sicherung' })
}

function saveWay(page: Page) {
  return page.getByRole('button', { name: 'Sicherungsweg speichern' })
}

function waySaved(page: Page) {
  return page.getByText('Gespeichert: Die nächste Sicherung nimmt diesen Weg.')
}

async function turnDailyOff(page: Page) {
  const daily = dailySwitch(page)
  await expect(daily).toBeVisible()
  if (await daily.isChecked()) {
    await daily.click()
    await expect(
      page.getByText('Gespeichert: Tägliche Sicherung ist aus.'),
    ).toBeVisible()
  }
  await expect(daily).not.toBeChecked()
}

test('shows free space, growth per month and what the backup holds', async ({
  page,
}) => {
  await openPage(page)
  const storage = page.getByRole('heading', { name: 'Speicherplatz' })
  await expect(storage).toBeVisible()
  // The drives with their free space, e.g. "12 GB von 100 GB frei".
  await expect(
    page.getByText(/^\S+ \S+ von \S+ \S+ frei$/u).first(),
  ).toBeVisible()
  await expect(fact(page, 'Briefe im Archiv')).not.toBeEmpty()
  const growth = fact(page, 'Wachstum je Monat (Durchschnitt)')
  await expect(growth).toBeVisible()
  await expect(growth).toHaveText(
    /^(?:noch kein ganzer Monat|\d+(?:\.\d{3})*(?:,\d+)?\s+(?:Byte|KB|MB|GB|TB))$/u,
  )
  await expect(
    page.getByText(
      'Auf dem NAS liegen danach auch die Briefe aus „privat“. Sie bleiben in deinem Heimnetz und gehen nie an einen KI-Anbieter.',
    ),
  ).toBeVisible()
  await expect(
    page.getByText(
      'Die Briefe liegen auf dem NAS unverschlüsselt: Wer den Sicherungsordner auf dem NAS lesen kann, kann die Briefe lesen.',
    ),
  ).toBeVisible()
  await page.getByRole('radio', { name: /^Windows-Freigabe des NAS/u }).check()
  await expect(
    page.getByRole('textbox', { name: 'Name der Freigabe' }),
  ).toBeVisible()
  await expectNoHorizontalOverflow(page)
})

for (const { locale, title, link, daily } of [
  {
    locale: 'de-DE',
    title: 'Sicherung wieder einrichten',
    link: 'Zu „Speicher und Sicherung“',
    daily: 'Tägliche Sicherung',
  },
  {
    locale: 'en-GB',
    title: 'Set up backups again',
    link: 'Go to “Storage and backup”',
    daily: 'Daily backup',
  },
]) {
  test.describe(`Sicherung nach dem Wiederherstellen (${locale})`, () => {
    test.use({ locale, serviceWorkers: 'block' })

    test('Der Hinweis führt nach der Anmeldung zur Sicherung und verschwindet nach dem Einschalten', async ({
      page,
    }) => {
      // Only this page sees the restored state. Other views share the server.
      let backup: BackupStatus = {
        ...emptyBackup,
        folderAvailable: true,
        target: 'ordner',
        notice: { kind: 'after-restore', lastSuccessAt: null },
      }
      await page.route('**/api/backup', (route) =>
        route.fulfill({ json: backup }),
      )
      await page.route('**/api/backup/settings', (route) => {
        expect(route.request().method()).toBe('PATCH')
        expect(route.request().postDataJSON()).toEqual({ enabled: true })
        backup = { ...backup, enabled: true, notice: null }
        return route.fulfill({ json: backup })
      })
      if (locale === 'de-DE') await signIn(page, testAccounts.speicher)
      else {
        await page.goto('/anmelden')
        await page.getByLabel('Username').fill(testAccounts.speicher)
        await page.getByLabel('Password', { exact: true }).fill(testPassword)
        await page.getByRole('button', { name: 'Sign in' }).click()
      }
      const banner = page.getByRole('region', { name: title, exact: true })
      const open = banner.getByRole('link', { name: link })
      await expect(open).toBeVisible()
      await expectNoHorizontalOverflow(page)
      await open.click()
      await expect(page).toHaveURL(/\/einstellungen\/speicher$/u)
      await page.reload()
      await expect(banner).toBeVisible()
      await expect(open).toHaveCount(0)
      const toggle = page.getByRole('switch', { name: daily })
      await expect(toggle).not.toBeChecked()
      await expectNoHorizontalOverflow(page)
      await toggle.click()
      await expect(toggle).toBeChecked()
      await expect(banner).toHaveCount(0)
    })
  })
}

test('keeps unsaved retention edits when choosing to stay on the page', async ({
  page,
}) => {
  await openPage(page)
  const keep = page.getByRole('textbox', { name: /^Tage aufheben/u })
  await expect(keep).toHaveValue('7')
  await keep.fill('40')
  await page
    .getByRole('navigation', { name: 'Hauptnavigation' })
    .getByRole('link', { name: 'Zu erledigen', exact: true })
    .click()

  const dialog = page.getByRole('dialog', { name: 'Ungespeicherte Eingaben' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Hierbleiben' }).click()
  await expect(dialog).toBeHidden()
  await expect(
    page.getByRole('heading', { name: 'Speicher und Sicherung', level: 1 }),
  ).toBeVisible()
  await expect(keep).toHaveValue('40')
  await expect(page).toHaveURL(/\/einstellungen\/speicher$/u)
})

test('sets up WebDAV and confirms the certificate shown by the NAS', async ({
  page,
}) => {
  const certificate = {
    fingerprint:
      'AA:01:02:03:04:05:06:07:08:09:10:11:12:13:14:15:16:17:18:19:20:21:22:23:24:25:26:27:28:29:30:31',
    validTo: '2027-01-02T12:00:00.000Z',
    reason: 'self-signed',
    trusted: false,
  }
  const webdav = {
    host: '192.0.2.27',
    port: 443,
    encryption: 'tls',
    username: 'sicherung',
    path: '/Sicherung',
    passwordSet: true,
    allowUnencrypted: false,
    certificate: null,
    changedCertificate: null,
  } as const
  let backup = emptyBackup
  await page.route('**/api/backup', (route) => route.fulfill({ json: backup }))
  await page.route('**/api/backup/settings', (route) => {
    expect(route.request().method()).toBe('PUT')
    expect(route.request().postDataJSON()).toEqual({
      target: 'webdav',
      sftp: null,
      smb: null,
      webdav: {
        host: '192.0.2.27',
        port: 443,
        encryption: 'tls',
        path: '/Sicherung',
        username: 'sicherung',
        password: 'Erfundenes-NAS-Passwort-10',
        allowUnencrypted: false,
      },
    })
    backup = { ...emptyBackup, target: 'webdav', webdav }
    return route.fulfill({ json: backup })
  })
  await page.route('**/api/backup/certificate/fetch', (route) =>
    route.fulfill({ json: certificate }),
  )
  const confirmed: unknown[] = []
  await page.route('**/api/backup/certificate/confirm', (route) => {
    confirmed.push(route.request().postDataJSON())
    backup = {
      ...backup,
      webdav: {
        ...webdav,
        certificate: {
          fingerprint: certificate.fingerprint,
          confirmedAt: '2026-11-23T12:00:00.000Z',
        },
      },
    }
    return route.fulfill({ json: backup })
  })

  await openPage(page)
  await page.getByRole('radio', { name: 'WebDAV', exact: true }).check()
  const fetchCertificate = page.getByRole('button', {
    name: 'Zertifikat vom NAS abrufen',
  })
  await expect(fetchCertificate).toHaveCount(0)
  await expect(
    page.getByRole('radio', { name: 'Verschlüsselt (https)', exact: true }),
  ).toBeChecked()
  await expect(
    page.getByRole('textbox', { name: 'Port', exact: true }),
  ).toHaveValue('443')
  await page
    .getByRole('textbox', { name: 'Adresse des NAS' })
    .fill('192.0.2.27')
  await page
    .getByRole('textbox', { name: 'Ordner auf dem NAS' })
    .fill('/Sicherung')
  await page.getByRole('textbox', { name: 'Benutzername' }).fill('sicherung')
  await page
    .getByLabel('Passwort', { exact: true })
    .fill('Erfundenes-NAS-Passwort-10')
  await saveWay(page).click()
  await expect(waySaved(page)).toBeVisible()
  await fetchCertificate.click()
  await expect(
    page.getByText('Das Zertifikat ist selbst ausgestellt.', { exact: true }),
  ).toBeVisible()
  await expect(
    page.getByText(
      'AA:01:02:03:04:05:06:07:08:09:10:11:12:13:14:15:16:17:18:19:20:21:22:23:24:25:26:27:28:29:30:31',
      { exact: true },
    ),
  ).toBeVisible()
  await page
    .getByRole('button', { name: 'Zertifikat bestätigen', exact: true })
    .click()
  await expect(
    page.getByText('Bestätigtes Zertifikat', { exact: true }),
  ).toBeVisible()
  await expect(fact(page, 'Bestätigtes Zertifikat')).toHaveText(
    'AA:01:02:03:04:05:06:07:08:09:10:11:12:13:14:15:16:17:18:19:20:21:22:23:24:25:26:27:28:29:30:31',
  )
  expect(confirmed).toEqual([
    {
      target: 'webdav',
      fingerprint:
        'AA:01:02:03:04:05:06:07:08:09:10:11:12:13:14:15:16:17:18:19:20:21:22:23:24:25:26:27:28:29:30:31',
    },
  ])
})

test('shows the FTP warning and checkbox only after saving the connection', async ({
  page,
}) => {
  let backup = emptyBackup
  const consents: unknown[] = []
  await page.route('**/api/backup', (route) => route.fulfill({ json: backup }))
  await page.route('**/api/backup/settings', (route) => {
    expect(route.request().method()).toBe('PUT')
    const sent = route.request().postDataJSON() as {
      ftp?: { allowUnencrypted?: boolean }
    }
    consents.push(sent.ftp?.allowUnencrypted)
    backup = {
      ...emptyBackup,
      target: 'ftp',
      ftp: {
        host: '192.0.2.28',
        port: 21,
        encryption: 'none',
        username: 'sicherung',
        path: '',
        passwordSet: true,
        allowUnencrypted: sent.ftp?.allowUnencrypted === true,
        certificate: null,
        changedCertificate: null,
      },
    }
    return route.fulfill({ json: backup })
  })

  await openPage(page)
  await page.getByRole('radio', { name: 'FTP', exact: true }).check()
  await expect(
    page.getByRole('radio', { name: 'Verschlüsselt (FTPS)', exact: true }),
  ).toBeChecked()
  await page
    .getByRole('radio', { name: 'Ohne Verschlüsselung (FTP)', exact: true })
    .check()
  await page
    .getByRole('textbox', { name: 'Adresse des NAS' })
    .fill('192.0.2.28')
  await page.getByRole('textbox', { name: 'Benutzername' }).fill('sicherung')
  await page
    .getByLabel('Passwort', { exact: true })
    .fill('Erfundenes-NAS-Passwort-11')
  const hint = page.getByText(
    'Nach dem Speichern musst du die Übertragung ohne Verschlüsselung noch ausdrücklich erlauben.',
    { exact: true },
  )
  const allow = page.getByRole('checkbox', {
    name: 'Ich habe das gelesen und erlaube PostFuchs, ohne Verschlüsselung an dieses NAS zu senden.',
  })
  const save = page.getByRole('button', {
    name: 'Sicherungsweg speichern',
    exact: true,
  })
  await expect(hint).toBeVisible()
  await expect(allow).toHaveCount(0)
  await save.click()
  await expect(hint).toBeHidden()
  await expect(allow).toBeVisible()
  await expect(allow).not.toBeChecked()
  await expect(allow).toHaveAccessibleDescription(
    'Ohne Verschlüsselung gehen alle Briefe, auch die aus „privat“, lesbar durch dein Heimnetz. Auch dein Benutzername und dein Passwort für das NAS gehen lesbar mit. Jedes Gerät im Heimnetz, das mithört, kann sie mitlesen und sich damit selbst an deinem NAS anmelden. Das ist unsicherer als die Windows-Freigabe ohne Verschlüsselung, bei der das Passwort nicht lesbar übertragen wird. Lege auf dem NAS einen eigenen Benutzer an, der nur den Sicherungsordner sehen darf, und verwende sein Passwort nirgends sonst. Nimm diesen Weg nur, wenn dein NAS keinen verschlüsselten anbietet.',
  )
  await expect(
    page.getByText(
      'Auch dein Benutzername und dein Passwort für das NAS gehen lesbar mit.',
      { exact: true },
    ),
  ).toBeVisible()

  const savedWarning = page.getByText(
    'Die Sicherung geht ohne Verschlüsselung: Briefe, Benutzername und Passwort gehen lesbar durchs Heimnetz.',
    { exact: true },
  )
  await allow.check()
  await expect(savedWarning).toBeHidden()
  await save.click()
  await expect(savedWarning).toBeVisible()
  expect(consents).toEqual([false, true])
})

test.describe('backup settings', () => {
  // They change the one backup of the shared test server.
  test.describe.configure({ mode: 'serial' })
  test.skip(
    ({ browserName }) => browserName !== 'firefox',
    'Die Sicherung gibt es auf dem Testserver nur einmal.',
  )

  test('backs up into the folder on the server', async ({ page }) => {
    await openPage(page)
    const folder = page.getByRole('radio', { name: /Ordner auf dem Server/u })
    // A retry finds the folder saved already; then there is nothing to save.
    const alreadySaved = await folder.isChecked()
    await folder.check()
    // Keep the clock-driven backup from competing with the manual run.
    await turnDailyOff(page)
    if (alreadySaved) {
      await expect(saveWay(page)).toBeDisabled()
    } else {
      await saveWay(page).click()
      await expect(waySaved(page)).toBeVisible()
    }

    await page.getByRole('button', { name: 'Verbindung prüfen' }).click()
    await expect(
      page.getByText(
        'Verbindung klappt: PostFuchs kann in den Sicherungsordner schreiben.',
      ),
    ).toBeVisible()

    const [manualRun] = await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === '/api/backup/run' &&
          response.request().method() === 'POST',
      ),
      page.getByRole('button', { name: 'Jetzt sichern' }).click(),
    ])
    expect(manualRun.status()).toBe(202)
    await expect(fact(page, 'Letzte erfolgreiche Sicherung')).not.toHaveText(
      'noch keine',
      { timeout: 20_000 },
    )
    await expect(fact(page, 'Im letzten Stand')).toContainText('neu übertragen')
  })

  test('keeps the daily backup switched on after a reload', async ({
    page,
  }) => {
    await openPage(page)
    const daily = dailySwitch(page)
    await expect(daily).not.toBeChecked()
    const [request] = await Promise.all([
      page.waitForRequest('**/api/backup/settings'),
      daily.click(),
    ])
    expect(request.method()).toBe('PATCH')
    expect(request.postDataJSON()).toEqual({ enabled: true })
    await expect(
      page.getByText('Gespeichert: Tägliche Sicherung ist an.'),
    ).toBeVisible()

    await page.reload()
    await expect(daily).toBeChecked()

    // Switched off again, so no clock-driven backup runs during other tests.
    await turnDailyOff(page)
  })

  test('shows the key of the NAS and keeps the password hidden', async ({
    page,
  }) => {
    // A stand-in for the NAS that only shows its key.
    const hostKey = utils.generateKeyPairSync('ed25519').private
    const parsed = utils.parseKey(hostKey)
    if (parsed instanceof Error || Array.isArray(parsed)) throw new Error('key')
    const fingerprint = `SHA256:${createHash('sha256')
      .update(parsed.getPublicSSH())
      .digest('base64')
      .replace(/=+$/u, '')}`
    const nas = new Server({ hostKeys: [hostKey] }, (client) => {
      client.on('error', () => undefined)
      client.on('authentication', (context) => context.reject())
    })
    const port = await new Promise<number>((resolve) =>
      nas.listen(0, '127.0.0.1', () => {
        const address = nas.address()
        resolve(typeof address === 'object' && address ? address.port : 0)
      }),
    )
    try {
      await openPage(page)
      await turnDailyOff(page)
      await page
        .getByRole('radio', { name: /Direkt zum NAS per SFTP/u })
        .check()
      await page.getByLabel('Adresse des NAS').fill('127.0.0.1')
      await page.getByLabel('Port').fill(String(port))
      await page.getByLabel('Benutzername').fill('sicherung')
      await page.getByLabel('Passwort').fill('Erfundenes-NAS-Passwort-7')
      await page.getByLabel('Ordner auf dem NAS').fill('/Sicherung')
      await saveWay(page).click()
      await expect(waySaved(page)).toBeVisible()
      // Never shown again.
      await expect(page.getByLabel('Passwort')).toHaveValue('')
      await expect(page.getByLabel('Passwort')).toHaveAttribute(
        'placeholder',
        'gespeichert, bleibt so',
      )
      await expect(
        page.getByText('Noch kein Schlüssel bestätigt.'),
      ).toBeVisible()

      await page
        .getByRole('button', { name: 'Schlüssel vom NAS abrufen' })
        .click()
      await expect(page.getByText(`ssh-ed25519 ${fingerprint}`)).toBeVisible()
      await page
        .getByRole('button', { name: 'Diesen Schlüssel bestätigen' })
        .click()
      await expect(fact(page, 'Bestätigter Schlüssel')).toHaveText(
        `ssh-ed25519 ${fingerprint}`,
      )

      // Another port is another device: the saved password does not go along.
      await page.getByLabel('Port').fill(String(port + 1))
      await expect(
        page.getByText(
          'Für eine neue Adresse oder einen neuen Port brauchst du das Passwort neu; das gespeicherte gilt nur für das bisherige NAS.',
        ),
      ).toBeVisible()
      await saveWay(page).click()
      await expect(
        page.getByText('Bitte gib das Passwort für das NAS ein.'),
      ).toBeVisible()
      await page
        .getByRole('form', { name: 'Wohin und Zugangsdaten' })
        .getByRole('button', { name: 'Änderungen verwerfen' })
        .click()
      // The confirmed key stays saved after the rejected change.
      await page.reload()
      await expect(fact(page, 'Bestätigter Schlüssel')).toHaveText(
        `ssh-ed25519 ${fingerprint}`,
      )
    } finally {
      await new Promise<void>((resolve) => nas.close(() => resolve()))
    }
  })

  test('remembers a Windows share and explains when its name cannot be resolved', async ({
    page,
  }) => {
    await openPage(page)
    await turnDailyOff(page)
    const smb = page.getByRole('radio', { name: /^Windows-Freigabe des NAS/u })
    await smb.check()
    const address = page.getByRole('textbox', { name: 'Adresse des NAS' })
    const share = page.getByRole('textbox', { name: 'Name der Freigabe' })
    const folder = page.getByRole('textbox', {
      name: 'Unterordner (freiwillig)',
    })
    const username = page.getByRole('textbox', { name: 'Benutzername' })
    const password = page.getByLabel('Passwort', { exact: true })
    await address.fill('nas.invalid')
    await share.fill('Sicherung')
    await folder.fill('Briefe/Jahr')
    await username.fill('sicherung')
    await password.fill('Erfundenes-NAS-Passwort-8')
    await saveWay(page).click()
    await expect(waySaved(page)).toBeVisible()
    await expect(password).toHaveValue('')

    await page.reload()
    await expect(smb).toBeChecked()
    await expect(address).toHaveValue('nas.invalid')
    await expect(share).toHaveValue('Sicherung')
    await expect(folder).toHaveValue('Briefe/Jahr')
    await expect(username).toHaveValue('sicherung')
    await expect(password).toHaveValue('')
    await expect(password).toHaveAttribute(
      'placeholder',
      'gespeichert, bleibt so',
    )

    await page.getByRole('button', { name: 'Verbindung prüfen' }).click()
    await expect(
      page.getByRole('alert').filter({
        hasText:
          'Das NAS war nicht erreichbar. Vielleicht schläft es oder ist ausgeschaltet; PostFuchs versucht es später erneut.',
      }),
    ).toBeVisible({ timeout: 20_000 })
  })

  test('keeps the retention tiers after a reload', async ({ page }) => {
    await openPage(page)
    const part = page.getByRole('form', { name: 'Aufheben und warnen' })
    const weeks = part.getByRole('textbox', { name: /^Wochen aufheben/u })
    const months = part.getByRole('textbox', { name: /^Monate aufheben/u })
    const years = part.getByRole('textbox', { name: /^Jahre aufheben/u })
    async function save(values: [string, string, string]) {
      for (const [index, field] of [weeks, months, years].entries())
        await field.fill(values[index]!)
      const [response] = await Promise.all([
        page.waitForResponse(
          (response) =>
            response.url().endsWith('/api/backup/settings') &&
            response.request().method() === 'PATCH',
        ),
        part.getByRole('button', { name: 'Speichern' }).click(),
      ])
      expect(response.ok(), await response.text()).toBe(true)
      return response.request()
    }
    const defaults: [string, string, string] = ['4', '12', '3']
    /** Decides by what the server has saved, not by the fields. */
    async function restoreDefaults() {
      const response = await page.request.get('/api/backup')
      expect(response.ok()).toBe(true)
      const saved = (await response.json()) as Record<string, unknown>
      const current = [saved.keepWeeks, saved.keepMonths, saved.keepYears]
      if (current.some((value, index) => String(value) !== defaults[index]))
        await save(defaults)
    }
    // A retry after a failed attempt starts from the defaults again.
    await restoreDefaults()
    try {
      const request = await save(['6', '0', '2'])
      expect(request.method()).toBe('PATCH')
      expect(request.postDataJSON()).toEqual({
        keepWeeks: 6,
        keepMonths: 0,
        keepYears: 2,
      })
      await page.reload()
      await expect(weeks).toHaveValue('6')
      await expect(months).toHaveValue('0')
      await expect(years).toHaveValue('2')
      await expect(
        part.getByRole('textbox', { name: /^Tage aufheben/u }),
      ).toHaveAccessibleDescription(
        /den letzten Stand von 6 Wochen und 2 Jahren\./u,
      )
    } finally {
      // Back to the defaults for the other tests.
      await restoreDefaults()
    }
  })

  test('lines up the fields side by side even when a hint or label wraps', async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, 'Am Handy stehen die Felder untereinander.')
    // Narrow enough for two columns in which hints and labels wrap.
    await page.setViewportSize({ width: 680, height: 1400 })
    await openPage(page)
    await page
      .getByRole('radio', { name: /^Windows-Freigabe des NAS/u })
      .check()
    async function top(name: string) {
      const box = await page.getByLabel(name, { exact: true }).boundingBox()
      expect(box, name).not.toBeNull()
      return Math.round(box!.y)
    }
    const rows = [
      ['Adresse des NAS', 'Name der Freigabe'],
      ['Benutzername', 'Passwort'],
    ]
    for (const row of rows) {
      const tops = await Promise.all(row.map(top))
      expect(new Set(tops).size, `${row.join(', ')}: ${tops.join(', ')}`).toBe(
        1,
      )
    }
    const order = [
      'Uhrzeit',
      'Tage aufheben',
      'Wochen aufheben',
      'Monate aufheben',
      'Jahre aufheben',
      'Warnen nach Tagen ohne Sicherung',
    ]
    for (const [index, below] of order.entries()) {
      if (index === 0) continue
      const above = order[index - 1]!
      expect(await top(above), `${above} über ${below}`).toBeLessThan(
        await top(below),
      )
    }
    await expectNoHorizontalOverflow(page)
  })

  test('plans the next attempt once the daily backup to a Windows share is switched on', async ({
    page,
  }) => {
    await openPage(page)
    await page
      .getByRole('radio', { name: /^Windows-Freigabe des NAS/u })
      .check()
    const daily = dailySwitch(page)
    await page
      .getByRole('textbox', { name: 'Adresse des NAS' })
      .fill('nas.invalid')
    await page
      .getByRole('textbox', { name: 'Name der Freigabe' })
      .fill('Sicherung')
    await page.getByRole('textbox', { name: 'Benutzername' }).fill('sicherung')
    await page
      .getByLabel('Passwort', { exact: true })
      .fill('Erfundenes-NAS-Passwort-9')
    const next = fact(page, 'Nächster Versuch')
    await turnDailyOff(page)
    await saveWay(page).click()
    await expect(waySaved(page)).toBeVisible()
    await expect(next).toHaveText('Sicherung ist ausgeschaltet')

    await daily.click()
    await expect(
      page.getByText('Gespeichert: Tägliche Sicherung ist an.'),
    ).toBeVisible()
    // The NAS name does not resolve, so a run may start and fail at once.
    const planned = /^(\d{2}\.\d{2}\.\d{4}, \d{2}:\d{2}|läuft gerade)$/u
    await expect(next).toHaveText(planned)
    await page.reload()
    await expect(daily).toBeChecked()
    await expect(next).toHaveText(planned)

    await turnDailyOff(page)
    await expect(next).toHaveText('Sicherung ist ausgeschaltet')
  })
})

test.describe('Verbindungsprüfung ohne Netz', () => {
  // In-flight background requests may fail when the connection drops.
  test.use({ failOnPageErrors: false, serviceWorkers: 'block' })

  test('„Verbindung prüfen“ bricht ohne Netz sofort ab und läuft nicht nach', async ({
    page,
    context,
  }) => {
    await page.route('**/api/backup', (route) =>
      route.fulfill({ json: emptyBackup }),
    )
    await page.route('**/api/backup/check', (route) =>
      route.fulfill({ json: { ok: true, errorKind: null } }),
    )
    await openPage(page)
    const check = page.getByRole('button', { name: 'Verbindung prüfen' })
    await expect(check).toBeEnabled()
    let writes = 0
    page.on('request', (request) => {
      if (
        new URL(request.url()).pathname === '/api/backup/check' &&
        request.method() === 'POST'
      )
        writes++
    })
    await context.setOffline(true)
    try {
      await page.waitForFunction(() => navigator.onLine === false)
      await check.click()
      await expect(
        page.getByText(
          'Keine Verbindung. Es wurde nichts gespeichert. Versuch es noch einmal, wenn du wieder online bist.',
          { exact: false },
        ),
      ).toBeVisible()
      await expect(check).not.toHaveAttribute('aria-busy', 'true')
      expect(writes).toBe(0)
    } finally {
      await context.setOffline(false)
    }
    await page.waitForFunction(() => navigator.onLine === true)
    const refreshed = await page.evaluate(
      async () => (await fetch('/api/backup')).ok,
    )
    expect(refreshed).toBe(true)
    expect(writes).toBe(0)
    await expect(check).toBeEnabled()
    await check.click()
    await expect(
      page.getByText(
        'Verbindung klappt: PostFuchs kann in den Sicherungsordner schreiben.',
      ),
    ).toBeVisible()
    expect(writes).toBe(1)
  })
})
