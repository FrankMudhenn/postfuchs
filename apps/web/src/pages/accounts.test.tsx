import '@testing-library/jest-dom/vitest'
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, Link, RouterProvider } from 'react-router'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { SaveNoticeProvider } from '@/components/save-notice'
import { sessionOptions } from '@/lib/api'
import { AccountsPage } from './accounts'

const owner = { id: 1, username: 'test.konto', displayName: 'Testkonto' }
const other = { id: 2, username: 'zweites.konto', displayName: 'Zweites Konto' }

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function SessionObserver() {
  const client = useQueryClient()
  useQuery({ ...sessionOptions(client), refetchOnMount: false })
  return null
}

function renderAccounts(holdReload?: 'accounts' | 'session') {
  const { promise, resolve } = Promise.withResolvers<Response>()
  const reload = Promise.withResolvers<Response>()
  let writeAnswered = false
  const fetchApi = vi.fn<typeof fetch>(async (input, init) => {
    const path = String(input)
    if (path === '/api/accounts' && init?.method === 'GET') {
      if (holdReload === 'accounts' && writeAnswered) return reload.promise
      return Response.json([
        { ...owner, createdAt: '2026-01-01T00:00:00Z' },
        { ...other, createdAt: '2026-01-01T00:00:00Z' },
      ])
    }
    if (path === '/api/auth/session' && init?.method === 'GET')
      return reload.promise
    if (
      (path === '/api/accounts' && init?.method === 'POST') ||
      (path === '/api/account/password' && init?.method === 'PUT') ||
      (path === '/api/accounts/2' && init?.method === 'DELETE')
    ) {
      const answer = await promise
      writeAnswered = true
      return answer.clone()
    }
    throw new Error(`Unexpected request: ${init?.method} ${path}`)
  })
  vi.stubGlobal('fetch', fetchApi)
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  })
  client.setQueryData(['session'], {
    account: owner,
    setupRequired: false,
    csrfToken: 'test-token',
    timeZone: 'Europe/Berlin',
    sourceUrl: 'https://example.org/postfuchs',
  })
  const router = createMemoryRouter(
    [
      {
        path: '/einstellungen/konten',
        element: (
          <>
            <Link to="/einstellungen">Zurück zu Einstellungen</Link>
            <AccountsPage account={owner} />
          </>
        ),
      },
      { path: '/einstellungen', element: <h1>Einstellungen</h1> },
    ],
    { initialEntries: ['/einstellungen/konten'] },
  )
  render(
    <QueryClientProvider client={client}>
      <SaveNoticeProvider>
        {holdReload === 'session' && <SessionObserver />}
        <RouterProvider router={router} />
      </SaveNoticeProvider>
    </QueryClientProvider>,
  )
  return {
    user: userEvent.setup(),
    router,
    finishRequest: resolve,
    requestCount: (method: string, path: string) =>
      fetchApi.mock.calls.filter(
        ([input, init]) => input === path && init?.method === method,
      ).length,
  }
}

it('sends one POST and unlocks Konto anlegen while the list reloads', async () => {
  const { user, requestCount, finishRequest } = renderAccounts('accounts')
  await screen.findByText('Zweites Konto')
  const button = screen.getByRole('button', { name: 'Konto anlegen' })
  const form = within(button.closest('form')!)
  await user.type(form.getByLabelText('Benutzername'), 'neues.konto')
  await user.type(
    form.getByLabelText('Passwort', { exact: true }),
    'Testwort-123',
  )
  await user.type(form.getByLabelText('Passwort wiederholen'), 'Testwort-123')
  await user.type(
    form.getByLabelText('Dein aktuelles Passwort'),
    'Testwort-456',
  )

  await user.click(button)
  await waitFor(() => expect(requestCount('POST', '/api/accounts')).toBe(1))
  await user.click(button)
  expect(requestCount('POST', '/api/accounts')).toBe(1)
  expect(button).toBeDisabled()
  expect(button).toHaveAttribute('aria-busy', 'true')
  expect(form.getByText('Wird angelegt …')).toBeInTheDocument()

  finishRequest(
    Response.json({
      id: 2,
      username: 'neues.konto',
      displayName: 'Neues Konto',
    }),
  )
  expect(
    await screen.findByText('Konto „neues.konto“ wurde angelegt.'),
  ).toBeVisible()
  expect(form.getByLabelText('Benutzername')).toHaveValue('')
  expect(button).toBeEnabled()
  expect(button).not.toHaveAttribute('aria-busy')
  expect(requestCount('GET', '/api/accounts')).toBe(2)
  expect(requestCount('POST', '/api/accounts')).toBe(1)

  await user.click(
    screen.getByRole('link', { name: 'Zurück zu Einstellungen' }),
  )
  expect(screen.getByRole('heading', { name: 'Einstellungen' })).toBeVisible()
})

