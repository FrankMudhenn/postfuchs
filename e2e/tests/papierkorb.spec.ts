import type { Page } from '@playwright/test'
import { ablageAccounts } from '../seed/ablage.mjs'
import { trashSenders } from '../seed/papierkorb.mjs'
import { expect, test as base } from '../support/fixtures'
import {
  filingRows,
  filterByTag,
  openFilingBasket,
  openShelf,
} from '../support/filing'
import { expectNoHorizontalOverflow, signIn } from '../support/session'

type StorageState = Awaited<
  ReturnType<import('@playwright/test').BrowserContext['storageState']>
>

const test = base.extend<
  { senders: ReturnType<typeof trashSenders> },
  { signedInState: StorageState }
>({
  signedInState: [
    async ({ browser }, use, workerInfo) => {
      const account = ablageAccounts[workerInfo.project.name]
      if (!account) throw new Error('Kein Ablage-Testkonto für diese Ansicht.')
      const context = await browser.newContext({
        baseURL: workerInfo.project.use.baseURL,
        locale: workerInfo.project.use.locale,
        timezoneId: workerInfo.project.use.timezoneId,
      })
      try {
        const page = await context.newPage()
        await signIn(page, account)
        await use(await context.storageState())
      } finally {
        await context.close()
      }
    },
    { scope: 'worker' },
  ],
  storageState: async ({ signedInState }, use) => use(signedInState),
  // eslint-disable-next-line no-empty-pattern -- Playwright needs the pattern.
  senders: async ({}, use, testInfo) =>
    use(trashSenders(testInfo.project.name, testInfo.retry)),
})

test.describe.configure({ mode: 'default' })

async function search(page: Page, sender: string) {
  await page.getByLabel('Suche im Brieftext').fill(sender)
  await expect
    .poll(() => new URL(page.url()).searchParams.get('q'))
    .toBe(sender)
}

function filing(page: Page) {
  return page.getByRole('region', { name: 'Briefe' })
}

function payments(page: Page) {
  return page.getByRole('region', { name: 'Zahlungen' })
}

function trashCard(page: Page, sender: string) {
  return page.getByRole('region', { name: sender, exact: true })
}

async function movePair(page: Page, sender: string) {
  await page.goto('/ablage')
  await search(page, sender)
  for (const side of ['Ost', 'West']) {
    await filing(page)
      .getByRole('checkbox', {
        name: `In den Korb: Info von ${sender} ${side}`,
        exact: true,
      })
      .check()
  }
  const basket = await openFilingBasket(page)
  await basket.getByRole('button', { name: 'In den Papierkorb' }).click()
  const dialog = page.getByRole('dialog', {
    name: '2 Briefe in den Papierkorb legen?',
  })
  await expect(dialog).toBeVisible()
  await expectNoHorizontalOverflow(page)
  await dialog.getByRole('button', { name: 'In den Papierkorb' }).click()
  await expect(
    page.getByText('2 Briefe liegen im Papierkorb.', { exact: true }),
  ).toBeVisible()
  await expect(
    filing(page).getByText('0 Briefe', { exact: true }),
  ).toBeVisible()
}

async function openMoveDialog(page: Page, sender: string) {
  await page.goto('/ablage')
  await search(page, sender)
  await filing(page).getByRole('link', { name: sender, exact: true }).click()
  await page.getByRole('button', { name: 'Löschen', exact: true }).click()
  const dialog = page.getByRole('dialog', {
    name: '1 Brief in den Papierkorb legen?',
  })
  await expect(dialog).toBeVisible()
  await expectNoHorizontalOverflow(page)
  return dialog
}

async function purge(page: Page, sender: string) {
  const card = trashCard(page, sender)
  await card.getByRole('button', { name: 'Endgültig löschen' }).click()
  const dialog = page.getByRole('dialog', {
    name: '1 Brief endgültig löschen?',
  })
  await expect(
    dialog.getByText('Das lässt sich nicht rückgängig machen.', {
      exact: false,
    }),
  ).toBeVisible()
  await expectNoHorizontalOverflow(page)
  await dialog.getByRole('button', { name: 'Endgültig löschen' }).click()
  await expect(
    page.getByText('1 Brief endgültig gelöscht.', { exact: true }),
  ).toBeVisible()
  await expect(card).toHaveCount(0)
}

