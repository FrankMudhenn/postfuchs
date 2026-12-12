import type { PaymentListResponse } from '@postfuchs/shared'
import type { Page } from '@playwright/test'
import {
  crossedReminderSender,
  readOnlySender,
} from '../seed/gekreuzte-mahnung.mjs'
import { zahlungAccounts } from '../seed/zahlungen.mjs'
import { expect, test } from '../support/fixtures'
import { signIn } from '../support/session'

const hintText =
  'Diese Mahnung wurde geschrieben, bevor deine Zahlung beim Absender angekommen sein kann. Möglicherweise sind noch 5,00 € Gebühren offen.'
const openedText = 'Du hast diese Mahnung trotz deiner Zahlung geöffnet.'
const paidLinkName = '120,00 € am 10.11.2026'

async function showCase(page: Page, view: string, sender: string) {
  await signIn(page, zahlungAccounts[view]!)
  const response = await page.request.get('/api/payments?ansicht=erledigt')
  expect(response.ok()).toBe(true)
  const settled = (await response.json()) as PaymentListResponse
  const invoice = settled.items.find(({ recipient }) => recipient === sender)
  if (!invoice?.sender) throw new Error(`Testrechnung fehlt: ${sender}`)

  const listPath = `/zu-erledigen?absender=${invoice.sender.id}`
  await page.goto(listPath)
  // The hint list spans all senders. Identify this notice by its paid invoice.
  const paidLink = page
    .getByRole('link', { name: paidLinkName, exact: true })
    .and(page.locator(`[href="/zu-erledigen/${invoice.id}"]`))
  const hint = page
    .getByRole('region', { name: 'Hinweise', exact: true })
    .getByRole('group')
    .filter({ has: paidLink })
  return { hint, listPath }
}

test('Erst nach dem Öffnen erscheint die Mahnung mit 5,00 € als Zahlung', async ({
  page,
}, { project, retry }) => {
  const sender = crossedReminderSender('Restbetrag', project.name, retry)
  const { hint } = await showCase(page, project.name, sender)

  const payment = page
    .getByRole('region', { name: 'Zahlungen' })
    .getByRole('listitem')
    .filter({ has: page.getByRole('link', { name: sender, exact: true }) })
  await expect(hint.getByText(hintText, { exact: true })).toBeVisible()
  await expect(hint.getByRole('checkbox')).toHaveCount(0)
  // Parallel specs change the global total in the same database.
  await expect(payment).toHaveCount(0)

  await hint.getByRole('button', { name: 'Restbetrag öffnen' }).click()
  await expect(hint).toHaveCount(0)
  // The amount and its basis share one element.
  await expect(payment).toContainText(/5,00\s€\s*Rest von 125,00\s€/)
  await expect(
    payment.getByRole('checkbox', { name: `Auswählen: ${sender}, 5,00 €` }),
  ).toBeVisible()
  await payment.getByRole('link', { name: sender, exact: true }).click()
  await expect(
    page.getByRole('heading', { name: `${sender}: 5,00 €` }),
  ).toBeVisible()
  await expect(page.getByText(openedText, { exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'Brief öffnen', exact: true }).click()
  await expect(page.getByText(openedText, { exact: true })).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Zurücknehmen', exact: true }),
  ).toBeVisible()
  await page.goBack()
  await page.getByRole('button', { name: 'Zurücknehmen', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: `${sender}: 125,00 €` }),
  ).toBeVisible()
  await page.getByRole('link', { name: 'Zurück zu „Zu erledigen“' }).click()
  await expect(hint.getByText(hintText, { exact: true })).toBeVisible()
  await expect(payment).toHaveCount(0)
})

test('Der Hinweis führt zur bezahlten Rechnung und zum Mahnbrief', async ({
  page,
}, { project }) => {
  const { hint } = await showCase(page, project.name, readOnlySender)

  await hint.getByRole('link', { name: paidLinkName, exact: true }).click()
  await expect(
    page.getByRole('heading', {
      name: `${readOnlySender}: 120,00 €`,
      exact: true,
    }),
  ).toBeVisible()
  await expect(page.getByText(hintText, { exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'Mahnung vom 08.11.2026' }).click()
  await expect(
    page.getByRole('heading', { name: `Mahnung von ${readOnlySender}` }),
  ).toBeVisible()
  await expect(page.getByText(hintText, { exact: true })).toBeVisible()
})

test('Ein ausgeblendeter Hinweis lässt sich am Mahnbrief wieder einblenden', async ({
  page,
}, { project, retry }) => {
  const sender = crossedReminderSender('Ausblenden', project.name, retry)
  const { hint, listPath } = await showCase(page, project.name, sender)

  const link = hint.getByRole('link', { name: 'Mahnung vom 08.11.2026' })
  const letterPath = await link.getAttribute('href')
  expect(letterPath).toMatch(/^\/ablage\/\d+$/u)
  await hint.getByRole('button', { name: 'Erledigt', exact: true }).click()
  await expect(hint).toHaveCount(0)
  await page.goto(letterPath!)
  await expect(
    page.getByText('Hinweis auf möglicherweise offene Gebühren ausgeblendet.', {
      exact: true,
    }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Wieder einblenden' }).click()
  await expect(page.getByText(hintText, { exact: true })).toBeVisible()
  await page.goto(listPath)
  await expect(hint.getByText(hintText, { exact: true })).toBeVisible()
})
