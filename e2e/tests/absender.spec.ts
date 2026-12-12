import type { Page } from '@playwright/test'
import { absenderAccounts, senderSuffix } from '../seed/absender.mjs'
import { expect } from '../support/fixtures'
import { expectNoHorizontalOverflow } from '../support/session'
import { signedInTest } from '../support/signed-in-test'

const test = signedInTest(
  absenderAccounts,
  'Kein Absender-Testkonto für diese Ansicht.',
)

test.describe.configure({ mode: 'default' })

function senderLink(page: Page, name: string) {
  return page
    .getByRole('main')
    .getByRole('link')
    .filter({ has: page.getByText(name, { exact: true }) })
}

test('Die Absenderliste zeigt mögliche Doppel und lässt sich nach Art filtern', async ({
  page,
}) => {
  await page.goto('/absender')
  await expect(page.getByRole('heading', { name: 'Absender' })).toBeVisible()
  await expect(senderLink(page, 'Muster Wasserwerk GmbH')).toBeVisible()
  await expect(
    page.getByText(/^PostFuchs hat \d+ mögliche Doppel gefunden\.$/u),
  ).toBeVisible()

  await page.getByLabel('Art', { exact: true }).selectOption({
    label: 'Inkasso oder Anwalt',
  })
  await expect(page.getByRole('main').getByRole('listitem')).toHaveCount(1)
  await expect(senderLink(page, 'Muster Inkasso GmbH')).toBeVisible()
})

test('Art speichert sofort und der Name mit dem Speichern-Knopf', async ({
  page,
}, testInfo) => {
  const suffix = senderSuffix(testInfo.project.name, testInfo.retry)
  const original = `Muster Briefdienst${suffix}`
  const renamed = `Muster Briefdienst Fuchstal${suffix}`
  await page.goto('/absender')
  await page.getByRole('searchbox', { name: 'Absender suchen' }).fill(original)
  await senderLink(page, original).click()

  const kind = page.getByLabel('Art', { exact: true })
  await expect(kind).toHaveValue('firma')
  await kind.selectOption('behoerde')
  await expect(
    page.getByText('Art gespeichert.', { exact: true }),
  ).toBeVisible()
  await page.reload()
  await expect(kind).toHaveValue('behoerde')

  await page.getByRole('button', { name: 'Bearbeiten', exact: true }).click()
  const form = page.getByRole('form', { name: 'Stammdaten' })
  await form.getByLabel('Name', { exact: true }).fill(renamed)
  await expect(
    page.getByText('✎ Nicht gespeichert', { exact: true }),
  ).toBeVisible()
  await form.getByRole('button', { name: 'Speichern', exact: true }).click()
  await expect(
    page.getByText('Absender gespeichert.', { exact: true }),
  ).toBeVisible()
  await expect(
    page.getByRole('heading', { name: renamed, exact: true }),
  ).toBeVisible()
  await page.reload()
  await expect(
    page.getByRole('heading', { name: renamed, exact: true }),
  ).toBeVisible()
  await expect(kind).toHaveValue('behoerde')
})

test('Die Absenderseite nutzt am Rechner zwei Spalten und am Handy eine', async ({
  page,
  isMobile,
}) => {
  await page.goto('/absender')
  await senderLink(page, 'Muster Wasserwerk GmbH').click()
  const [details, bankAccounts, history] = await Promise.all([
    page.getByRole('region', { name: 'Stammdaten', exact: true }).boundingBox(),
    page
      .getByRole('region', { name: 'Bankverbindungen', exact: true })
      .boundingBox(),
    page
      .getByRole('region', { name: 'Zahlungshistorie', exact: true })
      .boundingBox(),
  ])
  expect(details).not.toBeNull()
  expect(bankAccounts).not.toBeNull()
  expect(history).not.toBeNull()
  // Compared by position, so neither the gap nor a scrollbar matters.
  if (isMobile) {
    expect(Math.abs(details!.x - bankAccounts!.x)).toBeLessThanOrEqual(1)
    expect(bankAccounts!.y).toBeGreaterThan(details!.y + details!.height)
  } else {
    expect(bankAccounts!.x).toBeGreaterThan(details!.x + details!.width)
    expect(Math.abs(details!.y - bankAccounts!.y)).toBeLessThanOrEqual(1)
  }
  expect(Math.abs(history!.x - details!.x)).toBeLessThanOrEqual(1)
})

test('Die Zahlungshistorie zeigt vier Zahlungen und summiert nur bezahlte Beträge', async ({
  page,
}) => {
  await page.goto('/absender')
  await senderLink(page, 'Muster Wasserwerk GmbH').click()
  await expect(
    page.getByRole('heading', { name: 'Muster Wasserwerk GmbH' }),
  ).toBeVisible()

  const history = page.getByRole('region', { name: 'Zahlungshistorie' })
  const entries = history
    .getByRole('table', { name: 'Zahlungshistorie' })
    .getByRole('row')
    .filter({ hasNot: page.getByRole('columnheader') })
  await expect(entries).toHaveCount(4)
  await expect(entries.getByRole('cell').filter({ hasText: /€$/u })).toHaveText(
    ['30,01 €', '89,99 €', '120,00 €', '45,50 €'],
  )
  await expect(
    entries.first().getByRole('cell', { name: 'offen' }),
  ).toBeVisible()
  await expect(history.getByRole('listitem')).toHaveText([
    '2026: 209,99 €',
    '2025: 45,50 €',
  ])
})

