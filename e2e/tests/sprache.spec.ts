import type { Page } from '@playwright/test'
import type { DocumentListResponse, SessionResponse } from '@postfuchs/shared'
import { testAccounts, testPassword } from '../seed/konten.mjs'
import { expect, test } from '../support/fixtures'
import { fakeSettingsApi, presets } from '../support/fake-settings-api'
import { signIn } from '../support/session'

declare global {
  interface Window {
    __seenTexts: string[]
  }
}

test.describe.configure({ mode: 'serial' })

async function observePageTexts(page: Page) {
  await page.addInitScript(() => {
    const seenTexts: string[] = []
    const watched = 'h1, nav, nav a'
    window.__seenTexts = seenTexts

    function record(text: string | null) {
      const value = text?.trim()
      if (value) seenTexts.push(value)
    }

    new MutationObserver((mutations) => {
      for (const { target, addedNodes, removedNodes, oldValue } of mutations) {
        const element =
          target instanceof Element ? target : target.parentElement
        const inWatchedElement = element?.closest(watched)
        if (inWatchedElement) record(oldValue)
        for (const node of [...addedNodes, ...removedNodes]) {
          if (
            inWatchedElement ||
            (node instanceof Element && node.matches(watched))
          ) {
            record(node.textContent)
          }
          if (node instanceof Element) {
            node
              .querySelectorAll(watched)
              .forEach((part) => record(part.textContent))
          }
        }
      }
      document
        .querySelectorAll(watched)
        .forEach((part) => record(part.textContent))
    }).observe(document, {
      subtree: true,
      childList: true,
      characterData: true,
      characterDataOldValue: true,
    })
  })
}

async function expectEnglishSignIn(page: Page) {
  await expect(
    page.getByRole('heading', { name: 'Sign in to PostFuchs' }),
  ).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  const texts = await page.evaluate(() => window.__seenTexts)
  expect(texts).toContain('Sign in to PostFuchs')
  expect(texts).not.toContain('Bei PostFuchs anmelden')
  expect(texts.filter((text) => /^[a-z]+(\.[a-zA-Z]+)+$/u.test(text))).toEqual(
    [],
  )
}

async function expectEnglishNavigation(page: Page) {
  const navigation = page.getByRole('navigation', { name: 'Main navigation' })
  await expect(navigation.getByRole('link', { name: 'To do' })).toBeVisible()
  await expect(navigation.getByRole('link', { name: 'Archive' })).toBeVisible()
}

