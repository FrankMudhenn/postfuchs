import type { Page } from '@playwright/test'
import { testAccounts } from '../seed/konten.mjs'
import { expect, test } from '../support/fixtures'
import { expectNoHorizontalOverflow, signIn } from '../support/session'

function deferred<T>() {
  let resolve: (value: T) => void = () => {}
  const promise = new Promise<T>((settle) => (resolve = settle))
  return { promise, resolve }
}

test('Ohne Anmeldung führt jede Seite zur Anmeldung, und die API liefert nichts aus', async ({
  page,
}) => {
  await page.goto('/einstellungen/konten')
  await expect(page).toHaveURL(/\/anmelden$/)
  await expect(
    page.getByRole('heading', { name: 'Bei PostFuchs anmelden' }),
  ).toBeVisible()
  await expectNoHorizontalOverflow(page)
  await expect(
    page.getByRole('link', { name: /^Lizenztext/u }),
  ).toHaveAttribute('href', 'https://www.gnu.org/licenses/agpl-3.0.html')
  await expect(page.getByRole('link', { name: /^Quelltext/u })).toHaveAttribute(
    'href',
    'https://github.com/FrankMudhenn/postfuchs',
  )

  const response = await page.request.get('/api/accounts')
  expect(response.status()).toBe(401)
  expect(await response.json()).toEqual({
    code: 'sign-in-required',
    message: 'Bitte melde dich an.',
  })
})

test('Anmelden, nach dem Neuladen angemeldet bleiben und abmelden', async ({
  page,
}) => {
  // Requested page first: after the login the user lands there again.
  await page.goto('/einstellungen/konten')
  await expect(page).toHaveURL(/\/anmelden$/)
  await page.getByLabel('Benutzername').fill(testAccounts.anmeldung)
  await page
    .getByLabel('Passwort', { exact: true })
    .fill('Erfundenes-Testpasswort-1')
  await page.getByRole('button', { name: 'Anmelden' }).click()
  await expect(page).toHaveURL(/\/einstellungen\/konten$/)
  await expect(
    page.getByRole('heading', { name: 'Konten', exact: true }),
  ).toBeVisible()

  await page.reload()
  await expect(
    page.getByRole('heading', { name: 'Konten', exact: true }),
  ).toBeVisible()

  await page.getByRole('button', { name: 'Abmelden' }).click()
  await expect(
    page.getByRole('heading', { name: 'Bei PostFuchs anmelden' }),
  ).toBeVisible()
  await page.goto('/')
  await expect(page).toHaveURL(/\/anmelden$/)
})

test.describe('Falsches Passwort', () => {
  // The browser logs the expected 401 response as a console error.
  test.use({ failOnPageErrors: false })

  test('zeigt eine verständliche Meldung und bleibt auf der Anmeldeseite', async ({
    page,
  }) => {
    await page.goto('/anmelden')
    await page.getByLabel('Benutzername').fill(testAccounts.fehlversuch)
    await page
      .getByLabel('Passwort', { exact: true })
      .fill('Falsches-Testpasswort-1')
    await page.getByRole('button', { name: 'Anmelden' }).click()
    await expect(page.getByRole('alert')).toHaveText(
      'Benutzername oder Passwort ist falsch.',
    )
    await expect(page).toHaveURL(/\/anmelden$/)
  })
})

test('Die Startseite ist nach der Anmeldung erreichbar', async ({ page }) => {
  await signIn(page, testAccounts.anmeldung)
  // Since issue #6 the start page is the to-do list.
  await expect(page).toHaveURL(/\/zu-erledigen$/)
  await expect(
    page.getByRole('heading', { name: 'Zu erledigen' }),
  ).toBeVisible()
  await page.goto('/einstellungen/status')
  await expect(page.getByRole('region', { name: 'Überblick' })).toBeVisible()
})

test('Nach dem Abmelden auf der Aufgabenliste gehen keine Kontoabfragen mehr hinaus', async ({
  page,
}) => {
  await signIn(page, testAccounts.anmeldung)
  const task = page
    .getByRole('listitem', {
      name: 'Zähler ablesen lassen',
      exact: true,
    })
    .first()
  await expect(task).toBeVisible()

  let signedOut = false
  const afterLogout: string[] = []
  page.on('response', (response) => {
    if (
      new URL(response.url()).pathname === '/api/auth/logout' &&
      response.status() === 204
    )
      signedOut = true
  })
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (signedOut && path.startsWith('/api/') && path !== '/api/auth/session')
      afterLogout.push(path)
  })

  await page.getByRole('button', { name: 'Abmelden' }).click()
  // Logging out may first wait up to 5 s for a running session query.
  await expect(
    page.getByRole('heading', { name: 'Bei PostFuchs anmelden' }),
  ).toBeVisible({ timeout: 15_000 })
  await expect(task).toHaveCount(0)
  expect(signedOut).toBe(true)
  expect(afterLogout).toEqual([])
})

