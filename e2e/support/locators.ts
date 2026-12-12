import type { Locator, Page } from '@playwright/test'
import { expect } from './fixtures'

export function fact(scope: Page | Locator, label: string) {
  return scope
    .locator('dt', { hasText: label })
    .locator('xpath=following-sibling::dd[1]')
}

export async function filterBySender(page: Page, name: string) {
  const [senderId] = await page
    .getByRole('combobox', { name: 'Absender', exact: true })
    .selectOption({ label: name })
  expect(senderId).toMatch(/^\d+$/u)
  await expect
    .poll(() => new URL(page.url()).searchParams.get('absender'))
    .toBe(senderId)
}
