import '@testing-library/jest-dom/vitest'
import type { PaymentListItem } from '@postfuchs/shared'
import {
  QueryClient,
  QueryClientProvider,
  QueryObserver,
} from '@tanstack/react-query'
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import type { ApiError } from '@/lib/api'
import { taskDeferralFixture, taskFixture } from '@/test-fixtures/tasks'
import { DeferDialog, type DeferRequest } from './defer-dialog'
import { SeenConflictNotice } from './seen-conflict-notice'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const payment: PaymentListItem = {
  stamp: 'stempel-1',
  id: 1,
  documentId: 11,
  caseId: 21,
  status: 'offen',
  amountCents: 1000,
  payableCents: 1000,
  currency: 'EUR',
  recipient: 'Stadtwerke Musterstadt',
  letterDate: '2026-11-01',
  letterDateState: 'gelesen',
  receivedAt: '2026-11-02 08:00:00',
  dueDate: '2026-12-10',
  dunningLevel: 0,
  overdue: false,
  occasion: null,
  sender: null,
  paidAt: null,
  settledAt: null,
  settledBy: null,
  note: null,
  letterDeletedAt: null,
  letterInTrash: false,
  reopenedAfter: null,
  duplicates: [],
  ibanWarning: null,
  paidInCase: null,
  remainder: null,
  relatedPaid: [],
  caseUncertain: false,
  sameFileOpen: [],
  deferral: null,
  iban: null,
  claimOwnerId: null,
  letterSenderId: null,
  transfer: null,
  possibleTransfers: [],
}

function openDialog(payments: PaymentListItem[]) {
  return openRequest({ payments })
}

function DeferPage({ request }: { request: DeferRequest }) {
  const [openRequest, setOpenRequest] = useState<DeferRequest | null>(request)
  const [conflict, setConflict] = useState<ApiError | null>(null)
  return (
    <main>
      <SeenConflictNotice
        error={conflict}
        onDismiss={() => setConflict(null)}
      />
      <DeferDialog
        request={openRequest}
        onClose={() => setOpenRequest(null)}
        onDeferred={() => {}}
        onConflict={setConflict}
      />
    </main>
  )
}

function openRequest(
  request: DeferRequest,
  rejection?: { status: number; message: string; code?: string },
) {
  const fetchMock = vi.fn<typeof fetch>(async (path, init) => {
    if (path === '/api/payments/defer-choices')
      return Response.json({
        today: '2026-11-22',
        tomorrow: '2026-11-23',
        inAWeek: '2026-11-29',
        inAMonth: '2026-12-22',
        latest: '2029-11-24',
        daysBeforeDeadline: 3,
      })
    const task = 'task' in request
    if (
      init?.method === 'POST' &&
      path === (task ? '/api/tasks/defer' : '/api/payments/defer')
    ) {
      if (rejection) {
        const { status, ...body } = rejection
        return Response.json(body, { status })
      }
      return Response.json({
        ids: task ? [request.task.id] : request.payments.map(({ id }) => id),
        deferredAt: '2026-11-22 11:00:00.000',
        backBeforeDeadline: [],
      })
    }
    return Response.json({ message: 'Unerwartete Anfrage.' }, { status: 404 })
  })
  vi.stubGlobal('fetch', fetchMock)
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <DeferPage request={request} />
    </QueryClientProvider>,
  )
  return { user: userEvent.setup(), fetchMock, client }
}

function observeReload(client: QueryClient, queryKey: string[]) {
  const reload = vi.fn(async () => ({}))
  client.setQueryData(queryKey, {})
  const observer = new QueryObserver(client, {
    queryKey,
    queryFn: reload,
    staleTime: Infinity,
  })
  onTestFinished(observer.subscribe(() => {}))
  return reload
}

