import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { SaveNoticeProvider } from '@/components/save-notice'
import { setLanguage } from '@/lib/i18n'
import { AccountsPage } from './accounts'

afterEach(async () => {
  cleanup()
  vi.unstubAllGlobals()
  localStorage.clear()
  await setLanguage('de')
})

it('shows account settings and the removal confirmation in English', async () => {
  await setLanguage('en')
  const owner = { id: 1, username: 'test.owner', displayName: 'Test Owner' }
  const createdAt = '2026-01-01T00:00:00Z'
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (url, options) => {
      if (url === '/api/accounts' && options?.method === 'GET') {
        return Response.json([
          { ...owner, createdAt },
          {
            id: 2,
            username: 'test.member',
            displayName: 'Test Member',
            createdAt,
          },
        ])
      }
      throw new Error(`Unexpected request: ${options?.method} ${String(url)}`)
    }),
  )
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  })
  const user = userEvent.setup()
  render(
    <QueryClientProvider client={client}>
      <SaveNoticeProvider>
        <AccountsPage account={owner} />
      </SaveNoticeProvider>
    </QueryClientProvider>,
  )

  expect(
    screen.getByRole('heading', { name: 'Accounts', level: 1 }),
  ).toBeVisible()
  expect(screen.getByRole('heading', { name: 'Active accounts' })).toBeVisible()
  expect(screen.getByRole('button', { name: 'Create account' })).toBeVisible()
  expect(
    screen.getByRole('button', { name: 'Save display name' }),
  ).toBeVisible()
  expect(screen.getByLabelText('New password')).toBeVisible()
  expect(await screen.findByText('Username: test.owner')).toBeVisible()
  expect(screen.getByText('you', { exact: true })).toBeVisible()

  const list = within(screen.getByRole('list'))
  await user.click(
    list.getByRole('button', {
      name: 'Remove: Test Member (username test.member)',
    }),
  )
  expect(list.getByText('Remove account “test.member”?')).toBeVisible()
  expect(list.getByLabelText('Your current password')).toBeVisible()
  expect(list.getByRole('button', { name: 'Yes, remove' })).toBeVisible()
  expect(list.getByRole('button', { name: 'Cancel' })).toBeVisible()
})
