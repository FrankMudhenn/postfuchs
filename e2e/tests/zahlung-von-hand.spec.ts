import type { Page } from '@playwright/test'
import {
  manualPaymentAttempts,
  manualPaymentSender,
} from '../seed/zahlung-von-hand.mjs'
import { zahlungAccounts } from '../seed/zahlungen.mjs'
import { expect, test as base } from '../support/fixtures'
import { filterFilingBySender } from '../support/filing'
import { expectNoHorizontalOverflow, signIn } from '../support/session'

const test = base.extend<{ senderFor: (scenario: string) => string }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright needs the pattern.
  senderFor: async ({}, use, { project, retry }) => {
    if (retry >= manualPaymentAttempts)
      throw new Error(
        'Für diese Wiederholung sind keine eigenen Briefe angelegt.',
      )
    await use((scenario) => manualPaymentSender(scenario, project.name, retry))
  },
})

test.beforeEach(async ({ page }, { project }) => {
  const account = zahlungAccounts[project.name]
  if (!account) throw new Error('Kein Zahlungs-Testkonto für diese Ansicht.')
  await signIn(page, account)
})

const payments = (page: Page) =>
  page.getByRole('region', { name: 'Zahlungen', exact: true })

async function openLetter(page: Page, sender: string) {
  await page.goto('/ablage')
  await filterFilingBySender(page, sender)
  await page
    .getByRole('region', { name: 'Briefe' })
    .getByRole('link', { name: sender, exact: true })
    .click()
}

async function openToDo(page: Page, sender: string) {
  await page.goto('/zu-erledigen')
  await page
    .getByLabel('Absender', { exact: true })
    .selectOption({ label: sender })
  await expect(page).toHaveURL(/\?absender=\d+/u)
  return page.url()
}

test('Legt eine Zahlung am Brief an, prüft den GiroCode und hakt sie ab', async ({
  page,
  senderFor,
}) => {
  const sender = senderFor('Anlegen')
  await openLetter(page, sender)
  await payments(page)
    .getByRole('button', { name: 'Zahlung hinzufügen' })
    .click()
  const dialog = page.getByRole('dialog', { name: 'Zahlung hinzufügen' })
  await dialog.getByLabel('Betrag', { exact: true }).fill('123,45')
  await dialog.getByLabel('Empfänger').fill('Stadtwerke Beispielstadt')
  await dialog.getByLabel('IBAN').fill('DE89 3704 0044 0532 0130 00')
  await dialog.getByLabel('Verwendungszweck').fill('Kd 4711')
  await dialog.getByLabel('Fälligkeit').pressSequentially('17.08.2099')
  await expectNoHorizontalOverflow(page)
  await dialog.getByRole('button', { name: 'Speichern' }).click()
  await expect(
    payments(page).getByRole('link', { name: 'Korrigieren' }),
  ).toBeVisible()

  const filtered = await openToDo(page, sender)
  const item = payments(page)
    .getByRole('listitem')
    .filter({ hasText: 'Stadtwerke Beispielstadt' })
  await expect(item.getByText('123,45 €', { exact: true })).toBeVisible()
  await item.getByRole('link', { name: 'Stadtwerke Beispielstadt' }).click()
  await expect(
    page.getByText('Von dir angelegt', { exact: true }),
  ).toBeVisible()

  const warning = page.getByRole('alert', { name: 'Neue Bankverbindung' })
  const code = page.getByRole('img', { name: 'GiroCode für die Banking-App' })
  await expect(warning).toContainText(
    'Von dir eingetragene Bankverbindung – bitte prüfen',
  )
  await expect(code).toHaveCount(0)
  await warning
    .getByRole('button', { name: 'Bankverbindung bestätigen …' })
    .click()
  await warning
    .getByRole('button', { name: 'Ja, geprüft – Bankverbindung stimmt' })
    .click()
  await expect(code).toBeVisible()
  await expect(code).toHaveAttribute(
    'data-payload',
    'BCD\n002\n1\nSCT\n\nStadtwerke Beispielstadt\nDE89370400440532013000\nEUR123.45\n\n\nKd 4711',
  )
  await expectNoHorizontalOverflow(page)

  await page.getByRole('button', { name: 'Als bezahlt markieren …' }).click()
  await page
    .getByRole('dialog')
    .getByRole('button', {
      name: '1 Zahlung als bezahlt markieren',
      exact: true,
    })
    .click()
  await expect(
    page.getByText('Als bezahlt markiert.', { exact: true }),
  ).toBeVisible()
  await page.goto(filtered)
  await expect(
    payments(page).getByText('Nichts zu bezahlen. Schön!'),
  ).toBeVisible()
})

