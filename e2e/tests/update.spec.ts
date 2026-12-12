import { setTimeout as delay } from 'node:timers/promises'
import type { Page, Request } from '@playwright/test'
import { testAccounts } from '../seed/konten.mjs'
import { expect, test } from '../support/fixtures'
import { signIn } from '../support/session'

// Issue #102: the server was updated while an older page is open (or still
// kept by the service worker). The test server answers like a newer one: it
// names another build or sends a field this page does not know.

// page.route does not see requests that pass a service worker (Playwright's
// note on page.route, issue microsoft/playwright#1090). The service worker
// takes over the page shortly after signing in; from then on the page's
// requests could bypass the "newer server", and the page rightly saw no
// update (measured: no request routed, every answer with the real build).
// So no service worker here; updateServiceWorker is covered by unit tests
// (apps/web/src/lib/service-worker.test.tsx).
test.use({ serviceWorkers: 'block' })

const newBuild = 'neuere-fassung-2026-11-23'

/** Requests of each page that have not finished yet. */
const running = new WeakMap<Page, Set<Request>>()
test.beforeEach(({ page }) => {
  const requests = new Set<Request>()
  running.set(page, requests)
  page.on('request', (request) => requests.add(request))
  page.on('requestfinished', (request) => requests.delete(request))
  page.on('requestfailed', (request) => requests.delete(request))
})

/** From now on, every API answer names another build than this page has. */
async function serveNewerBuild(page: Page) {
  // The paths answered as the newer server, to tell in a failure whether the
  // page asked at all.
  const answered: string[] = []
  await page.route('**/api/**', async (route) => {
    answered.push(new URL(route.request().url()).pathname)
    try {
      const response = await route.fetch()
      await route.fulfill({
        response,
        headers: { ...response.headers(), 'x-postfuchs-build': newBuild },
      })
    } catch (error) {
      // A reload cancels the requests still running; only those may fail.
      if (!String(error).includes('disposed')) throw error
    }
  })
  return answered
}

/** Counts the page loads from now on (first visit, reloads). */
function countLoads(page: Page) {
  const loads = { count: 0 }
  page.on('load', () => {
    loads.count += 1
  })
  return loads
}

async function startsAnotherNavigation(page: Page) {
  const observer = new AbortController()
  const navigation = page
    .waitForRequest(
      (request) =>
        request.isNavigationRequest() && request.frame() === page.mainFrame(),
      { signal: observer.signal, timeout: 0 },
    )
    .then(() => true)
  try {
    const noNavigation = page.clock
      .runFor(12_000)
      .then(() => delay(2_000, false))
    return await Promise.race([navigation, noNavigation])
  } finally {
    observer.abort()
  }
}

test('Die Zeitprüfung erfasst ein Neuladen beim zweiten Vier-Sekunden-Intervall', async ({
  page,
}) => {
  await page.clock.install()
  await page.route('**/update-zeittest', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<title>Zeittest</title>',
    }),
  )
  await page.goto('/update-zeittest')
  await page.evaluate(() => {
    let checks = 0
    const interval = window.setInterval(() => {
      checks += 1
      if (checks === 2) {
        window.clearInterval(interval)
        window.location.reload()
      }
    }, 4_000)
  })
  expect(await startsAnotherNavigation(page)).toBe(true)
})

/**
 * Like an app brought back to the foreground: the page asks the server again.
 * First waits until no request of the page is running: TanStack Query joins
 * a query still in flight instead of asking again, and a request sent before
 * the test server turned "newer" brings the old build (measured: the signal
 * came while all queries started after signing in were still running).
 */
async function returnToApp(page: Page) {
  await expect
    .poll(() => running.get(page)?.size, {
      message: 'Die Seite hat noch laufende Anfragen.',
    })
    .toBe(0)
  // TanStack Query asks again only if the page counts as visible; set it
  // instead of relying on what the headless browser reports.
  await page
    .evaluate(() => {
      const as = (state: DocumentVisibilityState) =>
        Object.defineProperty(document, 'visibilityState', {
          configurable: true,
          get: () => state,
        })
      as('hidden')
      window.dispatchEvent(new Event('visibilitychange'))
      as('visible')
      window.dispatchEvent(new Event('visibilitychange'))
    })
    .catch((error: unknown) => {
      // A regular status request may already have met the newer server while
      // the test waited, and the page is reloading: the switch has begun.
      if (!String(error).includes('Execution context was destroyed'))
        throw error
    })
}

