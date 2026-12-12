import type { Page, Request, Route } from '@playwright/test'
import { testAccounts } from '../seed/konten.mjs'
import { fakeSettingsApi, presets } from '../support/fake-settings-api'
import { fakeStatusNotices } from '../support/fake-status-notices'
import { expect, test } from '../support/fixtures'
import { expectNoHorizontalOverflow, signIn } from '../support/session'

// A local run shares one test server across views, and other tests read
// whether analysis is set up. Only Firefox changes the real settings, and
// only the OpenAI key (the active provider stays Anthropic without a key).
// The other steps run against a stand-in for the settings API in every view.

function keySection(page: Page, provider: string) {
  return page.locator('section').filter({
    has: page.getByRole('heading', { name: `Schlüssel für ${provider}` }),
  })
}

test('Die Einstellungen verlinken die Ablage-Regeln', async ({ page }) => {
  await signIn(page, testAccounts.einstellungen)
  await page.goto('/einstellungen')

  const tile = page
    .getByRole('main')
    .getByRole('link', { name: /^Ablage-Regeln/u })
  await expect(tile).toHaveAttribute('href', '/einstellungen/ablage-regeln')
  await expect(
    tile.getByText('Welche Briefe PostFuchs selbst in welche Ordner legt', {
      exact: true,
    }),
  ).toBeVisible()
})

test('Über PostFuchs zeigt Lizenztext, Quelltext und freiwillige Spende', async ({
  page,
}) => {
  await signIn(page, testAccounts.einstellungen)
  await page.goto('/einstellungen/ueber')

  await expect(
    page.getByRole('heading', { name: 'Über PostFuchs' }),
  ).toBeVisible()
  const details = page.getByRole('complementary')
  await expect(
    details.getByText('Version 1.0.0-dev.0', { exact: true }),
  ).toBeVisible()
  await expect(
    details.getByRole('link', { name: /^Lizenztext \(AGPL-3\.0\)/u }),
  ).toHaveAttribute('href', 'https://www.gnu.org/licenses/agpl-3.0.html')
  await expect(
    details.getByRole('link', { name: /^Quelltext/u }),
  ).toHaveAttribute('href', 'https://github.com/FrankMudhenn/postfuchs')
  await expect(
    details.getByRole('link', { name: /^Spendier mir ein paar Token/u }),
  ).toHaveAttribute('href', 'https://liberapay.com/Frank')

  const links = page.getByRole('main').getByRole('link')
  await expect(links).toHaveCount(3)
  for (const link of await links.all()) {
    await expect(link).toHaveAttribute('target', '_blank')
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  }
})

