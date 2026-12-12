import type { Page } from '@playwright/test'
import { zahlungAccounts } from '../seed/zahlungen.mjs'
import { aufschubSenders } from '../seed/zurueckstellen.mjs'
import { dateInDays } from '../support/dates'
import { expect } from '../support/fixtures'
import { expectNoHorizontalOverflow } from '../support/session'
import { signedInTest } from '../support/signed-in-test'

const test = signedInTest(
  zahlungAccounts,
  'Kein Zahlungs-Testkonto für diese Ansicht.',
).extend<{ senders: ReturnType<typeof aufschubSenders> }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright needs the pattern.
  senders: async ({}, use, testInfo) =>
    use(aufschubSenders(testInfo.project.name, testInfo.retry)),
})

test.describe.configure({ mode: 'default' })

async function filterBySender(page: Page, name: string) {
  const [senderId] = await page
    .getByLabel('Absender', { exact: true })
    .selectOption({ label: name })
  await expect
    .poll(() => new URL(page.url()).searchParams.get('absender'))
    .toBe(senderId)
}

/**
 * The seed put it off until today + 20 days when the server started; if
 * midnight passed since, that is today + 19 days now.
 */
function seededReturnDay() {
  return new RegExp(
    `Kommt zurück am (${dateInDays(20)}|${dateInDays(19)})`.replaceAll(
      '.',
      '\\.',
    ),
    'u',
  )
}

test('Fünf Zahlungen werden gemeinsam zurückgestellt und mit „Rückgängig“ wiederhergestellt', async ({
  page,
  senders,
}) => {
  await page.goto('/zu-erledigen')
  await filterBySender(page, senders.sammel)
  const payments = page.getByRole('region', { name: 'Zahlungen', exact: true })
  const openRows = payments.getByRole('listitem')
  const deferred = page.getByRole('region', {
    name: 'Zurückgestellt',
    exact: true,
  })
  await expect(openRows).toHaveCount(5)
  await page.getByLabel('Alle sichtbaren auswählen').check()
  await page
    .getByRole('group', { name: 'Auswahl' })
    .getByRole('button', { name: 'Zurückstellen …', exact: true })
    .click()

  const dialog = page.getByRole('dialog')
  await expect(
    dialog.getByRole('heading', { name: '5 Zahlungen zurückstellen' }),
  ).toBeVisible()
  await expect(dialog).toContainText('150,50 €')
  await expect(
    dialog.getByRole('radio', { name: /^Eine Woche/u }),
  ).toBeChecked()
  await expectNoHorizontalOverflow(page)
  await dialog
    .getByRole('button', { name: 'Zurückstellen', exact: true })
    .click()

  await expect(
    payments.getByText(
      'Nichts zu bezahlen, außer dem Zurückgestellten unten.',
      {
        exact: true,
      },
    ),
  ).toBeVisible()
  await expect(deferred.getByRole('listitem')).toHaveCount(5)
  await expect(deferred).toContainText('5 Zahlungen, zusammen 150,50 €')
  await expect(
    page.getByText(/^5 Zahlungen bis \d{2}\.\d{2}\.\d{4} zurückgestellt\./u),
  ).toBeVisible()
  await expectNoHorizontalOverflow(page)

  await page.getByRole('button', { name: 'Rückgängig', exact: true }).click()
  await expect(openRows).toHaveCount(5)
  await expect(deferred).toHaveCount(0)
  await expect(
    page.getByText('5 Zahlungen sind wieder in der Liste.', { exact: true }),
  ).toBeVisible()

  await page.reload()
  await expect(openRows).toHaveCount(5)
  await expect(deferred).toHaveCount(0)
})

