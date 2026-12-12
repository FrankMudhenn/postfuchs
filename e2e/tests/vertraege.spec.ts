import type { Page } from '@playwright/test'
import {
  contractAssignmentLetter,
  mergeContractNames,
  vertraegeAccounts,
  viewContracts,
} from '../seed/vertraege.mjs'
import { filingRows } from '../support/filing'
import { expect } from '../support/fixtures'
import { expectNoHorizontalOverflow } from '../support/session'
import { signedInTest } from '../support/signed-in-test'

const test = signedInTest(
  vertraegeAccounts,
  'Kein Vertrags-Testkonto für diese Ansicht.',
)

// The tests of one view run one after another in the same worker.
test.describe.configure({ mode: 'default' })

function card(page: Page, group: string, title: string) {
  return page
    .getByRole('region', { name: group, exact: true })
    .getByRole('listitem')
    .filter({ has: page.getByRole('link', { name: title, exact: true }) })
}

async function openContract(page: Page, group: string, title: string) {
  await page.goto('/vertraege')
  await card(page, group, title)
    .getByRole('link', { name: title, exact: true })
    .click()
  await expect(page.getByRole('heading', { name: title })).toBeVisible()
}

function contractLetters(page: Page) {
  return page
    .getByRole('region', { name: 'Briefe zum Vertrag' })
    .getByRole('listitem')
}

test('Die Übersicht zeigt die Verträge nach Art mit Beitrag und Suche', async ({
  page,
}, testInfo) => {
  const names = viewContracts(testInfo.project.name)
  await page.goto('/')
  await page
    .getByRole('navigation', {
      name: 'Hauptnavigation',
    })
    .getByRole('link', { name: 'Verträge' })
    .click()
  await expect(
    page.getByRole('heading', { name: 'Verträge und Versicherungen' }),
  ).toBeVisible()

  const household = card(page, 'Versicherung', names.household)
  await expect(household).toContainText(names.insurer)
  await expect(household).toContainText(names.householdNumber)
  await expect(household).toContainText('9,90 € monatlich')
  // The term end was read uncertainly and says so.
  await expect(household).toContainText('Laufzeitende31.12.2030unsicher')
  await expect(household).toContainText('3 Briefe')
  await expect(household).toContainText('1 offene Zahlung')
  await expect(card(page, 'Strom und Gas', names.power)).toContainText(
    '65,00 € monatlich',
  )
  await expect(card(page, 'Bank', names.bank)).toContainText('unbekannt')
  await expectNoHorizontalOverflow(page)

  const search = page.getByLabel('Suche nach Anbieter, Art oder Vertragsnummer')
  await search.fill(`DE ${testInfo.project.name} 0815`)
  await expect(page).toHaveURL(/q=DE/u)
  await expect(page.getByRole('link', { name: names.bank })).toBeVisible()
  await expect(page.getByRole('link', { name: names.household })).toHaveCount(0)

  await search.fill(names.utility)
  await expect(page.getByRole('link', { name: names.power })).toBeVisible()
  await expect(page.getByRole('link', { name: names.bank })).toHaveCount(0)
  // Only the energy group is left.
  await expect(
    page.getByRole('heading', { level: 2, name: /Strom und Gas/u }),
  ).toBeVisible()
  await expect(
    page.getByRole('heading', { level: 2, name: /^Versicherung/u }),
  ).toHaveCount(0)

  await search.fill('Strom und Gas')
  await expect(page.getByRole('link', { name: names.power })).toBeVisible()
  await expect(page.getByRole('link', { name: names.household })).toHaveCount(0)
})

test('Die Detailseite zeigt Briefe und offene Zahlungen; Korrekturen bleiben', async ({
  page,
  isMobile,
}, testInfo) => {
  const names = viewContracts(testInfo.project.name)
  await openContract(page, 'Versicherung', names.household)
  await expect(contractLetters(page)).toHaveCount(3)
  // Newest letter first.
  await expect(contractLetters(page).first()).toContainText(
    names.invoiceSummary,
  )
  await expect(contractLetters(page).last()).toContainText(names.policySummary)

  const payments = page.getByRole('region', { name: 'Offene Zahlungen' })
  await expect(payments).toContainText('118,80 €')
  await expect(payments).toContainText('fällig 01.12.2026')
  const [detailsBox, paymentsBox] = await Promise.all([
    page.getByRole('region', { name: 'Angaben zum Vertrag' }).boundingBox(),
    payments.boundingBox(),
  ])
  expect(detailsBox).not.toBeNull()
  expect(paymentsBox).not.toBeNull()
  // Within a pixel: Firefox places boxes on fractional pixels.
  if (isMobile) {
    expect(Math.abs(paymentsBox!.x - detailsBox!.x)).toBeLessThanOrEqual(1)
    expect(paymentsBox!.y).toBeGreaterThan(detailsBox!.y + detailsBox!.height)
  } else {
    expect(paymentsBox!.x).toBeGreaterThan(detailsBox!.x + detailsBox!.width)
    expect(Math.abs(paymentsBox!.y - detailsBox!.y)).toBeLessThanOrEqual(1)
  }

  const form = page.getByRole('form', { name: 'Stammdaten' })
  await expect(form.getByLabel('Laufzeitende')).toHaveValue('31.12.2030')
  await expect(form.getByText('unsicher')).toHaveCount(1)
  await form.getByLabel('Beitrag in €').fill('10,50')
  await form.getByRole('button', { name: 'Änderungen speichern' }).click()
  await expect(page.getByText('Gespeichert.', { exact: true })).toBeVisible()
  await expect(form.getByText('von Hand')).toHaveCount(1)

  await page.reload()
  await expect(form.getByLabel('Beitrag in €')).toHaveValue('10,50')
  await expect(form.getByText('von Hand')).toHaveCount(1)
  await expectNoHorizontalOverflow(page)
})