test('KI-Einstellungen: Hinweis „Schlüssel fehlt“, Anbieter wählen, Schlüssel eintragen, prüfen, ersetzen und löschen', async ({
  page,
}, testInfo) => {
  await signIn(page, testAccounts.einstellungen)

  if (testInfo.project.name === 'firefox') {
    const firstKey = 'sk-proj-e2e-erfunden-Ahorn5Birke2-M3N4'
    const secondKey = 'sk-proj-e2e-erfunden-Eiche8Linde1-P6Q7'
    await page.goto('/einstellungen/ki')
    // The real server's preset for a household that never chose a model.
    await expect(page.getByLabel('Modell für OpenAI (ChatGPT)')).toHaveValue(
      'gpt-6.2-sol',
    )
    await expect(page.getByLabel('Modell für Anthropic (Claude)')).toHaveValue(
      'claude-opus-5-5',
    )
    const openAi = keySection(page, 'OpenAI (ChatGPT)')
    await expect(openAi.getByText('Kein Schlüssel hinterlegt')).toBeVisible()
    await expect(
      openAi.getByText('Die Verbindung ist unverschlüsselt.', { exact: false }),
    ).toHaveCount(0)
    await openAi.getByLabel('Schlüssel', { exact: true }).fill(firstKey)
    await openAi.getByRole('button', { name: 'Schlüssel speichern' }).click()
    await expect(
      openAi.getByText('Schlüssel hinterlegt (endet auf …M3N4)'),
    ).toBeVisible()
    await expect(openAi.getByLabel('Neuer Schlüssel')).toHaveValue('')
    // In test mode the server reaches no provider: the page offers the
    // recommended models instead.
    await expect(
      page.getByText(
        'Die Modellliste von OpenAI (ChatGPT) lässt sich gerade nicht abrufen. Du siehst die empfohlenen Modelle.',
      ),
    ).toBeVisible()

    // After a reload the page knows only the last four characters.
    await page.reload()
    await expect(
      openAi.getByText('Schlüssel hinterlegt (endet auf …M3N4)'),
    ).toBeVisible()
    await expect(openAi.getByText('Zuletzt geändert:')).toContainText(
      'Einstellungen.Test',
    )
    expect(await page.content()).not.toContain('Ahorn5Birke2')

    await openAi.getByLabel('Neuer Schlüssel').fill(secondKey)
    await openAi.getByRole('button', { name: 'Schlüssel ersetzen' }).click()
    await expect(
      openAi.getByText('Schlüssel hinterlegt (endet auf …P6Q7)'),
    ).toBeVisible()

    // In test mode the server reaches no provider, so the check fails.
    await openAi.getByRole('button', { name: 'Verbindung prüfen' }).click()
    await expect(openAi.getByRole('alert')).toHaveText(
      'Der Anbieter ist nicht erreichbar. Bitte prüfe die Internetverbindung des Servers.',
    )

    await openAi.getByRole('button', { name: 'Schlüssel löschen' }).click()
    await openAi.getByRole('button', { name: 'Ja, löschen' }).click()
    await expect(openAi.getByText('Kein Schlüssel hinterlegt')).toBeVisible()
    expect(await page.content()).not.toContain('Eiche8Linde1')
  }

  const saved = await fakeSettingsApi(
    page,
    {},
    { checks: ['ok', 'model_missing'] },
  )
  await page.goto('/')
  const banner = page.getByRole('alert').filter({ hasText: 'Schlüssel fehlt' })
  await expect(banner).toContainText(
    'Für Anthropic (Claude) ist noch kein Schlüssel hinterlegt.',
  )
  await expect(banner).toContainText('2 Briefe warten')
  await expectNoHorizontalOverflow(page)
  await banner.getByRole('link', { name: 'Zu den Einstellungen' }).click()

  await expect(
    page.getByRole('heading', { name: 'KI-Anbieter', exact: true }),
  ).toBeVisible()
  await expect(page.getByText('Noch keine Analysen.')).toBeVisible()
  await expect(
    page.getByText(
      'Briefe aus dem Ordner „privat“ gehen nie an einen Anbieter.',
      {
        exact: false,
      },
    ),
  ).toBeVisible()
  await expectNoHorizontalOverflow(page)

  const openAiProvider = page.getByRole('radio', { name: 'OpenAI (ChatGPT)' })
  await openAiProvider.check()
  await expect(
    page.getByText('Gespeichert: Briefe gehen an OpenAI (ChatGPT).'),
  ).toBeVisible()
  await page.reload()
  await expect(openAiProvider).toBeChecked()
  await expect(page.getByText('Zur Auswertung gehen Briefe')).toContainText(
    'OpenAI (ChatGPT)',
  )

  const anthropic = keySection(page, 'Anthropic (Claude)')
  await anthropic
    .getByLabel('Schlüssel', { exact: true })
    .fill('sk-ant-e2e-erfunden-Kiefer3Buche4-K9L8')
  await anthropic.getByRole('button', { name: 'Schlüssel speichern' }).click()
  await expect(
    anthropic.getByText('Schlüssel hinterlegt (endet auf …K9L8)'),
  ).toBeVisible()
  await anthropic.getByRole('button', { name: 'Verbindung prüfen' }).click()
  await expect(
    anthropic.getByText(
      'Verbindung erfolgreich: Der Schlüssel gilt, und das Modell „claude-opus-5-5“ ist verfügbar. Ob genug Guthaben da ist, zeigt erst die erste Auswertung.',
    ),
  ).toBeVisible()
  await expectNoHorizontalOverflow(page)
  await anthropic.getByRole('button', { name: 'Verbindung prüfen' }).click()
  await expect(anthropic.getByRole('alert')).toHaveText(
    'Der Schlüssel gilt, aber das Modell „claude-opus-5-5“ ist mit diesem Schlüssel nicht verfügbar. Bitte prüfe den Modellnamen.',
  )

  expect(saved).toEqual([
    {
      method: 'PATCH',
      path: '/api/settings/ai',
      body: { activeProvider: 'openai' },
    },
    { apiKey: 'sk-ant-e2e-erfunden-Kiefer3Buche4-K9L8' },
    { check: '/api/settings/ai/keys/anthropic/check' },
    { check: '/api/settings/ai/keys/anthropic/check' },
  ])
})

