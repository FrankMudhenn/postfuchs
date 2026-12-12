import { expect, test } from '../support/fixtures'
import { fakeStatusNotices } from '../support/fake-status-notices'
import { expectNoHorizontalOverflow } from '../support/session'

// The shared test server already has accounts, so the first start is simulated:
// the browser talks to a stand-in for the three login endpoints, the AI settings and the notices. What is checked
// here is the page itself (redirect, form, validation, request); that setup works
// exactly once on the real server is covered by apps/server/test/auth.test.ts.
test('Beim ersten Start legt man das erste Konto an und ist danach angemeldet', async ({
  page,
}) => {
  let account: { id: number; username: string; displayName: string } | null =
    null
  const setupRequests: { body: unknown; csrf: string | null }[] = []
  await page.route('**/api/auth/session', (route) =>
    route.fulfill({
      json: {
        setupRequired: account === null,
        account,
        csrfToken: 'probe',
        timeZone: 'Europe/Berlin',
        sourceUrl: 'https://github.com/FrankMudhenn/postfuchs',
      },
    }),
  )
  await fakeStatusNotices(page)
  // Signed-in pages also load the account's interface language (#133).
  await page.route('**/api/account/language', (route) =>
    route.fulfill({ json: { language: null } }),
  )
  // Signed-in pages also load the AI settings for the missing-key notice (#25).
  await page.route('**/api/settings/ai', (route) =>
    route.fulfill({
      json: {
        revision: 2,
        served: { boot: 'b1', seq: 1 },
        activeProvider: 'anthropic',
        analysis: { automatic: true, delayMinutes: 0 },
        analysisReady: true,
        waitingDocuments: 0,
        keyProblem: null,
        analysisHold: null,
        changed: null,
        providers: Object.fromEntries(
          Object.entries({ anthropic: 1, openai: 2 }).map(
            ([provider, keyRevision]) => [
              provider,
              {
                model: 'erfundenes-modell',
                defaultModel: 'erfundenes-modell',
                keySource: 'settings',
                environmentFallback: false,
                keyHint: 'ABCD',
                keyChanged: null,
                keyRevision,
              },
            ],
          ),
        ),
      },
    }),
  )
  await page.route('**/api/auth/setup', async (route) => {
    setupRequests.push({
      body: route.request().postDataJSON(),
      csrf: await route.request().headerValue('x-csrf-token'),
    })
    account = { id: 1, username: 'erika.test', displayName: 'Erika.Test' }
    await route.fulfill({ json: account })
  })

  // The start page (issue #6) lists payments; none on this stand-in server.
  await page.route('**/api/payments', (route) =>
    route.fulfill({
      json: {
        items: [],
        summary: {
          openCount: 0,
          overdueCount: 0,
          totals: [],
          unreadLetters: 0,
          pageLimitHeldLetters: 0,
          waitingForKey: false,
        },
        senders: [],
      },
    }),
  )

  await page.goto('/')
  await expect(page).toHaveURL(/\/einrichten$/)
  await expect(
    page.getByRole('heading', { name: 'Erstes Konto anlegen' }),
  ).toBeVisible()
  await expectNoHorizontalOverflow(page)

  await page.getByLabel('Benutzername').fill('Erika.Test')
  await page
    .getByLabel('Einrichtungscode')
    .fill('postfuchs-test-setup-code-159')
  await page
    .getByLabel('Passwort', { exact: true })
    .fill('Erfundenes-Startpasswort-1')
  await page
    .getByLabel('Passwort wiederholen')
    .fill('Erfundenes-Startpasswort-2')
  await page.getByRole('button', { name: 'Konto anlegen' }).click()
  await expect(page.getByRole('alert')).toHaveText(
    'Die Passwörter stimmen nicht überein.',
  )
  expect(setupRequests).toEqual([])

  await page
    .getByLabel('Passwort wiederholen')
    .fill('Erfundenes-Startpasswort-1')
  await page.getByRole('button', { name: 'Konto anlegen' }).click()
  await expect(
    page.getByRole('heading', { name: 'Zu erledigen', exact: true }),
  ).toBeVisible()
  expect(setupRequests).toEqual([
    {
      body: {
        username: 'Erika.Test',
        password: 'Erfundenes-Startpasswort-1',
        setupCode: 'postfuchs-test-setup-code-159',
      },
      csrf: 'probe',
    },
  ])
})
