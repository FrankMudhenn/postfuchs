import '@testing-library/jest-dom/vitest'
import type { SessionResponse } from '@postfuchs/shared'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { App } from './app'
import { initI18n, setLanguage } from './lib/i18n'
import { settingsLabel } from './lib/settings-warnings'

const signedOut: SessionResponse = {
  account: null,
  setupRequired: false,
  csrfToken: 'test-token',
  timeZone: 'Europe/Berlin',
  sourceUrl: 'https://example.com/postfuchs',
}
const signedIn: SessionResponse = {
  ...signedOut,
  account: { id: 1, username: 'sprache.test', displayName: 'Sprache.Test' },
}

beforeEach(() => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['de-DE'])
})

afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
  await setLanguage('de')
})

function renderPage(
  path: string,
  session: SessionResponse,
  accountLanguage: typeof fetch = async () => Response.json({ language: null }),
) {
  const fetchApi = vi.fn<typeof fetch>(async (url, options) => {
    if (url === '/api/auth/session') return Response.json(session)
    if (url === '/api/account/language') return accountLanguage(url, options)
    return new Response(null, { status: 404 })
  })
  vi.stubGlobal('fetch', fetchApi)
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  })
  const user = userEvent.setup()
  const { unmount } = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { user, fetchApi, unmount }
}

it('switches sign-in to English and back without requesting an account language', async () => {
  const { user, fetchApi } = renderPage('/anmelden', signedOut)
  const language = await screen.findByRole('combobox', { name: 'Sprache' })
  expect(language).toHaveValue('de')
  expect(
    within(language).getByRole('option', { name: 'Deutsch' }),
  ).toHaveAttribute('lang', 'de')
  expect(
    within(language).getByRole('option', { name: 'English' }),
  ).toHaveAttribute('lang', 'en')

  await user.selectOptions(language, 'en')
  expect(
    await screen.findByRole('heading', { name: 'Sign in to PostFuchs' }),
  ).toBeVisible()
  expect(screen.getByRole('button', { name: 'Sign in' })).toBeVisible()
  expect(screen.getByRole('textbox', { name: 'Username' })).toBeVisible()
  expect(screen.getByRole('combobox', { name: 'Language' })).toHaveValue('en')
  expect(localStorage.getItem('postfuchs-language')).toBe('en')

  await user.selectOptions(language, 'de')
  expect(
    await screen.findByRole('heading', { name: 'Bei PostFuchs anmelden' }),
  ).toBeVisible()
  expect(localStorage.getItem('postfuchs-language')).toBe('de')
  expect(fetchApi.mock.calls.map(([url]) => url)).toEqual(['/api/auth/session'])
})

it('shows setup in English', async () => {
  await setLanguage('en')
  renderPage('/einrichten', { ...signedOut, setupRequired: true })

  expect(
    await screen.findByRole('heading', { name: 'Create the first account' }),
  ).toBeVisible()
  expect(screen.getByLabelText('Setup code')).toBeVisible()
  expect(
    screen.getByText(
      'Copyright (C) 2026 FrankMudhenn. Free software under the AGPL, without any warranty.',
      { exact: false },
    ),
  ).toBeVisible()
  expect(
    screen.getByRole('link', { name: 'Source code (opens in a new tab)' }),
  ).toHaveAttribute('href', 'https://example.com/postfuchs')
})

it('replaces the account mirror with a device choice on sign-in', async () => {
  localStorage.setItem('postfuchs-account-language', 'en')
  await initI18n()
  const { user } = renderPage('/anmelden', signedOut)
  const language = await screen.findByRole('combobox', { name: 'Language' })
  expect(language).toHaveValue('en')

  await user.selectOptions(language, 'de')

  expect(
    await screen.findByRole('heading', { name: 'Bei PostFuchs anmelden' }),
  ).toBeVisible()
  expect(localStorage.getItem('postfuchs-language')).toBe('de')
  expect(localStorage.getItem('postfuchs-account-language')).toBeNull()
})

it('shows the main navigation and singular and plural notices in English', async () => {
  await setLanguage('en')
  renderPage('/einstellungen', signedIn, async () =>
    Response.json({ language: 'en' }),
  )

  const navigation = within(
    await screen.findByRole('navigation', { name: 'Main navigation' }),
  )
  for (const name of ['To do', 'Archive', 'Contracts', 'Senders']) {
    expect(navigation.getByRole('link', { name })).toBeVisible()
  }
  expect(screen.getByRole('button', { name: 'Sign out' })).toBeVisible()
  expect(settingsLabel(1, false)).toBe('Settings, 1 notice')
  expect(settingsLabel(3, false)).toBe('Settings, 3 notices')
  await waitFor(() =>
    expect(localStorage.getItem('postfuchs-account-language')).toBe('en'),
  )
})