it('sends one PUT and clears the password fields while the session reloads', async () => {
  const { user, requestCount, finishRequest } = renderAccounts('session')
  const button = screen.getByRole('button', { name: 'Passwort ändern' })
  const form = within(button.closest('form')!)
  await user.type(form.getByLabelText('Aktuelles Passwort'), 'Testwort-456')
  await user.type(form.getByLabelText('Neues Passwort'), 'Testwort-789')
  await user.type(form.getByLabelText('Passwort wiederholen'), 'Testwort-789')

  await user.click(button)
  await waitFor(() =>
    expect(requestCount('PUT', '/api/account/password')).toBe(1),
  )
  await user.click(button)
  expect(requestCount('PUT', '/api/account/password')).toBe(1)
  expect(button).toBeDisabled()
  expect(button).toHaveAttribute('aria-busy', 'true')
  expect(form.getByText('Wird gespeichert …')).toBeInTheDocument()

  finishRequest(new Response(null, { status: 204 }))
  expect(await screen.findByText('Dein Passwort wurde geändert.')).toBeVisible()
  expect(form.getByLabelText('Aktuelles Passwort')).toHaveValue('')
  expect(form.getByLabelText('Neues Passwort')).toHaveValue('')
  expect(form.getByLabelText('Passwort wiederholen')).toHaveValue('')
  expect(button).toBeEnabled()
  expect(button).not.toHaveAttribute('aria-busy')
  expect(requestCount('GET', '/api/auth/session')).toBe(1)
  expect(requestCount('PUT', '/api/account/password')).toBe(1)
})

it('confirms account removal while the account list reloads', async () => {
  const { user, requestCount, finishRequest } = renderAccounts('accounts')
  const label = 'Entfernen: Zweites Konto (Benutzername zweites.konto)'
  await user.click(await screen.findByRole('button', { name: label }))
  expect(
    screen.getByText('Konto „zweites.konto“ wirklich entfernen?'),
  ).toBeVisible()
  const confirm = screen.getByRole('button', { name: 'Ja, entfernen' })
  const form = within(confirm.closest('form')!)
  await user.type(
    form.getByLabelText('Dein aktuelles Passwort'),
    'Testwort-456',
  )
  await user.click(confirm)
  await waitFor(() => expect(confirm).toHaveAttribute('aria-busy', 'true'))
  expect(confirm).toBeDisabled()

  finishRequest(new Response(null, { status: 204 }))
  expect(
    await screen.findByText('Konto „zweites.konto“ wurde entfernt.'),
  ).toBeVisible()
  expect(confirm).not.toBeInTheDocument()
  const remove = screen.getByRole('button', { name: label })
  expect(remove).toBeEnabled()
  expect(remove).not.toHaveAttribute('aria-busy')
  expect(requestCount('GET', '/api/accounts')).toBe(2)
  expect(requestCount('DELETE', '/api/accounts/2')).toBe(1)
})

