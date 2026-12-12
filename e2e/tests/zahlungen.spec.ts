import type { Page } from '@playwright/test'
import type { PaymentDetail, SessionResponse } from '@postfuchs/shared'
import { viewSenders, zahlungAccounts } from '../seed/zahlungen.mjs'
import { expect } from '../support/fixtures'
import { filingRows, filterFilingBySender } from '../support/filing'
import { filterBySender } from '../support/locators'
import { expectWholePdfPage } from '../support/pdf-viewer'
import { expectNoHorizontalOverflow } from '../support/session'
import { signedInTest } from '../support/signed-in-test'

const test = signedInTest(
  zahlungAccounts,
  'Kein Zahlungs-Testkonto für diese Ansicht.',
).extend<{ senders: ReturnType<typeof viewSenders> }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright needs the pattern.
  senders: async ({}, use, testInfo) => use(viewSenders(testInfo.project.name)),
})

// The tests of one view run one after another in the same worker.
test.describe.configure({ mode: 'default' })

function payments(page: Page) {
  return page.getByRole('region', { name: 'Zahlungen' }).getByRole('listitem')
}

/** Shows only the payments of one sender (the select lists sender names). */
test('Die Startseite zeigt „Zu erledigen“, Überfälliges und Mahnungen oben', async ({
  page,
  senders,
  isMobile,
}) => {
  await page.goto('/')
  await expect(page).toHaveURL(/\/zu-erledigen$/u)
  await expect(
    page.getByRole('heading', { name: 'Zu erledigen' }),
  ).toBeVisible()
  const summary = page.getByRole('region', { name: 'Übersicht' })
  await expect(summary.getByText('Offen insgesamt')).toBeVisible()
  await expect(summary.getByText('Überfällig', { exact: true })).toBeVisible()

  await filterBySender(page, senders.sorting)
  await expect(payments(page).getByRole('link')).toHaveText([
    `${senders.sorting} Überfällig`,
    `${senders.sorting} Mahnung`,
    `${senders.sorting} Später`,
  ])
  await expect(
    payments(page).first().getByText('Überfällig', { exact: true }),
  ).toBeVisible()
  await expect(payments(page).nth(1).getByText('1. Mahnung')).toBeVisible()
  await expectNoHorizontalOverflow(page)
  if (isMobile) {
    await expect(
      page
        .getByRole('navigation', { name: 'Hauptnavigation' })
        .getByRole('link', { name: 'Zu erledigen' }),
    ).toHaveAttribute('aria-current', 'page')
  }
})

test('Die Sortierung nach Briefdatum bleibt nach dem Neuladen erhalten, das Briefdatum steht je Zahlung dabei', async ({
  page,
  senders,
  isMobile,
}) => {
  const name = (letter: string) => `${senders.dates} ${letter}`
  await page.goto('/zu-erledigen')
  await filterBySender(page, senders.dates)
  const sort = page.getByRole('combobox', { name: 'Sortierung' })
  // Nothing stored on this device yet: by due date, payments without one last.
  await expect(sort).toHaveValue('frist-auf')
  await expect(payments(page).getByRole('link')).toHaveText(
    ['B', 'C', 'A', 'D'].map(name),
  )

  const row = (letter: string) =>
    payments(page).filter({
      has: page.getByRole('link', { name: name(letter), exact: true }),
    })
  // 02.03.2026 is a Monday; the weekday shows only where there is room.
  await expect(row('A')).toContainText('Briefdatum:')
  await expect(row('A').getByText('02.03.2026', { exact: false })).toBeVisible()
  await expect(row('A').getByText('Mo.,', { exact: false })).toBeVisible({
    visible: !isMobile,
  })
  await expect(row('B').getByText('unsicher', { exact: true })).toBeVisible()
  await expect(row('A').getByText('unsicher', { exact: true })).toHaveCount(0)
  await expect(row('C')).toContainText(
    'Eingang am 10.02.2026 (kein Briefdatum erkannt)',
  )

  await sort.selectOption({ label: 'Briefdatum, neueste zuerst' })
  // A and D have the same letter date: the later entry stays first.
  await expect(payments(page).getByRole('link')).toHaveText(
    ['D', 'A', 'C', 'B'].map(name),
  )
  await expectNoHorizontalOverflow(page)

  await page.reload()
  await expect(sort).toHaveValue('briefdatum-ab')
  await expect(payments(page).getByRole('link')).toHaveText(
    ['D', 'A', 'C', 'B'].map(name),
  )

  await sort.selectOption({ label: 'Briefdatum, älteste zuerst' })
  await expect(payments(page).getByRole('link')).toHaveText(
    ['B', 'C', 'A', 'D'].map(name),
  )
  await sort.selectOption({ label: 'Frist, späteste zuerst' })
  await expect(payments(page).getByRole('link')).toHaveText(
    ['A', 'C', 'B', 'D'].map(name),
  )

  // "Alle sichtbaren" takes exactly the four shown: 11 + 22 + 33 + 44 €.
  await page.getByLabel('Alle sichtbaren auswählen').check()
  await expect(
    page
      .getByRole('group', { name: 'Auswahl' })
      .getByText('4 Zahlungen ausgewählt, 110,00 €', { exact: true }),
  ).toBeVisible()
  await expectNoHorizontalOverflow(page)
})

