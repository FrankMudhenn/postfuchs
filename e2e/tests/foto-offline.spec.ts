import { fileURLToPath } from 'node:url'
import type { Page } from '@playwright/test'
import { testAccounts } from '../seed/konten.mjs'
import { expect, test } from '../support/fixtures'
import { signIn } from '../support/session'

test.use({ serviceWorkers: 'block' })

async function choosePhoto(page: Page) {
  await page.getByRole('button', { name: 'Fotos hochladen' }).click()
  const dialog = page.getByRole('dialog', { name: 'Fotos als Brief hochladen' })
  await dialog
    .getByLabel('Fotos auswählen')
    .setInputFiles(
      fileURLToPath(
        new URL('../fixtures/erfundenes-foto-seite-1.jpg', import.meta.url),
      ),
    )
  return dialog
}

test('Ein wartender Foto-Upload lässt sich schließen und wird danach nicht gesendet', async ({
  page,
}) => {
  const destinations: string[] = []
  await page.route('**/api/uploads/fotos**', (route) => {
    destinations.push(new URL(route.request().url()).search)
    return route.fulfill({
      status: 202,
      json: { fileName: 'erfundenes-foto.tar', source: 'scan', legacy: false },
    })
  })
  await signIn(page, testAccounts.startseite)
  await page.goto('/ablage')
  const dialog = await choosePhoto(page)
  await dialog.getByRole('radio', { name: /^Privat/u }).check()
  // Report an offline browser without breaking unrelated requests.
  await page.evaluate(() => window.dispatchEvent(new Event('offline')))
  const send = dialog.getByRole('button', {
    name: 'Als Brief mit 1 Seite hochladen',
  })
  await send.click()
  await expect(send).toHaveCount(0)
  expect(destinations).toEqual([])

  await dialog.getByRole('button', { name: 'Schließen' }).click()
  await expect(dialog).toBeHidden()
  await page.evaluate(() => window.dispatchEvent(new Event('online')))

  const next = await choosePhoto(page)
  await next.getByRole('radio', { name: /^Normal/u }).check()
  await next
    .getByRole('button', { name: 'Als Brief mit 1 Seite hochladen' })
    .click()
  await expect(
    page.getByText(
      'Das Foto wurde als Brief hochgeladen und erscheint in Kürze in der Ablage.',
    ),
  ).toBeVisible()
  expect(destinations).toEqual([''])
})

test('Browser-Zurück bricht den wartenden Foto-Upload vor einem sofortigen Online-Ereignis ab', async ({
  page,
}) => {
  const destinations: string[] = []
  await page.route('**/api/uploads/fotos**', (route) => {
    destinations.push(new URL(route.request().url()).search)
    return route.fulfill({
      status: 202,
      json: { fileName: 'erfundenes-foto.tar', source: 'scan', legacy: false },
    })
  })
  await signIn(page, testAccounts.startseite)
  await page.getByRole('link', { name: 'Ablage', exact: true }).click()
  const dialog = await choosePhoto(page)
  await dialog.getByRole('radio', { name: /^Privat/u }).check()
  await page.evaluate(() => window.dispatchEvent(new Event('offline')))
  await dialog
    .getByRole('button', { name: 'Als Brief mit 1 Seite hochladen' })
    .click()
  await expect(dialog.getByRole('status')).toContainText('Keine Verbindung')

  await dialog.evaluate((element) => {
    const readFile = File.prototype.arrayBuffer
    document.documentElement.dataset.uploadReads = '0'
    File.prototype.arrayBuffer = async function () {
      document.documentElement.dataset.uploadReads = '1'
      // Finish the read after timers from the unmount have had a turn.
      await new Promise((resolve) => setTimeout(resolve, 0))
      return readFile.call(this)
    }
    const removed = new MutationObserver(() => {
      if (element.isConnected) return
      removed.disconnect()
      window.dispatchEvent(new Event('online'))
      setTimeout(() => {
        document.documentElement.dataset.onlineAfterBack = 'true'
      }, 0)
    })
    removed.observe(document.body, { childList: true, subtree: true })
  })
  await page.goBack()
  await expect(dialog).toBeHidden()
  await expect(page.locator('html')).toHaveAttribute(
    'data-online-after-back',
    'true',
  )
  await expect(page.locator('html')).toHaveAttribute('data-upload-reads', '0')
  expect(destinations).toEqual([])
})

test('Der Foto-Dialog benennt das Warten auf die Verbindung und den Abbruch', async ({
  page,
}) => {
  await signIn(page, testAccounts.startseite)
  await page.goto('/ablage')
  const dialog = await choosePhoto(page)
  await page.evaluate(() => window.dispatchEvent(new Event('offline')))
  await dialog
    .getByRole('button', { name: 'Als Brief mit 1 Seite hochladen' })
    .click()
  await expect(
    dialog.getByRole('button', { name: 'Wartet auf Verbindung …' }),
  ).toBeDisabled()
  await expect(dialog.getByRole('status')).toHaveText(
    'Keine Verbindung. Schließe den Dialog, um das Hochladen abzubrechen.',
  )
})