it.each([
  {
    name: 'Konto anlegen',
    fields: [
      ['Benutzername', 'neues.konto'],
      ['Passwort', 'Testwort-123'],
      ['Passwort wiederholen', 'Testwort-123'],
      ['Dein aktuelles Passwort', 'Testwort-456'],
    ],
    method: 'POST',
    path: '/api/accounts',
  },
  {
    name: 'Passwort ändern',
    fields: [
      ['Aktuelles Passwort', 'Testwort-456'],
      ['Neues Passwort', 'Testwort-789'],
      ['Passwort wiederholen', 'Testwort-789'],
    ],
    method: 'PUT',
    path: '/api/account/password',
  },
] as const)(
  'refuses $name offline and never resends it',
  async ({ name, fields, method, path }) => {
    const { user, requestCount } = renderAccounts()
    const button = screen.getByRole('button', { name })
    const form = within(button.closest('form')!)
    for (const [label, value] of fields)
      await user.type(form.getByLabelText(label, { exact: true }), value)

    onTestFinished(() => onlineManager.setOnline(true))
    act(() => onlineManager.setOnline(false))
    await user.click(button)

    expect(
      await form.findByText(
        'Keine Verbindung. Versuch es noch einmal, wenn du wieder online bist.',
      ),
    ).toBeVisible()
    expect(button).toBeEnabled()
    expect(button).not.toHaveAttribute('aria-busy')
    expect(requestCount(method, path)).toBe(0)
    await act(async () => onlineManager.setOnline(true))
    expect(requestCount(method, path)).toBe(0)
  },
)

it('blocks navigation after typing a username and preserves it when staying', async () => {
  const { user } = renderAccounts()
  const username = screen.getByLabelText('Benutzername')
  const link = screen.getByRole('link', { name: 'Zurück zu Einstellungen' })
  await user.type(username, 'entwurf')
  await user.click(link)

  const dialog = screen.getByRole('dialog', { name: 'Ungespeicherte Eingaben' })
  expect(dialog).toBeVisible()
  expect(screen.queryByRole('heading', { name: 'Einstellungen' })).toBeNull()
  await user.click(within(dialog).getByRole('button', { name: 'Hierbleiben' }))
  expect(username).toHaveValue('entwurf')

  await user.click(link)
  await user.click(screen.getByRole('button', { name: 'Verwerfen und weiter' }))
  expect(screen.getByRole('heading', { name: 'Einstellungen' })).toBeVisible()
})

it.each([
  { label: 'Benutzername', initial: '' },
  { label: 'Neues Passwort', initial: '' },
  { label: 'Anzeigename', initial: 'Testkonto' },
])('allows navigation after restoring $label', async ({ label, initial }) => {
  const { user, router } = renderAccounts()
  const input = screen.getByLabelText(label, { exact: true })
  const link = screen.getByRole('link', { name: 'Zurück zu Einstellungen' })
  expect(input).toHaveValue(initial)
  await user.type(input, 'Entwurf')
  await user.click(link)

  const dialog = screen.getByRole('dialog', { name: 'Ungespeicherte Eingaben' })
  expect(dialog).toBeVisible()
  expect(router.state.location.pathname).toBe('/einstellungen/konten')
  await user.click(within(dialog).getByRole('button', { name: 'Hierbleiben' }))

  await user.clear(input)
  if (initial !== '') await user.type(input, initial)
  await user.click(link)

  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(router.state.location.pathname).toBe('/einstellungen')
})

it('refuses to save the display name offline and never resends it', async () => {
  const { user, requestCount } = renderAccounts()
  const name = screen.getByRole('textbox', { name: 'Anzeigename' })
  await user.clear(name)
  await user.type(name, 'Neuer Anzeigename')
  const save = screen.getByRole('button', { name: 'Anzeigenamen speichern' })

  onTestFinished(() => onlineManager.setOnline(true))
  act(() => onlineManager.setOnline(false))
  await user.click(save)

  expect(
    await screen.findByText(
      'Keine Verbindung. Es wurde nichts gespeichert. Versuch es noch einmal, wenn du wieder online bist.',
    ),
  ).toBeVisible()
  expect(save).toBeEnabled()
  expect(save).not.toHaveAttribute('aria-busy')
  expect(name).toHaveValue('Neuer Anzeigename')
  expect(requestCount('PUT', '/api/account/display-name')).toBe(0)
  await act(async () => onlineManager.setOnline(true))
  expect(requestCount('PUT', '/api/account/display-name')).toBe(0)
})
