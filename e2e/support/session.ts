import type { Page } from '@playwright/test'
import { testPassword } from '../seed/konten.mjs'
import { expect } from './fixtures'

/**
 * Signs in through the login page and waits until the signed-in navigation
 * shows. The app may return to the page that was open before (e.g. /einstellungen/konten).
 */
export async function signIn(
  page: Page,
  username: string,
  password = testPassword,
) {
  await page.goto('/anmelden')
  await page.getByLabel('Benutzername').fill(username)
  await page.getByLabel('Passwort', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Anmelden' }).click()
  await expect(
    page.getByRole('navigation', { name: 'Hauptnavigation' }),
  ).toBeVisible()
}

/** Fails if the page scrolls sideways, e.g. on a phone. */
export async function expectNoHorizontalOverflow(page: Page) {
  const { scrollWidth, clientWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }))
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth)
}

/** Signs out and waits until the logout has finished. */
export async function signOut(page: Page) {
  await page.getByRole('button', { name: 'Abmelden' }).click()
  // Logging out may first wait up to 5 s for a running session query.
  await expect(
    page.getByRole('heading', { name: 'Bei PostFuchs anmelden' }),
  ).toBeVisible({ timeout: 15_000 })
}