test.describe('Englisches Gerät', () => {
  test.use({ locale: 'en-GB' })

  test('Zeigt die Anmeldung von Anfang an auf Englisch und meldet das Konto an', async ({
    page,
  }) => {
    await observePageTexts(page)
    await page.goto('/anmelden')
    await expectEnglishSignIn(page)

    await page.getByLabel('Username').fill(testAccounts.spracheGeraet)
    await page.getByLabel('Password', { exact: true }).fill(testPassword)
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expectEnglishNavigation(page)
  })

  test('Zeigt einen neuen Eintrag im Verlauf auf Englisch', async ({
    page,
  }, testInfo) => {
    await page.goto('/anmelden')
    await page.getByLabel('Username').fill(testAccounts.spracheGeraet)
    await page.getByLabel('Password', { exact: true }).fill(testPassword)
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expectEnglishNavigation(page)

    const list = await page.request.get('/api/documents')
    expect(list.status()).toBe(200)
    const { items }: DocumentListResponse = await list.json()
    const documentId = items[0]!.id
    const sessionResponse = await page.request.get('/api/auth/session')
    const session: SessionResponse = await sessionResponse.json()
    // The handset view is Chromium too: the view keeps the title apart.
    const title = `Unterlagen ${testInfo.project.name} ${testInfo.retry + 1}`
    const created = await page.request.post('/api/tasks', {
      headers: {
        'x-csrf-token': session.csrfToken,
        'x-postfuchs-account': String(session.account!.id),
      },
      data: { documentId, kind: 'frist', title, dueOn: '2030-12-15' },
    })
    expect(created.status()).toBe(201)
    const { id: taskId }: { id: number } = await created.json()

    await page.goto(`/ablage/${documentId}`)
    await expect(
      page.getByText(`Deadline “${title}” (15/12/2030) added.`),
    ).toBeVisible()
    await expect(
      page.getByText(`Frist „${title}“ (15.12.2030) angelegt.`),
    ).toHaveCount(0)

    const removed = await page.request.delete(`/api/tasks/${taskId}`, {
      headers: {
        'x-csrf-token': session.csrfToken,
        'x-postfuchs-account': String(session.account!.id),
      },
    })
    expect(removed.status()).toBe(200)
  })

  test('Zeigt die Sprache des Haushalts und die Schlüsselprüfung auf Englisch', async ({
    page,
  }) => {
    await page.goto('/anmelden')
    await page.getByLabel('Username').fill(testAccounts.spracheGeraet)
    await page.getByLabel('Password', { exact: true }).fill(testPassword)
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expectEnglishNavigation(page)

    // The household language is shared with every other test, so the
    // stand-in answers for the server instead of changing it.
    const saved = await fakeSettingsApi(page, {
      analysisReady: true,
      providers: {
        ...presets,
        anthropic: {
          ...presets.anthropic,
          keySource: 'settings',
          keyHint: 'K9L8',
          keyRevision: 1,
        },
      },
    })
    // Registered last, so it answers before the stand-in. The first check
    // succeeds with a model other than the preset, the second cannot connect.
    const checks = [
      {
        result: 'ok',
        model: 'claude-pruefmodell-133',
        message:
          'Verbindung erfolgreich: Der Schlüssel gilt, und das Modell „claude-pruefmodell-133“ ist verfügbar. Ob genug Guthaben da ist, zeigt erst die erste Auswertung.',
      },
      {
        result: 'network',
        message:
          'Der Anbieter ist nicht erreichbar. Bitte prüfe die Internetverbindung des Servers.',
      },
    ]
    await page.route('**/api/settings/ai/keys/anthropic/check', (route) =>
      route.request().method() === 'POST'
        ? route.fulfill({ json: checks.shift() })
        : route.fulfill({ status: 405, json: { message: 'Nicht erlaubt' } }),
    )

    await page.goto('/einstellungen/ki')
    const choice = page.getByRole('group', {
      name: 'Language for summaries and calendar',
    })
    await expect(choice).toBeVisible()
    await expect(choice.getByRole('radio', { name: 'Deutsch' })).toBeChecked()
    await expect(
      page.getByText(
        'Applies to every analysis from now on. Existing summaries stay as they are. If a calendar is connected, PostFuchs rewrites its entries there once.',
      ),
    ).toBeVisible()
    await choice.getByRole('radio', { name: 'English' }).check()
    await expect(page.getByText('Saved.', { exact: true })).toBeVisible()
    await expect(choice.getByRole('radio', { name: 'English' })).toBeChecked()
    expect(saved).toEqual([{ household: { language: 'en' } }])

    const key = page.locator('section').filter({
      has: page.getByRole('heading', {
        name: 'API key for Anthropic (Claude)',
      }),
    })
    await key.getByRole('button', { name: 'Check connection' }).click()
    await expect(
      key.getByText(
        'Connection successful. The key is valid and the model “claude-pruefmodell-133” is available. The first analysis will show whether there is enough credit.',
      ),
    ).toBeVisible()
    await expect(page.getByText('Verbindung erfolgreich')).toHaveCount(0)
    await key.getByRole('button', { name: 'Check connection' }).click()
    await expect(key.getByRole('alert')).toHaveText(
      'The provider could not be reached. Check the server’s internet connection.',
    )
    await expect(
      page.getByText('Der Anbieter ist nicht erreichbar'),
    ).toHaveCount(0)
  })

  test.describe('mit abgelehnter Anmeldung', () => {
    test('Zeigt eine Fehlermeldung des Servers auf Englisch', async ({
      page,
      network,
    }) => {
      await page.goto('/anmelden')
      await page.getByLabel('Username').fill(testAccounts.spracheGeraet)
      await page
        .getByLabel('Password', { exact: true })
        .fill(`${testPassword}-falsch`)
      await network.httpError(
        page,
        'POST',
        '/api/auth/login',
        401,
        async () => {
          await page.getByRole('button', { name: 'Sign in' }).click()
          await expect(
            page.getByText('The username or password is incorrect.'),
          ).toBeVisible()
        },
      )
      await expect(
        page.getByText('Benutzername oder Passwort ist falsch.'),
      ).toHaveCount(0)
    })
  })

  test('Zeigt die Anmeldung auch beim Neuladen mit Service Worker von Anfang an auf Englisch', async ({
    page,
  }) => {
    await observePageTexts(page)
    await page.goto('/anmelden')
    await expectEnglishSignIn(page)
    await page.waitForFunction(() =>
      Boolean(navigator.serviceWorker.controller),
    )

    await page.reload()
    await expectEnglishSignIn(page)
  })
})

test('Speichert die Sprache im Konto und folgt nach dem Zurücksetzen wieder dem Gerät', async ({
  page,
  browserName,
}) => {
  // The projects share one server and account. Only Firefox changes its language.
  test.skip(
    browserName !== 'firefox',
    'Die Kontosprache wird einmal pro Lauf geändert.',
  )
  await signIn(page, testAccounts.sprache)
  await page.getByRole('link', { name: /^Einstellungen(?:,|$)/u }).click()
  await expect(
    page.getByRole('heading', { name: 'Einstellungen' }),
  ).toBeVisible()
  const germanGroup = page.getByRole('group', { name: 'Sprache' })
  const englishGroup = page.getByRole('group', { name: 'Language' })

  try {
    await germanGroup.getByRole('radio', { name: 'English' }).check()
    await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible()
    await expectEnglishNavigation(page)

    await page.reload()
    await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible()
    await expect(
      englishGroup.getByRole('radio', { name: 'English' }),
    ).toBeChecked()
    await expectEnglishNavigation(page)

    await englishGroup.getByRole('radio', { name: 'Same as browser' }).check()
    await expect(
      page.getByRole('heading', { name: 'Einstellungen' }),
    ).toBeVisible()
    await expect(
      germanGroup.getByRole('radio', { name: 'Wie im Browser' }),
    ).toBeChecked()
  } finally {
    const device = page
      .getByRole('group', { name: /^(Language|Sprache)$/u })
      .getByRole('radio', { name: /^(Same as browser|Wie im Browser)$/u })
    await device.check()
    await expect(
      page.getByRole('heading', { name: 'Einstellungen' }),
    ).toBeVisible()
  }
})

test('Merkt sich die Gerätewahl auf der Anmeldung ohne Konto', async ({
  page,
}) => {
  await page.goto('/anmelden')
  await page
    .getByRole('combobox', { name: 'Sprache' })
    .selectOption({ label: 'English' })
  await expect(
    page.getByRole('heading', { name: 'Sign in to PostFuchs' }),
  ).toBeVisible()

  await page.reload()
  await expect(
    page.getByRole('heading', { name: 'Sign in to PostFuchs' }),
  ).toBeVisible()
  await expect(page.getByRole('combobox', { name: 'Language' })).toHaveValue(
    'en',
  )
})
