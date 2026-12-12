import type { Locator, Page } from '@playwright/test'
import { ablageAccounts } from '../seed/ablage.mjs'
import { handFilingNames } from '../seed/ordner-ablegen.mjs'
import { filingRows, openFilingBasket, openShelf } from '../support/filing'
import { expect, test } from '../support/fixtures'
import { signIn } from '../support/session'

function partOfList(name: string) {
  return `/ablage?q=${encodeURIComponent(name)}`
}

test('Einen Brief auf der Briefseite in Ordner legen und eine Ablageregel anlegen', async ({
  page,
}, testInfo) => {
  const account = ablageAccounts[testInfo.project.name]
  if (!account) throw new Error('Kein Ablage-Testkonto für diese Ansicht.')
  const names = handFilingNames(testInfo.project.name, testInfo.retry)
  await signIn(page, account)
  await page.goto(partOfList(names.detail))
  await page
    .getByRole('region', { name: 'Briefe' })
    .getByRole('link', { name: names.sender })
    .click()

  const folders = page.getByRole('region', { name: 'Ordner', exact: true })
  await expect(folders.getByText('Lose Blätter', { exact: true })).toBeVisible()
  await expect(folders.getByRole('listitem')).toHaveCount(0)
  await folders.getByRole('button', { name: 'In Ordner legen …' }).click()
  const dialog = page.getByRole('dialog', { name: 'In Ordner legen' })
  await dialog.getByRole('checkbox', { name: names.house }).check()
  await dialog.getByRole('checkbox', { name: names.water }).check()
  await dialog.getByRole('button', { name: 'Ablegen', exact: true }).click()
  await expect(folders.getByText('von dir', { exact: true })).toHaveCount(2)
  await expect(
    folders.getByText(
      `Sollen Briefe von ${names.sender} künftig immer in „${names.house}“?`,
    ),
  ).toBeVisible()
  await folders.getByRole('button', { name: 'Ja, immer' }).click()
  await folders.getByRole('button', { name: 'Regel anlegen' }).click()
  await expect(
    folders.getByText(
      `Briefe von ${names.sender} kommen künftig in „${names.house}“.`,
    ),
  ).toBeVisible()
  await folders
    .getByRole('button', { name: `Aus „${names.house}“ herausnehmen` })
    .click()
  await expect(
    folders.getByText(`Von dir herausgenommen: ${names.house}`),
  ).toBeVisible()
  await folders
    .getByRole('button', { name: `„${names.house}“ wieder zulassen` })
    .click()
  await expect(
    folders.getByText(`Von dir herausgenommen: ${names.house}`),
  ).toHaveCount(0)
  await expect(
    folders.getByText(`von PostFuchs · Regel: Absender: ${names.sender}`),
  ).toBeVisible()
})

async function tabTo(page: Page, target: Locator) {
  for (let step = 0; step < 40; step += 1) {
    if (await target.evaluate((element) => element === document.activeElement))
      return
    await page.keyboard.press('Tab')
  }
  await expect(target).toBeFocused()
}

test('Mit der Tastatur einen Ordner und ein Schlagwort suchen und zuordnen', async ({
  page,
}, { project, retry }) => {
  const account = ablageAccounts[project.name]
  if (!account) throw new Error('Kein Ablage-Testkonto für diese Ansicht.')
  const names = handFilingNames(project.name, retry)
  await signIn(page, account)
  await page.goto(partOfList(names.list))

  const row = filingRows(page)
  await expect(row).toHaveCount(1)
  const assign = row.getByRole('button', { name: /^Zuordnen:/u })
  await row.getByRole('link', { name: names.list, exact: true }).press('Tab')
  await expect(assign).toBeFocused()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Zuordnen' })
  const search = dialog.getByRole('searchbox', { name: 'Ziele suchen' })
  const folders = dialog.getByRole('group', { name: 'Ordner', exact: true })
  await expect(search).toBeFocused()
  await expect(
    folders.getByRole('checkbox', {
      name: /^(Pegelhaus|Wasserpläne|Pegelatlas) (chromium|firefox|mobile) [12]$/u,
    }),
  ).toHaveCount(18)
  await page.keyboard.type(names.water.toUpperCase())
  const folder = folders.getByRole('checkbox', {
    name: names.water,
    exact: true,
  })
  await expect(folders.getByRole('checkbox')).toHaveCount(1)
  await expect(folder).not.toBeChecked()
  await page.keyboard.press('Tab')
  await expect(folder).toBeFocused()
  await page.keyboard.press('Space')
  await expect(folder).toBeChecked()

  await page.keyboard.press('Shift+Tab')
  await expect(search).toBeFocused()
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.type('Steuer')
  const tags = dialog.getByRole('group', { name: 'Schlagworte', exact: true })
  const tag = tags.getByRole('checkbox', { name: 'Steuer', exact: true })
  await expect(tags.getByRole('checkbox')).toHaveCount(1)
  await expect(folder).toBeChecked()
  await page.keyboard.press('Tab')
  await expect(folder).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(tag).toBeFocused()
  await page.keyboard.press('Space')
  await expect(tag).toBeChecked()
  await tabTo(page, dialog.getByRole('button', { name: 'Übernehmen' }))
  await page.keyboard.press('Enter')
  await expect(dialog).toBeHidden()
  await expect(row.getByText(names.water, { exact: true })).toBeVisible()
  await expect(row.getByText('Steuer', { exact: true })).toBeVisible()
  await page.reload()
  await expect(row.getByText(names.water, { exact: true })).toBeVisible()
  await expect(row.getByText('Steuer', { exact: true })).toBeVisible()
})

