import type { CalendarStatus } from '@postfuchs/shared'
import type { Page } from '@playwright/test'
import { testAccounts } from '../seed/konten.mjs'
import { expect, test } from '../support/fixtures'
import { expectNoHorizontalOverflow, signIn } from '../support/session'

async function openCalendar(page: Page, username = testAccounts.speicher) {
  await signIn(page, username)
  await page
    .getByRole('banner')
    .getByRole('link', { name: /^Einstellungen(?:,|$)/u })
    .click()
  await expect(page).toHaveURL('/einstellungen')
  await page
    .getByRole('main')
    .getByRole('link', { name: /^Kalender/u })
    .click()
  await expect(page).toHaveURL('/einstellungen/kalender')
  await expect(
    page.getByRole('heading', { name: 'Kalender', exact: true, level: 1 }),
  ).toBeVisible()
  await expect(page.getByLabel('Adresse des Kalenders')).toBeVisible()
}

test('Von den Einstellungen zum Kalender und zurück', async ({ page }) => {
  await openCalendar(page)
  await expectNoHorizontalOverflow(page)
  await page.getByRole('link', { name: 'Zurück zu Einstellungen' }).click()
  await expect(page).toHaveURL('/einstellungen')
  await expect(
    page.getByRole('heading', { name: 'Einstellungen', level: 1 }),
  ).toBeVisible()
})