it('uses the server week by default and defers all five selected payments', async () => {
  const payments = [1000, 2000, 3000, 4000, 5050].map(
    (payableCents, index) => ({
      ...payment,
      id: index + 1,
      payableCents,
      dueDate: '2027-03-01',
    }),
  )
  const { user, fetchMock } = openDialog(payments)
  const submit = screen.getByRole('button', {
    name: 'Zurückstellen',
  })
  expect(submit).toBeDisabled()
  expect(
    screen.getByRole('heading', { name: '5 Zahlungen zurückstellen' }),
  ).toBeVisible()
  expect(screen.getByText('5 Zahlungen, zusammen 150,50 €')).toBeVisible()
  expect(
    await screen.findByRole('radio', { name: 'Eine Woche (bis 29.11.2026)' }),
  ).toBeChecked()
  expect(screen.queryByText('Die Frist endet vorher')).not.toBeInTheDocument()
  await user.click(submit)

  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/payments/defer',
      expect.objectContaining({
        method: 'POST',
        body: '{"ids":[1,2,3,4,5],"until":"2026-11-29","deadlineCleared":false,"reason":null,"seen":[{"id":1,"deferredAt":null},{"id":2,"deferredAt":null},{"id":3,"deferredAt":null},{"id":4,"deferredAt":null},{"id":5,"deferredAt":null}]}',
      }),
    ),
  )
})

const staleDeferral = {
  status: 409,
  code: 'seen-changed',
  message:
    'Die Zurückstellung wurde inzwischen geändert. Bitte prüfe die Angaben und versuche es noch einmal.',
}

