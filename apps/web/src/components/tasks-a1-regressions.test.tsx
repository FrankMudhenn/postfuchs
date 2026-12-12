import '@testing-library/jest-dom/vitest'
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from '@tanstack/react-query'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { formatDate } from '@/lib/documents'
import { taskFixture } from '@/test-fixtures/tasks'
import { TaskDialog } from './task-dialog'
import { TaskRow } from './task-row'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('names the edit button while the saved task is being refreshed', async () => {
  const refreshed = Promise.withResolvers<void>()
  const key = ['documents', 'detail', taskFixture.documentId]
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity } },
  })
  client.setQueryData(key, taskFixture)
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(null, { status: 204 })),
  )

  function Editor() {
    const { data } = useQuery({
      queryKey: key,
      queryFn: async () => {
        await refreshed.promise
        return taskFixture
      },
    })
    return (
      <TaskDialog
        documentId={taskFixture.documentId}
        task={data ?? taskFixture}
        onConflict={() => {}}
      />
    )
  }

  const user = userEvent.setup()
  render(
    <QueryClientProvider client={client}>
      {/* jsdom does not load the Tailwind utility that positions this span. */}
      <style>{'.sr-only { position: absolute; }'}</style>
      <Editor />
    </QueryClientProvider>,
  )

  try {
    await user.click(screen.getByRole('button', { name: 'Bearbeiten' }))
    const dialog = within(
      screen.getByRole('dialog', { name: 'Aufgabe bearbeiten' }),
    )
    await user.click(dialog.getByRole('button', { name: 'Änderung speichern' }))

    const edit = await screen.findByRole('button', {
      name: /^Bearbeiten/u,
      busy: true,
    })
    expect(edit).toHaveAccessibleName('Bearbeiten (wird aktualisiert …)')
    // The accessible name calculation can supply a space between nodes in jsdom.
    expect(edit.textContent).toBe('Bearbeiten (wird aktualisiert …)')
  } finally {
    refreshed.resolve()
  }
})

it.each([
  ['2026-02-01', '01.02.2026'],
  ['2026-02-31', '31.02.2026'],
])('displays the letter date %s as %s in German', (date, expected) => {
  expect(formatDate(date)).toBe(expected)
})

it.each([
  ['09:05', '09:05 Uhr'],
  ['09:05:30', '09:05:30 Uhr'],
])('displays the appointment time %s as %s in German', (dueTime, expected) => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <ul>
          <TaskRow
            task={{ ...taskFixture, kind: 'termin', dueTime }}
            onLetter
            onConflict={() => {}}
          />
        </ul>
      </MemoryRouter>
    </QueryClientProvider>,
  )

  expect(screen.getByText(expected)).toBeVisible()
})