test('Die Zahlung und der Brief zeigen das Briefdatum als eigenes Feld', async ({
  page,
  senders,
}) => {
  await page.goto('/zu-erledigen')
  await filterBySender(page, senders.dates)
  await page
    .getByRole('link', { name: `${senders.dates} B`, exact: true })
    .click()
  const details = page.getByRole('region', { name: 'Zahlungsdetails' })
  await expect(details).toContainText('Briefdatumunsicher')
  await expect(details).toContainText('Do., 15.01.2026')
  await expectNoHorizontalOverflow(page)

  await page.goto('/zu-erledigen')
  await filterBySender(page, senders.dates)
  await page
    .getByRole('link', { name: `${senders.dates} C`, exact: true })
    .click()
  await expect(
    page.getByRole('region', { name: 'Zahlungsdetails' }),
  ).toContainText('Eingang am 10.02.2026 (kein Briefdatum erkannt)')
  await page
    .getByRole('link', { name: 'Brief öffnen', exact: false })
    .first()
    .click()
  await expect(page.getByRole('main')).toContainText(
    'Briefdatum:Eingang am 10.02.2026 (kein Briefdatum erkannt)',
  )
  await expectNoHorizontalOverflow(page)
})

test('Fünf alte Zahlungen werden gemeinsam abgehakt und wieder hergestellt', async ({
  page,
  senders,
}) => {
  await page.goto('/zu-erledigen')
  await filterBySender(page, senders.stack)
  await page.getByLabel('Briefdatum bis').fill('31.03.2026')
  await page.getByLabel('Briefdatum bis').press('Enter')
  await expect
    .poll(() => new URL(page.url()).searchParams.get('bis'))
    .toBe('2026-03-31')
  await expect(payments(page)).toHaveCount(5)

  await page.getByLabel('Alle sichtbaren auswählen').check()
  const selection = page.getByRole('group', { name: 'Auswahl' })
  // 10,00 + 20,50 + 30,00 + 45,25 + 99,99 € (e2e/seed/zahlungen.mjs)
  await expect(selection).toContainText('5 Zahlungen ausgewählt, 205,74\u00a0€')
  await selection.getByRole('button', { name: 'Bezahlt …' }).click()

  const dialog = page.getByRole('dialog')
  await expect(
    dialog.getByRole('heading', { name: '5 Zahlungen als bezahlt markieren?' }),
  ).toBeVisible()
  await expect(dialog).toContainText('5 Zahlungen, zusammen 205,74\u00a0€')
  await dialog.getByLabel('Notiz (freiwillig)').fill('Vor PostFuchs überwiesen')
  await dialog.getByRole('button', { name: 'Als bezahlt markieren' }).click()

  await expect(
    page.getByText('5 Zahlungen als bezahlt markiert.'),
  ).toBeVisible()
  await expect(payments(page)).toHaveCount(0)
  await expect(page.getByText('Nichts zu bezahlen. Schön!')).toBeVisible()

  await page.getByRole('button', { name: 'Rückgängig' }).click()
  await expect(
    page.getByText('5 Zahlungen sind wieder offen.', { exact: true }),
  ).toBeVisible()
  await expect(payments(page)).toHaveCount(5)
  await expect(payments(page).getByRole('link')).toHaveText(
    Array(5).fill(senders.stack),
  )
  await expectNoHorizontalOverflow(page)
})

