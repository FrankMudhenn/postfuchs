import '@testing-library/jest-dom/vitest'
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { AssignDialog } from './assign-dialog'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function TagAssignment() {
  const [open, setOpen] = useState(true)
  return (
    <AssignDialog
      target={
        open ? { kind: 'tag', documentId: 7, title: 'Probe-Brief' } : null
      }
      onClose={() => setOpen(false)}
      onAssigned={() => {}}
    />
  )
}

it('shows an assignment error offline and lets the user cancel', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (_input, init) => {
      if (init?.method === 'POST')
        throw new Error('Offline darf nichts gesendet werden.')
      return Response.json({ tags: [] })
    }),
  )
  const user = userEvent.setup()
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TagAssignment />
    </QueryClientProvider>,
  )
  const dialog = within(
    screen.getByRole('dialog', { name: 'Schlagwort zuordnen' }),
  )
  const tag = dialog.getByLabelText('Schlagwort')
  await user.type(tag, 'Probetag')

  onlineManager.setOnline(false)
  onTestFinished(() => onlineManager.setOnline(true))
  await user.click(dialog.getByRole('button', { name: 'Zuordnen' }))

  expect(await dialog.findByRole('alert')).toHaveTextContent(
    'Keine Verbindung. Es wurde nichts gespeichert. Versuch es noch einmal, wenn du wieder online bist.',
  )
  expect(tag).toHaveValue('Probetag')
  const cancel = dialog.getByRole('button', { name: 'Abbrechen' })
  expect(cancel).toBeEnabled()
  await user.click(cancel)
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})