test('Am Rechner fügt Ziehen einen Ordner hinzu', async ({
  page,
}, testInfo) => {
  test.skip(
    testInfo.project.name === 'mobile',
    'Ziehen ist in der Rechner-Ansicht verfügbar.',
  )
  const account = ablageAccounts[testInfo.project.name]
  if (!account) throw new Error('Kein Ablage-Testkonto für diese Ansicht.')
  const names = handFilingNames(testInfo.project.name, testInfo.retry)
  await signIn(page, account)
  await page.goto(partOfList(names.drop))

  const row = page
    .getByRole('region', { name: 'Briefe' })
    .getByRole('listitem')
    .filter({ has: page.getByRole('link', { name: names.drop }) })
  const shelf = await openShelf(page)
  const target = shelf.getByRole('link', {
    name: `${names.dropFolder}, 0 Briefe`,
    exact: true,
  })
  await expect(row.getByText(names.house, { exact: true })).toBeVisible()
  await target.scrollIntoViewIfNeeded()
  await row.dragTo(target, { sourcePosition: { x: 40, y: 10 } })
  await expect(page.getByText(`In „${names.dropFolder}“ gelegt.`)).toBeVisible()
  await expect(row.getByText(names.house, { exact: true })).toBeVisible()
  await expect(row.getByText(names.dropFolder, { exact: true })).toBeVisible()
  await expect(
    shelf.getByRole('link', {
      name: `${names.dropFolder}, 1 Brief`,
      exact: true,
    }),
  ).toBeVisible()
})

test('Zwei Briefe aus dem Korb über die Ordnersuche ablegen', async ({
  page,
}, testInfo) => {
  const account = ablageAccounts[testInfo.project.name]
  if (!account) throw new Error('Kein Ablage-Testkonto für diese Ansicht.')
  const names = handFilingNames(testInfo.project.name, testInfo.retry)
  await signIn(page, account)
  await page.goto(partOfList(names.batchPrefix))

  const letters = page.getByRole('region', { name: 'Briefe' })
  const rows = [1, 2].map((number) =>
    letters.getByRole('listitem').filter({
      has: page.getByRole('link', {
        name: `${names.batchPrefix}${number}.pdf`,
        exact: true,
      }),
    }),
  )
  for (const row of rows)
    await row.getByRole('checkbox', { name: 'In den Korb: Info' }).check()
  const basket = await openFilingBasket(page)
  await expect(
    letters.getByText('2 von 2 auf dieser Seite im Korb'),
  ).toBeVisible()
  await basket
    .getByRole('button', { name: 'Zuordnen … (2 Briefe)', exact: true })
    .click()

  const dialog = page.getByRole('dialog', { name: 'Zuordnen' })
  const search = dialog.getByRole('searchbox', { name: 'Ziele suchen' })
  await expect(search).toBeFocused()
  await search.fill(names.water.toUpperCase())
  const folder = dialog.getByRole('checkbox', {
    name: names.water,
    exact: true,
  })
  await expect(dialog.getByRole('checkbox')).toHaveCount(1)
  await expect(folder).not.toBeChecked()
  await folder.check()
  await dialog.getByRole('button', { name: 'Übernehmen', exact: true }).click()

  await expect(
    page.getByText(`Zugeordnet: Ordner ${names.water}.`),
  ).toBeVisible()
  for (const row of rows)
    await expect(row.getByText(names.water, { exact: true })).toBeVisible()
  await expect(letters.getByRole('checkbox', { checked: true })).toHaveCount(0)
  await page.reload()
  for (const row of rows)
    await expect(row.getByText(names.water, { exact: true })).toBeVisible()
})

