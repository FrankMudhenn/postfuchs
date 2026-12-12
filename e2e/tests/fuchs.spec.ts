import { testAccounts } from '../seed/konten.mjs'
import { expect, test } from '../support/fixtures'
import { signIn } from '../support/session'

test.beforeEach(async ({ page }) => {
  await signIn(page, testAccounts.fuchs)
})

test('Das Bild beim PostFuchs-Link ist geladen und passt in die Kopfzeile', async ({
  page,
}) => {
  const header = page.getByRole('banner')
  const link = header.getByRole('link', { name: 'PostFuchs', exact: true })
  const fox = link.getByRole('presentation')
  const logout = header.getByRole('button', { name: 'Abmelden', exact: true })

  await expect(link).toBeVisible()
  await expect(fox).toBeVisible()
  await expect
    .poll(() => fox.evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBeGreaterThan(0)
  const foxBox = await fox.boundingBox()
  const logoutBox = await logout.boundingBox()
  if (!foxBox || !logoutBox)
    throw new Error('Das Bild und der Abmeldeknopf müssen sichtbar sein.')
  expect(foxBox.height).toBeLessThanOrEqual(logoutBox.height)
  // Shown at 28 CSS pixels (#287), whatever the size of the buttons.
  expect(foxBox.height).toBe(28)
})

test('Eine Suche ohne passende Briefe zeigt ein geladenes Bild', async ({
  page,
}) => {
  await page.goto('/ablage')
  await page
    .getByRole('searchbox', { name: 'Suche im Brieftext' })
    .fill('Quarzfalterwunder')

  const letters = page.getByRole('region', { name: 'Briefe', exact: true })
  await expect(
    letters.getByText('Keine passenden Briefe gefunden.', { exact: true }),
  ).toBeVisible()
  const fox = letters.getByRole('presentation')
  await expect(fox).toBeVisible()
  await expect
    .poll(() => fox.evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBeGreaterThan(0)
})

test('Eine unbekannte Seite führt per Link zu „Zu erledigen“ zurück', async ({
  page,
}) => {
  await page.goto('/unbekannte-seite')
  await expect(
    page.getByRole('heading', {
      name: 'Diese Seite wurde nicht gefunden.',
      level: 1,
    }),
  ).toBeVisible()
  const fox = page.getByRole('main').getByRole('presentation')
  await expect(fox).toBeVisible()
  await expect
    .poll(() => fox.evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBeGreaterThan(0)
  await page
    .getByRole('link', { name: 'Zurück zu „Zu erledigen“', exact: true })
    .click()
  await expect(page).toHaveURL('/zu-erledigen')
  await expect(
    page.getByRole('heading', { name: 'Zu erledigen', level: 1 }),
  ).toBeVisible()
})

test('Das Bild mit Brieftasche steht unter „Über PostFuchs“', async ({
  page,
}) => {
  const fox = page.getByRole('img', {
    name: 'Der PostFuchs mit seiner Brieftasche',
    exact: true,
  })
  await page.goto('/einstellungen/ueber')
  await expect(fox).toBeVisible()

  await page.goto('/einstellungen/status')
  await expect(
    page.getByRole('heading', { name: 'Systemstatus', level: 1 }),
  ).toBeVisible()
  await expect(fox).toHaveCount(0)
})
