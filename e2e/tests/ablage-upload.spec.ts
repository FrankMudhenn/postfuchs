import type { Page } from '@playwright/test'
import { ablageAccounts } from '../seed/ablage.mjs'
import { expect, test } from '../support/fixtures'
import { signIn } from '../support/session'

function letters(page: Page) {
  return page.getByRole('region', { name: 'Briefe' }).getByRole('listitem')
}

// On the main test server, so the letter it adds does not change the count of
// all letters in ablage.spec.ts (#74).
test('Ein hochgeladenes PDF erscheint in der Ablage', async ({
  page,
}, testInfo) => {
  // The scanner waits until a file has stayed unchanged for ten seconds.
  test.setTimeout(90_000)
  const account = ablageAccounts[testInfo.project.name]
  if (!account) throw new Error('Kein Ablage-Testkonto für diese Ansicht.')
  await signIn(page, account)
  const name = `Upload-Test-${testInfo.project.name}-${testInfo.retry}`
  await page.goto('/ablage')
  await page.getByLabel('PDF-Datei auswählen').setInputFiles({
    name: `${name}.pdf`,
    mimeType: 'application/pdf',
    // Different content per view, so the archive does not treat them as duplicates.
    buffer: Buffer.from(
      `%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n% ${name}\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n`,
    ),
  })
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

  await page.getByLabel('Suche im Brieftext').fill(name)
  await expect.poll(() => new URL(page.url()).searchParams.get('q')).toBe(name)
  await expect(async () => {
    await page.reload()
    await expect(
      letters(page).getByRole('link', {
        name: new RegExp(`^${name}-[0-9a-f]{8}\\.pdf$`, 'u'),
      }),
    ).toBeVisible({ timeout: 2000 })
  }).toPass({ timeout: 60_000, intervals: [2000] })
})
