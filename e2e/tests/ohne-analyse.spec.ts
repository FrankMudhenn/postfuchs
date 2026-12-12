import { testAccounts } from '../seed/konten.mjs'
import { protectedLetterName } from '../seed/ohne-analyse.mjs'
import { expect, test } from '../support/fixtures'
import { signIn } from '../support/session'

test('Ein Brief mit geschütztem PDF lässt sich ohne Analyse ablegen und zurückholen', async ({
  page,
}, testInfo) => {
  await signIn(page, testAccounts.einstellungen)
  const fileName = protectedLetterName(testInfo.project.name, testInfo.retry)
  const response = await page.request.get('/api/documents', {
    params: { q: fileName, status: 'fehler' },
  })
  expect(response.ok()).toBe(true)
  const { items } = (await response.json()) as {
    items: { id: number; originalFileName: string }[]
  }
  const letter = items.find((item) => item.originalFileName === fileName)
  if (!letter) throw new Error('Der erfundene Brief mit geschütztem PDF fehlt.')

  await page.goto(`/ablage/${letter.id}`)
  const status = page.getByRole('region', { name: 'Status' })
  const failure = status.getByRole('alert').filter({
    hasText:
      'Dieses PDF ist digital unterschrieben oder gegen Änderungen geschützt. PostFuchs schickt es deshalb nicht an die KI. Text und Seiten kannst du trotzdem ansehen und durchsuchen. Trag die Angaben von Hand ein und leg den Brief mit „Ohne Analyse ablegen“ ab.',
  })
  const failedBadge = status.getByText('Fehlgeschlagen', { exact: true })
  const file = status.getByRole('button', { name: 'Ohne Analyse ablegen' })
  await expect(failure).toBeVisible()
  await expect(failedBadge).toBeVisible()
  await file.click()

  const notice = status.getByRole('alert').filter({
    hasText: 'Ohne Analyse abgelegt. Dieser Brief geht nicht an die KI.',
  })
  await expect(notice).toBeVisible()
  await expect(status.getByText('Fertig', { exact: true })).toBeVisible()
  await expect(failedBadge).toBeHidden()
  await notice.getByRole('button', { name: 'Rückgängig' }).click()

  await expect(failure).toBeVisible()
  await expect(failedBadge).toBeVisible()
  await expect(notice).toBeHidden()
  await expect(file).toBeVisible()
})
