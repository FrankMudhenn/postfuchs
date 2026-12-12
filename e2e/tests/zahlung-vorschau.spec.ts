import { manualPaymentSender } from '../seed/zahlung-von-hand.mjs'
import { zahlungAccounts } from '../seed/zahlungen.mjs'
import { expect, test } from '../support/fixtures'
import { filterFilingBySender } from '../support/filing'
import { signIn } from '../support/session'

test.beforeEach(async ({ page }, { project, retry }) => {
  const account = zahlungAccounts[project.name]
  if (!account) throw new Error('Kein Zahlungs-Testkonto für diese Ansicht.')
  await signIn(page, account)
  // These tests never save, and the correction seed keeps its letter and payment.
  const sender = manualPaymentSender('Korrigieren', project.name, retry)
  await page.goto('/ablage')
  await filterFilingBySender(page, sender)
  await page
    .getByRole('region', { name: 'Briefe' })
    .getByRole('link', { name: sender, exact: true })
    .click()
  await page
    .getByRole('region', { name: 'Zahlungen', exact: true })
    .getByRole('link', { name: 'Korrigieren' })
    .click()
})

test('Zeigt beim Korrigieren den Brief rechts neben dem Formular', async ({
  page,
}, { project }) => {
  test.skip(project.name === 'mobile', 'Zwei Spalten gibt es am Rechner.')
  const dialog = page.getByRole('dialog', { name: 'Zahlung korrigieren' })
  const amount = dialog.getByLabel('Betrag', { exact: true })
  // Page images, not the embedded PDF: it would keep the keyboard.
  const pdf = dialog.getByRole('img', { name: 'Seite 1' })
  await expect(amount).toBeFocused()
  await expect(pdf).toBeVisible()
  await expect
    .poll(() =>
      pdf.evaluate((pageImage: HTMLImageElement) => pageImage.naturalWidth),
    )
    .toBeGreaterThan(0)
  await expect
    .poll(() =>
      pdf.evaluate((pageImage) => pageImage.getBoundingClientRect().height),
    )
    .toBeGreaterThan(0)
  const formBox = await amount.boundingBox()
  const pdfBox = await pdf.boundingBox()
  if (!formBox || !pdfBox)
    throw new Error('Formular und PDF müssen sichtbar sein.')
  expect(pdfBox.x).toBeGreaterThan(formBox.x + formBox.width)
  expect(pdfBox.y).toBeLessThan(formBox.y + formBox.height)
  expect(pdfBox.y + pdfBox.height).toBeGreaterThan(formBox.y)

  // A click into the letter keeps the keyboard with the dialog.
  await pdf.click()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
})

test('Behält am Handy den Betrag beim Wechsel zum Brief und zurück', async ({
  page,
}, { project }) => {
  test.skip(project.name !== 'mobile', 'Den Umschalter gibt es am Handy.')
  const dialog = page.getByRole('dialog', { name: 'Zahlung korrigieren' })
  const amount = dialog.getByLabel('Betrag', { exact: true })
  const form = dialog.getByRole('button', { name: 'Formular' })
  await expect(amount).toBeFocused()
  await expect(form).toHaveAttribute('aria-pressed', 'true')
  await amount.fill('57,80')
  await dialog.getByRole('button', { name: 'Brief' }).click()
  const image = dialog.getByRole('img', { name: 'Seite 1' })
  await expect(image).toBeVisible()
  await expect
    .poll(() =>
      image.evaluate((pageImage: HTMLImageElement) => pageImage.naturalWidth),
    )
    .toBeGreaterThan(0)
  await expect(amount).toBeHidden()
  await form.click()
  await expect(amount).toBeVisible()
  await expect(amount).toHaveValue('57,80')
})
