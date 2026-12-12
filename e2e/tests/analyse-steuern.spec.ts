import type { DocumentDetail } from '@postfuchs/shared'
import type { Page } from '@playwright/test'
import { testAccounts } from '../seed/konten.mjs'
import { fakeSettingsApi } from '../support/fake-settings-api'
import { expect, test } from '../support/fixtures'
import { signIn } from '../support/session'

// The test server has no provider key. The letter tests stand in for the
// analysis routes and leave the shared test data intact.
async function testLetter(page: Page) {
  await signIn(page, testAccounts.einstellungen)
  const list = await page.request.get('/api/documents', {
    params: { q: 'Einkommensteuerbescheid 2023' },
  })
  expect(list.ok()).toBe(true)
  const { items } = (await list.json()) as {
    items: { id: number; summary: string | null }[]
  }
  const letter = items.find(
    ({ summary }) => summary === 'Einkommensteuerbescheid 2023',
  )
  if (!letter) throw new Error('Der erfundene Testbrief fehlt.')
  const path = `/api/documents/${letter.id}`
  const response = await page.request.get(path)
  expect(response.ok()).toBe(true)
  const detail = (await response.json()) as DocumentDetail
  return { path, detail }
}

test('Ein wartender Brief zeigt seine Wartezeit und kann sofort analysiert werden', async ({
  page,
}) => {
  const { path, detail } = await testLetter(page)
  await page.clock.setFixedTime(new Date('2026-11-28T08:00:00Z'))
  let letter: DocumentDetail = {
    ...detail,
    status: 'wartet',
    analysisStatus: 'pending',
    analysisCost: null,
    analysisWaitsUntil: '2026-11-29T09:30:00Z',
    sentToProvider: false,
  }
  const methods: string[] = []
  await page.route(`**${path}`, (route) => route.fulfill({ json: letter }))
  await page.route(`**${path}/analyze`, (route) => {
    methods.push(route.request().method())
    letter = {
      ...letter,
      status: 'in-arbeit',
      analysisStatus: 'running',
      analysisWaitsUntil: null,
    }
    return route.fulfill({ json: letter })
  })

  await page.goto(`/ablage/${detail.id}`)
  const status = page.getByRole('region', { name: 'Status' })
  const notice = status.getByText('Geht am 29.11. um 10:30 an die KI.')
  await expect(notice).toBeVisible()
  await expect(
    status.getByRole('button', { name: 'Doch privat' }),
  ).toBeEnabled()
  await status.getByRole('button', { name: 'Jetzt analysieren' }).click()
  await expect(status.getByText('Wird verarbeitet')).toBeVisible()
  await expect(notice).toBeHidden()
  expect(methods).toEqual(['POST'])
})

test.describe('Klick aus einer veralteten Ansicht', () => {
  test('wird abgelehnt; danach geht der Klick mit dem neuen Stand durch', async ({
    page,
    network,
  }) => {
    const { path, detail } = await testLetter(page)
    let letter: DocumentDetail = {
      ...detail,
      status: 'wartet',
      analysisStatus: 'pending',
      analysisCost: null,
      analysisWaitsUntil: null,
      sentToProvider: false,
      analysisRevision: 4,
    }
    const sent: unknown[] = []
    await page.route(`**${path}`, (route) => route.fulfill({ json: letter }))
    await page.route(`**${path}/analyze`, (route) => {
      sent.push(route.request().postDataJSON())
      if (sent.length === 1) {
        // Meanwhile put in the trash and restored, e.g. in another tab.
        letter = { ...letter, analysisRevision: 6 }
        return route.fulfill({
          status: 409,
          json: {
            message:
              'Der Brief wurde inzwischen geändert. Sieh ihn dir noch einmal an.',
          },
        })
      }
      letter = { ...letter, status: 'in-arbeit', analysisStatus: 'running' }
      return route.fulfill({ json: letter })
    })

    await page.goto(`/ablage/${detail.id}`)
    const status = page.getByRole('region', { name: 'Status' })
    const analyze = status.getByRole('button', { name: 'Jetzt analysieren' })
    await network.httpError(page, 'POST', `${path}/analyze`, 409, async () => {
      await analyze.click()
      await expect(
        page.getByText(
          'Der Brief wurde inzwischen geändert. Sieh ihn dir noch einmal an.',
        ),
      ).toBeVisible()
    })
    expect(sent).toEqual([{ revision: 4 }])

    // The letter was read again: the next click carries the new state.
    await expect(analyze).toBeEnabled()
    await page.getByRole('button', { name: 'Meldung schließen' }).click()
    await analyze.click()
    await expect(status.getByText('Wird verarbeitet')).toBeVisible()
    expect(sent).toEqual([{ revision: 4 }, { revision: 6 }])
  })
})