test('Verbindung, Kalenderwahl, Aufgabenarten und Erinnerungen bleiben gespeichert', async ({
  page,
  browserName,
  isMobile,
}) => {
  test.skip(
    browserName !== 'chromium' || isMobile,
    'Die Kalender-Einstellungen sind für alle Ansichten auf dem Testserver gemeinsam.',
  )
  await openCalendar(page)
  await page.getByLabel('Adresse des Kalenders').fill('https://192.0.2.10/')
  await page.getByLabel('Benutzername').fill('kalender-test')
  const password = page.getByLabel('Passwort oder App-Passwort')
  await password.fill('Erfundenes-Kalender-Passwort-7')
  await expect(
    page.getByRole('switch', { name: 'Aufgaben in den Kalender übertragen' }),
  ).not.toBeChecked()
  await page.route('**/api/calendar/test', (route) =>
    route.fulfill({
      json: {
        ok: true,
        calendars: [{ url: 'https://192.0.2.10/familie/', name: 'Familie' }],
      },
    }),
  )
  const [testRequest] = await Promise.all([
    page.waitForRequest('**/api/calendar/test'),
    page.getByRole('button', { name: 'Verbindung prüfen' }).click(),
  ])
  expect(testRequest.method()).toBe('POST')
  expect(testRequest.postDataJSON()).toEqual({
    serverUrl: 'https://192.0.2.10/',
    username: 'kalender-test',
    password: 'Erfundenes-Kalender-Passwort-7',
  })
  const calendarChoice = page.getByRole('combobox', {
    name: 'Kalender',
    exact: true,
  })
  await expect(calendarChoice).toBeEnabled()
  await calendarChoice.selectOption({ label: 'Familie' })
  // Playwright matches the whole text of the tag, its pencil included.
  await expect(
    page.getByText('✎ Nicht gespeichert', { exact: true }),
  ).toBeVisible()
  // Screen readers hear which group is unsaved and that it needs its button.
  await expect(
    page.getByRole('status').filter({ hasText: /^Verbindung: /u }),
  ).toHaveText(
    'Verbindung: ✎ Nicht gespeichert. Erst der Knopf am Ende dieses Bereichs speichert deine Eingaben.',
  )
  const [connectionRequest] = await Promise.all([
    page.waitForRequest('**/api/calendar/settings'),
    page.getByRole('button', { name: 'Verbindung speichern' }).click(),
  ])
  expect(connectionRequest.method()).toBe('PUT')
  expect(connectionRequest.postDataJSON()).toEqual({
    serverUrl: 'https://192.0.2.10/',
    username: 'kalender-test',
    password: 'Erfundenes-Kalender-Passwort-7',
    calendarUrl: 'https://192.0.2.10/familie/',
    calendarName: 'Familie',
  })
  await expect(page.getByText('Gespeichert: Kalenderverbindung.')).toBeVisible()
  await expect(calendarChoice).toHaveValue('https://192.0.2.10/familie/')

  const appointmentReminder = page.getByLabel('Termine: so viele Tage vorher')
  const deadlineReminder = page.getByLabel(
    'Fristen und Einreichen: so viele Tage vorher',
  )
  await appointmentReminder.selectOption('4')
  await expect(appointmentReminder).not.toHaveAttribute('aria-busy', 'true')
  if ((await deadlineReminder.inputValue()) === '7') {
    await deadlineReminder.selectOption('6')
    await expect(deadlineReminder).not.toHaveAttribute('aria-busy', 'true')
  }
  const [reminderRequest] = await Promise.all([
    page.waitForRequest('**/api/calendar/settings'),
    deadlineReminder.selectOption('7'),
  ])
  expect(reminderRequest.method()).toBe('PATCH')
  expect(reminderRequest.postDataJSON()).toEqual({ reminderFristDays: 7 })
  await expect(deadlineReminder).not.toHaveAttribute('aria-busy', 'true')

  const privateTasks = page.getByRole('checkbox', {
    name: 'Aufgaben an Briefen aus ‚privat‘ auch eintragen',
  })
  const privateWarning = page.getByText(
    'Kurze Titel dieser Aufgaben landen dann bei deinem Kalender-Anbieter, also außerhalb deines Heimnetzes, wenn der Kalender nicht bei dir zu Hause läuft. Dort stehen nur ihre Art, ihr Titel und wann sie fällig sind, ohne Absender, Briefdatum und Ort.',
  )
  await privateTasks.uncheck()
  await expect(privateTasks).not.toHaveAttribute('aria-busy', 'true')
  await expect(privateWarning).toHaveCount(0)
  await privateTasks.check()
  await expect(privateWarning).toBeVisible()
  await expect(
    page.getByText('Gespeichert: Aufgaben aus „privat“ werden übertragen.'),
  ).toBeVisible()
  await privateTasks.uncheck()
  await expect(privateTasks).not.toHaveAttribute('aria-busy', 'true')

  const appointment = page.getByRole('checkbox', {
    name: 'Termin',
    exact: true,
  })
  const decision = page.getByRole('checkbox', {
    name: 'Entscheiden',
    exact: true,
  })
  // Restore a known starting point when Playwright retries against the same server.
  await appointment.check()
  await decision.uncheck()
  await expect(appointment).not.toHaveAttribute('aria-busy', 'true')
  await expect(decision).not.toHaveAttribute('aria-busy', 'true')

  await page.reload()
  await expect(page.getByLabel('Adresse des Kalenders')).toHaveValue(
    'https://192.0.2.10/',
  )
  await expect(page.getByLabel('Benutzername')).toHaveValue('kalender-test')
  await expect(password).toHaveValue('')
  await expect(password).toHaveAttribute(
    'placeholder',
    'Gespeichert. Leer lassen, um es zu behalten.',
  )
  await expect(calendarChoice).toHaveValue('https://192.0.2.10/familie/')
  await expect(appointment).toBeChecked()
  await expect(decision).not.toBeChecked()
  await expect(appointmentReminder).toHaveValue('4')
  await expect(deadlineReminder).toHaveValue('7')

  const [appointmentRequest] = await Promise.all([
    page.waitForRequest('**/api/calendar/settings'),
    appointment.uncheck(),
  ])
  expect(appointmentRequest.method()).toBe('PATCH')
  expect(appointmentRequest.postDataJSON()).toEqual({
    kinds: { termin: false },
  })
  await expect(
    page.getByText('Gespeichert: „Termin“ ist im Kalender abgewählt.'),
  ).toBeVisible()
  const [decisionRequest] = await Promise.all([
    page.waitForRequest('**/api/calendar/settings'),
    decision.check(),
  ])
  expect(decisionRequest.method()).toBe('PATCH')
  expect(decisionRequest.postDataJSON()).toEqual({
    kinds: { entscheiden: true },
  })
  await expect(
    page.getByText('Gespeichert: „Entscheiden“ ist im Kalender ausgewählt.'),
  ).toBeVisible()
  await page.reload()
  await expect(appointment).not.toBeChecked()
  await expect(decision).toBeChecked()
})