test('Abmelden entfernt auch im zweiten Tab die Konten und stoppt geschützte Abfragen', async ({
  page,
  context,
}) => {
  await signIn(page, testAccounts.anmeldung)
  const secondTab = await context.newPage()
  try {
    await secondTab.goto('/einstellungen/konten')
    const accounts = secondTab.getByText('du', { exact: true })
    await expect(accounts).toBeVisible()

    // A normal focus refresh must not be what discovers the logout.
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await secondTab.route('**/api/auth/session', async (route) => {
      await held
      await route.continue()
    })
    const afterLogout: string[] = []
    let signedOut = false
    page.on('response', (response) => {
      if (
        new URL(response.url()).pathname === '/api/auth/logout' &&
        response.status() === 204
      )
        signedOut = true
    })
    secondTab.on('request', (request) => {
      const path = new URL(request.url()).pathname
      if (signedOut && path.startsWith('/api/') && path !== '/api/auth/session')
        afterLogout.push(path)
    })

    try {
      // The second tab reloads at once (#209); its session read is still held.
      const reloaded = secondTab.waitForEvent('load')
      await page.getByRole('button', { name: 'Abmelden' }).click()
      await reloaded
      await expect(accounts).toHaveCount(0)
      release()
      const login = secondTab.getByRole('heading', {
        name: 'Bei PostFuchs anmelden',
      })
      await expect(login).toBeVisible()
      expect(signedOut).toBe(true)
      expect(afterLogout).toEqual([])
    } finally {
      release()
      await secondTab.unrouteAll({ behavior: 'ignoreErrors' })
    }
  } finally {
    await secondTab.close()
  }
})

test('Eine verspätete Abmeldung meldet die neue Anmeldung im anderen Tab nicht ab', async ({
  page,
  context,
}) => {
  await signIn(page, testAccounts.anmeldung)
  await page.goto('/einstellungen/konten')
  const accepted = deferred<number>()
  const release = deferred<void>()
  await page.route('**/api/auth/logout', async (route) => {
    const response = await route.fetch()
    accepted.resolve(response.status())
    await release.promise
    await route.fulfill({ response })
  })

  let secondTab: Page | undefined
  try {
    await page.getByRole('button', { name: 'Abmelden' }).click()
    expect(await accepted.promise).toBe(204)
    secondTab = await context.newPage()
    await signIn(secondTab, testAccounts.anmeldung)
    await secondTab.goto('/einstellungen/konten')
    const draft = secondTab.getByLabel('Anzeigename', { exact: true })
    await draft.fill('Entwurf nach erneuter Anmeldung')

    // The late answer makes every tab reload (#209). The new sign-in in the
    // second tab must survive it.
    const refresh = deferred<void>()
    await secondTab.route('**/api/auth/session', async (route) => {
      await refresh.promise
      await route.continue()
    })
    try {
      const reloaded = secondTab.waitForEvent('load')
      // An ended session reloads without asking, even with a draft open.
      const dialogs: string[] = []
      secondTab.on('dialog', async (dialog) => {
        dialogs.push(dialog.type())
        await dialog.accept()
      })
      release.resolve()
      await reloaded
      expect(dialogs).toEqual([])
      refresh.resolve()
      await expect(
        secondTab.getByRole('navigation', { name: 'Hauptnavigation' }),
      ).toBeVisible()
      await expect(
        secondTab.getByLabel('Anzeigename', { exact: true }),
      ).not.toHaveValue('Entwurf nach erneuter Anmeldung')
    } finally {
      refresh.resolve()
      await secondTab.unrouteAll({ behavior: 'ignoreErrors' })
    }
  } finally {
    release.resolve()
    await page.unrouteAll({ behavior: 'ignoreErrors' })
    await secondTab?.close()
  }
})

