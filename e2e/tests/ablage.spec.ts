import type { FilterOptions } from '@postfuchs/shared'
import type { Page } from '@playwright/test'
import {
  ablageAccounts,
  correctionAttempts,
  correctionLetter,
  viewLetter,
} from '../seed/ablage.mjs'
import {
  filingRows as letters,
  filterFilingBySender,
  filterByTag,
  openFilingBasket,
  openFilingFilters,
  openShelf,
} from '../support/filing'
import { expect } from '../support/fixtures'
import { testServers } from '../support/servers.mjs'
import { expectNoHorizontalOverflow } from '../support/session'
import { signedInTest } from '../support/signed-in-test'

// These tests use their own server with only the filing data, so the count of
// all letters is fixed (#74). Tests that add or delete letters belong on the
// main server (see ablage-upload.spec.ts).
const { baseURL } = testServers().ablage

const test = signedInTest(
  ablageAccounts,
  'Kein Ablage-Testkonto für diese Ansicht.',
  baseURL,
)

test.use({ baseURL })

// The tests of one view run one after another in the same worker.
test.describe.configure({ mode: 'default' })

async function search(page: Page, text: string) {
  await page.getByLabel('Suche im Brieftext').fill(text)
  await expect.poll(() => new URL(page.url()).searchParams.get('q')).toBe(text)
}

// Until the unfiltered list shows, the list of the previous filters can still
// be on screen, and a count check could pass on it (issue #44).
/**
 * The count of the whole filing on the filing test server: the letter from
 * basis.mjs, the 21 hand-made letters of ablage.mjs and 4,973 bulk letters
 * (5,000 minus the 27 reserved for altbestand.mjs, which this server skips).
 */
const allLetters = '4.998 Briefe'

async function selectYear2025(page: Page) {
  const shelf = await openShelf(page)
  const years = shelf.getByRole('group', { name: 'Briefjahr' })
  const previous = years.getByRole('button', { name: 'Vorheriges Jahr' })
  await previous.click()
  await expect(years.getByText('2026', { exact: true })).toBeVisible()
  await previous.click()
  await expect(years.getByText('2025', { exact: true })).toBeVisible()
}

async function resetFilters(page: Page) {
  if (new URL(page.url()).searchParams.has('jahr')) {
    const shelf = await openShelf(page)
    await shelf.getByRole('button', { name: 'Alle Jahre', exact: true }).click()
  }
  const filters = await openFilingFilters(page)
  await filters.getByRole('button', { name: 'Filter zurücksetzen' }).click()
  await expect(
    page
      .getByRole('region', { name: 'Briefe' })
      .getByText(allLetters, { exact: true }),
  ).toBeVisible()
}

test.describe('ohne Anmeldung', () => {
  test.use({ storageState: { cookies: [], origins: [] } })

  test('Weder die Ablage noch ein PDF sind erreichbar', async ({ page }) => {
    await page.goto('/ablage')
    await expect(
      page.getByRole('heading', { name: 'Bei PostFuchs anmelden' }),
    ).toBeVisible()
    // Document 1 is the letter from e2e/seed/basis.mjs, which has a PDF.
    for (const path of [
      '/api/documents',
      '/api/documents/1',
      '/api/documents/1/pdf',
      '/api/documents/1/pages/1',
    ]) {
      const response = await page.request.get(path)
      expect(response.status(), path).toBe(401)
    }
  })
})

test('Die Brieftextsuche behält ein Leerzeichen beim Weitertippen', async ({
  page,
}) => {
  await page.goto('/ablage?ordner=alle')
  const search = page.getByRole('searchbox', { name: 'Suche im Brieftext' })
  await search.pressSequentially('abc ')
  await expect(page).toHaveURL('/ablage?ordner=alle&q=abc')
  await expect(search).toHaveValue('abc ')
  await search.pressSequentially('def')
  await expect(search).toHaveValue('abc def')
  await expect(page).toHaveURL('/ablage?ordner=alle&q=abc+def')
})