test('Eine Zahlung zeigt Details zum Kopieren, den Brief und die Briefe des Vorgangs', async ({
  page,
  senders,
  isMobile,
  browserName,
}) => {
  const view = test.info().project.name
  await page.goto('/zu-erledigen')
  await filterBySender(page, senders.detail)
  await payments(page)
    .getByRole('link', { name: `Stadtwerke Beispiel GmbH ${view}` })
    .click()

  await expect(
    page.getByRole('heading', {
      name: `Stadtwerke Beispiel GmbH ${view}: 128,45\u00a0€`,
    }),
  ).toBeVisible()
  const details = page.getByRole('region', { name: 'Zahlungsdetails' })
  await expect(details).toContainText('DE89 3704 0044 0532 0130 00')
  await expect(details).toContainText(`RE-${view}-0815 Kd 4711`)
  // The due date was read uncertainly: marked, with a request to check.
  await expect(details.getByText('unsicher')).toHaveCount(1)
  await expect(page.getByText('Unsicher erkannt: Frist.')).toBeVisible()
  // Only the due date is uncertain, so the GiroCode shows at once, large
  // enough for a phone camera.
  const giroCode = page
    .getByRole('region', { name: 'GiroCode' })
    .getByRole('img', { name: 'GiroCode für die Banking-App' })
  await expect(giroCode).toBeVisible()
  expect((await giroCode.boundingBox())?.width).toBeGreaterThanOrEqual(200)

  if (browserName === 'chromium')
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await details.getByRole('button', { name: 'IBAN kopieren' }).click()
  await expect(
    details.getByRole('button', { name: 'IBAN kopieren' }),
  ).toHaveText('Kopiert')
  if (browserName === 'chromium')
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      'DE89370400440532013000',
    )
  await details.getByRole('button', { name: 'Betrag kopieren' }).click()
  await expect(
    details.getByRole('button', { name: 'Betrag kopieren' }),
  ).toHaveText('Kopiert')
  if (browserName === 'chromium')
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      '128,45',
    )

  // The letter next to the details (on phones below them, as page images).
  const letter = page.getByRole('region', { name: 'Brief', exact: true })
  if (isMobile)
    await expect(letter.getByRole('img', { name: 'Seite 1' })).toBeVisible()
  else {
    await expect(letter.locator('iframe')).toBeVisible()
    await expectWholePdfPage(page)
  }

  const [detailsBox, letterBox] = await Promise.all([
    page
      .getByRole('region', { name: 'Angaben zur Zahlung', exact: true })
      .boundingBox(),
    letter.boundingBox(),
  ])
  expect(detailsBox).not.toBeNull()
  expect(letterBox).not.toBeNull()
  if (isMobile) {
    expect(Math.abs(detailsBox!.x - letterBox!.x)).toBeLessThanOrEqual(1)
    expect(Math.abs(detailsBox!.width - letterBox!.width)).toBeLessThanOrEqual(
      1,
    )
    expect(
      letterBox!.y - (detailsBox!.y + detailsBox!.height),
    ).toBeGreaterThanOrEqual(-1)
  } else {
    expect(Math.abs(detailsBox!.y - letterBox!.y)).toBeLessThanOrEqual(1)
    expect(
      letterBox!.x - (detailsBox!.x + detailsBox!.width),
    ).toBeGreaterThanOrEqual(-1)
    expect(letterBox!.x - detailsBox!.x).toBeGreaterThan(1)
  }

  const caseLetters = page.getByRole('region', { name: 'Briefe im Vorgang' })
  await expect(caseLetters.getByRole('listitem')).toHaveCount(2)
  await caseLetters.getByRole('link', { name: /Info/u }).click()
  await expect(page).toHaveURL(/\/ablage\/\d+$/u)
  await expect(
    page.getByRole('textbox', { name: 'Kurzfassung', exact: true }),
  ).toHaveValue(`Vertragsinfo ${view}`)
  await expectNoHorizontalOverflow(page)
})

test('Ohne Absender gilt die IBAN-Prüfung nur für die geöffnete Zahlung', async ({
  page,
}) => {
  const view = test.info().project.name
  const warning = page.getByRole('alert', { name: 'IBAN ohne Absender' })
  const copy = page.getByRole('button', { name: 'IBAN kopieren' })
  const code = page.getByRole('img', { name: 'GiroCode für die Banking-App' })
  for (const number of [1, 2]) {
    await page.goto('/zu-erledigen')
    const recipient = `Musterbad ${view} ${number}`
    const row = payments(page).filter({
      has: page.getByRole('link', { name: recipient, exact: true }),
    })
    await expect(row.getByText('IBAN ohne Absender')).toBeVisible()
    await row.getByRole('link', { name: recipient, exact: true }).click()
    await expect(warning).toContainText('DE89 3704 0044 0532 0130 00')
    await expect(copy).toHaveCount(0)
    await expect(code).toHaveCount(0)
    await expectNoHorizontalOverflow(page)
    await warning
      .getByRole('button', { name: 'IBAN für diese Zahlung geprüft' })
      .click()
    await expect(copy).toBeEnabled()
    await expect(code).toBeVisible()
  }
  await page.reload()
  await expect(warning).toBeVisible()
  await expect(copy).toHaveCount(0)
  await expect(code).toHaveCount(0)
})

test('Bei unsicher erkanntem Betrag erscheint der GiroCode erst nach der Prüfung', async ({
  page,
  senders,
}) => {
  const view = test.info().project.name
  await page.goto('/zu-erledigen')
  await filterBySender(page, senders.detail)
  await payments(page)
    .getByRole('link', { name: `Unsicherer Betrag ${view}` })
    .click()
  const region = page.getByRole('region', { name: 'GiroCode' })
  await expect(region).toContainText(
    'Unsicher erkannt: Betrag. Vergleiche die Angaben mit dem Brief, bevor du den GiroCode einliest.',
  )
  const giroCode = region.getByRole('img', {
    name: 'GiroCode für die Banking-App',
  })
  await expect(giroCode).toHaveCount(0)
  await region.getByRole('button', { name: 'Geprüft, GiroCode zeigen' }).click()
  await expect(giroCode).toBeVisible()
  await expectNoHorizontalOverflow(page)
})

