import '@testing-library/jest-dom/vitest'
import type { TaskItem } from '@postfuchs/shared'
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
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
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { taskDeferralFixture, taskFixture } from '@/test-fixtures/tasks'
import { TaskRow } from './task-row'
import type { ComponentProps } from 'react'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function renderRow(
  props: Partial<ComponentProps<typeof TaskRow>> = {},
  client = new QueryClient(),
) {
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ul>
          <TaskRow task={taskFixture} onConflict={vi.fn()} {...props} />
        </ul>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

it.each([
  { state: 'offen', button: /Erledigt:/u, status: 'erledigt' },
  { state: 'offen', button: 'Nicht nötig', status: 'nicht_noetig' },
  { state: 'erledigt', button: 'Wieder öffnen', status: 'offen' },
] as const)(
  'sends the displayed version for $status and refreshes the row data on conflict',
  async ({ state, button, status }) => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      Response.json(
        {
          code: 'seen-changed',
          message:
            'Die Aufgabe wurde inzwischen geändert. Bitte prüfe die Angaben und versuche es noch einmal.',
        },
        { status: 409 },
      ),
    )
    vi.stubGlobal('fetch', fetchMock)
    const client = new QueryClient()
    const keys = [['payments'], ['documents', 'detail', 12], ['history']]
    for (const key of keys) client.setQueryData(key, {})
    renderRow(
      {
        task: {
          ...taskFixture,
          state,
          version: '31:2026-12-01T11:00:00.000Z',
        },
        onLetter: true,
      },
      client,
    )
    await userEvent.setup().click(screen.getByRole('button', { name: button }))
    const row = within(
      screen.getByRole('listitem', { name: 'Widerspruch einlegen' }),
    )
    const alert = await row.findByRole('alert')
    expect(alert).toHaveTextContent(
      'Die Aufgabe wurde inzwischen geändert. Bitte prüfe die Angaben und versuche es noch einmal.',
    )
    expect(alert).toBeVisible()
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      '/api/tasks/31/status',
      expect.objectContaining({ method: 'PUT' }),
    )
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      status,
      seen: { version: '31:2026-12-01T11:00:00.000Z' },
    })
    for (const key of keys)
      expect(client.getQueryState(key)?.isInvalidated).toBe(true)
  },
)

it('opens deferral for the named task from an open row', async () => {
  const onDefer = vi.fn()
  renderRow({ onDefer })
  const button = screen.getByRole('button', {
    name: 'Zurückstellen: Widerspruch einlegen',
  })
  expect(button).toHaveTextContent('Zurückstellen …')
  await userEvent.setup().click(button)
  expect(onDefer).toHaveBeenCalledWith(expect.objectContaining({ id: 31 }))
})

it('only shows the deferral button when its caller provides a handler', () => {
  renderRow()
  expect(
    screen.queryByRole('button', { name: /Zurückstellen/u }),
  ).not.toBeInTheDocument()
})

it('offers moving a follow-up without a deferral button', () => {
  renderRow({
    task: {
      ...taskFixture,
      kind: 'wiedervorlage',
      note: { id: 45, kind: 'notiz', contactName: null },
    },
    onDefer: vi.fn(),
  })
  expect(
    screen.queryByRole('button', { name: /Zurückstellen/u }),
  ).not.toBeInTheDocument()
  expect(
    screen.getByRole('button', { name: /Wiedervorlage .*: verschieben/u }),
  ).toBeVisible()
})

it('offers no deferral for a follow-up made without a note', () => {
  renderRow({
    task: { ...taskFixture, kind: 'wiedervorlage', note: null },
    onDefer: vi.fn(),
  })
  expect(
    screen.queryByRole('button', { name: /Zurückstellen/u }),
  ).not.toBeInTheDocument()
})

it('offers no deferral for a task standing back behind another letter', () => {
  renderRow({
    task: {
      ...taskFixture,
      listed: false,
      standsBehind: {
        taskId: 12,
        documentId: 4,
        letterDate: '2026-11-02',
        receivedAt: '2026-11-03 08:00:00',
      },
    },
    onDefer: vi.fn(),
  })
  expect(
    screen.queryByRole('button', { name: /Zurückstellen/u }),
  ).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: /Erledigt/u })).toBeVisible()
})

