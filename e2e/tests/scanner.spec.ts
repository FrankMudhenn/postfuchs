import { readFile } from 'node:fs/promises'
import type { IngestionStatus, ScannerSettings } from '@postfuchs/shared'
import type { Page } from '@playwright/test'
import { Client } from 'ssh2'
import { testAccounts } from '../seed/konten.mjs'
import { expect, test } from '../support/fixtures'
import { fact } from '../support/locators'
import { expectNoHorizontalOverflow, signIn } from '../support/session'

const letterFile = new URL(
  '../fixtures/erfundene-musterrechnung.pdf',
  import.meta.url,
)

/** Sends a file like a scanner would: SFTP with user name and password. */
async function sendLikeAScanner(
  port: number,
  username: string,
  password: string,
  path: string,
  data: Buffer,
) {
  const client = new Client()
  try {
    await new Promise<void>((resolve, reject) => {
      client.on('ready', () => resolve())
      client.on('error', reject)
      client.connect({ host: '127.0.0.1', port, username, password })
    })
    await new Promise<void>((resolve, reject) =>
      client.sftp((error, sftp) => {
        if (error) return reject(error)
        sftp.writeFile(path, data, (writeError) =>
          writeError ? reject(writeError) : resolve(),
        )
      }),
    )
  } finally {
    client.end()
  }
}

async function createAccount(page: Page, username: string) {
  const form = page.getByRole('group').filter({
    has: page.getByRole('button', { name: 'Scanner-Konto anlegen' }),
  })
  await form.getByLabel('Benutzername').fill(username)
  await form.getByRole('button', { name: 'Passwort erzeugen' }).click()
  const password = await form.getByLabel('Passwort').inputValue()
  expect(password).toMatch(/^[A-Za-z0-9]{20}$/u)
  await form.getByRole('button', { name: 'Scanner-Konto anlegen' }).click()
  await expect(
    page.getByText(`Gespeichert: Scanner-Konto „${username}“ angelegt.`),
  ).toBeVisible()
  // The form is empty again; the password is not shown anymore.
  await expect(form.getByLabel('Passwort')).toHaveValue('')
  return password
}

function accountItem(page: Page, username: string) {
  return page
    .getByRole('listitem')
    .filter({ has: page.getByText(username, { exact: true }) })
}

test('Ein Scanner-Konto anlegen und einen Brief wie der Scanner senden', async ({
  page,
}, testInfo) => {
  // All views share one test server: each view has its own scanner account.
  const username = `scanner-${testInfo.project.name}`
  await signIn(page, testAccounts.scanner)
  await page.goto('/einstellungen/scanner')
  await expect(
    page.getByRole('heading', { name: 'Scanner', level: 1 }),
  ).toBeVisible()
  await expect(fact(page, 'Host-Adresse')).toHaveText('127.0.0.1')
  const port = Number(await fact(page, 'Port-Nummer').textContent())
  expect(port).toBeGreaterThan(0)
  // The test server has a scan folder for "Altbestand" (#15).
  await expect(fact(page, 'Zielordner')).toHaveText(
    '„post“ für normale Briefe, „privat“ für Briefe, die nie an die KI gehen, „altbestand“ für alte Unterlagen, deren Zahlungen als erledigt gelten',
  )
  await expect(page.getByText(/^SHA256:[A-Za-z0-9+/]{43}$/u)).toHaveCount(2)
  await expect(
    page.getByRole('link', { name: 'RSA-Schlüssel herunterladen' }),
  ).toHaveAttribute('download', 'postfuchs-rsa.pub')

  const password = await createAccount(page, username)
  const item = accountItem(page, username)
  await expect(fact(item, 'Letzter Verbindungsversuch')).toHaveText(
    'noch keiner',
  )
  await expectNoHorizontalOverflow(page)

  const fileName = `E2E-Brief-${testInfo.project.name}.pdf`
  await sendLikeAScanner(
    port,
    username,
    password,
    `post/${fileName}`,
    await readFile(letterFile),
  )
  // The page asks again every ten seconds.
  await expect(fact(item, 'Letzte empfangene Datei')).toContainText(
    `„${fileName}“ in „post“`,
    { timeout: 20_000 },
  )
  await expect(fact(item, 'Letzter Verbindungsversuch')).toContainText(
    'angemeldet',
  )
  await expectNoHorizontalOverflow(page)
})

test('Ein Scanner-Konto bekommt ein neues Passwort, wird gesperrt, entsperrt und gelöscht', async ({
  page,
}, testInfo) => {
  const username = `wechsel-${testInfo.project.name}`
  await signIn(page, testAccounts.scanner)
  await page.goto('/einstellungen/scanner')
  await createAccount(page, username)
  const item = accountItem(page, username)

  await item.getByRole('button', { name: 'Passwort ändern' }).click()
  await item.getByLabel(`Neues Passwort für ${username}`).fill('kurz')
  await item.getByRole('button', { name: 'Passwort speichern' }).click()
  await expect(item.getByRole('alert')).toContainText(
    'Das Passwort muss 12 bis 32 Zeichen lang sein',
  )
  await item.getByRole('button', { name: 'Passwort erzeugen' }).click()
  await item.getByRole('button', { name: 'Passwort speichern' }).click()
  await expect(
    item.getByRole('button', { name: 'Passwort ändern' }),
  ).toBeVisible()

  await item.getByRole('button', { name: 'Sperren' }).click()
  await expect(item.getByText('gesperrt', { exact: true })).toBeVisible()
  await item.getByRole('button', { name: 'Entsperren' }).click()
  await expect(item.getByText('gesperrt', { exact: true })).toHaveCount(0)

  await item.getByRole('button', { name: 'Löschen' }).click()
  await expect(item).toContainText(
    `Scanner-Konto „${username}“ wirklich löschen?`,
  )
  await item.getByRole('button', { name: 'Ja, löschen' }).click()
  await expect(accountItem(page, username)).toHaveCount(0)
  await expectNoHorizontalOverflow(page)
})

