import type { Locator, Page } from '@playwright/test'
import { zahlungAccounts } from '../seed/zahlungen.mjs'
import { taskDeferralSenders } from '../seed/zurueckstellen.mjs'
import { dateInDays } from '../support/dates'
import { expect, test as base } from '../support/fixtures'
import { filterBySender } from '../support/locators'
import { expectNoHorizontalOverflow, signIn } from '../support/session'

const test = base.extend<{ senders: ReturnType<typeof taskDeferralSenders> }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright needs the pattern.
  senders: async ({}, use, { project, retry }) =>
    use(taskDeferralSenders(project.name, retry)),
})

test.beforeEach(async ({ page }, { project }) => {
  const account = zahlungAccounts[project.name]
  if (!account) throw new Error('Kein Zahlungs-Testkonto für diese Ansicht.')
  await signIn(page, account)
})

const agenda = (page: Page) =>
  page.getByRole('region', { name: 'Zahlungen', exact: true })
const deferred = (page: Page) =>
  page.getByRole('region', { name: 'Zurückgestellt', exact: true })

function taskRow(section: Locator, title: string, sender: string) {
  return section
    .getByRole('listitem', { name: title, exact: true })
    .filter({ hasText: sender })
}

async function deferTask(page: Page, title: string, sender: string) {
  await taskRow(agenda(page), title, sender)
    .getByRole('button', { name: `Zurückstellen: ${title}`, exact: true })
    .click()
  return page.getByRole('dialog', { name: 'Aufgabe zurückstellen' })
}

test('Eine Woche zurückstellen und die Aufgabe mit „Rückgängig“ zurückholen', async ({
  page,
  senders,
}) => {
  await page.goto('/zu-erledigen')
  await filterBySender(page, senders.tasks)
  const title = 'Widerspruch einlegen'
  const openRow = taskRow(agenda(page), title, senders.tasks)
  const deferredRow = taskRow(deferred(page), title, senders.tasks)
  const dialog = await deferTask(page, title, senders.tasks)
  const week = dateInDays(7)
  await expect(
    dialog.getByRole('radio', { name: `Eine Woche (bis ${week})` }),
  ).toBeChecked()
  await expectNoHorizontalOverflow(page)
  expect(
    await dialog.evaluate(
      (element) => element.scrollWidth <= element.clientWidth,
    ),
  ).toBe(true)
  await dialog
    .getByRole('button', { name: 'Zurückstellen', exact: true })
    .click()

  await expect(
    // The line also holds the button "Rückgängig".
    page.getByText(
      new RegExp(
        `^Aufgabe bis ${week.replaceAll('.', '\\.')} zurückgestellt\\.`,
        'u',
      ),
    ),
  ).toBeVisible()
  await expect(openRow).toHaveCount(0)
  await expect(
    deferredRow.getByText(`Kommt zurück am ${week}`, { exact: true }),
  ).toBeVisible()
  await expectNoHorizontalOverflow(page)

  await page.getByRole('button', { name: 'Rückgängig', exact: true }).click()
  await expect(
    page.getByText('Das Zurückstellen ist rückgängig gemacht.', {
      exact: true,
    }),
  ).toBeVisible()
  await expect(openRow).toBeVisible()
  await expect(deferredRow).toHaveCount(0)
})

test('Die Frist holt die Aufgabe früher zurück und eine geklärte Frist braucht einen Grund', async ({
  page,
  senders,
}) => {
  await page.goto('/zu-erledigen')
  await filterBySender(page, senders.tasks)
  const title = 'Nachweis abgeben'
  const dialog = await deferTask(page, title, senders.tasks)
  const chosen = dateInDays(20)
  await dialog.getByRole('radio', { name: 'Eigenes Datum' }).check()
  await dialog.getByRole('textbox', { name: 'Datum', exact: true }).fill(chosen)
  await expect(
    dialog.getByText('Die Frist endet vorher', { exact: true }),
  ).toBeVisible()
  const cleared = dialog.getByRole('checkbox', {
    name: 'Frist ist geklärt (zum Beispiel eine vereinbarte Verlängerung)',
  })
  await cleared.check()
  const save = dialog.getByRole('button', {
    name: 'Zurückstellen',
    exact: true,
  })
  await save.click()
  await expect(
    dialog.getByText('Wenn die Frist geklärt ist, gib bitte einen Grund an.'),
  ).toBeVisible()
  await cleared.uncheck()
  await save.click()

  const row = taskRow(deferred(page), title, senders.tasks)
  // If midnight passed since seeding, the return day is one day closer.
  await expect(
    row
      .getByText(
        `Kommt zurück am ${dateInDays(2)} (3 Tage vor der Frist; gewählt war ${chosen})`,
        { exact: true },
      )
      .or(
        row.getByText(
          `Kommt zurück am ${dateInDays(1)} (3 Tage vor der Frist; gewählt war ${chosen})`,
          { exact: true },
        ),
      ),
  ).toBeVisible()
  await expect(
    page.getByText(
      '1 Aufgabe kommt wegen der Frist schon 3 Tage vor Fristende wieder.',
      { exact: false },
    ),
  ).toBeVisible()
})

