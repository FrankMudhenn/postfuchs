import type { Page } from '@playwright/test'
import { testAccounts } from '../seed/konten.mjs'
import { expect, test } from '../support/fixtures'
import { signIn } from '../support/session'

test.use({ serviceWorkers: 'block' })

async function installWorkerStandIn(page: Page, hasInstallingWorker = true) {
  await page.addInitScript((hasInstallingWorker) => {
    const oldWorker = { state: 'activated' }
    const installing = Object.assign(new EventTarget(), {
      state: 'installing',
    })
    const registration = {
      active: oldWorker,
      installing: hasInstallingWorker ? installing : null,
      waiting: null,
      async update() {
        document.documentElement.dataset.workerUpdateStarted = 'true'
      },
    }
    const container = Object.assign(new EventTarget(), {
      controller: oldWorker,
      getRegistration: async () => registration,
      register: async () => registration,
    })
    Object.defineProperty(navigator, 'serviceWorker', { value: container })
    window.addEventListener('worker-rejected', () => {
      installing.state = 'redundant'
      installing.dispatchEvent(new Event('statechange'))
    })
    window.addEventListener('worker-took-over', () => {
      container.controller = { state: 'activated' }
      registration.active = container.controller
      container.dispatchEvent(new Event('controllerchange'))
    })
  }, hasInstallingWorker)
}

test('Ein bereits übernommener Service Worker erlaubt den Neustart beim ersten Versionsheader', async ({
  page,
}) => {
  await signIn(page, testAccounts.startseite)
  await installWorkerStandIn(page, false)
  let replyWithNewBuild!: () => void
  const takeover = new Promise<void>((resolve) => {
    replyWithNewBuild = resolve
  })
  let requests = 0
  await page.route('**/api/contracts', async (route) => {
    const response = await route.fetch()
    if (++requests !== 1) return route.fulfill({ response })
    await takeover
    await route.fulfill({
      response,
      headers: {
        ...response.headers(),
        'x-postfuchs-build': 'test-neue-oberflaeche',
      },
    })
  })
  await page.goto('/vertraege')
  let reloads = 0
  page.on('load', () => reloads++)
  await page.evaluate(() => window.dispatchEvent(new Event('worker-took-over')))
  replyWithNewBuild()
  await expect.poll(() => reloads).toBe(1)
})

for (const interrupted of ['verworfen', 'zu langsam'] as const) {
  test(`Der automatische Neustart wartet, wenn der neue Dienst ${interrupted} ist`, async ({
    page,
  }) => {
    await signIn(page, testAccounts.startseite)
    await installWorkerStandIn(page)
    if (interrupted === 'zu langsam') await page.clock.install()
    await page.route('**/api/contracts', async (route) => {
      const response = await route.fetch()
      await route.fulfill({
        response,
        headers: {
          ...response.headers(),
          'x-postfuchs-build': 'test-neue-oberflaeche',
        },
      })
    })
    await page.goto('/vertraege')
    let reloads = 0
    page.on('load', () => reloads++)
    await expect(page.locator('html')).toHaveAttribute(
      'data-worker-update-started',
      'true',
    )
    if (interrupted === 'zu langsam') await page.clock.fastForward(10_000)
    else
      await page.evaluate(() =>
        window.dispatchEvent(new Event('worker-rejected')),
      )

    await expect(
      page.getByRole('alert').filter({ hasText: 'Neue Version verfügbar' }),
    ).toBeVisible()
    expect(reloads).toBe(0)

    await page.evaluate(() =>
      window.dispatchEvent(new Event('worker-took-over')),
    )
    await expect.poll(() => reloads).toBe(1)
  })
}
