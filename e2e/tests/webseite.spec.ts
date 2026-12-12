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

async function serveWebsite(page: Page, directory = folder) {
  const requests: string[] = []
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    requests.push(url.href)
    if (!url.href.startsWith(site.href)) return route.abort()
    const pathname = url.pathname.endsWith('/')
      ? `${url.pathname}index.html`
      : url.pathname
    const path = pathname.slice(site.pathname.length)
    const file = fileURLToPath(new URL(`./${path}`, pathToFileURL(directory)))
    if (!file.startsWith(directory.endsWith(sep) ? directory : directory + sep))
      return route.abort()
    return route.fulfill({ path: file })
  })
  return requests
}

const previews = [
  {
    id: 'aktuell',
    directory: fileURLToPath(
      new URL('../.tmp/leseprobe-bisher/', import.meta.url),
    ),
  },
  {
    id: 'erster',
    directory: fileURLToPath(
      new URL('../.tmp/leseprobe-erster/', import.meta.url),
    ),
  },
  { id: 'kompakt', directory: folder },
]

for (const { id, directory } of previews) {
  test(
    'Firefox-Leseprobe – ' + id,
    async ({ page, browser, browserName }, info) => {
      test.skip(
        browserName !== 'firefox',
        'Die Vergleichsaufnahmen entstehen in Firefox.',
      )
      test.setTimeout(150_000)
      await serveWebsite(page, directory)
      const screens = [
        { width: 1920, height: 1080 },
        { width: 1920, height: 960 },
      ]
      if (id === 'kompakt') {
        screens.push(
          { width: 320, height: 740 },
          { width: 390, height: 844 },
          { width: 1280, height: 800 },
          { width: 1536, height: 768 },
          { width: 2560, height: 1080 },
        )
      }
      for (const language of ['de', 'en']) {
        const url = new URL(language === 'de' ? '' : 'en/', site).href
        for (const { width, height } of screens) {
          await page.setViewportSize({ width, height })
          const schemes: ('light' | 'dark')[] =
            height === 960 ? ['light', 'dark'] : ['light']
          for (const colorScheme of schemes) {
            await page.emulateMedia({ colorScheme })
            await page.goto(url)
            await page
              .locator('.banner img')
              .evaluate((img: HTMLImageElement) => img.decode())
            await page.evaluate(async () => {
              await document.fonts.ready
              window.scrollTo(0, 0)
            })
            const measured = await page.evaluate(() => {
              const text =
                document.querySelector<HTMLElement>('.feature .text p')!
              const heading = document.querySelector<HTMLElement>('h1')!
              return {
                width: innerWidth,
                height: innerHeight,
                scale: devicePixelRatio,
                text: parseFloat(getComputedStyle(text).fontSize),
                heading: parseFloat(getComputedStyle(heading).fontSize),
                firstLine: Math.round(text.getBoundingClientRect().top),
                lineHeight: parseFloat(getComputedStyle(text).lineHeight),
                content: Math.round(
                  document.querySelector('header.wrap')!.getBoundingClientRect()
                    .width,
                ),
              }
            })
            const prefix = [
              'firefox',
              id,
              language,
              width + 'x' + height,
              colorScheme,
            ].join('-')
            console.log(
              'FIREFOX ' +
                browser.version() +
                ' ' +
                prefix +
                ' ' +
                JSON.stringify(measured),
            )
            expect(measured.width).toBe(width)
            expect(measured.height).toBe(height)
            expect(measured.scale).toBe(1)
            await expectNoHorizontalOverflow(page)
            if (id === 'kompakt' && width === 1920) {
              expect(measured.text).toBeCloseTo(22)
              expect(measured.heading).toBeCloseTo(52)
              expect(measured.firstLine + measured.lineHeight).toBeLessThan(
                height,
              )
            }
            if (width === 1920 || width === 390) {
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
            if (id === 'kompakt' && (width === 320 || width === 2560)) {
              for (const button of await page.locator('.shot .zoom').all()) {
                await button.scrollIntoViewIfNeeded()
                const thumb = await button.locator('img').boundingBox()
                await button.click()
                const dialog = page.getByRole('dialog')
                await expect(dialog).toBeVisible()
                const image = dialog.locator('img')
                await image.evaluate((img: HTMLImageElement) => img.decode())
                const enlarged = await image.boundingBox()
                expect(
                  enlarged!.width,
                  (await button.getAttribute('commandfor')) ?? '',
                ).toBeGreaterThan(thumb!.width)
                await expect(dialog.getByRole('button')).toBeInViewport()
                await page.keyboard.press('Escape')
                await expect(dialog).toBeHidden()
              }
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