it('locks the language group while saving English and clears the choice on request', async () => {
  localStorage.setItem('postfuchs-language', 'de')
  const englishResponse = Promise.withResolvers<Response>()
  const { user, fetchApi } = renderPage(
    '/einstellungen',
    signedIn,
    async (_url, options) => {
      if (options?.method !== 'PUT') return Response.json({ language: null })
      return options.body === '{"language":"en"}'
        ? englishResponse.promise
        : Response.json({ language: null })
    },
  )
  const writes = () =>
    fetchApi.mock.calls
      .filter(
        ([url, options]) =>
          url === '/api/account/language' && options?.method === 'PUT',
      )
      .map(([, options]) => JSON.parse(String(options?.body)))

  const group = await screen.findByRole('group', { name: 'Sprache' })
  const englishRadio = within(group).getByRole('radio', { name: 'English' })
  await user.click(englishRadio)
  await waitFor(() => expect(writes()).toEqual([{ language: 'en' }]))
  expect(group).toHaveAttribute('aria-disabled', 'true')
  expect(group).toHaveAttribute('aria-busy', 'true')
  expect(englishRadio).toHaveFocus()
  await user.click(within(group).getByRole('radio', { name: 'Deutsch' }))
  expect(writes()).toEqual([{ language: 'en' }])
  expect(englishRadio).toBeChecked()

  englishResponse.resolve(Response.json({ language: 'en' }))
  expect(await screen.findByRole('heading', { name: 'Settings' })).toBeVisible()
  const english = within(screen.getByRole('group', { name: 'Language' }))
  expect(await screen.findByText('Saved.')).toBeVisible()
  await waitFor(() =>
    expect(english.getByRole('radio', { name: 'English' })).toBeChecked(),
  )
  expect(localStorage.getItem('postfuchs-language')).toBe('de')
  expect(localStorage.getItem('postfuchs-account-language')).toBe('en')

  await user.click(english.getByRole('radio', { name: 'Same as browser' }))
  expect(
    await screen.findByRole('heading', { name: 'Einstellungen' }),
  ).toBeVisible()
  expect(await screen.findByText('Gespeichert.')).toBeVisible()
  await waitFor(() =>
    expect(
      within(group).getByRole('radio', { name: 'Wie im Browser' }),
    ).toBeChecked(),
  )
  expect(writes()).toEqual([{ language: 'en' }, { language: null }])
  expect(localStorage.getItem('postfuchs-language')).toBeNull()
  expect(localStorage.getItem('postfuchs-account-language')).toBeNull()
})

it('keeps the previous language when saving fails and shows the server message', async () => {
  const { user } = renderPage(
    '/einstellungen',
    signedIn,
    async (_url, options) =>
      options?.method === 'PUT'
        ? Response.json(
            { message: 'Der Server lehnt die Änderung ab.' },
            { status: 400 },
          )
        : Response.json({ language: 'de' }),
  )

  const group = within(await screen.findByRole('group', { name: 'Sprache' }))
  await user.click(group.getByRole('radio', { name: 'English' }))
  expect(
    await screen.findByText(
      'Nicht gespeichert: Der Server lehnt die Änderung ab. Die Sprache bleibt unverändert.',
    ),
  ).toBeVisible()
  expect(group.getByRole('radio', { name: 'Deutsch' })).toBeChecked()
  expect(group.getByRole('radio', { name: 'English' })).toBeEnabled()
  expect(screen.getByRole('heading', { name: 'Einstellungen' })).toBeVisible()
  expect(localStorage.getItem('postfuchs-language')).toBeNull()
})

it('clears the device choice when a check confirms the reset after a lost response', async () => {
  localStorage.setItem('postfuchs-language', 'en')
  let serverLanguage: 'en' | null = 'en'
  const { user, fetchApi } = renderPage(
    '/einstellungen',
    signedIn,
    async (_url, options) => {
      if (options?.method === 'PUT') {
        serverLanguage = null
        throw new TypeError('Network error')
      }
      return Response.json({ language: serverLanguage })
    },
  )

  const reset = await screen.findByRole('radio', { name: 'Same as browser' })
  expect(screen.getByRole('radio', { name: 'English' })).toBeChecked()
  await user.click(reset)

  expect(
    await screen.findByRole('heading', { name: 'Einstellungen' }),
  ).toBeVisible()
  expect(screen.getByRole('radio', { name: 'Wie im Browser' })).toBeChecked()
  expect(localStorage.getItem('postfuchs-language')).toBeNull()
  expect(
    fetchApi.mock.calls
      .filter(([url]) => url === '/api/account/language')
      .map(([, options]) => [options?.method, options?.body]),
  ).toEqual([
    ['GET', undefined],
    ['PUT', '{"language":null}'],
    ['GET', undefined],
  ])
})

