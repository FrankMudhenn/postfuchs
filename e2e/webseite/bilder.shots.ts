import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Locator, Page } from '@playwright/test'
import sharp from 'sharp'
import { webseiteAccount, webseiteTime } from '../seed/webseite.mjs'
import { expect, test } from '../support/fixtures'
import { signIn } from '../support/session'

// Takes the pictures for the project website (site/bilder/fotos/) from the
// app with the invented household of e2e/seed/webseite.mjs. Each picture is
// written as WebP; run `npm run site:shots` and look at every picture before
// committing it.
const target = fileURLToPath(
  new URL('../../site/bilder/fotos/', import.meta.url),
)
mkdirSync(target, { recursive: true })

test.describe.configure({ mode: 'serial' })

/** Saves the page from the top down to `height` CSS pixels, or one element. */
async function save(
  page: Page,
  name: string,
  {
    height,
    element,
    top,
  }: { height?: number; element?: Locator; top?: Locator } = {},
) {
  // Keep the mouse off any hover state and let every picture finish loading.
  await page.mouse.move(0, 0)
  await page.evaluate(() => document.fonts.ready)
  for (const image of await page.locator('img:visible').all()) {
    await image.scrollIntoViewIfNeeded()
    await expect
      .poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBeGreaterThan(0)
  }
  await page.evaluate(() => window.scrollTo(0, 0))
  // On the phone, start the picture at this element instead of the top.
  if (top)
    await top.evaluate((node) =>
      node.scrollIntoView({ block: 'start', behavior: 'instant' }),
    )
  const width = page.viewportSize()?.width ?? 1280
  const png = element
    ? await element.screenshot({ animations: 'disabled' })
    : await page.screenshot({
        animations: 'disabled',
        fullPage: height !== undefined,
        ...(height && { clip: { x: 0, y: 0, width, height } }),
      })
  await sharp(png).webp({ quality: 82 }).toFile(`${target}${name}.webp`)
}

/**
 * Shows the letter next to the cards. A browser without a window draws no
 * PDF in the embedded viewer, so for the picture the viewer is replaced by
 * the page image of the same letter that the server makes for the preview.
 */
async function showLetterPage(page: Page) {
  const viewer = page.locator('iframe[title^="PDF: "]')
  await expect(viewer).toBeVisible()
  const pdf = await viewer.getAttribute('src')
  if (!pdf?.endsWith('/pdf')) throw new Error(`Unerwartete PDF-Adresse: ${pdf}`)
  await viewer.evaluate(
    (node, url) => {
      const image = document.createElement('img')
      image.src = url
      image.alt = ''
      image.className = node.className
      image.style.height = 'auto'
      node.replaceWith(image)
    },
    pdf.replace(/\/pdf$/u, '/pages/1'),
  )
}

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date(webseiteTime))
  // The test server has no AI key on purpose (it never reaches a provider).
  // The pictures show a household that has entered one, so the settings
  // answer says so instead of showing the notice "Schlüssel fehlt".
  await page.route(
    (url) => url.pathname === '/api/settings/ai',
    async (route) => {
      if (route.request().method() !== 'GET') return route.fallback()
      const response = await route.fetch()
      const settings = await response.json()
      for (const provider of Object.values(settings.providers) as {
        keySource: string | null
        keyHint: string | null
      }[]) {
        provider.keySource = 'settings'
        provider.keyHint = 'x7Qa'
      }
      settings.analysisReady = true
      await route.fulfill({ response, json: settings })
    },
  )
  await signIn(page, webseiteAccount)
})

test('Zu erledigen', async ({ page }, { project }) => {
  test.skip(project.name !== 'rechner')
  await page.goto('/zu-erledigen')
  await expect(
    page.getByRole('link', { name: /Funkwerk Mobil/u }).first(),
  ).toBeVisible()
  await save(page, 'zu-erledigen', { height: 900 })
})

test('Zahlung mit GiroCode', async ({ page }, { project }) => {
  test.skip(project.name !== 'rechner')
  await page.goto('/zu-erledigen')
  await page
    .getByRole('link', { name: /Stadtwerke Musterstadt/u })
    .first()
    .click()
  await expect(
    page
      .getByRole('region', { name: 'GiroCode' })
      .getByRole('img', { name: 'GiroCode für die Banking-App' }),
  ).toBeVisible()
  await showLetterPage(page)
  await save(page, 'girocode', { height: 1380 })
})

test('Ablage mit Korb', async ({ page }, { project }) => {
  test.skip(project.name !== 'rechner')
  await page.goto('/ablage')
  for (const sender of ['Stadt Musterstadt', 'Musterversicherung AG']) {
    await page
      .getByRole('listitem')
      .filter({ hasText: sender })
      .getByRole('checkbox')
      .first()
      .check()
  }
  await expect(page.getByText(/Im Korb: 2 Briefe/u)).toBeVisible()
  await save(page, 'ablage', { height: 1100 })
})

test('Brief mit Vorschau', async ({ page }, { project }) => {
  test.skip(project.name !== 'rechner')
  await page.goto('/ablage')
  await page
    .getByRole('listitem')
    .filter({ hasText: 'Jahresabrechnung Strom 2026' })
    .getByRole('link')
    .first()
    .click()
  await expect(
    page.getByRole('heading', { level: 1, name: /Stadtwerke Musterstadt/u }),
  ).toBeVisible()
  await showLetterPage(page)
  await save(page, 'brief', { height: 1100 })
})

test('Verträge', async ({ page }, { project }) => {
  test.skip(project.name !== 'rechner')
  await page.goto('/vertraege')
  await expect(page.getByText('Hausratversicherung').first()).toBeVisible()
  await save(page, 'vertraege', { height: 800 })
})

test('Absender', async ({ page }, { project }) => {
  test.skip(project.name !== 'rechner')
  await page.goto('/absender')
  await page
    .getByRole('link', { name: /Stadtwerke Musterstadt/u })
    .first()
    .click()
  await expect(page.getByText('Abschlag Strom Oktober').first()).toBeVisible()
  await save(page, 'absender', { height: 1000 })
})

test('Scanner', async ({ page }, { project }) => {
  test.skip(project.name !== 'rechner')
  await page.goto('/einstellungen/scanner')
  const form = page.getByRole('group').filter({
    has: page.getByRole('button', { name: 'Scanner-Konto anlegen' }),
  })
  await form.getByLabel('Benutzername').fill('scanner-flur')
  await form.getByRole('button', { name: 'Passwort erzeugen' }).click()
  await form.getByRole('button', { name: 'Scanner-Konto anlegen' }).click()
  const saved = page.getByText(
    'Gespeichert: Scanner-Konto „scanner-flur“ angelegt.',
  )
  await expect(saved).toBeVisible()
  await expect(saved).toBeHidden({ timeout: 15_000 })
  // Only the accounts: the connection data next to them would show the
  // address and port of this test server.
  await save(page, 'scanner', {
    element: page
      .getByText('Scanner-Konten', { exact: true })
      .locator('xpath=ancestor::*[@data-slot="card"][1]'),
  })
})

test('Handy: Zu erledigen', async ({ page }, { project }) => {
  test.skip(project.name !== 'handy')
  await page.goto('/zu-erledigen')
  await expect(
    page.getByRole('link', { name: /Funkwerk Mobil/u }).first(),
  ).toBeVisible()
  await save(page, 'handy', {
    top: page.getByText('Alle sichtbaren auswählen'),
  })
})
