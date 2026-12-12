import type { Locator, Page } from '@playwright/test'
import { testAccounts } from '../seed/konten.mjs'
import { viewSenders } from '../seed/zahlungen.mjs'
import { test, expect } from '../support/fixtures'
import {
  filingRows,
  filterFilingBySender,
  openFilingBasket,
  openShelf,
} from '../support/filing'
import { signIn } from '../support/session'

async function expectNothingCoversList(page: Page, listItems: Locator) {
  const selectionBars = [
    ...(await page.getByRole('region', { name: 'Korb', exact: true }).all()),
    ...(await page.getByRole('group', { name: 'Auswahl' }).all()),
    ...(await page.getByRole('group', { name: /^Ausgewählte /u }).all()),
  ]
  const selectionBoxes = (
    await Promise.all(selectionBars.map((bar) => bar.boundingBox()))
  ).filter((box) => box !== null)
  const itemBoxes = (
    await Promise.all(
      (await listItems.all()).slice(0, 40).map((item) => item.boundingBox()),
    )
  ).filter((box) => box !== null)
  expect(itemBoxes.length).toBeGreaterThanOrEqual(3)

  const overlaps = []
  for (const bar of selectionBoxes) {
    for (const item of itemBoxes) {
      if (
        Math.max(bar.x, item.x) <
          Math.min(bar.x + bar.width, item.x + item.width) &&
        Math.max(bar.y, item.y) <
          Math.min(bar.y + bar.height, item.y + item.height)
      ) {
        overlaps.push({ bar, item })
      }
    }
  }
  expect(overlaps).toEqual([])
}

async function scrollTo(page: Page, fraction: number) {
  await page.evaluate(async (fraction) => {
    window.scrollTo(
      0,
      fraction * (document.documentElement.scrollHeight - innerHeight),
    )
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    )
  }, fraction)
}

async function checkScrollPositions(page: Page, listItems: Locator) {
  for (const fraction of [0, 0.5, 1]) {
    await scrollTo(page, fraction)
    await expectNothingCoversList(page, listItems)
  }
}

async function expectBarAfterList(bar: Locator, listItems: Locator) {
  const barBox = await bar.boundingBox()
  const lastItemBox = await listItems.last().boundingBox()
  expect(barBox).not.toBeNull()
  expect(lastItemBox).not.toBeNull()
  expect(barBox!.y).toBeGreaterThanOrEqual(lastItemBox!.y + lastItemBox!.height)
}

test('Ablage: der Korb scrollt mit und verdeckt keine Briefe', async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, 'nur Handy-Breite')
  await signIn(page, testAccounts.startseite)
  await page.goto('/ablage')
  // Reuse the sender with a long, unpaginated list from zahlungen.spec.ts.
  await filterFilingBySender(page, viewSenders('mobile').jump)
  const listItems = filingRows(page)
  await expect(listItems).toHaveCount(15)
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollHeight > innerHeight * 1.5,
      ),
    )
    .toBe(true)
  await checkScrollPositions(page, listItems)

  await listItems.first().getByRole('checkbox').check()
  const basket = await openFilingBasket(page)
  await expect(basket.getByRole('link')).toHaveCount(1)
  await checkScrollPositions(page, listItems)
  await expect(basket).not.toBeInViewport()
  const basketBox = await basket.boundingBox()
  const firstItem = await listItems.first().boundingBox()
  expect(basketBox).not.toBeNull()
  expect(firstItem).not.toBeNull()
  expect(basketBox!.y + basketBox!.height).toBeLessThanOrEqual(firstItem!.y)
})

test('Zu erledigen: die Auswahl-Leiste liegt nach dem Scrollen nicht über der Liste', async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, 'nur Handy-Breite')
  await signIn(page, testAccounts.startseite)
  // Keep the seeded agenda short enough to measure its rows at each position.
  await page.goto('/zu-erledigen?von=2026-01-01&bis=2026-02-28')
  const listItems = page
    .getByRole('region', { name: 'Zahlungen', exact: true })
    .getByRole('listitem')
  const firstPayment = listItems
    .getByRole('checkbox', { name: /^Auswählen:/u })
    .first()
  await expect(firstPayment).toBeVisible()
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollHeight > innerHeight * 1.5,
      ),
    )
    .toBe(true)
  await checkScrollPositions(page, listItems)

  await firstPayment.check()
  const bottomBar = page.getByRole('group', { name: 'Ausgewählte Zahlungen' })
  await scrollTo(page, 1)
  // The deferred section can extend beyond the end of the open payments list.
  await bottomBar.scrollIntoViewIfNeeded()
  await expect(bottomBar).toBeInViewport()
  await expect(page.getByRole('group', { name: 'Auswahl' })).toContainText(
    '1 Zahlung ausgewählt,',
  )
  await checkScrollPositions(page, listItems)
  await expectBarAfterList(bottomBar, listItems)
})

test('Die Ablage hat keine schwebenden Leisten und das Regal scrollt mit der Seite', async ({
  page,
}) => {
  await signIn(page, testAccounts.startseite)
  await page.goto('/ablage')
  const shelf = await openShelf(page)
  const spine = shelf.getByRole('link', {
    name: 'Faltpläne chromium, 2 Briefe',
    exact: true,
  })
  await expect(spine).toBeVisible()

  const positioned = await page
    .getByRole('main')
    .evaluate((main) =>
      [main, ...main.querySelectorAll('*')]
        .filter((element) =>
          ['sticky', 'fixed'].includes(getComputedStyle(element).position),
        )
        .map((element) => element.tagName),
    )
  expect(positioned).toEqual([])
  const scrollAreas = await shelf.evaluate((aside) =>
    [aside, ...aside.querySelectorAll('*')]
      .filter((element) =>
        ['auto', 'scroll'].includes(getComputedStyle(element).overflowY),
      )
      .map((element) => element.tagName),
  )
  expect(scrollAreas).toEqual([])
  await spine.scrollIntoViewIfNeeded()
  await expect(spine).toBeInViewport()
  await scrollTo(page, 1)
  await expect(spine).not.toBeInViewport()
})
