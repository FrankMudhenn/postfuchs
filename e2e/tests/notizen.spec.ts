import type { Page } from '@playwright/test'
import {
  followUpNames,
  notizAccounts,
  notizNames,
  notizenTime,
} from '../seed/notizen.mjs'
import { expect } from '../support/fixtures'
import { testServers } from '../support/servers.mjs'
import { expectNoHorizontalOverflow } from '../support/session'
import { signedInTest } from '../support/signed-in-test'

const { baseURL } = testServers().notizen
const test = signedInTest(
  notizAccounts,
  'Kein Notiz-Testkonto für diese Ansicht.',
  baseURL,
).extend<{ names: ReturnType<typeof notizNames> }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright needs the pattern.
  names: async ({}, use, testInfo) => use(notizNames(testInfo.project.name)),
})

// The tests of one view run one after another in the same worker.
test.describe.configure({ mode: 'default' })
test.use({ baseURL })
test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date(notizenTime))
})

/** Opens the one letter the search finds. */
async function openLetter(page: Page, query: string) {
  await page.goto(`/ablage?q=${encodeURIComponent(query)}`)
  const letters = page.getByRole('region', { name: 'Briefe' })
  await expect(letters.getByText('1 Brief', { exact: true })).toBeVisible()
  await letters.getByRole('listitem').first().getByRole('link').first().click()
  await expect(page).toHaveURL(/\/ablage\/\d+$/u)
}

function history(page: Page) {
  return page.getByRole('region', { name: 'Verlauf' })
}

test('Die Anmeldung behält ihre Laufzeit bei fester Notizuhr', async ({
  page,
}) => {
  const cookies = await page.context().cookies()
  const expires = cookies.find(
    ({ name }) => name === 'postfuchs_session',
  )?.expires
  const remainingDays = ((expires ?? 0) * 1_000 - Date.now()) / 86_400_000
  expect(Math.round(remainingDays)).toBe(30)
})

test('Eine Notiz zum Brief steht im ganzen Vorgang und bei der Zahlung und führt in der Suche zu ihrem Brief', async ({
  page,
  names,
  browserName,
}, testInfo) => {
  const searchWord = `Notizlauf${testInfo.retry + 1}`
  const text = `Hotline sagt, alles ist geklärt (${browserName} ${names.sender}, ${searchWord})`
  const search = `/ablage?q=${encodeURIComponent(`Hotline ${browserName} ${names.sender} ${searchWord}`)}`
  await page.goto(search)
  const letters = page.getByRole('region', { name: 'Briefe' })
  await expect(letters.getByText('0 Briefe', { exact: true })).toBeVisible()

  await openLetter(page, names.invoice)
  await history(page)
    .getByRole('button', { name: 'Eintrag hinzufügen' })
    .click()
  const form = history(page).getByRole('form', { name: 'Neuer Eintrag' })
  await form.getByLabel('Art').selectOption({ label: 'Telefonat' })
  await form.getByLabel('Gesprächspartner').fill('Frau Beispiel')
  await form.getByLabel('Telefonnummer').fill('0123 456789')
  await form.getByLabel('Notiz').fill(text)
  await form.getByLabel('Wiedervorlage').selectOption({ label: 'In 3 Tagen' })
  await form.getByRole('button', { name: 'Speichern' }).click()

  const entry = history(page).getByRole('listitem').filter({ hasText: text })
  await expect(entry).toBeVisible()
  await expect(entry.getByText('Mit Frau Beispiel')).toBeVisible()
  await expect(
    entry.getByRole('link', { name: '0123 456789' }),
  ).toHaveAttribute('href', 'tel:0123456789')
  await expect(
    entry.getByText('Wiedervorlage am 05.02.2030', { exact: true }),
  ).toBeVisible()
  await expectNoHorizontalOverflow(page)

  await expect(entry.getByText('zu diesem Brief')).toBeVisible()

  // The reminder of the same case shows the note with its letter.
  await openLetter(page, names.reminder)
  const shown = history(page).getByRole('listitem').filter({ hasText: text })
  await expect(shown).toBeVisible()
  await expect(
    shown.getByRole('link', { name: /^Rechnung vom \d\d\.\d\d\.\d{4}$/u }),
  ).toBeVisible()

  // So does the payment.
  await page.goto('/zu-erledigen')
  await page.getByLabel('Absender').selectOption({ label: names.sender })
  await page.getByRole('link', { name: names.recipient }).click()
  await expect(page).toHaveURL(/\/zu-erledigen\/\d+$/u)
  await expect(history(page).getByText(text)).toBeVisible()
  await expectNoHorizontalOverflow(page)

  // The search finds the note's own letter, not the other letter of the
  // case (the sender's name in the text keeps the views apart).
  await page.goto(search)
  await expect(letters.getByText('1 Brief', { exact: true })).toBeVisible()
  await expect(letters.getByRole('listitem')).toContainText(names.invoice)
})

