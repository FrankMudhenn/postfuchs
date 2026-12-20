import type { Page } from '@playwright/test'
import { testAccounts } from '../seed/konten.mjs'
import { viewContracts } from '../seed/vertraege.mjs'
import { viewSenders } from '../seed/zahlungen.mjs'
import { expect, test } from '../support/fixtures'
import { signIn } from '../support/session'

function helpButton(page: Page) {
  return page.getByRole('button', {
    name: 'Hilfe: Was kann ich hier machen?',
    exact: true,
  })
}

function helpDialog(page: Page) {
  return page.getByRole('dialog', {
    name: 'Was kann ich hier machen?',
    exact: true,
  })
}

async function checkHelp(page: Page, title: string) {
  const button = helpButton(page)
  const dialog = helpDialog(page)
  await expect(dialog).toHaveCount(0)
  await button.click()
  await expect(dialog).toBeVisible()
  await expect(dialog.getByText(title, { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(button).toBeFocused()
}

function letters(page: Page) {
  return page.getByRole('region', { name: 'Briefe', exact: true })
}

/** Removes a transfer a test created, through the API like the page does. */
async function undoTransfer(page: Page, id: number) {
  const session = (await (
    await page.request.get('/api/auth/session')
  ).json()) as { csrfToken?: string; account?: { id: number } }
  const response = await page.request.post(`/api/transfers/${id}/undo`, {
    // Every write names the account of the page (#209).
    headers: {
      'x-csrf-token': session.csrfToken ?? '',
      'x-postfuchs-account': String(session.account?.id ?? ''),
    },
    data: { paymentIds: [] },
  })
  // 404: the page had already undone it before the test stopped.
  expect([200, 404]).toContain(response.status())
}

test.describe('Hilfe nach der Anmeldung', () => {
  /** A transfer this test created and has not undone yet. */
  let createdTransfer: number | undefined

  test.beforeEach(async ({ page }) => {
    createdTransfer = undefined
    await signIn(page, testAccounts.startseite)
  })

  // A failed or timed-out test must not leave its transfer at the shared
  // seed sender, where a retry or another test would see it.
  test.afterEach(async ({ page }) => {
    if (createdTransfer !== undefined) await undoTransfer(page, createdTransfer)
  })

  for (const [path, title] of [
    ['/zu-erledigen', 'Zu erledigen'],
    ['/ablage', 'Ablage'],
    ['/papierkorb', 'Papierkorb'],
    ['/vertraege', 'Verträge und Versicherungen'],
    ['/absender', 'Absender'],
    ['/fragen', 'Fragen an deine Briefe'],
    ['/einstellungen', 'Einstellungen'],
    ['/einstellungen/ki', 'KI-Anbieter'],
    ['/einstellungen/scanner', 'Scanner'],
    ['/einstellungen/speicher', 'Speicher und Sicherung'],
    ['/einstellungen/ablage-regeln', 'Ablage-Regeln'],
    ['/einstellungen/kalender', 'Kalender'],
    ['/einstellungen/konten', 'Konten'],
    ['/einstellungen/status', 'Systemstatus'],
    ['/einstellungen/ueber', 'Über PostFuchs'],
    ['/gibt-es-nicht', 'Seite nicht gefunden'],
  ] as const) {
    test(`Hilfe zu ${title}`, async ({ page }) => {
      await page.goto(path)
      await checkHelp(page, title)
    })
  }

  test('Ausführliche Hilfe lässt sich per Tastatur öffnen und scrollt mit der Fläche', async ({
    page,
  }) => {
    await page.goto('/zu-erledigen')
    const button = helpButton(page)
    await button.focus()
    await page.keyboard.press('Enter')
    const dialog = helpDialog(page)
    const more = dialog.getByRole('button', {
      name: 'Ausführliche Hilfe',
      exact: true,
    })
    await expect(more).toHaveAttribute('aria-expanded', 'false')
    await page.keyboard.press('Tab')
    await expect(more).toBeFocused()
    await page.keyboard.press('Enter')
    const heading = dialog.getByRole('heading', {
      name: 'Als bezahlt markieren',
      exact: true,
    })
    await expect(heading).toBeVisible()
    const jump = dialog
      .getByRole('navigation', { name: 'Abschnitte', exact: true })
      .getByRole('button', { name: 'Als bezahlt markieren', exact: true })
    await jump.focus()
    await page.keyboard.press('Enter')
    await expect(heading).toBeFocused()
    await expect(heading).toBeInViewport()
    const sizes = await dialog.evaluate((element) => ({
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
    }))
    expect(sizes.scrollHeight).toBeLessThanOrEqual(sizes.clientHeight)

    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(button).toBeFocused()
  })

  test('Hilfe beim Zuordnen ändert die Ablage nicht', async ({ page }) => {
    const summary = `Infobrief ohne Zahlung ${test.info().project.name}`
    await page.goto(`/ablage?q=${encodeURIComponent(summary)}`)
    const assign = letters(page)
      .getByRole('listitem')
      .filter({ hasText: summary })
      .getByRole('button', { name: /^Zuordnen: /u })
    await expect(assign).toBeEnabled()
    let changes = 0
    page.on('request', (request) => {
      if (
        ['POST', 'PATCH', 'PUT', 'DELETE'].includes(request.method()) &&
        new URL(request.url()).pathname.startsWith('/api/')
      )
        changes++
    })
    await assign.click()
    const dialog = page.getByRole('dialog', { name: 'Zuordnen', exact: true })
    await dialog
      .getByRole('button', { name: 'Hilfe zu diesem Fenster', exact: true })
      .click()
    await expect(
      dialog.getByText(/^Hier legst du fest, wohin dieser Brief gehört\./u),
    ).toBeVisible()
    await dialog.getByRole('button', { name: 'Abbrechen', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    expect(changes).toBe(0)
  })

  test('Hilfe zu einem Brief aus der Ablage', async ({ page }) => {
    const view = test.info().project.name
    const summary = `Infobrief ohne Zahlung ${view}`
    await page.goto(`/ablage?q=${encodeURIComponent(summary)}`)
    await letters(page)
      .getByRole('listitem')
      .filter({ hasText: summary })
      .getByRole('link', { name: viewSenders(view).jump, exact: true })
      .click()
    await expect(page).toHaveURL(/\/ablage\/\d+(?:\?|$)/u)
    await checkHelp(page, 'Ein Brief')
  })

  test('Hilfe zu einer Zahlung aus Zu erledigen', async ({ page }) => {
    const view = test.info().project.name
    await page.goto('/zu-erledigen')
    await page
      .getByRole('combobox', { name: 'Absender', exact: true })
      .selectOption({ label: viewSenders(view).jump })
    await page
      .getByRole('region', { name: 'Zahlungen', exact: true })
      .getByRole('link', { name: `Sprungkasse ${view}`, exact: true })
      .click()
    await expect(page).toHaveURL(/\/zu-erledigen\/\d+(?:\?|$)/u)
    await checkHelp(page, 'Eine Zahlung')
  })

  test('Hilfe zu einem Vertrag aus der Vertragsliste', async ({ page }) => {
    const { household } = viewContracts(test.info().project.name)
    await page.goto('/vertraege')
    await page
      .getByRole('region', { name: 'Versicherung', exact: true })
      .getByRole('link', { name: household, exact: true })
      .click()
    await expect(page).toHaveURL(/\/vertraege\/\d+(?:\?|$)/u)
    await checkHelp(page, 'Ein Vertrag')
  })

  test('Hilfe zu einem Absender und seiner Überweisung', async ({ page }) => {
    const { project, retry } = test.info()
    const sender = viewSenders(project.name).jump
    await page.goto('/absender')
    await page.getByRole('searchbox', { name: 'Absender suchen' }).fill(sender)
    await page
      .getByRole('main')
      .getByRole('link')
      .filter({ has: page.getByText(sender, { exact: true }) })
      .click()
    await expect(page).toHaveURL(/\/absender\/\d+(?:\?|$)/u)
    await checkHelp(page, 'Ein Absender')

    await page
      .getByRole('button', { name: 'Überweisung ohne Brief eintragen' })
      .click()
    const create = page.getByRole('dialog', {
      name: 'Überweisung ohne Brief eintragen',
    })
    const purpose = `Testüberweisung Hilfe ${project.name} ${retry + 1}`
    await create
      .getByRole('textbox', { name: 'Betrag', exact: true })
      .fill('1,23')
    await create
      .getByRole('textbox', { name: 'Zweck (freiwillig)' })
      .fill(purpose)
    const created = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/api/transfers',
    )
    await create.getByRole('button', { name: 'Eintragen', exact: true }).click()
    const response = await created
    expect(response.ok()).toBe(true)
    createdTransfer = ((await response.json()) as { id: number }).id
    await page
      .getByRole('table', { name: 'Zahlungshistorie' })
      .getByRole('row')
      .filter({ hasText: purpose })
      .getByRole('link', { name: 'Überweisung ansehen' })
      .click()
    await expect(page).toHaveURL(/\/ueberweisungen\/\d+(?:\?|$)/u)
    await checkHelp(page, 'Eine Überweisung')

    await page
      .getByRole('button', { name: 'Rückgängig (ganze Überweisung)' })
      .click()
    await page
      .getByRole('dialog', { name: 'Überweisung rückgängig machen' })
      .getByRole('button', { name: 'Rückgängig', exact: true })
      .click()
    await expect(
      page.getByText('Überweisung entfernt.', { exact: true }),
    ).toBeVisible()
    createdTransfer = undefined
  })

  test('Der Hilfe-Knopf scrollt mit der Ablage weg', async ({ page }) => {
    await page.goto('/ablage')
    await expect(letters(page).getByRole('listitem').nth(9)).toBeVisible()
    const button = helpButton(page)
    await expect(button).toBeInViewport()
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
    await expect
      .poll(async () => {
        const bounds = await button.boundingBox()
        return bounds ? bounds.y + bounds.height : Infinity
      })
      .toBeLessThanOrEqual(0)
    const floating = await button.evaluate((element) => {
      const positions = []
      for (
        let ancestor: Element | null = element;
        ancestor;
        ancestor = ancestor.parentElement
      ) {
        const { position } = getComputedStyle(ancestor)
        if (position === 'fixed' || position === 'sticky')
          positions.push(position)
      }
      return positions
    })
    expect(floating).toEqual([])
  })

  test('Bei 390 Pixeln passt die Kopfzeile und die Fläche hinter der Hilfe scrollt', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 480 })
    await page.goto('/ablage')

    const banner = page.getByRole('banner')
    const button = helpButton(page)
    const bounds = await banner.boundingBox()
    expect(bounds?.height).toBeCloseTo(103, 0)
    const helpBounds = await button.boundingBox()
    expect(helpBounds).not.toBeNull()
    for (const control of [
      banner.getByRole('link', { name: 'PostFuchs', exact: true }),
      banner.getByRole('link', { name: /^Einstellungen/u }),
      banner.getByRole('button', { name: 'Abmelden', exact: true }),
    ]) {
      const box = await control.boundingBox()
      expect(box).not.toBeNull()
      expect(box!.y + box!.height / 2).toBeCloseTo(
        helpBounds!.y + helpBounds!.height / 2,
        0,
      )
    }

    await button.click()
    const dialog = helpDialog(page)
    await expect(dialog).toBeVisible()
    const notes = dialog.getByRole('heading', { name: 'Gut zu wissen' })
    await notes.scrollIntoViewIfNeeded()
    await expect(notes).toBeInViewport()
    const lastNote = dialog.getByText(
      'Privat wird ein Brief über „Ablegen als“, über den Scan-Ordner „privat“ oder später am Brief mit „Doch privat“. Ein Ordner im Regal ändert daran nichts.',
      { exact: true },
    )
    await lastNote.scrollIntoViewIfNeeded()
    await expect(lastNote).toBeInViewport()
    const sizes = await dialog.evaluate((element) => ({
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
      overlayScroll: element.parentElement?.scrollTop ?? 0,
    }))
    expect(sizes.scrollHeight).toBeLessThanOrEqual(sizes.clientHeight + 1)
    expect(sizes.overlayScroll).toBeGreaterThan(0)
  })
})

test('Die Hilfe zur Anmeldung fragt den Server nicht ab', async ({ page }) => {
  let requests = 0
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/api/')) requests++
  })
  await page.goto('/anmelden')
  await expect(helpButton(page)).toBeVisible()
  const before = requests
  await checkHelp(page, 'Anmelden')
  expect(requests - before).toBe(0)
})

test('Die Hilfe lässt sich vollständig mit der Tastatur bedienen', async ({
  page,
}) => {
  await page.goto('/anmelden')
  const button = helpButton(page)
  await button.focus()
  await page.keyboard.press('Enter')
  const dialog = helpDialog(page)
  await expect(dialog).toBeVisible()
  const more = dialog.getByRole('button', {
    name: 'Ausführliche Hilfe',
    exact: true,
  })
  const done = dialog.getByRole('button', { name: 'Alles klar' })
  await page.keyboard.press('Tab')
  await expect(more).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(done).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(dialog.getByRole('button', { name: 'Schließen' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(more).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(done).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(dialog).toHaveCount(0)
  await expect(button).toBeFocused()
})