it('links to the new letter that brought the task back', () => {
  renderRow({
    task: {
      ...taskFixture,
      deferral: {
        ...taskDeferralFixture,
        state: 'neuer-brief',
        newLetter: { documentId: 15, arrivedAt: '2026-11-24 12:30:00' },
      },
    },
  })
  expect(
    screen.getByText(
      'War bis 05.12.2026 zurückgestellt. Am 24.11.2026 kam ein neuer Brief im Vorgang.',
    ),
  ).toBeVisible()
  expect(screen.getByRole('link', { name: 'Brief ansehen' })).toHaveAttribute(
    'href',
    '/ablage/15',
  )
})

it.each([
  [
    'frist',
    'War bis 05.12.2026 zurückgestellt. Wegen der Frist am 27.11.2026 ist sie wieder da.',
  ],
  [
    'termin',
    'War bis 05.12.2026 zurückgestellt. Wegen des Termins am 27.11.2026 ist sie wieder da.',
  ],
] as const)('explains a return due to %s', (kind, hint) => {
  renderRow({
    task: {
      ...taskFixture,
      kind,
      dueOn: '2026-11-27',
      deferral: {
        ...taskDeferralFixture,
        state: 'frist',
        returnsOn: '2026-11-24',
      },
    },
  })
  expect(screen.getByText(hint)).toBeVisible()
})

it('shows no return notice for an expired deferral', () => {
  renderRow({
    task: {
      ...taskFixture,
      deferral: { ...taskDeferralFixture, state: 'abgelaufen' },
    },
  })
  expect(screen.queryByText(/War bis/u)).not.toBeInTheDocument()
  expect(screen.queryByText(/Kommt zurück am/u)).not.toBeInTheDocument()
})

it.each([
  [
    'termin',
    'Kommt zurück am 22.11.2026 (3 Tage vor dem Termin; gewählt war 29.11.2026)',
  ],
  [
    'frist',
    'Kommt zurück am 22.11.2026 (3 Tage vor der Frist; gewählt war 29.11.2026)',
  ],
] as const)(
  'explains the early return date for a deferred %s task',
  async (kind, returnDate) => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (path) => {
        if (path === '/api/payments/defer-choices')
          return Response.json({
            today: '2026-11-20',
            tomorrow: '2026-11-21',
            inAWeek: '2026-11-27',
            inAMonth: '2026-12-20',
            latest: '2029-11-20',
            daysBeforeDeadline: 3,
          })
        return Response.json(
          { message: 'Unerwartete Anfrage.' },
          { status: 404 },
        )
      }),
    )
    renderRow({
      task: {
        ...taskFixture,
        kind,
        dueOn: '2026-11-25',
        listed: false,
        deferral: {
          ...taskDeferralFixture,
          returnsOn: '2026-11-22',
          until: '2026-11-29',
        },
      },
    })
    expect(await screen.findByText(returnDate)).toBeVisible()
  },
)

it('shows the return and lets the user lift the deferral or keep working on the open task', async () => {
  const onUndefer = vi.fn()
  const onDefer = vi.fn()
  renderRow({
    task: {
      ...taskFixture,
      listed: false,
      deferral: { ...taskDeferralFixture, deadlineCleared: true },
    },
    onDefer,
    onUndefer,
  })
  expect(screen.getByText('Kommt zurück am 05.12.2026')).toBeVisible()
  expect(screen.getByText('Frist ist geklärt')).toBeVisible()
  const change = screen.getByRole('button', {
    name: 'Zurückstellen: Widerspruch einlegen',
  })
  expect(change).toHaveTextContent('Zurückstellen ändern …')
  expect(
    screen.getByRole('button', { name: 'Erledigt: Widerspruch einlegen' }),
  ).toBeEnabled()
  expect(screen.getByRole('button', { name: 'Nicht nötig' })).toBeEnabled()
  expect(screen.getByRole('button', { name: 'Löschen' })).toBeEnabled()
  const user = userEvent.setup()
  await user.click(change)
  expect(onDefer).toHaveBeenCalledWith(expect.objectContaining({ id: 31 }))
  await user.click(
    screen.getByRole('button', { name: 'Zurückstellen aufheben' }),
  )
  expect(onUndefer).toHaveBeenCalledWith({
    ids: [31],
    deferredAt: '2026-11-20 10:00:00.000',
    undo: false,
  })
})

