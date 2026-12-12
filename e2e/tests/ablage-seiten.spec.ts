import type { DocumentListItem, DocumentListResponse } from '@postfuchs/shared'
import type { Page } from '@playwright/test'
import { ablageAccounts } from '../seed/ablage.mjs'
import { filingRows, openFilingBasket } from '../support/filing'
import { expect } from '../support/fixtures'
import { testServers } from '../support/servers.mjs'
import { expectNoHorizontalOverflow } from '../support/session'
import { signedInTest } from '../support/signed-in-test'

const { baseURL } = testServers().ablage
const test = signedInTest(
  ablageAccounts,
  'Kein Ablage-Testkonto für diese Ansicht.',
  baseURL,
)

test.use({ baseURL })

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem('postfuchs.ablage.fach', 'alle'),
  )
})

function topPager(page: Page) {
  return page.getByRole('navigation', { name: 'Seiten oben' })
}

test('Blättert zur nächsten und letzten Seite und merkt die Seite beim Neuladen', async ({
  page,
}) => {
  await page.goto('/ablage')
  const top = topPager(page)
  const first = filingRows(page).getByText(
    'Erfundener Massenbrief Nummer 4368',
    { exact: true },
  )
  const second = filingRows(page).getByText(
    'Erfundener Massenbrief Nummer 1368',
    { exact: true },
  )
  await expect(top.getByText('Seite 1 von 100 · 4.998 Briefe')).toBeVisible()
  await expect(filingRows(page)).toHaveCount(50)
  await expect(first).toBeVisible()
  await expect(second).toHaveCount(0)

  const next = top.getByRole('button', { name: 'Weiter' })
  await next.click()
  await expect(page).toHaveURL(/\bseite=2$/u)
  await expect(second).toBeVisible()
  await expect(first).toHaveCount(0)
  await expect(next).toBeFocused()

  const bottom = page.getByRole('navigation', { name: 'Seiten unten' })
  await bottom.getByRole('button', { name: 'Letzte Seite' }).click()
  await expect(top.getByText('Seite 100 von 100 · 4.998 Briefe')).toBeVisible()
  await expect(filingRows(page)).toHaveCount(48)
  await expect(page.getByRole('heading', { name: 'Alle Briefe' })).toBeFocused()
  await page.reload()
  await expect(page).toHaveURL(/\bseite=100$/u)
  await expect(top.getByText('Seite 100 von 100 · 4.998 Briefe')).toBeVisible()
  await expect(filingRows(page)).toHaveCount(48)

  await page.goBack()
  await expect(page).toHaveURL(/\bseite=2$/u)
  await expect(second).toBeVisible()
})

test('Merkt 20 Briefe je Seite auch für eine Adresse ohne Größenangabe', async ({
  page,
}) => {
  await page.goto('/ablage')
  const top = topPager(page)
  const size = top.getByRole('combobox', { name: 'Briefe je Seite' })
  // selectOption does not move the focus; a keyboard user is already there.
  await size.focus()
  await size.selectOption('20')
  await expect(page).toHaveURL(/\bgroesse=20$/u)
  await expect(top.getByText('Seite 1 von 250 · 4.998 Briefe')).toBeVisible()
  await expect(size).toBeFocused()
  await expect(filingRows(page)).toHaveCount(20)

  await page.goto('/ablage')
  await page.reload()
  await expect(page).toHaveURL(/\/ablage\?ordner=alle$/u)
  await expect(top.getByText('Seite 1 von 250 · 4.998 Briefe')).toBeVisible()
  await expect(size).toHaveValue('20')
  await expect(filingRows(page)).toHaveCount(20)
})

test('Eine zu hohe Seitennummer wird durch die letzte Seite ersetzt', async ({
  page,
}) => {
  await page.goto('/ablage?seite=999')
  await expect(page).toHaveURL(/\/ablage\?seite=100&groesse=50$/u)
  await expect(
    topPager(page).getByText('Seite 100 von 100 · 4.998 Briefe'),
  ).toBeVisible()
  await expect(filingRows(page)).toHaveCount(48)
})

test('Beim Blättern und Neuladen bleiben die Briefe im Korb', async ({
  page,
}) => {
  await page.goto('/ablage')
  const first = filingRows(page)
    .filter({
      has: page.getByText('Erfundener Massenbrief Nummer 4368', {
        exact: true,
      }),
    })
    .getByRole('checkbox')
  await first.check()
  await expect(first).toBeChecked()
  await topPager(page).getByRole('button', { name: 'Weiter' }).click()
  await expect(page).toHaveURL(/\bseite=2$/u)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(
    topPager(page).getByText('Seite 2 von 100 · 4.998 Briefe'),
  ).toBeVisible()
  await expect(
    page
      .getByRole('region', { name: 'Briefe' })
      .getByRole('checkbox', { checked: true }),
  ).toHaveCount(0)
  const basket = await openFilingBasket(page)
  await expect(
    basket.getByText('Keiner davon steht auf dieser Seite.'),
  ).toBeVisible()
  await expect(basket.getByRole('link')).toHaveCount(1)
  await expect(
    page.getByRole('button', { name: 'Hinweis schließen' }),
  ).toHaveCount(0)

  await page.reload()
  const reloaded = await openFilingBasket(page)
  await expect(reloaded.getByRole('link')).toHaveCount(1)
  await topPager(page).getByRole('button', { name: 'Zurück' }).click()
  await expect(first).toBeChecked()
})

