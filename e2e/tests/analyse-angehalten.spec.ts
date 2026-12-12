import type { Request, Route } from '@playwright/test'
import { testAccounts } from '../seed/konten.mjs'
import { fakeSettingsApi, presets } from '../support/fake-settings-api'
import { expect, test } from '../support/fixtures'
import { signIn } from '../support/session'

test('opens settings from the archive hold notice and retries the held analysis', async ({
  page,
}) => {
  await signIn(page, testAccounts.einstellungen)
  const requests = await fakeSettingsApi(page, {
    analysisReady: true,
    analysisHold: {
      reason: 'request_format',
      run: 7,
      retrying: false,
      revision: 0,
    },
    waitingDocuments: 1,
  })

  await page.goto('/ablage')
  const notice = page
    .getByRole('alert')
    .filter({ hasText: 'Analyse angehalten' })
  await expect(notice).toBeVisible()
  await notice.getByRole('link', { name: 'Zu den Einstellungen' }).click()
  await expect(page).toHaveURL(/\/einstellungen\/ki$/u)
  await expect(
    page.getByRole('heading', { name: 'KI-Anbieter', exact: true }),
  ).toBeVisible()

  await page.goBack()
  await expect(page).toHaveURL('/ablage?ordner=ohne')
  await notice.getByRole('button', { name: 'Erneut versuchen' }).click()
  await expect(
    notice.getByText(
      'Ein Brief wird erneut geschickt. Klappt es, folgen die übrigen von selbst.',
    ),
  ).toBeVisible()
  await expect(
    notice.getByRole('button', { name: 'Erneut versuchen' }),
  ).toBeDisabled()
  expect(requests).toEqual([
    {
      method: 'POST',
      path: '/api/settings/ai/hold/retry',
      body: { run: 7, revision: 0 },
    },
  ])
})

test.describe('Halt mit inzwischen geändertem Brief', () => {
  // Chromium logs the expected refusal (409) as a console error; the test
  // checks the errors itself.
  test.use({ failOnPageErrors: false })
  test('„Erneut versuchen“ nach Papierkorb und Wiederherstellen in einem anderen Tab sagt erst „inzwischen geändert“ und wirkt beim zweiten Klick', async ({
    page,
  }) => {
    const unexpected: string[] = []
    const refusals: string[] = []
    page.on('pageerror', (error) => unexpected.push(error.message))
    page.on('console', (message) => {
      if (message.type() !== 'error') return
      if (message.location().url.endsWith('/api/settings/ai/hold/retry'))
        refusals.push(message.text())
      else unexpected.push(message.text())
    })
    await signIn(page, testAccounts.einstellungen)
    const requests = await fakeSettingsApi(page, {
      analysisReady: true,
      analysisHold: { reason: 'billing', run: 2, retrying: false, revision: 0 },
      waitingDocuments: 2,
    })
    await page.goto('/ablage')
    const notice = page
      .getByRole('alert')
      .filter({ hasText: 'Analyse angehalten' })
    const retry = notice.getByRole('button', { name: 'Erneut versuchen' })
    await expect(retry).toBeEnabled()

    // The page must not read the change before the click: a background
    // read in between waits until the refusal has come.
    let readAgain!: () => void
    const refused = new Promise<void>((resolve) => {
      readAgain = resolve
    })
    await page.route('**/api/settings/ai', async (route) => {
      if (route.request().method() === 'GET') await refused
      await route.fallback()
    })
    requests.changeHeldLetter(2)
    const stale = page.waitForRequest('**/api/settings/ai/hold/retry')
    const answer = page.waitForResponse('**/api/settings/ai/hold/retry')
    await retry.click()
    expect((await stale).postDataJSON()).toEqual({ run: 2, revision: 0 })
    expect((await answer).status()).toBe(409)
    readAgain()
    await expect(
      notice.getByText(
        'Der Stand der Analyse hat sich inzwischen geändert, deshalb hat PostFuchs keinen Brief geschickt. Sieh dir den neuen Stand an, bevor du es erneut versuchst.',
      ),
    ).toBeVisible()
    expect(requests).toEqual([])

    await expect(retry).toBeEnabled()
    await retry.click()
    await expect(
      notice.getByText(
        'Ein Brief wird erneut geschickt. Klappt es, folgen die übrigen von selbst.',
      ),
    ).toBeVisible()
    expect(requests).toEqual([
      {
        method: 'POST',
        path: '/api/settings/ai/hold/retry',
        body: { run: 2, revision: 2 },
      },
    ])
    // Only the console error of the one expected refusal is tolerated
    // (Chromium logs it, Firefox does not).
    expect(unexpected).toEqual([])
    expect(refusals.length).toBeLessThanOrEqual(1)
  })
})