test('Ein zweiter Klick auf „Analysieren“ sendet keine zweite Anfrage', async ({
  page,
}) => {
  await page.goto('/ablage?ordner=alle')
  await filterFilingBySender(page, 'Finanzamt Beispielstadt')
  const list = page.getByRole('region', { name: 'Briefe' })
  await expect(list.getByText('2 Briefe', { exact: true })).toBeVisible()
  const all = list.getByRole('checkbox', {
    name: 'Alle auf dieser Seite in den Korb',
  })
  await all.check()
  const basket = await openFilingBasket(page)
  const analyze = basket.getByRole('button', {
    name: /^(Analysieren|Analyse wird gestartet …)$/u,
  })
  let sent: number[] = []
  let release!: () => void
  const ready = new Promise<void>((resolve) => {
    release = resolve
  })
  let requests = 0
  await page.route('**/api/documents/analyze', async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    requests += 1
    await ready
    const { letters } = route.request().postDataJSON() as {
      letters: { id: number; revision: number }[]
    }
    sent = letters.map(({ id }) => id)
    await route.fulfill({ json: { queued: 2, queuedIds: sent, skipped: [] } })
  })
  try {
    await analyze.click()
    await expect.poll(() => requests).toBe(1)
    await expect(analyze).toHaveText('Analyse wird gestartet …')
    await expect(analyze).toHaveAttribute('aria-busy', 'true')
    await expect(analyze).toBeDisabled()
    // Trash does not wait for the analysis (#293).
    const trash = basket.getByRole('button', {
      name: 'In den Papierkorb',
      exact: true,
    })
    await expect(trash).toBeEnabled()
    await expect(trash).not.toHaveAttribute('aria-busy', 'true')
    await analyze.click({ force: true })
    expect(requests).toBe(1)
  } finally {
    release()
  }
  await expect(
    page.getByText('2 Briefe werden analysiert.', { exact: true }),
  ).toBeVisible()
  // Exactly the two letters of the seed for this sender were sent, asked of
  // the server, not of the page; both left the basket.
  expect(new Set(sent).size).toBe(2)
  const response = await page.request.get(
    `/api/documents/selection?ids=${sent.join(',')}`,
  )
  expect(response.ok()).toBe(true)
  const { items } = (await response.json()) as {
    items: { summary: string | null }[]
  }
  expect(items.map(({ summary }) => summary).sort()).toEqual([
    'Einkommensteuerbescheid 2023',
    'Hinweis zur Grundsteuer',
  ])
  await expect(
    list.getByRole('checkbox', { name: /^In den Korb: /u, checked: true }),
  ).toHaveCount(0)
  await expect(all).not.toBeChecked()
  await all.check()
  await openFilingBasket(page)
  await expect(analyze).toBeEnabled()
  await expect(
    basket.getByRole('button', { name: 'In den Papierkorb', exact: true }),
  ).toBeEnabled()
  expect(requests).toBe(1)
})

