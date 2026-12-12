import { expect, test } from '../support/fixtures'

type ManifestIcon = {
  src: string
  sizes: string
  purpose?: string
}

test.skip(
  ({ browserName }) => browserName !== 'firefox',
  'Die Prüfung läuft einmal, in Firefox wie in der CI.',
)

test('Das App-Manifest und die App-Symbole sind verfügbar', async ({
  page,
}) => {
  await page.goto('/')
  const manifestLink = page.locator('link[rel~="manifest"]')
  await expect(manifestLink).toHaveAttribute('href', /.+/)
  const manifestUrl = await manifestLink.evaluate(
    (link: HTMLLinkElement) => link.href,
  )
  const response = await page.request.get(manifestUrl)
  expect(response.status()).toBe(200)
  expect(response.headers()['content-type']).toMatch(
    /^application\/(?:manifest\+)?json(?:;|$)/i,
  )

  const manifest = await response.json()
  expect(manifest).toMatchObject({
    name: 'PostFuchs',
    short_name: 'PostFuchs',
    lang: 'de',
    start_url: '/',
    display: 'standalone',
    icons: expect.any(Array),
  })

  const icons: ManifestIcon[] = manifest.icons
  const regularSizes = icons
    .filter(({ purpose = 'any' }) => purpose.split(/\s+/).includes('any'))
    .flatMap(({ sizes }) => sizes.split(/\s+/))
  expect(regularSizes).toEqual(expect.arrayContaining(['192x192', '512x512']))
  expect(
    icons.some(({ purpose }) => purpose?.split(/\s+/).includes('maskable')),
  ).toBe(true)

  for (const { src } of icons) {
    expect(src).toBeTruthy()
    const icon = await page.request.get(new URL(src, response.url()).href)
    expect(icon.status()).toBe(200)
    expect(icon.headers()['content-type']).toMatch(/^image\/png(?:;|$)/i)
  }
})
