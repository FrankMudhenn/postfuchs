import type { Page, Route } from '@playwright/test'
import { testAccounts } from '../seed/konten.mjs'
import { expect, test } from '../support/fixtures'
import { expectNoHorizontalOverflow, signIn } from '../support/session'

const questionsPath = '/api/questions'

const answer = {
  result: 'answer',
  answer: '<b>fett</b> und **Stern**\nZweite Zeile der Antwort',
  sources: [
    {
      documentId: 12,
      subject: 'Erfundene Jahresabrechnung',
      senderName: 'Stadtwerke Musterstadt',
      letterDate: '2026-11-20',
    },
  ],
  usedLetters: [
    {
      documentId: 12,
      subject: 'Erfundene Jahresabrechnung',
      senderName: 'Stadtwerke Musterstadt',
      letterDate: '2026-11-20',
    },
  ],
  excludedMatches: 0,
  provider: 'anthropic',
  model: 'claude-opus-5-5',
  cost: { currency: 'USD', microUsd: 18450 },
}

function field(page: Page) {
  return page.getByRole('textbox', {
    name: 'Was möchtest du wissen?',
    exact: true,
  })
}

function askButton(page: Page) {
  return page.getByRole('button', { name: 'Fragen', exact: true })
}

function questionCard(page: Page, question: string) {
  return page.getByRole('region', {
    name: `Deine Frage: ${question}`,
    exact: true,
  })
}

function navigation(page: Page) {
  return page.getByRole('banner').getByRole('navigation', {
    name: 'Hauptnavigation',
    exact: true,
  })
}

/** Answers POST /api/questions with `handle`; counts the requests. */
async function fakeQuestions(
  page: Page,
  handle: (route: Route, count: number) => Promise<void>,
) {
  const requests: unknown[] = []
  await page.route(`**${questionsPath}`, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    requests.push(route.request().postDataJSON())
    await handle(route, requests.length)
  })
  return requests
}

test.beforeEach(async ({ page }) => {
  await signIn(page, testAccounts.startseite)
})

test('Die Navigation hat fünf Bereiche, „Fragen“ öffnet die Seite', async ({
  page,
}) => {
  await expect(navigation(page).getByRole('link')).toHaveCount(5)
  const link = navigation(page).getByRole('link', {
    name: 'Fragen',
    exact: true,
  })
  await link.click()
  await expect(page).toHaveURL('/fragen')
  await expect(link).toHaveAttribute('aria-current', 'page')
  await expect(
    page.getByRole('heading', {
      level: 1,
      name: 'Fragen an deine Briefe',
      exact: true,
    }),
  ).toBeVisible()
  await expect(
    page.getByText('Fragen und Antworten werden nicht gespeichert.'),
  ).toBeVisible()
  await expectNoHorizontalOverflow(page)
})

// The test server has no AI key: this is the real answer of the server.
test('Ohne KI-Schlüssel sagt die Seite das und führt zu den KI-Einstellungen', async ({
  page,
  network,
}) => {
  await page.goto('/fragen')
  await field(page).fill('Wann muss ich die Stromrechnung bezahlen?')
  const card = questionCard(page, 'Wann muss ich die Stromrechnung bezahlen?')
  await network.httpError(page, 'POST', questionsPath, 409, async () => {
    await field(page).press('Enter')
    await expect(card.getByRole('alert')).toHaveText(
      'Für Fragen an deine Briefe fehlt ein KI-Schlüssel. Du kannst ihn in den Einstellungen eintragen.Zu den KI-Einstellungen',
    )
  })
  await expect(field(page)).toHaveValue(
    'Wann muss ich die Stromrechnung bezahlen?',
  )
  await card
    .getByRole('link', { name: 'Zu den KI-Einstellungen', exact: true })
    .click()
  await expect(page).toHaveURL('/einstellungen/ki')
  await expect(
    page.getByRole('heading', { level: 1, name: 'KI-Anbieter', exact: true }),
  ).toBeVisible()
})

test('Bei 320 Pixeln passen die fünf Bereiche ohne Umbruch und ohne Abschneiden', async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, 'Prüft die schmale Handy-Ansicht.')
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto('/fragen')
  await expect(
    page.getByRole('heading', { level: 1, name: 'Fragen an deine Briefe' }),
  ).toBeVisible()
  for (const name of [
    'Zu erledigen',
    'Ablage',
    'Verträge',
    'Absender',
    'Fragen',
  ]) {
    const link = navigation(page).getByRole('link', { name, exact: true })
    await expect(link).toBeVisible()
    const bounds = await link.boundingBox()
    if (!bounds) throw new Error(`${name} ist unsichtbar.`)
    expect(bounds.x).toBeGreaterThanOrEqual(0)
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(320)
    // The label is shown whole on one line.
    const label = link.getByText(name, { exact: true })
    const { scrollWidth, clientWidth, height, lineHeight } =
      await label.evaluate((element) => ({
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
        height: element.getBoundingClientRect().height,
        lineHeight: parseFloat(getComputedStyle(element).lineHeight),
      }))
    expect(scrollWidth).toBeLessThanOrEqual(clientWidth)
    expect(height).toBeLessThan(lineHeight * 1.5)
  }
  await expectNoHorizontalOverflow(page)
})