const newVersionNotice = (page: Page) =>
  page.getByRole('alert').filter({ hasText: 'Neue Version verfügbar' })

/** Both notices of this issue; other hints (e.g. a missing key) may show. */
const updateNotices = (page: Page) =>
  page
    .getByRole('alert')
    .filter({ hasText: /Neue Version verfügbar|PostFuchs wurde aktualisiert/ })

test('Ein unbekanntes Feld vom Server stört die Oberfläche nicht', async ({
  page,
}) => {
  await page.route('**/api/auth/session', async (route) => {
    try {
      const response = await route.fetch()
      // A field this page does not know (timeZone is known since #84).
      const session = { ...(await response.json()), neuesFeld: 'ab Version 2' }
      await route.fulfill({ response, json: session })
    } catch (error) {
      // The test may end while a later session request is still running.
      if (!String(error).includes('disposed')) throw error
    }
  })
  await signIn(page, testAccounts.startseite)
  await expect(
    page.getByRole('heading', { name: 'Zu erledigen', exact: true }),
  ).toBeVisible()
  await returnToApp(page)
  await page.getByRole('link', { name: 'Ablage' }).first().click()
  await expect(
    page.getByRole('heading', { name: 'Ablage', exact: true }),
  ).toBeVisible()
  await expect(updateNotices(page)).toHaveCount(0)
})

test('Ohne Eingabe lädt sich die Seite für eine neue Version einmal von selbst neu', async ({
  page,
}) => {
  await page.clock.install()
  await signIn(page, testAccounts.startseite)
  const answered = await serveNewerBuild(page)
  const loads = countLoads(page)
  await returnToApp(page)
  await expect
    .poll(() => answered.length, {
      message: 'Die Seite hat nach dem Zurückholen nicht nachgefragt.',
    })
    .toBeGreaterThan(0)
  await expect
    .poll(() => loads.count, {
      message: `Kein Neuladen nach diesen Antworten: ${answered.join(', ')}`,
    })
    .toBe(1)

  // The test server keeps naming the newer build, so the reload cannot bring
  // it; the page asks instead of reloading again and again.
  await expect(newVersionNotice(page)).toBeVisible({})
  expect(loads.count).toBe(1)
  await expect(
    page.getByRole('navigation', { name: 'Hauptnavigation' }),
  ).toBeVisible()
  // Run delayed callbacks and observe the start of a navigation, even if
  // loading its next page has not finished yet.
  expect(await startsAnotherNavigation(page), 'Die Seite lädt erneut.').toBe(
    false,
  )
  expect(loads.count).toBe(1)
})

test('Ein Formular mit Eingaben wird nicht ungefragt neu geladen', async ({
  page,
}) => {
  await signIn(page, testAccounts.startseite)
  await page.goto('/einstellungen/konten')
  const form = page
    .locator('form')
    .filter({ has: page.getByRole('button', { name: 'Konto anlegen' }) })
  await form.getByLabel('Benutzername').fill('Halbfertig')

  await serveNewerBuild(page)
  const loads = countLoads(page)
  await returnToApp(page)

  await expect(newVersionNotice(page)).toBeVisible({})
  await expect(form.getByLabel('Benutzername')).toHaveValue('Halbfertig')
  expect(loads.count).toBe(0)

  page.once('dialog', async (dialog) => {
    expect(dialog.type()).toBe('beforeunload')
    await dialog.accept()
  })
  await newVersionNotice(page)
    .getByRole('button', { name: 'Neu laden' })
    .click()
  await expect.poll(() => loads.count).toBe(1)
  await expect(form.getByLabel('Benutzername')).toHaveValue('')
})

/**
 * A newer server that renamed a field the to-do list (the start page after
 * signing in) needs. With `newer`, it also names another build.
 */
async function renamePaymentsField(page: Page, { newer }: { newer: boolean }) {
  await page.route('**/api/**', async (route) => {
    try {
      const response = await route.fetch()
      const headers = newer
        ? { ...response.headers(), 'x-postfuchs-build': newBuild }
        : response.headers()
      if (!new URL(route.request().url()).pathname.endsWith('/api/payments')) {
        await route.fulfill({ response, headers })
        return
      }
      const { summary, ...rest } = await response.json()
      await route.fulfill({
        response,
        headers,
        json: { ...rest, overview: summary },
      })
    } catch (error) {
      // A reload cancels the requests still running; only those may fail.
      if (!String(error).includes('disposed')) throw error
    }
  })
}