test('Ein Brief lässt sich vom Vertrag lösen', async ({ page }, testInfo) => {
  const names = viewContracts(testInfo.project.name)
  await openContract(page, 'Versicherung', names.household)
  await expect(contractLetters(page)).toHaveCount(3)
  await page
    .getByRole('button', { name: 'Brief vom 01.03.2026 vom Vertrag lösen' })
    .click()
  await expect(contractLetters(page)).toHaveCount(2)
  await expect(contractLetters(page)).not.toContainText([names.detachSummary])
  await page.reload()
  await expect(contractLetters(page)).toHaveCount(2)
})

test('Zwei doppelte Verträge lassen sich ohne Briefverlust zusammenführen', async ({
  page,
}, testInfo) => {
  const { insurer } = viewContracts(testInfo.project.name)
  const names = mergeContractNames(testInfo.project.name, testInfo.retry)
  await openContract(page, 'Versicherung', names.target)
  await expect(contractLetters(page)).toHaveCount(2)
  await page
    .getByRole('button', { name: 'Mit anderem Vertrag zusammenführen …' })
    .click()
  const dialog = page.getByRole('dialog')
  await dialog
    .getByLabel('Doppelter Vertrag')
    .selectOption({ label: `${names.duplicate} – ${insurer}` })
  await expect(dialog).toContainText('1 Brief kommt hierher.')
  await dialog.getByRole('button', { name: 'Zusammenführen' }).click()
  await expect(
    page.getByText(`„${names.duplicate}“ wurde hier eingefügt.`, {
      exact: true,
    }),
  ).toBeVisible()
  await expect(contractLetters(page)).toHaveCount(3)
  for (const summary of [
    names.duplicateSummary,
    names.invoiceSummary,
    names.policySummary,
  ])
    await expect(
      contractLetters(page).filter({ hasText: summary }),
    ).toHaveCount(1)

  await page.getByRole('link', { name: 'Zurück zu den Verträgen' }).click()
  await expect(card(page, 'Versicherung', names.target)).toBeVisible()
  await expect(page.getByRole('link', { name: names.duplicate })).toHaveCount(0)
})

test('Ein Vertrag lässt sich von Hand anlegen, korrigieren, beenden und wieder aufnehmen', async ({
  page,
}, testInfo) => {
  const names = viewContracts(testInfo.project.name)
  await page.goto('/vertraege')
  await page.getByRole('button', { name: 'Neuer Vertrag' }).click()
  const form = page.getByRole('form', { name: 'Neuer Vertrag' })
  await form.getByLabel('Art').selectOption({ label: 'Versicherung' })
  await form.getByLabel('Anbieter').fill(names.createdProvider)
  await form.getByLabel('Bezeichnung').fill(names.created)
  await form.getByLabel('Beitrag in €').fill('4,50')
  await form.getByLabel('Zahlweise').selectOption('monatlich')
  await form.getByLabel('Kündigungsfrist').fill('1 Monat')
  await form.getByRole('button', { name: 'Vertrag anlegen' }).click()
  await expect(page.getByRole('heading', { name: names.created })).toBeVisible()
  await expect(page).toHaveURL(/\/vertraege\/\d+$/u)

  const details = page.getByRole('region', { name: 'Angaben zum Vertrag' })
  const termEnd = details.getByRole('textbox', { name: 'Laufzeitende' })
  await expect(termEnd).toHaveValue('')
  await termEnd.fill('31.12.2031')
  const unsaved = details.getByText('✎ Nicht gespeichert', { exact: true })
  await expect(unsaved).toBeVisible()
  await details.getByRole('button', { name: 'Änderungen speichern' }).click()
  await expect(page.getByText('Gespeichert.', { exact: true })).toBeVisible()
  await expect(unsaved).toHaveCount(0)
  await page.reload()
  await expect(termEnd).toHaveValue('31.12.2031')

  await page
    .getByRole('region', { name: 'Laufzeit' })
    .getByRole('button', { name: 'Als beendet markieren' })
    .click()
  await expect(page.getByText(/^Als beendet zum .* markiert\.$/u)).toBeVisible()
  await page.getByRole('link', { name: 'Zurück zu den Verträgen' }).click()
  const ended = card(page, 'Beendet', names.created)
  await expect(ended).toContainText('4,50 € monatlich')
  await expect(
    page
      .getByRole('region', { name: 'Versicherung', exact: true })
      .getByRole('link', { name: names.created }),
  ).toHaveCount(0)

  await ended.getByRole('link', { name: names.created }).click()
  await page
    .getByRole('button', { name: 'Wieder als laufend markieren' })
    .click()
  await expect(
    page.getByText('Der Vertrag läuft wieder.', { exact: true }),
  ).toBeVisible()
  await page.getByRole('link', { name: 'Zurück zu den Verträgen' }).click()
  await expect(card(page, 'Versicherung', names.created)).toBeVisible()
})