test('Zwei Briefe verschwinden auch aus der Suche und stehen im Papierkorb', async ({
  page,
  isMobile,
  senders,
}) => {
  await movePair(page, senders.move)
  for (const side of ['Ost', 'West']) {
    await search(page, `${senders.move} ${side}`)
    await expect(
      filing(page).getByText('0 Briefe', { exact: true }),
    ).toBeVisible()
  }
  const shelf = await openShelf(page)
  await shelf.getByRole('link', { name: 'Papierkorb', exact: true }).click()
  await expect(trashCard(page, `${senders.move} Ost`)).toBeVisible()
  await expect(trashCard(page, `${senders.move} West`)).toBeVisible()
  // Measured by width, not by neighbours: other views change the same
  // trash meanwhile, so which cards share a row is not fixed.
  const [list, card] = await Promise.all([
    page.getByRole('list', { name: 'Briefe im Papierkorb' }).boundingBox(),
    trashCard(page, `${senders.move} Ost`).boundingBox(),
  ])
  expect(list).not.toBeNull()
  expect(card).not.toBeNull()
  if (isMobile)
    expect(Math.abs(card!.width - list!.width)).toBeLessThanOrEqual(1)
  else expect(card!.width).toBeLessThan(list!.width / 2)
  await expectNoHorizontalOverflow(page)
})

test('Rückgängig bringt beide Briefe in die Ablage zurück', async ({
  page,
  senders,
}) => {
  await movePair(page, senders.undo)
  await page.getByRole('button', { name: 'Rückgängig' }).click()
  await expect(
    page.getByText('2 Briefe wiederhergestellt.', { exact: true }),
  ).toBeVisible()
  await expect(
    filing(page).getByRole('link', {
      name: `${senders.undo} Ost`,
      exact: true,
    }),
  ).toBeVisible()
  await expect(
    filing(page).getByRole('link', {
      name: `${senders.undo} West`,
      exact: true,
    }),
  ).toBeVisible()
  await expectNoHorizontalOverflow(page)
})

for (const order of ['analysisFirst', 'trashFirst'] as const)
  test(`Der Papierkorb wartet nicht auf „Analysieren“; die späte Antwort gibt den wiederhergestellten Brief nicht frei (${order === 'analysisFirst' ? 'Analyse kommt zuerst an' : 'Papierkorb kommt zuerst an'})`, async ({
    page,
    senders,
  }) => {
    const sender = senders[order]
    const title = `Info von ${sender}`
    await page.goto('/ablage')
    await search(page, sender)
    const checkbox = filing(page).getByRole('checkbox', {
      name: `In den Korb: ${title}`,
      exact: true,
    })
    await checkbox.check()
    const basket = await openFilingBasket(page)

    // Holds the request (or, if the analysis comes first, only its answer)
    // until the letter went to the trash and came back.
    let release!: () => void
    const trashed = new Promise<void>((resolve) => {
      release = resolve
    })
    let requests = 0
    let answer: unknown
    await page.route('**/api/documents/analyze', async (route) => {
      if (route.request().method() !== 'POST') return route.continue()
      requests += 1
      if (order === 'trashFirst') {
        await trashed
        const response = await route.fetch()
        answer = await response.json()
        return route.fulfill({ response })
      }
      const response = await route.fetch()
      answer = await response.json()
      await trashed
      return route.fulfill({ response })
    })
    try {
      await basket.getByRole('button', { name: 'Analysieren' }).click()
      await expect.poll(() => requests).toBe(1)
      if (order === 'analysisFirst')
        await expect.poll(() => answer).toBeDefined()
      const trash = basket.getByRole('button', {
        name: 'In den Papierkorb',
        exact: true,
      })
      await expect(trash).toBeEnabled()
      await trash.click()
      const dialog = page.getByRole('dialog', {
        name: '1 Brief in den Papierkorb legen?',
      })
      await dialog.getByRole('button', { name: 'In den Papierkorb' }).click()
      await expect(
        page.getByText('1 Brief liegt im Papierkorb.', { exact: true }),
      ).toBeVisible()
      await page.getByRole('button', { name: 'Rückgängig' }).click()
      await expect(
        page.getByText('1 Brief wiederhergestellt.', { exact: true }),
      ).toBeVisible()
    } finally {
      release()
    }

    // The answer is in once the basket takes letters again.
    await expect(checkbox).toBeEnabled()
    await page.unroute('**/api/documents/analyze')
    const [id] = await page.evaluate(() => {
      const stored = sessionStorage.getItem('postfuchs.ablage.korb')
      return stored ? (JSON.parse(stored) as { ids: number[] }).ids : []
    })
    expect(id).toBeUndefined()
    expect(answer).toMatchObject(
      order === 'analysisFirst'
        ? { queued: 1, skipped: [] }
        : { queued: 0, queuedIds: [], skipped: [{ reason: 'changed' }] },
    )
    await expect(
      page.getByText('1 Brief wiederhergestellt.', { exact: true }),
    ).toBeVisible()
    await expect(page.getByText(/^Ein Brief wird analysiert\./u)).toHaveCount(0)
    await expect(
      page.getByText(/^Keiner der Briefe im Korb wird analysiert\./u),
    ).toHaveCount(0)

    // Not approved: a new click starts it, it does not "wait already".
    await checkbox.check()
    const again = await openFilingBasket(page)
    await again.getByRole('button', { name: 'Analysieren' }).click()
    await expect(
      page.getByText('Ein Brief wird analysiert.', { exact: true }),
    ).toBeVisible()
  })

