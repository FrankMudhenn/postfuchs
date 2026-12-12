import type { Page } from '@playwright/test'
import { expect } from './fixtures'

export async function openShelf(page: Page) {
  const shelf = page.getByRole('complementary', { name: 'Regal', exact: true })
  await expect(shelf).toBeVisible()
  const toggle = shelf.getByRole('button', { name: /^Regal:/u })
  if (
    (await toggle.isVisible()) &&
    (await toggle.getAttribute('aria-expanded')) === 'false'
  )
    await toggle.click()
  return shelf
}

export async function openFilingBasket(page: Page) {
  const basket = page.getByRole('region', { name: 'Korb', exact: true })
  const toggle = page.getByRole('button', { name: /^Korb: /u })
  await expect(basket.or(toggle).first()).toBeVisible()
  if (
    (await toggle.isVisible()) &&
    (await toggle.getAttribute('aria-expanded')) === 'false'
  )
    await toggle.click()
  return basket
}

export async function openFilingFilters(page: Page) {
  const filters = page.getByRole('search')
  const toggle = filters.getByRole('button', { name: /^Filter(?: \(\d+\))?$/u })
  await expect(toggle).toBeVisible()
  if ((await toggle.getAttribute('aria-expanded')) === 'false')
    await toggle.click()
  return filters
}

export async function filterFilingBySender(
  page: Page,
  name: string,
  query = name,
) {
  const filters = await openFilingFilters(page)
  await filters
    .getByRole('combobox', { name: 'Absender', exact: true })
    .fill(query)
  await filters
    .getByRole('listbox', { name: 'Absender', exact: true })
    .getByRole('option', { name, exact: true })
    .click()
  await expect(page).toHaveURL(/[?&]absender=\d+(?:&|$)/u)
  await expect(
    filters.getByText(`Absender: ${name}`, { exact: true }),
  ).toBeVisible()
  await filingListSettled(page)
}

/**
 * After a filter change the previous letters stay on screen, locked, until
 * the new list arrives.
 */
export async function filingListSettled(page: Page) {
  await expect(
    page
      .getByRole('region', { name: 'Briefe', exact: true })
      .locator('[aria-busy="true"]'),
  ).toHaveCount(0)
}

export async function filterByTag(page: Page, name: string) {
  const filters = await openFilingFilters(page)
  await filters
    .getByRole('combobox', { name: 'Schlagwort', exact: true })
    .fill(name)
  await filters
    .getByRole('listbox', { name: 'Schlagwort', exact: true })
    .getByRole('option', { name, exact: true })
    .click()
  await expect(
    filters.getByText(`Schlagwort: ${name}`, { exact: true }),
  ).toBeVisible()
  await filingListSettled(page)
}

export function filingRows(page: Page) {
  return page
    .getByRole('region', { name: 'Briefe', exact: true })
    .getByRole('listitem')
    .filter({ has: page.getByRole('button', { name: /^Zuordnen:/u }) })
}

export async function filterFilingBySenderInEnglish(page: Page, name: string) {
  const filters = page.getByRole('search')
  const toggle = filters.getByRole('button', {
    name: /^Filters(?: \(\d+\))?$/u,
  })
  await expect(toggle).toBeVisible()
  if ((await toggle.getAttribute('aria-expanded')) === 'false')
    await toggle.click()

  await filters
    .getByRole('combobox', { name: 'Sender', exact: true })
    .fill(name)
  await filters
    .getByRole('listbox', { name: 'Sender', exact: true })
    .getByRole('option', { name, exact: true })
    .click()
  await expect(page).toHaveURL(/[?&]absender=\d+(?:&|$)/u)
  await expect(
    filters.getByText(`Sender: ${name}`, { exact: true }),
  ).toBeVisible()
  await expect(
    page
      .getByRole('region', { name: 'Letters', exact: true })
      .locator('[aria-busy="true"]'),
  ).toHaveCount(0)
}