test('Eine ungültige IBAN gibt eine Warnung und keinen GiroCode', async ({
  page,
  senders,
}) => {
  const view = test.info().project.name
  await page.goto('/zu-erledigen')
  await filterBySender(page, senders.detail)
  await payments(page)
    .getByRole('link', { name: `Falsche IBAN ${view}` })
    .click()
  await expect(
    page.getByText(
      'Die IBAN im Brief (DE89 3704 0044 0532 0130 01) hat eine falsche Prüfziffer.',
      { exact: false },
    ),
  ).toBeVisible()
  await expect(
    page
      .getByRole('region', { name: 'GiroCode' })
      .getByText('Ohne gültige IBAN gibt es keinen GiroCode.'),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: 'IBAN kopieren' })).toHaveCount(
    0,
  )
  await expect(
    page.getByRole('img', { name: 'GiroCode für die Banking-App' }),
  ).toHaveCount(0)
})

test('Eine zweite Rechnung mit der Nummer einer bezahlten zeigt den Hinweis', async ({
  page,
  senders,
}) => {
  await page.goto('/zu-erledigen')
  await filterBySender(page, senders.twice)
  await expect(payments(page)).toHaveCount(1)
  await expect(payments(page)).toContainText(
    'Vielleicht schon bezahlt: Eine ähnliche Zahlung wurde bezahlt am 10.10.2026.',
  )
  // The list links the earlier payment and its letter as well.
  await expect(
    payments(page).getByRole('link', { name: 'Frühere Zahlung' }),
  ).toBeVisible()
  await expect(
    payments(page).getByRole('link', { name: 'Brief dazu' }),
  ).toHaveAttribute('href', /^\/ablage\/\d+$/u)
  await payments(page)
    .getByRole('link', { name: `${senders.twice} zweite` })
    .click()
  const hint = page
    .getByRole('alert')
    .filter({ hasText: 'Vielleicht schon bezahlt' })
  await expect(hint).toContainText('bezahlt am 10.10.2026')
  await hint.getByRole('link', { name: 'Frühere Zahlung' }).click()
  await expect(
    page.getByRole('heading', {
      name: `${senders.twice} bezahlt: 40,00\u00a0€`,
    }),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Wieder öffnen' }),
  ).toBeVisible()
})