test('Das Schlüsselfeld warnt bei Zugriff über HTTP aus dem Heimnetz', async ({
  page,
  baseURL,
}) => {
  // Use a documentation address. All requests for it are intercepted
  // and only static assets come from the local test server.
  const origin = 'http://192.0.2.10'
  await page.route(`${origin}/**`, async (route) => {
    const { pathname, search } = new URL(route.request().url())
    const local = new URL(baseURL!)
    local.pathname = pathname
    local.search = search
    return route.fulfill({
      response: await route.fetch({
        url: local.href,
        maxRedirects: 0,
      }),
    })
  })
  await page.route(`${origin}/api/auth/session`, (route) =>
    route.fulfill({
      json: {
        account: {
          id: 1,
          username: 'einstellungen.test',
          displayName: 'Einstellungen.Test',
        },
        setupRequired: false,
        csrfToken: 'test-token',
        timeZone: 'Europe/Berlin',
        sourceUrl: 'https://example.org/postfuchs',
      },
    }),
  )
  await fakeSettingsApi(page)
  await fakeStatusNotices(page)
  // Signed-in pages also load the account's interface language (#133).
  await page.route(`${origin}/api/account/language`, (route) =>
    route.fulfill({ json: { language: null } }),
  )

  await page.goto(`${origin}/einstellungen/ki`)
  const keys = keySection(page, 'Anthropic (Claude)')
  await expect(
    keys.getByText('Die Verbindung ist unverschlüsselt.', { exact: false }),
  ).toBeVisible()
  await expect(
    keys.getByLabel('Schlüssel', { exact: true }),
  ).toHaveAccessibleDescription(
    'Die Verbindung ist unverschlüsselt. Wer sie mitliest, kann deinen Schlüssel sehen. Öffne PostFuchs über HTTPS, bevor du einen Schlüssel einträgst.',
  )
})

test('Der Link „Zu den Einstellungen“ springt nicht, wenn der Kasten „Probleme im Eingang“ später kommt', async ({
  page,
}) => {
  await signIn(page, testAccounts.einstellungen)
  await fakeSettingsApi(page)
  // The unreadable letters from e2e/seed/ablage.mjs keep the problems notice
  // ("Texterkennung fehlgeschlagen") on screen. Its answer is held back until
  // the page has drawn a few frames with the key settings (#55).
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route('**/api/ingestion', async (route) => {
    await held
    await route.continue()
  })
  // Notes where the link sits on the page, in every frame it is displayed.
  await page.addInitScript(() => {
    const positions: number[] = []
    Object.assign(window, { linkPositions: positions })
    const record = () => {
      const link = Array.from(document.querySelectorAll('a')).find(
        (element) => element.textContent === 'Zu den Einstellungen',
      )
      // A link that is not displayed has no boxes.
      if (link && link.getClientRects().length > 0) {
        positions.push(
          Math.round(link.getBoundingClientRect().top + window.scrollY),
        )
      }
      requestAnimationFrame(record)
    }
    requestAnimationFrame(record)
  })

  const settingsAnswer = page.waitForResponse('**/api/settings/ai')
  await page.goto('/')
  await settingsAnswer
  await page.evaluate(async () => {
    for (let frame = 0; frame < 5; frame += 1) {
      await new Promise(requestAnimationFrame)
    }
  })
  release()
  await expect(
    page.getByRole('region', { name: 'Probleme im Eingang' }),
  ).toBeVisible()
  const link = page
    .getByRole('alert')
    .filter({ hasText: 'Schlüssel fehlt' })
    .getByRole('link', { name: 'Zu den Einstellungen' })
  await expect(link).toBeVisible()
  // A few more frames after both notices are there.
  await page.waitForTimeout(300)
  const positions = await page.evaluate(
    () => (window as unknown as { linkPositions: number[] }).linkPositions,
  )
  expect(positions.length).toBeGreaterThan(0)
  expect(new Set(positions).size, `Positionen: ${positions.join(', ')}`).toBe(1)
})