test('Ein früherer Termin hat eine eigene Warnung und Rückkehrbegründung', async ({
  page,
  senders,
}) => {
  await page.goto('/zu-erledigen')
  await filterBySender(page, senders.tasks)
  const title = 'Zähler ablesen lassen'
  const row = taskRow(agenda(page), title, senders.tasks)
  await expect(row.getByText('09:30 Uhr')).toBeVisible()
  await expect(row.getByText('Zählerraum im Musterhof')).toBeVisible()
  const dialog = await deferTask(page, title, senders.tasks)
  await expect(
    dialog.getByText('Der Termin ist vorher', { exact: true }),
  ).toBeVisible()
  await expect(
    dialog.getByText(/3 Tage vor dem Termin wieder an/u),
  ).toBeVisible()
  await dialog
    .getByRole('button', { name: 'Zurückstellen', exact: true })
    .click()

  const deferredRow = taskRow(deferred(page), title, senders.tasks)
  await expect(
    deferredRow.getByText(
      /^Kommt zurück am \d{2}\.\d{2}\.\d{4} \(3 Tage vor dem Termin; gewählt war \d{2}\.\d{2}\.\d{4}\)$/u,
    ),
  ).toBeVisible()
  await deferredRow
    .getByRole('button', { name: 'Zurückstellen aufheben' })
    .click()
  await expect(row).toBeVisible()
})

test('Eine zurückgestellte Aufgabe lässt sich in die Hauptliste zurückholen', async ({
  page,
  senders,
}) => {
  await page.goto('/zu-erledigen')
  await filterBySender(page, senders.tasks)
  const title = 'Gutachten abwarten'
  const openRow = taskRow(agenda(page), title, senders.tasks)
  const row = taskRow(deferred(page), title, senders.tasks)
  await expect(
    row
      .getByText(`Kommt zurück am ${dateInDays(20)}`, { exact: true })
      .or(row.getByText(`Kommt zurück am ${dateInDays(19)}`, { exact: true })),
  ).toBeVisible()
  await expect(openRow).toHaveCount(0)
  await row
    .getByRole('button', { name: 'Zurückstellen aufheben', exact: true })
    .click()
  await expect(
    page.getByText('Die Aufgabe ist wieder in der Liste.', { exact: true }),
  ).toBeVisible()
  await expect(openRow).toBeVisible()
  await expect(row).toHaveCount(0)
})

test('Im Brief zurückstellen, den Grund im Verlauf sehen und zur Aufgabe springen', async ({
  page,
  senders,
}) => {
  await page.goto('/zu-erledigen')
  await filterBySender(page, senders.tasks)
  const title = 'Unterlagen sortieren'
  await taskRow(agenda(page), title, senders.tasks)
    .getByRole('link', { name: 'Hinweis zur Musterablage', exact: true })
    .click()
  const tasks = page.getByRole('region', { name: 'Aufgaben', exact: true })
  const row = tasks.getByRole('listitem', { name: title, exact: true })
  await row
    .getByRole('button', { name: `Zurückstellen: ${title}`, exact: true })
    .click()
  const dialog = page.getByRole('dialog', { name: 'Aufgabe zurückstellen' })
  await dialog
    .getByRole('textbox', { name: 'Grund (freiwillig)' })
    .fill('Sortieren nach der Musterprüfung')
  await dialog
    .getByRole('button', { name: 'Zurückstellen', exact: true })
    .click()

  await expect(row.getByText('Zurückgestellt', { exact: true })).toBeVisible()
  await expect(
    tasks.getByRole('button', { name: 'Rückgängig', exact: true }),
  ).toBeVisible()
  await expect(
    page
      .getByRole('region', { name: 'Verlauf' })
      .getByRole('listitem')
      .filter({ hasText: 'Grund: Sortieren nach der Musterprüfung' }),
  ).toBeVisible()
  await row
    .getByRole('link', { name: 'In „Zu erledigen“ zeigen', exact: true })
    .click()
  await expect(page).toHaveURL(/\/zu-erledigen#aufgabe-\d+$/u)
  const target = taskRow(deferred(page), title, senders.tasks)
  // The unfiltered list may first show the cached state (the task still in
  // the main list); with the seeds of all views reloading it can take longer
  // than the default wait before the row moves to this section.
  await expect(target).toBeFocused({ timeout: 15_000 })
  await expect(target).toBeInViewport({ ratio: 0.5 })
})

test('Ein neuer Brief bringt die Aufgabe zurück in die Hauptliste', async ({
  page,
  senders,
}) => {
  await page.goto('/zu-erledigen')
  await filterBySender(page, senders.newLetter)
  const row = taskRow(agenda(page), 'Unterlagen sortieren', senders.newLetter)
  await expect(
    row.getByText(
      /War bis .* zurückgestellt\. Am .* kam ein neuer Brief im Vorgang\./u,
    ),
  ).toBeVisible()
  await row.getByRole('link', { name: 'Brief ansehen', exact: true }).click()
  await expect(
    page.getByRole('textbox', { name: 'Kurzfassung', exact: true }),
  ).toHaveValue('Antwort zur Musterablage')
})
