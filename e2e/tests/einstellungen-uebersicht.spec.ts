import { testAccounts } from '../seed/konten.mjs'
import { expect, test } from '../support/fixtures'
import { signIn } from '../support/session'

test('Von der Übersicht zum Scanner und zurück', async ({ page }) => {
  const viewport = page.viewportSize()
  if (!viewport) throw new Error('The page has no configured viewport.')
  await signIn(page, testAccounts.startseite)
  await page.goto('/einstellungen')
  const overview = page.getByRole('heading', {
    name: 'Einstellungen',
    level: 1,
  })
  await expect(overview).toBeVisible()

  const tiles = page.getByRole('main').getByRole('listitem')
  await expect(tiles).toHaveCount(8)
  try {
    for (const [width, columns] of [
      [400, 1],
      [800, 2],
      [1280, 3],
    ] as const) {
      await page.setViewportSize({ width, height: 900 })
      const lefts = new Set<number>()
      for (const tile of await tiles.all()) {
        const box = await tile.boundingBox()
        if (!box) throw new Error('A settings tile has no layout box.')
        lefts.add(Math.round(box.x))
      }
      expect(lefts.size).toBe(columns)
    }
  } finally {
    await page.setViewportSize(viewport)
  }

  await page
    .getByRole('main')
    .getByRole('link', { name: /^Scanner/u })
    .click()
  await expect(page).toHaveURL('/einstellungen/scanner')
  await expect(
    page.getByRole('heading', { name: 'Scanner', level: 1 }),
  ).toBeVisible()

  await page
    .getByRole('link', { name: 'Zurück zu Einstellungen', exact: true })
    .click()
  await expect(page).toHaveURL('/einstellungen')
  await expect(overview).toBeVisible()
})

test('Die alte Speicheradresse führt zu Speicher und Sicherung', async ({
  page,
}) => {
  await signIn(page, testAccounts.startseite)
  await page.goto('/speicher')

  await expect(page).toHaveURL('/einstellungen/speicher')
  await expect(
    page.getByRole('heading', { name: 'Speicher und Sicherung', level: 1 }),
  ).toBeVisible()
})
