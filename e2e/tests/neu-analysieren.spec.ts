import type { AiSettings } from '@postfuchs/shared'
import type { Page } from '@playwright/test'
import { ablageAccounts } from '../seed/ablage.mjs'
import { expect, test } from '../support/fixtures'
import { expectNoHorizontalOverflow, signIn } from '../support/session'

// "Neu analysieren" (#31). The test server has no key and never reaches a
// provider, and other views share it; so only the read-only checks use the
// real settings, and the confirmation runs against a stand-in for the
// settings and the reanalysis route.

const withKey: AiSettings = {
  revision: 1,
  served: { boot: 'b1', seq: 1 },
  activeProvider: 'anthropic',
  analysis: { automatic: true, delayMinutes: 0 },
  analysisReady: true,
  waitingDocuments: 0,
  keyProblem: null,
  analysisHold: null,
  changed: null,
  providers: {
    anthropic: {
      model: 'claude-opus-5-5',
      defaultModel: 'claude-opus-5-5',
      keySource: 'settings',
      environmentFallback: false,
      keyHint: 'K9L8',
      keyRevision: 1,
      keyChanged: null,
    },
    openai: {
      model: 'gpt-6.2-astra',
      defaultModel: 'gpt-6.2-astra',
      keySource: null,
      environmentFallback: false,
      keyHint: null,
      keyRevision: 0,
      keyChanged: null,
    },
  },
}

/** The id of a seeded letter (e2e/seed/ablage.mjs), found by its summary. */
async function letterId(page: Page, summary: string) {
  const response = await page.request.get(
    `/api/documents?q=${encodeURIComponent(summary)}`,
  )
  expect(response.status()).toBe(200)
  const { items } = (await response.json()) as {
    items: { id: number; summary: string | null }[]
  }
  const letter = items.find((item) => item.summary === summary)
  if (!letter) throw new Error(`Testbrief „${summary}“ fehlt.`)
  return letter.id
}

async function signInForView(page: Page, view: string) {
  const account = ablageAccounts[view]
  if (!account) throw new Error('Kein Ablage-Testkonto für diese Ansicht.')
  await signIn(page, account)
}

test('Ohne Schlüssel ist der Knopf gesperrt, Briefe aus „privat“ haben keinen', async ({
  page,
}, testInfo) => {
  await signInForView(page, testInfo.project.name)
  const scanned = await letterId(page, 'Einkommensteuerbescheid 2023')
  const privat = await letterId(page, 'Privatrechnung Untersuchung')

  await page.goto(`/ablage/${scanned}`)
  const status = page.getByRole('region', { name: 'Status' })
  await expect(
    status.getByText(
      'Um den Brief neu zu analysieren, braucht PostFuchs einen KI-Schlüssel.',
    ),
  ).toBeVisible()
  await expect(
    status.getByRole('button', { name: 'Neu analysieren' }),
  ).toBeDisabled()
  await expect(
    status.getByRole('link', { name: 'Zu den Einstellungen' }),
  ).toHaveAttribute('href', '/einstellungen/ki')

  await page.goto(`/ablage/${privat}`)
  await expect(status.getByText('Privat', { exact: true })).toBeVisible()
  await expect(status.getByText('Fertig')).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Neu analysieren' }),
  ).toHaveCount(0)
})

test('Mit Schlüssel fragt PostFuchs nach und schickt den Brief nur einmal', async ({
  page,
}, testInfo) => {
  await signInForView(page, testInfo.project.name)
  const id = await letterId(page, 'Einkommensteuerbescheid 2023')
  const detail = (await (
    await page.request.get(`/api/documents/${id}`)
  ).json()) as Record<string, unknown>

  await page.route('**/api/settings/ai', (route) =>
    route.fulfill({ json: withKey }),
  )
  const queued = { ...detail, analysisStatus: 'pending', status: 'in-arbeit' }
  const requests: string[] = []
  // The letter itself comes from the stand-in too, so a reload while the page
  // shows "in progress" cannot bring the real, finished letter back.
  await page.route(`**/api/documents/${id}`, (route) =>
    route.fulfill({ json: requests.length > 0 ? queued : detail }),
  )
  await page.route(`**/api/documents/${id}/reanalyze`, (route) => {
    requests.push(route.request().method())
    return route.fulfill({ json: queued })
  })

  await page.goto(`/ablage/${id}`)
  const button = page.getByRole('button', { name: 'Neu analysieren' })
  await expect(button).toBeEnabled()

  await button.click()
  const dialog = page.getByRole('dialog', { name: 'Brief neu analysieren?' })
  await expect(dialog).toContainText(
    'Für deinen Haushalt ist gerade Anthropic (Claude) ausgewählt. Wechselt jemand nach deiner Bestätigung und vor dem Versand den KI-Anbieter, bekommt der neue Anbieter den Brief. Die neue Analyse kostet meist ein paar Cent. Was du von Hand geändert hast, bleibt erhalten.',
  )
  await expectNoHorizontalOverflow(page)
  await dialog.getByRole('button', { name: 'Abbrechen' }).click()
  await expect(dialog).toBeHidden()
  expect(requests).toEqual([])

  await button.click()
  await dialog.getByRole('button', { name: 'Ja, neu analysieren' }).click()
  await expect(dialog).toBeHidden()
  const status = page.getByRole('region', { name: 'Status' })
  await expect(status.getByText('Wird verarbeitet')).toBeVisible()
  await expect(button).toHaveCount(0)
  expect(requests).toEqual(['POST'])
})