test('Die erste Aktion nach dem Anmelden geht mit dem neuen Schlüssel hinaus, auch wenn die Sitzung langsam lädt (#53)', async ({
  page,
}) => {
  const rejected: string[] = []
  page.on('response', (response) => {
    if (response.status() === 403) rejected.push(response.url())
  })
  // Holds back every session request after the login was sent until the test
  // releases them, like a busy server. The login is sent before its answer
  // starts the reload, so no earlier session request is held by mistake.
  let hold = false
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/auth/login') hold = true
  })
  let release = () => {}
  const released = new Promise<void>((resolve) => (release = resolve))
  let reloadHeld = () => {}
  const reloadIsHeld = new Promise<void>((resolve) => (reloadHeld = resolve))
  await page.route('**/api/auth/session', async (route) => {
    if (hold) {
      reloadHeld()
      await released
    }
    await route.continue()
  })

  await page.goto('/anmelden')
  await page.getByLabel('Benutzername').fill(testAccounts.anmeldung)
  await page
    .getByLabel('Passwort', { exact: true })
    .fill('Erfundenes-Testpasswort-1')
  await page.getByRole('button', { name: 'Anmelden' }).click()
  await expect(
    page.getByRole('navigation', { name: 'Hauptnavigation' }),
  ).toBeVisible()
  await reloadIsHeld

  // Abmelden is the first request that needs the token of the new session.
  const logout = page.waitForRequest('**/api/auth/logout')
  await page.getByRole('button', { name: 'Abmelden' }).click()
  await expect(page.getByRole('button', { name: 'Abmelden' })).toBeDisabled()
  hold = false
  release()
  // Three answers in a row: the held session, then the logout that waited
  // for it (#53), then the session asked again. Measured in CI (Firefox):
  // the logout left 3.2 s after the click, the page came 5.3 s after it.
  await expect(
    page.getByRole('heading', { name: 'Bei PostFuchs anmelden' }),
  ).toBeVisible({ timeout: 15_000 })
  expect((await (await logout).response())?.status()).toBe(204)
  expect(rejected).toEqual([])
})

test.describe('Ablehnung mit 403 (#58)', () => {
  // The browser logs the expected 403 of the login as a console error, so the
  // general check is off; `unexpectedErrors` keeps every other error.
  test.use({ failOnPageErrors: false })

  function unexpectedErrors(page: Page) {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('console', (message) => {
      const expected =
        message.text().includes('403') &&
        new URL(message.location().url, 'http://localhost').pathname ===
          '/api/auth/login'
      if (message.type() === 'error' && !expected) errors.push(message.text())
    })
    return errors
  }

  async function submitLogin(page: Page) {
    await page.goto('/anmelden')
    await page.getByLabel('Benutzername').fill(testAccounts.anmeldung)
    await page
      .getByLabel('Passwort', { exact: true })
      .fill('Erfundenes-Testpasswort-1')
    await page.getByRole('button', { name: 'Anmelden' }).click()
  }

  test('Lehnt der Server einen veralteten Schlüssel ab, geht die Anmeldung genau einmal erneut hinaus und klappt', async ({
    page,
  }) => {
    const errors = unexpectedErrors(page)
    const statuses: number[] = []
    page.on('response', (response) => {
      if (new URL(response.url()).pathname === '/api/auth/login')
        statuses.push(response.status())
    })
    // The first login goes to the real server with a token it does not know.
    let sent = 0
    await page.route('**/api/auth/login', (route) =>
      ++sent === 1
        ? route.continue({
            headers: {
              ...route.request().headers(),
              'x-csrf-token': 'veralteter-schluessel',
            },
          })
        : route.continue(),
    )

    await submitLogin(page)
    await expect(
      page.getByRole('navigation', { name: 'Hauptnavigation' }),
    ).toBeVisible()
    expect(statuses).toEqual([403, 200])
    expect(errors).toEqual([])
  })

  test('Kommt die Ablehnung nicht vom Server, geht die Anmeldung nur einmal hinaus, und die Meldung erscheint', async ({
    page,
  }) => {
    const errors = unexpectedErrors(page)
    // Stands in for a proxy in front of PostFuchs.
    let sent = 0
    await page.route('**/api/auth/login', (route) => {
      sent++
      return route.fulfill({
        status: 403,
        contentType: 'text/html',
        body: '<h1>Forbidden</h1>',
      })
    })

    await submitLogin(page)
    await expect(page.getByRole('alert')).toHaveText(
      'Die Anfrage konnte nicht verarbeitet werden.',
    )
    await expect(page).toHaveURL(/\/anmelden$/)
    expect(sent).toBe(1)
    expect(errors).toEqual([])
  })
})