test.describe('Ablage mit laufender Verarbeitung', () => {
  test.use({ serviceWorkers: 'block' })

  test('Zeigt die fertige Verarbeitung von selbst und behält Haken und Scrollposition', async ({
    page,
  }) => {
    const finished: DocumentListItem = {
      id: 501,
      letterDate: '2026-11-03',
      receivedAt: '2026-11-03 08:00:00',
      summary: null,
      docType: null,
      sender: null,
      originalFileName: 'Hafenpost.pdf',
      source: 'scan',
      legacy: false,
      status: 'fertig',
      qualityWarning: null,
      caseId: null,
      openPaymentId: null,
      openTaskId: null,
      openTaskDocumentId: null,
      letterState: null,
      tags: [],
      folders: [],
    }
    const remaining = [
      { ...finished, id: 502, originalFileName: 'Parkpost.pdf' },
      ...Array.from({ length: 18 }, (_, index) => ({
        ...finished,
        id: 503 + index,
        originalFileName: `Gartenpost-${index + 1}.pdf`,
      })),
    ]
    let release!: () => void
    const ready = new Promise<void>((resolve) => {
      release = resolve
    })
    let firstRequest = true
    await page.route(/\/api\/documents\?/u, async (route) => {
      const processing = firstRequest
      firstRequest = false
      if (!processing) await ready
      await route.fulfill({
        json: {
          items: [
            processing
              ? { ...finished, status: 'in-arbeit' }
              : { ...finished, docType: 'bescheid' },
            ...remaining,
          ],
          total: 20,
          page: 1,
          pageSize: 50,
          pageCount: 1,
          refresh: processing ? 'soon' : null,
        } satisfies DocumentListResponse,
      })
    })
    await page.route(
      /\/api\/documents\/selection\?ids=502$/u,
      async (route) => {
        await route.fulfill({
          json: { items: [{ ...remaining[0]!, analysisRevision: 0 }] },
        })
      },
    )
    try {
      await page.goto('/ablage')
      const archive = page.getByRole('region', { name: 'Briefe' })
      const badge = archive.getByText('Wird verarbeitet', { exact: true })
      await expect(badge).toBeVisible()
      const selected = archive.getByRole('checkbox', {
        name: 'In den Korb: Parkpost.pdf',
      })
      await selected.check()
      // Scrolled into the list: the line about processing and the first
      // letter are above the screen. Both change with the refresh; the
      // letters seen on screen must stay where they are.
      const notice = archive.getByText('Ein Brief wird verarbeitet', {
        exact: false,
      })
      await expect(notice).toHaveCount(1)
      await archive
        .getByRole('listitem')
        .filter({
          has: page.getByRole('checkbox', {
            name: 'In den Korb: Parkpost.pdf',
          }),
        })
        .evaluate((row) => row.scrollIntoView({ block: 'start' }))
      await expect(notice).not.toBeInViewport()
      await expect(badge).not.toBeInViewport()
      const scrolled = await page.evaluate(() => window.scrollY)
      expect(scrolled).toBeGreaterThan(0)
      const before = (await selected.boundingBox())!.y
      release()

      await expect(badge).toHaveCount(0, { timeout: 10_000 })
      await expect(archive.getByText('Bescheid', { exact: true })).toBeVisible()
      await expect(
        archive.getByRole('link', { name: 'Hafenpost.pdf' }),
      ).toBeVisible()
      await expect(selected).toBeChecked()
      await expect(notice).toHaveCount(0)
      expect(Math.abs((await selected.boundingBox())!.y - before)).toBeLessThan(
        2,
      )
      expect(await page.evaluate(() => window.scrollY)).not.toBe(scrolled)
    } finally {
      release()
    }
  })
})

test('Die Seitenleisten scrollen am Handy mit und passen auf den Bildschirm', async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, 'Prüft die schmale Handy-Ansicht.')
  await page.goto('/ablage')
  const top = topPager(page)
  const bottom = page.getByRole('navigation', { name: 'Seiten unten' })
  for (const pager of [top, bottom]) {
    await expect(pager).toBeVisible()
    expect(
      await pager.evaluate((element) => getComputedStyle(element).position),
    ).toBe('static')
    await expect(pager.getByText('«', { exact: true })).toBeVisible()
    await expect(pager.getByText('»', { exact: true })).toBeVisible()
  }
  await bottom.scrollIntoViewIfNeeded()
  await expect(top).not.toBeInViewport()
  await expect(bottom).toBeInViewport()
  await expectNoHorizontalOverflow(page)
})
