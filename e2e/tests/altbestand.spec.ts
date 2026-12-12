import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import { ablageAccounts } from '../seed/ablage.mjs'
import { legacySender } from '../seed/altbestand.mjs'
import { expect, test } from '../support/fixtures'
import { filingRows, filterFilingBySender } from '../support/filing'
import { signIn } from '../support/session'

// Within one view, the filter test reads the letters before the tests edit them.
test.describe.configure({ mode: 'default' })

test.beforeEach(async ({ page }, testInfo) => {
  const account = ablageAccounts[testInfo.project.name]
  if (!account) throw new Error('Kein Ablage-Testkonto für diese Ansicht.')
  await signIn(page, account)
})

function letters(page: Page) {
  return page.getByRole('region', { name: 'Briefe' })
}

async function showSenderLetters(page: Page, sender: string) {
  await page.goto('/ablage')
  await filterFilingBySender(page, sender)
  await expect(
    letters(page).getByText('3 Briefe', { exact: true }),
  ).toBeVisible()
}

test('Die Ablage zeigt und filtert Briefe im Altbestand', async ({
  page,
}, testInfo) => {
  const sender = legacySender(testInfo.project.name, testInfo.retry)
  await showSenderLetters(page, sender)
  const rows = filingRows(page)
  const bill = rows.filter({ hasText: 'Alte Rechnung' })
  await expect(bill.getByRole('link', { name: sender })).toBeVisible()
  await expect(bill.getByText('Altbestand', { exact: true })).toBeVisible()
  await expect(
    rows.filter({ hasText: 'Mitteilung ohne Altbestand' }),
  ).toBeVisible()

  await page
    .getByRole('combobox', { name: 'Altbestand', exact: true })
    .selectOption({ label: 'Nur Altbestand' })
  await expect(page).toHaveURL(/altbestand=ja/u)
  await expect(
    letters(page).getByText('2 Briefe', { exact: true }),
  ).toBeVisible()
  await expect(rows).toHaveCount(2)
  await expect(rows.getByText('Altbestand', { exact: true })).toHaveCount(2)
  await expect(rows.filter({ hasText: 'Alte Rechnung' })).toBeVisible()
  await expect(rows.filter({ hasText: 'Alte Mitteilung' })).toBeVisible()
})

test('Eine Altbestand-Zahlung lässt sich unter Erledigt öffnen', async ({
  page,
}, testInfo) => {
  const sender = legacySender(testInfo.project.name, testInfo.retry)
  await page.goto('/zu-erledigen')
  const payments = page.getByRole('region', { name: 'Zahlungen' })
  const link = payments.getByRole('link', { name: sender, exact: true })
  const row = payments.getByRole('listitem').filter({
    has: page.getByRole('link', { name: sender, exact: true }),
  })
  await expect(payments.getByRole('list')).toBeVisible()
  await expect(link).toHaveCount(0)
  await page
    .getByRole('navigation', { name: 'Ansicht' })
    .getByRole('button', { name: 'Erledigt', exact: true })
    .click()
  await expect(row.getByText('87,65 €', { exact: true })).toBeVisible()
  await expect(row.getByText('Altbestand', { exact: true })).toBeVisible()
  const paymentPath = await link.getAttribute('href')
  expect(paymentPath).toMatch(/^\/zu-erledigen\/\d+$/u)
  try {
    await row.getByRole('button', { name: 'Öffnen', exact: true }).click()
    await expect(
      page.getByText('Die Zahlung ist jetzt offen.', { exact: true }),
    ).toBeVisible()
    // The open list shows its cached rows first and asks the server again.
    // Measured in CI (Firefox): that request left 2.4 s after the click, and
    // drawing the 227 fresh rows took longer than the default 5 s were left.
    const openList = page.waitForResponse((response) => {
      const url = new URL(response.url())
      return url.pathname === '/api/payments' && url.search === ''
    })
    await Promise.all([
      openList,
      page.getByRole('button', { name: 'Offen', exact: true }).click(),
    ])
    await expect(row.getByText('87,65 €', { exact: true })).toBeVisible({
      timeout: 15_000,
    })
    await expect(row.getByRole('checkbox')).toBeVisible()
  } finally {
    // Marking the letter again clears the manual opening and restores the seed.
    await page.goto(paymentPath!)
    await page.getByRole('link', { name: 'Brief öffnen', exact: true }).click()
    const legacy = page.getByRole('checkbox', { name: 'Altbestand' })
    await legacy.uncheck()
    await expect(
      page.getByText('Aus dem Altbestand genommen.', { exact: true }),
    ).toBeVisible()
    await legacy.check()
    await expect(
      page.getByText('In den Altbestand gelegt.', { exact: true }),
    ).toBeVisible()
    await expect(legacy).toBeChecked()
    await expect(legacy).toBeEnabled()
  }
})

test('Ein Brief ohne Zahlung lässt sich aus dem Altbestand nehmen und zurücklegen', async ({
  page,
}, testInfo) => {
  const sender = legacySender(testInfo.project.name, testInfo.retry)
  await showSenderLetters(page, sender)
  await letters(page)
    .getByRole('listitem')
    .filter({ hasText: 'Alte Mitteilung' })
    .getByRole('link', { name: sender })
    .click()
  const status = page.getByRole('region', { name: 'Status' })
  const legacy = page.getByRole('checkbox', { name: 'Altbestand' })
  const badge = status
    .getByText('Altbestand', { exact: true })
    .filter({ hasNot: legacy })
  await expect(badge).toBeVisible()
  await expect(legacy).toBeChecked()
  await legacy.uncheck()
  await expect(
    page.getByText('Aus dem Altbestand genommen.', { exact: true }),
  ).toBeVisible()
  await expect(legacy).not.toBeChecked()
  await expect(badge).toHaveCount(0)
  await legacy.check()
  await expect(
    page.getByText('In den Altbestand gelegt.', { exact: true }),
  ).toBeVisible()
  await expect(legacy).toBeChecked()
  await expect(badge).toBeVisible()
})

test('Ein als Altbestand hochgeladenes PDF erscheint mit der Plakette', async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000)
  const name = `Altbestand-Upload-${testInfo.project.name}-${testInfo.retry}`
  const pdf = await readFile(
    new URL('../fixtures/erfundene-musterrechnung.pdf', import.meta.url),
  )
  await page.goto('/ablage')
  await page.getByLabel('Ablegen als').selectOption({ label: 'Altbestand' })
  await page.getByLabel('PDF-Datei auswählen').setInputFiles({
    name: `${name}.pdf`,
    mimeType: 'application/pdf',
    // The unchanged fixture is already seeded. A trailing PDF comment gives
    // this copy its own hash for each view and retry.
    buffer: Buffer.concat([pdf, Buffer.from(`\n% ${name}\n`)]),
  })
  await expect(
    page.getByText(
      'Das PDF wurde hochgeladen und erscheint in Kürze in der Ablage.',
      { exact: true },
    ),
  ).toBeVisible()

  await page.getByLabel('Suche im Brieftext').fill(name)
  await expect.poll(() => new URL(page.url()).searchParams.get('q')).toBe(name)
  const row = letters(page)
    .getByRole('listitem')
    .filter({
      has: page.getByRole('link', {
        name: new RegExp(`^${name}-[0-9a-f]{8}\\.pdf$`, 'u'),
      }),
    })
  await expect(async () => {
    await page.reload()
    await expect(row.getByText('Altbestand', { exact: true })).toBeVisible({
      timeout: 2000,
    })
  }).toPass({ timeout: 60_000, intervals: [2000] })
})