test('Leere und vor dem Server abgebrochene Notizen ändern nichts; Marker bleiben nach dem Neuladen Text', async ({
  page,
  names,
  network,
}, testInfo) => {
  const marker = `Robustheitsmarker${testInfo.project.name}${testInfo.retry + 1}`
  const text = [
    `${marker}: „Anführungszeichen“ und 'einfache Zeichen'`,
    "Beispiel aus dem SQL-Kurs: SELECT 'März' AS monat;",
    '<em data-marker="robust">nur Text</em>',
    'Unicode: Grüße 🦊, Καλημέρα, 漢字, e\u0301',
    `Längerer harmloser Text: ${'x'.repeat(512)}`,
  ].join('\n')

  const other = followUpNames(testInfo.project.name, testInfo.retry)
  async function expectOtherLetterUnchanged() {
    await openLetter(page, other.damage)
    await expect(
      page
        .getByRole('heading', { level: 1 })
        .getByRole('link', { name: other.sender, exact: true }),
    ).toBeVisible()
    await expect(
      page
        .locator('dl')
        .filter({ has: page.getByText('Briefdatum:', { exact: true }) }),
    ).toContainText('02.03.2026')
    await expect(
      page
        .getByRole('region', { name: 'Vorgang', exact: true })
        .getByRole('link', { name: other.caseTitle, exact: true }),
    ).toBeVisible()
    await expect(
      history(page).getByText(other.dueToday, { exact: true }),
    ).toBeVisible()
    await expect(
      history(page).getByText(other.overdue, { exact: true }),
    ).toBeVisible()
    await expect(history(page).getByText(text, { exact: true })).toHaveCount(0)
  }

  await expectOtherLetterUnchanged()
  await openLetter(page, names.invoice)
  await history(page)
    .getByRole('button', { name: 'Eintrag hinzufügen' })
    .click()
  const form = history(page).getByRole('form', { name: 'Neuer Eintrag' })
  const note = form.getByLabel('Notiz')
  const save = form.getByRole('button', { name: 'Speichern' })
  let requests = 0
  page.on('request', (request) => {
    if (
      request.method() === 'POST' &&
      new URL(request.url()).pathname === '/api/notes'
    )
      requests += 1
  })

  await note.fill('   ')
  await save.click()
  await expect(form).toBeVisible()
  expect(requests).toBe(0)

  let writes = 0
  await page.route('**/api/notes', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    writes += 1
    if (writes === 1) return route.abort('failed')
    return route.fallback()
  })
  await note.fill(text)
  await network.aborted(page, [['POST', '/api/notes']], async () => {
    await save.click()
    await expect(form.getByRole('alert')).toBeVisible()
  })
  await expect(note).toHaveValue(text)
  expect(requests).toBe(1)

  const created = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/notes',
  )
  await save.click()
  expect((await created).status()).toBe(201)
  expect(requests).toBe(2)

  const entry = history(page).getByRole('listitem').filter({ hasText: marker })
  const savedNote = entry.getByText(text, { exact: true })
  await expect(entry).toHaveCount(1)
  await expect(savedNote).toBeVisible()
  await expect(page.locator('em[data-marker="robust"]')).toHaveCount(0)
  await expectNoHorizontalOverflow(page)

  await page.reload()
  await expect(entry).toHaveCount(1)
  await expect(savedNote).toBeVisible()
  // getByText normalizes whitespace, including line breaks.
  expect(await savedNote.textContent()).toBe(text)

  await page.goto(`/ablage?q=${encodeURIComponent(marker)}`)
  const letters = page.getByRole('region', { name: 'Briefe' })
  await expect(letters.getByText('1 Brief', { exact: true })).toBeVisible()
  await expect(letters.getByRole('listitem')).toContainText(names.invoice)

  await expectOtherLetterUnchanged()
})

