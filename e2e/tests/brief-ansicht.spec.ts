import type { Page } from '@playwright/test'
import { ablageAccounts } from '../seed/ablage.mjs'
import { briefAnsichtSender } from '../seed/brief-ansicht.mjs'
import { filingRows } from '../support/filing'
import { expect, test } from '../support/fixtures'
import { expectWholePdfPage } from '../support/pdf-viewer'
import { expectNoHorizontalOverflow, signIn } from '../support/session'

async function openLetter(page: Page, view: string, retry: number) {
  const account = ablageAccounts[view]
  if (!account) throw new Error('Kein Ablage-Testkonto für diese Ansicht.')
  await signIn(page, account)
  const sender = briefAnsichtSender(view, retry)
  await page.goto(`/ablage?q=${encodeURIComponent(sender)}`)
  await filingRows(page)
    .getByRole('link', { name: sender, exact: true })
    .click()
  await expect(page).toHaveURL(/\/ablage\/\d+$/u)
}

async function regionBox(page: Page, name: string) {
  const box = await page
    .getByRole('region', { name, exact: true })
    .boundingBox()
  if (!box) throw new Error(`Der Kasten „${name}“ ist nicht sichtbar.`)
  return box
}

const savedSummary = 'Faltplan für das Wolkenarchiv'

/** The summary in the head, to read only (the form holds the same text). */
function headSummary(page: Page, text: string) {
  return page.getByRole('definition').filter({ hasText: text })
}

async function headBoxes(page: Page) {
  const [date, summary] = await Promise.all([
    page.getByText('Briefdatum:', { exact: true }).boundingBox(),
    headSummary(page, savedSummary).boundingBox(),
  ])
  if (!date || !summary) throw new Error('Der Kopf ist nicht sichtbar.')
  return { date, summary }
}

async function expectDesktopColumns(page: Page) {
  const [document, payments, status] = await Promise.all([
    regionBox(page, 'Dokument'),
    regionBox(page, 'Zahlungen'),
    regionBox(page, 'Status'),
  ])
  expect(document.x + document.width).toBeLessThanOrEqual(payments.x)
  expect(Math.abs(payments.x - status.x)).toBeLessThanOrEqual(1)
  expect(Math.abs(payments.width - status.width)).toBeLessThanOrEqual(1)
  expect(Math.abs(document.y - payments.y)).toBeLessThanOrEqual(1)
  await expectNoHorizontalOverflow(page)
}

test('Am Rechner steht das Dokument links neben den Zahlungen und dem Status', async ({
  page,
}, { project, retry }) => {
  test.skip(project.name === 'mobile', 'Hier wird die Rechneransicht geprüft.')
  await page.setViewportSize({ width: 1800, height: 900 })
  await openLetter(page, project.name, retry)
  await expectDesktopColumns(page)
  const main = await page.getByRole('main').boundingBox()
  expect(main?.width).toBe(1600)
  // The summary fills the room right of the letter date in the head.
  const { date, summary } = await headBoxes(page)
  expect(summary.x).toBeGreaterThan(date.x + date.width)
  expect(summary.y).toBeLessThan(date.y + date.height)

  await expectWholePdfPage(page)

  await page.setViewportSize({ width: 1024, height: 900 })
  await expectDesktopColumns(page)
  await expectWholePdfPage(page)

  // A tall window keeps the old minimum of 80 % of its height.
  await page.setViewportSize({ width: 1024, height: 1600 })
  const viewer = page.getByTitle(/^PDF: /u)
  await expect.poll(async () => (await viewer.boundingBox())?.height).toBe(1280)
})

test('Am Handy stehen Zahlungen, Aufgaben, Dokument und Status in einer Spalte', async ({
  page,
}, { project, retry }) => {
  test.skip(project.name !== 'mobile', 'Hier wird die Handyansicht geprüft.')
  await openLetter(page, project.name, retry)
  const image = page
    .getByRole('region', { name: 'Dokument', exact: true })
    .getByRole('img', { name: 'Seite 1', exact: true })
  await image.scrollIntoViewIfNeeded()
  await expect
    .poll(() =>
      image.evaluate((element: HTMLImageElement) => element.naturalWidth),
    )
    .toBeGreaterThan(0)

  const [payments, tasks, document, status] = await Promise.all([
    regionBox(page, 'Zahlungen'),
    regionBox(page, 'Aufgaben'),
    regionBox(page, 'Dokument'),
    regionBox(page, 'Status'),
  ])
  const { date, summary } = await headBoxes(page)
  expect(Math.abs(summary.x - date.x)).toBeLessThanOrEqual(1)
  expect(summary.y).toBeGreaterThan(date.y + date.height)
  expect(summary.y + summary.height).toBeLessThan(payments.y)
  for (const box of [tasks, document, status]) {
    expect(Math.abs(box.x - payments.x)).toBeLessThanOrEqual(1)
    expect(Math.abs(box.width - payments.width)).toBeLessThanOrEqual(1)
  }
  expect(payments.y).toBeLessThan(tasks.y)
  expect(tasks.y).toBeLessThan(document.y)
  expect(document.y).toBeLessThan(status.y)
  await expectNoHorizontalOverflow(page)
})