const standIn: ScannerSettings = {
  running: true,
  port: 2222,
  folders: ['post', 'privat'],
  hostKeys: [
    {
      algorithm: 'ed25519',
      fingerprint: 'SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      publicKey: 'ssh-ed25519 AAAA postfuchs',
    },
  ],
  legacyAlgorithms: false,
  legacyAvailable: true,
  accounts: [],
  lastHandshake: {
    at: '2026-11-22T09:15:00.000Z',
    failedStage: 'kex',
    client: 'SSH-2.0-Erfundener_Scanner',
    offered: {
      kex: ['diffie-hellman-group14-sha1', 'diffie-hellman-group1-sha1'],
      hostKey: ['ssh-rsa', 'ssh-dss'],
      cipher: ['aes128-ctr'],
      mac: ['hmac-sha1'],
    },
    agreed: null,
    legacy: false,
  },
}

test('Die letzte Verbindung zeigt, was ein älterer Scanner anbietet, und der Schalter lässt ihn zu', async ({
  page,
}) => {
  let settings = structuredClone(standIn)
  const saved: unknown[] = []
  await page.route('**/api/scanner', async (route) => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON() as {
        legacyAlgorithms: boolean
      }
      saved.push(body)
      settings = { ...settings, legacyAlgorithms: body.legacyAlgorithms }
    }
    return route.fulfill({ json: settings })
  })
  await signIn(page, testAccounts.scanner)
  await page.goto('/einstellungen/scanner')

  await expect(fact(page, 'Ergebnis')).toHaveText(
    'gescheitert beim Schlüsselaustausch',
  )
  await expect(fact(page, 'Gerät meldet sich als')).toHaveText(
    'SSH-2.0-Erfundener_Scanner',
  )
  await expect(fact(page, 'Angebotener Schlüsselaustausch')).toHaveText(
    'diffie-hellman-group14-sha1, diffie-hellman-group1-sha1',
  )
  await expect(fact(page, 'Angebotene Server-Schlüssel')).toHaveText(
    'ssh-rsa, ssh-dss',
  )
  const tip = page.getByText(
    'Das Gerät bietet nur ältere Verfahren an. Schalte „Ältere Scanner zulassen“ ein und versuche es noch einmal.',
  )
  await expect(tip).toBeVisible()

  const toggle = page.getByRole('checkbox', { name: 'Ältere Scanner zulassen' })
  await expect(toggle).not.toBeChecked()
  await toggle.click()
  await expect(
    page.getByText('Gespeichert: Ältere Scanner sind zugelassen.'),
  ).toBeVisible()
  expect(saved).toEqual([{ legacyAlgorithms: true }])
  await expect(tip).toHaveCount(0)
  await page.reload()
  await expect(toggle).toBeChecked()
  await expect(tip).toHaveCount(0)
  await expectNoHorizontalOverflow(page)
})

test('Der Schalter warnt, wenn das System die älteren Verfahren gar nicht kann', async ({
  page,
}) => {
  await page.route('**/api/scanner', (route) =>
    route.fulfill({
      json: { ...standIn, legacyAlgorithms: true, legacyAvailable: false },
    }),
  )
  await signIn(page, testAccounts.scanner)
  await page.goto('/einstellungen/scanner')
  await expect(
    page.getByText(
      'Dieses System erlaubt das ältere Verfahren „ssh-rsa“ nicht',
    ),
  ).toBeVisible()
})

test('Abgelehnte Scanner-Dateien und Fehlanmeldungen stehen in den Eingangs-Hinweisen', async ({
  page,
}) => {
  const status: IngestionStatus = {
    working: true,
    lastIngestedAt: null,
    moreProblems: 0,
    rescannedInTrash: 0,
    legacyFolder: false,
    problems: [
      {
        kind: 'scanner-file-too-large',
        folder: 'scan',
        fileName: 'Riesenbrief.pdf',
        since: '2026-11-22T09:15:00.000Z',
        count: null,
      },
      {
        kind: 'scanner-login-failed',
        folder: null,
        fileName: null,
        since: '2026-11-22T09:16:00.000Z',
        count: 3,
      },
    ],
  }
  await page.route('**/api/ingestion', (route) =>
    route.fulfill({ json: status }),
  )
  await signIn(page, testAccounts.scanner)
  const banner = page.getByRole('region', { name: 'Probleme im Eingang' })
  const large = banner
    .getByRole('listitem')
    .filter({ hasText: 'Scanner: Datei zu groß' })
  await expect(large).toContainText('„Riesenbrief.pdf“ im Scan-Ordner')
  await expect(large).toContainText('(PDF bis 50 MB, Foto bis 25 MB)')
  const login = banner
    .getByRole('listitem')
    .filter({ hasText: 'Scanner: Anmeldung fehlgeschlagen' })
  await expect(login).toContainText(
    '3-mal hat sich ein Gerät beim Scanner-Empfang mit einem falschen Benutzernamen oder Passwort angemeldet.',
  )
  await expectNoHorizontalOverflow(page)
  await login.getByRole('link', { name: 'Zur Seite „Scanner“' }).click()
  await expect(page).toHaveURL(/\/einstellungen\/scanner$/u)
})