it.each([
  {
    selection: 'single',
    expected: [{ id: 1, deferredAt: null }],
  },
  {
    selection: 'batch',
    expected: [
      { id: 1, deferredAt: null },
      { id: 2, deferredAt: '2026-11-20 10:00:00.000' },
    ],
  },
])(
  'closes the $selection payment deferral on conflict, reports it on the page and refreshes the list',
  async ({ selection, expected }) => {
    const payments = [payment]
    if (selection === 'batch')
      payments.push({
        ...payment,
        id: 2,
        deferral: {
          paymentId: 2,
          until: '2026-11-21',
          deadlineCleared: false,
          returnsOn: '2026-11-21',
          deferredAt: '2026-11-20 10:00:00.000',
          deferredBy: 'Muster',
          state: 'abgelaufen',
          newLetter: null,
        },
      })
    const { user, fetchMock, client } = openRequest({ payments }, staleDeferral)
    const reload = observeReload(client, ['payments', 'list'])
    const month = await screen.findByRole('radio', {
      name: 'Einen Monat (bis 22.12.2026)',
    })
    await user.click(month)
    const reason = screen.getByRole('textbox', { name: 'Grund (freiwillig)' })
    await user.type(reason, 'Rückruf abwarten.')
    await user.click(screen.getByRole('button', { name: 'Zurückstellen' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const page = within(screen.getByRole('main'))
    const alert = page.getByRole('alert')
    expect(
      within(alert).getByText(
        'Die Zurückstellung wurde inzwischen geändert. Bitte prüfe die Angaben und versuche es noch einmal.',
        { exact: true },
      ),
    ).toBeVisible()
    expect(reload).toHaveBeenCalledTimes(1)
    const posts = fetchMock.mock.calls.filter(
      ([input]) => input === '/api/payments/defer',
    )
    expect(posts).toHaveLength(1)
    expect(JSON.parse(String(posts[0]?.[1]?.body))).toMatchObject({
      until: '2026-12-22',
      reason: 'Rückruf abwarten.',
      seen: expected,
    })
  },
)

it('closes the task deferral and refreshes the task after a stale timestamp', async () => {
  const { user, fetchMock, client } = openRequest(
    { task: { ...taskFixture, deferral: taskDeferralFixture } },
    staleDeferral,
  )
  const reload = observeReload(client, ['documents', 'detail'])
  await user.click(
    await screen.findByRole('radio', { name: 'Eine Woche (bis 29.11.2026)' }),
  )
  await user.click(screen.getByRole('button', { name: 'Zurückstellen' }))

  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  const alert = within(screen.getByRole('main')).getByRole('alert')
  expect(
    within(alert).getByText(
      'Die Zurückstellung wurde inzwischen geändert. Bitte prüfe die Angaben und versuche es noch einmal.',
      { exact: true },
    ),
  ).toBeVisible()
  expect(reload).toHaveBeenCalledTimes(1)
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/tasks/defer',
    expect.objectContaining({
      method: 'POST',
      body: '{"ids":[31],"until":"2026-11-29","deadlineCleared":false,"reason":null,"expectedDeferredAt":"2026-11-20 10:00:00.000"}',
    }),
  )
})

it.each([
  [400, 'Das Datum muss nach heute liegen.'],
  [409, 'Der Brief liegt im Papierkorb oder wurde gelöscht.'],
])('keeps the deferral form open after HTTP %i', async (status, message) => {
  const { user } = openRequest({ payments: [payment] }, { status, message })
  const dialog = within(screen.getByRole('dialog'))
  const week = await dialog.findByRole('radio', {
    name: 'Eine Woche (bis 29.11.2026)',
  })
  await user.click(dialog.getByRole('button', { name: 'Zurückstellen' }))
  expect(await dialog.findByText(message, { exact: true })).toBeVisible()
  expect(week).toBeChecked()
})

it('closes the task deferral once the server answers, while the letter is still reloading', async () => {
  const { user, fetchMock, client } = openRequest({ task: taskFixture })
  const reloaded = Promise.withResolvers<object>()
  const reload = vi.fn(() => reloaded.promise)
  client.setQueryData(['documents', 'detail'], {})
  const observer = new QueryObserver(client, {
    queryKey: ['documents', 'detail'],
    queryFn: reload,
    staleTime: Infinity,
  })
  onTestFinished(observer.subscribe(() => {}))
  onTestFinished(() => reloaded.resolve({}))

  await user.click(
    await screen.findByRole('radio', { name: 'Eine Woche (bis 29.11.2026)' }),
  )
  await user.click(screen.getByRole('button', { name: 'Zurückstellen' }))

  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(reload).toHaveBeenCalledTimes(1)
  expect(client.isFetching({ queryKey: ['documents', 'detail'] })).toBe(1)
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/tasks/defer',
    expect.objectContaining({ method: 'POST' }),
  )
})

it('warns when the chosen month passes the deadline', async () => {
  const { user } = openDialog([payment])
  expect(
    screen.getByRole('heading', { name: '1 Zahlung zurückstellen' }),
  ).toBeVisible()
  const month = await screen.findByRole('radio', {
    name: 'Einen Monat (bis 22.12.2026)',
  })
  expect(screen.queryByText('Die Frist endet vorher')).not.toBeInTheDocument()
  await user.click(month)
  expect(screen.getByText('Die Frist endet vorher')).toBeVisible()
  expect(
    screen.getByText(
      'Die Frist endet am 10.12.2026. PostFuchs zeigt die Zahlung deshalb 3 Tage vor Fristende wieder an, also vor dem gewählten Tag, außer du hakst „Frist ist geklärt“ an.',
    ),
  ).toBeVisible()
})

it('also warns when the due date is less than three days after the chosen day', async () => {
  const { user } = openDialog([{ ...payment, dueDate: '2026-12-12' }])
  await screen.findByRole('radio', { name: 'Eine Woche (bis 29.11.2026)' })
  await user.click(screen.getByRole('radio', { name: 'Eigenes Datum' }))
  const date = screen.getByLabelText('Datum', { exact: true })
  // Due on 12 December: back on 9 December.
  fireEvent.change(date, { target: { value: '2026-12-09' } })
  expect(screen.queryByText('Die Frist endet vorher')).not.toBeInTheDocument()
  fireEvent.change(date, { target: { value: '2026-12-10' } })
  expect(screen.getByText('Die Frist endet vorher')).toBeVisible()
  expect(
    screen.getByText(
      'Die Frist endet am 12.12.2026. PostFuchs zeigt die Zahlung deshalb 3 Tage vor Fristende wieder an, also vor dem gewählten Tag, außer du hakst „Frist ist geklärt“ an.',
    ),
  ).toBeVisible()
})

it('requires a non-blank reason for a cleared deadline and sends it trimmed', async () => {
  const { user, fetchMock } = openDialog([payment])
  await screen.findByRole('radio', { name: 'Eine Woche (bis 29.11.2026)' })
  await user.click(
    screen.getByRole('checkbox', {
      name: 'Frist ist geklärt (zum Beispiel eine vereinbarte Stundung)',
    }),
  )
  const submit = screen.getByRole('button', {
    name: 'Zurückstellen',
  })
  const reason = screen.getByRole('textbox', { name: 'Grund (Pflicht)' })
  await user.click(submit)
  expect(
    screen.getByText('Wenn die Frist geklärt ist, gib bitte einen Grund an.'),
  ).toBeVisible()
  expect(fetchMock).not.toHaveBeenCalledWith(
    '/api/payments/defer',
    expect.anything(),
  )

  await user.type(reason, '   ')
  await user.click(submit)
  expect(
    screen.getByText('Wenn die Frist geklärt ist, gib bitte einen Grund an.'),
  ).toBeVisible()
  expect(fetchMock).not.toHaveBeenCalledWith(
    '/api/payments/defer',
    expect.anything(),
  )

  await user.clear(reason)
  await user.type(reason, '  Stundung vereinbart ')
  await user.click(submit)
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/payments/defer',
      expect.objectContaining({
        method: 'POST',
        body: '{"ids":[1],"until":"2026-11-29","deadlineCleared":true,"reason":"Stundung vereinbart","seen":[{"id":1,"deferredAt":null}]}',
      }),
    ),
  )
})