it('applies English from the account on a German device', async () => {
  const { fetchApi } = renderPage('/einstellungen', signedIn, async () =>
    Response.json({ language: 'en' }),
  )

  expect(await screen.findByRole('heading', { name: 'Settings' })).toBeVisible()
  expect(
    screen.getByRole('navigation', { name: 'Main navigation' }),
  ).toBeVisible()
  expect(document.documentElement).toHaveAttribute('lang', 'en')
  expect(localStorage.getItem('postfuchs-account-language')).toBe('en')
  expect(localStorage.getItem('postfuchs-language')).toBeNull()
  expect(fetchApi).toHaveBeenCalledWith(
    '/api/account/language',
    expect.objectContaining({ method: 'GET' }),
  )
})

it('keeps German when no account language is set', async () => {
  localStorage.setItem('postfuchs-language', 'de')
  renderPage('/einstellungen', signedIn)

  const group = within(await screen.findByRole('group', { name: 'Sprache' }))
  expect(group.getByRole('radio', { name: 'Wie im Browser' })).toBeChecked()
  expect(screen.getByRole('heading', { name: 'Einstellungen' })).toBeVisible()
  expect(
    screen.getByRole('navigation', { name: 'Hauptnavigation' }),
  ).toBeVisible()
  expect(localStorage.getItem('postfuchs-language')).toBe('de')
})

it('drops the English account mirror when the account now uses the browser language', async () => {
  localStorage.setItem('postfuchs-account-language', 'en')
  await initI18n()
  const answer = Promise.withResolvers<Response>()
  renderPage('/einstellungen', signedIn, () => answer.promise)

  expect(await screen.findByRole('heading', { name: 'Settings' })).toBeVisible()
  answer.resolve(Response.json({ language: null }))

  expect(
    await screen.findByRole('heading', { name: 'Einstellungen' }),
  ).toBeVisible()
  expect(screen.getByRole('radio', { name: 'Wie im Browser' })).toBeChecked()
  expect(localStorage.getItem('postfuchs-account-language')).toBeNull()
})

it('uses German when a different account has no language choice', async () => {
  const first = renderPage('/einstellungen', signedIn, async () =>
    Response.json({ language: 'en' }),
  )
  expect(await screen.findByRole('heading', { name: 'Settings' })).toBeVisible()
  first.unmount()

  renderPage('/einstellungen', {
    ...signedIn,
    account: {
      id: 2,
      username: 'weiteres.konto',
      displayName: 'Weiteres Konto',
    },
  })

  expect(
    await screen.findByRole('heading', { name: 'Einstellungen' }),
  ).toBeVisible()
  expect(
    await screen.findByRole('radio', { name: 'Wie im Browser' }),
  ).toBeChecked()
  expect(localStorage.getItem('postfuchs-account-language')).toBeNull()
})

it('drops the mirror of another account before its own language arrives', async () => {
  localStorage.setItem('postfuchs-account-language', 'en')
  localStorage.setItem('postfuchs-account-language-owner', '1')
  await initI18n()
  renderPage(
    '/einstellungen',
    {
      ...signedIn,
      account: {
        id: 2,
        username: 'weiteres.konto',
        displayName: 'Weiteres Konto',
      },
    },
    () => new Promise<Response>(() => undefined),
  )

  expect(
    await screen.findByRole('heading', { name: 'Einstellungen' }),
  ).toBeVisible()
  expect(localStorage.getItem('postfuchs-account-language')).toBeNull()
})

it('keeps the mirror of the same account while its language loads', async () => {
  localStorage.setItem('postfuchs-account-language', 'en')
  localStorage.setItem('postfuchs-account-language-owner', '1')
  await initI18n()
  renderPage(
    '/einstellungen',
    signedIn,
    () => new Promise<Response>(() => undefined),
  )

  expect(await screen.findByRole('heading', { name: 'Settings' })).toBeVisible()
  expect(localStorage.getItem('postfuchs-account-language')).toBe('en')
})

it('remembers which account the mirror belongs to', async () => {
  renderPage('/einstellungen', signedIn, async () =>
    Response.json({ language: 'en' }),
  )

  expect(await screen.findByRole('heading', { name: 'Settings' })).toBeVisible()
  expect(localStorage.getItem('postfuchs-account-language')).toBe('en')
  expect(localStorage.getItem('postfuchs-account-language-owner')).toBe('1')
})

it('keeps the explicit English device choice when the account uses the browser language', async () => {
  localStorage.setItem('postfuchs-account-language', 'en')
  localStorage.setItem('postfuchs-language', 'en')
  await initI18n()
  renderPage('/einstellungen', signedIn)

  expect(
    await screen.findByRole('radio', { name: 'Same as browser' }),
  ).toBeChecked()
  expect(screen.getByRole('heading', { name: 'Settings' })).toBeVisible()
  expect(localStorage.getItem('postfuchs-language')).toBe('en')
  expect(localStorage.getItem('postfuchs-account-language')).toBeNull()
})