test('Passt eine Antwort einer neueren Version nicht mehr, bittet die Seite ums Neuladen', async ({
  page,
}) => {
  // Signed in first: typing into the sign-in form while the page notices the
  // newer version would rightly count as input and prevent the reload.
  await signIn(page, testAccounts.startseite)
  await renamePaymentsField(page, { newer: true })
  const loads = countLoads(page)
  await returnToApp(page)

  // The notice at the top, apart from the error message in the list.
  const notice = page
    .getByRole('alert')
    .filter({ hasText: 'PostFuchs wurde aktualisiert' })
    .filter({ has: page.getByRole('button', { name: 'Neu laden' }) })
  await expect(notice).toBeVisible({})
  await expect(notice).toContainText('Bitte lade neu.')
  // Also where the error shows, which a dialog would cover the notice for.
  await expect(
    page.getByRole('alert').filter({
      hasText: 'PostFuchs wurde aktualisiert. Bitte lade die Seite neu.',
    }),
  ).toBeVisible({ timeout: 20_000 })
  // The one reload of its own; it is not repeated.
  await expect.poll(() => loads.count).toBe(1)
  await expect(notice).toBeVisible()

  // After the reload, the page and the server fit together again.
  await page.unrouteAll({ behavior: 'wait' })
  await notice.getByRole('button', { name: 'Neu laden' }).click()
  await expect.poll(() => loads.count).toBe(2)
  await expect(
    page.getByRole('heading', { name: 'Zu erledigen', exact: true }),
  ).toBeVisible()
  await expect(updateNotices(page)).toHaveCount(0)
})

test('Die Statusseite nennt das Update auch an der Stelle ihres Fehlers', async ({
  page,
}) => {
  await signIn(page, testAccounts.startseite)
  await page.goto('/einstellungen/status')
  await expect(
    page.getByRole('heading', { name: 'Systemstatus' }),
  ).toBeVisible()
  // A newer server that renamed a field of the status.
  await page.route('**/api/**', async (route) => {
    try {
      const response = await route.fetch()
      const headers = { ...response.headers(), 'x-postfuchs-build': newBuild }
      if (!new URL(route.request().url()).pathname.endsWith('/api/status')) {
        await route.fulfill({ response, headers })
        return
      }
      const { status, ...rest } = await response.json()
      await route.fulfill({
        response,
        headers,
        json: { ...rest, state: status },
      })
    } catch (error) {
      // A reload cancels the requests still running; only those may fail.
      if (!String(error).includes('disposed')) throw error
    }
  })
  await returnToApp(page)
  await expect(
    page.getByRole('alert').filter({
      hasText: /^PostFuchs wurde aktualisiert\. Bitte lade die Seite neu\.$/u,
    }),
  ).toBeVisible()
})

test('Ohne neue Version meldet eine unpassende Antwort einen Fehler, kein Update', async ({
  page,
}) => {
  await renamePaymentsField(page, { newer: false })
  await signIn(page, testAccounts.startseite)
  // The list query tries three more times before it shows its error.
  await expect(
    page.getByText('Die Anfrage konnte nicht verarbeitet werden.'),
  ).toBeVisible({ timeout: 20_000 })
  await expect(updateNotices(page)).toHaveCount(0)
})

test('Das Zahnrad meldet das Update und der Hinweis scrollt mit der Ablage weg', async ({
  page,
}) => {
  await signIn(page, testAccounts.startseite)
  await page.goto('/ablage')
  await serveNewerBuild(page)
  await returnToApp(page)

  const notice = newVersionNotice(page)
  await expect(notice).toBeInViewport()
  await expect(
    page.getByRole('banner').getByRole('link', {
      name: /^Einstellungen, .*Neue Version verfügbar$/u,
    }),
  ).toBeVisible()
  await expect(
    page.getByRole('region', { name: 'Briefe' }).getByRole('listitem').nth(9),
  ).toBeVisible()

  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
  await expect
    .poll(() => page.evaluate(() => window.scrollY))
    .toBeGreaterThan(0)
  await expect(notice).not.toBeInViewport()
  // The filing list may still be loading more letters through the route.
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})
