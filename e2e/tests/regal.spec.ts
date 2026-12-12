import { ablageAccounts } from '../seed/ablage.mjs'
import { resetShelfStart, shelfStartAccount } from '../seed/regal-start.mjs'
import { shelfFolderName, shelfTagName } from '../seed/regal.mjs'
import { openShelf } from '../support/filing'
import { expect, test } from '../support/fixtures'
import { testServers } from '../support/servers.mjs'
import { expectNoHorizontalOverflow, signIn } from '../support/session'

test.describe('Ablage mit eingerichteten Ordnern', () => {
  test.beforeEach(async ({ page }, { project }) => {
    const account = ablageAccounts[project.name]
    if (!account) throw new Error('Kein Ablage-Testkonto für diese Ansicht.')
    await signIn(page, account)
  })

  test('Das Regal zeigt Fächer, Ordner und die Briefzahlen zum gewählten Jahr', async ({
    page,
  }, { project }) => {
    const view = project.name
    const folder = shelfFolderName(view)
    const letters = page.getByRole('region', { name: 'Briefe', exact: true })
    await page.goto('/ablage?ordner=alle&jahr=2012')
    const shelf = await openShelf(page)
    const years = shelf.getByRole('group', { name: 'Briefjahr' })
    const getSpine = (name: string) =>
      shelf.getByRole('link', { name, exact: true })
    const spine2012 = getSpine(`${folder}, 1 Brief in 2012`)
    await expect(spine2012.getByText('2012', { exact: true })).toBeVisible()
    await expect(spine2012.getByText('1', { exact: true })).toBeVisible()
    await expect(getSpine(`Jahresmappe ${view}, 1 Brief in 2012`)).toBeVisible()
    await expect(getSpine('Alle Briefe, 12 Briefe in 2012')).toHaveAttribute(
      'aria-current',
      'page',
    )
    await expect(
      shelf.getByRole('link', { name: /^Lose Blätter, .* in 2012$/u }),
    ).toBeVisible()
    await expectNoHorizontalOverflow(page)

    await spine2012.press('Enter')
    await expect(
      letters.getByRole('heading', { name: folder, exact: true }),
    ).toBeVisible()
    await expect(letters.getByText(`Neuer Faltplan ${view}`)).toBeVisible()
    await expect(letters.getByText(`Alter Faltplan ${view}`)).toHaveCount(0)

    await openShelf(page)
    await expect(spine2012).toHaveAttribute('aria-current', 'page')
    await years.getByRole('button', { name: 'Vorheriges Jahr' }).click()
    await expect(page).toHaveURL(/\/ablage\?ordner=\d+&jahr=2011$/u)
    await expect(years.getByText('2011', { exact: true })).toBeVisible()
    const spine2011 = getSpine(`${folder}, 1 Brief in 2011`)
    await expect(spine2011.getByText('2011', { exact: true })).toBeVisible()
    await expect(spine2011).toHaveAttribute('aria-current', 'page')
    const empty = getSpine(`Jahresmappe ${view}, 0 Briefe in 2011`)
    await expect(empty.getByText('0', { exact: true })).toBeVisible()
    await expect(getSpine('Lose Blätter, 0 Briefe in 2011')).toBeVisible()
    await expect(getSpine('Alle Briefe, 3 Briefe in 2011')).toBeVisible()
    await expect(letters.getByText(`Alter Faltplan ${view}`)).toBeVisible()
    await expect(letters.getByText(`Neuer Faltplan ${view}`)).toHaveCount(0)
    await years.getByRole('button', { name: 'Nächstes Jahr' }).click()
    await expect(spine2012).toHaveAttribute('aria-current', 'page')
    await years.getByRole('button', { name: 'Alle Jahre', exact: true }).click()
    const spine = getSpine(`${folder}, 2 Briefe`)
    await expect(spine).toHaveAttribute('aria-current', 'page')
    await expect(spine.getByText('2', { exact: true })).toBeVisible()
    await expect(spine.getByText('2012', { exact: true })).toHaveCount(0)
    await expect(letters.getByText(`Neuer Faltplan ${view}`)).toBeVisible()
    await expect(letters.getByText(`Alter Faltplan ${view}`)).toBeVisible()
  })

  test('Die frühere Regaladresse öffnet die Ablage und das zuletzt gewählte Fach bleibt gespeichert', async ({
    page,
  }) => {
    await page.goto('/ablage/regal')
    await expect(page).toHaveURL('/ablage?ordner=ohne')
    const shelf = await openShelf(page)
    await expect(
      shelf.getByRole('link', { name: /^Lose Blätter,/u }),
    ).toHaveAttribute('aria-current', 'page')
    await shelf.getByRole('link', { name: /^Alle Briefe,/u }).click()
    await expect(page).toHaveURL('/ablage?ordner=alle')
    await page.goto('/ablage')
    await expect(page).toHaveURL('/ablage?ordner=alle')
    await expect(
      page.getByRole('heading', { name: 'Alle Briefe', exact: true }),
    ).toBeVisible()
    await openShelf(page)
    await shelf.getByRole('link', { name: /^Lose Blätter,/u }).click()
    await expect(page).toHaveURL('/ablage?ordner=ohne')
  })

  test('Lose Blätter ist das Startfach, ein abgelegter Brief verschwindet dort und das Auflösen lässt sich rückgängig machen', async ({
    page,
  }, { project, retry }) => {
    const view = project.name
    await page.goto('/ablage')
    await expect(page).toHaveURL('/ablage?ordner=ohne')
    const letters = page.getByRole('region', { name: 'Briefe', exact: true })
    await expect(
      letters.getByRole('heading', { name: 'Lose Blätter', exact: true }),
    ).toBeVisible()
    await page.goto('/ablage?ordner=ohne&jahr=2012')
    const manual = letters.getByText(`Bauanleitung ${view} ${retry + 1}`)
    await expect(manual).toBeVisible()
    await expect(
      letters.getByText(`Notiz zum Faltpapier ${view}`),
    ).toBeVisible()
    await expect(letters.getByText(`Neuer Faltplan ${view}`)).toHaveCount(0)
    const shelf = await openShelf(page)
    await page.getByRole('button', { name: 'Neuer Ordner' }).click()
    const newFolder = page.getByRole('dialog', { name: 'Neuer Ordner' })
    const name = shelfTagName(view, retry)
    await newFolder.getByRole('textbox', { name: 'Name' }).fill(name)
    await newFolder.getByRole('radio', { name: 'Orange' }).check()
    await expect(
      newFolder.getByRole('radio', { name: 'Ja', exact: true }),
    ).not.toBeChecked()
    await expect(
      newFolder.getByRole('radio', { name: 'Nein', exact: true }),
    ).not.toBeChecked()
    await expect(
      newFolder.getByRole('button', { name: 'Weiter' }),
    ).toBeDisabled()
    await newFolder.getByRole('radio', { name: 'Nein', exact: true }).check()
    await newFolder.getByRole('button', { name: 'Weiter' }).click()
    await expect(newFolder.getByText(/Ablage für 1 Brief/u)).toBeVisible()
    await newFolder.getByRole('button', { name: 'Ordner anlegen' }).click()

    await expect(manual).toHaveCount(0)
    const created = shelf.getByRole('link', {
      name: `${name}, 1 Brief in 2012`,
      exact: true,
    })
    await created.click()
    await expect(
      letters.getByRole('heading', { name, exact: true }),
    ).toBeVisible()
    await expect(manual).toBeVisible()
    await page.getByRole('button', { name: 'Ordner bearbeiten' }).click()
    await page
      .getByRole('dialog', { name: 'Ordner bearbeiten' })
      .getByRole('button', { name: 'Ordner auflösen' })
      .click()
    const confirmation = page.getByRole('dialog', { name: 'Ordner auflösen?' })
    await expect(
      confirmation.getByText('1 Brief liegt danach in keinem Ordner mehr.'),
    ).toBeVisible()
    await confirmation.getByRole('button', { name: 'Ordner auflösen' }).click()
    await expect(page.getByText(`Ordner „${name}“ aufgelöst.`)).toBeVisible()
    await expect(manual).toBeVisible()
    await openShelf(page)
    await expect(created).toHaveCount(0)
    await page.getByRole('button', { name: 'Rückgängig' }).click()
    await expect(
      page.getByText(`„${name}“ steht wieder im Regal.`),
    ).toBeVisible()
    await expect(created).toBeVisible()
    await expect(manual).toHaveCount(0)
  })

  test('Am Handy klappt das Regal bei der Wahl eines Rückens zu', async ({
    page,
    isMobile,
  }, { project }) => {
    test.skip(!isMobile, 'Prüft das einklappbare Regal der Handy-Ansicht.')
    await page.goto('/ablage')
    const shelf = page.getByRole('complementary', {
      name: 'Regal',
      exact: true,
    })
    const toggle = shelf.getByRole('button', {
      name: 'Regal: Lose Blätter · alle Jahre',
    })
    const folder = shelfFolderName(project.name)
    const spine = shelf.getByRole('link', {
      name: `${folder}, 2 Briefe`,
      exact: true,
    })
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(spine).toBeHidden()

    await openShelf(page)
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await spine.click()
    await expect(
      page.getByRole('heading', { name: folder, exact: true }),
    ).toBeVisible()
    const selected = shelf.getByRole('button', {
      name: `Regal: ${folder} · alle Jahre`,
    })
    await expect(selected).toHaveAttribute('aria-expanded', 'false')
    await expect(selected).toBeFocused()
    await expect(spine).toBeHidden()
  })
})