function RowFromList({ reload }: { reload: () => Promise<TaskItem> }) {
  const list = useQuery({
    queryKey: ['payments'],
    queryFn: reload,
    initialData: { ...taskFixture, version: '31:2026-12-01T11:00:00.000Z' },
    staleTime: Infinity,
  })
  return (
    <MemoryRouter>
      <ul>
        <TaskRow task={list.data} onConflict={vi.fn()} />
      </ul>
    </MemoryRouter>
  )
}

it('unlocks the status buttons while the lists still reload', async () => {
  const fetchMock = vi.fn<typeof fetch>(
    async () => new Response(null, { status: 204 }),
  )
  vi.stubGlobal('fetch', fetchMock)
  const client = new QueryClient()
  const reloaded = Promise.withResolvers<TaskItem>()
  const reload = vi.fn(() => reloaded.promise)
  render(
    <QueryClientProvider client={client}>
      <RowFromList reload={reload} />
    </QueryClientProvider>,
  )
  const user = userEvent.setup()
  const done = screen.getByRole('button', {
    name: 'Erledigt: Widerspruch einlegen',
  })
  await user.click(done)
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1))
  await waitFor(() => expect(done).toBeEnabled())
  expect(done).not.toHaveAttribute('aria-busy')
  expect(fetchMock).toHaveBeenCalledTimes(1)

  reloaded.resolve({
    ...taskFixture,
    state: 'erledigt',
    version: '31:2026-12-01T12:00:00.000Z',
  })
  expect(
    await screen.findByRole('button', { name: 'Wieder öffnen' }),
  ).toBeEnabled()
  expect(
    screen.queryByRole('button', { name: 'Erledigt: Widerspruch einlegen' }),
  ).not.toBeInTheDocument()
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
    '/api/tasks/31/status',
    expect.objectContaining({
      method: 'PUT',
      body: '{"status":"erledigt","seen":{"version":"31:2026-12-01T11:00:00.000Z"}}',
    }),
  )
})

it('closes the delete confirmation once the task is deleted, while the lists still reload', async () => {
  const fetchMock = vi.fn<typeof fetch>(
    async () => new Response(null, { status: 204 }),
  )
  vi.stubGlobal('fetch', fetchMock)
  const client = new QueryClient()
  const reloaded = Promise.withResolvers<TaskItem>()
  const reload = vi.fn(() => reloaded.promise)
  render(
    <QueryClientProvider client={client}>
      <RowFromList reload={reload} />
    </QueryClientProvider>,
  )
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Löschen' }))
  await user.click(screen.getByRole('button', { name: 'Wirklich löschen' }))
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1))

  // The list still shows the task; a new delete needs a new confirmation.
  await waitFor(() =>
    expect(
      screen.queryByRole('button', { name: 'Wirklich löschen' }),
    ).not.toBeInTheDocument(),
  )
  expect(screen.getByRole('button', { name: 'Löschen' })).toBeEnabled()
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
    '/api/tasks/31',
    expect.objectContaining({ method: 'DELETE' }),
  )
})

it('changes the task status once and only marks the pressed button busy', async () => {
  const response = Promise.withResolvers<Response>()
  const fetchMock = vi.fn<typeof fetch>(async () => response.promise)
  vi.stubGlobal('fetch', fetchMock)
  renderRow({
    task: { ...taskFixture, version: '31:2026-12-01T11:00:00.000Z' },
  })
  const user = userEvent.setup()
  const done = screen.getByRole('button', {
    name: 'Erledigt: Widerspruch einlegen',
  })
  const skip = screen.getByRole('button', { name: 'Nicht nötig' })
  act(() => {
    fireEvent.click(done)
    fireEvent.click(done)
  })

  await waitFor(() => expect(done).toHaveAttribute('aria-busy', 'true'))
  expect(done).toBeDisabled()
  expect(skip).toBeDisabled()
  expect(skip).not.toHaveAttribute('aria-busy')
  expect(screen.getByText('Wird als erledigt markiert …')).toHaveAttribute(
    'aria-live',
    'polite',
  )
  expect(document.querySelectorAll('button[aria-busy="true"]')).toHaveLength(1)
  await user.click(done)
  await user.click(skip)
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
    '/api/tasks/31/status',
    expect.objectContaining({
      method: 'PUT',
      body: '{"status":"erledigt","seen":{"version":"31:2026-12-01T11:00:00.000Z"}}',
    }),
  )

  response.resolve(Response.json({ id: 31 }))
  await waitFor(() => expect(done).toBeEnabled())
})
