import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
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
import { afterEach, expect, it, vi } from 'vitest'
import { TrashDialog } from './trash-dialog'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('shows the singular warning and keeps the confirmation open after a conflict', async () => {
  const user = userEvent.setup()
  const fetchMock = vi.fn<typeof fetch>(async (input) =>
    input === '/api/trash/preview'
      ? Response.json({ count: 1, openPayments: 1, paidPayments: 3 })
      : Response.json(
          { message: 'Der Brief liegt bereits im Papierkorb.' },
          { status: 409 },
        ),
  )
  vi.stubGlobal('fetch', fetchMock)
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TrashDialog
        ids={[41]}
        onClose={() => undefined}
        onMoved={() => undefined}
      />
    </QueryClientProvider>,
  )
  const dialog = within(
    screen.getByRole('dialog', { name: '1 Brief in den Papierkorb legen?' }),
  )
  expect(
    dialog.getByText(
      'Du kannst ihn 30 Tage lang im Papierkorb wiederherstellen.',
    ),
  ).toBeVisible()
  expect(
    await dialog.findByText(
      'Offene Zahlung: 1. Sie verschwindet aus „Zu erledigen“.',
    ),
  ).toBeVisible()
  expect(
    dialog.getByText(
      'Bezahlte Zahlungen: 3. Sie bleiben unter „Erledigt“ sichtbar, damit du nichts doppelt bezahlst.',
    ),
  ).toBeVisible()
  await user.click(dialog.getByRole('button', { name: 'In den Papierkorb' }))
  expect(
    await dialog.findByText('Der Brief liegt bereits im Papierkorb.'),
  ).toBeVisible()
  expect(dialog.getByRole('button', { name: 'Abbrechen' })).toBeEnabled()
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/trash',
    expect.objectContaining({ method: 'POST', body: '{"ids":[41]}' }),
  )
})

it('moves the letter once when the confirmation is clicked twice', async () => {
  const reply = Promise.withResolvers<Response>()
  const fetchMock = vi.fn<typeof fetch>(async (path) =>
    path === '/api/trash/preview'
      ? Response.json({ count: 1, openPayments: 0, paidPayments: 0 })
      : reply.promise,
  )
  const onMoved = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TrashDialog ids={[41]} onClose={() => undefined} onMoved={onMoved} />
    </QueryClientProvider>,
  )
  const dialog = within(screen.getByRole('dialog'))
  const confirm = dialog.getByRole('button', { name: 'In den Papierkorb' })
  await waitFor(() => expect(confirm).toBeEnabled())
  await act(async () => {
    fireEvent.click(confirm)
    fireEvent.click(confirm)
  })
  await waitFor(() => expect(confirm).toBeDisabled())
  expect(confirm).toHaveAttribute('aria-busy', 'true')
  expect(dialog.getByText('Wird verschoben …')).toBeInTheDocument()
  expect(dialog.getByText('Wird in den Papierkorb gelegt …')).toBeVisible()
  expect(
    fetchMock.mock.calls.filter(([path]) => path === '/api/trash'),
  ).toEqual([
    [
      '/api/trash',
      expect.objectContaining({ method: 'POST', body: '{"ids":[41]}' }),
    ],
  ])
  reply.resolve(Response.json({ count: 1 }))
  await waitFor(() =>
    expect(onMoved).toHaveBeenCalledExactlyOnceWith({ ids: [41], count: 1 }),
  )
})

it('keeps the trash dialog open during the move and allows cancellation after a failure', async () => {
  const reply = Promise.withResolvers<Response>()
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (path) =>
      path === '/api/trash/preview'
        ? Response.json({ count: 1, openPayments: 0, paidPayments: 0 })
        : reply.promise,
    ),
  )
  function Confirmation() {
    const [open, setOpen] = useState(true)
    return open ? (
      <TrashDialog
        ids={[41]}
        onClose={() => setOpen(false)}
        onMoved={() => setOpen(false)}
      />
    ) : null
  }
  const user = userEvent.setup()
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Confirmation />
    </QueryClientProvider>,
  )

  const element = screen.getByRole('dialog')
  const dialog = within(element)
  const confirm = dialog.getByRole('button', { name: 'In den Papierkorb' })
  await waitFor(() => expect(confirm).toBeEnabled())
  await user.click(confirm)
  await dialog.findByText('Wird verschoben …')

  await user.keyboard('{Escape}')
  expect(element).toBeVisible()
  const cancel = dialog.getByRole('button', { name: 'Abbrechen' })
  expect(cancel).toBeDisabled()
  expect(dialog.getByRole('button', { name: 'Schließen' })).toBeDisabled()
  await user.click(cancel)
  expect(element).toBeVisible()

  reply.resolve(
    Response.json({ message: 'Verschieben fehlgeschlagen.' }, { status: 500 }),
  )
  expect(await dialog.findByRole('alert')).toHaveTextContent(
    'Verschieben fehlgeschlagen.',
  )
  expect(cancel).toBeEnabled()
  expect(dialog.getByRole('button', { name: 'Schließen' })).toBeEnabled()
  await user.click(cancel)
  expect(screen.queryByRole('dialog')).toBeNull()
})