test('Eine einzelne Zahlung wird als nicht zu bezahlen geschlossen und wieder geöffnet', async ({
  page,
  senders,
}) => {
  await page.goto('/zu-erledigen')
  await filterBySender(page, senders.sorting)
  await payments(page)
    .getByRole('link', { name: `${senders.sorting} Später` })
    .click()
  await page.getByRole('button', { name: 'Nicht zu bezahlen …' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('1 Zahlung, zusammen 10,00\u00a0€')
  await expect(dialog.getByLabel('Bezahlt am (freiwillig)')).toHaveCount(0)
  await dialog.getByLabel('Notiz (freiwillig)').fill('Lastschrift')
  await dialog
    .getByRole('button', { name: 'Als „nicht zu bezahlen“ markieren' })
    .click()
  await expect(
    page.getByText('Als „nicht zu bezahlen“ markiert.', { exact: true }),
  ).toBeVisible()
  await expect(page.getByText('Notiz: Lastschrift')).toBeVisible()

  await page.goto(`/zu-erledigen?ansicht=erledigt`)
  await filterBySender(page, senders.sorting)
  await expect(payments(page)).toHaveCount(1)
  await expect(payments(page)).toContainText('Nicht zu bezahlen')
  await payments(page).getByRole('button', { name: 'Wieder öffnen' }).click()
  await expect(
    page.getByText('Die Zahlung ist wieder offen.', { exact: true }),
  ).toBeVisible()
  await expect(payments(page)).toHaveCount(0)
})

test('Eine Mahnung ohne Rechnungsnummer zeigt den Restbetrag und den Hinweis zur Zuordnung', async ({
  page,
  senders,
}) => {
  await page.goto('/zu-erledigen')
  await filterBySender(page, senders.reminderWithoutNumber)
  const row = payments(page).filter({
    has: page.getByRole('link', {
      name: senders.reminderWithoutNumber,
      exact: true,
    }),
  })
  await expect(row.getByText('Vermutlich noch offen: 5,00 €')).toBeVisible()
  await expect(
    row.getByText(
      'Die Mahnung nennt nicht die Rechnungsnummer der bezahlten Zahlung; prüf, ob sie dazu gehört.',
    ),
  ).toBeVisible()
})

test('Eine Mahnung nach bezahlter Rechnung zählt den Rest erst nach der Bestätigung', async ({
  page,
  senders,
  browserName,
}) => {
  await page.goto('/zu-erledigen')
  await filterBySender(page, senders.reminder)
  const crossed = payments(page).filter({
    hasText: `${senders.reminder} Rest`,
  })
  await expect(crossed).toContainText('120,00\u00a0€')
  await expect(crossed).toContainText(
    'Mahnung über 120,00\u00a0€, davon schon bezahlt: 100,00\u00a0€ bezahlt am 10.10.2026. Vermutlich noch offen: 20,00\u00a0€.',
  )
  // Not confirmed yet: the full amount counts in the selection.
  await crossed.getByRole('checkbox').check()
  await expect(
    page
      .getByRole('group', { name: 'Auswahl' })
      .getByText('1 Zahlung ausgewählt, 120,00\u00a0€'),
  ).toBeVisible()
  await crossed.getByRole('checkbox').uncheck()

  // Only the fee, without principal: a hint, no suggestion.
  const fee = payments(page).filter({ hasText: `${senders.reminder} Gebühr` })
  await expect(fee).toContainText(
    'Du hast in diesem Vorgang schon 100,00\u00a0€ bezahlt (100,00\u00a0€ bezahlt am 10.10.2026). Prüf, ob die Mahnung das berücksichtigt.',
  )
  await expect(fee).not.toContainText('Vermutlich noch offen')

  await crossed.getByRole('link', { name: `${senders.reminder} Rest` }).click()
  await expect(
    page.getByRole('heading', {
      name: `${senders.reminder} Rest: 120,00\u00a0€`,
    }),
  ).toBeVisible()
  await page
    .getByRole('button', { name: 'Noch offen: 20,00\u00a0€ bestätigen' })
    .click()
  await expect(
    page.getByRole('heading', {
      name: `${senders.reminder} Rest: 20,00\u00a0€`,
    }),
  ).toBeVisible()
  const details = page.getByRole('region', { name: 'Zahlungsdetails' })
  await expect(details).toContainText(
    'Rest, von dir bestätigt; laut Brief 120,00\u00a0€',
  )
  // Only Chromium lets the test read the clipboard back.
  if (browserName === 'chromium')
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await details.getByRole('button', { name: 'Betrag kopieren' }).click()
  await expect(
    details.getByRole('button', { name: 'Betrag kopieren' }),
  ).toHaveText('Kopiert')
  if (browserName === 'chromium')
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      '20,00',
    )

  await page.goto('/zu-erledigen')
  await filterBySender(page, senders.reminder)
  await expect(crossed).toContainText('Rest von 120,00\u00a0€')
  await crossed.getByRole('checkbox').check()
  await expect(
    page
      .getByRole('group', { name: 'Auswahl' })
      .getByText('1 Zahlung ausgewählt, 20,00\u00a0€'),
  ).toBeVisible()
  await expectNoHorizontalOverflow(page)

  // Withdrawn: the full amount counts again.
  await crossed.getByRole('link', { name: `${senders.reminder} Rest` }).click()
  await page.getByRole('button', { name: 'Bestätigung zurücknehmen' }).click()
  await page
    .getByRole('dialog', { name: 'Bestätigung zurücknehmen?' })
    .getByRole('button', { name: 'Bestätigung zurücknehmen' })
    .click()
  await expect(
    page.getByRole('heading', {
      name: `${senders.reminder} Rest: 120,00\u00a0€`,
    }),
  ).toBeVisible()
})

test('Vom Brief geht es direkt zur Zahlung und wieder zurück, Filter und Position der Ablage bleiben', async ({
  page,
  senders,
}) => {
  await page.goto('/ablage')
  await filterFilingBySender(page, senders.jump)
  const filtered = page.url()
  const letters = filingRows(page)
  await expect(letters).toHaveCount(15)
  // Only the invoice with its own open payment is marked in the list.
  await expect(
    letters.getByRole('link', { name: /^Zahlung offen: / }),
  ).toHaveCount(1)
  const invoiceRow = letters.filter({
    hasText: `Rechnung zum Springen ${view(senders)}`,
  })
  // Newer letters push the invoice below the first screen.
  await expect(invoiceRow).not.toBeInViewport()
  await expect(
    invoiceRow.getByRole('link', { name: /^Zahlung offen: / }),
  ).toBeVisible()

  // Letter → "Jetzt bezahlen" → the payment with GiroCode and "bezahlt".
  await invoiceRow
    .getByRole('link', { name: senders.jump, exact: true })
    .click()
  const panel = page.getByRole('region', { name: 'Zahlungen' })
  await expect(panel).toContainText('34,56 €')
  await expect(panel).toContainText(`an Sprungkasse ${view(senders)}`)
  await expect(panel).toContainText('Offen')
  await expectNoHorizontalOverflow(page)
  await panel.getByRole('link', { name: 'Jetzt bezahlen' }).click()
  await expect(page).toHaveURL(/\/zu-erledigen\/\d+$/u)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    `Sprungkasse ${view(senders)}: 34,56 €`,
  )
  await expect(
    page.getByRole('button', { name: 'Als bezahlt markieren …' }),
  ).toBeVisible()
  await expectNoHorizontalOverflow(page)

  // Back to the letter, then back to the filing with its filter.
  await page.getByRole('link', { name: 'Zurück zum Brief' }).click()
  await expect(page).toHaveURL(/\/ablage\/\d+$/u)
  await expect(page.getByRole('region', { name: 'Zahlungen' })).toContainText(
    '34,56 €',
  )
  // From the top of the page: only the way back may bring the row into view.
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.getByRole('link', { name: 'Zurück zur Ablage' }).click()
  await expect(page).toHaveURL(filtered)
  await expect(letters).toHaveCount(15)
  await expect(
    invoiceRow.getByRole('link', { name: senders.jump, exact: true }),
  ).toBeFocused()
  await expect(invoiceRow).toBeInViewport()

  // The mark in the list leads there too, and back to the list.
  await invoiceRow.getByRole('link', { name: /^Zahlung offen: / }).click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    `Sprungkasse ${view(senders)}: 34,56 €`,
  )
  // From the top of the page: only the way back may bring the row into view.
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.getByRole('link', { name: 'Zurück zur Ablage' }).click()
  await expect(page).toHaveURL(filtered)
  await expect(
    invoiceRow.getByRole('link', { name: senders.jump, exact: true }),
  ).toBeFocused()
  await expect(invoiceRow).toBeInViewport()

  // A second letter of the case leads to the case's open payment.
  await letters
    .filter({ hasText: `Begleitbrief ${view(senders)}` })
    .getByRole('link', { name: senders.jump, exact: true })
    .click()
  const casePanel = page.getByRole('region', { name: 'Zahlungen' })
  await expect(casePanel).toContainText('aus einem anderen Brief des Vorgangs')
  await casePanel.getByRole('link', { name: 'Jetzt bezahlen' }).click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    `Sprungkasse ${view(senders)}: 34,56 €`,
  )
})