test.describe('mit nachgestellter Antwort des Servers', () => {
  // page.route does not see requests the service worker sends.
  test.use({ serviceWorkers: 'block' })

  test('Mit der Tastatur: Beispiel füllt nur das Feld, Eingabetaste fragt, Antwort erscheint als reiner Text', async ({
    page,
  }) => {
    const requests = await fakeQuestions(page, (route) =>
      route.fulfill({ json: answer }),
    )
    await page.goto('/fragen')
    const example = page.getByRole('button', {
      name: 'Bis wann kann ich den Handyvertrag kündigen?',
      exact: true,
    })
    await example.focus()
    await page.keyboard.press('Enter')
    await expect(field(page)).toHaveValue(
      'Bis wann kann ich den Handyvertrag kündigen?',
    )
    await expect(field(page)).toBeFocused()
    expect(requests).toEqual([])

    await page.keyboard.press('Enter')
    const card = questionCard(
      page,
      'Bis wann kann ich den Handyvertrag kündigen?',
    )
    await expect(
      card.getByText('<b>fett</b> und **Stern**', { exact: false }),
    ).toBeVisible()
    expect(requests).toEqual([
      { question: 'Bis wann kann ich den Handyvertrag kündigen?' },
    ])
    await expect(card.locator('b, strong')).toHaveCount(0)
    await expect(
      card.getByRole('heading', {
        level: 2,
        name: 'Deine Frage: Bis wann kann ich den Handyvertrag kündigen?',
      }),
    ).toBeFocused()
    await expect(
      card.getByRole('link', { name: 'Erfundene Jahresabrechnung' }).first(),
    ).toHaveAttribute('href', '/ablage/12')
    await expect(
      card.getByText(/^Kosten dieser Frage: 0,02\s\$$/u),
    ).toBeVisible()
    await expect(field(page)).toHaveValue('')

    // Leaving the page drops the answer.
    await navigation(page)
      .getByRole('link', { name: 'Ablage', exact: true })
      .click()
    await expect(page).toHaveURL(/\/ablage/u)
    await navigation(page)
      .getByRole('link', { name: 'Fragen', exact: true })
      .click()
    await expect(
      page.getByRole('heading', { level: 1, name: 'Fragen an deine Briefe' }),
    ).toBeVisible()
    await expect(
      page.getByRole('region', { name: /^Deine Frage/u }),
    ).toHaveCount(0)
    await expect(page.getByText('<b>fett</b>', { exact: false })).toHaveCount(0)
  })

  test('Während die Frage läuft, ist der Knopf gesperrt, und „Abbrechen“ bricht sie ab', async ({
    page,
    network,
  }) => {
    const held: Route[] = []
    await fakeQuestions(page, async (route) => {
      held.push(route)
    })
    await page.goto('/fragen')
    await field(page).fill('Wann kommt die Abrechnung?')
    const card = questionCard(page, 'Wann kommt die Abrechnung?')
    await network.aborted(page, [['POST', questionsPath]], async () => {
      await askButton(page).click()
      await expect(card.getByRole('status')).toHaveText(
        'Ich suche in deinen Briefen und frage die KI …',
      )
      await expect(askButton(page)).toBeDisabled()
      await card.getByRole('button', { name: 'Abbrechen', exact: true }).click()
    })
    await expect(card).toHaveCount(0)
    await expect(askButton(page)).toBeEnabled()
    await expect(field(page)).toHaveValue('Wann kommt die Abrechnung?')
  })

  test('Nach einem Fehler des Anbieters stellt „Noch einmal versuchen“ dieselbe Frage', async ({
    page,
    network,
  }) => {
    const requests = await fakeQuestions(page, (route, count) =>
      count === 1
        ? route.fulfill({
            status: 503,
            json: {
              code: 'question-provider-busy',
              message: 'Der KI-Anbieter ist gerade ausgelastet.',
            },
          })
        : route.fulfill({ json: { result: 'no-matches', excludedMatches: 2 } }),
    )
    await page.goto('/fragen')
    await field(page).fill('Wann kommt die Abrechnung?')
    const card = questionCard(page, 'Wann kommt die Abrechnung?')
    await network.httpError(page, 'POST', questionsPath, 503, async () => {
      await askButton(page).click()
      await expect(card.getByRole('alert')).toHaveText(
        'Der KI-Anbieter ist gerade ausgelastet. Bitte versuch es in einigen Minuten noch einmal.',
      )
    })
    await card
      .getByRole('button', { name: 'Noch einmal versuchen', exact: true })
      .click()
    await expect(
      card.getByText(
        'In deinen Briefen habe ich dazu nichts gefunden, das an die KI gehen darf. Es wurde nichts an die KI geschickt.',
      ),
    ).toBeVisible()
    await expect(
      card.getByText(
        '2 passende Briefe wurden nicht einbezogen, weil sie privat sind oder von diesem Anbieter noch nicht ausgewertet wurden.',
      ),
    ).toBeVisible()
    await expect(card.getByRole('alert')).toHaveCount(0)
    expect(requests).toEqual([
      { question: 'Wann kommt die Abrechnung?' },
      { question: 'Wann kommt die Abrechnung?' },
    ])
  })
})
