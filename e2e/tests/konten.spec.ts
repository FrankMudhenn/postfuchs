import type { Page } from '@playwright/test'
import { testAccounts } from '../seed/konten.mjs'
import { expect, test } from '../support/fixtures'
import { expectNoHorizontalOverflow, signIn, signOut } from '../support/session'

function addAccountForm(page: Page) {
  return page
    .locator('form')
    .filter({ has: page.getByRole('button', { name: 'Konto anlegen' }) })
}

function changePasswordForm(page: Page) {
  return page
    .getByRole('complementary')
    .locator('form')
    .filter({ has: page.getByRole('button', { name: 'Passwort ändern' }) })
}

async function addAccount(page: Page, username: string, password: string) {
  const form = addAccountForm(page)
  await form.getByLabel('Benutzername').fill(username)
  await form.getByLabel('Passwort', { exact: true }).fill(password)
  await form.getByLabel('Passwort wiederholen').fill(password)
  await form
    .getByLabel('Dein aktuelles Passwort')
    .fill('Erfundenes-Testpasswort-1')
  await form.getByRole('button', { name: 'Konto anlegen' }).click()
  await expect(page.getByText(username, { exact: true })).toBeVisible()
}

test('Ein weiteres Konto anlegen und nach Rückfrage wieder entfernen', async ({
  page,
}, testInfo) => {
  // Unique per view and attempt, because all views share one test server.
  const username = `Neu-${testInfo.project.name}-${testInfo.retry}`
  await signIn(page, testAccounts.konten)
  await page.goto('/einstellungen/konten')
  await expect(
    page.getByRole('heading', { name: 'Konten', exact: true }),
  ).toBeVisible()

  await addAccount(page, username, 'Erfundenes-Kontopasswort-1')
  await expectNoHorizontalOverflow(page)

  await page
    .getByRole('button', {
      name: `Entfernen: ${username} (Benutzername ${username.toLowerCase()})`,
    })
    .click()
  await expect(
    page.getByText(`Konto „${username.toLowerCase()}“ wirklich entfernen?`),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Abbrechen' }).click()
  await expect(page.getByText(username, { exact: true })).toBeVisible()

  await page
    .getByRole('button', {
      name: `Entfernen: ${username} (Benutzername ${username.toLowerCase()})`,
    })
    .click()
  await page
    .locator('form')
    .filter({ has: page.getByRole('button', { name: 'Ja, entfernen' }) })
    .getByLabel('Dein aktuelles Passwort')
    .fill('Erfundenes-Testpasswort-1')
  await page.getByRole('button', { name: 'Ja, entfernen' }).click()
  await expect(page.getByText(username, { exact: true })).toHaveCount(0)
})

test('Das eigene Passwort ändern und sich mit dem neuen anmelden', async ({
  page,
}, testInfo) => {
  // A fresh account, so the seeded password of the shared accounts never changes.
  const username = `Pw-${testInfo.project.name}-${testInfo.retry}`
  await signIn(page, testAccounts.konten)
  await page.goto('/einstellungen/konten')
  await addAccount(page, username, 'Erfundenes-Altpasswort-1')
  await signOut(page)

  await signIn(page, username, 'Erfundenes-Altpasswort-1')
  await page.goto('/einstellungen/konten')
  const form = changePasswordForm(page)
  await form.getByLabel('Aktuelles Passwort').fill('Erfundenes-Altpasswort-1')
  await form.getByLabel('Neues Passwort').fill('Erfundenes-Neupasswort-1')
  await form.getByLabel('Passwort wiederholen').fill('Erfundenes-Neupasswort-1')
  await form.getByRole('button', { name: 'Passwort ändern' }).click()
  await expect(page.getByText('Dein Passwort wurde geändert.')).toBeVisible()
  await expectNoHorizontalOverflow(page)

  await signOut(page)
  await signIn(page, username, 'Erfundenes-Neupasswort-1')
})