test('Liste, Suche und Filter liefern das Erwartete, auch kombiniert', async ({
  page,
}) => {
  await page.goto('/')
  const navigation = page.getByRole('navigation', {
    name: 'Hauptnavigation',
  })
  await navigation.getByRole('link', { name: 'Ablage' }).click()
  await expect(page.getByRole('heading', { name: 'Ablage' })).toBeVisible()
  const shelf = await openShelf(page)
  await shelf.getByRole('link', { name: /^Alle Briefe,/u }).click()
  const list = page.getByRole('region', { name: 'Briefe' })
  await expect(list.getByText(allLetters, { exact: true })).toBeVisible()
  await expect(
    letters(page).getByRole('link', { name: 'Stadtwerke Musterstadt' }),
  ).toBeVisible()

  await search(page, 'Zitronenfalter')
  await expect(list.getByText('1 Brief', { exact: true })).toBeVisible()
  await expect(letters(page)).toHaveCount(1)
  await expect(letters(page)).toContainText('Finanzamt Beispielstadt')
  await expect(letters(page)).toContainText('Einkommensteuerbescheid 2023')

  await page.getByLabel('Suche im Brieftext').fill('')
  await expect(page).toHaveURL('/ablage?ordner=alle')
  await filterFilingBySender(page, 'Finanzamt Beispielstadt')
  await expect(list.getByText('2 Briefe', { exact: true })).toBeVisible()
  await selectYear2025(page)
  await expect(list.getByText('2025 · 1 Brief', { exact: true })).toBeVisible()
  await expect(letters(page)).toContainText('Hinweis zur Grundsteuer')
  await expect(page).toHaveURL(/absender=\d+/u)
  await expect(page).toHaveURL(/jahr=2025/u)

  // The view can be found again through its address.
  await page.reload()
  await expect(list.getByText('2025 · 1 Brief', { exact: true })).toBeVisible()
  await expect(
    (await openShelf(page))
      .getByRole('group', { name: 'Briefjahr' })
      .getByText('2025', { exact: true }),
  ).toBeVisible()
  await expect(letters(page)).toContainText('Hinweis zur Grundsteuer')

  // Two notices are seeded, and two letters with the tag "Steuer": only both
  // filters together leave the income tax notice (#55).
  await resetFilters(page)
  await page.getByLabel('Typ').selectOption({ label: 'Bescheid' })
  await expect(list.getByText('2 Briefe', { exact: true })).toBeVisible()
  await filterByTag(page, 'Steuer')
  await expect(page).toHaveURL(/typ=bescheid/u)
  await expect(page).toHaveURL(/schlagwort=Steuer/u)
  await expect(list.getByText('1 Brief', { exact: true })).toBeVisible()
  await expect(letters(page)).toHaveCount(1)
  await expect(letters(page)).toContainText('Einkommensteuerbescheid 2023')

  // Two unreadable letters are seeded, from 2024 and 2025.
  await resetFilters(page)
  await page.getByLabel('Status').selectOption({ label: 'Fehlgeschlagen' })
  for (const name of ['unlesbarer-scan-2024.pdf', 'unlesbarer-scan-2025.pdf']) {
    await expect(letters(page).getByRole('link', { name })).toBeVisible()
  }
  await selectYear2025(page)
  await expect(page).toHaveURL(/status=fehler/u)
  await expect(page).toHaveURL(/jahr=2025/u)
  await expect(list.getByText('2025 · 1 Brief', { exact: true })).toBeVisible()
  await expect(letters(page)).toHaveCount(1)
  await expect(
    letters(page).getByRole('link', { name: 'unlesbarer-scan-2025.pdf' }),
  ).toBeVisible()
  await expect(letters(page)).toContainText('Fehlgeschlagen')

  await resetFilters(page)
  await page
    .getByLabel('Quelle', { exact: true })
    .selectOption({ label: 'Privat' })
  // The seeded private letter is there, and every letter shown is private.
  await expect(
    letters(page).filter({ hasText: 'Hausarztpraxis Sonnenweg' }),
  ).toHaveCount(1)
  await expect(letters(page).filter({ hasNotText: 'Privat' })).toHaveCount(0)

  await expectNoHorizontalOverflow(page)
  await navigation.getByRole('link', { name: 'Verträge' }).click()
  await expect(page.getByRole('heading', { name: 'Verträge' })).toBeVisible()
  await expectNoHorizontalOverflow(page)
})

test('Die Liste bleibt mit 5.000 Briefen flüssig', async ({ page }) => {
  const started = Date.now()
  await page.goto('/ablage?ordner=alle')
  await expect(letters(page)).toHaveCount(50)
  expect(Date.now() - started).toBeLessThan(5000)

  await page
    .getByRole('navigation', { name: 'Seiten oben' })
    .getByRole('button', { name: 'Letzte Seite' })
    .click()
  await expect(letters(page)).toHaveCount(48)
  await expectNoHorizontalOverflow(page)
})

test('Die Brief-Ansicht zeigt das PDF und die Angaben', async ({
  page,
  isMobile,
}) => {
  await page.goto('/ablage?q=Musterrechnung')
  await letters(page)
    .getByRole('link', { name: 'Stadtwerke Musterstadt' })
    .click()
  await expect(
    page.getByRole('heading', { name: 'Rechnung von Stadtwerke Musterstadt' }),
  ).toBeVisible()
  await expect(page.getByLabel('Absender', { exact: true })).toHaveValue(
    'Stadtwerke Musterstadt',
  )
  await expect(page.getByLabel('Datum')).toHaveValue('01.11.2026')
  await expect(page.getByLabel('Kurzfassung')).toHaveValue(
    'Abschlag für Strom im November',
  )

  if (isMobile) {
    // Phones show the page images, because Android opens PDFs outside the page.
    const image = page.getByRole('img', { name: 'Seite 1' })
    await expect(image).toBeVisible()
    await expect
      .poll(() =>
        image.evaluate((element: HTMLImageElement) => element.naturalWidth),
      )
      .toBeGreaterThan(0)
  } else {
    const frame = page.locator('iframe[title^="PDF:"]')
    await expect(frame).toBeVisible()
    const source = await frame.getAttribute('src')
    const response = await page.request.get(source ?? '')
    expect(response.status()).toBe(200)
    expect(response.headers()['content-type']).toBe('application/pdf')
    expect((await response.body()).subarray(0, 5).toString()).toBe('%PDF-')
  }
  await expect(page.getByRole('link', { name: 'PDF öffnen' })).toBeVisible()
  await expectNoHorizontalOverflow(page)
})

