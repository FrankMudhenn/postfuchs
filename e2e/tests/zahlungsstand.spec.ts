import type {
  DocumentListResponse,
  FilterOptions,
  PaymentCreate,
  PaymentDetail,
  PaymentListResponse,
  SenderDetail,
  SessionResponse,
  TransferCreate,
  TransferDetail,
} from '@postfuchs/shared'
import type { Page } from '@playwright/test'
import { manualPaymentSender } from '../seed/zahlung-von-hand.mjs'
import {
  deferredRemainderSender,
  viewSenders,
  zahlungAccounts,
} from '../seed/zahlungen.mjs'
import { expect, test } from '../support/fixtures'
import { signIn } from '../support/session'

test.beforeEach(async ({ page }, { project }) => {
  await signIn(page, zahlungAccounts[project.name]!)
})

async function read<T>(page: Page, url: string) {
  const response = await page.request.get(url)
  expect(response.ok(), url).toBe(true)
  return (await response.json()) as T
}

async function post(page: Page, url: string, data: unknown) {
  const session = await read<SessionResponse>(page, '/api/auth/session')
  const response = await page.request.post(url, {
    // Every write names the account of the page (#209).
    headers: {
      'x-csrf-token': session.csrfToken!,
      'x-postfuchs-account': String(session.account!.id),
    },
    data,
  })
  expect(response.ok(), `${url} returned ${response.status()}`).toBe(true)
  return response
}

async function senderOfLetter(page: Page, name: string) {
  const filters = await read<FilterOptions>(page, '/api/documents/filters')
  const sender = filters.senders.find((entry) => entry.name === name)
  if (!sender) throw new Error(`Testabsender fehlt: ${name}`)
  const { items } = await read<DocumentListResponse>(
    page,
    `/api/documents?absender=${sender.id}`,
  )
  const letter = items.find(({ sender: from }) => from?.id === sender.id)
  if (!letter) throw new Error(`Testbrief fehlt: ${name}`)
  return { senderId: sender.id, documentId: letter.id }
}

test.describe('Unterbrochene Verbindungen', () => {
  test('Aus dem Offline-Zahlungscache lässt sich weder der GiroCode noch die IBAN abrufen', async ({
    isMobile,
    network,
    page,
  }, { project }) => {
    const name = viewSenders(project.name).detail
    const details = await read<PaymentListResponse>(page, '/api/payments')
    const payment = details.items.find(({ sender }) => sender?.name === name)
    if (!payment?.sender) throw new Error('Testzahlung fehlt.')
    await page.goto(`/zu-erledigen?absender=${payment.sender.id}`)
    const rows = page.getByRole('region', { name: 'Zahlungen' })
    const link = rows.getByRole('link', {
      name: payment.recipient,
      exact: true,
    })
    const giroCode = page.getByRole('img', {
      name: 'GiroCode für die Banking-App',
    })
    const preview = isMobile
      ? page.getByRole('img', { name: 'Seite 1', exact: true })
      : page.getByTitle(/^PDF: /u)

    async function expectPreview() {
      await expect(preview).toBeVisible()
      if (isMobile) {
        await preview.scrollIntoViewIfNeeded()
        await expect
          .poll(() =>
            preview.evaluate((image: HTMLImageElement) => image.naturalWidth),
          )
          .toBeGreaterThan(0)
      }
    }

    await link.click()
    await expect(giroCode).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'IBAN kopieren' }),
    ).toBeVisible()
    // The letter loads independently of the payment. Cache both before leaving.
    await expectPreview()
    await page.goBack()
    await expect(link).toBeVisible()

    await network.whileOffline(page, async () => {
      await link.click()
      await expect(
        page.getByRole('region', { name: 'Zahlungsdetails' }),
      ).toBeVisible()
      await expect(
        page.getByText(
          'Die Briefvorschau erscheint, sobald du wieder online bist.',
        ),
      ).toBeVisible()
      await expect(preview).toHaveCount(0)
      await expect(giroCode).toHaveCount(0)
      await expect(
        page.getByRole('button', { name: 'IBAN kopieren' }),
      ).toHaveCount(0)
    })
    await expect(giroCode).toBeVisible()
    await expectPreview()
  })
})

test.describe('Unterbrochene Überweisung', () => {
  // The first POST must reach the route that drops its response.
  test.use({ serviceWorkers: 'block' })

  test('Nach verlorener Antwort trägt ein zweiter Klick dieselbe Überweisung nur einmal ein', async ({
    page,
    network,
  }, { project, retry }) => {
    const name = manualPaymentSender('Wiederholen', project.name, retry)
    const { senderId } = await senderOfLetter(page, name)
    await page.goto(`/absender/${senderId}`)
    const ids: string[] = []
    await page.route('**/api/transfers', async (route) => {
      const body = route.request().postDataJSON() as TransferCreate
      ids.push(body.requestId)
      if (ids.length !== 1) {
        await route.continue()
        return
      }
      const committed = await route.fetch()
      expect(committed.status()).toBe(200)
      await route.abort('failed')
    })
    await page
      .getByRole('button', { name: 'Überweisung ohne Brief eintragen' })
      .click()
    const dialog = page.getByRole('dialog', {
      name: 'Überweisung ohne Brief eintragen',
    })
    await dialog.getByLabel('Betrag', { exact: true }).fill('89,90')
    const submit = dialog.getByRole('button', {
      name: 'Eintragen',
      exact: true,
    })
    await network.aborted(page, [['POST', '/api/transfers']], async () => {
      await submit.click()
      await expect(dialog.getByRole('alert')).toBeVisible()
    })
    await submit.click()
    await expect(page.getByText('Überweisung eingetragen.')).toBeVisible()
    expect(ids).toHaveLength(2)
    expect(ids[0]).toMatch(/^[a-f0-9]{32}$/u)
    expect(ids[1]).toBe(ids[0])
    expect(
      (await read<SenderDetail>(page, `/api/senders/${senderId}`)).history
        .transfers,
    ).toMatchObject([{ amountCents: 8990, paymentCount: 0 }])
  })
})

