import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { setLanguage } from '@/lib/i18n'
import { HouseholdLanguageSetting } from './household-language-setting'
import { SaveNoticeProvider } from './save-notice'

afterEach(async () => {
  cleanup()
  vi.unstubAllGlobals()
  await setLanguage('de')
  localStorage.clear()
})

function renderSetting(saved: 'de' | 'en', write?: Promise<Response>) {
  const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
    if (url === '/api/settings/household') {
      if (init?.method === 'GET') return Response.json({ language: saved })
      if (init?.method === 'PUT' && write) return write
    }
    throw new Error(`Unexpected request: ${init?.method} ${String(url)}`)
  })
  vi.stubGlobal('fetch', fetchMock)
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <SaveNoticeProvider>
        <HouseholdLanguageSetting />
      </SaveNoticeProvider>
    </QueryClientProvider>,
  )
  return {
    user: userEvent.setup(),
    writes: () =>
      fetchMock.mock.calls.filter(([, init]) => init?.method === 'PUT'),
  }
}

it('selects the saved language in the group and describes what it applies to', async () => {
  renderSetting('en')
  const group = await screen.findByRole('group', {
    name: 'Sprache für Zusammenfassungen und Kalender',
  })
  expect(group).toHaveAccessibleDescription(
    'Gilt für jede Analyse ab jetzt. Vorhandene Zusammenfassungen bleiben, wie sie sind. Ist ein Kalender verbunden, schreibt PostFuchs seine Einträge dort einmal neu.',
  )
  expect(within(group).getAllByRole('radio')).toHaveLength(2)
  expect(within(group).getByRole('radio', { name: 'English' })).toBeChecked()
  expect(
    within(group).getByRole('radio', { name: 'Deutsch' }),
  ).not.toBeChecked()
})

it('sends one PUT immediately, blocks a second choice and announces the save', async () => {
  const reply = Promise.withResolvers<Response>()
  const { user, writes } = renderSetting('de', reply.promise)
  const group = await screen.findByRole('group', {
    name: 'Sprache für Zusammenfassungen und Kalender',
  })
  const german = within(group).getByRole('radio', { name: 'Deutsch' })
  const english = within(group).getByRole('radio', { name: 'English' })

  await user.click(english)
  expect(writes()).toEqual([
    [
      '/api/settings/household',
      expect.objectContaining({ method: 'PUT', body: '{"language":"en"}' }),
    ],
  ])
  expect(group).toHaveAttribute('aria-disabled', 'true')
  expect(group).toHaveAttribute('aria-busy', 'true')
  const status = screen.getByRole('status')
  expect(status).toHaveTextContent(/^Wird gespeichert …$/u)
  expect(status).toBeVisible()

  await user.click(german)
  expect(writes()).toHaveLength(1)
  expect(english).toBeChecked()
  expect(german).not.toBeChecked()

  await act(() => reply.resolve(Response.json({ language: 'en' })))
  expect(english).toBeChecked()
  expect(group).not.toHaveAttribute('aria-disabled')
  expect(group).not.toHaveAttribute('aria-busy')
  expect(screen.queryByRole('status')).not.toBeInTheDocument()
  expect(screen.getByText('Gespeichert.')).toBeVisible()
  expect(writes()).toHaveLength(1)
})

it('shows the translated rejection and restores the saved selection', async () => {
  const { user, writes } = renderSetting(
    'en',
    Promise.resolve(
      Response.json(
        { code: 'invalid-input', message: 'Fallback from the server.' },
        { status: 400 },
      ),
    ),
  )
  const german = await screen.findByRole('radio', { name: 'Deutsch' })
  const english = screen.getByRole('radio', { name: 'English' })

  await user.click(german)

  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Nicht gespeichert: Bitte überprüfe deine Eingaben. Die Sprache für Zusammenfassungen und Kalender bleibt wie zuvor.',
  )
  expect(english).toBeChecked()
  expect(german).not.toBeChecked()
  expect(writes()).toHaveLength(1)
})

it('shows the English legend and hint regardless of the saved household language', async () => {
  await setLanguage('en')
  renderSetting('de')
  const group = await screen.findByRole('group', {
    name: 'Language for summaries and calendar',
  })

  expect(group).toHaveAccessibleDescription(
    'Applies to every analysis from now on. Existing summaries stay as they are. If a calendar is connected, PostFuchs rewrites its entries there once.',
  )
  expect(
    screen.getByText(
      'Applies to every analysis from now on. Existing summaries stay as they are. If a calendar is connected, PostFuchs rewrites its entries there once.',
    ),
  ).toBeVisible()
  expect(within(group).getByRole('radio', { name: 'Deutsch' })).toBeChecked()
})
