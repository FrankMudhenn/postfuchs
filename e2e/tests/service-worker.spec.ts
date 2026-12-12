import { expect, test } from '../support/fixtures'

// Issue #44: Firefox rejects the service worker registration when the page is
// left before it finishes. Unhandled, that showed up as a browser error in
// tests that reload or navigate right after loading. The race is likely only
// on a first visit, so each round opens a fresh context and collects the
// errors of its own page. These contexts use the view's browser engine, not
// its device settings; the engine is what matters here.
test('Schnelles Neuladen hinterlässt keine Fehler, und der Service Worker läuft danach', async ({
  browser,
  baseURL,
  locale,
  timezoneId,
}) => {
  for (let round = 1; round <= 3; round += 1) {
    const context = await browser.newContext({ baseURL, locale, timezoneId })
    try {
      const page = await context.newPage()
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      page.on('console', (message) => {
        if (message.type() === 'error') errors.push(message.text())
      })
      // goto and reload return on the load event, when the registration starts.
      await page.goto('/anmelden')
      await page.reload()
      await page.reload()
      const scope = await page.evaluate(
        async () => (await navigator.serviceWorker.ready).scope,
      )
      expect(scope).toBe(`${baseURL}/`)
      expect(errors, `Fehler im Browser in Runde ${round}`).toEqual([])
    } finally {
      await context.close()
    }
  }
})
