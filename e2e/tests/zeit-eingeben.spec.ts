import type { Page } from '@playwright/test'
import { taskSenders } from '../seed/aufgaben.mjs'
import { testPassword } from '../seed/konten.mjs'
import { notizAccounts, notizNames } from '../seed/notizen.mjs'
import { viewSenders } from '../seed/zahlungen.mjs'
import { expect, test } from '../support/fixtures'
import {
  filterFilingBySender,
  filterFilingBySenderInEnglish,
} from '../support/filing'
import { signIn } from '../support/session'

const timeRangeError =
  'Diese Uhrzeit gibt es nicht. Möglich ist 00:00 bis 23:59.'

async function signInAt(page: Page, view: string, utc: string) {
  await page.clock.setFixedTime(new Date(utc))
  const account = notizAccounts[view]
  if (!account) throw new Error('Kein Notiz-Testkonto für diese Ansicht.')
  await signIn(page, account)
}

async function filterSender(page: Page, sender: string) {
  await page
    .getByLabel('Absender', { exact: true })
    .selectOption({ label: sender })
  await expect(page).toHaveURL(/[?&]absender=\d+/u)
}

for (const [utc, date, time] of [
  ['2026-11-23T22:59:30Z', '23.11.2026', '23:59'],
  ['2026-11-23T23:00:30Z', '24.11.2026', '00:00'],
] as const) {
  test(`„Jetzt“ im neuen Eintrag ergibt am ${date} die Uhrzeit ${time}`, async ({
    page,
  }, { project }) => {
    await signInAt(page, project.name, utc)
    const { invoice, sender } = notizNames(project.name)
    await page.goto(`/ablage?q=${encodeURIComponent(invoice)}`)
    const letters = page.getByRole('region', { name: 'Briefe' })
    await expect(letters.getByText('1 Brief', { exact: true })).toBeVisible()
    await letters.getByRole('link', { name: sender, exact: true }).click()

    const history = page.getByRole('region', { name: 'Verlauf' })
    await history.getByRole('button', { name: 'Eintrag hinzufügen' }).click()
    const form = history.getByRole('form', { name: 'Neuer Eintrag' })
    const dateField = form.getByLabel('Zeitpunkt: Datum')
    const timeField = form.getByLabel('Zeitpunkt: Uhrzeit')
    await expect(dateField).toHaveValue('')
    await expect(timeField).toHaveValue('')
    await form.getByRole('button', { name: 'Jetzt', exact: true }).click()

    await expect(dateField).toHaveValue(date)
    await expect(timeField).toHaveValue(time)
    await form.getByRole('button', { name: 'Abbrechen' }).click()
    await expect(form).toBeHidden()
  })
}

async function openNewTask(page: Page, view: string, retry: number) {
  await signInAt(page, view, '2026-11-23T10:00:00Z')
  const { manual } = taskSenders(view, retry)
  await page.goto('/ablage')
  await filterFilingBySender(page, manual)
  const letter = page
    .getByRole('region', { name: 'Briefe' })
    .getByRole('listitem')
    .filter({
      has: page.getByText('Infobrief für eigene Aufgaben', { exact: true }),
    })
  await letter.getByRole('link', { name: manual, exact: true }).click()

  const tasks = page.getByRole('region', { name: 'Aufgaben' })
  await tasks.getByRole('button', { name: 'Aufgabe anlegen' }).click()
  return page.getByRole('dialog', { name: 'Aufgabe anlegen' })
}

test('Ein Termin übernimmt eine getippte Uhrzeit und lässt sich mit ungültiger Uhrzeit nicht speichern', async ({
  page,
}, { project, retry }) => {
  const dialog = await openNewTask(page, project.name, retry)
  await dialog.getByLabel('Art').selectOption({ label: 'Termin' })
  await dialog.getByLabel('Titel').fill('Mustertermin zur Zeitprüfung')

  const time = dialog.getByLabel('Uhrzeit', { exact: true })
  await expect(time).toHaveAttribute('inputmode', 'decimal')
  await time.pressSequentially('1745')
  await time.press('Tab')
  await expect(time).toHaveValue('17:45')

  await time.fill('')
  await time.pressSequentially('2561')
  await time.press('Tab')
  await expect(
    dialog.getByRole('alert').filter({ hasText: timeRangeError }),
  ).toBeVisible()
  await expect(time).toHaveValue('2561')

  // Keep the seeded letter intact even if validation starts allowing the form through.
  let saves = 0
  await page.route('**/api/tasks', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    saves += 1
    await route.fulfill({ status: 201, json: { id: 1 } })
  })
  const save = dialog.getByRole('button', { name: 'Aufgabe anlegen' })
  await expect(save).toBeEnabled()
  expect(
    await time.evaluate((input: HTMLInputElement) => input.validity.valid),
  ).toBe(false)
  await save.click()
  await expect(dialog).toBeVisible()
  await expect(time).toHaveValue('2561')
  expect(saves).toBe(0)

  await dialog.getByRole('button', { name: 'Abbrechen' }).click()
  await expect(dialog).toBeHidden()
})

