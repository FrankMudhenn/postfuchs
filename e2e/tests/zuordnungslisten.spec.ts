import { testAccounts } from '../seed/konten.mjs'
import { filingRows, openShelf } from '../support/filing'
import { expect, test } from '../support/fixtures'
import { signIn } from '../support/session'

test.use({ serviceWorkers: 'block' })
test.beforeEach(async ({ page }) => signIn(page, testAccounts.startseite))

test('Die Ablage zeigt einen Fehler beim Laden der Filter', async ({
  page,
}) => {
  await page.route('**/api/documents/filters', (route) =>
    route.fulfill({ json: {} }),
  )
  await page.goto('/ablage')
  await expect(page.getByRole('search').getByRole('alert')).toHaveText(
    'Die Filter konnten nicht geladen werden.',
    { timeout: 20_000 },
  )
})

test('Das Regal zeigt einen Ladefehler auch ohne Ordnerfilter', async ({
  page,
}, { project }) => {
  await page.goto('/ablage')
  const shelf = await openShelf(page)
  const folder = shelf.getByRole('link', {
    name: `Faltpläne ${project.name}, 2 Briefe`,
    exact: true,
  })
  await expect(folder).toBeVisible()

  await page.route('**/api/folders', (route) => route.fulfill({ json: {} }))
  await page.reload()
  await expect(shelf.getByRole('alert')).toHaveText(
    'Die Ordner konnten nicht geladen werden.',
    { timeout: 20_000 },
  )
  await openShelf(page)
  await expect(folder).toHaveCount(0)
})

test('Das Zuordnen-Fenster unterscheidet Ladefehler von leeren Trefferlisten', async ({
  page,
}) => {
  await page.goto('/ablage?q=Zitronenfalter')
  const open = filingRows(page).getByRole('button', { name: /^Zuordnen:/u })
  await open.click()
  const dialog = page.getByRole('dialog', { name: 'Zuordnen' })
  const groups = ['Verträge', 'Vorgang', 'Schlagworte'].map((name) =>
    dialog.getByRole('group', { name, exact: true }),
  )
  await dialog
    .getByRole('searchbox', { name: 'Ziele suchen' })
    .fill('Feldflöte')
  for (const group of groups)
    await expect(group.getByText('kein Treffer', { exact: true })).toBeVisible()

  await page.route('**/api/contracts', (route) => route.fulfill({ json: {} }))
  await page.route('**/api/documents/filters', (route) =>
    route.fulfill({ json: {} }),
  )
  await page.reload()
  await open.click()

  for (const group of groups) {
    await expect(group.getByRole('alert')).toHaveText(
      'Die Anfrage konnte nicht verarbeitet werden.',
      { timeout: 20_000 },
    )
    await expect(group.getByText('kein Treffer', { exact: true })).toHaveCount(
      0,
    )
  }
})

test('Der Dialog zum Zusammenführen zeigt den Fehler seiner Vertragsliste', async ({
  page,
}, { project }) => {
  await page.goto('/vertraege')
  const link = page.getByRole('link', { name: `Ökostrom ${project.name}` })
  await expect(link).toBeVisible()
  const detail = await link.getAttribute('href')
  expect(detail).toMatch(/^\/vertraege\/\d+$/u)
  await page.route('**/api/contracts', (route) => route.fulfill({ json: {} }))
  await page.goto(detail!)
  await page
    .getByRole('button', { name: 'Mit anderem Vertrag zusammenführen …' })
    .click()

  const dialog = page.getByRole('dialog', { name: 'Verträge zusammenführen' })
  await expect(dialog.getByRole('alert')).toHaveText(
    'Die Anfrage konnte nicht verarbeitet werden.',
    { timeout: 20_000 },
  )
  await expect(
    dialog.getByRole('button', { name: 'Zusammenführen', exact: true }),
  ).toBeDisabled()
})
