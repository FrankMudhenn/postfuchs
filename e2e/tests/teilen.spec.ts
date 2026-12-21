import type { Page } from '@playwright/test'
import { testAccounts, testPassword } from '../seed/konten.mjs'
import { expect, test } from '../support/fixtures'
import { signIn, signOut } from '../support/session'

// Android hands a share to the installed app as a form POST to /teilen
// (share_target in the manifest). The test sends the same form from the
// page, so the app's service worker takes it as it would a share. What
// stays untested: the share sheet of Android itself.

/** Waits until the service worker runs; only then does it see a share. */
async function workerReady(page: Page) {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
}

/** Shares invented PDFs with the app, like Android's share sheet would. */
async function share(page: Page, files: { name: string; text: string }[]) {
  await page.evaluate((shared) => {
    const form = document.createElement('form')
    form.method = 'POST'
    form.action = '/teilen'
    form.enctype = 'multipart/form-data'
    const input = document.createElement('input')
    input.type = 'file'
    input.name = 'files'
    input.multiple = true
    const transfer = new DataTransfer()
    for (const { name, text } of shared)
      transfer.items.add(new File([text], name, { type: 'application/pdf' }))
    input.files = transfer.files
    form.append(input)
    document.body.append(form)
    form.submit()
  }, files)
  await page.waitForURL('**/teilen')
}

const pdfText = (marker: string) =>
  `%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n% ${marker}\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n`

test('Ein geteiltes PDF wartet auf den Klick und wird dann hochgeladen', async ({
  page,
}, testInfo) => {
  const name = `Geteilt-${testInfo.project.name}-${testInfo.retry}.pdf`
  await signIn(page, testAccounts.startseite)
  await workerReady(page)
  await share(page, [{ name, text: pdfText(name) }])

  await expect(
    page.getByRole('heading', { name: 'Geteilte Dateien', level: 1 }),
  ).toBeVisible()
  await expect(
    page.getByRole('region', { name: 'Dateien' }).getByRole('listitem'),
  ).toHaveText([`${name} (PDF)`])
  await expect(page.getByText(/über „Teilen“ an\./u)).toBeVisible()

  await page.getByRole('button', { name: 'PDF hochladen' }).click()
  await expect(
    page
      .getByRole('status')
      .and(
        page.getByText(
          'Das PDF wurde hochgeladen und erscheint in Kürze in der Ablage.',
          { exact: true },
        ),
      ),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: 'PDF hochladen' })).toHaveCount(
    0,
  )

  // Uploaded files are not offered again.
  await page.reload()
  await expect(page.getByText(/^Gerade wartet nichts\./u)).toBeVisible()
})

test('Geteilte Dateien überstehen die Anmeldung und verschwinden beim Abmelden', async ({
  page,
}, testInfo) => {
  const name = `Vor-Anmeldung-${testInfo.project.name}-${testInfo.retry}.pdf`
  await page.goto('/anmelden')
  await workerReady(page)
  await share(page, [{ name, text: pdfText(name) }])

  // Not signed in: the sign-in comes first, then the shared file is back.
  await expect(
    page.getByRole('heading', { name: 'Bei PostFuchs anmelden' }),
  ).toBeVisible()
  await page.getByLabel('Benutzername').fill(testAccounts.startseite)
  await page.getByLabel('Passwort', { exact: true }).fill(testPassword)
  await page.getByRole('button', { name: 'Anmelden' }).click()
  await expect(
    page.getByRole('region', { name: 'Dateien' }).getByRole('listitem'),
  ).toHaveText([`${name} (PDF)`])
  await expect(page).toHaveURL(/\/teilen$/u)

  // Signing out discards it without an upload.
  await signOut(page)
  await signIn(page, testAccounts.startseite)
  await page.goto('/teilen')
  await expect(page.getByText(/^Gerade wartet nichts\./u)).toBeVisible()
})

test('Verwerfen löscht geteilte Dateien, ohne sie hochzuladen', async ({
  page,
}) => {
  await signIn(page, testAccounts.startseite)
  await workerReady(page)
  await share(page, [
    { name: 'Fremd-1.pdf', text: pdfText('fremd-1') },
    { name: 'Fremd-2.pdf', text: pdfText('fremd-2') },
  ])
  await expect(
    page.getByRole('button', { name: '2 PDFs hochladen' }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Verwerfen' }).click()
  await expect(
    page.getByText('Die geteilten Dateien wurden verworfen.'),
  ).toBeVisible()
  await page.reload()
  await expect(page.getByText(/^Gerade wartet nichts\./u)).toBeVisible()
})
