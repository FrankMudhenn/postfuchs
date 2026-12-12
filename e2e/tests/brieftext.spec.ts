import type { DocumentDetail, DocumentListResponse } from '@postfuchs/shared'
import { testAccounts } from '../seed/konten.mjs'
import { expect, test } from '../support/fixtures'
import { signIn } from '../support/session'

test.use({ serviceWorkers: 'block' })
test.beforeEach(async ({ page }) => signIn(page, testAccounts.startseite))

test('Die Ablage zeichnet eine Kurzfassung mit HTML-Zeichen als Text', async ({
  page,
}) => {
  const summary = '<em data-prueftext>Erfundene Kurzfassung</em>'
  await page.route(/\/api\/documents\?/u, async (route) => {
    const response = await route.fetch()
    const list = (await response.json()) as DocumentListResponse
    await route.fulfill({
      response,
      json: {
        ...list,
        items: list.items.map((item) =>
          item.originalFileName === '2026-11-01-musterrechnung.pdf'
            ? { ...item, summary }
            : item,
        ),
      },
    })
  })
  await page.goto('/ablage?q=Musterrechnung')
  const row = page
    .getByRole('region', { name: 'Briefe' })
    .getByRole('listitem')
    .filter({ has: page.getByRole('link', { name: 'Stadtwerke Musterstadt' }) })
  await expect(
    row.getByText('<em data-prueftext>Erfundene Kurzfassung</em>', {
      exact: true,
    }),
  ).toBeVisible()
  await expect(row.locator('em[data-prueftext]')).toHaveCount(0)
})

test('Der Brief zeichnet den erkannten Aufgabentitel mit HTML-Zeichen als Text', async ({
  page,
}, { project }) => {
  const title = '<em data-prueftext>Erfundene Aufgabe</em>'
  await page.route(/\/api\/documents\/\d+$/u, async (route) => {
    const response = await route.fetch()
    const letter = (await response.json()) as DocumentDetail
    await route.fulfill({
      response,
      json: {
        ...letter,
        tasks: letter.tasks.map((task) =>
          task.title === 'Widerspruch einlegen' ? { ...task, title } : task,
        ),
      },
    })
  })
  await page.goto('/ablage?q=Bescheid+zur+Mustergeb%C3%BChr')
  await page
    .getByRole('link', {
      name: `Musterstelle Wolkenbach ${project.name} Lauf 1`,
      exact: true,
    })
    .click()
  const tasks = page.getByRole('region', { name: 'Aufgaben', exact: true })
  await expect(
    tasks.getByText('<em data-prueftext>Erfundene Aufgabe</em>', {
      exact: true,
    }),
  ).toBeVisible()
  await expect(tasks.locator('em[data-prueftext]')).toHaveCount(0)
})