test('Ein Brief lässt sich im Zuordnen-Fenster mit einem Vertrag verbinden und auf der Briefseite lösen', async ({
  page,
}, { project, retry }) => {
  const names = viewContracts(project.name)
  const letter = contractAssignmentLetter(project.name, 'Bank', retry)
  await page.goto(`/ablage?q=${encodeURIComponent(letter.sender)}`)
  const row = filingRows(page)
  await expect(row).toHaveCount(1)
  const assign = row.getByRole('button', { name: /^Zuordnen:/u })
  const dialog = page.getByRole('dialog', { name: 'Zuordnen' })
  const name = `${names.bank} – ${names.bankProvider}`
  const choice = dialog.getByRole('checkbox', { name, exact: true })
  const save = dialog.getByRole('button', { name: 'Übernehmen' })
  await assign.click()
  await dialog.getByRole('searchbox', { name: 'Ziele suchen' }).fill(names.bank)
  await expect(choice).not.toBeChecked()
  await choice.check()
  await save.click()
  await expect(
    page.getByText(`Zugeordnet: Vertrag ${names.bank}.`),
  ).toBeVisible()

  const panel = page.getByRole('region', { name: 'Verträge' })
  await row.getByRole('link', { name: letter.sender, exact: true }).click()
  await expect(panel.getByRole('link', { name })).toBeVisible()
  await expect(panel.getByText('von Hand')).toBeVisible()
  await expectNoHorizontalOverflow(page)

  await panel
    .getByRole('button', { name: `Vom Vertrag ${names.bank} lösen` })
    .click()
  await expect(panel.getByRole('link', { name })).toHaveCount(0)
  await expectNoHorizontalOverflow(page)
})

test('Ein Brief erscheint nach dem Zuordnen beim Vertrag und verschwindet nach dem Lösen im selben Fenster', async ({
  page,
}, { project, retry }) => {
  const names = viewContracts(project.name)
  const letter = contractAssignmentLetter(project.name, 'Strom', retry)
  const filing = `/ablage?q=${encodeURIComponent(letter.sender)}`
  await openContract(page, 'Strom und Gas', names.power)
  await expect(
    contractLetters(page).filter({ hasText: letter.summary }),
  ).toHaveCount(0)
  await page
    .getByRole('region', { name: 'Briefe zum Vertrag' })
    .getByRole('link', { name: 'Ablage', exact: true })
    .click()
  await expect(page).toHaveURL(/\/ablage(?:\?|$)/u)
  await page.goto(filing)
  const row = filingRows(page)
  await expect(row).toHaveCount(1)
  const assign = row.getByRole('button', { name: /^Zuordnen:/u })
  await assign.click()
  const dialog = page.getByRole('dialog', { name: 'Zuordnen' })
  const choice = dialog.getByRole('checkbox', {
    name: `${names.power} – ${names.utility}`,
    exact: true,
  })
  const save = dialog.getByRole('button', { name: 'Übernehmen' })
  await dialog
    .getByRole('searchbox', { name: 'Ziele suchen' })
    .fill(names.power)
  await choice.check()
  await save.click()
  await expect(
    page.getByText(`Zugeordnet: Vertrag ${names.power}.`),
  ).toBeVisible()

  await openContract(page, 'Strom und Gas', names.power)
  await expect(
    contractLetters(page).filter({ hasText: letter.summary }),
  ).toHaveCount(1)

  await page.goto(filing)
  await assign.click()
  await expect(choice).toBeChecked()
  await choice.uncheck()
  await save.click()
  await expect(
    page.getByText(`Entfernt: Vertrag ${names.power}.`),
  ).toBeVisible()

  await openContract(page, 'Strom und Gas', names.power)
  await expect(
    contractLetters(page).filter({ hasText: letter.summary }),
  ).toHaveCount(0)
  await expect(
    contractLetters(page).filter({ hasText: `Stromvertrag ${project.name}` }),
  ).toBeVisible()
})