for (const { sentToProvider, warning, notice } of [
  {
    sentToProvider: false,
    warning:
      'Der Brief geht dann nie an die KI. Das lässt sich nicht rückgängig machen.',
    notice:
      'Dieser Brief ist privat. Er geht nie an die KI. Angaben und Schlagworte trägst du hier von Hand ein.',
  },
  {
    sentToProvider: true,
    warning:
      'PostFuchs hat den Inhalt schon an die KI geschickt. Das lässt sich nicht zurückholen. Ab jetzt geht der Brief nie mehr an die KI. Das lässt sich nicht rückgängig machen.',
    notice:
      'Dieser Brief ist privat. PostFuchs hatte seinen Inhalt schon an die KI geschickt; das lässt sich nicht zurückholen. Ab jetzt geht er nie mehr an die KI.',
  },
]) {
  test(`„Doch privat“ fragt nach und zeigt den Hinweis für den Brief (${sentToProvider ? 'schon geschickt' : 'noch nicht geschickt'})`, async ({
    page,
  }) => {
    const { path, detail } = await testLetter(page)
    let letter: DocumentDetail = {
      ...detail,
      status: 'nicht-analysiert',
      analysisStatus: 'pending',
      analysisCost: null,
      analysisWaitsUntil: null,
      sentToProvider,
    }
    const methods: string[] = []
    await page.route(`**${path}`, (route) => route.fulfill({ json: letter }))
    await page.route(`**${path}/private`, (route) => {
      methods.push(route.request().method())
      letter = {
        ...letter,
        source: 'privat',
        status: 'fertig',
        analysisStatus: 'skipped',
      }
      return route.fulfill({ json: letter })
    })

    await page.goto(`/ablage/${detail.id}`)
    const status = page.getByRole('region', { name: 'Status' })
    await expect(
      status.getByText(
        'Noch nicht analysiert. Die automatische Analyse ist ausgeschaltet.',
      ),
    ).toBeVisible()
    const analyze = status.getByRole('button', {
      name: 'Analysieren',
      exact: true,
    })
    await expect(analyze).toBeEnabled()
    const button = status.getByRole('button', { name: 'Doch privat' })
    await button.click()
    const dialog = page.getByRole('dialog', {
      name: 'Brief als privat markieren?',
    })
    await expect(dialog.getByText(warning, { exact: true })).toBeVisible()
    await dialog.getByRole('button', { name: 'Abbrechen' }).click()
    await expect(dialog).toBeHidden()
    expect(methods).toEqual([])

    await button.click()
    await dialog.getByRole('button', { name: 'Als privat markieren' }).click()
    await expect(status.getByText('Privat', { exact: true })).toBeVisible()
    await expect(status.getByText(notice, { exact: true })).toBeVisible()
    await expect(dialog).toBeHidden()
    await expect(analyze).toBeHidden()
    expect(methods).toEqual(['POST'])
  })
}

test('Die Wartezeit und Automatik werden gespeichert und nach dem Neuladen angezeigt', async ({
  page,
}) => {
  // A stand-in for the settings API: the real one is shared by all views
  // running at the same time, and other tests depend on its policy. That the
  // server keeps the values is covered by its own tests.
  const saved = await fakeSettingsApi(page)
  await signIn(page, testAccounts.einstellungen)
  await page.goto('/einstellungen/ki')
  const section = page.getByRole('region', {
    name: 'Wann Briefe an die KI gehen',
  })
  const automatic = section.getByRole('radiogroup', {
    name: 'Briefe automatisch analysieren',
  })
  const on = automatic.getByRole('radio', { name: 'An' })
  const off = automatic.getByRole('radio', { name: 'Aus' })
  const delay = section.getByRole('spinbutton', {
    name: 'Wartezeit vor der Analyse (Minuten)',
  })
  const save = section.getByRole('button', { name: 'Speichern' })
  const done = page.getByText(
    'Gespeichert: Wartezeit vor der Analyse: 37 Minuten.',
  )

  await expect(on).toBeChecked()
  await expect(delay).toHaveValue('0')
  await delay.fill('37')
  await off.click()
  await expect(
    page.getByText('Gespeichert: Automatische Analyse ist aus.'),
  ).toBeVisible()
  await expect(delay).toBeEnabled()
  await expect(delay).toHaveValue('37')
  expect(saved).toEqual([
    {
      method: 'PATCH',
      path: '/api/settings/ai/analysis',
      body: { automatic: false },
    },
  ])
  await save.click()
  await expect(done).toBeVisible()
  expect(saved).toEqual([
    {
      method: 'PATCH',
      path: '/api/settings/ai/analysis',
      body: { automatic: false },
    },
    {
      method: 'PATCH',
      path: '/api/settings/ai/analysis',
      body: { delayMinutes: 37, ifAutomatic: false },
    },
  ])

  await page.reload()
  await expect(off).toBeChecked()
  await expect(delay).toBeEnabled()
  await expect(delay).toHaveValue('37')
})

