import { testAccounts } from '../seed/konten.mjs'
import { expect, test } from '../support/fixtures'
import { signIn } from '../support/session'

test('Die Startseite zeigt den Systemstatus ohne Fehler oder horizontalen Überlauf', async ({
  page,
  isMobile,
}) => {
  // The home page sits behind the login since issue #4; since issue #6 the
  // start page is the to-do list and the system status has its own page.
  await signIn(page, testAccounts.startseite)
  await page.goto('/einstellungen/status')
  await expect(
    page.getByRole('heading', { name: 'Systemstatus', level: 1 }),
  ).toBeVisible()

  const statusCard = page.getByRole('region', { name: 'Überblick' })
  await expect(statusCard).toBeVisible()
  await expect(statusCard.getByRole('status')).toHaveText('Server erreichbar')

  await expect(statusCard.getByRole('term')).toHaveText([
    'Version',
    'Datenbank',
    'Volltextsuche',
    'Analyse eingerichtet',
    'Eingang',
    'Letzter Brief eingegangen',
  ])
  await expect(statusCard.getByRole('definition')).toHaveText([
    // Fixed value from the root package.json; a version bump updates this test.
    '1.0.0-dev.0',
    'OK',
    'Verfügbar',
    'Nein',
    'Arbeitet',
    // Uploads of parallel tests may have come in since the seeded letters.
    /^\d{2}\.\d{2}\.\d{4}, \d{2}:\d{2}$/u,
  ])
  // Measured with Playwright's boundingBox(): a page script calling
  // getBoundingClientRect() on these terms crashed the Firefox test browser.
  const lefts = new Set<number>()
  for (const term of await statusCard.getByRole('term').all()) {
    const box = await term.boundingBox()
    if (!box) throw new Error('A status term has no layout box.')
    lefts.add(Math.round(box.x))
  }
  expect(lefts.size).toBe(isMobile ? 1 : 2)

  const { scrollWidth, clientWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }))
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth)

  // Without a working viewport meta tag, phones render a ~980 px desktop layout
  // and shrink it; then the overflow check above would pass on its own.
  if (isMobile) expect(clientWidth).toBe(page.viewportSize()?.width)
})
