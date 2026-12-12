import { testAccounts } from '../seed/konten.mjs'
import { heldLetterName } from '../seed/seitengrenze.mjs'
import { expect, test } from '../support/fixtures'
import { signIn } from '../support/session'

test('Ein angehaltener Brief lässt sich freigeben und zeigt die Freigabe im Verlauf', async ({
  page,
}, testInfo) => {
  await signIn(page, testAccounts.einstellungen)
  const fileName = heldLetterName(testInfo.project.name, testInfo.retry)
  const response = await page.request.get('/api/documents', {
    params: { q: fileName, status: 'zu-viele-seiten' },
  })
  expect(response.ok()).toBe(true)
  const { items } = (await response.json()) as {
    items: { id: number; originalFileName: string }[]
  }
  const letter = items.find(
    ({ originalFileName }) => originalFileName === fileName,
  )
  if (!letter) throw new Error('Der erfundene angehaltene Brief fehlt.')

  await page.goto(`/ablage/${letter.id}`)
  const status = page.getByRole('region', { name: 'Status' })
  const notice = status.getByText(
    'Angehalten: Dieser Brief hat 312 Seiten. PostFuchs verarbeitet Briefe mit mehr als 50 Seiten erst auf deinen Wunsch. So bleibt Platz für andere Briefe.',
  )
  await expect(notice).toBeVisible()
  await expect(status.getByText('Angehalten: viele Seiten')).toBeVisible()
  const preview = page.getByRole('region', { name: 'Dokument' })
  const heldPreview = preview
    .getByText(
      'Dieser Brief ist wegen seiner vielen Seiten angehalten. Text und Seitenbilder gibt es erst nach „Trotzdem verarbeiten“.',
    )
    .filter({ visible: true })
  if (testInfo.project.name === 'mobile')
    await expect(heldPreview).toBeVisible()
  await preview.getByRole('button', { name: 'Text' }).click()
  await expect(heldPreview).toBeVisible()
  const button = status.getByRole('button', { name: 'Trotzdem verarbeiten' })
  await button.click()

  await expect(notice).toBeHidden()
  await expect(button).toBeHidden()
  await expect(heldPreview).toBeHidden()
  const history = page.getByRole('region', { name: 'Verlauf' })
  await expect(
    history.getByText('Trotz 312 Seiten zur Verarbeitung freigegeben.'),
  ).toBeVisible()
  await expect(history.getByText('Verarbeitung', { exact: true })).toBeVisible()
})