test('Korrigiert eine erkannte Zahlung und aktualisiert die offene Summe', async ({
  page,
  senderFor,
}) => {
  const sender = senderFor('Korrigieren')
  await openLetter(page, sender)
  await payments(page).getByRole('link', { name: 'Korrigieren' }).click()
  const dialog = page.getByRole('dialog', { name: 'Zahlung korrigieren' })
  const amount = dialog.getByLabel('Betrag', { exact: true })
  await expect(amount).toHaveValue('40,00')
  await amount.fill('45,50')
  await expectNoHorizontalOverflow(page)
  await dialog.getByRole('button', { name: 'Speichern' }).click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    `${sender}: 45,50 €`,
  )
  await expect(
    page
      .getByRole('region', { name: 'Zahlungsdetails' })
      .getByText('von dir bestätigt'),
  ).toBeVisible()
  // The correction stands in the letter's history, old and new amount.
  await expect(page.getByRole('region', { name: 'Verlauf' })).toContainText(
    'Zahlung geändert: Betrag 40,00 € → 45,50 €.',
  )

  // The overview on top sums up all open payments, not only the filtered
  // sender's; the list entry shows the corrected amount.
  await openToDo(page, sender)
  await expect(payments(page).getByText('45,50 €')).toBeVisible()
  await expect(payments(page).getByText('40,00 €')).toHaveCount(0)
  await expectNoHorizontalOverflow(page)
})

test('Entfernt eine erkannte Zahlung und bietet das Anlegen am Brief wieder an', async ({
  page,
  senderFor,
}) => {
  const sender = senderFor('Entfernen')
  const filtered = await openToDo(page, sender)
  await payments(page).getByRole('link', { name: sender, exact: true }).click()
  await page.getByRole('button', { name: 'Entfernen', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Zahlung entfernen?' })
  await expect(dialog).toContainText(
    'PostFuchs erkennt für diesen Brief danach keine Zahlung mehr, auch nicht bei „Neu analysieren“.',
  )
  await expectNoHorizontalOverflow(page)
  await dialog.getByRole('button', { name: 'Entfernen', exact: true }).click()

  await expect(page).toHaveURL(/\/ablage\/\d+$/u)
  await expect(payments(page)).toContainText(
    'Du hast die Zahlung dieses Briefs entfernt. PostFuchs erkennt für diesen Brief keine Zahlung mehr; du kannst selbst eine anlegen.',
  )
  await expect(
    payments(page).getByRole('button', { name: 'Zahlung hinzufügen' }),
  ).toBeVisible()
  await expect(page.getByRole('region', { name: 'Verlauf' })).toContainText(
    /Zahlung entfernt: \d+,\d{2} € an „/u,
  )
  await page.goto(filtered)
  await expect(
    payments(page).getByText('Nichts zu bezahlen. Schön!'),
  ).toBeVisible()
  await expectNoHorizontalOverflow(page)
})

test('Lehnt eine ungültige IBAN ab und speichert keine Zahlung', async ({
  page,
  senderFor,
}) => {
  await openLetter(page, senderFor('Ungültige IBAN'))
  await payments(page)
    .getByRole('button', { name: 'Zahlung hinzufügen' })
    .click()
  const dialog = page.getByRole('dialog', { name: 'Zahlung hinzufügen' })
  await dialog.getByLabel('Betrag', { exact: true }).fill('123,45')
  await dialog.getByLabel('Empfänger').fill('Stadtwerke Beispielstadt')
  await dialog.getByLabel('IBAN').fill('DE89 3704 0044 0532 0130 01')
  await expect(dialog.getByRole('alert')).toHaveText(
    'Die IBAN stimmt nicht: Länge oder Prüfziffer passen nicht.',
  )
  await expect(dialog.getByRole('button', { name: 'Speichern' })).toBeDisabled()
  await expectNoHorizontalOverflow(page)
  await page.reload()
  await expect(
    payments(page).getByRole('button', { name: 'Zahlung hinzufügen' }),
  ).toBeVisible()
  await expect(
    payments(page).getByRole('link', { name: 'Korrigieren' }),
  ).toHaveCount(0)
})
