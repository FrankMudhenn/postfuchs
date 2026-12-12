import type { Page } from '@playwright/test'
import { testAccounts } from '../seed/konten.mjs'
import { expect, test } from '../support/fixtures'
import { signIn } from '../support/session'

test.use({ serviceWorkers: 'block' })
test.beforeEach(async ({ page }) => signIn(page, testAccounts.startseite))

async function refetchWithInvalidAnswer(page: Page, endpoint: RegExp) {
  await page.route(endpoint, (route) => route.fulfill({ json: {} }))
  await page.evaluate(() => {
    for (const state of ['hidden', 'visible']) {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: state,
      })
      window.dispatchEvent(new Event('visibilitychange'))
    }
  })
  await expect(
    page.getByRole('alert').filter({
      hasText: /^Die Anfrage konnte nicht verarbeitet werden\.$/u,
    }),
  ).toBeVisible({ timeout: 20_000 })
}

test('Ein fehlgeschlagener Abruf lässt die bearbeitete Kurzfassung stehen', async ({
  page,
}) => {
  await page.goto('/ablage?q=Musterrechnung')
  await page.getByRole('link', { name: 'Stadtwerke Musterstadt' }).click()
  const summary = page.getByRole('textbox', { name: 'Kurzfassung' })
  await expect(summary).toHaveValue('Abschlag für Strom im November')
  await summary.fill('Noch nicht gespeicherte Kurzfassung')

  await refetchWithInvalidAnswer(page, /\/api\/documents\/\d+$/u)
  await expect(summary).toHaveValue('Noch nicht gespeicherte Kurzfassung')
})

test('Ein fehlgeschlagener Abruf lässt den bearbeiteten Vertragsbeitrag stehen', async ({
  page,
}, { project }) => {
  await page.goto('/vertraege')
  await page.getByRole('link', { name: `Ökostrom ${project.name}` }).click()
  const premium = page.getByRole('textbox', { name: 'Beitrag in €' })
  await expect(premium).toHaveValue('65,00')
  await premium.fill('71,25')

  await refetchWithInvalidAnswer(page, /\/api\/contracts\/\d+$/u)
  await expect(premium).toHaveValue('71,25')
})
