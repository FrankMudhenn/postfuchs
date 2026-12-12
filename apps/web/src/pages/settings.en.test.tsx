import '@testing-library/jest-dom/vitest'
import type { AiSettings } from '@postfuchs/shared'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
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

async function mount(initial: AiSettings) {
  await setLanguage('en')
  const server = createAiSettingsServer(initial)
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
}

it('asks before releasing a waiting letter with the default delay', async () => {
  const user = userEvent.setup()
  await mount({
    ...settings,
    analysisHold: null,
    analysis: { automatic: false, delayMinutes: 0 },
    waitingDocuments: 1,
    automaticRelease: { dueNow: 1, dueLater: 0, stamp: 'f'.repeat(64) },
  })
  expect(
    await screen.findByText('1 letter is waiting for automatic analysis.'),
  ).toBeVisible()
  await user.click(screen.getByRole('radio', { name: 'On' }))
  const dialog = within(
    screen.getByRole('dialog', { name: 'Turn on automatic analysis?' }),
  )
  expect(dialog.getByText('1 letter is due immediately.')).toBeVisible()
  expect(
    dialog.getByText(
      'At 0 minutes (the default), there is no time after text recognition to mark a new letter as private before it is sent.',
    ),
  ).toBeVisible()
  expect(
    dialog.getByText(
      /Letters that are due can be sent to Anthropic \(Claude\)/u,
    ),
  ).toBeVisible()
  await user.click(dialog.getByRole('button', { name: 'Turn on' }))
  expect(
    await screen.findByText('Saved. Automatic analysis is on.'),
  ).toBeVisible()
})

it.each([
  [1, 'One letter is waiting.'],
  [2, '2 letters are waiting.'],
] as const)(
  'shows the AI settings and hold notice in English with %i waiting',
  async (waitingDocuments, waitingText) => {
    await mount({ ...settings, waitingDocuments })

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