test('Im Korb ein altes Schlagwort entfernen und ein langes zuordnen, ohne Briefe in einen Ordner zu legen', async ({
  page,
}, { project, retry }) => {
  const account = ablageAccounts[project.name]
  if (!account) throw new Error('Kein Ablage-Testkonto für diese Ansicht.')
  const names = handFilingNames(project.name, retry)
  await signIn(page, account)
  await page.goto(partOfList(names.keywordPrefix))
  const rows = filingRows(page)
  await expect(rows).toHaveCount(2)
  await expect(rows.getByText(names.house, { exact: true })).toHaveCount(1)
  await expect(rows.getByText(names.longTag, { exact: true })).toHaveCount(1)
  for (const row of await rows.all())
    await row.getByRole('checkbox', { name: 'In den Korb: Info' }).check()
  const basket = await openFilingBasket(page)
  await basket.getByRole('button', { name: 'Zuordnen … (2 Briefe)' }).click()
  const dialog = page.getByRole('dialog', { name: 'Zuordnen' })
  const tags = dialog.getByRole('group', { name: 'Schlagworte' })
  await tags
    .getByRole('checkbox', { name: `Schlagwort ${names.house} entfernen` })
    .check()
  await tags.getByRole('checkbox', { name: names.longTag }).check()
  await dialog.getByRole('button', { name: 'Übernehmen' }).click()
  await expect(dialog).toBeHidden()
  await page.reload()
  await expect(rows.getByText(names.longTag, { exact: true })).toHaveCount(2)
  await expect(rows.getByText(names.house, { exact: true })).toHaveCount(0)
})

test.describe('Speichern mit verzögerter Antwort', () => {
  test.use({ serviceWorkers: 'block' })

  test('Zweimal auf „Übernehmen“ klicken sendet genau eine Anfrage', async ({
    page,
  }, { project, retry }) => {
    const account = ablageAccounts[project.name]
    if (!account) throw new Error('Kein Ablage-Testkonto für diese Ansicht.')
    const names = handFilingNames(project.name, retry)
    await signIn(page, account)
    await page.goto(partOfList(names.pending))

    const row = filingRows(page)
    await row.getByRole('button', { name: /^Zuordnen:/u }).click()
    const dialog = page.getByRole('dialog', { name: 'Zuordnen' })
    const search = dialog.getByRole('searchbox', { name: 'Ziele suchen' })
    await search.fill(names.water)
    await dialog
      .getByRole('checkbox', { name: names.water, exact: true })
      .check()

    let release!: () => void
    const reply = new Promise<void>((resolve) => {
      release = resolve
    })
    let requests = 0
    await page.route(/\/api\/documents\/\d+\/folders$/u, async (route) => {
      if (route.request().method() !== 'POST') return route.continue()
      requests += 1
      const response = await route.fetch()
      await reply
      await route.fulfill({ response })
    })
    try {
      await dialog.getByRole('button', { name: 'Übernehmen' }).dblclick()
      const pending = dialog.getByRole('button', { name: 'Wird gespeichert …' })
      await expect(pending).toBeDisabled()
      await expect(search).toBeDisabled()
      await expect(
        dialog.getByRole('button', { name: 'Abbrechen' }),
      ).toBeDisabled()
      await expect(
        dialog.getByRole('button', { name: 'Schließen' }),
      ).toBeDisabled()
      await page.keyboard.press('Escape')
      await expect(dialog).toBeVisible()
      await expect.poll(() => requests).toBe(1)
    } finally {
      release()
    }

    await expect(dialog).toBeHidden()
    await expect(
      page.getByText(`Zugeordnet: Ordner ${names.water}.`),
    ).toBeVisible()
    await expect(row.getByText(names.water, { exact: true })).toBeVisible()
    expect(requests).toBe(1)
  })
})