test('Nur nach Bestätigung gehen wartende Briefe in die automatische Analyse', async ({
  page,
}) => {
  const saved = await fakeSettingsApi(page, {
    analysis: { automatic: false, delayMinutes: 0 },
    automaticRelease: { dueNow: 2, dueLater: 0, stamp: 'a'.repeat(64) },
  })
  await signIn(page, testAccounts.einstellungen)
  await page.goto('/einstellungen/ki')
  const group = page.getByRole('radiogroup', {
    name: 'Briefe automatisch analysieren',
  })
  const on = group.getByRole('radio', { name: 'An' })
  const off = group.getByRole('radio', { name: 'Aus' })
  await expect(off).toBeChecked()
  await expect(
    page.getByText('2 Briefe warten auf die automatische Analyse.'),
  ).toBeVisible()
  await on.click()
  const dialog = page.getByRole('dialog', {
    name: 'Automatische Analyse einschalten?',
  })
  await expect(dialog).toContainText('2 Briefe sind sofort fällig.')
  await expect(dialog).toContainText(
    'Bei 0 Minuten (Voreinstellung) bleibt nach der Texterkennung keine Zeit',
  )
  await expect(dialog).toContainText('Anthropic (Claude)')
  await dialog.getByRole('button', { name: 'Abbrechen' }).click()
  await expect(off).toBeChecked()
  expect(saved).toEqual([])

  await on.click()
  await dialog.getByRole('button', { name: 'Einschalten' }).click()
  await expect(
    page.getByText('Gespeichert: Automatische Analyse ist an.'),
  ).toBeVisible()
  await expect(on).toBeChecked()
  expect(saved).toEqual([
    {
      method: 'PATCH',
      path: '/api/settings/ai/analysis',
      body: {
        automatic: true,
        ifWaiting:
          'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      },
    },
  ])
})

test('Automatik und Wartezeit erklären am jeweiligen Feld, dass Freigaben per Klick gelten bleiben', async ({
  page,
}) => {
  await fakeSettingsApi(page)
  await signIn(page, testAccounts.einstellungen)
  await page.goto('/einstellungen/ki')
  const section = page.getByRole('region', {
    name: 'Wann Briefe an die KI gehen',
  })

  await expect
    .soft(
      section.getByRole('radiogroup', {
        name: 'Briefe automatisch analysieren',
      }),
    )
    .toHaveAccessibleDescription(
      'Schaltest du die Automatik aus, gilt das für Briefe, die noch nicht unterwegs sind. Ein Brief, der gerade analysiert wird, läuft zu Ende. Bereits per Klick freigegebene Briefe behalten ihre Freigabe.',
    )
  await expect
    .soft(
      section.getByRole('spinbutton', {
        name: 'Wartezeit vor der Analyse (Minuten)',
      }),
    )
    .toHaveAccessibleDescription(
      'Die Wartezeit zählt ab dem Eingang. Änderungen gelten auch für wartende Briefe. Bereits per Klick freigegebene Briefe behalten ihre Freigabe. Du kannst die Wartezeit bei ausgeschalteter Automatik speichern, ohne Briefe freizugeben. Bei 0 Minuten (Voreinstellung) bleibt nach der Texterkennung keine Zeit, einen neuen Brief vor dem Versand als privat zu markieren.',
    )
})

test('Der Speicherzeitpunkt nennt auch Automatik und Wartezeit', async ({
  page,
}) => {
  await fakeSettingsApi(page, {
    changed: { at: '2026-11-22T05:00:00Z', by: 'Testkonto' },
  })
  await signIn(page, testAccounts.einstellungen)
  await page.goto('/einstellungen/ki')
  const section = page.getByRole('region', { name: 'KI-Auswertung' })

  await expect(
    section.getByText(
      'Zuletzt gespeichert: 22.11.2026, 06:00 von Testkonto (Anbieter, Modelle, Automatik oder Wartezeit)',
      { exact: true },
    ),
  ).toBeVisible()
})