it('uses the server limits and sends the custom date', async () => {
  const { user, fetchMock } = openDialog([payment])
  await screen.findByRole('radio', { name: 'Eine Woche (bis 29.11.2026)' })
  await user.click(screen.getByRole('radio', { name: 'Eigenes Datum' }))
  const date = screen.getByLabelText('Datum', { exact: true })
  // The limits from the server (23.11.2026 to 24.11.2029) show at the field.
  fireEvent.change(date, { target: { value: '22.11.2026' } })
  expect(date).toHaveAccessibleDescription(
    'Das Datum darf nicht vor dem 23.11.2026 liegen.',
  )
  fireEvent.change(date, { target: { value: '25.11.2029' } })
  expect(date).toHaveAccessibleDescription(
    'Das Datum darf nicht nach dem 24.11.2029 liegen.',
  )
  fireEvent.change(date, { target: { value: '24.11.2029' } })
  expect(date).not.toHaveAttribute('aria-invalid')
  fireEvent.change(date, { target: { value: '2027-01-15' } })
  await user.click(screen.getByRole('button', { name: 'Zurückstellen' }))
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/payments/defer',
      expect.objectContaining({
        method: 'POST',
        body: '{"ids":[1],"until":"2027-01-15","deadlineCleared":false,"reason":null,"seen":[{"id":1,"deferredAt":null}]}',
      }),
    ),
  )
})

it('says when a deadline is so close that the payment stays in the list', async () => {
  const { user } = openDialog([{ ...payment, dueDate: '2026-11-25' }])
  await screen.findByRole('radio', { name: 'Eine Woche (bis 29.11.2026)' })
  // Today is 22 November: three days before 25 November is today.
  expect(
    screen.getByText(
      'Die Frist ist so nah, dass die Zahlung gleich in der Liste bleibt.',
    ),
  ).toBeVisible()
  await user.click(
    screen.getByRole('radio', { name: 'Einen Monat (bis 22.12.2026)' }),
  )
  expect(
    screen.getByText(
      'Die Frist ist so nah, dass die Zahlung gleich in der Liste bleibt.',
    ),
  ).toBeVisible()
})

it('does not say so for a deadline three days after tomorrow', async () => {
  openDialog([{ ...payment, dueDate: '2026-11-26' }])
  await screen.findByRole('radio', { name: 'Eine Woche (bis 29.11.2026)' })
  expect(screen.getByText('Die Frist endet vorher')).toBeVisible()
  expect(
    screen.queryByText(
      'Die Frist ist so nah, dass die Zahlung gleich in der Liste bleibt.',
    ),
  ).not.toBeInTheDocument()
})

it('starts "Zurückstellen ändern" from the stored day and settled deadline', async () => {
  openDialog([
    {
      ...payment,
      deferral: {
        paymentId: 1,
        until: '2027-01-15',
        deadlineCleared: true,
        returnsOn: '2027-01-15',
        deferredAt: '2026-11-20 10:00:00.000',
        deferredBy: 'Muster',
        state: 'zurueckgestellt',
        newLetter: null,
      },
    },
  ])
  await screen.findByRole('radio', { name: 'Eine Woche (bis 29.11.2026)' })
  expect(screen.getByRole('radio', { name: 'Eigenes Datum' })).toBeChecked()
  expect(screen.getByLabelText('Datum', { exact: true })).toHaveValue(
    '15.01.2027',
  )
  expect(
    screen.getByRole('checkbox', {
      name: 'Frist ist geklärt (zum Beispiel eine vereinbarte Stundung)',
    }),
  ).toBeChecked()
  expect(screen.getByLabelText('Grund (Pflicht)')).toBeVisible()
})