test.describe('Veraltete Zahlungen', () => {
  test('Eine Sammelzahlung über 100 € bleibt nach dem Absenderwechsel offen', async ({
    page,
    network,
  }, { project, retry }) => {
    const original = manualPaymentSender(
      'Sammelzahlung wechseln',
      project.name,
      retry,
    )
    const next = manualPaymentSender('Sammelzahlung Ziel', project.name, retry)
    const { documentId } = await senderOfLetter(page, original)
    const { senderId } = await senderOfLetter(page, next)
    const response = await post(page, `/api/documents/${documentId}/payment`, {
      amountCents: 10000,
      principalCents: null,
      currency: 'EUR',
      recipient: original,
      iban: 'DE02120300000000202051',
      referenceText: null,
      dueDate: null,
      invoiceNumber: null,
    } satisfies PaymentCreate)
    const { id } = (await response.json()) as { id: number }
    await page.goto(`/zu-erledigen/${id}`)
    await page.getByRole('button', { name: 'Als bezahlt markieren …' }).click()
    const dialog = page.getByRole('dialog', {
      name: '1 Zahlung als bezahlt markieren?',
    })
    await dialog.getByLabel('Überwiesener Betrag (freiwillig)').fill('100,00')
    const { csrfToken, account } = await read<SessionResponse>(
      page,
      '/api/auth/session',
    )
    const patch = await page.request.patch(`/api/documents/${documentId}`, {
      headers: {
        'x-csrf-token': csrfToken!,
        'x-postfuchs-account': String(account!.id),
      },
      data: { senderId },
    })
    expect(patch.status()).toBe(200)
    await network.httpError(
      page,
      'POST',
      '/api/payments/settle',
      409,
      async () => {
        await dialog
          .getByRole('button', { name: '1 Zahlung als bezahlt markieren' })
          .click()
        await expect(dialog).toHaveCount(0)
        await expect(
          page.getByText(/Mindestens eine Zahlung wurde inzwischen geändert/u),
        ).toBeVisible()
      },
    )
    await expect(
      page
        .getByRole('region', { name: 'Briefe im Vorgang' })
        .getByRole('link', { name: next }),
    ).toBeVisible()
    expect(
      await read<PaymentDetail>(page, `/api/payments/${id}`),
    ).toMatchObject({
      amountCents: 10000,
      payableCents: 10000,
      currency: 'EUR',
      iban: 'DE02120300000000202051',
      letterSenderId: senderId,
      status: 'offen',
      transfer: null,
    })
  })
})

test('Ein zurückgestellter Rest zählt beim Absender und lässt sich der Überweisung zuordnen', async ({
  page,
}, { project, retry }) => {
  const name = deferredRemainderSender(project.name, retry)
  const { deferred } = await read<PaymentListResponse>(page, '/api/payments')
  const payment = deferred.find(({ recipient }) => recipient === name)
  if (!payment?.sender) throw new Error('Zurückgestellter Testrest fehlt.')
  await page.goto(`/absender/${payment.sender.id}`)
  const history = page.getByRole('region', { name: 'Zahlungshistorie' })
  await expect(
    history.getByRole('row').filter({ hasText: /5,00\s€/u }),
  ).toHaveCount(1)
  const response = await post(page, '/api/transfers', {
    senderId: payment.sender.id,
    amountCents: 500,
    paidAt: null,
    note: null,
    requestId: `de${String(payment.id).padStart(30, '0')}`,
  })
  const { id } = (await response.json()) as { id: number }
  await page.goto(`/ueberweisungen/${id}`)
  await page.getByRole('button', { name: 'Zahlung zuordnen' }).click()
  const dropdown = page.getByRole('combobox', { name: 'Offene Zahlung' })
  await expect(dropdown.getByRole('option', { name: /5,00\s€/u })).toHaveCount(
    1,
  )
  await dropdown.selectOption({ value: String(payment.id) })
  await page.getByRole('button', { name: 'Zuordnen', exact: true }).click()
  await expect(
    page.getByText('Zahlung zugeordnet.', { exact: true }),
  ).toBeVisible()
  expect(
    await read<TransferDetail>(page, `/api/transfers/${id}`),
  ).toMatchObject({
    assignedCents: 500,
    unassignedCents: 0,
  })
})