test.describe('Brief mit fehlendem Original', () => {
  test('zeigt den Hinweis und lässt die Briefseite weiter bedienen', async ({
    page,
    network,
    isMobile,
  }) => {
    await page.goto('/ablage')
    await openFilingFilters(page)
    await page.getByLabel('Status').selectOption({ label: 'Fehlgeschlagen' })
    const link = letters(page).getByRole('link', {
      name: 'unlesbarer-scan-2024.pdf',
    })
    const id = await link.getAttribute('data-letter-id')
    const open = async () => {
      await link.click()
      await expect(
        page.getByText('Das Original fehlt im Archiv.', { exact: true }),
      ).toBeVisible()
    }
    // Only the wide layout embeds the PDF. On phones the link is still available.
    if (isMobile) await open()
    else
      await network.httpError(
        page,
        'GET',
        `/api/documents/${id}/pdf`,
        404,
        open,
      )
    const pdf = page.getByRole('link', { name: 'PDF öffnen' })
    await expect(pdf).toBeVisible()
    await expect(pdf).toHaveAttribute('href', `/api/documents/${id}/pdf`)
    const response = await page.request.get((await pdf.getAttribute('href'))!)
    expect(response.status()).toBe(404)
    expect(await response.json()).toEqual({
      code: 'file-unavailable',
      message: 'Die Datei zu diesem Brief ist nicht verfügbar.',
    })
    await page.getByRole('button', { name: 'Text', exact: true }).click()
    await expect(
      page.getByText('Zu diesem Brief gibt es keinen erkannten Text.'),
    ).toBeVisible()
  })
})

test('Eine Korrektur bleibt nach dem Neuladen und ist als Handeingabe erkennbar', async ({
  page,
}, testInfo) => {
  // Every run corrects a letter of its own, so a retry starts from the same
  // untouched letter as the first run (#55).
  if (testInfo.retry >= correctionAttempts) {
    throw new Error(
      'Für diese Wiederholung ist kein eigener Korrekturbrief angelegt (e2e/seed/ablage.mjs).',
    )
  }
  const names = correctionLetter(testInfo.project.name, testInfo.retry)
  await page.goto('/ablage')
  await search(page, names.summary)
  await letters(page).getByRole('link', { name: names.sender }).click()
  // The letter is still as the analysis left it.
  await expect(page.getByLabel('Kurzfassung')).toHaveValue(names.summary)
  const details = page.locator('section').filter({
    has: page.getByRole('heading', { name: 'Angaben', exact: true }),
  })
  const type = details.getByRole('combobox', { name: 'Typ', exact: true })
  await expect(type).toHaveValue('info')
  await expect(details.getByText('von Hand', { exact: true })).toHaveCount(0)

  const corrected = `Von Hand korrigiert (${testInfo.project.name})`
  await page.getByLabel('Kurzfassung').fill(corrected)
  await type.selectOption({ label: 'Mahnung' })
  await expect(
    page.getByText('Typ gespeichert.', { exact: true }),
  ).toBeVisible()
  await details.getByRole('button', { name: 'Speichern', exact: true }).click()
  await expect(
    page.getByText('Angaben gespeichert.', { exact: true }),
  ).toBeVisible()

  await page.reload()
  await expect(page.getByLabel('Kurzfassung')).toHaveValue(corrected)
  await expect(type).toHaveValue('mahnung')
  await expect(details.getByText('von Hand', { exact: true })).toHaveCount(2)

  const tags = page.getByRole('region', { name: 'Schlagworte' })
  const tag = `Handschlagwort ${testInfo.project.name}`
  await tags.getByLabel('Neues Schlagwort').fill(tag)
  await tags.getByRole('button', { name: 'Hinzufügen' }).click()
  await expect(tags.getByRole('listitem')).toContainText([`${tag}(von Hand)`])
  await page.reload()
  await expect(tags.getByText(tag)).toBeVisible()
  await tags
    .getByRole('button', { name: `Schlagwort ${tag} entfernen` })
    .click()
  await expect(tags.getByText(tag)).toHaveCount(0)
  await page.reload()
  await expect(tags.getByText('Noch keine Schlagworte.')).toBeVisible()
  await expectNoHorizontalOverflow(page)
})

