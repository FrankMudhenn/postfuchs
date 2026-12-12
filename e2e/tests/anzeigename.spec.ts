import { displayNameAccounts, viewSenders } from '../seed/zahlungen.mjs'
import { expect, test } from '../support/fixtures'
import { expectNoHorizontalOverflow, signIn } from '../support/session'

// Issue #92: an account shows its display name, never its login name, where
// PostFuchs names a person, and it still signs in with its login name only.
test('Mit Anzeigenamen abgehakt steht „bezahlt … von <Anzeigename>“ da', async ({
  page,
}, testInfo) => {
  const view = testInfo.project.name
  const account = displayNameAccounts[view]
  if (!account) throw new Error('Kein Anzeigename-Testkonto für diese Ansicht.')
  const sender = viewSenders(view).displayName
  // 60 characters without any break opportunity: must wrap instead of
  // widening the page.
  const displayName = `FriedaFuchs${view}`.padEnd(60, 'x')

  await signIn(page, account)
  await page.goto('/einstellungen/konten')
  const personalSettings = page.getByRole('complementary')
  const nameField = personalSettings.getByLabel('Anzeigename', { exact: true })
  // Before the first change, the display name is the login name as typed.
  if (testInfo.retry === 0) await expect(nameField).toHaveValue(account)
  await nameField.fill(displayName)
  await personalSettings
    .getByRole('button', { name: 'Anzeigenamen speichern' })
    .click()
  await expect(
    page.getByText('Dein Anzeigename wurde gespeichert.'),
  ).toBeVisible()
  // The list of accounts names the display name and, below it, the username.
  const ownEntry = page
    .getByRole('listitem')
    .filter({ hasText: `Benutzername: ${account.toLowerCase()}` })
  await expect(ownEntry).toContainText(displayName)
  await expectNoHorizontalOverflow(page)

  // One open payment per attempt, so a retry settles a fresh one.
  await page.goto('/zu-erledigen')
  await page.getByLabel('Absender', { exact: true }).selectOption({
    label: sender,
  })
  await page
    .getByRole('region', { name: 'Zahlungen' })
    .getByRole('link', { name: `${sender} Versuch ${testInfo.retry}` })
    .click()
  await page.getByRole('button', { name: 'Als bezahlt markieren …' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Bezahlt am (freiwillig)').fill('2026-11-20')
  await dialog.getByRole('button', { name: 'Als bezahlt markieren' }).click()

  await expect(
    page.getByText(`bezahlt am 20.11.2026 von ${displayName}`),
  ).toBeVisible()
  await expect(page.getByText(`von ${account}`)).toHaveCount(0)
  await expectNoHorizontalOverflow(page)

  // The list of settled payments names the display name as well.
  await page.goto('/zu-erledigen?ansicht=erledigt')
  await page.getByLabel('Absender', { exact: true }).selectOption({
    label: sender,
  })
  await expect(
    page
      .getByRole('region', { name: 'Zahlungen' })
      .getByText(`bezahlt am 20.11.2026 von ${displayName}`),
  ).toBeVisible()
  await expectNoHorizontalOverflow(page)
})
