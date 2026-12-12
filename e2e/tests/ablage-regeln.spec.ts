import { filingRuleNames } from '../seed/ablage-regeln.mjs'
import { ablageAccounts } from '../seed/ablage.mjs'
import { expect, test } from '../support/fixtures'
import { expectNoHorizontalOverflow, signIn } from '../support/session'

test('Ablage-Regeln ansehen, anlegen, abschalten und löschen', async ({
  page,
}, testInfo) => {
  const account = ablageAccounts[testInfo.project.name]
  if (!account) throw new Error('Kein Ablage-Testkonto für diese Ansicht.')
  const { sender, folder } = filingRuleNames(
    testInfo.project.name,
    testInfo.retry,
  )
  const title = `Absender: ${sender} → ${folder}`

  await signIn(page, account)
  await page
    .getByRole('banner')
    .getByRole('link', { name: /^Einstellungen(?:,|$)/u })
    .click()
  await expect(page).toHaveURL('/einstellungen')
  await page
    .getByRole('main')
    .getByRole('link', { name: /^Ablage-Regeln/u })
    .click()
  await expect(page).toHaveURL(/\/einstellungen\/ablage-regeln$/u)
  await expect(
    page.getByRole('heading', { name: 'Ablage-Regeln' }),
  ).toBeVisible()

  const rule = page.getByRole('switch', { name: `Regel „${title}“ an` })
  await expect(rule).toHaveCount(0)
  await page.getByRole('button', { name: 'Neue Regel' }).click()
  const create = page.getByRole('dialog', { name: 'Neue Regel' })
  await create.getByRole('searchbox', { name: 'Absender suchen' }).fill(sender)
  await create
    .getByRole('combobox', { name: 'Absender' })
    .selectOption({ label: sender })
  await create
    .getByRole('combobox', { name: 'Ordner' })
    .selectOption({ label: folder })
  await create.getByRole('button', { name: 'Vorschau ansehen' }).click()
  await expect(
    create.getByText(`Dadurch kommen 2 Briefe in „${folder}“.`),
  ).toBeVisible()
  await create.getByRole('button', { name: 'Speichern' }).click()
  const group = page.getByRole('region', { name: folder, exact: true })
  await expect(
    group.getByRole('heading', { name: folder, exact: true }),
  ).toBeVisible()
  await expect(
    group.getByText(/^hat 2 Briefe abgelegt, zuletzt am /u),
  ).toBeVisible()
  await expect(rule).toBeChecked()
  await expectNoHorizontalOverflow(page)

  await rule.press('Space')
  const disable = page.getByRole('dialog', { name: 'Regel abschalten?' })
  await expect(
    disable.getByText('2 Briefe liegen danach in keinem Ordner mehr.'),
  ).toBeVisible()
  await disable.getByRole('button', { name: 'Abschalten' }).click()
  await expect(page.getByText('Regel abgeschaltet.')).toBeVisible()
  await expect(rule).not.toBeChecked()
  await expect(group.getByText('Abgeschaltet', { exact: true })).toBeVisible()

  const undo = page.getByRole('button', { name: 'Rückgängig' })
  await expect(undo).toBeFocused()
  await undo.press('Enter')
  await expect(
    page.getByText('Änderung rückgängig gemacht.', { exact: true }),
  ).toBeVisible()
  await expect(rule).toBeChecked()
  await page.reload()
  await expect(rule).toBeChecked()

  await group.getByRole('button', { name: `Regel „${title}“ löschen` }).click()
  const remove = page.getByRole('dialog', { name: 'Regel löschen?' })
  await expect(
    remove.getByText('2 Briefe liegen danach in keinem Ordner mehr.'),
  ).toBeVisible()
  await remove.getByRole('button', { name: 'Löschen' }).click()
  await expect(page.getByText('Regel gelöscht.')).toBeVisible()
  await expect(rule).toHaveCount(0)
  await expect(undo).toBeFocused()
  await undo.click()
  await expect(rule).toBeChecked()
  await expect(
    group.getByText(/^hat 2 Briefe abgelegt, zuletzt am /u),
  ).toBeVisible()

  await page.getByRole('link', { name: 'Zurück zu Einstellungen' }).click()
  await expect(page).toHaveURL('/einstellungen')
})