it('hides the warning about staying in the list once the deadline is settled', async () => {
  const { user } = openDialog([{ ...payment, dueDate: '2026-11-25' }])
  await screen.findByRole('radio', { name: 'Eine Woche (bis 29.11.2026)' })
  await user.click(
    screen.getByRole('checkbox', {
      name: 'Frist ist geklärt (zum Beispiel eine vereinbarte Stundung)',
    }),
  )
  expect(
    screen.queryByText(
      'Die Frist ist so nah, dass die Zahlung gleich in der Liste bleibt.',
    ),
  ).not.toBeInTheDocument()
})

it('sends the deferral it changes along', async () => {
  const { user, fetchMock } = openDialog([
    {
      ...payment,
      deferral: {
        paymentId: 1,
        until: '2027-01-15',
        deadlineCleared: false,
        returnsOn: '2027-01-15',
        deferredAt: '2026-11-20 10:00:00.000',
        deferredBy: 'Muster',
        state: 'zurueckgestellt',
        newLetter: null,
      },
    },
  ])
  await screen.findByRole('radio', { name: 'Eine Woche (bis 29.11.2026)' })
  await user.click(
    screen.getByRole('radio', { name: 'Eine Woche (bis 29.11.2026)' }),
  )
  await user.click(screen.getByRole('button', { name: 'Zurückstellen' }))
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/payments/defer',
      expect.objectContaining({
        method: 'POST',
        body: '{"ids":[1],"until":"2026-11-29","deadlineCleared":false,"reason":null,"seen":[{"id":1,"deferredAt":"2026-11-20 10:00:00.000"}]}',
      }),
    ),
  )
})

it.each([
  {
    kind: 'frist' as const,
    title: 'Widerspruch einlegen',
    description: 'Frist: Widerspruch einlegen',
    warning: 'Die Frist endet vorher',
    warningText:
      'Die Frist endet am 25.11.2026. PostFuchs zeigt die Aufgabe deshalb 3 Tage vor Fristende wieder an, also vor dem gewählten Tag, außer du hakst „Frist ist geklärt“ an.',
    backAtOnce:
      'Die Frist ist so nah, dass die Aufgabe gleich in der Liste bleibt.',
  },
  {
    kind: 'termin' as const,
    title: 'Zähler ablesen lassen',
    description: 'Termin: Zähler ablesen lassen',
    warning: 'Der Termin ist vorher',
    warningText:
      'Der Termin ist am 25.11.2026. PostFuchs zeigt die Aufgabe deshalb 3 Tage vor dem Termin wieder an, also vor dem gewählten Tag, außer du hakst „Frist ist geklärt“ an.',
    backAtOnce:
      'Der Termin ist so nah, dass die Aufgabe gleich in der Liste bleibt.',
  },
])(
  'shows the task and warns about its earlier $kind',
  async ({ kind, title, description, warning, warningText, backAtOnce }) => {
    const { user } = openRequest({
      task: { ...taskFixture, kind, title, dueOn: '2026-11-25' },
    })
    expect(
      screen.getByRole('heading', { name: 'Aufgabe zurückstellen' }),
    ).toBeVisible()
    expect(screen.getByRole('dialog')).toHaveAccessibleDescription(description)
    expect(await screen.findByText(warning)).toBeVisible()
    expect(screen.getByText(warningText)).toBeVisible()
    expect(screen.getByText(backAtOnce)).toBeVisible()
    await user.click(
      screen.getByRole('checkbox', {
        name: 'Frist ist geklärt (zum Beispiel eine vereinbarte Verlängerung)',
      }),
    )
    expect(screen.queryByText(backAtOnce)).not.toBeInTheDocument()
  },
)