test('Der Verbindungstest lehnt localhost und öffentliches http ab', async ({
  page,
  browserName,
  isMobile,
}) => {
  // The server counts connection tests per account across all views and retries.
  const username = isMobile
    ? testAccounts.scanner
    : browserName === 'firefox'
      ? testAccounts.einstellungen
      : testAccounts.speicher
  await openCalendar(page, username)
  const address = page.getByLabel('Adresse des Kalenders')
  const testConnection = page.getByRole('button', { name: 'Verbindung prüfen' })
  const homeNetwork = page.getByRole('switch', {
    name: 'Kalender im Heimnetz erlauben',
  })
  if (await homeNetwork.isChecked()) {
    await homeNetwork.click()
    await expect(homeNetwork).not.toHaveAttribute('aria-busy', 'true')
  }
  await address.fill('https://localhost/')
  await page.getByLabel('Benutzername').fill('kalender-test')
  await page
    .getByLabel('Passwort oder App-Passwort')
    .fill('Erfundenes-Kalender-Passwort-7')
  await testConnection.click()
  await expect(
    page.getByText(
      'Diese Adresse darf PostFuchs nicht erreichen. Adressen im Heimnetz gehen nur mit dem Schalter ‚Kalender im Heimnetz erlauben‘, Adressen dieses Servers nie.',
    ),
  ).toBeVisible()

  await address.fill('http://192.0.2.10/')
  await testConnection.click()
  await expect(
    page.getByText(
      'Die Adresse muss mit https:// beginnen und darf weder Benutzername noch Passwort enthalten.',
    ),
  ).toBeVisible()
})

test('Ein zweiter Klick auf „Jetzt übertragen“ löst keine weitere Anfrage aus', async ({
  page,
}) => {
  const status: CalendarStatus = {
    configured: true,
    enabled: true,
    serverUrl: 'https://192.0.2.10/dav/',
    username: 'kalender-test',
    hasPassword: true,
    calendarUrl: 'https://192.0.2.10/dav/familie/',
    calendarName: 'Familie',
    allowHomeNetwork: false,
    includePrivate: false,
    kinds: ['termin', 'frist', 'einreichen', 'wiedervorlage'],
    reminderTerminDays: 1,
    reminderFristDays: 3,
    state: 'ok',
    error: null,
    errorAt: null,
    lastSuccessAt: null,
    entryCount: 0,
    pendingCount: 0,
    failedCount: 0,
  }
  await page.route('**/api/calendar', (route) =>
    route.fulfill({ json: status }),
  )
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  let writes = 0
  await page.route('**/api/calendar/sync', async (route) => {
    writes++
    await held
    await route.fulfill({ status: 202, json: status })
  })
  await openCalendar(page)
  const sync = page.getByRole('button', { name: 'Jetzt übertragen' })
  try {
    await sync.click()
    await expect.poll(() => writes).toBe(1)
    await expect(sync).toHaveAttribute('aria-busy', 'true')
    await sync.click({ force: true })
    expect(writes).toBe(1)
  } finally {
    release()
  }
  await expect(sync).toBeEnabled()
  await expect(sync).not.toHaveAttribute('aria-busy', 'true')
  expect(writes).toBe(1)
})