test('Ein Brief ohne Zahlung bietet das Anlegen an', async ({
  page,
  senders,
}) => {
  await page.goto('/ablage')
  await filterFilingBySender(page, senders.jump)
  await page
    .getByRole('region', { name: 'Briefe' })
    .getByRole('listitem')
    .filter({ hasText: `Infobrief ohne Zahlung ${view(senders)}` })
    .getByRole('link', { name: senders.jump, exact: true })
    .click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    `Info von ${senders.jump}`,
  )
  await expect(page.getByRole('region', { name: 'Vorgang' })).toBeVisible()
  await expect(
    page.getByRole('region', { name: 'Zahlungen' }).getByRole('button', {
      name: 'Zahlung hinzufügen',
    }),
  ).toBeVisible()
  await expect(page.getByRole('link', { name: 'Jetzt bezahlen' })).toHaveCount(
    0,
  )
  await expect(page.getByRole('link', { name: 'Zur Zahlung' })).toHaveCount(0)
})

/** The view name at the end of a view's sender names. */
function view(senders: { jump: string }) {
  return senders.jump.replace(/^Sprungversand /u, '')
}

test('Zwei offene Bescheide unter gleichem Aktenzeichen verweisen aufeinander (#75)', async ({
  page,
  senders,
}) => {
  await page.goto('/zu-erledigen')
  await filterBySender(page, senders.notice)
  const original = payments(page).filter({
    hasText: `${senders.notice} Bescheid`,
  })
  const amended = payments(page).filter({
    hasText: `${senders.notice} Änderung`,
  })
  await expect(original).toContainText(
    'Unter demselben Aktenzeichen bzw. derselben Rechnungsnummer ist noch offen: 280,00\u00a0€ vom 15.10.2026.',
  )
  await expect(amended).toContainText(
    'Unter demselben Aktenzeichen bzw. derselben Rechnungsnummer ist noch offen: 250,00\u00a0€ vom 20.09.2026.',
  )
  await expect(amended).toContainText(
    'Vorgang unsicher: PostFuchs konnte den Brief keiner Forderung sicher zuordnen.',
  )
  await expect(original).not.toContainText('Vorgang unsicher')

  await amended
    .getByRole('link', { name: `${senders.notice} Änderung` })
    .click()
  await expect(
    page.getByText('Gleiches Aktenzeichen', { exact: true }),
  ).toBeVisible()
  await expect(
    page.getByText('Vorgang unsicher', { exact: true }),
  ).toBeVisible()
  await page.getByRole('link', { name: '250,00\u00a0€ vom 20.09.2026' }).click()
  await expect(
    page.getByRole('heading', {
      name: `${senders.notice} Bescheid: 250,00\u00a0€`,
    }),
  ).toBeVisible()
  await expectNoHorizontalOverflow(page)
})

async function readPayment(page: Page, recipient: string, sender: string) {
  await page.goto('/zu-erledigen')
  await filterBySender(page, sender)
  await payments(page)
    .getByRole('link', { name: recipient, exact: true })
    .click()
  await page.waitForURL(/\/zu-erledigen\/\d+(?:\?|$)/u)
  const match = /\/zu-erledigen\/(\d+)/u.exec(new URL(page.url()).pathname)
  expect(match).not.toBeNull()
  const url = `/api/payments/${match![1]}`
  const session = await page.request.get('/api/auth/session')
  expect(session.ok()).toBe(true)
  const { csrfToken, account } = (await session.json()) as SessionResponse
  expect(csrfToken).toBeTruthy()
  // Every write names the account of the page (#209).
  const headers = {
    'x-csrf-token': csrfToken!,
    'x-postfuchs-account': String(account!.id),
  }
  const read = async () => {
    const response = await page.request.get(url)
    expect(response.ok()).toBe(true)
    return (await response.json()) as PaymentDetail
  }
  return { url, headers, read }
}