test.describe('Das Regal zum ersten Mal öffnen', () => {
  test.use({ baseURL: testServers().regalStart.baseURL })

  test('legt ausgewählte Grundordner und ein vorhandenes Schlagwort an', async ({
    page,
  }, testInfo) => {
    test.skip(
      testInfo.project.name !== 'chromium',
      'Die Einrichtung gilt für die ganze Ablage.',
    )
    if (testInfo.retry > 0) resetShelfStart()
    await signIn(page, shelfStartAccount)
    await page.goto('/ablage')

    const setup = page.getByRole('region', {
      name: 'Mit welchen Ordnern möchtest du anfangen?',
    })
    const starter = setup.getByRole('group', { name: 'Grundausstattung' })
    await expect(starter.getByRole('checkbox')).toHaveCount(10)
    await expect(
      starter.getByRole('checkbox', { name: 'Haus und Wohnen' }),
    ).toHaveCount(0)
    await expect(
      starter.getByRole('checkbox', { name: 'Auto und Verkehr' }),
    ).toBeChecked()
    const health = starter.getByRole('checkbox', { name: 'Gesundheit' })
    await expect(health).toBeChecked()
    await health.press('Space')
    await expect(health).not.toBeChecked()

    const electricity = setup
      .getByRole('group', { name: 'Aus deinen Schlagworten' })
      .getByRole('checkbox', { name: 'Faltstrom · 2 Briefe' })
    await expect(electricity).not.toBeChecked()
    await electricity.check()
    await expectNoHorizontalOverflow(page)
    await setup.getByRole('button', { name: 'Ordner anlegen' }).click()

    const shelf = page.getByRole('group', { name: 'Ordner im Regal' })
    const adopted = shelf.getByRole('link', { name: 'Faltstrom, 2 Briefe' })
    await expect(adopted).toBeVisible()
    await expect(setup).toHaveCount(0)
    await page.reload()

    await expect(adopted).toBeVisible()
    await expect(setup).toHaveCount(0)
    await expect(shelf.getByRole('link')).toHaveCount(11)
    await expect(
      shelf.getByRole('link', { name: 'Haus und Wohnen, 0 Briefe' }),
    ).toBeVisible()
    await expect(
      shelf.getByRole('link', { name: 'Auto und Verkehr, 0 Briefe' }),
    ).toBeVisible()
    await expect(
      shelf.getByRole('link', { name: 'Gesundheit, 0 Briefe' }),
    ).toHaveCount(0)
    await adopted.click()
    const letters = page.getByRole('region', { name: 'Briefe' })
    await expect(letters.getByText('Ablesung am Faltstromzähler')).toBeVisible()
    await expect(
      letters.getByText('Mitteilung zum Faltstromtarif'),
    ).toBeVisible()
  })
})
