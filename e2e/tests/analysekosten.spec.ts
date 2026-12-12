import { testAccounts } from '../seed/konten.mjs'
import { expect, test } from '../support/fixtures'
import { expectNoHorizontalOverflow, signIn } from '../support/session'

test.beforeEach(async ({ page }) => {
  await signIn(page, testAccounts.einstellungen)
})

test('Die Einstellungen zeigen die geschätzten Kosten je Anbieter', async ({
  page,
}) => {
  await page.goto('/einstellungen/ki')

  await expect(
    page.getByRole('heading', { name: 'Geschätzte Kosten der Analyse' }),
  ).toBeVisible()
  const table = page.getByRole('table')
  await expect(
    table.getByRole('columnheader', { name: 'Anthropic (Claude)' }),
  ).toBeVisible()
  await expect(
    table.getByRole('columnheader', { name: 'OpenAI (ChatGPT)' }),
  ).toBeVisible()
  const month = table.getByRole('row').filter({
    has: page.getByRole('cell', {
      name: 'mindestens 0,04 $, 1 Analyse ohne Preis',
      exact: true,
    }),
  })
  const cells = month.getByRole('cell')
  await expect(cells).toHaveText([
    'mindestens 0,04 $, 1 Analyse ohne Preis',
    '0,05 $',
  ])
  await expect(
    page.getByText('Stand 28.11.2026', { exact: false }),
  ).toBeVisible()
  await expectNoHorizontalOverflow(page)
})

test('Der Brief zeigt seine geschätzten Analysekosten', async ({ page }) => {
  await page.goto('/ablage?q=Kostenprobe+Sol')
  await page.getByRole('link', { name: 'kosten-sol.pdf', exact: true }).click()

  await expect(
    page.getByText('Kosten der Analyse (geschätzt): 0,05 $', { exact: true }),
  ).toBeVisible()
})

test('Der Brief zeigt fehlende Verbrauchsangaben als unbekannte Kosten', async ({
  page,
}) => {
  await page.goto('/ablage?q=fehlenden+Verbrauchsangaben')
  await page
    .getByRole('link', { name: 'kosten-ohne-verbrauch.pdf', exact: true })
    .click()

  await expect(
    page.getByText(
      'Kosten der Analyse (geschätzt): unbekannt (1 Analyse ohne Preis)',
      { exact: true },
    ),
  ).toBeVisible()
})