test('Die offene Zahlung eines gelöschten Briefs verschwindet aus „Zu erledigen“', async ({
  page,
  senders,
}) => {
  await page.goto('/zu-erledigen')
  await expect(
    payments(page).getByRole('link', { name: senders.open, exact: true }),
  ).toBeVisible()
  const dialog = await openMoveDialog(page, senders.open)
  await expect(
    dialog.getByText('Offene Zahlung: 1. Sie verschwindet aus „Zu erledigen“.'),
  ).toBeVisible()
  await dialog.getByRole('button', { name: 'In den Papierkorb' }).click()
  await expect(
    page.getByText('1 Brief liegt im Papierkorb.', { exact: true }),
  ).toBeVisible()
  await expect(
    filing(page).getByText('0 Briefe', { exact: true }),
  ).toBeVisible()
  await page.goto('/zu-erledigen')
  await expect(payments(page).getByRole('listitem').first()).toBeVisible()
  await expect(
    payments(page).getByRole('link', { name: senders.open, exact: true }),
  ).toHaveCount(0)
  await expectNoHorizontalOverflow(page)
})

test('Die bezahlte Zahlung bleibt nach dem endgültigen Löschen sichtbar', async ({
  page,
  senders,
}) => {
  const dialog = await openMoveDialog(page, senders.paid)
  await expect(
    dialog.getByText(
      'Bezahlte Zahlung: 1. Sie bleibt unter „Erledigt“ sichtbar, damit du nichts doppelt bezahlst.',
    ),
  ).toBeVisible()
  await dialog.getByRole('button', { name: 'In den Papierkorb' }).click()
  await expect(
    page.getByText('1 Brief liegt im Papierkorb.', { exact: true }),
  ).toBeVisible()
  await page
    .getByRole('main')
    .getByRole('link', { name: 'Zum Papierkorb', exact: true })
    .click()
  await purge(page, senders.paid)
  await page.goto('/zu-erledigen?ansicht=erledigt')
  const payment = payments(page)
    .getByRole('listitem')
    .filter({
      has: page.getByRole('link', { name: senders.paid, exact: true }),
    })
  // The server records the deletion date when this test moves the letter.
  await expect(
    payment.getByText(/^Brief gelöscht am \d{2}\.\d{2}\.\d{4}$/u),
  ).toBeVisible()
  await expect(
    payment.getByRole('button', { name: 'Wieder öffnen' }),
  ).toHaveCount(0)
  await expectNoHorizontalOverflow(page)
})

test('Wiederherstellen bringt den Brief samt Schlagwort zurück', async ({
  page,
  senders,
}) => {
  await page.goto('/papierkorb')
  await trashCard(page, senders.restore)
    .getByRole('button', { name: 'Wiederherstellen' })
    .click()
  await expect(
    page.getByText('1 Brief wiederhergestellt.', { exact: true }),
  ).toBeVisible()
  await expect(trashCard(page, senders.restore)).toHaveCount(0)
  await page.getByRole('link', { name: 'Zurück zur Ablage' }).click()
  await filterByTag(page, senders.tag)
  const rows = filingRows(page)
  await expect(rows).toHaveCount(1)
  await expect(
    rows.getByRole('link', { name: senders.restore, exact: true }),
  ).toBeVisible()
  await expect(rows.getByText(senders.tag, { exact: true })).toBeVisible()
  await expectNoHorizontalOverflow(page)
})

test('Ein zweiter Klick auf „Endgültig löschen“ sendet keine zweite Anfrage', async ({
  page,
  senders,
}) => {
  await page.goto('/papierkorb')
  const card = trashCard(page, senders.purge)
  await card.getByRole('button', { name: 'Endgültig löschen' }).click()
  const dialog = page.getByRole('dialog', {
    name: '1 Brief endgültig löschen?',
  })
  const confirm = dialog.getByRole('button', { name: 'Endgültig löschen' })
  let release!: () => void
  const ready = new Promise<void>((resolve) => {
    release = resolve
  })
  let requests = 0
  await page.route('**/api/trash/purge', async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    requests += 1
    await ready
    await route.fulfill({ json: { count: 1 } })
  })

  try {
    await confirm.click()
    await expect.poll(() => requests).toBe(1)
    await expect(confirm).toHaveAttribute('aria-busy', 'true')
    await expect(confirm).toBeDisabled()
    await expect(
      dialog.getByRole('button', { name: 'Schließen' }),
    ).toBeDisabled()
    await expect(
      dialog.getByRole('button', { name: 'Abbrechen' }),
    ).toBeDisabled()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeVisible()
    await confirm.click({ force: true })
    expect(requests).toBe(1)
  } finally {
    release()
  }

  await expect(
    page.getByText('1 Brief endgültig gelöscht.', { exact: true }),
  ).toBeVisible()
  await expect(dialog).toHaveCount(0)
  expect(requests).toBe(1)
})

