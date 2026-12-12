import { ablageAccounts } from '../seed/ablage.mjs'
import { expect } from '../support/fixtures'
import { signedInTest } from '../support/signed-in-test'

const test = signedInTest(
  ablageAccounts,
  'Kein Ablage-Testkonto für diese Ansicht.',
)

test('Einen Vorgang auf der Zahlungsseite zuordnen und anlegen und die Zuordnung am Brief lösen', async ({
  page,
}, { project, retry }) => {
  const suffix = `${project.name} ${retry + 1}`
  const sender = `Kieselotter-Paddelpost ${suffix}`
  const existingTitle = `Faltkajakfest Uferzelt ${suffix}`
  const newTitle = `Faltkajakfest Schwimmwesten ${suffix}`
  await page.goto('/zu-erledigen')
  await page
    .getByLabel('Absender', { exact: true })
    .selectOption({ label: sender })
  await page
    .getByRole('region', { name: 'Zahlungen' })
    .getByRole('link', { name: sender, exact: true })
    .click()

  const card = page.getByRole('region', { name: 'Vorgang', exact: true })
  await expect(card).toContainText('Der Brief ist keinem Vorgang zugeordnet.')
  await card
    .getByRole('button', { name: 'Vorgang zuordnen', exact: true })
    .click()
  const dialog = page.getByRole('dialog', { name: 'Vorgang zuordnen' })
  const search = dialog.getByRole('searchbox', { name: 'Vorgang suchen' })
  await expect(search).toBeFocused()
  await search.fill(existingTitle)
  await dialog
    .getByRole('region', { name: 'Andere Absender' })
    .getByRole('radio', {
      name: `${existingTitle} Faltkajak-Kontor ${suffix}`,
      exact: true,
    })
    .check()
  await dialog.getByRole('button', { name: 'Zuordnen', exact: true }).click()
  await expect(card.getByRole('status')).toHaveText(
    `Vorgang „Faltkajakfest Uferzelt ${suffix}“ zugeordnet.`,
  )
  await expect(
    card.getByRole('link', { name: existingTitle, exact: true }),
  ).toBeVisible()
  await expect(
    card.getByRole('button', { name: 'Vorgang ändern' }),
  ).toBeVisible()
  await page.reload()
  await expect(
    card.getByRole('link', { name: existingTitle, exact: true }),
  ).toBeVisible()

  await card.getByRole('button', { name: 'Vorgang ändern' }).click()
  await dialog.getByRole('radio', { name: 'Neuen Vorgang anlegen' }).check()
  const name = dialog.getByRole('textbox', { name: 'Name des neuen Vorgangs' })
  await expect(name).toBeFocused()
  await name.fill(newTitle)
  await dialog.getByRole('button', { name: 'Zuordnen', exact: true }).click()
  await expect(card.getByRole('status')).toHaveText(
    `Neuer Vorgang „Faltkajakfest Schwimmwesten ${suffix}“ angelegt und zugeordnet.`,
  )
  await expect(
    card.getByRole('link', { name: newTitle, exact: true }),
  ).toBeVisible()

  await page
    .getByRole('region', { name: 'Brief', exact: true })
    .getByRole('link', { name: 'Brief öffnen', exact: true })
    .click()
  // Wide screens show whether the letter is paid in the head; on a phone
  // the payments card follows right below it.
  const headPayments = page.getByRole('list', {
    name: 'Zahlungen zu Brief und Vorgang',
  })
  if (project.name === 'mobile') {
    await expect(page.getByRole('region', { name: 'Zahlungen' })).toBeVisible()
    await expect(headPayments).toBeHidden()
  } else {
    await expect(headPayments.getByRole('link')).toHaveText([
      /^8,30\s€\s*an Kieselotter-Paddelpost .+\s*Offen$/u,
    ])
    await expect(headPayments.getByRole('link')).toHaveAttribute(
      'href',
      /^\/zu-erledigen\/\d+$/u,
    )
  }
  await card.getByRole('button', { name: 'Vorgang zuordnen …' }).click()
  await dialog.getByRole('radio', { name: 'Keinem Vorgang zuordnen' }).check()
  await dialog.getByRole('button', { name: 'Zuordnen', exact: true }).click()
  await expect(
    page
      .locator('[aria-live="polite"]')
      .getByText('Zuordnung zum Vorgang entfernt.', { exact: true }),
  ).toBeVisible()
  await expect(card).toContainText('Keinem Vorgang zugeordnet.')
})