test('KI-Einstellungen: Modell aus der Liste des Anbieters oder frei wählen, Links in neuem Tab, leeres Schlüsselfeld', async ({
  page,
}) => {
  await signIn(page, testAccounts.einstellungen)
  const saved = await fakeSettingsApi(
    page,
    {
      revision: 1,
      analysisReady: true,
      providers: {
        ...presets,
        anthropic: {
          ...presets.anthropic,
          keySource: 'settings',
          keyHint: 'R2S3',
          keyRevision: 1,
          keyChanged: {
            at: '2026-11-22T05:00:00.000Z',
            by: 'Einstellungen.Test',
          },
        },
      },
    },
    {
      models: {
        anthropic: {
          models: [
            'claude-opus-5-5',
            'claude-sonnet-5-5',
            'claude-erfunden-e2e-7',
          ],
          problem: null,
        },
      },
    },
  )
  await page.goto('/einstellungen/ki')

  // With a stored key: the provider's models, the recommended ones on top.
  const anthropic = page.getByLabel('Modell für Anthropic (Claude)')
  await expect(
    anthropic.getByRole('option', { name: 'claude-erfunden-e2e-7' }),
  ).toBeAttached()
  await expect(anthropic.getByRole('option').first()).toHaveText(
    'claude-opus-5-5: gründlich, auch bei schwierigen Briefen; mittlerer Preis (Voreinstellung)',
  )
  await anthropic.selectOption('claude-erfunden-e2e-7')
  await expect(
    page.getByText(
      'Gespeichert: Modell für Anthropic (Claude) ist claude-erfunden-e2e-7.',
    ),
  ).toBeVisible()

  // Without a key: the fixed list, and another name can be entered.
  const openAi = page.getByLabel('Modell für OpenAI (ChatGPT)')
  await expect(openAi.getByRole('option')).toHaveText([
    'gpt-6.2-sol: gut für die meisten Briefe; günstig (Voreinstellung)',
    'gpt-6.2-astra: das stärkste Modell von OpenAI; teuer',
    'gpt-6-luna: sehr schnell, für einfache Briefe; sehr günstig',
    'Anderes Modell eintragen …',
  ])
  await openAi.selectOption({ label: 'Anderes Modell eintragen …' })
  await page
    .getByLabel('Name des Modells für OpenAI (ChatGPT)')
    .fill('gpt-6.3-erfunden')
  await expectNoHorizontalOverflow(page)
  await page
    .getByRole('region', { name: 'KI-Auswertung' })
    .getByRole('button', { name: 'Modell speichern', exact: true })
    .click()
  await expect(
    page.getByText(
      'Gespeichert: Modell für OpenAI (ChatGPT) ist gpt-6.3-erfunden.',
    ),
  ).toBeVisible()

  // All six external provider links open in a new tab.
  const links = page.getByRole('main').getByRole('link')
  await expect(links).toHaveCount(6)
  for (const link of await links.all()) {
    await expect(link).toHaveAttribute('target', '_blank')
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    await expect(link).toHaveAttribute('href', /^https:\/\//u)
  }
  await expect(
    page.getByRole('link', { name: /Schlüsselverwaltung von OpenAI/u }),
  ).toHaveAttribute('href', 'https://platform.openai.com/api-keys')

  // The key field is empty and only names the last four characters.
  const keys = keySection(page, 'Anthropic (Claude)')
  const field = keys.getByLabel('Neuer Schlüssel')
  await field.click()
  await expect(field).toHaveValue('')
  await expect(field).toHaveAttribute(
    'placeholder',
    'Schlüssel ist gespeichert (endet auf …R2S3). Zum Ersetzen neuen Schlüssel eintragen.',
  )
  await keys.getByRole('button', { name: 'Schlüssel ersetzen' }).click()
  await expect(
    keys.getByText(
      'Du hast keinen neuen Schlüssel eingetragen. Der gespeicherte Schlüssel bleibt unverändert.',
    ),
  ).toBeVisible()
  await expect(
    keys.getByText('Schlüssel hinterlegt (endet auf …R2S3)'),
  ).toBeVisible()
  await expectNoHorizontalOverflow(page)

  expect(saved).toEqual([
    {
      method: 'PATCH',
      path: '/api/settings/ai',
      body: { models: { anthropic: 'claude-erfunden-e2e-7' } },
    },
    {
      method: 'PATCH',
      path: '/api/settings/ai',
      body: { models: { openai: 'gpt-6.3-erfunden' } },
    },
  ])
})

test.describe('KI-Einstellungen ohne Netz', () => {
  test.use({ serviceWorkers: 'block' })

  test('Der Schalter für automatische Analyse springt ohne Netz zurück und speichert nicht nach', async ({
    network,
    page,
  }) => {
    await signIn(page, testAccounts.einstellungen)
    const changes = await fakeSettingsApi(page, {
      analysis: { automatic: true, delayMinutes: 10 },
    })
    await page.goto('/einstellungen/ki')
    const automatic = page.getByRole('radiogroup', {
      name: 'Briefe automatisch analysieren',
    })
    const on = automatic.getByRole('radio', { name: 'An' })
    const off = automatic.getByRole('radio', { name: 'Aus' })
    await expect(on).toBeChecked()
    let writes = 0
    page.on('request', (request) => {
      if (
        new URL(request.url()).pathname === '/api/settings/ai/analysis' &&
        request.method() === 'PATCH'
      )
        writes++
    })
    await network.whileOffline(page, async () => {
      await off.click()
      await expect(
        page.getByText(
          'Keine Verbindung. Es wurde nichts gespeichert. Versuch es noch einmal, wenn du wieder online bist.',
          { exact: false },
        ),
      ).toBeVisible()
      await expect(off).not.toHaveAttribute('aria-busy', 'true')
      expect(writes).toBe(0)
    })
    const saved = await page.evaluate(async () => {
      const response = await fetch('/api/settings/ai')
      return ((await response.json()) as { analysis: { automatic: boolean } })
        .analysis.automatic
    })
    expect(saved).toBe(true)
    await expect(on).toBeChecked()
    await expect(on).not.toHaveAttribute('aria-disabled', 'true')
    expect(writes).toBe(0)
    expect(changes).toEqual([])
  })
})

const aiSettingsRoute = '**/api/settings/ai'
const analysisPolicyRoute = '**/api/settings/ai/analysis'

function automaticOptions(page: Page) {
  const group = page.getByRole('radiogroup', {
    name: 'Briefe automatisch analysieren',
  })
  return {
    on: group.getByRole('radio', { name: 'An' }),
    off: group.getByRole('radio', { name: 'Aus' }),
  }
}

function requestDetails(request: Request) {
  const { pathname, search } = new URL(request.url())
  return {
    method: request.method(),
    path: pathname + search,
    body: request.postData() === null ? null : request.postDataJSON(),
  }
}

async function restoreAutomaticAnalysis(page: Page) {
  const { on } = automaticOptions(page)
  await expect(on).toBeVisible()
  if (await on.isChecked()) return
  const patch = page.waitForRequest(
    (request) =>
      new URL(request.url()).pathname === '/api/settings/ai/analysis' &&
      request.method() === 'PATCH',
  )
  await on.click()
  expect(requestDetails(await patch)).toEqual({
    method: 'PATCH',
    path: '/api/settings/ai/analysis',
    body: { automatic: true, ifRevision: expect.any(Number) },
  })
  await expect(
    page.getByText('Gespeichert: Automatische Analyse ist an.'),
  ).toBeVisible()
}

test.describe('Zustand der KI-Einstellungen am Testserver', () => {
  test.use({ serviceWorkers: 'block' })

  test('Zeigt die laufende Automatik-Änderung und lädt den gespeicherten Wert erneut', async ({
    page,
  }) => {
    // A stand-in for the settings API: the real one is shared by all views
    // running at the same time, and other tests depend on its policy.
    const saved = await fakeSettingsApi(page, {
      analysis: { automatic: true, delayMinutes: 10 },
    })
    await signIn(page, testAccounts.einstellungen)
    await page.goto('/einstellungen/ki')
    const { on, off } = automaticOptions(page)
    await expect(on).toBeChecked()

    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    const captured = page.waitForRequest(
      (request) =>
        new URL(request.url()).pathname === '/api/settings/ai/analysis' &&
        request.method() === 'PATCH',
    )
    // Registered after the stand-in, so it sees the write first and hands
    // it on once released.
    async function holdPatch(route: Route) {
      if (route.request().method() !== 'PATCH') return route.fallback()
      await held
      await route.fallback()
    }
    await page.route(analysisPolicyRoute, holdPatch)
    try {
      await off.click()
      expect(requestDetails(await captured)).toEqual({
        method: 'PATCH',
        path: '/api/settings/ai/analysis',
        body: { automatic: false },
      })
      await expect(
        page.getByText(
          'Deine Änderung wird gespeichert. Wohin Briefe gehen, steht hier, sobald PostFuchs antwortet.',
          { exact: false },
        ),
      ).toBeVisible()
      await expect(off).toBeChecked()
      await expect(off).toHaveAttribute('aria-busy', 'true')
      await expect(on).toHaveAttribute('aria-disabled', 'true')
      await expect(
        page
          .getByRole('region', { name: 'Wann Briefe an die KI gehen' })
          .locator('p')
          .filter({ hasText: /^Wird gespeichert …$/u }),
      ).toBeVisible()
      release()
      await expect(
        page.getByText('Gespeichert: Automatische Analyse ist aus.'),
      ).toBeVisible()
      expect(saved).toEqual([
        {
          method: 'PATCH',
          path: '/api/settings/ai/analysis',
          body: { automatic: false },
        },
      ])
      await page.reload()
      await expect(off).toBeChecked()
      await expect(on).not.toBeChecked()
    } finally {
      release()
      await page.unroute(analysisPolicyRoute, holdPatch)
    }
  })

  test.describe('mit unterbrochenen Anfragen', () => {
    test('Zeigt nach zwei fehlgeschlagenen Anfragen einen unklaren Stand und lädt neu', async ({
      page,
      network,
    }) => {
      // Both requests are aborted in the browser, so the shared server never
      // sees the write; the test runs in every view.
      await signIn(page, testAccounts.einstellungen)
      await page.goto('/einstellungen/ki')
      const { on, off } = automaticOptions(page)
      await expect(on).toBeChecked()

      const failed: ReturnType<typeof requestDetails>[] = []
      let failNextRead = false
      async function abortPatch(route: Route) {
        if (route.request().method() !== 'PATCH') return route.fallback()
        failed.push(requestDetails(route.request()))
        failNextRead = true
        await route.abort()
      }
      async function abortCheck(route: Route) {
        if (route.request().method() !== 'GET' || !failNextRead)
          return route.fallback()
        failed.push(requestDetails(route.request()))
        failNextRead = false
        await route.abort()
      }
      await page.route(analysisPolicyRoute, abortPatch)
      await page.route(aiSettingsRoute, abortCheck)
      try {
        await network.aborted(
          page,
          [
            ['PATCH', '/api/settings/ai/analysis'],
            ['GET', '/api/settings/ai'],
          ],
          async () => {
            await off.click()
            await expect(
              page.getByText('Stand unklar', { exact: true }),
            ).toBeVisible()
          },
        )
        await expect(
          page.getByText(
            'PostFuchs konnte die Einstellungen gerade nicht lesen. Ob und wohin Briefe von selbst gehen, ist deshalb unklar.',
          ),
        ).toBeVisible()
        await expect(on).not.toBeChecked()
        await expect(off).not.toBeChecked()
        expect(failed).toEqual([
          {
            method: 'PATCH',
            path: '/api/settings/ai/analysis',
            body: { automatic: false },
          },
          { method: 'GET', path: '/api/settings/ai', body: null },
        ])
        await page.unroute(analysisPolicyRoute, abortPatch)
        await page.unroute(aiSettingsRoute, abortCheck)

        const reload = page.waitForRequest(
          (request) =>
            new URL(request.url()).pathname === '/api/settings/ai' &&
            request.method() === 'GET',
        )
        await page.getByRole('button', { name: 'Neu laden' }).click()
        expect(requestDetails(await reload)).toEqual({
          method: 'GET',
          path: '/api/settings/ai',
          body: null,
        })
        await expect(on).toBeChecked()
        await expect(
          page.getByText('Stand unklar', { exact: true }),
        ).toBeHidden()
      } finally {
        await page.unroute(analysisPolicyRoute, abortPatch)
        await page.unroute(aiSettingsRoute, abortCheck)
        await page.reload()
        await restoreAutomaticAnalysis(page)
      }
    })
  })
})
