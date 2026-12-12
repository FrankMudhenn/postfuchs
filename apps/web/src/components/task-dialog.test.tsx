import '@testing-library/jest-dom/vitest'
import type { TaskItem } from '@postfuchs/shared'
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
  useQuery,
} from '@tanstack/react-query'
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import type { ApiError } from '@/lib/api'
import { taskFixture } from '@/test-fixtures/tasks'
import { TaskDialog } from './task-dialog'
import { SeenConflictNotice } from './seen-conflict-notice'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const task: TaskItem = {
  ...taskFixture,
  kind: 'frist',
  title: 'Unterlagen prüfen',
  dueOn: '2026-12-10',
  dueTime: null,
  place: null,
}
const key = ['documents', 'detail', task.documentId]

function TaskEditor({
  current,
  reload,
}: {
  current: TaskItem
  reload: () => Promise<TaskItem>
}) {
  const [conflict, setConflict] = useState<ApiError | null>(null)
  const detail = useQuery({ queryKey: key, queryFn: reload })
  return (
    <main>
      <SeenConflictNotice
        error={conflict}
        onDismiss={() => setConflict(null)}
      />
      <TaskDialog
        documentId={current.documentId}
        task={detail.data ?? current}
        onConflict={setConflict}
      />
    </main>
  )
}

it('closes after a stale edit, reports the conflict on the page and reloads the task', async () => {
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
  const reload = vi.fn(async () => ({ ...task, dueOn: '2026-12-05' }))
  vi.stubGlobal('fetch', fetchMock)
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity } },
  })
  client.setQueryData(key, task)
  const user = userEvent.setup()
  render(
    <QueryClientProvider client={client}>
      <TaskEditor current={task} reload={reload} />
    </QueryClientProvider>,
  )

  await user.click(screen.getByRole('button', { name: 'Bearbeiten' }))
  const dialog = within(
    screen.getByRole('dialog', { name: 'Aufgabe bearbeiten' }),
  )
  const title = dialog.getByLabelText('Titel')
  expect(title).toHaveValue('Unterlagen prüfen')
  expect(dialog.getByLabelText('Datum')).toHaveValue('10.12.2026')
  await user.clear(title)
  await user.type(title, 'Unterlagen einreichen')

  // A background refresh can update the row while the dialog is open.
  client.setQueryData(key, { ...task, dueOn: '2026-12-07' })
  await user.click(dialog.getByRole('button', { name: 'Änderung speichern' }))

  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  const page = within(screen.getByRole('main'))
  expect(
    await page.findByText(
      'Die Aufgabe wurde inzwischen geändert. Bitte prüfe die Angaben und versuche es noch einmal.',
    ),
  ).toBeVisible()
  expect(page.getByRole('alert')).toBeVisible()
  expect(reload).toHaveBeenCalledTimes(1)
  expect(fetchMock).toHaveBeenCalledTimes(1)
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/tasks/31',
    expect.objectContaining({ method: 'PUT' }),
  )
  expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
    kind: 'frist',
    title: 'Unterlagen einreichen',
    dueOn: '2026-12-10',
    dueTime: null,
    place: null,
    seen: {
      kind: 'frist',
      title: 'Unterlagen prüfen',
      dueOn: '2026-12-10',
      dueTime: null,
      place: null,
    },
  })
  await user.click(page.getByRole('button', { name: 'Hinweis schließen' }))
  expect(page.queryByRole('alert')).toBeNull()
  await user.click(page.getByRole('button', { name: 'Bearbeiten' }))
  expect(screen.getByLabelText('Datum')).toHaveValue('05.12.2026')
})

it.each([
  [400, 'Bitte überprüfe deine Eingaben.'],
  [409, 'Diese Wiedervorlage änderst du an ihrer Notiz im Verlauf.'],
])('keeps the edit form open after HTTP %i', async (status, message) => {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async () => Response.json({ message }, { status })),
  )
  const user = userEvent.setup()
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TaskDialog
        documentId={task.documentId}
        task={task}
        onConflict={vi.fn()}
      />
    </QueryClientProvider>,
  )
  await user.click(screen.getByRole('button', { name: 'Bearbeiten' }))
  const dialog = within(
    screen.getByRole('dialog', { name: 'Aufgabe bearbeiten' }),
  )
  await user.click(dialog.getByRole('button', { name: 'Änderung speichern' }))
  expect(await dialog.findByRole('alert')).toHaveTextContent(message)
  expect(dialog.getByLabelText('Titel')).toHaveValue('Unterlagen prüfen')
})

