import { chmod, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { testAccounts } from '../seed/konten.mjs'
import { expect, test } from '../support/fixtures'
import { scanFolder } from '../support/scan-folder'
import { expectNoHorizontalOverflow, signIn } from '../support/session'

// A scan becomes stable after ten seconds, the scan folder is read every two
// and the page asks every ten: the notice needs up to about half a minute.
test.setTimeout(90_000)

test('Eine unlesbare Datei im Scan-Ordner erscheint als Hinweis und verschwindet, sobald sie entfernt ist', async ({
  page,
}, testInfo) => {
  // Taking rights away does not stop root.
  test.skip(process.getuid?.() === 0, 'Braucht ein Konto ohne Root-Rechte.')
  // Each view has its own file; all views share one test server.
  const name = `Unlesbarer Brief ${testInfo.project.name}.pdf`
  const path = join(scanFolder(), name)
  await writeFile(path, '%PDF-1.4\n% Erfundener Brief\n%%EOF\n')
  await chmod(path, 0o000)
  try {
    await signIn(page, testAccounts.eingang)
    const banner = page.getByRole('region', { name: 'Probleme im Eingang' })
    const entry = banner
      .getByRole('listitem')
      .filter({ hasText: `„${name}“ im Scan-Ordner` })
    await expect(entry).toBeVisible({ timeout: 45_000 })
    await expect(entry).toContainText('Datei nicht lesbar')
    await expect(entry).toContainText(
      'PostFuchs darf diese Datei nicht lesen, zum Beispiel weil der Scanner sie mit falschen Rechten abgelegt hat.',
    )
    await expect(entry).toContainText(
      'Gib dem Benutzerkonto von PostFuchs Leserechte für die Datei und für den Ordner auch das Recht, ihn zu öffnen (Ausführen-Recht).',
    )
    await expect(entry).toContainText(/Seit \d{2}\.\d{2}\.\d{4}, \d{2}:\d{2}/u)
    await expectNoHorizontalOverflow(page)

    await rm(path)
    await expect(entry).toHaveCount(0, { timeout: 30_000 })
  } finally {
    await rm(path, { force: true })
  }
})

test('Ein Brief, dessen Texterkennung wiederholt wird, erscheint als „wird erneut versucht“ und nicht als Fehler', async ({
  page,
}) => {
  // The server is stood in for at this one route: a helper failing for a
  // passing reason cannot be provoked in the test server (#42). Checked is
  // how the page shows that state.
  await page.route('**/api/ingestion', (route) =>
    route.fulfill({
      json: {
        working: true,
        lastIngestedAt: '2026-11-22T08:15:00Z',
        problems: [
          {
            kind: 'ocr-retrying',
            folder: null,
            fileName: null,
            since: null,
            count: 2,
          },
        ],
        moreProblems: 0,
        rescannedInTrash: 0,
        legacyFolder: true,
      },
    }),
  )
  await signIn(page, testAccounts.eingang)
  const banner = page.getByRole('region', { name: 'Probleme im Eingang' })
  const entry = banner.getByRole('listitem')
  await expect(entry).toHaveCount(1)
  await expect(entry).toContainText('Texterkennung wird erneut versucht')
  await expect(entry).toContainText(
    'Bei 2 Briefen ist die Texterkennung an einem vorübergehenden Problem gescheitert',
  )
  await expect(entry).toContainText(
    'PostFuchs versucht es nach einer Minute von selbst erneut, höchstens drei Versuche insgesamt.',
  )
  await expect(banner).not.toContainText('endgültig fehlgeschlagen')
  await expect(
    banner.getByRole('link', { name: 'Briefe mit Fehler zeigen' }),
  ).toHaveCount(0)
  await expectNoHorizontalOverflow(page)
})
