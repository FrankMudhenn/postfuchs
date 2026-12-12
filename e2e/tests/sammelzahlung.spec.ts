import type { Page } from '@playwright/test'
import { sammelzahlungSenders } from '../seed/sammelzahlung.mjs'
import { zahlungAccounts } from '../seed/zahlungen.mjs'
import { expect, test } from '../support/fixtures'
import { filterBySender } from '../support/locators'
import { expectNoHorizontalOverflow, signIn } from '../support/session'

test.describe.configure({ mode: 'default' })

test.beforeEach(async ({ page }, { project }) => {
  const account = zahlungAccounts[project.name]
  if (!account) throw new Error('Kein Zahlungs-Testkonto für diese Ansicht.')
  await signIn(page, account)
})

function payments(page: Page) {
  return page.getByRole('region', { name: 'Zahlungen' }).getByRole('listitem')
}

async function openBills(page: Page, sender: string) {
  await page.goto('/zu-erledigen')
  await filterBySender(page, sender)
}

async function openSettleDialog(page: Page) {
  await page
    .getByRole('group', { name: 'Auswahl' })
    .getByRole('button', { name: 'Bezahlt …' })
    .click()
  return page.getByRole('dialog')
}

async function undoTransfer(page: Page, question: string, notice: string) {
  await page
    .getByRole('button', { name: 'Rückgängig (ganze Überweisung)' })
    .click()
  const dialog = page.getByRole('dialog', {
    name: 'Überweisung rückgängig machen',
  })
  await expect(dialog.getByText(question, { exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: 'Rückgängig', exact: true }).click()
  await expect(page.getByText(notice, { exact: true })).toBeVisible()
}

test('Zahlungen an Gemeinde und Wasserverband lassen sich ohne gemeinsame Überweisung abhaken', async ({
  page,
}, { project, retry }) => {
  const { municipality, water } = sammelzahlungSenders(project.name, retry)
  await page.goto('/zu-erledigen')
  const municipalBill = payments(page)
    .filter({
      has: page.getByRole('link', { name: municipality, exact: true }),
    })
    .filter({ hasText: 'Abfallgebühr' })
  await municipalBill.getByRole('checkbox').check()
  await payments(page)
    .filter({ has: page.getByRole('link', { name: water, exact: true }) })
    .getByRole('checkbox')
    .check()
  const dialog = await openSettleDialog(page)
  await expect(dialog.getByLabel(/Überwiesener Betrag/u)).toHaveCount(0)
  await expect(
    dialog.getByText(
      'Die Zahlungen gehen an verschiedene Empfänger (Absender oder Bankverbindung). Eine gemeinsame Überweisung lässt sich deshalb nicht eintragen.',
    ),
  ).toBeVisible()
  await expect(
    dialog.getByRole('button', {
      name: '2 Zahlungen als bezahlt markieren',
      exact: true,
    }),
  ).toBeEnabled()
})

test('Fünf Rechnungen werden mit einer Überweisung abgehakt und wieder geöffnet', async ({
  page,
  isMobile,
}, { project, retry }) => {
  const { municipality } = sammelzahlungSenders(project.name, retry)
  await openBills(page, municipality)
  await expect(payments(page)).toHaveCount(5)
  await page
    .getByRole('checkbox', { name: 'Alle sichtbaren auswählen' })
    .check()
  const dialog = await openSettleDialog(page)
  await dialog.getByLabel('Überwiesener Betrag (freiwillig)').fill('700,00')
  await expect(dialog).toContainText(
    '700,00 € überwiesen, 683,40 € zugeordnet, 16,60 € nicht zugeordnet',
  )
  await expectNoHorizontalOverflow(page)
  await dialog
    .getByRole('button', {
      name: '5 Zahlungen als bezahlt markieren',
      exact: true,
    })
    .click()
  await expect(
    page.getByText(
      '5 Zahlungen als bezahlt markiert, als eine Überweisung über 700,00 €.',
    ),
  ).toBeVisible()
  await expect(payments(page)).toHaveCount(0)
  await page.getByRole('link', { name: 'Überweisung ansehen' }).click()

  await expect(
    page.getByRole('heading', { name: `Überweisung an ${municipality}` }),
  ).toBeVisible()
  const covered = page.getByRole('region', { name: 'Zugeordnete Zahlungen' })
  await expect(covered.getByRole('listitem')).toHaveCount(5)
  const [coveredBox, assignmentBox] = await Promise.all([
    covered.boundingBox(),
    page.getByRole('region', { name: 'Zuordnen', exact: true }).boundingBox(),
  ])
  expect(coveredBox).not.toBeNull()
  expect(assignmentBox).not.toBeNull()
  if (isMobile) {
    expect(Math.abs(coveredBox!.x - assignmentBox!.x)).toBeLessThanOrEqual(1)
    expect(
      Math.abs(coveredBox!.width - assignmentBox!.width),
    ).toBeLessThanOrEqual(1)
    expect(
      assignmentBox!.y - (coveredBox!.y + coveredBox!.height),
    ).toBeGreaterThanOrEqual(-1)
  } else {
    expect(Math.abs(coveredBox!.y - assignmentBox!.y)).toBeLessThanOrEqual(1)
    expect(
      assignmentBox!.x - (coveredBox!.x + coveredBox!.width),
    ).toBeGreaterThanOrEqual(-1)
    expect(assignmentBox!.x - coveredBox!.x).toBeGreaterThan(1)
  }
  await expect(
    covered.getByText('Straßenreinigung', { exact: true }),
  ).toBeVisible()
  await expect(
    page.getByText('16,60 € nicht zugeordnet', { exact: true }),
  ).toBeVisible()
  await expectNoHorizontalOverflow(page)
  await undoTransfer(
    page,
    'Alle 5 Zahlungen wieder öffnen und die Überweisung entfernen?',
    'Überweisung entfernt. 5 Zahlungen sind wieder offen.',
  )
  await openBills(page, municipality)
  await expect(payments(page)).toHaveCount(5)
})

test('Bei einer kleineren Überweisung bleibt die nicht angekreuzte Rechnung offen', async ({
  page,
}, { project, retry }) => {
  const { partial } = sammelzahlungSenders(project.name, retry)
  await openBills(page, partial)
  await expect(payments(page)).toHaveCount(5)
  await page
    .getByRole('checkbox', { name: 'Alle sichtbaren auswählen' })
    .check()
  const dialog = await openSettleDialog(page)
  await dialog.getByLabel('Überwiesener Betrag (freiwillig)').fill('680,00')
  const question = dialog.getByRole('group', {
    name: /Der überwiesene Betrag ist kleiner als die Summe/u,
  })
  await expect(question).toBeVisible()
  await expect(question.getByRole('checkbox', { checked: false })).toHaveCount(
    5,
  )
  await expect(
    dialog.getByRole('button', { name: '0 Zahlungen als bezahlt markieren' }),
  ).toBeDisabled()
  for (const occasion of [
    'Grundsteuer 1. Quartal',
    'Abfallgebühr',
    'Grundsteuer 2. Quartal',
    'Grundsteuer 3. Quartal',
  ]) {
    await question
      .getByRole('checkbox', { name: new RegExp(occasion, 'u') })
      .check()
  }
  await expect(dialog).toContainText(
    '680,00 € überwiesen, 635,90 € zugeordnet, 44,10 € nicht zugeordnet',
  )
  await expectNoHorizontalOverflow(page)
  await dialog
    .getByRole('button', {
      name: '4 Zahlungen als bezahlt markieren',
      exact: true,
    })
    .click()
  await expect(payments(page)).toHaveCount(1)
  await expect(
    payments(page).getByText('47,50 €', { exact: true }),
  ).toBeVisible()
  await expect(payments(page).getByText('Straßenreinigung')).toBeVisible()
  await page.getByRole('link', { name: 'Überweisung ansehen' }).click()
  await undoTransfer(
    page,
    'Alle 4 Zahlungen wieder öffnen und die Überweisung entfernen?',
    'Überweisung entfernt. 4 Zahlungen sind wieder offen.',
  )
  await openBills(page, partial)
  await expect(payments(page)).toHaveCount(5)
})

test('Eine Überweisung ohne Brief taucht bei der passenden offenen Rechnung auf und lässt sich zuordnen', async ({
  page,
}, { project, retry }) => {
  const { district } = sammelzahlungSenders(project.name, retry)
  await page.goto('/absender')
  const main = page.getByRole('main')
  await main
    .getByRole('link')
    .filter({ has: page.getByText(district, { exact: true }) })
    .click()
  await page
    .getByRole('button', { name: 'Überweisung ohne Brief eintragen' })
    .click()
  const dialog = page.getByRole('dialog', {
    name: 'Überweisung ohne Brief eintragen',
  })
  await dialog.getByLabel('Betrag', { exact: true }).fill('89,90')
  await dialog.getByLabel('Zweck (freiwillig)').fill('Hundesteuer 2026')
  await dialog.getByRole('button', { name: 'Eintragen', exact: true }).click()
  // The confirmation shows in the notice after saving, the entry in the history.
  await expect(
    page.getByText('Überweisung eingetragen.', { exact: true }),
  ).toBeVisible()
  const history = page.getByRole('region', { name: 'Zahlungshistorie' })
  await expect(
    history.getByText('ohne Brief · 89,90 € nicht zugeordnet'),
  ).toBeVisible()
  await expect(history.getByText('Notiz: Hundesteuer 2026')).toBeVisible()
  await expectNoHorizontalOverflow(page)

  await openBills(page, district)
  // Until the filtered list is shown, the list holds every view's copy of
  // this seed; wait for the one open bill and use its own entry (#250).
  await expect(payments(page)).toHaveCount(1)
  const bill = payments(page).filter({
    has: page.getByRole('link', { name: district, exact: true }),
  })
  await expect(bill.getByText('Vielleicht schon bezahlt')).toBeVisible()
  await bill.getByRole('link', { name: district, exact: true }).click()
  await expect(
    page.getByText('Vielleicht schon bezahlt', { exact: true }),
  ).toBeVisible()
  await page
    .getByRole('button', { name: 'Dieser Überweisung zuordnen' })
    .click()
  await expect(
    page.getByRole('heading', { name: 'Teil einer Überweisung' }),
  ).toBeVisible()
  await page.getByRole('link', { name: 'Überweisung ansehen' }).click()
  await undoTransfer(
    page,
    '1 Zahlung wieder öffnen und die Überweisung entfernen?',
    'Überweisung entfernt. Die Zahlung ist wieder offen.',
  )
  await openBills(page, district)
  await expect(payments(page)).toHaveCount(1)
  await expect(
    payments(page).getByText('Vielleicht schon bezahlt', { exact: true }),
  ).toHaveCount(0)
})
