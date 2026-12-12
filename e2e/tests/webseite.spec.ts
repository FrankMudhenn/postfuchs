import { sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { expectNoHorizontalOverflow } from '../support/session'

// The project website (site/) is a plain folder of files. Opened in the
// browser, it may only load files from that folder: no fonts, scripts,
// counters or pictures from other servers. Playwright's Firefox does
// not report requests for file:// pages, so the test serves the folder under
// a project path on a host of its own (.invalid never resolves). This also
// checks that links work when the site is not at the server root.
const folder = fileURLToPath(new URL('../../site/', import.meta.url))
const site = new URL('http://postfuchs-webseite.invalid/postfuchs/')

async function serveWebsite(page: Page) {
  const requests: string[] = []
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    requests.push(url.href)
    if (!url.href.startsWith(site.href)) return route.abort()
    const pathname = url.pathname.endsWith('/')
      ? `${url.pathname}index.html`
      : url.pathname
    const path = pathname.slice(site.pathname.length)
    const file = fileURLToPath(new URL(`./${path}`, pathToFileURL(folder)))
    if (!file.startsWith(folder.endsWith(sep) ? folder : folder + sep))
      return route.abort()
    return route.fulfill({ path: file })
  })
  return requests
}

for (const { path, heading, codeLink } of [
  { path: 'index.html', heading: /Briefpost/u, codeLink: 'Code auf GitHub' },
  {
    path: 'en/index.html',
    heading: 'Finally, get on top of your letters',
    codeLink: 'Code on GitHub',
  },
]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`Webseite lädt nur eigene Dateien (${path}, ${colorScheme})`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme })
      const requests = await serveWebsite(page)

      await page.goto(new URL(path, site).href)
      await expect(
        page.getByRole('heading', { level: 1, name: heading, exact: true }),
      ).toBeVisible()
      // Pictures further down load late: scroll through the whole page.
      await page.evaluate(async () => {
        for (let y = 0; y < document.body.scrollHeight; y += 400) {
          window.scrollTo(0, y)
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
      })
      for (const image of await page.getByRole('img').all()) {
        await image.scrollIntoViewIfNeeded()
        await expect
          .poll(() =>
            image.evaluate((img: HTMLImageElement) => img.naturalWidth),
          )
          .toBeGreaterThan(0)
      }

      // The page, its icon and at least the banner and eight screenshots.
      expect(requests.length).toBeGreaterThanOrEqual(10)
      expect(requests.filter((url) => !url.startsWith(site.href))).toEqual([])
      expect(requests).toContain(new URL('style.css', site).href)
      const code = page.getByRole('link', { name: codeLink, exact: true })
      await expect(code).toHaveAttribute(
        'href',
        'https://github.com/FrankMudhenn/postfuchs',
      )
      await expect(code).toHaveCSS(
        'color',
        colorScheme === 'light' ? 'rgb(164, 61, 8)' : 'rgb(189, 147, 249)',
      )
      await expectNoHorizontalOverflow(page)
    })
  }

  test(`Bild vergrößern und an derselben Stelle weiterlesen (${path})`, async ({
    page,
  }, testInfo) => {
    await serveWebsite(page)
    const url = new URL(path, site).href
    await page.goto(url)
    const english = path.startsWith('en/')
    const preview = page.getByRole('button', {
      name: english ? /scanner account/u : /Scanner-Konten/u,
    })
    const dialog = page.getByRole('dialog', {
      name: english ? /set up the scanner/u : /Den Scanner richtest/u,
    })
    await preview.scrollIntoViewIfNeeded()
    const scrollY = await page.evaluate(() => window.scrollY)
    await preview.click()
    await expect(dialog).toBeVisible()
    await expect(page).toHaveURL(url)
    await expect(dialog).toBeInViewport({ ratio: 0.99 })
    const photo = dialog.locator('img')
    const naturalWidth = await photo.evaluate(async (img: HTMLImageElement) => {
      await img.decode()
      return img.naturalWidth
    })
    const size = await photo.boundingBox()
    expect(size!.width).toBeGreaterThan((await preview.boundingBox())!.width)
    expect(size!.x).toBeGreaterThan(0)
    expect(size!.y).toBeGreaterThan(0)
    await page.screenshot({ path: testInfo.outputPath('preview.png') })
    const original = dialog.getByRole('checkbox', {
      name: english ? 'Actual size' : 'Originalgröße',
    })
    await original.check()
    expect((await photo.boundingBox())!.width).toBe(naturalWidth)
    await page.screenshot({ path: testInfo.outputPath('actual-size.png') })
    await original.uncheck()
    const close = dialog.getByRole('button', {
      name: english ? 'Close' : 'Schließen',
    })
    await close.click()
    await expect(dialog).toBeHidden()
    await expect(preview).toBeFocused()

    await page.keyboard.press('Enter')
    await expect(dialog).toBeVisible()
    await expect(original).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(close).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(preview).toBeFocused()
    await preview.click()
    await page.mouse.click(2, 2)
    await expect(dialog).toBeHidden()
    await expect(page).toHaveURL(url)
    expect(await page.evaluate(() => window.scrollY)).toBe(scrollY)
  })
}

test('Auch im Querformat wird das Handyfoto größer als die Vorschau', async ({
  page,
}, testInfo) => {
  await serveWebsite(page)
  await page.setViewportSize({ width: 812, height: 375 })
  await page.goto(site.href)
  const preview = page.getByRole('button', { name: /auf dem Handy/u })
  const width = (await preview.boundingBox())!.width
  await preview.click()
  const dialog = page.getByRole('dialog', { name: /am Handy/u })
  await expect(dialog).toBeInViewport({ ratio: 0.99 })
  const photo = dialog.locator('img')
  await photo.evaluate((img: HTMLImageElement) => img.decode())
  expect((await photo.boundingBox())!.width).toBeGreaterThan(width)
  await expect(
    dialog.getByRole('button', { name: 'Schließen' }),
  ).toBeInViewport()
  await page.screenshot({ path: testInfo.outputPath('landscape.png') })
})

test('Webseite wechselt von Deutsch zu Englisch und zurück', async ({
  page,
}) => {
  await serveWebsite(page)
  await page.goto(site.href)

  await page.getByRole('link', { name: 'English', exact: true }).click()
  await expect(page).toHaveURL(new URL('en/', site).href)
  await expect(
    page.getByRole('heading', {
      level: 1,
      name: 'Finally, get on top of your letters',
      exact: true,
    }),
  ).toBeVisible()

  await page.getByRole('link', { name: 'Deutsch', exact: true }).click()
  await expect(page).toHaveURL(site.href)
  await expect(
    page.getByRole('heading', { level: 1, name: /Briefpost/u }),
  ).toBeVisible()
})