test('Filter bleiben nach dem Neuladen offen oder geschlossen und lassen sich einzeln entfernen', async ({
  page,
}) => {
  await page.goto('/ablage?ordner=alle')
  const filters = page.getByRole('search')
  const toggle = filters.getByRole('button', { name: /^Filter(?: \(\d+\))?$/u })
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(filters.getByRole('combobox', { name: 'Absender' })).toBeHidden()

  await filterFilingBySender(page, 'Finanzamt Beispielstadt', 'Finanzamt')
  await filters
    .getByRole('combobox', { name: 'Typ' })
    .selectOption({ label: 'Bescheid' })
  await expect(letters(page)).toHaveCount(1)
  await expect(letters(page)).toContainText('Einkommensteuerbescheid 2023')
  await expect(toggle).toHaveText('Filter (2)')

  await page.reload()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(filters.getByRole('combobox', { name: 'Absender' })).toHaveValue(
    'Finanzamt Beispielstadt',
  )
  await toggle.click()
  await page.reload()
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(filters.getByRole('combobox', { name: 'Absender' })).toBeHidden()

  const marks = filters.getByRole('list', { name: 'Aktive Filter' })
  await expect(marks.getByRole('listitem')).toHaveText([
    'Absender: Finanzamt Beispielstadt',
    'Typ: Bescheid',
  ])
  await marks.getByRole('button', { name: 'Filter Absender entfernen' }).click()
  await expect(marks.getByRole('listitem')).toHaveText(['Typ: Bescheid'])
  await expect(page).toHaveURL('/ablage?ordner=alle&typ=bescheid')
  await expect(letters(page)).toHaveCount(2)
  await expect(
    letters(page).filter({ hasText: 'Einkommensteuerbescheid 2023' }),
  ).toBeVisible()
  await expect(
    letters(page).filter({ hasText: 'Bescheid über Abfallgebühren' }),
  ).toBeVisible()
})

test('Das Zuordnen-Fenster speichert ein neues Schlagwort und einen Vorgang am Brief', async ({
  page,
}, testInfo) => {
  const names = viewLetter(testInfo.project.name, testInfo.retry)
  await page.goto('/ablage')
  await search(page, names.menuSender)
  await expect(letters(page)).toHaveCount(1)
  const assign = letters(page).getByRole('button', {
    name: `Zuordnen: Werbung von ${names.menuSender}`,
  })
  const dialog = page.getByRole('dialog', { name: 'Zuordnen' })
  const targets = dialog.getByRole('searchbox', { name: 'Ziele suchen' })
  const save = dialog.getByRole('button', { name: 'Übernehmen' })
  await assign.click()
  await targets.fill(names.tag)
  const tag = dialog.getByRole('checkbox', { name: names.tag, exact: true })
  const create = dialog.getByRole('button', {
    name: `+ Schlagwort „${names.tag}“ neu anlegen`,
  })
  await expect(tag.or(create)).toBeVisible()
  if (await create.isVisible()) await create.click()
  else await tag.check()
  await save.click()
  await expect(dialog).toBeHidden()
  await expect(
    page.getByText(`Zugeordnet: Schlagwort ${names.tag}.`),
  ).toBeVisible()
  await expect(letters(page)).toContainText(names.tag)

  await assign.click()
  await targets.fill(names.caseTitle)
  const choice = dialog.getByRole('radio', {
    name: names.caseTitle,
    exact: true,
  })
  await choice.check()
  await save.click()
  await expect(dialog).toBeHidden()
  await expect(
    page.getByText(`Zugeordnet: Vorgang ${names.caseTitle}.`),
  ).toBeVisible()

  await page.reload()
  await assign.click()
  await expect(choice).toBeChecked()
  await page.keyboard.press('Escape')

  await letters(page).getByRole('link', { name: names.menuSender }).click()
  const caseSection = page.getByRole('region', { name: 'Vorgang' })
  await caseSection.getByRole('link', { name: names.caseTitle }).click()
  await expect(page).toHaveURL(/vorgang=\d+/u)
  await expect(
    letters(page).filter({ hasText: names.menuSender }),
  ).toBeVisible()
})