test('Eine zurückgestellte Zahlung steht im eigenen Abschnitt und lässt sich aufheben', async ({
  page,
  senders,
}) => {
  await page.goto('/zu-erledigen')
  await filterBySender(page, senders.einzeln)
  const openRows = page
    .getByRole('region', { name: 'Zahlungen', exact: true })
    .getByRole('listitem')
  const deferred = page.getByRole('region', {
    name: 'Zurückgestellt',
    exact: true,
  })
  const deferredRows = deferred.getByRole('listitem')
  await expect(deferredRows).toHaveCount(1)
  await expect(openRows).toHaveCount(0)
  await expect(deferredRows).toContainText('77,70 €')
  await expect(deferredRows).toContainText(seededReturnDay())
  await expect(
    page
      .getByRole('region', { name: 'Übersicht' })
      .getByText('Zurückgestellt', { exact: true }),
  ).toBeVisible()

  await deferred.getByRole('button', { name: 'Zurückstellen aufheben' }).click()
  await expect(
    page.getByText('Die Zahlung ist wieder in der Liste.', { exact: true }),
  ).toBeVisible()
  await expect(openRows).toHaveCount(1)
  await expect(openRows).toContainText('77,70 €')
  await expect(deferred).toHaveCount(0)
})

test('Liegt die Frist vorher, warnt PostFuchs, und „Frist ist geklärt“ braucht einen Grund', async ({
  page,
  senders,
}) => {
  await page.goto('/zu-erledigen')
  await filterBySender(page, senders.frist)
  await page
    .getByRole('region', { name: 'Zahlungen', exact: true })
    .getByRole('link', { name: senders.frist, exact: true })
    .click()
  await page
    .getByRole('button', { name: 'Zurückstellen …', exact: true })
    .click()

  const dialog = page.getByRole('dialog')
  await dialog.getByRole('radio', { name: /^Einen Monat/u }).check()
  await expect(
    dialog.getByText('Die Frist endet vorher', { exact: true }),
  ).toBeVisible()
  await dialog
    .getByRole('checkbox', {
      name: 'Frist ist geklärt (zum Beispiel eine vereinbarte Stundung)',
    })
    .check()
  const submit = dialog.getByRole('button', {
    name: 'Zurückstellen',
    exact: true,
  })
  await submit.click()
  await expect(
    dialog.getByText('Wenn die Frist geklärt ist, gib bitte einen Grund an.'),
  ).toBeVisible()
  await expect(dialog).toBeVisible()
  await dialog
    .getByLabel('Grund (Pflicht)')
    .fill('Stundung bis Monatsende vereinbart')
  await submit.click()

  await expect(dialog).toHaveCount(0)
  await expect(page.getByText(/^Zurückgestellt bis /u)).toBeVisible()
  await expect(
    page.getByText('Frist ist geklärt', { exact: true }),
  ).toBeVisible()
  await expect(
    page
      .getByRole('region', { name: 'Verlauf' })
      .getByRole('listitem')
      .filter({ hasText: 'Grund: Stundung bis Monatsende vereinbart' }),
  ).toBeVisible()
  await expect(
    page.getByRole('heading', { name: 'GiroCode', exact: true }),
  ).toBeVisible()

  await page.getByRole('link', { name: 'Zurück zu „Zu erledigen“' }).click()
  await filterBySender(page, senders.frist)
  const deferredRows = page
    .getByRole('region', { name: 'Zurückgestellt', exact: true })
    .getByRole('listitem')
  await expect(deferredRows).toHaveCount(1)
  await expect(deferredRows).toContainText('120,00 €')
})

test('Ein neuer Brief im Vorgang beendet das Zurückstellen', async ({
  page,
  senders,
}) => {
  await page.goto('/zu-erledigen')
  await filterBySender(page, senders.neubrief)
  const openRows = page
    .getByRole('region', { name: 'Zahlungen', exact: true })
    .getByRole('listitem')
  await expect(openRows).toHaveCount(1)
  await expect(openRows).toContainText('33,30 €')
  await expect(openRows).toContainText('kam ein neuer Brief im Vorgang')
  await expect(
    openRows.getByRole('link', { name: 'Brief ansehen', exact: true }),
  ).toBeVisible()
  await expect(
    page.getByRole('region', { name: 'Zurückgestellt', exact: true }),
  ).toHaveCount(0)
})
