import '@testing-library/jest-dom/vitest'
import type { AiSettings } from '@postfuchs/shared'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { SaveNoticeProvider } from '@/components/save-notice'
import { setLanguage } from '@/lib/i18n'
import { createAiSettingsServer } from '@/test-support/ai-settings-server'
import { SettingsPage } from './settings'

afterEach(async () => {
  cleanup()
  vi.unstubAllGlobals()
  localStorage.clear()
  await setLanguage('de')
})

const settings: AiSettings = {
  revision: 4,
  served: { boot: 'b1', seq: 1 },
  activeProvider: 'anthropic',
  analysis: { automatic: true, delayMinutes: 0 },
  analysisReady: true,
  waitingDocuments: 0,
  keyProblem: null,
  analysisHold: { reason: 'billing', run: 7, retrying: false, revision: 0 },
  changed: null,
  providers: {
    anthropic: {
      model: 'claude-opus-5-5',
      defaultModel: 'claude-opus-5-5',
      keySource: 'settings',
      environmentFallback: false,
      keyHint: 'WXYZ',
      keyRevision: 2,
      keyChanged: null,
    },
    openai: {
      model: 'gpt-6.2-sol',
      defaultModel: 'gpt-6.2-sol',
      keySource: null,
      environmentFallback: false,
      keyHint: null,
      keyRevision: 0,
      keyChanged: null,
    },
  },
}

it.each([
  [1, 'One letter is waiting.'],
  [2, '2 letters are waiting.'],
] as const)(
  'shows the AI settings and hold notice in English with %i waiting',
  async (waitingDocuments, waitingText) => {
    await setLanguage('en')
    const server = createAiSettingsServer({ ...settings, waitingDocuments })
    vi.stubGlobal('fetch', server.fetch)
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    })

    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <SaveNoticeProvider>
            <SettingsPage />
          </SaveNoticeProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    expect(screen.getByRole('heading', { name: 'AI provider' })).toBeVisible()
    expect(
      await screen.findByRole('heading', { name: 'AI analysis' }),
    ).toBeVisible()
    expect(
      screen.getByRole('heading', { name: 'API key for Anthropic (Claude)' }),
    ).toBeVisible()
    const language = await screen.findByRole('group', {
      name: 'Language for summaries and calendar',
    })
    expect(
      within(language).getByRole('radio', { name: 'Deutsch' }),
    ).toBeChecked()
    expect(
      screen.queryByText(
        'The language for summaries and calendar could not be loaded. Reload the page to try again.',
      ),
    ).toBeNull()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled()
    expect(screen.getByText('Analysis paused')).toBeVisible()
    expect(
      screen.getByText(
        /^You have run out of credit or reached a spending limit with Anthropic \(Claude\)\./u,
      ),
    ).toHaveTextContent(waitingText)
  },
)