test('Ein getipptes Datum ohne Jahr übernimmt das aktuelle Jahr', async ({
  page,
}, { project, retry }) => {
  const dialog = await openNewTask(page, project.name, retry)
  const date = dialog.getByLabel('Datum', { exact: true })
  await date.pressSequentially('2311')
  await date.press('Tab')
  await expect(date).toHaveValue('23.11.2026')

  await dialog.getByRole('button', { name: 'Abbrechen' }).click()
  await expect(dialog).toBeHidden()
})

test('„Bezahlt am“ übernimmt heute und meldet ein Datum in der Zukunft', async ({
  page,
}, { project }) => {
  await signInAt(page, project.name, '2026-11-23T10:00:00Z')
  const { dates } = viewSenders(project.name)
  await page.goto('/zu-erledigen')
  await filterSender(page, dates)
  const payment = page
    .getByRole('region', { name: 'Zahlungen' })
    .getByRole('listitem')
    .filter({
      has: page.getByRole('link', { name: `${dates} A`, exact: true }),
    })
  const checkbox = payment.getByRole('checkbox')
  await checkbox.check()
  await page
    .getByRole('group', { name: 'Auswahl' })
    .getByRole('button', { name: 'Bezahlt …', exact: true })
    .click()

  const dialog = page.getByRole('dialog', {
    name: '1 Zahlung als bezahlt markieren?',
  })
  const date = dialog.getByLabel('Bezahlt am (freiwillig)', { exact: true })
  await expect(date).toHaveValue('')
  await dialog.getByRole('button', { name: 'Heute', exact: true }).click()
  await expect(date).toHaveValue('23.11.2026')

  await date.fill('')
  await date.pressSequentially('24.11.2026')
  await expect(
    dialog.getByText('Das Datum darf nicht in der Zukunft liegen.', {
      exact: true,
    }),
  ).toBeVisible()

  await dialog.getByRole('button', { name: 'Schließen', exact: true }).click()
  await expect(dialog).toBeHidden()
  await checkbox.uncheck()
})

test.describe('Englisches Gerät mit US-Region', () => {
  test.use({ locale: 'en-US' })

  test('Ein Termin zeigt Datum und Uhrzeit im US-Format und sendet die normierten Werte', async ({
    page,
  }, { project, retry }) => {
    await page.goto('/anmelden')
    const account = notizAccounts[project.name]
    if (!account) throw new Error('Kein Notiz-Testkonto für diese Ansicht.')
    await page.getByLabel('Username').fill(account)
    await page.getByLabel('Password', { exact: true }).fill(testPassword)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(
      page.getByRole('navigation', { name: 'Main navigation' }),
    ).toBeVisible()

    const { manual } = taskSenders(project.name, retry)
    await page.goto('/ablage')
    await filterFilingBySenderInEnglish(page, manual)
    const letter = page
      .getByRole('region', { name: 'Letters', exact: true })
      .getByRole('listitem')
      .filter({ hasText: 'Infobrief für eigene Aufgaben' })
    await letter.getByRole('link', { name: manual, exact: true }).click()
    await page
      .getByRole('region', { name: 'Tasks' })
      .getByRole('button', { name: 'Create task' })
      .click()

    const dialog = page.getByRole('dialog', { name: 'Create task' })
    await dialog.getByLabel('Type').selectOption({ label: 'Appointment' })
    await dialog.getByLabel('Title').fill('Sample appointment')
    const date = dialog.getByLabel('Date', { exact: true })
    await expect(date).toHaveAttribute('placeholder', 'MM/DD/YYYY')
    await date.pressSequentially('2311')
    await date.press('Tab')
    await expect(
      dialog.getByText('Enter the date as MM/DD/YYYY, for example 11/23/2026.'),
    ).toBeVisible()

    await date.fill('11/24/2026')
    await date.press('Tab')
    await expect(date).toHaveValue('11/24/2026')
    const time = dialog.getByLabel('Time', { exact: true })
    await time.pressSequentially('9:30 pm')
    await time.press('Tab')
    await expect(time).toHaveValue(/^09:30\sPM$/u)

    await page.route('**/api/tasks', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback()
      await route.fulfill({ status: 201, json: { id: 1 } })
    })
    const saved = page.waitForRequest(
      (request) =>
        request.method() === 'POST' &&
        new URL(request.url()).pathname === '/api/tasks',
    )
    await dialog.getByRole('button', { name: 'Create task' }).click()
    expect((await saved).postDataJSON()).toMatchObject({
      dueOn: '2026-11-24',
      dueTime: '21:30',
    })
  })
})