test('Der Typ speichert sofort und die Kurzfassung bleibt bis zum Speichern ein Entwurf', async ({
  page,
}, { project, retry }) => {
  await openLetter(page, project.name, retry)
  const form = page.getByRole('form', { name: 'Angaben', exact: true })
  const type = page.getByRole('combobox', { name: 'Typ', exact: true })
  const summary = form.getByRole('textbox', {
    name: 'Kurzfassung',
    exact: true,
  })
  const unsaved = page.getByText('✎ Nicht gespeichert', { exact: true })
  const draft = 'Der Faltplan liegt im Wolkenarchiv.'
  await expect(type).toHaveValue('info')
  await expect(summary).toHaveValue(savedSummary)
  await expect(headSummary(page, savedSummary)).toBeVisible()
  await expect(
    form.getByRole('combobox', { name: 'Typ', exact: true }),
  ).toHaveCount(0)

  await summary.fill(draft)
  await expect(unsaved).toBeVisible()
  // The head shows what is saved, not the draft.
  await expect(headSummary(page, savedSummary)).toBeVisible()
  await expect(headSummary(page, draft)).toHaveCount(0)
  await type.selectOption({ label: 'Mahnung' })
  await expect(
    page.getByText('Typ gespeichert.', { exact: true }),
  ).toBeVisible()
  await expect(summary).toHaveValue(draft)
  await expect(unsaved).toBeVisible()

  await form.getByRole('button', { name: 'Speichern', exact: true }).click()
  await expect(
    page.getByText('Angaben gespeichert.', { exact: true }),
  ).toBeVisible()
  await expect(unsaved).toBeHidden()
  await expect(headSummary(page, draft)).toBeVisible()
  await expect(headSummary(page, savedSummary)).toHaveCount(0)

  await page.reload()
  await expect(type).toHaveValue('mahnung')
  await expect(summary).toHaveValue(draft)
})

test('Die Rückfrage beim Verlassen lässt den Entwurf beim Hierbleiben stehen', async ({
  page,
}, { project, retry }) => {
  await openLetter(page, project.name, retry)
  const letterUrl = page.url()
  const summary = page.getByRole('textbox', {
    name: 'Kurzfassung',
    exact: true,
  })
  const draft = 'Ein Faltplan für den nächsten Wolkentag.'
  await summary.fill(draft)
  await page
    .getByRole('link', { name: 'Zurück zur Ablage', exact: true })
    .click()

  const dialog = page.getByRole('dialog', { name: 'Ungespeicherte Eingaben' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Hierbleiben', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(page).toHaveURL(letterUrl)
  await expect(summary).toHaveValue(draft)
})

test.describe('Schlagwort speichern', () => {
  test.use({ serviceWorkers: 'block' })

  test('Ein zweiter Klick auf „Hinzufügen“ sendet keine zweite Anfrage', async ({
    page,
  }, { project, retry }) => {
    await openLetter(page, project.name, retry)
    const letterId = new URL(page.url()).pathname.split('/').at(-1)
    const tags = page.getByRole('region', { name: 'Schlagworte', exact: true })
    const add = tags.getByRole('button', { name: 'Hinzufügen', exact: true })
    const tag = 'Wolkenfaltung'
    await expect(tags.getByText(tag, { exact: true })).toHaveCount(0)
    await tags.getByLabel('Neues Schlagwort', { exact: true }).fill(tag)

    let release!: () => void
    const ready = new Promise<void>((resolve) => {
      release = resolve
    })
    let requests = 0
    await page.route(`**/api/documents/${letterId}/tags`, async (route) => {
      if (route.request().method() !== 'POST') return route.continue()
      requests += 1
      await ready
      await route.continue()
    })

    try {
      await add.click()
      await expect.poll(() => requests).toBe(1)
      await expect(add).toHaveAttribute('aria-busy', 'true')
      await expect(add).toBeDisabled()
      await expect(
        page.getByRole('combobox', { name: 'Typ', exact: true }),
      ).toBeDisabled()
      await expect(
        page.getByRole('checkbox', { name: 'Altbestand', exact: true }),
      ).toBeDisabled()
      // A real second click: force skips the wait for the button to be
      // enabled, the browser then ignores the click on the disabled button.
      await add.click({ force: true })
      expect(requests).toBe(1)
    } finally {
      release()
    }

    await expect(
      page.getByText('Schlagwort hinzugefügt.', { exact: true }),
    ).toBeVisible()
    await expect(tags.getByText(tag, { exact: true })).toBeVisible()
    await expect(add).toBeEnabled()
    expect(requests).toBe(1)
  })
})

test('Ein halb getipptes Briefdatum löst beim Verlassen eine Rückfrage aus', async ({
  page,
}, { project, retry }) => {
  await openLetter(page, project.name, retry)
  const details = page.getByRole('form', { name: 'Angaben' })
  await details.getByLabel('Datum', { exact: true }).fill('1')
  await expect(
    page.getByText('✎ Nicht gespeichert', { exact: true }),
  ).toBeVisible()
  await page
    .getByRole('link', { name: 'Zurück zur Ablage', exact: true })
    .click()
  const dialog = page.getByRole('dialog', { name: 'Ungespeicherte Eingaben' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Hierbleiben' }).click()
  await expect(details.getByLabel('Datum', { exact: true })).toHaveValue('1')
})