test('Der Analyse-Halt in der Ablage erklärt, wie die Analyse wieder weiterläuft', async ({
  page,
}) => {
  await fakeSettingsApi(page, {
    analysis: { automatic: false, delayMinutes: 0 },
    analysisReady: true,
    analysisHold: { reason: 'billing', run: 2, retrying: false, revision: 0 },
    waitingDocuments: 2,
  })
  await signIn(page, testAccounts.einstellungen)
  await page.goto('/ablage')
  const notice = page
    .getByRole('alert')
    .filter({ hasText: 'Analyse angehalten' })

  await expect(notice).toBeVisible()
  await expect(notice).toHaveText(
    'Analyse angehalten ' +
      'Bei Anthropic (Claude) ist das Guthaben aufgebraucht oder eine Ausgabengrenze erreicht. ' +
      '2 Briefe warten. Lade beim Anbieter Guthaben auf (oder trag einen anderen Schlüssel ein) ' +
      'und tippe dann auf „Erneut versuchen“. Erneut versuchen Zu den Einstellungen',
    { useInnerText: true },
  )
})

test.describe('Analyse-Halt beim Anbieterwechsel', () => {
  test.use({ serviceWorkers: 'block' })

  test('Sperrt Erneut versuchen bis zur Antwort und schickt dann die Kennung des Halts', async ({
    page,
  }) => {
    await signIn(page, testAccounts.einstellungen)
    const saved = await fakeSettingsApi(page, {
      analysisReady: true,
      analysisHold: {
        reason: 'billing',
        run: 13,
        retrying: false,
        revision: 0,
      },
      waitingDocuments: 2,
      providers: {
        anthropic: {
          ...presets.anthropic,
          keySource: 'settings',
          keyHint: 'abcd',
          keyRevision: 1,
        },
        openai: {
          ...presets.openai,
          keySource: 'settings',
          keyHint: 'qrst',
          keyRevision: 2,
        },
      },
    })
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    const retries: Request[] = []
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/settings/ai/hold/retry')
        retries.push(request)
    })
    async function holdProvider(route: Route) {
      if (route.request().method() !== 'PATCH') return route.fallback()
      await held
      await route.fallback()
    }
    await page.route('**/api/settings/ai', holdProvider)
    try {
      await page.goto('/einstellungen/ki')
      const retry = page.getByRole('button', { name: 'Erneut versuchen' })
      await expect(retry).toBeEnabled()
      const captured = page.waitForRequest(
        (request) =>
          new URL(request.url()).pathname === '/api/settings/ai' &&
          request.method() === 'PATCH',
      )
      await page.getByRole('radio', { name: 'OpenAI (ChatGPT)' }).click()
      const patch = await captured
      expect(patch.method()).toBe('PATCH')
      const { pathname, search } = new URL(patch.url())
      expect(pathname + search).toBe('/api/settings/ai')
      expect(patch.postDataJSON()).toEqual({ activeProvider: 'openai' })
      await expect(retry).toBeDisabled()
      await expect(
        page.getByText(
          'Gesperrt, bis der Wechsel von Anbieter oder Modell gespeichert ist.',
        ),
      ).toBeVisible()
      expect(retries).toEqual([])

      release()
      await expect(retry).toBeEnabled()
      expect(retries).toEqual([])
      await retry.click()
      await expect(
        page.getByText(
          'Ein Brief wird erneut geschickt. Klappt es, folgen die übrigen von selbst.',
        ),
      ).toBeVisible()
      await expect(retry).toBeDisabled()
      expect(
        retries.map((request) => {
          const { pathname, search } = new URL(request.url())
          return {
            method: request.method(),
            path: pathname + search,
            body: request.postDataJSON(),
          }
        }),
      ).toEqual([
        {
          method: 'POST',
          path: '/api/settings/ai/hold/retry',
          body: { run: 13, revision: 0 },
        },
      ])
      expect(saved).toEqual([
        {
          method: 'PATCH',
          path: '/api/settings/ai',
          body: { activeProvider: 'openai' },
        },
        {
          method: 'POST',
          path: '/api/settings/ai/hold/retry',
          body: { run: 13, revision: 0 },
        },
      ])
    } finally {
      release()
      await page.unroute('**/api/settings/ai', holdProvider)
    }
  })
})
