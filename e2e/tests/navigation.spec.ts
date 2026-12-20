import { testAccounts } from '../seed/konten.mjs'
import { expect, test } from '../support/fixtures'
import { signIn } from '../support/session'

test('Die Hauptnavigation öffnet die Ablage und markiert sie als aktuelle Seite', async ({
  page,
}) => {
  await signIn(page, testAccounts.startseite)

  const banner = page.getByRole('banner')
  const navigation = banner.getByRole('navigation', {
    name: 'Hauptnavigation',
    exact: true,
  })
  await expect(banner.getByRole('navigation')).toHaveCount(1)
  await expect(navigation.getByRole('link')).toHaveCount(5)
  for (const name of ['Status', 'Konten', 'Scanner', 'Speicher']) {
    await expect(banner.getByRole('link', { name, exact: true })).toHaveCount(0)
  }

  const filing = navigation.getByRole('link', { name: 'Ablage', exact: true })
  await filing.click()
  await expect(page).toHaveURL('/ablage?ordner=ohne')
  await expect(filing).toHaveAttribute('aria-current', 'page')
})

test('Bei 360 Pixeln passt die Kopfzeile und scrollt mit der Ablage weg', async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, 'Prüft die schmale Handy-Ansicht.')
  await page.setViewportSize({ width: 360, height: 740 })
  await signIn(page, testAccounts.startseite)
  await page.goto('/ablage')

  const banner = page.getByRole('banner')
  const navigation = banner.getByRole('navigation', {
    name: 'Hauptnavigation',
    exact: true,
  })
  // Wait for the seeded filing list before measuring or scrolling.
  await expect(
    page
      .getByRole('region', { name: 'Briefe', exact: true })
      .getByRole('listitem')
      .nth(9),
  ).toBeVisible()
  await expect(banner).toBeInViewport()
  for (const control of [
    ...['Zu erledigen', 'Ablage', 'Verträge', 'Absender', 'Fragen'].map(
      (name) => navigation.getByRole('link', { name, exact: true }),
    ),
    banner.getByRole('link', {
      name: /^Einstellungen(?:, \d+ Hinweise?)?$/u,
    }),
    banner.getByRole('button', { name: 'Abmelden', exact: true }),
  ]) {
    await expect(control).toBeVisible()
    const bounds = await control.boundingBox()
    if (!bounds) throw new Error('Bedienelement der Kopfzeile ist unsichtbar.')
    expect(bounds.x).toBeGreaterThanOrEqual(0)
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(360)
  }
  const scrollWidth = await page.evaluate(
    () => document.documentElement.scrollWidth,
  )
  expect(scrollWidth).toBeLessThanOrEqual(360)

  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
  await expect
    .poll(() => page.evaluate(() => window.scrollY))
    .toBeGreaterThan(0)
  await expect(banner).not.toBeInViewport()
})
