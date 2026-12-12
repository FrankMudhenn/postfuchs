import type { Page } from '@playwright/test'
import type { DocumentDetail, TaskDeferral } from '@postfuchs/shared'
import { testAccounts } from '../seed/konten.mjs'
import { expect, test } from '../support/fixtures'
import { signIn } from '../support/session'

test.use({ serviceWorkers: 'block' })
test.beforeEach(async ({ page }) => signIn(page, testAccounts.startseite))

async function openDeferral(page: Page) {
  await page.goto('/ablage?q=Hinweis+zur+Musterpr%C3%BCfung')
  await page
    .getByRole('link', {
      name: 'Prüfstelle Musterfeld',
      exact: true,
    })
    .click()
  await page
    .getByRole('button', { name: 'Zurückstellen: Widerspruch einlegen' })
    .click()
  return page.getByRole('dialog', { name: 'Aufgabe zurückstellen' })
}

const dateOptions = {
  today: '2026-11-29',
  tomorrow: '2026-11-30',
  inAWeek: '2026-12-06',
  inAMonth: '2026-12-29',
  latest: '2027-11-29',
  daysBeforeDeadline: 3,
}

const deferred: Omit<TaskDeferral, 'taskId'> = {
  until: '2026-12-20',
  returnsOn: '2026-12-10',
  deadlineCleared: false,
  deferredAt: '2026-11-29 12:00:00',
  deferredBy: null,
  state: 'zurueckgestellt',
  newLetter: null,
}

function servePreviouslyDeferredTask(page: Page, sender: string) {
  return page.route(/\/api\/documents\/\d+$/u, async (route) => {
    const response = await route.fetch()
    const letter = (await response.json()) as DocumentDetail
    if (letter.sender?.name !== sender) return route.fulfill({ response })
    await route.fulfill({
      response,
      json: {
        ...letter,
        tasks: letter.tasks.map((task) =>
          task.title === 'Widerspruch einlegen'
            ? {
                ...task,
                dueOn: '2026-12-13',
                deferral: { ...deferred, taskId: task.id },
              }
            : task,
        ),
      },
    })
  })
}

test('Aufgabenzeile und Änderungsdialog lesen gemeinsam die erweiterten Datumsoptionen', async ({
  page,
}) => {
  await servePreviouslyDeferredTask(page, 'Prüfstelle Musterfeld')
  let answerDates!: () => void
  const dialogOpened = new Promise<void>((resolve) => {
    answerDates = resolve
  })
  let requests = 0
  await page.route('**/api/payments/defer-choices', async (route) => {
    requests++
    await dialogOpened
    await route.fulfill({ json: { ...dateOptions, extraOption: 'neu' } })
  })
  const dialog = await openDeferral(page)
  await expect(
    dialog.getByRole('radio', { name: 'Eigenes Datum' }),
  ).toBeChecked()
  await expect.poll(() => requests).toBe(1)
  answerDates()
  await expect(
    page.getByText(
      'Kommt zurück am 10.12.2026 (3 Tage vor der Frist; gewählt war 20.12.2026)',
      { exact: true },
    ),
  ).toBeVisible({ timeout: 12_000 })
  expect(requests).toBe(1)
  await expect(
    dialog.getByRole('textbox', { name: 'Datum', exact: true }),
  ).toHaveValue('20.12.2026')
  await expect(
    dialog.getByRole('button', { name: 'Zurückstellen', exact: true }),
  ).toBeEnabled()
})

test('Ein zusätzliches Feld in den Datumsoptionen blockiert das Zurückstellen einer Aufgabe nicht', async ({
  page,
}, { project }) => {
  // The live deferral spec may have left its task deferred.
  await servePreviouslyDeferredTask(
    page,
    `Musterstelle Wolkenbach ${project.name} Lauf 1`,
  )
  await page.route('**/api/payments/defer-choices', (route) =>
    route.fulfill({ json: { ...dateOptions, extraOption: 'neu' } }),
  )
  const dialog = await openDeferral(page)
  await expect(
    dialog.getByRole('radio', { name: 'Eine Woche (bis 06.12.2026)' }),
  ).toBeChecked()
  await expect(
    dialog.getByRole('button', { name: 'Zurückstellen', exact: true }),
  ).toBeEnabled()
})

test('Ein zusätzliches Feld in der Erfolgsantwort lässt die Aufgabe rückgängig machen', async ({
  page,
}) => {
  await page.route('**/api/payments/defer-choices', (route) =>
    route.fulfill({ json: dateOptions }),
  )
  await page.route('**/api/tasks/defer', (route) =>
    route.fulfill({
      json: {
        ids: [161116],
        deferredAt: '2026-11-29 12:00:00',
        backBeforeDeadline: [],
        extraResult: 'neu',
      },
    }),
  )
  await page.route('**/api/tasks/undefer', (route) =>
    route.fulfill({ status: 204 }),
  )
  const dialog = await openDeferral(page)
  const deferred = page.waitForRequest('**/api/tasks/defer')
  await dialog
    .getByRole('button', { name: 'Zurückstellen', exact: true })
    .click()
  expect((await deferred).postDataJSON()).toMatchObject({ ids: [161116] })
  await expect(dialog).toBeHidden()
  await expect(
    page.getByText('Aufgabe bis 06.12.2026 zurückgestellt.'),
  ).toBeVisible()
  const undone = page.waitForRequest('**/api/tasks/undefer')
  await page.getByRole('button', { name: 'Rückgängig' }).click()
  expect((await undone).postDataJSON()).toEqual({
    ids: [161116],
    deferredAt: '2026-11-29 12:00:00',
    undo: true,
  })
  await expect(
    page.getByText('Das Zurückstellen ist rückgängig gemacht.'),
  ).toBeVisible()
})
