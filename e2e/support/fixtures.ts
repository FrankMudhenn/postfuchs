import { expect, test as base } from '@playwright/test'

// Shared entry point for all browser tests: import `test` and `expect` from here.
// Every test automatically fails if the page throws an uncaught error or logs a
// console error. Tests that expect such an error can opt out with
// `test.use({ failOnPageErrors: false })`.
//
// Route handlers still running when a test ends would fail with "Test ended."
// once the context closes (e.g. a route.fetch for a background refetch) and
// fail the test after all its steps passed. So every test drops its routes
// first and lets Playwright ignore errors of handlers still in flight.
export const test = base.extend<{
  failOnPageErrors: boolean
  pageErrors: void
  routesInFlight: void
}>({
  routesInFlight: [
    async ({ page, context }, use) => {
      await use()
      await page.unrouteAll({ behavior: 'ignoreErrors' })
      await context.unrouteAll({ behavior: 'ignoreErrors' })
    },
    { auto: true },
  ],
  failOnPageErrors: [true, { option: true }],
  pageErrors: [
    async ({ page, failOnPageErrors }, use) => {
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      page.on('console', (message) => {
        if (message.type() === 'error') errors.push(message.text())
      })
      await use()
      if (failOnPageErrors) {
        expect(errors, 'Fehler im Browser während des Tests').toEqual([])
      }
    },
    { auto: true },
  ],
})

export { expect }
