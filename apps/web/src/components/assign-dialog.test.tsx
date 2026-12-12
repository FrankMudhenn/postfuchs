import '@testing-library/jest-dom/vitest'
import type { ContractSummary } from '@postfuchs/shared'
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { AssignDialog } from './assign-dialog'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function ContractAssignment() {
  const [open, setOpen] = useState(true)
  return (
    <AssignDialog
      target={
        open ? { kind: 'contract', documentId: 7, title: 'Probe-Brief' } : null
      }
      onClose={() => setOpen(false)}
      onAssigned={() => {}}
    />
  )
}

it('keeps the contract choice offline and sends no assignment after cancelling and reconnecting', async () => {
  const contract: ContractSummary = {
    id: 23,
    category: 'energie',
    title: 'Probestrom',
    provider: { id: 3, name: 'Testwerke' },
    contractNumber: null,
    premiumCents: null,
    premiumInterval: null,
    endDate: null,
    noticePeriod: null,
    nextPremiumChange: null,
    endedOn: null,
    documentCount: 0,
    openPaymentCount: 0,
    userFields: [],
    uncertainFields: [],
  }
  const requests = vi.fn<typeof fetch>(async (path, init) => {
    if (path === '/api/contracts' && init?.method === 'GET')
      return Response.json([contract])
    throw new Error('Unerwartete Anfrage.')
  })
  vi.stubGlobal('fetch', requests)
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const user = userEvent.setup()
  render(
    <QueryClientProvider client={client}>
      <ContractAssignment />
    </QueryClientProvider>,
  )
  const dialog = within(
    screen.getByRole('dialog', { name: 'Vertrag zuordnen' }),
  )
  const option = await dialog.findByRole('option', {
    name: 'Probestrom – Testwerke',
  })
  const choice = dialog.getByRole('combobox', { name: 'Vertrag' })
  onTestFinished(() => onlineManager.setOnline(true))
  act(() => onlineManager.setOnline(false))
  await user.selectOptions(choice, option)
  await user.click(dialog.getByRole('button', { name: 'Zuordnen' }))

  expect(await dialog.findByRole('alert')).toHaveTextContent(
    'Keine Verbindung. Es wurde nichts gespeichert. Versuch es noch einmal, wenn du wieder online bist.',
  )
  expect(choice).toHaveValue('23')
  const cancel = dialog.getByRole('button', { name: 'Abbrechen' })
  expect(cancel).toBeEnabled()
  await user.click(cancel)
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

  await act(async () => onlineManager.setOnline(true))
  expect(client.isMutating()).toBe(0)
  // Assigning this contract would PUT /api/documents/7/contracts/23.
  expect(
    requests.mock.calls.map(([path, init]) => [init?.method, path]),
  ).toEqual([['GET', '/api/contracts']])
})
