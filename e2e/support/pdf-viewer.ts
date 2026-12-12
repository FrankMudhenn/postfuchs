import type { Page } from '@playwright/test'
import { expect } from './fixtures'

/**
 * The PDF viewer next to the cards holds a whole A4 page upright at its
 * width: 297 / 210 of the width plus 80 px for the viewer's toolbar, never
 * lower than 80 % of the window.
 */
export async function expectWholePdfPage(page: Page) {
  const viewer = page.getByTitle(/^PDF: /u)
  await expect(viewer).toBeVisible()
  const box = await viewer.boundingBox()
  const window = page.viewportSize()
  if (!box || !window) throw new Error('Die PDF-Vorschau ist nicht sichtbar.')
  expect(box.height).toBeGreaterThanOrEqual(box.width * 1.41)
  expect(
    Math.abs(
      box.height - Math.max(window.height * 0.8, box.width * 1.415 + 80),
    ),
  ).toBeLessThanOrEqual(1)
}