test.describe('Unterbrochene Antwort beim Anlegen eines Vorgangs', () => {
  test('Nach verlorener Antwort legt erneutes Übernehmen denselben Vorgang nur einmal an', async ({
    page,
    network,
  }, { project, retry }) => {
    const { retrySender } = viewLetter(project.name)
    const title = `Mietvertrag Musterweg ${project.name} ${retry + 1}`
    await page.goto(`/ablage?q=${encodeURIComponent(retrySender)}`)
    await expect(letters(page)).toHaveCount(1)

    const id = await letters(page)
      .getByRole('link', { name: retrySender, exact: true })
      .getAttribute('data-letter-id')
    const path = `/api/documents/${id}/case`
    let submissions = 0
    await page.route(`**${path}`, async (route) => {
      if (route.request().method() !== 'PUT' || ++submissions > 1) {
        await route.continue()
        return
      }
      const response = await route.fetch()
      expect(response.status()).toBe(200)
      await route.abort()
    })

    await letters(page)
      .getByRole('button', { name: /^Zuordnen:/u })
      .click()
    const dialog = page.getByRole('dialog', { name: 'Zuordnen' })
    await dialog.getByRole('button', { name: '+ Vorgang neu anlegen' }).click()
    await dialog
      .getByRole('textbox', { name: 'Name des neuen Vorgangs' })
      .fill(title)
    const submit = dialog.getByRole('button', { name: 'Übernehmen' })
    await network.aborted(page, [['PUT', path]], async () => {
      await submit.click()
      await expect(dialog.getByRole('alert')).toContainText('Nicht gespeichert')
    })
    await submit.click()
    await expect(dialog).toBeHidden()
    await expect(
      page.getByText(`Zugeordnet: Vorgang ${title}.`, { exact: true }),
    ).toBeVisible()

    expect(submissions).toBe(2)
    const response = await page.request.get('/api/documents/filters')
    expect(response.status()).toBe(200)
    const { cases } = (await response.json()) as FilterOptions
    expect(cases.filter((item) => item.title === title)).toHaveLength(1)
  })
})

test('Das Zuordnen-Fenster hängt ein vorhandenes Schlagwort an einen Brief', async ({
  page,
}, { project, retry }) => {
  const { dragSender } = viewLetter(project.name)
  const tag = retry === 0 ? 'Steuer' : 'Massenthema 1'
  await page.goto(`/ablage?q=${encodeURIComponent(dragSender)}`)
  const row = letters(page)
  await expect(row).toHaveCount(1)
  await row.getByRole('button', { name: /^Zuordnen:/u }).click()
  const dialog = page.getByRole('dialog', { name: 'Zuordnen' })
  await dialog.getByRole('searchbox', { name: 'Ziele suchen' }).fill(tag)
  await dialog.getByRole('checkbox', { name: tag, exact: true }).check()
  await dialog.getByRole('button', { name: 'Übernehmen' }).click()
  await expect(page.getByText(`Zugeordnet: Schlagwort ${tag}.`)).toBeVisible()
  await expect(row.getByText(tag, { exact: true })).toBeVisible()
  await page.reload()
  await expect(row.getByText(tag, { exact: true })).toBeVisible()
})

test('Das Zuordnen-Fenster verbindet einen Brief mit einem Vorgang', async ({
  page,
}, { project, retry }) => {
  const { dragSender, caseTitle } = viewLetter(project.name, retry)
  await page.goto(`/ablage?q=${encodeURIComponent(dragSender)}`)
  const row = letters(page)
  await expect(row).toHaveCount(1)
  await row.getByRole('button', { name: /^Zuordnen:/u }).click()
  const dialog = page.getByRole('dialog', { name: 'Zuordnen' })
  await dialog.getByRole('searchbox', { name: 'Ziele suchen' }).fill(caseTitle)
  await dialog.getByRole('radio', { name: caseTitle, exact: true }).check()
  await dialog.getByRole('button', { name: 'Übernehmen' }).click()
  await expect(
    page.getByText(`Zugeordnet: Vorgang ${caseTitle}.`),
  ).toBeVisible()

  await row.getByRole('link', { name: dragSender }).click()
  await expect(
    page.getByRole('region', { name: 'Vorgang' }).getByRole('link', {
      name: caseTitle,
    }),
  ).toBeVisible()
})