function correctionFields(payment: PaymentDetail) {
  return {
    stamp: payment.stamp,
    amountCents: payment.amountCents,
    principalCents: payment.principalCents,
    currency: payment.currency,
    recipient: payment.recipient,
    iban: payment.iban,
    referenceText: payment.referenceText,
    dueDate: payment.dueDate,
    invoiceNumber: payment.letterInvoiceNumber,
  }
}

test.describe('Veraltete Zahlungsdialoge', () => {
  for (const [field, change] of [
    ['Währung', { currency: 'CHF' }],
    ['IBAN', { iban: 'DE02120300000000202051' }],
  ] as const) {
    test(`Eine veraltete Abhakbestätigung schließt sich nach Korrektur der ${field}`, async ({
      page,
      network,
      senders,
    }) => {
      const view = test.info().project.name
      const { url, headers, read } = await readPayment(
        page,
        `Stadtwerke Beispiel GmbH ${view}`,
        senders.detail,
      )
      const initial = correctionFields(await read())
      await page
        .getByRole('button', { name: 'Als bezahlt markieren …' })
        .click()
      const dialog = page.getByRole('dialog', {
        name: '1 Zahlung als bezahlt markieren?',
      })
      await dialog.getByLabel('Überwiesener Betrag (freiwillig)').fill('128,45')
      const corrected = await page.request.put(url, {
        headers,
        data: { ...initial, ...change },
      })
      expect(corrected.status()).toBe(204)
      try {
        const refreshed = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === url &&
            response.request().method() === 'GET' &&
            response.ok(),
        )
        const response = await network.httpError(
          page,
          'POST',
          '/api/payments/settle',
          409,
          async () => {
            await dialog
              .getByRole('button', { name: '1 Zahlung als bezahlt markieren' })
              .click()
            await expect(dialog).toHaveCount(0)
            await expect(
              page.getByText(
                /Mindestens eine Zahlung wurde inzwischen geändert/u,
              ),
            ).toBeVisible()
          },
        )
        expect(await response.json()).toMatchObject({ code: 'seen-changed' })
        await refreshed
        expect(await read()).toMatchObject({
          status: 'offen',
          transfer: null,
          ...change,
        })
      } finally {
        const current = await read()
        if (current.status === 'offen')
          expect(
            (
              await page.request.put(url, {
                headers,
                data: { ...initial, stamp: current.stamp },
              })
            ).status(),
          ).toBe(204)
      }
    })
  }

  test('Ein offener Löschdialog lässt eine in der Zwischenzeit korrigierte Zahlung bestehen', async ({
    page,
    network,
    senders,
  }) => {
    const view = test.info().project.name
    const { url, headers, read } = await readPayment(
      page,
      `Stadtwerke Beispiel GmbH ${view}`,
      senders.detail,
    )
    const initial = correctionFields(await read())
    await page.getByRole('button', { name: 'Entfernen', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Zahlung entfernen?' })
    expect(
      (
        await page.request.put(url, {
          headers,
          data: { ...initial, amountCents: 8800 },
        })
      ).status(),
    ).toBe(204)
    try {
      const response = await network.httpError(
        page,
        'DELETE',
        url,
        409,
        async () => {
          await dialog
            .getByRole('button', { name: 'Entfernen', exact: true })
            .click()
          await expect(dialog).toHaveCount(0)
          await expect(
            page.getByText(/Die Zahlung wurde inzwischen geändert/u),
          ).toBeVisible()
        },
      )
      expect(await response.json()).toMatchObject({ code: 'seen-changed' })
      await expect(page.getByRole('heading', { name: /88,00/u })).toBeVisible()
      expect(await read()).toMatchObject({ status: 'offen', amountCents: 8800 })
    } finally {
      const current = await read()
      expect(
        (
          await page.request.put(url, {
            headers,
            data: { ...initial, stamp: current.stamp },
          })
        ).status(),
      ).toBe(204)
    }
  })

  test('Ein offener Entfernen-Dialog lässt einen inzwischen bestätigten Rest bestehen', async ({
    page,
    network,
    senders,
  }) => {
    const { url, headers, read } = await readPayment(
      page,
      `${senders.reminder} Rest`,
      senders.reminder,
    )
    expect(await read()).toMatchObject({ amountCents: 12000, remainder: null })
    await page.getByRole('button', { name: 'Entfernen', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Zahlung entfernen?' })
    const restUrl = `${url}/remainder`
    const rest = { remainderCents: 2000, basisCents: 12000 }
    expect(
      (await page.request.post(restUrl, { headers, data: rest })).status(),
    ).toBe(200)
    try {
      await network.httpError(page, 'DELETE', url, 409, async () => {
        await dialog
          .getByRole('button', { name: 'Entfernen', exact: true })
          .click()
        await expect(dialog).toHaveCount(0)
        await expect(
          page.getByText(/Die Zahlung wurde inzwischen geändert/u),
        ).toBeVisible()
      })
      // The page title shows the refreshed amount, not the old 120,00 €.
      await expect(
        page.getByRole('heading', { level: 1, name: /: 20,00\s€$/u }),
      ).toBeVisible()
      expect(await read()).toMatchObject({
        status: 'offen',
        payableCents: 2000,
        remainder: { ...rest, current: true },
      })
    } finally {
      const latest = await read()
      if (latest.remainder)
        expect(
          (
            await page.request.delete(restUrl, {
              headers,
              data: { stamp: latest.stamp },
            })
          ).status(),
        ).toBe(200)
    }
  })

  test('Ein alter Rücknahmedialog lässt eine neu bestätigte Restsumme bestehen', async ({
    page,
    network,
    senders,
  }) => {
    const { url, headers, read } = await readPayment(
      page,
      `${senders.reminder} Rest`,
      senders.reminder,
    )
    const { remainder } = await read()
    expect(remainder).toBeNull()
    await page
      .getByRole('button', { name: /Noch offen: 20,00.*bestätigen/u })
      .click()
    await page.getByRole('button', { name: 'Bestätigung zurücknehmen' }).click()
    const dialog = page.getByRole('dialog', {
      name: 'Bestätigung zurücknehmen?',
    })
    const restUrl = `${url}/remainder`
    const rest = { remainderCents: 2000, basisCents: 12000 }
    expect(
      (await page.request.post(restUrl, { headers, data: rest })).status(),
    ).toBe(200)
    try {
      const response = await network.httpError(
        page,
        'DELETE',
        restUrl,
        409,
        async () => {
          await dialog
            .getByRole('button', { name: 'Bestätigung zurücknehmen' })
            .click()
          await expect(dialog).toHaveCount(0)
          await expect(
            page.getByText(
              /Die Angaben zu dieser Zahlung haben sich inzwischen geändert/u,
            ),
          ).toBeVisible()
        },
      )
      expect(await response.json()).toMatchObject({ code: 'seen-changed' })
      expect(await read()).toMatchObject({
        payableCents: 2000,
        remainder: { current: true, ...rest },
      })
    } finally {
      const latest = await read()
      if (latest.remainder)
        expect(
          (
            await page.request.delete(restUrl, {
              headers,
              data: { stamp: latest.stamp },
            })
          ).status(),
        ).toBe(200)
    }
  })
})

test.describe('Zahlungen ohne Netz', () => {
  test.use({ serviceWorkers: 'block' })

  test('Eine bezahlte Zahlung bleibt nach „Wieder öffnen“ ohne Netz erledigt', async ({
    network,
    isMobile,
    page,
    senders,
  }) => {
    await page.goto('/zu-erledigen')
    await filterBySender(page, senders.twice)
    // Until the filtered list is shown, the list holds every view's copy of
    // this seed; wait for the one open payment and use its own entry (#250).
    await expect(payments(page)).toHaveCount(1)
    // The preview starts after the letter fetch. Going offline at the
    // first enabled button can interrupt the image or PDF request.
    const earlier = payments(page)
      .filter({
        has: page.getByRole('link', {
          name: `${senders.twice} zweite`,
          exact: true,
        }),
      })
      .getByRole('link', { name: 'Frühere Zahlung' })
    if (isMobile) {
      await earlier.click()
      const firstPage = page.getByRole('img', { name: 'Seite 1', exact: true })
      await firstPage.scrollIntoViewIfNeeded()
      await expect
        .poll(() =>
          firstPage.evaluate(
            (image: HTMLImageElement) =>
              image.complete && image.naturalWidth > 0,
          ),
        )
        .toBe(true)
    } else {
      // Chromium hands the stream to its PDF viewer and may never signal
      // response.finished(). Buffer the real one-page PDF before the viewer
      // gets the headers, so going offline cannot cut the download short.
      const pdf = /\/api\/documents\/\d+\/pdf$/u
      await page.route(pdf, async (route) => {
        const response = await route.fetch()
        await route.fulfill({ response, body: await response.body() })
      })
      const [preview] = await Promise.all([
        page.waitForResponse(pdf),
        earlier.click(),
      ])
      expect(preview.ok()).toBe(true)
      await expect(page.getByTitle(/^PDF: /u)).toBeVisible()
    }
    const reopen = page.getByRole('button', { name: 'Wieder öffnen' })
    await expect(reopen).toBeEnabled()
    const path = new URL(page.url()).pathname
    const paymentUrl = `/api/payments/${path.split('/').at(-1)}`
    // No payment route is intercepted: a resend would reopen the real payment.
    let writes = 0
    page.on('request', (request) => {
      if (
        new URL(request.url()).pathname === '/api/payments/reopen' &&
        request.method() === 'POST'
      )
        writes++
    })
    await network.whileOffline(page, async () => {
      await reopen.click()
      await expect(
        page.getByText(
          'Keine Verbindung. Es wurde nichts gespeichert. Versuch es noch einmal, wenn du wieder online bist.',
          { exact: false },
        ),
      ).toBeVisible()
      await expect(reopen).not.toHaveAttribute('aria-busy', 'true')
      expect(writes).toBe(0)
    })
    const saved = await page.evaluate(async (url) => {
      const response = await fetch(url)
      return ((await response.json()) as { status: string }).status
    }, paymentUrl)
    expect(saved).toBe('bezahlt')
    expect(writes).toBe(0)
    await expect(reopen).toBeEnabled()
  })
})
