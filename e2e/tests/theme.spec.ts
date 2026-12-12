import { testAccounts } from '../seed/konten.mjs'
import { expect, test } from '../support/fixtures'
import { expectNoHorizontalOverflow, signIn } from '../support/session'

test.beforeEach(async ({ page }) => {
  await signIn(page, testAccounts.startseite)
  await page.goto('/einstellungen')
  await expect(page.getByRole('heading', { name: 'Darstellung' })).toBeVisible()
})

test.describe('Gerät mit heller Darstellung', () => {
  test.use({ colorScheme: 'light' })

  test('Folgt ohne eigene Wahl der hellen Geräteeinstellung', async ({
    page,
  }) => {
    await expect(
      page.getByRole('radio', { name: 'Wie das Gerät' }),
    ).toBeChecked()
    await expect(page.locator('body')).toHaveCSS(
      'background-color',
      'rgb(243, 238, 230)',
    )
    await expectNoHorizontalOverflow(page)
  })

  test('Schaltet sofort auf Dunkel und merkt die Wahl beim Neuladen', async ({
    page,
  }) => {
    const dark = page.getByRole('radio', { name: 'Dunkel' })
    await dark.check()

    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(page.locator('body')).toHaveCSS(
      'background-color',
      'rgb(40, 42, 54)',
    )
    for (const scheme of ['light', 'dark']) {
      await expect(
        page.locator(
          `meta[name="theme-color"][media="(prefers-color-scheme: ${scheme})"]`,
        ),
      ).toHaveAttribute('content', '#282a36')
    }

    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(page.locator('body')).toHaveCSS(
      'background-color',
      'rgb(40, 42, 54)',
    )
    await expect(dark).toBeChecked()
  })
})

test.describe('Gerät mit dunkler Darstellung', () => {
  test.use({ colorScheme: 'dark' })

  test('Folgt der dunklen Geräteeinstellung und erlaubt die Wahl Hell', async ({
    page,
  }) => {
    await expect(
      page.getByRole('radio', { name: 'Wie das Gerät' }),
    ).toBeChecked()
    await expect(page.locator('html')).not.toHaveAttribute('data-theme')
    await expect(page.locator('body')).toHaveCSS(
      'background-color',
      'rgb(40, 42, 54)',
    )

    await page.getByRole('radio', { name: 'Hell' }).check()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await expect(page.locator('body')).toHaveCSS(
      'background-color',
      'rgb(243, 238, 230)',
    )
  })
})