it('requires a reason for a cleared task deadline and sends it to the task route', async () => {
  const { user, fetchMock } = openRequest({ task: taskFixture })
  await screen.findByRole('radio', { name: 'Eine Woche (bis 29.11.2026)' })
  await user.click(
    screen.getByRole('checkbox', {
      name: 'Frist ist geklärt (zum Beispiel eine vereinbarte Verlängerung)',
    }),
  )
  const submit = screen.getByRole('button', {
    name: 'Zurückstellen',
  })
  await user.click(submit)
  expect(
    screen.getByText('Wenn die Frist geklärt ist, gib bitte einen Grund an.'),
  ).toBeVisible()
  expect(fetchMock).not.toHaveBeenCalledWith(
    '/api/tasks/defer',
    expect.anything(),
  )
  await user.type(
    screen.getByRole('textbox', { name: 'Grund (Pflicht)' }),
    '  Verlängerung vereinbart ',
  )
  await user.click(submit)
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/tasks/defer',
      expect.objectContaining({
        method: 'POST',
        body: '{"ids":[31],"until":"2026-11-29","deadlineCleared":true,"reason":"Verlängerung vereinbart","expectedDeferredAt":null}',
      }),
    ),
  )
})

it('starts from the stored task deferral and sends its timestamp when changing it', async () => {
  const { user, fetchMock } = openRequest({
    task: {
      ...taskFixture,
      listed: false,
      deferral: { ...taskDeferralFixture, deadlineCleared: true },
    },
  })
  const week = await screen.findByRole('radio', {
    name: 'Eine Woche (bis 29.11.2026)',
  })
  expect(screen.getByRole('radio', { name: 'Eigenes Datum' })).toBeChecked()
  expect(screen.getByLabelText('Datum', { exact: true })).toHaveValue(
    '05.12.2026',
  )
  const cleared = screen.getByRole('checkbox', {
    name: 'Frist ist geklärt (zum Beispiel eine vereinbarte Verlängerung)',
  })
  expect(cleared).toBeChecked()
  await user.click(cleared)
  await user.click(week)
  await user.click(screen.getByRole('button', { name: 'Zurückstellen' }))
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/tasks/defer',
      expect.objectContaining({
        method: 'POST',
        body: '{"ids":[31],"until":"2026-11-29","deadlineCleared":false,"reason":null,"expectedDeferredAt":"2026-11-20 10:00:00.000"}',
      }),
    ),
  )
})

it('only submits one deferral and keeps the dialog open while saving', async () => {
  const response = Promise.withResolvers<Response>()
  const { user, fetchMock } = openDialog([payment])
  const original = fetchMock.getMockImplementation()!
  fetchMock.mockImplementation(async (path, init) =>
    path === '/api/payments/defer' && init?.method === 'POST'
      ? response.promise
      : original(path, init),
  )
  await screen.findByRole('radio', { name: 'Eine Woche (bis 29.11.2026)' })
  const dialog = screen.getByRole('dialog')
  const submit = within(dialog).getByRole<HTMLButtonElement>('button', {
    name: 'Zurückstellen',
  })
  const close = within(dialog).getByRole('button', { name: 'Schließen' })
  act(() => {
    fireEvent.submit(submit.form!)
    fireEvent.submit(submit.form!)
  })

  await waitFor(() => expect(submit).toHaveAttribute('aria-busy', 'true'))
  expect(submit).toBeDisabled()
  expect(close).toBeDisabled()
  expect(within(dialog).getByText('Wird zurückgestellt …')).toHaveAttribute(
    'aria-live',
    'polite',
  )
  expect(document.querySelectorAll('button[aria-busy="true"]')).toHaveLength(1)
  await user.click(submit)
  await user.click(close)
  await user.keyboard('{Escape}')
  expect(dialog).toBeVisible()
  expect(
    fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST'),
  ).toEqual([
    [
      '/api/payments/defer',
      expect.objectContaining({
        method: 'POST',
        body: '{"ids":[1],"until":"2026-11-29","deadlineCleared":false,"reason":null,"seen":[{"id":1,"deferredAt":null}]}',
      }),
    ],
  ])

  response.resolve(
    Response.json({
      ids: [1],
      deferredAt: '2026-11-22 11:00:00.000',
      backBeforeDeadline: [],
    }),
  )
  await waitFor(() => expect(dialog).not.toBeInTheDocument())
})