test('Ein vorgeschlagenes Doppel wird als Schreibweise mit beiden Briefen übernommen', async ({
  page,
}, testInfo) => {
  const suffix = senderSuffix(testInfo.project.name, testInfo.retry)
  const kept = `Muster Krankenkasse${suffix}`
  const duplicate = `MKK Muster Krankenkasse${suffix}`
  await page.goto('/absender')
  await expect(senderLink(page, duplicate)).toBeVisible()
  await senderLink(page, kept).click()

  const suggestion = page
    .getByRole('region', { name: 'Vorschläge' })
    .getByRole('listitem')
    .filter({ has: page.getByRole('link', { name: duplicate, exact: true }) })
  await expect(suggestion).toContainText('gleiche Kunden- oder Vertragsnummer')
  await suggestion.getByRole('button', { name: 'Zusammenführen …' }).click()
  const dialog = page.getByRole('dialog', { name: 'Absender zusammenführen' })
  await expect(dialog).toContainText(
    `${duplicate} wird mit ${kept} zusammengeführt.`,
  )
  await dialog
    .getByRole('button', { name: 'Zusammenführen', exact: true })
    .click()

  await expect(
    page.getByRole('heading', { name: kept, exact: true }),
  ).toBeVisible()
  const spelling = page
    .getByRole('region', { name: 'Schreibweisen' })
    .getByRole('listitem')
    .filter({ has: page.getByText(duplicate, { exact: true }) })
  await expect(
    spelling.getByRole('button', { name: 'Abtrennen …' }),
  ).toBeVisible()

  const letters = page
    .getByRole('region', { name: 'Briefe', exact: true })
    .getByRole('listitem')
  await expect(letters).toHaveCount(2)
  await expect(letters.getByText('Mitgliedsbescheinigung')).toBeVisible()
  await expect(letters.getByText('Hinweis zum Mitgliedsbeitrag')).toBeVisible()

  await page.getByRole('link', { name: 'Zurück zu den Absendern' }).click()
  await expect(senderLink(page, kept)).toContainText(`auch: ${duplicate}`)
  await expect(senderLink(page, duplicate)).toHaveCount(0)
})

test('Eine neue Bankverbindung sperrt den GiroCode bis zur Bestätigung', async ({
  page,
}, testInfo) => {
  const suffix = senderSuffix(testInfo.project.name, testInfo.retry)
  await page.goto('/zu-erledigen')
  await page.getByLabel('Absender', { exact: true }).selectOption({
    label: `Muster Energie AG <Fernwärmeversorgungsgenossenschaft>${suffix}`,
  })
  const payments = page.getByRole('region', { name: 'Zahlungen' })
  const payment = payments.getByRole('listitem')
  await expect(payment).toHaveCount(1)
  await expect(payment.getByText('77,70 €', { exact: true })).toBeVisible()
  await expect(
    payment.getByText('Neue Bankverbindung', { exact: true }),
  ).toBeVisible()
  await payment
    .getByRole('link', { name: 'Muster Energie AG', exact: true })
    .click()
  await expect(
    page.getByRole('heading', { name: 'Muster Energie AG: 77,70 €' }),
  ).toBeVisible()

  const warning = page.getByRole('alert', { name: 'Neue Bankverbindung' })
  await expect(
    warning.getByText('Neue Bankverbindung – bitte prüfen'),
  ).toBeVisible()
  await expect(warning).toContainText(
    `Muster Energie AG <Fernwärmeversorgungsgenossenschaft>${suffix} nennt hier die IBAN`,
  )
  await expectNoHorizontalOverflow(page)
  const giroCode = page.getByRole('region', { name: 'GiroCode' })
  const image = giroCode.getByRole('img', {
    name: 'GiroCode für die Banking-App',
  })
  await expect(
    giroCode.getByText(
      'Erst wenn du die neue Bankverbindung oben bestätigt hast.',
    ),
  ).toBeVisible()
  await expect(image).toHaveCount(0)

  await warning
    .getByRole('button', { name: 'Bankverbindung bestätigen …' })
    .click()
  await expectNoHorizontalOverflow(page)
  await warning
    .getByRole('button', { name: 'Ja, geprüft – Bankverbindung stimmt' })
    .click()
  await expect(warning).toHaveCount(0)
  await expect(image).toBeVisible()
})

test('Absenderliste und Detailseite passen ohne seitliches Scrollen aufs Handy', async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, 'Prüft die schmale Handy-Ansicht.')
  await page.goto('/absender')
  const water = senderLink(page, 'Muster Wasserwerk GmbH')
  await expect(water).toBeVisible()
  await expectNoHorizontalOverflow(page)

  await water.click()
  await expect(
    page.getByRole('table', { name: 'Zahlungshistorie' }),
  ).toBeVisible()
  await expectNoHorizontalOverflow(page)
})