test.describe('Endgültig löschen ohne Netz', () => {
  // The browser may log failed background requests while the network is off.
  test.use({ failOnPageErrors: false, serviceWorkers: 'block' })

  test('Ohne Netz bleibt der Brief im Papierkorb und wird später nicht gelöscht', async ({
    page,
    context,
    senders,
  }) => {
    await page.goto('/papierkorb')
    const card = trashCard(page, senders.purge)
    await card.getByRole('button', { name: 'Endgültig löschen' }).click()
    const dialog = page.getByRole('dialog', {
      name: '1 Brief endgültig löschen?',
    })
    let requests = 0
    page.on('request', (request) => {
      if (
        request.method() === 'POST' &&
        new URL(request.url()).pathname === '/api/trash/purge'
      )
        requests += 1
    })
    const offline = page.getByRole('alert').filter({
      hasText:
        'Keine Verbindung. Es wurde nichts gespeichert. Versuch es noch einmal, wenn du wieder online bist.',
    })
    try {
      await context.setOffline(true)
      await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false)
      await dialog.getByRole('button', { name: 'Endgültig löschen' }).click()
      await expect(offline).toBeVisible()
      await expect(dialog).toHaveCount(0)
      expect(requests).toBe(0)
    } finally {
      await context.setOffline(false)
    }

    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(true)
    await page.waitForTimeout(500)
    expect(requests).toBe(0)
    await expect(offline).toBeVisible()
    await expect(
      card.getByRole('button', { name: 'Endgültig löschen' }),
    ).toBeEnabled()
    await page.reload()
    await expect(card).toBeVisible()
    expect(requests).toBe(0)
  })
})

test.describe('Brief nach dem endgültigen Löschen', () => {
  // The expected document request returns HTTP 404.
  test.use({ failOnPageErrors: false })

  test('Der Eintrag verschwindet und die alte Adresse meldet den Brief als fehlend', async ({
    page,
    senders,
  }) => {
    await page.goto('/papierkorb')
    // Restore once to get the normal letter address through its visible link.
    await trashCard(page, senders.purge)
      .getByRole('button', { name: 'Wiederherstellen' })
      .click()
    await expect(
      page.getByText('1 Brief wiederhergestellt.', { exact: true }),
    ).toBeVisible()
    const dialog = await openMoveDialog(page, senders.purge)
    const oldUrl = page.url()
    expect(new URL(oldUrl).pathname).toMatch(/^\/ablage\/\d+$/u)
    await dialog.getByRole('button', { name: 'In den Papierkorb' }).click()
    await expect(
      page.getByText('1 Brief liegt im Papierkorb.', { exact: true }),
    ).toBeVisible()
    await page
      .getByRole('main')
      .getByRole('link', { name: 'Zum Papierkorb', exact: true })
      .click()
    await purge(page, senders.purge)
    const documentPath = new URL(oldUrl).pathname.replace(
      '/ablage/',
      '/api/documents/',
    )
    const missingResponse = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === documentPath &&
        response.status() === 404,
    )
    await page.goto(oldUrl)
    await missingResponse
    const main = page.getByRole('main')
    await expect(main.getByText(/nicht gefunden/iu)).toBeVisible()
    await expect(
      main.getByRole('link', { name: 'Zum Papierkorb' }),
    ).toHaveCount(0)
    await expectNoHorizontalOverflow(page)
  })
})

test('Die Startseite meldet erneut eingescannte Briefe', async ({ page }) => {
  await page.goto('/')
  const banner = page.getByRole('region', {
    name: 'Erneut eingescannte Briefe',
  })
  await expect(
    banner.getByText(
      '3 eingescannte Briefe liegen schon im Papierkorb. Sie wurden nicht doppelt abgelegt.',
    ),
  ).toBeVisible()
  await banner.getByRole('link', { name: 'Zum Papierkorb' }).click()
  await expect(
    page.getByRole('heading', { name: 'Papierkorb', exact: true }),
  ).toBeVisible()
  await expectNoHorizontalOverflow(page)
})
