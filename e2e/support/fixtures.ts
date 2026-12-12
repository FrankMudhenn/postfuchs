import { expect, test as base, type BrowserContext } from '@playwright/test'
import { watchBrowserErrors } from './browser-errors'

type Network = ReturnType<typeof watchBrowserErrors>['network']

// Route handlers still running when a test ends would fail with "Test ended."
// once the context closes (e.g. a route.fetch for a background refetch).
async function checkContext<T>(
  context: BrowserContext,
  run: (network: Network) => Promise<T>,
) {
  const monitor = watchBrowserErrors(context)
  try {
    return await run(monitor.network)
  } finally {
    try {
      await Promise.all(
        [...context.pages(), context].map((owner) =>
          owner.unrouteAll({ behavior: 'ignoreErrors' }),
        ),
      )
    } finally {
      expect(monitor.stop(), 'Fehler im Browser während des Tests').toEqual([])
    }
  }
}

// For worker sign-in and service worker tests that own their browser context.
export async function withCheckedContext<T>(
  context: BrowserContext,
  run: (network: Network) => Promise<T>,
) {
  try {
    return await checkContext(context, run)
  } finally {
    await context.close()
  }
}

export const test = base.extend<{ network: Network }>({
  network: [
    async ({ context }, use) => {
      await checkContext(context, use)
    },
    { auto: true },
  ],
})

export { expect }
