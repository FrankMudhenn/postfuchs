import type { Page } from '@playwright/test'
import type {
  ContractSummary,
  DocumentListResponse,
  PaymentListResponse,
  SenderList,
  SessionResponse,
  TransferDetail,
} from '@postfuchs/shared'
import { testAccounts, testPassword } from '../seed/konten.mjs'
import { viewContracts } from '../seed/vertraege.mjs'
import { expect, test } from '../support/fixtures'
import { fakeSettingsApi, presets } from '../support/fake-settings-api'
import { expectNoHorizontalOverflow, signIn } from '../support/session'

declare global {
  interface Window {
    __seenTexts: string[]
  }
}

const rawTranslationKey =
  /^(?:[a-z][a-zA-Z0-9_-]*:)?[a-z][a-zA-Z0-9_-]*(?:\.[a-zA-Z0-9_-]+)+$/u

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
  expect(texts.filter((text) => rawTranslationKey.test(text))).toEqual([])
}

async function expectEnglishNavigation(page: Page) {
  const navigation = page.getByRole('navigation', { name: 'Main navigation' })
  for (const name of ['To do', 'Archive', 'Contracts', 'Senders']) {
    await expect(navigation.getByRole('link', { name })).toBeVisible()
  }
  await expect(
    page.getByRole('link', { name: /^Settings(?:,|$)/u }),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible()
  await expectNoHorizontalOverflow(page)
}

test.describe('Englisches Gerät', () => {
  test.use({ locale: 'en-GB' })

  test('Zeigt die Ersteinrichtung auf Englisch', async ({ page, isMobile }) => {
    if (isMobile) await page.setViewportSize({ width: 360, height: 800 })
    await page.route('**/api/auth/session', (route) =>
      route.fulfill({
        json: {
          setupRequired: true,
          account: null,
          csrfToken: 'synthetic-setup-token',
          timeZone: 'Europe/Berlin',
          sourceUrl: 'https://github.com/FrankMudhenn/postfuchs',
        } satisfies SessionResponse,
      }),
    )
    await page.goto('/einrichten')
    await expect(
      page.getByRole('heading', { name: 'Create the first account' }),
    ).toBeVisible()
    await expect(page.getByLabel('Username')).toBeVisible()
    await expect(page.getByLabel('Setup code')).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'Create account' }),
    ).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    await expectNoHorizontalOverflow(page)
  })

  test('Zeigt die Anmeldung von Anfang an auf Englisch und meldet das Konto an', async ({
    page,
    isMobile,
  }) => {
    if (isMobile) await page.setViewportSize({ width: 360, height: 800 })
    await observePageTexts(page)
    await page.goto('/anmelden')
    await expectEnglishSignIn(page)

    await page.getByLabel('Username').fill(testAccounts.spracheGeraet)
    await page.getByLabel('Password', { exact: true }).fill(testPassword)
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expectEnglishNavigation(page)
  })

  test('Zeigt alle Ansichten mit englischer Hauptüberschrift ohne seitlichen Überlauf oder rohe Schlüssel als Überschrift', async ({
    page,
    isMobile,
  }, { project }) => {
    test.slow()
    if (isMobile) await page.setViewportSize({ width: 360, height: 800 })
    await page.goto('/anmelden')
    await page.getByLabel('Username').fill(testAccounts.spracheGeraet)
    await page.getByLabel('Password', { exact: true }).fill(testPassword)
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expectEnglishNavigation(page)

    const pages = [
      {
        path: '/',
        title: 'To do',
        pending: /^Loading payments …$/u,
      },
      {
        path: '/ablage',
        title: 'Archive',
        pending: /^(Loading letters|Loading the shelf|Loading page) …$/u,
      },
      {
        path: '/absender',
        title: 'Senders',
        pending: /^Loading senders …$/u,
      },
      {
        path: '/vertraege',
        title: 'Contracts and insurance',
        pending: /^Loading contracts …$/u,
      },
      { path: '/einstellungen', title: 'Settings' },
      {
        path: '/einstellungen/ki',
        title: 'AI provider',
        pending: /^Loading settings …$/u,
      },
      {
        path: '/einstellungen/scanner',
        title: 'Scanner',
        pending: /^Loading …$/u,
      },
      {
        path: '/einstellungen/speicher',
        title: 'Storage and backup',
        pending: /^Loading …$/u,
      },
      {
        path: '/einstellungen/ablage-regeln',
        title: 'Filing rules',
        pending: /^Loading filing rules …$/u,
      },
      {
        path: '/einstellungen/kalender',
        title: 'Calendar',
        pending: /^Loading …$/u,
      },
      {
        path: '/einstellungen/konten',
        title: 'Accounts',
        pending: /^Loading accounts …$/u,
      },
      {
        path: '/einstellungen/status',
        title: 'System status',
        pending: /^Loading server status …$/u,
      },
      { path: '/einstellungen/ueber', title: 'About PostFuchs' },
      { path: '/papierkorb', title: 'Bin', pending: /^Loading the bin …$/u },
      { path: '/gibt-es-nicht', title: 'We could not find this page.' },
    ] as const

    for (const current of pages) {
      await page.goto(current.path)
      const main = page.getByRole('main')
      await expect(
        main.getByRole('heading', {
          name: current.title,
          level: 1,
          exact: true,
        }),
      ).toBeVisible()
      if ('pending' in current)
        await expect(main.getByText(current.pending)).toHaveCount(0)
      await expect(page.locator('html')).toHaveAttribute('lang', 'en')
      const headings = await main
        .locator('h1, h2, h3, h4, h5, h6, [role="heading"]')
        .allTextContents()
      expect(
        headings.filter((text) => rawTranslationKey.test(text.trim())),
        `rohe Übersetzungsschlüssel auf ${current.path}`,
      ).toEqual([])
      await expectNoHorizontalOverflow(page)
    }

    async function read<T>(path: string) {
      const response = await page.request.get(path)
      expect(response.ok(), path).toBe(true)
      return (await response.json()) as T
    }

    const senders = await read<SenderList>('/api/senders')
    const sender = senders.items.find(
      ({ name }) => name === 'Stadtwerke Musterstadt',
    )
    const paymentSender = senders.items.find(
      ({ name }) => name === `Stadtwerke Beispiel ${project.name}`,
    )
    if (!sender || !paymentSender)
      throw new Error(`Stabile Testabsender fehlen (${project.name}).`)

    const documents = await read<DocumentListResponse>(
      '/api/documents?q=Musterrechnung',
    )
    const payments = await read<PaymentListResponse>(
      `/api/payments?absender=${paymentSender.id}`,
    )
    const contracts = await read<ContractSummary[]>('/api/contracts')
    const document = documents.items.find(
      ({ originalFileName }) =>
        originalFileName === '2026-11-01-musterrechnung.pdf',
    )
    const payment = payments.items.find(
      ({ recipient }) => recipient === `Falsche IBAN ${project.name}`,
    )
    const contract = contracts.find(
      ({ title }) => title === viewContracts(project.name).household,
    )
    if (!document || !payment || !contract)
      throw new Error(`Stabile Detail-Testdaten fehlen (${project.name}).`)

    const transfer: TransferDetail = {
      id: 987_654,
      sender: { id: sender.id, name: sender.name },
      amountCents: 1234,
      currency: 'EUR',
      paidAt: null,
      note: `English view smoke ${project.name}`,
      assignedCents: 0,
      unassignedCents: 1234,
      paymentCount: 0,
      iban: null,
      claimOwnerId: null,
      createdAt: '2026-12-12 12:00:00',
      createdBy: 'Synthetic User',
      payments: [],
    }
    await page.route(`**/api/transfers/${transfer.id}`, (route) =>
      route.fulfill({ json: transfer }),
    )

    const detailPaths = [
      { path: `/ablage/${document.id}`, englishText: 'Details' },
      {
        path: `/zu-erledigen/${payment.id}`,
        englishText: 'Payment details',
      },
      {
        path: `/vertraege/${contract.id}`,
        englishText: 'Contract details',
      },
      { path: `/absender/${sender.id}`, englishText: 'Sender details' },
      {
        path: `/ueberweisungen/${transfer.id}`,
        englishText: 'Manage transfer',
      },
    ] as const
    for (const { path, englishText } of detailPaths) {
      await page.goto(path)
      const main = page.getByRole('main')
      const heading = main.getByRole('heading', { level: 1 })
      await expect(heading).toBeVisible()
      await expect(
        main.getByText(englishText, { exact: true }).first(),
      ).toBeVisible()
      await expect(page.locator('html')).toHaveAttribute('lang', 'en')
      expect(
        await heading.textContent(),
        `Überschrift auf ${path}`,
      ).not.toMatch(rawTranslationKey)
      await expectNoHorizontalOverflow(page)
    }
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
    const saved = await fakeSettingsApi(
      page,
      {
        analysisReady: true,
        providers: {
          ...presets,
          anthropic: {
            ...presets.anthropic,
            model: 'claude-pruefmodell-133',
            keySource: 'settings',
            keyHint: 'K9L8',
            keyRevision: 1,
          },
        },
      },
      { checks: ['ok', 'model_missing', 'network'] },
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
      'The key is valid, but the model “claude-pruefmodell-133” is unavailable with this key. Check the model name.',
    )
    await key.getByRole('button', { name: 'Check connection' }).click()
    await expect(key.getByRole('alert')).toHaveText(
      'The provider could not be reached. Check the server’s internet connection.',
    )
    await expect(page.getByText('Test response.')).toHaveCount(0)
    expect(saved).toEqual([
      { household: { language: 'en' } },
      { check: '/api/settings/ai/keys/anthropic/check' },
      { check: '/api/settings/ai/keys/anthropic/check' },
      { check: '/api/settings/ai/keys/anthropic/check' },
    ])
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