test.describe('Notizen bei anderer Gerätezeitzone', () => {
  test.use({ timezoneId: 'America/New_York' })

  test('Der Verlauf zeigt die Uhrzeit des Servers', async ({
    page,
    names,
  }, testInfo) => {
    const text = `Notizuhrlauf${testInfo.retry + 1} ${names.sender}`
    await openLetter(page, names.invoice)
    await history(page)
      .getByRole('button', { name: 'Eintrag hinzufügen' })
      .click()
    const form = history(page).getByRole('form', { name: 'Neuer Eintrag' })
    await form.getByLabel('Notiz').fill(text)
    await form.getByRole('button', { name: 'Speichern' }).click()

    const entry = history(page).getByRole('listitem').filter({ hasText: text })
    await expect(
      entry.getByText('02.02.2030, 13:00', { exact: true }),
    ).toBeVisible()
    await expect(
      entry.getByText('02.02.2030, 07:00', { exact: true }),
    ).toHaveCount(0)
  })
})

test('Fällige Wiedervorlagen stehen in „Zu erledigen“; Erledigt und Verschieben stehen im Verlauf', async ({
  page,
}, testInfo) => {
  const names = followUpNames(testInfo.project.name, testInfo.retry)
  await page.goto('/zu-erledigen')
  const summary = page.getByRole('region', { name: 'Übersicht' })
  await expect(summary.getByText(/^Aufgaben: [1-9]\d*$/u)).toBeVisible()
  await page.getByLabel('Absender').selectOption({ label: names.sender })
  const rows = page
    .getByRole('region', { name: 'Zahlungen' })
    .getByRole('listitem')
  // The overdue one first, highlighted; then the one due today.
  await expect(rows).toHaveCount(2)
  await expect(rows.first()).toContainText(names.overdue)
  await expect(
    rows.first().getByText('Überfällig seit 01.02.2030'),
  ).toBeVisible()
  await expect(rows.nth(1)).toContainText(names.dueToday)
  await expect(rows.nth(1).getByText('Heute fällig')).toBeVisible()
  // Follow-ups have no checkbox: "all visible" means payments only.
  await expect(rows.getByRole('checkbox')).toHaveCount(0)
  await expectNoHorizontalOverflow(page)

  await rows
    .filter({ hasText: names.dueToday })
    .getByRole('button', { name: /erledigt$/u })
    .click()
  await expect(rows).toHaveCount(1)

  const overdue = rows.filter({ hasText: names.overdue })
  await overdue.getByRole('button', { name: /verschieben$/u }).click()
  await overdue
    .getByLabel('Neuer Tag')
    .selectOption({ label: 'In einer Woche' })
  await overdue.getByRole('button', { name: 'Übernehmen' }).click()
  await expect(rows).toHaveCount(0)

  // The letter of the case shows both steps in its history.
  await openLetter(page, names.damage)
  await expect(
    history(page).getByText('Wiedervorlage vom 02.02.2030 erledigt.'),
  ).toBeVisible()
  await expect(
    history(page).getByText(
      'Wiedervorlage vom 01.02.2030 auf den 09.02.2030 verschoben.',
    ),
  ).toBeVisible()
  await expectNoHorizontalOverflow(page)
})
