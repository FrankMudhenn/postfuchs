import { sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { expectNoHorizontalOverflow } from '../support/session'

// The project website (site/) is a plain folder of files. Opened in the
// browser, it may only load files from that folder: no fonts, scripts,
// counters or pictures from other servers. Playwright's Firefox does
// not report requests for file:// pages, so the test serves the folder under
// an address of its own (.invalid never resolves) and sees every request.
const folder = fileURLToPath(new URL('../../site/', import.meta.url))
const origin = 'http://postfuchs-webseite.invalid'

async function serveWebsite(page: Page) {
  const requests: string[] = []
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    requests.push(url.href)
    if (url.origin !== origin) return route.abort()
    const pathname = url.pathname.endsWith('/')
      ? `${url.pathname}index.html`
      : url.pathname
    const file = fileURLToPath(new URL(`.${pathname}`, pathToFileURL(folder)))
    if (!file.startsWith(folder.endsWith(sep) ? folder : folder + sep))
      return route.abort()
    return route.fulfill({ path: file })
  })
  return requests
}

for (const { path, heading, codeLink } of [
  { path: '/index.html', heading: /Briefpost/u, codeLink: 'Code auf GitHub' },
  {
    path: '/en/index.html',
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

      await page.goto(`${origin}${path}`)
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
      expect(requests.filter((url) => !url.startsWith(`${origin}/`))).toEqual(
        [],
      )
      await expect(
        page.getByRole('link', { name: codeLink, exact: true }),
      ).toHaveAttribute('href', 'https://github.com/FrankMudhenn/postfuchs')
      await expectNoHorizontalOverflow(page)
    })
  }
}

test('Webseite wechselt von Deutsch zu Englisch und zurück', async ({
  page,
}) => {
  await serveWebsite(page)
  await page.goto(`${origin}/index.html`)

  await page.getByRole('link', { name: 'English', exact: true }).click()
  await expect(page).toHaveURL(/\/en\/$/u)
  await expect(
    page.getByRole('heading', {
      level: 1,
      name: 'Finally, get on top of your letters',
      exact: true,
    }),
  ).toBeVisible()

  await page.getByRole('link', { name: 'Deutsch', exact: true }).click()
  await expect(page).toHaveURL(`${origin}/`)
  await expect(
    page.getByRole('heading', { level: 1, name: /Briefpost/u }),
  ).toBeVisible()
})