it('keeps the task dialog open during a save and allows Escape after a failure', async () => {
  const reply = Promise.withResolvers<Response>()
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(() => reply.promise),
  )
  const user = userEvent.setup()
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TaskDialog documentId={31} />
    </QueryClientProvider>,
  )

  await user.click(screen.getByRole('button', { name: 'Aufgabe anlegen' }))
  const element = screen.getByRole('dialog', { name: 'Aufgabe anlegen' })
  const dialog = within(element)
  await user.type(dialog.getByLabelText('Titel'), 'Unterlagen prüfen')
  await user.click(dialog.getByRole('button', { name: 'Aufgabe anlegen' }))
  await dialog.findByText('Wird gespeichert …')

  await user.keyboard('{Escape}')
  expect(element).toBeVisible()
  const cancel = dialog.getByRole('button', { name: 'Abbrechen' })
  expect(cancel).toBeDisabled()
  expect(dialog.getByRole('button', { name: 'Schließen' })).toBeDisabled()
  await user.click(cancel)
  expect(element).toBeVisible()

  reply.resolve(
    Response.json({ message: 'Speichern fehlgeschlagen.' }, { status: 500 }),
  )
  expect(await dialog.findByRole('alert')).toHaveTextContent(
    'Speichern fehlgeschlagen.',
  )
  expect(cancel).toBeEnabled()
  expect(dialog.getByRole('button', { name: 'Schließen' })).toBeEnabled()
  await user.keyboard('{Escape}')
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('closes after a successful edit while the refreshed detail is still loading', async () => {
  const reply = Promise.withResolvers<Response>()
  const refreshed = Promise.withResolvers<TaskItem>()
  const fetchMock = vi.fn<typeof fetch>(() => reply.promise)
  const reload = vi.fn(() => refreshed.promise)
  vi.stubGlobal('fetch', fetchMock)
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity } },
  })
  client.setQueryData(key, task)
  const user = userEvent.setup()
  render(
    <QueryClientProvider client={client}>
      <TaskEditor current={task} reload={reload} />
    </QueryClientProvider>,
  )

  await user.click(screen.getByRole('button', { name: 'Bearbeiten' }))
  const element = screen.getByRole('dialog', { name: 'Aufgabe bearbeiten' })
  const dialog = within(element)
  const title = dialog.getByLabelText('Titel')
  await user.clear(title)
  await user.type(title, 'Unterlagen einreichen')
  const save = dialog.getByRole('button', { name: 'Änderung speichern' })
  await user.click(save)
  expect(save).toHaveAttribute('aria-busy', 'true')
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/tasks/31',
    expect.objectContaining({ method: 'PUT' }),
  )
  expect(reload).toHaveBeenCalledTimes(0)

  reply.resolve(new Response(null, { status: 204 }))
  await waitFor(() => expect(element).not.toBeInTheDocument())
  expect(reload).toHaveBeenCalledTimes(1)
  expect(client.isFetching({ queryKey: key })).toBe(1)

  // A new dialog would start from the old title until the reload is done.
  const edit = screen.getByRole('button', { name: /^Bearbeiten/u })
  expect(edit).toHaveAttribute('aria-disabled', 'true')
  expect(edit).toHaveAttribute('aria-busy', 'true')
  await user.click(edit)
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

  refreshed.resolve({ ...task, title: 'Unterlagen einreichen' })
  await waitFor(() => expect(edit).not.toHaveAttribute('aria-disabled'))
  await user.click(edit)
  expect(
    within(
      screen.getByRole('dialog', { name: 'Aufgabe bearbeiten' }),
    ).getByLabelText('Titel'),
  ).toHaveValue('Unterlagen einreichen')
})

it('shows a save error offline and lets the user cancel the task', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async () => {
      throw new Error('Offline darf nichts gesendet werden.')
    }),
  )
  const user = userEvent.setup()
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TaskDialog documentId={31} />
    </QueryClientProvider>,
  )
  await user.click(screen.getByRole('button', { name: 'Aufgabe anlegen' }))
  const dialog = within(screen.getByRole('dialog', { name: 'Aufgabe anlegen' }))
  const title = dialog.getByLabelText('Titel')
  await user.type(title, 'Unterlagen prüfen')

  onlineManager.setOnline(false)
  onTestFinished(() => onlineManager.setOnline(true))
  await user.click(dialog.getByRole('button', { name: 'Aufgabe anlegen' }))

  expect(await dialog.findByRole('alert')).toHaveTextContent(
    'Keine Verbindung. Es wurde nichts gespeichert. Versuch es noch einmal, wenn du wieder online bist.',
  )
  expect(title).toHaveValue('Unterlagen prüfen')
  const cancel = dialog.getByRole('button', { name: 'Abbrechen' })
  expect(cancel).toBeEnabled()
  await user.click(cancel)
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})
