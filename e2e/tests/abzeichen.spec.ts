import type { Locator, Page } from '@playwright/test'
import { ablageAccounts } from '../seed/ablage.mjs'
import { filingRows, filterFilingBySender } from '../support/filing'
import { expect } from '../support/fixtures'
import { expectNoHorizontalOverflow } from '../support/session'
import { signedInTest } from '../support/signed-in-test'

const test = signedInTest(
  ablageAccounts,
  'Kein Ablage-Testkonto für diese Ansicht.',
)

const letters = [
  ['Gebühr für neue Faltbögen', 'Zahlung offen'],
  ['Gebühr für Klebstoff', 'Zahlung offen · zurückgestellt bis 15.01.2099'],
  ['Gebühr für Stäbe', 'Zahlung offen'],
  ['Faltplan abgleichen', 'Aufgabe offen'],
  [
    'Faltplan später abgleichen',
    'Aufgabe offen · zurückgestellt bis 01.02.2099',
  ],
  ['Frühere Gebühr für Faltbögen', 'Ersetzt · Zahlung offen'],
  ['Frühere Gebühr für Schnur', 'Ersetzt · erledigt'],
  ['Quittung für Schnur', 'Erledigt'],
  ['Faltplan bereits abgeglichen', 'Erledigt'],
  ['Nachricht zur Faltpost', null],
  ['Alte Gebühr aus dem Archiv', null],
] as const

async function expectBadges(page: Page, rows: Locator) {
  await expect(rows).toHaveCount(11)
  for (const [summary, text] of letters) {
    const row = rows.filter({ has: page.getByText(summary, { exact: true }) })
    await expect(row).toBeVisible()
    const badges = row.getByText(
      /^(Zahlung offen|Aufgabe offen|Ersetzt|Erledigt)/u,
    )
    if (text === null) {
      await expect(badges).toHaveCount(0)
    } else {
      await expect(badges).toHaveCount(1)
      await expect(badges).toHaveText(text)
      await expect(badges).toBeVisible()
    }
  }
  await expectNoHorizontalOverflow(page)
}

test('Jeder Brief in der Ablage zeigt höchstens ein Zustands-Abzeichen', async ({
  page,
}) => {
  await page.goto('/ablage')
  await filterFilingBySender(page, 'Papierdrachen-Kontor')
  await expectBadges(page, filingRows(page))
})

test('Die Briefe zum Vertrag zeigen dieselben Zustands-Abzeichen', async ({
  page,
}) => {
  await page.goto('/vertraege')
  await page.getByRole('link', { name: 'Faltpapier-Abo' }).click()
  await expect(
    page.getByRole('heading', { level: 1, name: 'Faltpapier-Abo' }),
  ).toBeVisible()
  await expectBadges(
    page,
    page
      .getByRole('region', { name: 'Briefe zum Vertrag' })
      .getByRole('listitem'),
  )
})

test('Zurück nach einem Abzeichen führt zum Vertrag', async ({ page }) => {
  await page.goto('/vertraege')
  await page.getByRole('link', { name: 'Faltpapier-Abo' }).click()
  await page
    .getByRole('region', { name: 'Briefe zum Vertrag' })
    .getByRole('listitem')
    .filter({
      has: page.getByText('Gebühr für neue Faltbögen', { exact: true }),
    })
    .getByRole('link', { name: /^Zahlung offen/u })
    .click()
  await expect(page).toHaveURL(/\/zu-erledigen\/\d+$/u)
  await page.getByRole('link', { name: 'Zurück zum Vertrag' }).click()
  await expect(
    page.getByRole('heading', { level: 1, name: 'Faltpapier-Abo' }),
  ).toBeVisible()
})

test('Zurück nach einem Abzeichen führt zum Absender', async ({ page }) => {
  await page.goto('/absender')
  await page
    .getByRole('main')
    .getByRole('link')
    .filter({ has: page.getByText('Papierdrachen-Kontor', { exact: true }) })
    .click()
  await page
    .getByRole('region', { name: 'Briefe', exact: true })
    .getByRole('listitem')
    .filter({ hasText: '· Faltplan abgleichen' })
    .getByRole('link', { name: 'Aufgabe offen', exact: true })
    .click()
  await expect(page).toHaveURL(/\/ablage\/\d+#/u)
  await page.getByRole('link', { name: 'Zurück zum Absender' }).click()
  await expect(
    page.getByRole('heading', { level: 1, name: 'Papierdrachen-Kontor' }),
  ).toBeVisible()
})

test('Vom Vertrag über den Brief zur Zahlung und zurück zum Vertrag', async ({
  page,
}, { project }) => {
  test.skip(
    project.name === 'mobile',
    'Die Zahlungen im Kopf des Briefs gibt es nur auf breiten Bildschirmen.',
  )
  await page.goto('/vertraege')
  await page.getByRole('link', { name: 'Faltpapier-Abo' }).click()
  await page
    .getByRole('region', { name: 'Briefe zum Vertrag' })
    .getByRole('listitem')
    .filter({
      has: page.getByText('Gebühr für neue Faltbögen', { exact: true }),
    })
    .getByRole('link', { name: /^10\.10\.2022 – /u })
    .click()
  await page
    .getByRole('list', { name: 'Zahlungen zu Brief und Vorgang' })
    .getByRole('link')
    .first()
    .click()
  await expect(page).toHaveURL(/\/zu-erledigen\/\d+$/u)
  await page.getByRole('link', { name: 'Zurück zum Brief' }).click()
  await expect(page).toHaveURL(/\/ablage\/\d+$/u)
  await page.getByRole('link', { name: 'Zurück zum Vertrag' }).click()
  await expect(
    page.getByRole('heading', { level: 1, name: 'Faltpapier-Abo' }),
  ).toBeVisible()
})
