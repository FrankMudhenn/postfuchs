import type { BrowserContext } from '@playwright/test'
import { test as base, withCheckedContext } from './fixtures'
import { signIn } from './session'

type StorageState = Awaited<ReturnType<BrowserContext['storageState']>>

/** Signs in once per worker, then gives each test its own context with that session. */
export function signedInTest(
  accounts: Readonly<Partial<Record<string, string>>>,
  missingAccountMessage: string,
  baseURL?: string,
) {
  return base.extend<object, { signedInState: StorageState }>({
    signedInState: [
      async ({ browser }, use, { project }) => {
        const account = accounts[project.name]
        if (!account) throw new Error(missingAccountMessage)

        // The app follows the browser language; keep the suite's language.
        const context = await browser.newContext({
          baseURL: baseURL ?? project.use.baseURL,
          locale: project.use.locale,
          timezoneId: project.use.timezoneId,
        })
        const state = await withCheckedContext(context, async () => {
          const page = await context.newPage()
          await signIn(page, account)
          return context.storageState()
        })
        await use(state)
      },
      { scope: 'worker' },
    ],
    storageState: async ({ signedInState }, use) => use(signedInState),
  })
}
