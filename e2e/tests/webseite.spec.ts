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

for (const language of ['de', 'en']) {
  test(
    'Seitenränder und Bildvorschau in Firefox – ' + language,
    async ({ page, browser }, info) => {
      test.setTimeout(150_000)
      await serveWebsite(page)
      const screens = [
        { width: 320, height: 740, side: 16 },
        { width: 390, height: 844, side: 16 },
        { width: 768, height: 1024, side: 96 },
        { width: 1024, height: 768, side: 160 },
        { width: 1152, height: 864, side: 192 },
        { width: 1280, height: 800, side: 213.33 },
        { width: 1536, height: 768, side: 256 },
        { width: 1920, height: 960, side: 320 },
        { width: 1920, height: 1080, side: 320 },
        { width: 2560, height: 1080, side: 426.67 },
        { width: 3840, height: 2160, side: 640 },
      ]
      for (const { width, height, side } of screens) {
        await page.setViewportSize({ width, height })
        const schemes: ('light' | 'dark')[] =
          height === 960 ? ['light', 'dark'] : ['light']
        for (const colorScheme of schemes) {
          await page.emulateMedia({ colorScheme })
          await page.goto(new URL(language === 'de' ? '' : 'en/', site).href)
          await page
            .locator('.banner img')
            .evaluate((img: HTMLImageElement) => img.decode())
          await page.evaluate(async () => {
            await document.fonts.ready
            window.scrollTo(0, 0)
          })
          const boxes = await page.locator('.wrap').evaluateAll((elements) =>
            elements.map((el) => {
              const box = el.getBoundingClientRect()
              return {
                left: box.left,
                right: document.documentElement.clientWidth - box.right,
                width: box.width,
              }
            }),
          )
          await expectNoHorizontalOverflow(page)
          expect(boxes.length).toBeGreaterThan(1)
          for (const box of boxes) {
            expect(Math.abs(box.left - side)).toBeLessThan(1)
            expect(Math.abs(box.right - side)).toBeLessThan(1)
          }
          const prefix = [
            'firefox',
            'zweidrittel',
            language,
            width + 'x' + height,
            colorScheme,
          ].join('-')
          console.log(
            'SEITENRAND Firefox ' +
              browser.version() +
              ' ' +
              prefix +
              ' ' +
              JSON.stringify(boxes[0]),
          )
          if (width === 1920) {
            expect(boxes[0].width).toBeCloseTo(1280)
            await expect(page.locator('.feature .text p').first()).toHaveCSS(
              'font-size',
              '22px',
            )
            await expect(page.locator('h1')).toHaveCSS('font-size', '52px')
            const first = await page
              .locator('.feature .text p')
              .first()
              .boundingBox()
            expect(first!.y + 35).toBeLessThan(height)
          }
          if ([390, 1024, 1280, 1920].includes(width)) {
            await page.screenshot({
              path: info.outputPath(prefix + '-start.png'),
            })
            await page
              .locator('.feature')
              .first()
              .evaluate((el) => el.scrollIntoView({ block: 'start' }))
            await page
              .locator('.feature .zoom img')
              .first()
              .evaluate((img: HTMLImageElement) => img.decode())
            await page.screenshot({
              path: info.outputPath(prefix + '-funktion.png'),
            })
          }
          if (width === 320 || width === 3840) {
            for (const button of await page.locator('.shot .zoom').all()) {
              await button.scrollIntoViewIfNeeded()
              const thumb = await button.locator('img').boundingBox()
              await button.click()
              const dialog = page.getByRole('dialog')
              await expect(dialog).toBeVisible()
              const image = dialog.locator('img')
              await image.evaluate((img: HTMLImageElement) => img.decode())
              expect(
                (await image.boundingBox())!.width,
                (await button.getAttribute('commandfor')) ?? '',
              ).toBeGreaterThan(thumb!.width)
              await expect(dialog.getByRole('button')).toBeInViewport()
              await page.keyboard.press('Escape')
              await expect(dialog).toBeHidden()
            }
          }
        }
      }
    },
  )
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
  }) => {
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
    await photo.evaluate((img: HTMLImageElement) => img.decode())
    const size = await photo.boundingBox()
    expect(size!.width).toBeGreaterThan((await preview.boundingBox())!.width)
    expect(size!.x).toBeGreaterThan(0)
    expect(size!.y).toBeGreaterThan(0)
    const original = dialog.getByRole('checkbox', {
      name: english ? 'Actual size' : 'Originalgröße',
    })
    await original.check()
    expect((await photo.boundingBox())!.width).toBe(1228)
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
}) => {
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
